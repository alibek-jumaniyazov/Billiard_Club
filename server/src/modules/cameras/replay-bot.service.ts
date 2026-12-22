import { timingSafeEqual } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { returningRows } from '../../common/db/returning-rows';
import { ClipPart, SessionVideoClip } from '../../entities/session-video-clip.entity';
import { botLang, BotLang } from '../owner-telegram/owner-telegram.format';
import { CameraMediaService } from './camera-media.service';
import { AGENT_ONLINE_MS, CamerasService, summarizeVideo, VideoSummaryState } from './cameras.service';
import { FetchLike, MediaKind, mediaOf, ReplayBotApi, UploadMeta } from './replay-bot.api';
import { ReplayBotConfig, replayBotConfig } from './replay-bot.config';
import {
  allCallback,
  mainKeyboard,
  menuAction,
  partButton,
  partCallback,
  partCaption,
  PartRef,
  parseCallback,
  renderCard,
  replayTexts,
} from './replay-bot.texts';
import { extractReplayCode } from './replay-code';

/** Noto'g'ri kod urinishlari: oynada shuncha xatodan keyin vaqtincha blok */
const FAIL_WINDOW_MS = 15 * 60_000;
const FAIL_LIMIT = 6;
const BLOCK_MS = 30 * 60_000;
/** Bitta chatda bir vaqtda kutayotgan qismlar chegarasi */
const MAX_WAITING_PER_CHAT = 40;
/** Qism yuklanishini kutish muddati (yozuvchi oflayn bo'lsa — keyin «tayyor bo'lmadi») */
const PART_WAIT_MS = 6 * 60 * 60_000;
/** «Tayyor bo'lganda xabar ber» kutish muddati */
const NOTIFY_WAIT_MS = 24 * 60 * 60_000;
/** Bir vaqtda Telegramga yuklanadigan fayllar (server tarmog'i va xotirasi uchun) */
const MAX_PARALLEL_UPLOADS = 2;
const MAX_KEYBOARD_PARTS = 98;

interface ChatRow {
  chatId: string;
  lang: BotLang;
  failedAttempts: number;
  windowStartedAt: Date | null;
  blockedUntil: Date | null;
}

interface LoadedVideo {
  id: number;
  clubId: number;
  sessionId: number;
  code: string;
  startedAt: Date;
  endedAt: Date | null;
  expiresAt: Date | null;
  clubName: string;
  timezone: string;
  currencySymbol: string;
  sessionStatus: string;
  durationSeconds: number | null;
  totalAmount: number | null;
  clips: SessionVideoClip[];
  state: VideoSummaryState;
}

interface TgUpdate {
  message?: {
    text?: unknown;
    chat?: { id?: number | string; type?: string };
    from?: { language_code?: string };
  };
  callback_query?: {
    id?: string;
    data?: unknown;
    from?: { id?: number | string; language_code?: string };
    message?: { chat?: { id?: number | string; type?: string } };
  };
}

export interface UploadedPartJob {
  clubId: number;
  clipId: number;
  part: number;
  filePath: string;
  /** Fayl saytdagi pleyer keshida — yuborilgach o'chirilmaydi */
  keepFile?: boolean;
  durationSec?: number;
  width?: number;
  height?: number;
}

const secretMatches = (given: string | undefined, expected: string): boolean => {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
};

const CHAT_ID_RE = /^-?\d{1,20}$/;

/** Videoning yuborsa bo'ladigan qismlari (tayyor bo'laklar, vaqt tartibida) */
export function partRefs(clips: SessionVideoClip[]): PartRef[] {
  const recorded = clips
    .filter((c) => c.state === 'recorded' && Array.isArray(c.parts) && c.parts.some((p) => !p.lost))
    .sort((a, b) => new Date(a.startedAt).getTime() - new Date(b.startedAt).getTime() || a.id - b.id);
  const total = recorded.reduce((n, c) => n + c.parts.filter((p) => !p.lost).length, 0);
  const refs: PartRef[] = [];
  let index = 0;
  for (const clip of recorded) {
    const base = new Date(clip.startedAt).getTime();
    clip.parts.forEach((p, i) => {
      // Yo'qolgan qism ro'yxatda ko'rsatilmaydi (indeks — massivdagi o'rni, o'zgarmaydi)
      if (p.lost) return;
      const from = new Date(base + p.startSec * 1000);
      refs.push({
        clipId: clip.id,
        part: i,
        index: ++index,
        total,
        tableName: clip.tableName,
        from,
        to: new Date(from.getTime() + p.durationSec * 1000),
      });
    });
  }
  return refs;
}

/**
 * O'YIN VIDEOSI BOTI — mijoz chekdagi kodni yuboradi, bot o'yin ma'lumotlari va
 * videoni yuboradi.
 *
 *  - Kod topilsa: o'yin kartochkasi (klub, stol, vaqt, davomiylik, summa, kod) va video.
 *    Video bir necha qismdan iborat bo'lsa — vaqt bo'yicha tugmalar («1-qism 18:05–18:27»)
 *    va «Hammasini yuborish». Mijoz aynan kerakli lahzani tanlaydi — klub internetini
 *    keraksiz yuklashdan tejaydi.
 *  - Qism birinchi so'ralganda klub kompyuteri uni yuklaydi (1–3 daqiqa), server
 *    Telegramga yuboradi va file_id ni saqlaydi — keyingi so'rovlarga bir zumda.
 *  - O'yin hali tugamagan bo'lsa — «tayyor bo'lganda xabar beraman» navbati.
 *  - Kodni taxmin qilishdan himoya: noto'g'ri urinishlar cheklovi (chat bo'yicha).
 */
@Injectable()
export class ReplayBotService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('ReplayBot');
  /** Testlar almashtiradi (haqiqiy Telegramga so'rov ketmaydi) */
  fetchImpl: FetchLike = (input, init) => fetch(input, init);
  /** Bitta chatga xabarlar orasidagi oraliq (Telegram: chatga ~1 xabar/soniya) */
  chatGapMs = 1050;
  private readonly queues = new Map<string, Promise<unknown>>();
  private uploadsRunning = 0;
  private readonly uploadQueue: Array<() => void> = [];
  /** Bitta qismni yetkazish ketma-ket: ikki manba (yuklash va kesh) bir chatga ikki marta yubormasin */
  private readonly partDeliveries = new Map<string, Promise<void>>();
  private unsubscribe: (() => void) | null = null;
  private sweeping = false;

  constructor(
    private readonly dataSource: DataSource,
    private readonly config: ConfigService,
    private readonly cameras: CamerasService,
    private readonly media: CameraMediaService,
  ) {}

  onModuleInit(): void {
    this.unsubscribe = this.cameras.onVideosReady((ids) => {
      void this.onVideosReady(ids).catch((err) => this.logger.warn(`Tayyor video xabari: ${(err as Error).message}`));
    });
  }

  onModuleDestroy(): void {
    this.unsubscribe?.();
  }

  get settings(): ReplayBotConfig | null {
    return replayBotConfig((key) => this.config.get<string>(key));
  }

  get enabled(): boolean {
    return this.settings !== null;
  }

  private api(): ReplayBotApi | null {
    const s = this.settings;
    return s ? new ReplayBotApi(s.token, s.apiBase, this.fetchImpl) : null;
  }

  /** Testlar uchun: navbatdagi barcha yuborishlar tugashini kutadi */
  async idle(): Promise<void> {
    while (this.queues.size > 0 || this.uploadsRunning > 0) {
      await Promise.allSettled([...this.queues.values()]);
      if (this.uploadsRunning > 0) await new Promise((r) => setTimeout(r, 10));
    }
  }

  /** Chat bo'yicha ketma-ket navbat (Telegram chegarasi va xabarlar tartibi) */
  private enqueue<T>(chatId: string, task: () => Promise<T>): Promise<T | undefined> {
    const previous = this.queues.get(chatId) ?? Promise.resolve();
    let output: T | undefined;
    const next = previous.then(async () => {
      try {
        output = await task();
      } catch (err) {
        this.logger.warn(`Bot yuborish xatosi: ${(err as Error).message}`);
      }
      if (this.chatGapMs > 0) await new Promise((r) => setTimeout(r, this.chatGapMs));
    });
    this.queues.set(chatId, next);
    void next.finally(() => {
      if (this.queues.get(chatId) === next) this.queues.delete(chatId);
    });
    return next.then(() => output);
  }

  private say(chat: { chatId: string }, html: string, extra: Record<string, unknown> = {}): Promise<void> {
    const api = this.api();
    if (!api) return Promise.resolve();
    return this.enqueue(chat.chatId, () => api.sendMessage(chat.chatId, html, extra)).then(() => undefined);
  }

  private async withUploadSlot<T>(task: () => Promise<T>): Promise<T> {
    if (this.uploadsRunning >= MAX_PARALLEL_UPLOADS) {
      await new Promise<void>((resolve) => this.uploadQueue.push(resolve));
    }
    this.uploadsRunning += 1;
    try {
      return await task();
    } finally {
      this.uploadsRunning -= 1;
      this.uploadQueue.shift()?.();
    }
  }

  /* ------------------------------------------------------------ Webhook */

  async handleWebhook(secret: string | undefined, update: unknown): Promise<{ ok: true }> {
    const settings = this.settings;
    if (!settings || !secretMatches(secret, settings.secret)) throw new UnauthorizedException();
    try {
      await this.process(update);
    } catch (err) {
      // Telegram 200 olmasa yangilanishni qayta-qayta yuboradi — xato ichkarida qoladi
      this.logger.warn(`Bot yangilanishi qayta ishlanmadi: ${(err as Error).message}`);
    }
    return { ok: true };
  }

  private async process(update: unknown): Promise<void> {
    if (!update || typeof update !== 'object') return;
    const u = update as TgUpdate;
    if (u.callback_query) return this.onCallback(u.callback_query);

    const msg = u.message;
    if (!msg?.chat || msg.chat.type !== 'private') return;
    const chatId = String(msg.chat.id ?? '');
    if (!CHAT_ID_RE.test(chatId)) return;
    const chat = await this.loadChat(chatId, msg.from?.language_code);
    const t = replayTexts(chat.lang);
    const text = typeof msg.text === 'string' ? msg.text.trim() : '';
    if (!text) return this.say(chat, t.askCode);

    const start = /^\/start(?:@\w+)?(?:\s+(\S+))?\s*$/i.exec(text);
    if (start) {
      if (start[1]) return this.onCode(chat, start[1]);
      return this.say(chat, t.welcome, { reply_markup: mainKeyboard(chat.lang) });
    }
    const action = menuAction(text);
    if (/^\/help\b/i.test(text) || action === 'help') {
      return this.say(chat, t.help, { reply_markup: mainKeyboard(chat.lang) });
    }
    if (/^\/(lang|language|til)\b/i.test(text) || action === 'lang') {
      return this.say(chat, t.language, {
        reply_markup: {
          inline_keyboard: [[
            { text: "🇺🇿 O'zbekcha", callback_data: 'l:uz' },
            { text: '🇷🇺 Русский', callback_data: 'l:ru' },
          ]],
        },
      });
    }
    if (action === 'get') return this.say(chat, t.askCode);
    if (text.startsWith('/')) return this.say(chat, t.welcome, { reply_markup: mainKeyboard(chat.lang) });
    return this.onCode(chat, text);
  }

  private async loadChat(chatId: string, languageCode?: string): Promise<ChatRow> {
    const lang: BotLang = typeof languageCode === 'string' && languageCode.toLowerCase().startsWith('ru') ? 'ru' : 'uz';
    const rows = (await this.dataSource.query(
      `INSERT INTO replay_chats ("chatId", lang) VALUES ($1, $2)
       ON CONFLICT ("chatId") DO UPDATE SET "updatedAt" = now()
       RETURNING "chatId", lang, "failedAttempts", "windowStartedAt", "blockedUntil"`,
      [chatId, lang],
    )) as Array<Record<string, unknown>>;
    const row = rows[0] ?? {};
    return {
      chatId,
      lang: botLang(row.lang),
      failedAttempts: Number(row.failedAttempts ?? 0),
      windowStartedAt: row.windowStartedAt ? new Date(row.windowStartedAt as string) : null,
      blockedUntil: row.blockedUntil ? new Date(row.blockedUntil as string) : null,
    };
  }

  private blockedMinutes(chat: ChatRow): number {
    const until = chat.blockedUntil?.getTime() ?? 0;
    return until > Date.now() ? Math.max(1, Math.ceil((until - Date.now()) / 60_000)) : 0;
  }

  /** Noto'g'ri kod: hisoblagich oshadi; chegaradan oshsa — blok (daqiqalarda qaytadi) */
  private async registerFailure(chat: ChatRow): Promise<number> {
    const now = Date.now();
    const fresh = !chat.windowStartedAt || now - chat.windowStartedAt.getTime() > FAIL_WINDOW_MS;
    const attempts = fresh ? 1 : chat.failedAttempts + 1;
    const blockedUntil = attempts >= FAIL_LIMIT ? new Date(now + BLOCK_MS) : null;
    await this.dataSource.query(
      `UPDATE replay_chats
          SET "failedAttempts" = $2, "windowStartedAt" = $3, "blockedUntil" = $4, "updatedAt" = now()
        WHERE "chatId" = $1`,
      [chat.chatId, blockedUntil ? 0 : attempts, fresh ? new Date(now) : chat.windowStartedAt, blockedUntil],
    );
    return blockedUntil ? Math.ceil(BLOCK_MS / 60_000) : 0;
  }

  /* --------------------------------------------------------- Kod va video */

  private async onCode(chat: ChatRow, raw: string): Promise<void> {
    const t = replayTexts(chat.lang);
    const code = extractReplayCode(raw);
    if (!code) return this.say(chat, t.badFormat);
    const blocked = this.blockedMinutes(chat);
    if (blocked > 0) return this.say(chat, t.blocked(blocked));

    const video = await this.loadVideo('code', code);
    if (!video) {
      const minutes = await this.registerFailure(chat);
      return this.say(chat, minutes > 0 ? t.blocked(minutes) : t.notFound);
    }
    await this.dataSource.query(
      `UPDATE session_videos SET "requestCount" = "requestCount" + 1, "lastRequestedAt" = now() WHERE id = $1`,
      [video.id],
    );
    await this.presentVideo(chat, video, false);
  }

  private async loadVideo(by: 'code' | 'id', value: string | number): Promise<LoadedVideo | null> {
    const rows = (await this.dataSource.query(
      `SELECT v.id, v."clubId", v."sessionId", v.code, v."startedAt", v."endedAt", v."expiresAt",
              COALESCE(NULLIF(st."clubName", ''), c.name) AS "clubName",
              COALESCE(st.timezone, 'Asia/Tashkent') AS timezone,
              COALESCE(st."currencySymbol", '') AS "currencySymbol",
              s.status AS "sessionStatus", s."durationSeconds", s."totalAmount"
         FROM session_videos v
         JOIN clubs c ON c.id = v."clubId"
         JOIN sessions s ON s.id = v."sessionId"
         LEFT JOIN settings st ON st."clubId" = v."clubId"
        WHERE ${by === 'code' ? 'v.code = $1' : 'v.id = $1'}
        LIMIT 1`,
      [value],
    )) as Array<Record<string, unknown>>;
    const row = rows[0];
    if (!row) return null;
    const clips = await this.dataSource.getRepository(SessionVideoClip).find({
      where: { videoId: Number(row.id) },
      order: { startedAt: 'ASC', id: 'ASC' },
    });
    const video = {
      id: Number(row.id),
      clubId: Number(row.clubId),
      sessionId: Number(row.sessionId),
      code: String(row.code),
      startedAt: new Date(row.startedAt as string),
      endedAt: row.endedAt ? new Date(row.endedAt as string) : null,
      expiresAt: row.expiresAt ? new Date(row.expiresAt as string) : null,
      clubName: String(row.clubName ?? ''),
      timezone: String(row.timezone || 'Asia/Tashkent'),
      currencySymbol: String(row.currencySymbol ?? ''),
      sessionStatus: String(row.sessionStatus ?? ''),
      durationSeconds: row.durationSeconds == null ? null : Number(row.durationSeconds),
      totalAmount: row.totalAmount == null ? null : Number(row.totalAmount),
      clips,
    };
    return { ...video, state: summarizeVideo(video, clips) };
  }

  private card(lang: BotLang, video: LoadedVideo): string {
    const refs = partRefs(video.clips);
    const tables = [...new Set(video.clips.map((c) => c.tableName).filter((n): n is string => Boolean(n)))];
    const completed = video.sessionStatus === 'completed';
    return renderCard(lang, {
      clubName: video.clubName,
      timezone: video.timezone,
      currencySymbol: video.currencySymbol,
      code: video.code,
      tables,
      startedAt: video.startedAt,
      endedAt: video.endedAt,
      durationSeconds: completed ? video.durationSeconds : null,
      totalAmount: completed ? video.totalAmount : null,
      state: video.state,
      partsTotal: refs.length,
      videoSeconds: video.clips.filter((c) => c.state === 'recorded').reduce((n, c) => n + c.recordedSeconds, 0),
    });
  }

  /**
   * Video endi yo'q. Muddati tugagan yoki admin o'chirgan bo'lsa — «muddati tugagan»;
   * muddati hali bor-u, klub kompyuterida o'chib ketgan bo'lsa (disk to'lgan) — haqiqiy sabab.
   */
  private goneText(lang: BotLang, video: LoadedVideo): string {
    const t = replayTexts(lang);
    const lost = video.clips.length > 0 && video.clips.every((c) => c.error === 'data_lost');
    const early = !video.expiresAt || video.expiresAt.getTime() > Date.now();
    return lost && early ? t.lost : t.expired;
  }

  private async agentOnline(clubId: number): Promise<boolean> {
    const [row] = (await this.dataSource.query(`SELECT "lastSeenAt" FROM camera_agents WHERE "clubId" = $1`, [
      clubId,
    ])) as Array<{ lastSeenAt: Date | null }>;
    return Boolean(row?.lastSeenAt && Date.now() - new Date(row.lastSeenAt).getTime() < AGENT_ONLINE_MS);
  }

  /** Kartochka + video holatiga qarab: qism tugmalari / darhol yuborish / navbat */
  private async presentVideo(chat: ChatRow, video: LoadedVideo, readyNotice: boolean): Promise<void> {
    const t = replayTexts(chat.lang);
    const head = `${readyNotice ? `${t.ready}\n\n` : ''}${this.card(chat.lang, video)}`;
    switch (video.state) {
      case 'expired':
        return this.say(chat, `${head}\n\n${this.goneText(chat.lang, video)}`);
      case 'unavailable':
        return this.say(chat, `${head}\n\n${t.unavailable}`);
      case 'recording':
      case 'processing': {
        await this.addRequest(video, chat, null, -1);
        const offline = (await this.agentOnline(video.clubId)) ? '' : `\n${t.agentOffline}`;
        return this.say(chat, `${head}\n\n${video.state === 'recording' ? t.live : t.processing}${offline}`);
      }
      case 'ready':
      default: {
        const refs = partRefs(video.clips);
        if (refs.length === 0) return this.say(chat, `${head}\n\n${t.unavailable}`);
        if (refs.length === 1) {
          await this.say(chat, head);
          return this.deliverParts(chat, video, refs);
        }
        const multiTable = new Set(refs.map((r) => r.tableName)).size > 1;
        const shown = refs.length > MAX_KEYBOARD_PARTS ? refs.slice(-MAX_KEYBOARD_PARTS) : refs;
        const rows = shown.map((ref) => [
          { text: partButton(chat.lang, video.timezone, ref, multiTable), callback_data: partCallback(video.code, ref.clipId, ref.part) },
        ]);
        rows.push([{ text: t.sendAll, callback_data: allCallback(video.code) }]);
        return this.say(chat, `${head}\n\n${t.pickPart}`, { reply_markup: { inline_keyboard: rows } });
      }
    }
  }

  private async addRequest(video: LoadedVideo, chat: ChatRow, clipId: number | null, part: number): Promise<boolean> {
    const rows = (await this.dataSource.query(
      `INSERT INTO replay_requests ("videoId", "clipId", "partIndex", "clubId", "chatId", lang)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [video.id, clipId, part, video.clubId, chat.chatId, chat.lang],
    )) as Array<{ id: number }>;
    return rows.length > 0;
  }

  /** Qismlarni yuborish: file_id bor bo'lsa — darhol; yo'q bo'lsa — yozuvchidan yuklash navbati */
  private async deliverParts(chat: ChatRow, video: LoadedVideo, refs: PartRef[]): Promise<void> {
    const t = replayTexts(chat.lang);
    const api = this.api();
    if (!api) return;
    const pending: PartRef[] = [];
    for (const ref of refs) {
      const clip = video.clips.find((c) => c.id === ref.clipId);
      const part = clip?.parts?.[ref.part];
      if (!clip || !part) continue;
      if (part.fileId && part.kind) {
        void this.sendStoredPart(chat.chatId, chat.lang, video, ref, part, api);
      } else {
        pending.push(ref);
      }
    }
    if (pending.length === 0) return;

    const [{ waiting }] = (await this.dataSource.query(
      `SELECT COUNT(*)::int AS waiting FROM replay_requests WHERE "chatId" = $1 AND status = 'waiting'`,
      [chat.chatId],
    )) as Array<{ waiting: number }>;
    if (Number(waiting) + pending.length > MAX_WAITING_PER_CHAT) return this.say(chat, t.tooMany);

    for (const ref of pending) await this.addRequest(video, chat, ref.clipId, ref.part);
    const label = pending.length === 1 ? t.part(pending[0].index) : t.partsCount(pending.length);
    // Saytda ko'rilgan qismlar serverda bor — kompyuter kerak emas, darhol yuboriladi
    const cached = pending.map((ref) => this.media.get(ref.clipId, ref.part)).filter((entry) => entry && entry.clubId === video.clubId);
    const needsAgent = cached.length < pending.length;
    const offline = !needsAgent || (await this.agentOnline(video.clubId)) ? '' : `\n${t.agentOffline}`;
    await this.say(chat, `${t.preparing(label)}${offline}`);
    if (needsAgent) this.cameras.wake(video.clubId);
    for (const entry of cached) {
      if (!entry) continue;
      void this.deliverUpload({
        clubId: entry.clubId,
        clipId: entry.clipId,
        part: entry.part,
        filePath: entry.file,
        keepFile: true,
        durationSec: entry.durationSec,
        width: entry.width,
        height: entry.height,
      });
    }
    // Poyga: so'rov yozilguncha boshqa chat uchun qism yuklanib bo'lgan bo'lishi mumkin
    for (const ref of pending) await this.flushStored(ref.clipId, ref.part);
  }

  /** Saqlangan file_id bilan yuborish; file_id yaroqsiz bo'lsa — qayta yuklash navbatiga */
  private async sendStoredPart(
    chatId: string,
    lang: BotLang,
    video: LoadedVideo,
    ref: PartRef,
    part: ClipPart,
    api: ReplayBotApi,
  ): Promise<boolean> {
    const caption = partCaption(lang, video.clubName, video.timezone, video.code, ref);
    const result = await this.enqueue(chatId, () => api.sendStored(chatId, part.kind as MediaKind, part.fileId as string, { caption }));
    if (result?.ok) return true;
    if (result && !result.blocked && result.permanent) {
      // Masalan bot tokeni almashgan — eski file_id endi ishlamaydi: qayta yuklanadi
      await this.dataSource.query(
        `UPDATE session_video_clips
            SET parts = jsonb_set(parts, ARRAY[$2::text], (parts -> $3::int) || '{"fileId": null, "kind": null}'::jsonb),
                "updatedAt" = now()
          WHERE id = $1 AND jsonb_array_length(parts) > $3::int`,
        [ref.clipId, String(ref.part), ref.part],
      );
      await this.dataSource.query(
        `INSERT INTO replay_requests ("videoId", "clipId", "partIndex", "clubId", "chatId", lang)
         VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`,
        [video.id, ref.clipId, ref.part, video.clubId, chatId, lang],
      );
      this.cameras.wake(video.clubId);
    }
    return false;
  }

  /**
   * Qismning file_id si bor bo'lsa — shu qismni kutayotgan BARCHA so'rovlarni atomar
   * «egallab» (waiting -> sent) yuboradi. Ikki joydan bir vaqtda chaqirilsa ham har
   * so'rov bir marta yuboriladi.
   */
  private async flushStored(clipId: number, partIndex: number): Promise<void> {
    const api = this.api();
    if (!api) return;
    const [clip] = (await this.dataSource.query(`SELECT parts FROM session_video_clips WHERE id = $1`, [clipId])) as Array<{
      parts: ClipPart[];
    }>;
    const part = clip?.parts?.[partIndex];
    if (!part?.fileId || !part.kind) return;
    const claimed = returningRows<{ id: number; chatId: string; lang: string; videoId: number }>(
      await this.dataSource.query(
        `UPDATE replay_requests SET status = 'sent', "updatedAt" = now()
          WHERE "clipId" = $1 AND "partIndex" = $2 AND status = 'waiting'
          RETURNING id, "chatId", lang, "videoId"`,
        [clipId, partIndex],
      ),
    );
    if (claimed.length === 0) return;
    const video = await this.loadVideo('id', claimed[0].videoId);
    const ref = video ? partRefs(video.clips).find((r) => r.clipId === clipId && r.part === partIndex) : undefined;
    if (!video || !ref || video.state === 'expired') return;
    for (const req of claimed) {
      void this.sendStoredPart(String(req.chatId), botLang(req.lang), video, ref, part, api);
    }
  }

  /* ---------------------------------------------------------- Tugmalar */

  private async onCallback(cb: NonNullable<TgUpdate['callback_query']>): Promise<void> {
    const api = this.api();
    if (!api) return;
    if (cb.id) void api.answerCallback(cb.id).catch(() => undefined);
    if (cb.message?.chat?.type && cb.message.chat.type !== 'private') return;
    const chatId = String(cb.message?.chat?.id ?? cb.from?.id ?? '');
    if (!CHAT_ID_RE.test(chatId)) return;
    const parsed = parseCallback(cb.data);
    if (!parsed) return;
    const chat = await this.loadChat(chatId, cb.from?.language_code);

    if (parsed.kind === 'lang') {
      await this.dataSource.query(`UPDATE replay_chats SET lang = $2, "updatedAt" = now() WHERE "chatId" = $1`, [
        chatId,
        parsed.lang,
      ]);
      const t = replayTexts(parsed.lang);
      return this.say({ chatId }, `${t.languageSet}\n\n${t.askCode}`, { reply_markup: mainKeyboard(parsed.lang) });
    }

    const t = replayTexts(chat.lang);
    const video = await this.loadVideo('code', parsed.code);
    if (!video) return this.say(chat, t.notFound);
    if (video.state === 'expired') return this.say(chat, this.goneText(chat.lang, video));
    const refs = partRefs(video.clips);
    const chosen = parsed.kind === 'all' ? refs : refs.filter((r) => r.clipId === parsed.clipId && r.part === parsed.part);
    if (chosen.length === 0) return this.say(chat, t.unavailable);
    if (parsed.kind === 'all') await this.say(chat, t.sendingAll(chosen.length));
    await this.deliverParts(chat, video, chosen);
  }

  /* ----------------------------------------------- Yozuvchi yuklagan qism */

  /**
   * Klub kompyuteri qismni yukladi: kutayotgan birinchi chatga Telegramga yuklanadi
   * (file_id olinadi), qolganlarga file_id bilan bir zumda yuboriladi. Vaqtinchalik
   * fayl har holda o'chiriladi.
   */
  async deliverUpload(job: UploadedPartJob): Promise<void> {
    const key = `${job.clipId}:${job.part}`;
    const run = (this.partDeliveries.get(key) ?? Promise.resolve()).then(() => this.deliverUploadNow(job));
    this.partDeliveries.set(key, run);
    try {
      await run;
    } finally {
      if (this.partDeliveries.get(key) === run) this.partDeliveries.delete(key);
    }
  }

  private async deliverUploadNow(job: UploadedPartJob): Promise<void> {
    try {
      const api = this.api();
      if (!api) return;
      await this.withUploadSlot(() => this.uploadAndFlush(api, job));
    } catch (err) {
      this.logger.warn(`Qism yuborilmadi (clip=${job.clipId}#${job.part}): ${(err as Error).message}`);
    } finally {
      if (!job.keepFile) await fsp.rm(job.filePath, { force: true }).catch(() => undefined);
    }
  }

  private async uploadAndFlush(api: ReplayBotApi, job: UploadedPartJob): Promise<void> {
    const waiting = (await this.dataSource.query(
      `SELECT id, "chatId", lang, "videoId" FROM replay_requests
        WHERE "clipId" = $1 AND "partIndex" = $2 AND status = 'waiting'
        ORDER BY "createdAt" ASC, id ASC`,
      [job.clipId, job.part],
    )) as Array<{ id: number; chatId: string; lang: string; videoId: number }>;
    if (waiting.length === 0) return;

    const video = await this.loadVideo('id', waiting[0].videoId);
    const ref = video ? partRefs(video.clips).find((r) => r.clipId === job.clipId && r.part === job.part) : undefined;
    const clip = video?.clips.find((c) => c.id === job.clipId);
    if (!video || !ref || !clip || video.clubId !== job.clubId || video.state === 'expired') {
      await this.dataSource.query(
        `UPDATE replay_requests SET status = 'expired', error = 'unavailable', "updatedAt" = now()
          WHERE "clipId" = $1 AND "partIndex" = $2 AND status = 'waiting'`,
        [job.clipId, job.part],
      );
      return;
    }
    if (clip.parts[job.part]?.fileId) {
      await this.flushStored(job.clipId, job.part);
      return;
    }

    for (const req of waiting) {
      const chatId = String(req.chatId);
      const lang = botLang(req.lang);
      const meta: UploadMeta = {
        caption: partCaption(lang, video.clubName, video.timezone, video.code, ref),
        durationSec: job.durationSec ?? ref.to.getTime() / 1000 - ref.from.getTime() / 1000,
        width: job.width,
        height: job.height,
      };
      const result = await this.enqueue(chatId, async () => {
        void api.sendChatAction(chatId, 'upload_video').catch(() => undefined);
        let res = await api.upload(chatId, job.filePath, meta, false);
        // Video sifatida qabul qilinmadi (kodek/format) — fayl bo'lib yuboriladi
        if (!res.ok && res.permanent && !res.blocked) res = await api.upload(chatId, job.filePath, meta, true);
        return res;
      });
      const media = result?.ok ? mediaOf(result.result) : null;
      if (media) {
        await this.dataSource.query(
          `UPDATE session_video_clips
              SET parts = jsonb_set(parts, ARRAY[$2::text], (parts -> $3::int) || jsonb_build_object('fileId', $4::text, 'kind', $5::text)),
                  "updatedAt" = now()
            WHERE id = $1 AND jsonb_array_length(parts) > $3::int`,
          [job.clipId, String(job.part), job.part, media.fileId, media.kind],
        );
        await this.dataSource.query(`UPDATE replay_requests SET status = 'sent', "updatedAt" = now() WHERE id = $1`, [req.id]);
        // Qolgan (va shu orada qo'shilgan) so'rovlar — file_id bilan
        await this.flushStored(job.clipId, job.part);
        return;
      }
      if (result?.blocked) {
        await this.markRequest(req.id, 'failed', 'blocked');
        continue;
      }
      if (result?.permanent) {
        // Fayl Telegramga umuman o'tmadi — kutayotganlarning hammasiga xabar
        const failed = returningRows<{ chatId: string; lang: string }>(
          await this.dataSource.query(
            `UPDATE replay_requests SET status = 'failed', error = $3, "updatedAt" = now()
              WHERE "clipId" = $1 AND "partIndex" = $2 AND status = 'waiting'
              RETURNING "chatId", lang`,
            [job.clipId, job.part, (result.error ?? 'rejected').slice(0, 300)],
          ),
        );
        for (const f of failed) void this.say({ chatId: String(f.chatId) }, replayTexts(botLang(f.lang)).failed);
        return;
      }
      // Vaqtinchalik xato (tarmoq/429) — bu so'rov kutishda qoladi, keyingi chat sinab ko'riladi
    }
  }

  private async markRequest(id: number, status: 'sent' | 'failed' | 'expired', error: string | null): Promise<void> {
    await this.dataSource.query(
      `UPDATE replay_requests SET status = $2, error = $3, "updatedAt" = now() WHERE id = $1`,
      [id, status, error],
    );
  }

  /* ----------------------------------------------- Video tayyor bo'ldi */

  private async onVideosReady(videoIds: number[]): Promise<void> {
    if (!this.enabled) return;
    for (const videoId of videoIds) {
      const claimed = returningRows<{ chatId: string; lang: string }>(
        await this.dataSource.query(
          `UPDATE replay_requests SET status = 'sent', "updatedAt" = now()
            WHERE "videoId" = $1 AND "clipId" IS NULL AND status = 'waiting'
            RETURNING "chatId", lang`,
          [videoId],
        ),
      );
      if (claimed.length === 0) continue;
      const video = await this.loadVideo('id', videoId);
      if (!video) continue;
      for (const req of claimed) {
        const chat = await this.loadChat(String(req.chatId));
        await this.presentVideo({ ...chat, lang: botLang(req.lang) }, video, true);
      }
    }
  }

  /* ----------------------------------------------------- Fon tozalash */

  /**
   * Har daqiqada: uzoq kutib qolgan so'rovlar (klub kompyuteri oflayn) — mijozga
   * «hozircha tayyor bo'lmadi» xabari; file_id si bor, lekin yuborilmay qolgan
   * so'rovlar — yuboriladi (xavfsizlik to'ri).
   */
  @Interval(60_000)
  async sweep(): Promise<void> {
    if (this.sweeping || !this.enabled) return;
    this.sweeping = true;
    try {
      const timedOut = returningRows<{ chatId: string; lang: string; videoId: number }>(
        await this.dataSource.query(
          `UPDATE replay_requests SET status = 'expired', error = 'timeout', "updatedAt" = now()
            WHERE status = 'waiting'
              AND (("clipId" IS NOT NULL AND "createdAt" < $1) OR ("clipId" IS NULL AND "createdAt" < $2))
            RETURNING "chatId", lang, "videoId"`,
          [new Date(Date.now() - PART_WAIT_MS), new Date(Date.now() - NOTIFY_WAIT_MS)],
        ),
      );
      const notified = new Set<string>();
      for (const row of timedOut) {
        const key = `${row.chatId}:${row.videoId}`;
        if (notified.has(key)) continue;
        notified.add(key);
        void this.say({ chatId: String(row.chatId) }, replayTexts(botLang(row.lang)).timedOut);
      }

      // Qism endi yuborib bo'lmaydigan bo'lib qoldi (yozuv o'chgan, video o'chirilgan) — kutish shart emas
      const gone = returningRows<{ chatId: string; lang: string; videoId: number }>(
        await this.dataSource.query(
          `UPDATE replay_requests r SET status = 'expired', error = 'unavailable', "updatedAt" = now()
             FROM session_video_clips c
            WHERE c.id = r."clipId" AND r.status = 'waiting' AND r."partIndex" >= 0
              AND (c.state <> 'recorded' OR COALESCE((c.parts -> r."partIndex" ->> 'lost')::boolean, false))
            RETURNING r."chatId", r.lang, r."videoId"`,
        ),
      );
      for (const row of gone) {
        const key = `${row.chatId}:${row.videoId}`;
        if (notified.has(key)) continue;
        notified.add(key);
        void this.say({ chatId: String(row.chatId) }, replayTexts(botLang(row.lang)).expired);
      }

      const stuck = (await this.dataSource.query(
        `SELECT DISTINCT r."clipId", r."partIndex"
           FROM replay_requests r
           JOIN session_video_clips c ON c.id = r."clipId"
          WHERE r.status = 'waiting' AND r."partIndex" >= 0
            AND (c.parts -> r."partIndex" ->> 'fileId') IS NOT NULL
          LIMIT 50`,
      )) as Array<{ clipId: number; partIndex: number }>;
      for (const row of stuck) await this.flushStored(Number(row.clipId), Number(row.partIndex));
    } catch (err) {
      this.logger.warn(`Bot navbatini tozalash xatosi: ${(err as Error).message}`);
    } finally {
      this.sweeping = false;
    }
  }
}
