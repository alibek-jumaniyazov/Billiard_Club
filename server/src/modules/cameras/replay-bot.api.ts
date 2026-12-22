import { promises as fsp } from 'node:fs';

/**
 * O'yin videosi botining Telegram Bot API mijozi.
 *
 * Ikki xil chaqiruv: JSON (xabar, tugma javobi, file_id bo'yicha qayta yuborish) va
 * multipart (videoni birinchi marta yuklash). Xatolar turi bilan qaytadi:
 *  - blocked   — foydalanuvchi botni bloklagan / chat yo'q (qayta urinilmaydi);
 *  - permanent — 4xx (masalan fayl yaroqsiz) — qayta urinish foyda bermaydi;
 *  - vaqtinchalik — 429 / 5xx / tarmoq: qisqa kutish bilan qayta urinish.
 * Token hech qachon logga yozilmaydi (URL da bor — xato matniga qo'shilmaydi).
 */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface TgMessage {
  message_id: number;
  video?: { file_id: string };
  animation?: { file_id: string };
  document?: { file_id: string };
}

export interface TgResult<T = unknown> {
  ok: boolean;
  result?: T;
  status: number;
  error?: string;
  blocked?: boolean;
  permanent?: boolean;
}

interface TgBody {
  ok?: boolean;
  result?: unknown;
  description?: string;
  parameters?: { retry_after?: number };
}

export type MediaKind = 'video' | 'animation' | 'document';

export interface UploadMeta {
  caption: string;
  durationSec?: number;
  width?: number;
  height?: number;
  replyMarkup?: unknown;
}

const JSON_TIMEOUT_MS = 15_000;
/** 50 MB gacha fayl sekin internetda ham yuklanib ulgursin */
const UPLOAD_TIMEOUT_MS = 5 * 60_000;
const MAX_ATTEMPTS = 3;
const MAX_RETRY_AFTER_MS = 30_000;
const BLOCKED_RE = /bot was blocked|user is deactivated|chat not found|bot can't initiate|not a member/i;

/** Yuborilgan xabardan file_id va turini oladi */
export function mediaOf(message: TgMessage | undefined): { fileId: string; kind: MediaKind } | null {
  if (!message) return null;
  if (message.video?.file_id) return { fileId: message.video.file_id, kind: 'video' };
  if (message.animation?.file_id) return { fileId: message.animation.file_id, kind: 'animation' };
  if (message.document?.file_id) return { fileId: message.document.file_id, kind: 'document' };
  return null;
}

export class ReplayBotApi {
  constructor(
    private readonly token: string,
    private readonly apiBase: string,
    private readonly fetchImpl: FetchLike,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  private url(method: string): string {
    return `${this.apiBase}/bot${this.token}/${method}`;
  }

  private async once<T>(method: string, init: RequestInit, timeoutMs: number): Promise<TgResult<T> & { retryAfter?: number }> {
    try {
      const res = await this.fetchImpl(this.url(method), { ...init, signal: AbortSignal.timeout(timeoutMs) });
      const body = (await res.json().catch(() => null)) as TgBody | null;
      if (res.status === 200 && body?.ok) return { ok: true, status: 200, result: body.result as T };
      const error = (body?.description ?? `HTTP ${res.status}`).slice(0, 200);
      const blocked = res.status === 403 || BLOCKED_RE.test(error);
      return {
        ok: false,
        status: res.status,
        error,
        blocked,
        permanent: blocked || (res.status >= 400 && res.status < 500 && res.status !== 429),
        retryAfter: body?.parameters?.retry_after,
      };
    } catch {
      // Tarmoq/timeout — URL (token bilan) xato matniga tushmasin
      return { ok: false, status: 0, error: 'network error' };
    }
  }

  private async withRetry<T>(run: () => Promise<TgResult<T> & { retryAfter?: number }>, attempts = MAX_ATTEMPTS): Promise<TgResult<T>> {
    let last: TgResult<T> = { ok: false, status: 0, error: 'unknown' };
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const result = await run();
      if (result.ok || result.permanent) return result;
      last = result;
      if (attempt === attempts) break;
      if (result.status === 429 && result.retryAfter && result.retryAfter * 1000 <= MAX_RETRY_AFTER_MS) {
        await this.sleep(result.retryAfter * 1000);
      } else {
        await this.sleep(800 * attempt);
      }
    }
    return last;
  }

  call<T = unknown>(method: string, payload: Record<string, unknown>): Promise<TgResult<T>> {
    return this.withRetry(() =>
      this.once<T>(
        method,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) },
        JSON_TIMEOUT_MS,
      ),
    );
  }

  sendMessage(chatId: string, html: string, extra: Record<string, unknown> = {}): Promise<TgResult<TgMessage>> {
    return this.call<TgMessage>('sendMessage', {
      chat_id: chatId,
      text: html,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      ...extra,
    });
  }

  answerCallback(callbackId: string, text?: string): Promise<TgResult> {
    return this.call('answerCallbackQuery', { callback_query_id: callbackId, ...(text ? { text } : {}) });
  }

  sendChatAction(chatId: string, action: 'upload_video' | 'typing'): Promise<TgResult> {
    return this.call('sendChatAction', { chat_id: chatId, action });
  }

  /** Avval yuklangan faylni file_id bo'yicha yuborish (bir zumda, qayta yuklashsiz) */
  sendStored(chatId: string, kind: MediaKind, fileId: string, meta: UploadMeta): Promise<TgResult<TgMessage>> {
    const method = kind === 'video' ? 'sendVideo' : kind === 'animation' ? 'sendAnimation' : 'sendDocument';
    return this.call<TgMessage>(method, {
      chat_id: chatId,
      [kind]: fileId,
      caption: meta.caption,
      parse_mode: 'HTML',
      ...(kind === 'video' ? { supports_streaming: true } : {}),
      ...(meta.replyMarkup ? { reply_markup: meta.replyMarkup } : {}),
    });
  }

  /**
   * Faylni birinchi marta yuklaydi. `asDocument` — video sifatida qabul qilinmasa
   * (format/kodek) ikkinchi urinish fayl bo'lib boradi.
   */
  async upload(chatId: string, filePath: string, meta: UploadMeta, asDocument = false): Promise<TgResult<TgMessage>> {
    const data = await fsp.readFile(filePath);
    const build = () => {
      const form = new FormData();
      form.set('chat_id', chatId);
      form.set('caption', meta.caption);
      form.set('parse_mode', 'HTML');
      if (meta.replyMarkup) form.set('reply_markup', JSON.stringify(meta.replyMarkup));
      const blob = new Blob([new Uint8Array(data)], { type: 'video/mp4' });
      if (asDocument) {
        form.set('document', blob, 'oyin-videosi.mp4');
      } else {
        form.set('video', blob, 'oyin-videosi.mp4');
        form.set('supports_streaming', 'true');
        if (meta.durationSec) form.set('duration', String(Math.max(1, Math.round(meta.durationSec))));
        if (meta.width) form.set('width', String(meta.width));
        if (meta.height) form.set('height', String(meta.height));
      }
      return form;
    };
    return this.withRetry(
      () => this.once<TgMessage>(asDocument ? 'sendDocument' : 'sendVideo', { method: 'POST', body: build() }, UPLOAD_TIMEOUT_MS),
      2,
    );
  }
}
