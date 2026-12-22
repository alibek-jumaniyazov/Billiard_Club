import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { CameraAgent } from '../../entities/camera-agent.entity';
import { ClipPart } from '../../entities/session-video-clip.entity';
import { CameraMediaService } from './camera-media.service';
import { CamerasService } from './cameras.service';
import { BeginPartUploadDto } from './dto/cameras.dto';
import { replayUploadDir } from './replay-bot.config';
import { ReplayBotService } from './replay-bot.service';

/**
 * Bitta bo'lak chegarasi: server oldidagi proksi (nginx `client_max_body_size`) katta
 * so'rovni 413 bilan qaytaradi — relizlar yuklashidagi bilan bir xil 4 MB.
 */
export const UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024;
/** Faoliyatsiz yuklash shuncha vaqtdan keyin o'chiriladi */
const STALE_MS = 10 * 60_000;
/** Server bo'yicha bir vaqtdagi yuklashlar (vaqtinchalik disk va xotira chegarasi) */
const MAX_ACTIVE_UPLOADS = 6;
const UPLOAD_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

interface UploadState {
  id: string;
  clubId: number;
  clipId: number;
  part: number;
  size: number;
  received: number;
  durationSec?: number;
  width?: number;
  height?: number;
  file: string;
  touchedAt: number;
}

/**
 * Klub kompyuteridan video qismini qabul qilish — bo'laklab (4 MB). Tayyor qism saytdagi
 * pleyer keshiga tushadi (vaqtincha, CameraMediaService) va kutayotgan bo'lsa bot uni
 * Telegramga yuboradi. Server videoni DOIMIY saqlamaydi: nusxa bir necha soatda o'chadi.
 *
 * Yuklash faqat kimdir shu qismni kutayotgan bo'lsa boshlanadi (botda mijoz yoki saytda
 * xodim) — klub interneti hech kim so'ramagan videolarga sarflanmaydi.
 */
@Injectable()
export class CameraUploadsService implements OnModuleInit {
  private readonly logger = new Logger(CameraUploadsService.name);
  private readonly uploads = new Map<string, UploadState>();
  private readonly dir: string;

  constructor(
    private readonly dataSource: DataSource,
    private readonly config: ConfigService,
    private readonly cameras: CamerasService,
    private readonly bot: ReplayBotService,
    private readonly media: CameraMediaService,
  ) {
    this.dir = replayUploadDir((key) => this.config.get<string>(key));
  }

  onModuleInit(): void {
    // Oldingi ishga tushishdan qolgan (yetkazilmay qolgan) fayllar
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      for (const name of fs.readdirSync(this.dir)) {
        if (name.endsWith('.part')) fs.rmSync(path.join(this.dir, name), { force: true });
      }
    } catch (err) {
      this.logger.warn(`Vaqtinchalik papka tayyorlanmadi: ${(err as Error).message}`);
    }
  }

  private hardLimit(): number {
    // Yozuvchi qism hajmini taxmin qiladi (MPEG-TS dan MP4 ga o'tishda biroz o'zgaradi)
    return this.cameras.maxPartBytes + 2 * 1024 * 1024;
  }

  async begin(agent: CameraAgent, dto: BeginPartUploadDto): Promise<{ uploadId: string; chunkBytes: number }> {
    const cached = this.media.get(dto.clipId, dto.part);
    if (cached && cached.clubId === agent.clubId) {
      // Nusxa serverda bor (saytda ko'rish uchun olingan) — qayta yuklash shart emas: bot shundan yuboradi
      if (this.bot.enabled) {
        void this.bot.deliverUpload({
          clubId: cached.clubId,
          clipId: cached.clipId,
          part: cached.part,
          filePath: cached.file,
          keepFile: true,
          durationSec: cached.durationSec,
          width: cached.width,
          height: cached.height,
        });
      }
      throw new ConflictException({ message: 'already_uploaded', code: 'already_uploaded' });
    }
    // Saytdagi pleyer kutyapti — bot sozlanmagan bo'lsa ham, Telegramga yuborilgan bo'lsa ham yuklanadi
    const web = this.media.isWanted(agent.clubId, dto.clipId, dto.part);
    if (!web && !this.bot.enabled) throw new ConflictException({ message: 'bot_disabled', code: 'bot_disabled' });
    if (dto.sizeBytes > this.hardLimit()) throw new BadRequestException({ message: 'too_large', code: 'too_large' });

    const [clip] = (await this.dataSource.query(
      `SELECT id, state, parts FROM session_video_clips WHERE id = $1 AND "clubId" = $2`,
      [dto.clipId, agent.clubId],
    )) as Array<{ id: number; state: string; parts: ClipPart[] }>;
    const part = clip?.parts?.[dto.part];
    if (!clip || clip.state !== 'recorded' || !part || part.lost) throw new NotFoundException({ message: 'unknown_part', code: 'unknown_part' });

    if (!web) {
      if (part.fileId) throw new ConflictException({ message: 'already_uploaded', code: 'already_uploaded' });
      const [{ waiting }] = (await this.dataSource.query(
        `SELECT COUNT(*)::int AS waiting FROM replay_requests
          WHERE "clipId" = $1 AND "partIndex" = $2 AND status = 'waiting'`,
        [dto.clipId, dto.part],
      )) as Array<{ waiting: number }>;
      if (Number(waiting) === 0) throw new ConflictException({ message: 'not_requested', code: 'not_requested' });
    }

    // Klubda bir vaqtda bitta yuklash: eskisi (uzilib qolgan) bekor qilinadi
    for (const existing of [...this.uploads.values()]) {
      if (existing.clubId === agent.clubId) this.drop(existing);
    }
    if (this.uploads.size >= MAX_ACTIVE_UPLOADS) {
      throw new HttpException({ message: 'busy', code: 'busy' }, HttpStatus.TOO_MANY_REQUESTS);
    }

    fs.mkdirSync(this.dir, { recursive: true });
    const id = randomUUID();
    const file = path.join(this.dir, `${id}.part`);
    fs.writeFileSync(file, Buffer.alloc(0), { mode: 0o600 });
    this.uploads.set(id, {
      id,
      clubId: agent.clubId,
      clipId: dto.clipId,
      part: dto.part,
      size: dto.sizeBytes,
      received: 0,
      durationSec: dto.durationSec,
      width: dto.width,
      height: dto.height,
      file,
      touchedAt: Date.now(),
    });
    return { uploadId: id, chunkBytes: UPLOAD_CHUNK_BYTES };
  }

  private find(agent: CameraAgent, uploadId: string): UploadState {
    const state = UPLOAD_ID_RE.test(uploadId) ? this.uploads.get(uploadId) : undefined;
    if (!state || state.clubId !== agent.clubId) throw new NotFoundException({ message: 'upload_not_found', code: 'upload_not_found' });
    return state;
  }

  /** Bo'lak qo'shish — takroriy (javobi yo'qolgan) bo'lak e'tiborsiz qoldiriladi */
  appendChunk(agent: CameraAgent, uploadId: string, offset: number, chunk: Buffer): { received: number; size: number } {
    const state = this.find(agent, uploadId);
    if (!Number.isInteger(offset) || offset < 0) throw new BadRequestException({ message: 'bad_offset', code: 'bad_offset' });
    if (offset === state.received && chunk.length > 0) {
      if (state.received + chunk.length > state.size) throw new BadRequestException({ message: 'overflow', code: 'overflow' });
      fs.appendFileSync(state.file, chunk);
      state.received += chunk.length;
    }
    state.touchedAt = Date.now();
    return { received: state.received, size: state.size };
  }

  /**
   * Yakunlash: to'liq fayl saytdagi pleyer keshiga ko'chadi va kutayotgan bo'lsa bot uni
   * Telegramga yuboradi (fonda). Keshga olinmasa — fayl yuborilgach o'chadi (avvalgidek).
   */
  complete(agent: CameraAgent, uploadId: string): { accepted: true } {
    const state = this.find(agent, uploadId);
    const actual = fs.existsSync(state.file) ? fs.statSync(state.file).size : -1;
    if (state.received !== state.size || actual !== state.size) {
      throw new BadRequestException({ message: 'incomplete', code: 'incomplete', received: state.received, size: state.size });
    }
    this.uploads.delete(state.id);
    const meta = {
      clubId: state.clubId,
      clipId: state.clipId,
      part: state.part,
      durationSec: state.durationSec,
      width: state.width,
      height: state.height,
    };
    const cached = this.media.store(meta, state.file);
    void this.bot.deliverUpload({ ...meta, filePath: cached?.file ?? state.file, keepFile: Boolean(cached) });
    return { accepted: true };
  }

  /** Pleyer uchun: shu qism hozir yuklanyaptimi va qancha keldi */
  progressOf(clubId: number, clipId: number, part: number): { received: number; size: number } | null {
    for (const state of this.uploads.values()) {
      if (state.clubId === clubId && state.clipId === clipId && state.part === part) {
        return { received: state.received, size: state.size };
      }
    }
    return null;
  }

  /** Klub kompyuteri hozir BOSHQA qismni yuklayapti (klubda bir vaqtda bitta yuklash) */
  busyWithOther(clubId: number, clipId: number, part: number): boolean {
    for (const state of this.uploads.values()) {
      if (state.clubId === clubId && (state.clipId !== clipId || state.part !== part)) return true;
    }
    return false;
  }

  private drop(state: UploadState): void {
    this.uploads.delete(state.id);
    fs.rmSync(state.file, { force: true });
  }

  @Interval(60_000)
  cleanupStale(): void {
    const now = Date.now();
    for (const state of [...this.uploads.values()]) {
      if (now - state.touchedAt > STALE_MS) this.drop(state);
    }
  }
}
