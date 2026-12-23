import { createHash, randomBytes } from 'node:crypto';
import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import { returningRows } from '../../common/db/returning-rows';
import { PlatformConfigService } from '../../common/platform-config/platform-config.service';
import { CAMERA_AUDIO_STATES, CameraAgent, CameraAgentStatus, CameraAudioState } from '../../entities/camera-agent.entity';
import { ClipPart, ClipState, SessionVideoClip } from '../../entities/session-video-clip.entity';
import { SessionVideo } from '../../entities/session-video.entity';
import { CameraMediaService } from './camera-media.service';
import { CameraAgentReportDto, UpdateCameraSettingsDto } from './dto/cameras.dto';
import { formatReplayCode, generateReplayCode } from './replay-code';
import { replayBotConfig, replayDeepLink, replayMaxPartBytes } from './replay-bot.config';

export const DEFAULT_RETENTION_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
const TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;
/** Yozuvchi shundan uzoq jim bo'lsa — «oflayn» */
export const AGENT_ONLINE_MS = 90_000;
/** Yozuvchi umuman yozmagan bo'lak o'yin tugagach shuncha vaqtdan keyin «yozilmagan» */
const PENDING_GIVE_UP_MS = 6 * 60 * 60 * 1000;
/** Yozuvchiga bir so'rovda beriladigan bo'laklar chegarasi */
const MAX_STATE_CLIPS = 300;
/** Bir vaqtda beriladigan yuklash vazifalari (yozuvchi ularni navbat bilan bajaradi) */
const MAX_STATE_JOBS = 5;
/** Bitta klub uchun uzun-polling kutuvchilari chegarasi */
const MAX_WAITERS_PER_CLUB = 4;
/** «Tirik» belgisini DB ga yozish oralig'i (har so'rovda yozmaslik uchun) */
const TOUCH_EVERY_MS = 20_000;

export interface AgentStateClip {
  id: number;
  tableId: number;
  tableName: string | null;
  startedAt: string;
  endedAt: string | null;
}

export interface AgentStatePayload {
  enabled: boolean;
  retentionDays: number;
  maxPartBytes: number;
  clips: AgentStateClip[];
  jobs: Array<{ clipId: number; part: number }>;
}

/** Tarix/chek uchun video holati (bitta so'z) */
export type VideoSummaryState = 'recording' | 'processing' | 'ready' | 'unavailable' | 'expired';

export interface SessionVideoSummary {
  sessionId: number;
  code: string;
  displayCode: string;
  state: VideoSummaryState;
  botLink: string | null;
  startedAt: string;
  endedAt: string | null;
  expiresAt: string | null;
  requestCount: number;
  clips: Array<{
    id: number;
    tableId: number;
    tableName: string | null;
    startedAt: string;
    endedAt: string | null;
    state: ClipState;
    recordedSeconds: number;
    sizeBytes: number;
    parts: number;
    /** Saytdagi pleyer uchun qismlar (vaqt bo'lak boshidan sekundlarda) */
    partList: Array<{ startSec: number; durationSec: number; sizeBytes: number; available: boolean }>;
    error: string | null;
  }>;
}

interface SessionRow {
  id: number;
  status: string;
  startTime: Date;
  endTime: Date | null;
  tableId: number;
}

interface SegmentRow {
  id: number;
  tableId: number;
  tableName: string | null;
  startedAt: Date;
  endedAt: Date | null;
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const iso = (value: Date | string | null | undefined): string | null =>
  value ? new Date(value).toISOString() : null;
const LIVE_STATES: readonly ClipState[] = ['pending', 'recording'];

/** Bo'laklar holatidan bitta umumiy holat */
export function summarizeVideo(
  video: { endedAt: Date | null; expiresAt: Date | null },
  clips: Array<{ state: ClipState }>,
  now = Date.now(),
): VideoSummaryState {
  if (video.expiresAt && video.expiresAt.getTime() <= now) return 'expired';
  if (clips.length > 0 && clips.every((c) => c.state === 'expired')) return 'expired';
  const live = clips.some((c) => LIVE_STATES.includes(c.state));
  if (live) return video.endedAt ? 'processing' : 'recording';
  if (clips.some((c) => c.state === 'recorded')) return 'ready';
  return 'unavailable';
}

/**
 * Yozuvchi yuborgan qismlar ro'yxatini tekshiradi: vaqt bo'yicha o'sib boradi, bir-birini
 * qoplamaydi, har biri chegaradan katta emas. Yaroqsiz bo'lsa — null.
 */
export function sanitizeParts(
  parts: Array<{ startSec: number; durationSec: number; sizeBytes: number }> | undefined,
  maxPartBytes: number,
): ClipPart[] | null {
  if (!parts || parts.length === 0) return null;
  const out: ClipPart[] = [];
  let cursor = 0;
  for (const p of parts) {
    const startSec = Math.round(Number(p.startSec) * 10) / 10;
    const durationSec = Math.round(Number(p.durationSec) * 10) / 10;
    const sizeBytes = Math.round(Number(p.sizeBytes));
    if (!Number.isFinite(startSec) || !Number.isFinite(durationSec) || !Number.isFinite(sizeBytes)) return null;
    if (startSec < cursor - 1 || durationSec <= 0 || sizeBytes <= 0 || sizeBytes > maxPartBytes) return null;
    out.push({ startSec, durationSec, sizeBytes, fileId: null, kind: null });
    cursor = startSec + durationSec;
  }
  return out;
}

/**
 * O'YIN VIDEOSI — server yadrosi.
 *
 *  1) O'yin bilan moslash (reconcile): sessiya boshlanganda (kamerali stolda, yozuvchi
 *     ulangan va «video yozish» yoqilgan bo'lsa) kodli video yaratiladi, har segment
 *     (stol) uchun bo'lak; o'yin ko'chsa — eski bo'lak yopilib yangisi ochiladi; tugasa —
 *     yopiladi va saqlash muddati hisoblanadi; bekor qilinsa — video o'chadi.
 *     Moslash IDEMPOTENT: holat har safar sessiya va segmentlardan qayta hisoblanadi.
 *  2) Yozuvchi protokoli: uzun-polling holati (qaysi bo'laklarni yozish, qaysi qismlarni
 *     yuklash) va hisobot (kameralar holati, yozilgan bo'laklar, qismlar ro'yxati).
 *  3) Admin paneli: ulash (token), sozlamalar, tarixdagi video holati, o'chirish.
 *
 * Sessiya oqimidan chaqiriladigan metodlar HECH QACHON throw qilmaydi.
 */
@Injectable()
export class CamerasService {
  private readonly logger = new Logger(CamerasService.name);
  private readonly waiters = new Map<number, Set<() => void>>();
  /** Sessiya bo'yicha ketma-ketlik: bir sessiyaning moslashlari ustma-ust tushmaydi */
  private readonly chains = new Map<number, Promise<void>>();
  private readonly readyListeners = new Set<(videoIds: number[]) => void>();
  private readonly lastTouch = new Map<number, number>();
  private sweeping = false;
  /** Bir xil fon xatosi (masalan migratsiya bajarilmagan) — soatiga bir marta logga */
  private lastSweepWarn: { message: string; at: number } | null = null;

  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(CameraAgent) private readonly agents: Repository<CameraAgent>,
    @InjectRepository(SessionVideo) private readonly videos: Repository<SessionVideo>,
    @InjectRepository(SessionVideoClip) private readonly clips: Repository<SessionVideoClip>,
    private readonly platformConfig: PlatformConfigService,
    private readonly config: ConfigService,
    private readonly media: CameraMediaService,
  ) {}

  /* ------------------------------------------------------------ Umumiy */

  get maxPartBytes(): number {
    return replayMaxPartBytes((key) => this.config.get<string>(key));
  }

  private botUsername(): string | null {
    return replayBotConfig((key) => this.config.get<string>(key))?.username ?? null;
  }

  /** Video tayyor bo'ldi (barcha bo'laklar yakunlandi) — bot «xabar ber» so'rovlarini bajaradi */
  onVideosReady(listener: (videoIds: number[]) => void): () => void {
    this.readyListeners.add(listener);
    return () => this.readyListeners.delete(listener);
  }

  private emitReady(videoIds: number[]): void {
    if (videoIds.length === 0) return;
    for (const listener of [...this.readyListeners]) {
      try {
        listener(videoIds);
      } catch (err) {
        this.logger.warn(`Video tayyorligi tinglovchisi xatosi: ${(err as Error).message}`);
      }
    }
  }

  /* ------------------------------------------------- O'yin bilan moslash */

  /**
   * Sessiya o'zgardi (boshlandi / ko'chdi / tugadi / bekor qilindi). Fire-and-forget:
   * xato sessiya oqimiga ta'sir qilmaydi, faqat logga yoziladi.
   */
  onSessionChanged(clubId: number, sessionId: number): Promise<void> {
    const previous = this.chains.get(sessionId) ?? Promise.resolve();
    const next = previous
      .then(() => this.reconcile(clubId, sessionId))
      .catch((err) => {
        this.logger.warn(`O'yin videosini moslab bo'lmadi (session=${sessionId}): ${(err as Error).message}`);
      });
    this.chains.set(sessionId, next);
    void next.finally(() => {
      if (this.chains.get(sessionId) === next) this.chains.delete(sessionId);
    });
    return next;
  }

  private async recordingAllowed(agent: CameraAgent | null): Promise<boolean> {
    if (!agent || !agent.enabled || !agent.tokenHash) return false;
    const config = await this.platformConfig.get();
    return config.cameraBeta === true;
  }

  private async reconcile(clubId: number, sessionId: number): Promise<void> {
    const [session] = (await this.dataSource.query(
      `SELECT id, status, "startTime", "endTime", "tableId" FROM sessions WHERE id = $1 AND "clubId" = $2`,
      [sessionId, clubId],
    )) as SessionRow[];
    if (!session) return;

    let video = await this.videos.findOne({ where: { sessionId } });

    if (session.status === 'cancelled') {
      // Bekor qilingan o'yin — xato boshlangan: video ham, kod ham kerak emas
      if (video) {
        await this.videos.delete(video.id);
        this.wake(clubId);
      }
      return;
    }

    const live = session.status === 'active' || session.status === 'paused';
    // Videosiz tugagan o'yin yoki sinov rejimi o'chiq — ish yo'q (kamerasiz klublarda ortiqcha so'rovsiz)
    if (!video && (!live || (await this.platformConfig.get()).cameraBeta !== true)) return;
    const agent = await this.agents.findOne({ where: { clubId } });
    const covered = new Set((agent?.tableIds ?? []).map(Number));

    if (!video) {
      // Video faqat davom etayotgan o'yin uchun va kamerali stolda yaratiladi
      if (!covered.has(Number(session.tableId)) || !(await this.recordingAllowed(agent))) return;
      video = await this.createVideo(clubId, sessionId, new Date(session.startTime));
      if (!video) return;
    }

    const segments = (await this.dataSource.query(
      `SELECT s.id, s."tableId", t.name AS "tableName", s."startedAt", s."endedAt"
         FROM session_segments s
         LEFT JOIN tables t ON t.id = s."tableId"
        WHERE s."sessionId" = $1
        ORDER BY s."startedAt" ASC, s.id ASC`,
      [sessionId],
    )) as SegmentRow[];

    const existing = await this.clips.find({ where: { videoId: video.id } });
    const bySegment = new Map(existing.map((clip) => [Number(clip.segmentId), clip]));
    const sessionEnd = live ? null : new Date(session.endTime ?? Date.now());
    let changed = false;

    for (const segment of segments) {
      const endedAt = segment.endedAt ? new Date(segment.endedAt) : sessionEnd;
      const clip = bySegment.get(Number(segment.id));
      if (!clip) {
        // Kamerasiz stolga ko'chgan bo'lak yozilmaydi
        if (!covered.has(Number(segment.tableId))) continue;
        await this.dataSource.query(
          `INSERT INTO session_video_clips ("videoId", "clubId", "segmentId", "tableId", "tableName", "startedAt", "endedAt")
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT ("segmentId") DO NOTHING`,
          [
            video.id,
            clubId,
            segment.id,
            segment.tableId,
            segment.tableName ? String(segment.tableName).slice(0, 100) : null,
            new Date(segment.startedAt),
            endedAt,
          ],
        );
        changed = true;
      } else if (!clip.endedAt && endedAt) {
        // Faqat ochiq bo'lak yopiladi — yopilgani qayta ochilmaydi
        await this.clips.update(clip.id, { endedAt });
        changed = true;
      }
    }

    if (!live && !video.endedAt) {
      const endedAt = sessionEnd ?? new Date();
      const retention = agent?.retentionDays ?? DEFAULT_RETENTION_DAYS;
      await this.videos.update(video.id, {
        endedAt,
        expiresAt: new Date(endedAt.getTime() + retention * DAY_MS),
      });
      changed = true;
      // Bo'laklari allaqachon yakunlangan (masalan hammasi «kamera yo'q») video ham tayyor
      await this.emitIfReady([video.id]);
    }

    if (changed) this.wake(clubId);
  }

  /** Noyob kod bilan video yaratadi (kod to'qnashsa — yangi kod; poygada — mavjudini oladi) */
  private async createVideo(clubId: number, sessionId: number, startedAt: Date): Promise<SessionVideo | null> {
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const rows = (await this.dataSource.query(
        `INSERT INTO session_videos ("clubId", "sessionId", "code", "startedAt")
         VALUES ($1, $2, $3, $4)
         ON CONFLICT DO NOTHING
         RETURNING id`,
        [clubId, sessionId, generateReplayCode(), startedAt],
      )) as Array<{ id: number }>;
      if (rows.length > 0) return this.videos.findOne({ where: { id: rows[0].id } });
      const existing = await this.videos.findOne({ where: { sessionId } });
      if (existing) return existing;
    }
    this.logger.error(`Video kodi yaratilmadi (session=${sessionId})`);
    return null;
  }

  /** Davom etayotgan o'yinlar — kamera yangi qo'shilgan stollarda ham yozuv boshlanadi */
  private async adoptLiveSessions(clubId: number, tableIds: number[]): Promise<void> {
    if (tableIds.length === 0) return;
    const rows = (await this.dataSource.query(
      `SELECT s.id FROM sessions s
        WHERE s."clubId" = $1 AND s.status IN ('active', 'paused') AND s."tableId" = ANY($2::int[])
          AND NOT EXISTS (SELECT 1 FROM session_videos v WHERE v."sessionId" = s.id)
        LIMIT 100`,
      [clubId, tableIds],
    )) as Array<{ id: number }>;
    for (const row of rows) await this.onSessionChanged(clubId, Number(row.id));
  }

  /** Berilgan videolardan tayyor bo'lganlari (o'yin tugagan, hamma bo'lak yakunlangan) */
  private async emitIfReady(videoIds: number[]): Promise<void> {
    if (videoIds.length === 0) return;
    const rows = (await this.dataSource.query(
      `SELECT v.id FROM session_videos v
        WHERE v.id = ANY($1::int[]) AND v."endedAt" IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM session_video_clips c
             WHERE c."videoId" = v.id AND c.state IN ('pending', 'recording')
          )`,
      [videoIds],
    )) as Array<{ id: number }>;
    this.emitReady(rows.map((r) => Number(r.id)));
  }

  /* ----------------------------------------------------- Uzun-polling */

  /** Klubdagi yozuvchining uzun-pollingini darhol uyg'otadi (hech qachon throw qilmaydi) */
  wake(clubId: number): void {
    const bucket = this.waiters.get(clubId);
    if (!bucket || bucket.size === 0) return;
    this.waiters.delete(clubId);
    for (const fn of [...bucket]) {
      try {
        fn();
      } catch {
        /* bitta kutuvchining xatosi qolganlariga halaqit bermasin */
      }
    }
  }

  waitForChange(clubId: number, ms: number): Promise<void> {
    const delay = Math.max(0, ms);
    return new Promise<void>((resolve) => {
      let bucket = this.waiters.get(clubId);
      if (bucket && bucket.size >= MAX_WAITERS_PER_CLUB) {
        const plain = setTimeout(resolve, delay);
        plain.unref?.();
        return;
      }
      if (!bucket) {
        bucket = new Set();
        this.waiters.set(clubId, bucket);
      }
      const owned = bucket;
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        owned.delete(finish);
        if (owned.size === 0 && this.waiters.get(clubId) === owned) this.waiters.delete(clubId);
        resolve();
      };
      const timer = setTimeout(finish, delay);
      timer.unref?.();
      owned.add(finish);
    });
  }

  /* --------------------------------------------------- Yozuvchi (agent) */

  async requireAgent(token: string | undefined): Promise<CameraAgent> {
    if (typeof token !== 'string' || !TOKEN_RE.test(token)) throw new UnauthorizedException();
    const agent = await this.agents.findOne({ where: { tokenHash: sha256(token) } });
    if (!agent) throw new UnauthorizedException();
    return agent;
  }

  /** «Tirik» belgisi — har so'rovda emas, TOUCH_EVERY_MS da bir (xato javobni buzmaydi) */
  async touchAgent(agent: CameraAgent, ip: string | null): Promise<void> {
    const now = Date.now();
    if (now - (this.lastTouch.get(agent.id) ?? 0) < TOUCH_EVERY_MS) return;
    this.lastTouch.set(agent.id, now);
    try {
      await this.agents.update(agent.id, { lastSeenAt: new Date(now), lastIp: ip ? ip.slice(0, 64) : null });
    } catch (err) {
      this.logger.warn(`Yozuvchi belgisi yozilmadi: ${(err as Error).message}`);
    }
  }

  async agentState(agent: CameraAgent): Promise<{ version: string; payload: AgentStatePayload }> {
    const fresh = (await this.agents.findOne({ where: { id: agent.id } })) ?? agent;
    const config = await this.platformConfig.get();
    const enabled = config.cameraBeta === true && fresh.enabled && Boolean(fresh.tokenHash);

    const clipRows = (await this.dataSource.query(
      `SELECT id, "tableId", "tableName", "startedAt", "endedAt"
         FROM session_video_clips
        WHERE "clubId" = $1 AND state IN ('pending', 'recording')
        ORDER BY "startedAt" DESC
        LIMIT ${MAX_STATE_CLIPS}`,
      [fresh.clubId],
    )) as Array<{ id: number; tableId: number; tableName: string | null; startedAt: Date; endedAt: Date | null }>;

    const jobRows = (await this.dataSource.query(
      `SELECT r."clipId", r."partIndex", c.parts, MIN(r."createdAt") AS first
         FROM replay_requests r
         JOIN session_video_clips c ON c.id = r."clipId"
        WHERE r."clubId" = $1 AND r.status = 'waiting' AND r."partIndex" >= 0 AND c.state = 'recorded'
        GROUP BY r."clipId", r."partIndex", c.parts
        ORDER BY first ASC
        LIMIT ${MAX_STATE_JOBS * 4}`,
      [fresh.clubId],
    )) as Array<{ clipId: number; partIndex: number; parts: ClipPart[] }>;

    const botJobs = jobRows
      .filter((row) => {
        const part = Array.isArray(row.parts) ? row.parts[row.partIndex] : undefined;
        return Boolean(part) && !part?.fileId && !part?.lost;
      })
      .map((row) => ({ clipId: Number(row.clipId), part: Number(row.partIndex) }));

    // Saytdagi pleyer kutayotgan qismlar — birinchi navbatda (xodim ekranda kutyapti).
    // Telegramga yuborilgan bo'lsa ham kerak: saytga nusxa faqat kompyuterdan keladi.
    const wanted = this.media.wantedFor(fresh.clubId);
    let webJobs: Array<{ clipId: number; part: number }> = [];
    if (wanted.length > 0) {
      const rows = (await this.dataSource.query(
        `SELECT id, parts, error FROM session_video_clips
          WHERE "clubId" = $1 AND state = 'recorded' AND id = ANY($2::int[])`,
        [fresh.clubId, [...new Set(wanted.map((w) => w.clipId))]],
      )) as Array<{ id: number; parts: ClipPart[]; error: string | null }>;
      const byId = new Map(rows.map((row) => [Number(row.id), row]));
      webJobs = wanted.filter((w) => {
        const row = byId.get(w.clipId);
        const part = Array.isArray(row?.parts) ? row.parts[w.part] : undefined;
        return Boolean(part) && !part?.lost && row?.error !== 'data_lost';
      });
    }
    const seenJobs = new Set<string>();
    const jobs = [...webJobs, ...botJobs]
      .filter((job) => {
        const key = `${job.clipId}:${job.part}`;
        if (seenJobs.has(key)) return false;
        seenJobs.add(key);
        return true;
      })
      .slice(0, MAX_STATE_JOBS);

    const payload: AgentStatePayload = {
      enabled,
      retentionDays: fresh.retentionDays,
      maxPartBytes: this.maxPartBytes,
      clips: clipRows
        .map((row) => ({
          id: Number(row.id),
          tableId: Number(row.tableId),
          tableName: row.tableName ?? null,
          startedAt: iso(row.startedAt)!,
          endedAt: iso(row.endedAt),
        }))
        .reverse(),
      // Yuklash vazifalari «video yozish» o'chiq bo'lsa ham beriladi: avval yozilgan
      // o'yinlarni mijozlar baribir so'raydi
      jobs,
    };
    const version = createHash('sha1').update(JSON.stringify(payload)).digest('hex').slice(0, 16);
    return { version, payload };
  }

  /**
   * Yozuvchi hisoboti: kameralar holati va bo'laklar. Javob — kompyuterdan o'chirilishi
   * kerak bo'lgan bo'laklar (`drop`): server bilmaydigan, muddati o'tgan yoki o'chirilgan.
   */
  async agentReport(agent: CameraAgent, dto: CameraAgentReportDto, ip: string | null): Promise<{ drop: number[] }> {
    const clubId = agent.clubId;

    /*
     * 1) Holat. Hisobot QISMAN bo'lishi mumkin (masalan faqat bo'laklar): yuborilmagan
     *    maydon (kameralar, disk, ffmpeg) avvalgi qiymatida qoladi.
     */
    const patch: Partial<CameraAgent> = {
      lastSeenAt: new Date(),
      lastIp: ip ? ip.slice(0, 64) : null,
      agentVersion: dto.agentVersion.slice(0, 40),
    };
    let added: number[] = [];
    if (dto.cameras !== undefined || dto.ffmpeg !== undefined || dto.disk !== undefined || dto.hostname !== undefined) {
      const status: CameraAgentStatus = { ...(agent.status ?? {}) };
      if (dto.hostname !== undefined) status.hostname = dto.hostname.slice(0, 100);
      if (dto.ffmpeg) status.ffmpeg = { ok: dto.ffmpeg.ok, version: dto.ffmpeg.version ?? null, error: dto.ffmpeg.error ?? null };
      if (dto.disk) status.disk = { ...dto.disk };
      if (dto.cameras) {
        // Faqat shu klub stollari qabul qilinadi
        const cameras = dto.cameras.slice(0, 64);
        const claimed = [...new Set(cameras.flatMap((c) => c.tableIds ?? []).map(Number).filter(Number.isInteger))];
        const clubTables = claimed.length
          ? ((await this.dataSource.query(`SELECT id FROM tables WHERE "clubId" = $1 AND id = ANY($2::int[])`, [
              clubId,
              claimed,
            ])) as Array<{ id: number }>)
          : [];
        const valid = new Set(clubTables.map((t) => Number(t.id)));
        const tableIds = [...valid].sort((a, b) => a - b);
        status.cameras = cameras.map((c) => ({
          id: c.id,
          name: c.name,
          vendor: c.vendor,
          // Ehtiyot chorasi: manzilda login/parol bo'lsa ham serverga tushmasin
          host: c.host.replace(/^[a-z]+:\/\//i, '').replace(/^[^@/]*@/, '').slice(0, 255),
          tableIds: (c.tableIds ?? []).map(Number).filter((id) => valid.has(id)),
          online: c.online,
          recording: c.recording,
          lastError: c.lastError ?? null,
          codec: c.codec ?? null,
          width: c.width ?? null,
          height: c.height ?? null,
          audio: c.audio && CAMERA_AUDIO_STATES.has(c.audio) ? (c.audio as CameraAudioState) : null,
          audioCodec: c.audioCodec ? c.audioCodec.slice(0, 20) : null,
        }));
        const before = new Set((agent.tableIds ?? []).map(Number));
        added = tableIds.filter((id) => !before.has(id));
        patch.tableIds = tableIds;
      }
      patch.status = status;
    }
    await this.agents.update(agent.id, patch);
    this.lastTouch.set(agent.id, Date.now());

    /* 2) Bo'laklar */
    const reports = dto.clips ?? [];
    const touchedVideos = new Set<number>();
    if (reports.length > 0) {
      const ids = [...new Set(reports.map((r) => r.id))];
      const rows = await this.clips.find({ where: { id: In(ids), clubId } });
      const byId = new Map(rows.map((row) => [row.id, row]));
      const maxPart = this.maxPartBytes;
      for (const report of reports) {
        const clip = byId.get(report.id);
        if (!clip) continue;
        const patch = this.clipTransition(clip, report, maxPart);
        if (!patch) continue;
        await this.clips.update(clip.id, patch);
        Object.assign(clip, patch);
        touchedVideos.add(clip.videoId);
      }
    }

    /* 3) Kompyuterdagi keraksiz fayllar */
    let drop: number[] = [];
    const inventory = [...new Set((dto.inventory ?? []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    if (inventory.length > 0) {
      const keep = (await this.dataSource.query(
        `SELECT c.id FROM session_video_clips c
           JOIN session_videos v ON v.id = c."videoId"
          WHERE c."clubId" = $1 AND c.id = ANY($2::int[])
            AND c.state IN ('pending', 'recording', 'recorded')
            AND (v."expiresAt" IS NULL OR v."expiresAt" > now())`,
        [clubId, inventory],
      )) as Array<{ id: number }>;
      const keepSet = new Set(keep.map((r) => Number(r.id)));
      drop = inventory.filter((id) => !keepSet.has(id));
    }

    if (touchedVideos.size > 0) {
      await this.emitIfReady([...touchedVideos]);
      this.wake(clubId);
    }
    if (added.length > 0) void this.adoptLiveSessions(clubId, added).catch(() => undefined);
    return { drop };
  }

  /** Bo'lak holati o'tishi (null — o'zgarish yo'q). O'yin hali davom etsa yakuniy holat qabul qilinmaydi. */
  private clipTransition(
    clip: SessionVideoClip,
    report: NonNullable<CameraAgentReportDto['clips']>[number],
    maxPartBytes: number,
  ): Partial<SessionVideoClip> | null {
    const recordedSeconds = Math.max(0, Math.round(report.recordedSeconds));
    const sizeBytes = Math.max(0, Math.round(report.sizeBytes));
    const error = report.error ? report.error.slice(0, 300) : null;
    const ended = Boolean(clip.endedAt);

    if (clip.state === 'expired' || clip.state === 'missing' || clip.state === 'failed') {
      // Yakuniy holatlar qayta ochilmaydi — faqat «failed» dan keyin to'liq yozuv kelsa qabul qilinadi
      if (!(clip.state === 'failed' && report.state === 'recorded' && ended)) return null;
    }
    if (clip.state === 'recorded') {
      /*
       * Kompyuterdagi yozuv o'chgan (disk to'lgan yoki dastur qayta o'rnatilgan).
       * Telegramga yuklab bo'lingan qismlar file_id bilan yuborilaveradi; qolganlari
       * «yo'qolgan» bo'ladi. Birorta ham yuborib bo'ladigan qism qolmasa — muddati tugagan.
       */
      if (report.state !== 'failed' || report.error !== 'data_lost') return null;
      const parts = Array.isArray(clip.parts) ? clip.parts : [];
      if (clip.error === 'data_lost' && parts.every((p) => p.fileId || p.lost)) return null;
      const next = parts.map((p) => (p.fileId ? p : { ...p, lost: true }));
      // Bot file_id bilan yuboraveradi; «data_lost» — saytdagi pleyer kompyuterdan kutmasin
      if (next.some((p) => p.fileId)) return { parts: next, error: 'data_lost' };
      return { state: 'expired', error: 'data_lost', parts: next };
    }

    if (report.state === 'recording' || !ended) {
      if (clip.state !== 'pending' && clip.state !== 'recording') return null;
      if (clip.state === 'recording' && clip.recordedSeconds === recordedSeconds && Number(clip.sizeBytes) === sizeBytes) {
        return null;
      }
      return { state: 'recording', recordedSeconds, sizeBytes, error };
    }

    if (report.state === 'recorded') {
      const parts = sanitizeParts(report.parts, maxPartBytes);
      if (!parts) return { state: 'failed', recordedSeconds, sizeBytes, error: 'invalid_parts' };
      return { state: 'recorded', recordedSeconds, sizeBytes, error: null, parts };
    }
    return { state: report.state, recordedSeconds, sizeBytes, error: error ?? report.state };
  }

  /* ------------------------------------------------------- Admin paneli */

  private publicAgent(agent: CameraAgent) {
    return {
      connected: Boolean(agent.tokenHash),
      enabled: agent.enabled,
      retentionDays: agent.retentionDays,
      online: agent.lastSeenAt ? Date.now() - new Date(agent.lastSeenAt).getTime() < AGENT_ONLINE_MS : false,
      lastSeenAt: iso(agent.lastSeenAt),
      agentVersion: agent.agentVersion,
      tableIds: agent.tableIds ?? [],
      status: agent.status ?? {},
    };
  }

  async overview(clubId: number) {
    const [config, agent] = await Promise.all([
      this.platformConfig.get(),
      this.agents.findOne({ where: { clubId } }),
    ]);
    const [stats] = (await this.dataSource.query(
      `SELECT COUNT(*)::int AS videos,
              COUNT(*) FILTER (WHERE "requestCount" > 0)::int AS requested
         FROM session_videos
        WHERE "clubId" = $1 AND "createdAt" > now() - interval '7 days'`,
      [clubId],
    )) as Array<{ videos: number; requested: number }>;
    const username = this.botUsername();
    return {
      beta: config.cameraBeta === true,
      bot: { enabled: Boolean(username), username },
      agent: agent ? this.publicAgent(agent) : null,
      stats: { videos7d: Number(stats?.videos ?? 0), requested7d: Number(stats?.requested ?? 0) },
    };
  }

  /** Yangi token (eskisi darhol bekor): kompyuterni ulash yoki qayta ulash */
  async issueToken(clubId: number): Promise<{ token: string }> {
    const config = await this.platformConfig.get();
    if (config.cameraBeta !== true) throw new ForbiddenException({ key: 'cameras.betaDisabled' });
    const token = randomBytes(32).toString('base64url');
    await this.dataSource.query(
      `INSERT INTO camera_agents ("clubId", "enabled", "tokenHash", "retentionDays")
       VALUES ($1, true, $2, $3)
       ON CONFLICT ("clubId") DO UPDATE SET "tokenHash" = EXCLUDED."tokenHash", "enabled" = true, "updatedAt" = now()`,
      [clubId, sha256(token), DEFAULT_RETENTION_DAYS],
    );
    this.wake(clubId);
    return { token };
  }

  async updateSettings(clubId: number, dto: UpdateCameraSettingsDto) {
    const agent = await this.agents.findOne({ where: { clubId } });
    if (!agent) throw new NotFoundException({ key: 'cameras.notConnected' });
    const patch: Partial<CameraAgent> = {};
    if (dto.enabled !== undefined) patch.enabled = dto.enabled;
    if (dto.retentionDays !== undefined) patch.retentionDays = dto.retentionDays;
    if (Object.keys(patch).length > 0) await this.agents.update(agent.id, patch);
    this.wake(clubId);
    return this.publicAgent({ ...agent, ...patch } as CameraAgent);
  }

  /** Kompyuterni uzish: token bekor, yozish to'xtaydi (mavjud videolar saqlanib qoladi) */
  async disconnect(clubId: number): Promise<void> {
    await this.agents.update(
      { clubId },
      { tokenHash: null, enabled: false, tableIds: [], status: {}, lastSeenAt: null },
    );
    this.wake(clubId);
  }

  /** Tarix sahifasidagi o'yinlar uchun video holati (faqat videosi borlar qaytadi) */
  async sessionVideos(clubId: number, sessionIds: number[]): Promise<SessionVideoSummary[]> {
    const ids = [...new Set(sessionIds.filter((id) => Number.isInteger(id) && id > 0))].slice(0, 100);
    if (ids.length === 0) return [];
    const videos = await this.videos.find({ where: { clubId, sessionId: In(ids) } });
    if (videos.length === 0) return [];
    const clips = await this.clips.find({
      where: { videoId: In(videos.map((v) => v.id)) },
      order: { startedAt: 'ASC', id: 'ASC' },
    });
    const username = this.botUsername();
    return videos.map((video) => {
      const own = clips.filter((c) => c.videoId === video.id);
      return {
        sessionId: video.sessionId,
        code: video.code,
        displayCode: formatReplayCode(video.code),
        state: summarizeVideo(video, own),
        botLink: username ? replayDeepLink(username, video.code) : null,
        startedAt: iso(video.startedAt)!,
        endedAt: iso(video.endedAt),
        expiresAt: iso(video.expiresAt),
        requestCount: video.requestCount,
        clips: own.map((c) => ({
          id: c.id,
          tableId: c.tableId,
          tableName: c.tableName,
          startedAt: iso(c.startedAt)!,
          endedAt: iso(c.endedAt),
          state: c.state,
          recordedSeconds: c.recordedSeconds,
          sizeBytes: Number(c.sizeBytes),
          parts: Array.isArray(c.parts) ? c.parts.length : 0,
          partList: (Array.isArray(c.parts) ? c.parts : []).map((p, index) => ({
            startSec: p.startSec,
            durationSec: p.durationSec,
            sizeBytes: p.sizeBytes,
            available:
              c.state === 'recorded' &&
              (Boolean(this.media.get(c.id, index)) || (!p.lost && c.error !== 'data_lost')),
          })),
          error: c.error,
        })),
      };
    });
  }

  /** Mijoz so'rovi bilan videoni o'chirish (maxfiylik): kompyuterdan ham o'chadi */
  async deleteVideo(clubId: number, sessionId: number): Promise<void> {
    const video = await this.videos.findOne({ where: { clubId, sessionId } });
    if (!video) throw new NotFoundException({ key: 'cameras.videoNotFound' });
    const clipIds = (await this.clips.find({ where: { videoId: video.id }, select: { id: true } })).map((c) => c.id);
    await this.dataSource.transaction(async (manager) => {
      await manager.query(
        `UPDATE session_video_clips SET state = 'expired', parts = '[]'::jsonb, error = 'deleted', "updatedAt" = now()
          WHERE "videoId" = $1`,
        [video.id],
      );
      await manager.query(
        `UPDATE session_videos SET "expiresAt" = LEAST(COALESCE("expiresAt", now()), now()), "updatedAt" = now() WHERE id = $1`,
        [video.id],
      );
      await manager.query(
        `UPDATE replay_requests SET status = 'expired', error = 'deleted', "updatedAt" = now()
          WHERE "videoId" = $1 AND status = 'waiting'`,
        [video.id],
      );
    });
    // Saytdagi pleyer uchun serverga olingan nusxa ham darhol o'chadi
    this.media.dropClips(clipIds);
    this.wake(clubId);
  }

  /* -------------------------------------------------------- Fon tozalash */

  /**
   * Har daqiqada:
   *  - o'yin tugaganiga ko'p bo'lgan, lekin yozuvchi umuman tegmagan bo'laklar — «yozilmagan»;
   *  - saqlash muddati o'tgan videolar — «muddati tugagan» (file_id lar ham unutiladi).
   */
  @Interval(60_000)
  async sweep(): Promise<void> {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      const gaveUp = returningRows<{ videoId: number; clubId: number }>(
        await this.dataSource.query(
          `UPDATE session_video_clips
              SET state = 'missing', error = 'not_recorded', "updatedAt" = now()
            WHERE state = 'pending' AND "endedAt" IS NOT NULL AND "endedAt" < $1
            RETURNING "videoId", "clubId"`,
          [new Date(Date.now() - PENDING_GIVE_UP_MS)],
        ),
      );
      const expired = returningRows<{ id: number; clubId: number }>(
        await this.dataSource.query(
          `UPDATE session_video_clips c
              SET state = 'expired', parts = '[]'::jsonb, "updatedAt" = now()
             FROM session_videos v
            WHERE v.id = c."videoId" AND v."expiresAt" IS NOT NULL AND v."expiresAt" <= now()
              AND c.state <> 'expired'
            RETURNING c.id, c."clubId"`,
        ),
      );
      this.media.dropClips(expired.map((r) => Number(r.id)));
      const clubs = new Set([...gaveUp, ...expired].map((r) => Number(r.clubId)));
      for (const clubId of clubs) this.wake(clubId);
      if (gaveUp.length > 0) await this.emitIfReady([...new Set(gaveUp.map((r) => Number(r.videoId)))]);
    } catch (err) {
      const message = (err as Error).message;
      const now = Date.now();
      if (!this.lastSweepWarn || this.lastSweepWarn.message !== message || now - this.lastSweepWarn.at > 3_600_000) {
        this.lastSweepWarn = { message, at: now };
        this.logger.warn(`Video tozalash xatosi: ${message}`);
      }
    } finally {
      this.sweeping = false;
    }
  }
}
