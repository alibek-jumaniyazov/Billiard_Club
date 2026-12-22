import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { replayUploadDir, replayWebCacheBytes, replayWebCacheMs } from './replay-bot.config';

/**
 * Xodim pleyerda qismni ochdi — shu vaqt davomida yozuvchidan shu qism kutiladi
 * (kompyuter boshqa qismni yuklayotgan bo'lsa ham navbat yo'qolmasin).
 */
export const DEMAND_TTL_MS = 10 * 60_000;
/** Pleyer havolasining umri (keshdagi qismdan uzoq yashamaydi) */
export const MEDIA_LINK_TTL_MS = 3 * 60 * 60_000;
/** Yangi olingan qism hajm chegarasi sababli darhol o'chirilmaydi (hozir ko'rilayotgan bo'lishi mumkin) */
const FRESH_MS = 10 * 60_000;
const FILE_RE = /^(\d{1,10})_(\d{1,12})_(\d{1,4})\.mp4$/;
const TOKEN_RE = /^(\d{1,10})-(\d{1,12})-(\d{1,4})-(\d{9,11})-([0-9a-f]{32})$/;

export interface CachedPart {
  clubId: number;
  clipId: number;
  part: number;
  file: string;
  sizeBytes: number;
  storedAt: number;
  usedAt: number;
  durationSec?: number;
  width?: number;
  height?: number;
}

export interface CachedPartMeta {
  clubId: number;
  clipId: number;
  part: number;
  durationSec?: number;
  width?: number;
  height?: number;
}

interface Demand {
  clubId: number;
  clipId: number;
  part: number;
  since: number;
  touchedAt: number;
}

const keyOf = (clipId: number, part: number) => `${clipId}:${part}`;

/**
 * SAYTDA KO'RISH uchun video qismlari keshi va imzoli havolalar.
 *
 * Video klub kompyuterida turadi. Xodim o'yin tarixida pleyerni ochsa, qism «kerak» deb
 * belgilanadi: yozuvchi uni (botdagi bilan bir xil yo'l bilan) serverga yuklaydi, server
 * nusxani shu yerda VAQTINCHA saqlaydi (standart 6 soat, umumiy hajm chegarasi bilan) va
 * pleyerga HTTP Range bilan beradi. Bot uchun yuklangan qism ham shu yerga tushadi —
 * keyin saytda ham, botda ham qayta yuklamasdan beriladi.
 *
 * `<video>` sarlavha (Authorization) yubora olmaydi, shuning uchun havola IMZOLANGAN:
 * klub, bo'lak, qism va muddat HMAC bilan bog'langan — boshqa qismga yoki klubga
 * o'zgartirib bo'lmaydi, muddati o'tgach ishlamaydi.
 *
 * Holat bitta jarayon xotirasida (yuklash holati kabi) — server bitta nusxada ishlaydi.
 */
@Injectable()
export class CameraMediaService implements OnModuleInit {
  private readonly logger = new Logger(CameraMediaService.name);
  private readonly entries = new Map<string, CachedPart>();
  private readonly demand = new Map<string, Demand>();
  private readonly signingKey: Buffer;
  readonly dir: string;
  readonly ttlMs: number;
  readonly maxBytes: number;
  /** Soat (testlar uchun almashtiriladi) */
  now: () => number = Date.now;

  constructor(private readonly config: ConfigService) {
    const get = (key: string) => this.config.get<string>(key);
    this.dir = path.join(replayUploadDir(get), 'web');
    this.ttlMs = replayWebCacheMs(get);
    this.maxBytes = replayWebCacheBytes(get);
    const secret = String(get('JWT_SECRET') ?? '').trim();
    // JWT siridan alohida kalit hosil qilinadi: qayta ishga tushganda havolalar eskirmaydi
    this.signingKey = secret ? createHmac('sha256', secret).update('camera-media/v1').digest() : randomBytes(32);
  }

  onModuleInit(): void {
    this.load();
  }

  /** Oldingi ishga tushishdan qolgan nusxalar: muddati o'tganlari o'chadi, qolganlari ishlatiladi */
  private load(): void {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const now = this.now();
      for (const name of fs.readdirSync(this.dir)) {
        const file = path.join(this.dir, name);
        const match = FILE_RE.exec(name);
        try {
          const stat = fs.statSync(file);
          if (!match || !stat.isFile() || now - stat.mtimeMs >= this.ttlMs) {
            fs.rmSync(file, { force: true });
            continue;
          }
          const [clubId, clipId, part] = [Number(match[1]), Number(match[2]), Number(match[3])];
          this.entries.set(keyOf(clipId, part), {
            clubId,
            clipId,
            part,
            file,
            sizeBytes: stat.size,
            storedAt: stat.mtimeMs,
            usedAt: stat.mtimeMs,
          });
        } catch {
          /* bitta fayl xatosi qolganlariga halaqit bermasin */
        }
      }
      this.enforceLimit();
    } catch (err) {
      this.logger.warn(`Video keshi tayyorlanmadi: ${(err as Error).message}`);
    }
  }

  /* --------------------------------------------------------------- Kesh */

  /** Keshdagi qism (muddati o'tgan yoki fayli yo'qolgan bo'lsa — null) */
  get(clipId: number, part: number): CachedPart | null {
    const key = keyOf(clipId, part);
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (this.now() - entry.storedAt >= this.ttlMs || !fs.existsSync(entry.file)) {
      this.remove(key);
      return null;
    }
    return entry;
  }

  /**
   * Yuklab bo'lingan qismni keshga ko'chiradi (o'sha papka ichida — rename).
   * Xato bo'lsa null: chaqiruvchi faylni avvalgidek ishlatib, o'zi o'chiradi.
   */
  store(meta: CachedPartMeta, tempFile: string): CachedPart | null {
    const key = keyOf(meta.clipId, meta.part);
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const file = path.join(this.dir, `${meta.clubId}_${meta.clipId}_${meta.part}.mp4`);
      // Eski nusxa (bo'lsa) shu nom bilan almashadi; rename xato bersa — eskisi kuchda qoladi
      fs.renameSync(tempFile, file);
      const now = this.now();
      const entry: CachedPart = {
        clubId: meta.clubId,
        clipId: meta.clipId,
        part: meta.part,
        file,
        sizeBytes: fs.statSync(file).size,
        storedAt: now,
        usedAt: now,
        ...(meta.durationSec ? { durationSec: meta.durationSec } : {}),
        ...(meta.width ? { width: meta.width } : {}),
        ...(meta.height ? { height: meta.height } : {}),
      };
      this.entries.set(key, entry);
      this.demand.delete(key);
      this.enforceLimit(key);
      return entry;
    } catch (err) {
      this.logger.warn(`Video qismi keshga olinmadi (bo'lak #${meta.clipId}): ${(err as Error).message}`);
      return null;
    }
  }

  /** O'yin videosi o'chirildi yoki muddati tugadi — server nusxasi ham darhol o'chadi */
  dropClips(clipIds: number[]): void {
    if (clipIds.length === 0) return;
    const ids = new Set(clipIds.map(Number));
    for (const [key, entry] of [...this.entries]) if (ids.has(entry.clipId)) this.remove(key);
    for (const [key, item] of [...this.demand]) if (ids.has(item.clipId)) this.demand.delete(key);
  }

  /** Keshning umumiy hajmi (bayt) */
  usedBytes(): number {
    let total = 0;
    for (const entry of this.entries.values()) total += entry.sizeBytes;
    return total;
  }

  private remove(key: string): void {
    const entry = this.entries.get(key);
    this.entries.delete(key);
    if (entry) {
      try {
        fs.rmSync(entry.file, { force: true });
      } catch {
        /* ochiq fayl (Windows) — keyingi tozalashda yana urinamiz */
      }
    }
  }

  /** Hajm chegarasi: eng uzoq ishlatilmaganlari o'chadi; yangilari oxirgi navbatda */
  private enforceLimit(keep?: string): void {
    let total = this.usedBytes();
    if (total <= this.maxBytes) return;
    const now = this.now();
    const order = [...this.entries.entries()]
      .filter(([key]) => key !== keep)
      .sort(([, a], [, b]) => {
        const freshA = now - a.storedAt < FRESH_MS ? 1 : 0;
        const freshB = now - b.storedAt < FRESH_MS ? 1 : 0;
        return freshA - freshB || a.usedAt - b.usedAt;
      });
    for (const [key, entry] of order) {
      if (total <= this.maxBytes) break;
      this.remove(key);
      total -= entry.sizeBytes;
    }
  }

  /* -------------------------------------------- Saytdan ko'rish so'rovi */

  /** Qism kerak (pleyer ochildi). Yangi so'rov bo'lsa true — yozuvchini uyg'otish kerak */
  want(clubId: number, clipId: number, part: number): boolean {
    const key = keyOf(clipId, part);
    const now = this.now();
    const existing = this.demand.get(key);
    if (existing && existing.clubId === clubId && now - existing.touchedAt < DEMAND_TTL_MS) {
      existing.touchedAt = now;
      return false;
    }
    this.demand.set(key, { clubId, clipId, part, since: now, touchedAt: now });
    return true;
  }

  isWanted(clubId: number, clipId: number, part: number): boolean {
    const item = this.demand.get(keyOf(clipId, part));
    return Boolean(item && item.clubId === clubId && this.now() - item.touchedAt < DEMAND_TTL_MS);
  }

  /** Yozuvchi uchun: saytda kutilayotgan (hali keshda yo'q) qismlar, eng eskisi birinchi */
  wantedFor(clubId: number): Array<{ clipId: number; part: number }> {
    const now = this.now();
    return [...this.demand.values()]
      .filter((item) => item.clubId === clubId && now - item.touchedAt < DEMAND_TTL_MS)
      .filter((item) => !this.get(item.clipId, item.part))
      .sort((a, b) => a.since - b.since)
      .map((item) => ({ clipId: item.clipId, part: item.part }));
  }

  release(clipId: number, part: number): void {
    this.demand.delete(keyOf(clipId, part));
  }

  /* ----------------------------------------------------- Imzoli havola */

  private signature(clubId: number, clipId: number, part: number, exp: number): string {
    return createHmac('sha256', this.signingKey).update(`${clubId}.${clipId}.${part}.${exp}`).digest('hex').slice(0, 32);
  }

  /** Pleyer havolasi tokeni: keshdagi nusxa yashaguncha (ko'pi bilan MEDIA_LINK_TTL_MS) */
  sign(entry: CachedPart): { token: string; expiresAt: string } {
    const until = Math.min(this.now() + MEDIA_LINK_TTL_MS, entry.storedAt + this.ttlMs);
    const exp = Math.floor(until / 1000);
    return {
      token: `${entry.clubId}-${entry.clipId}-${entry.part}-${exp}-${this.signature(entry.clubId, entry.clipId, entry.part, exp)}`,
      expiresAt: new Date(exp * 1000).toISOString(),
    };
  }

  verify(token: string | undefined): { clubId: number; clipId: number; part: number } | null {
    const match = typeof token === 'string' ? TOKEN_RE.exec(token) : null;
    if (!match) return null;
    const [clubId, clipId, part, exp] = [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])];
    if (exp * 1000 <= this.now()) return null;
    const expected = Buffer.from(this.signature(clubId, clipId, part, exp), 'hex');
    const given = Buffer.from(match[5], 'hex');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    return { clubId, clipId, part };
  }

  /** Havola bo'yicha fayl: imzo, muddat va klub mosligi tekshiriladi */
  resolve(token: string | undefined): CachedPart | null {
    const ref = this.verify(token);
    if (!ref) return null;
    const entry = this.get(ref.clipId, ref.part);
    if (!entry || entry.clubId !== ref.clubId) return null;
    entry.usedAt = this.now();
    return entry;
  }

  /* --------------------------------------------------------- Tozalash */

  @Interval(60_000)
  sweep(): void {
    const now = this.now();
    for (const [key, entry] of [...this.entries]) {
      if (now - entry.storedAt >= this.ttlMs || !fs.existsSync(entry.file)) this.remove(key);
    }
    for (const [key, item] of [...this.demand]) {
      if (now - item.touchedAt >= DEMAND_TTL_MS) this.demand.delete(key);
    }
  }
}
