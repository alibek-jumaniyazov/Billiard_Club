import * as os from 'node:os';
import * as path from 'node:path';

/**
 * O'YIN VIDEOSI BOTI sozlamasi (ixtiyoriy — bo'lmasa video yozilaveradi, faqat bot
 * orqali berish o'chiq turadi va panelda «bot sozlanmagan» ko'rinadi).
 *
 *   REPLAY_TELEGRAM_BOT_TOKEN       — @BotFather bergan token
 *   REPLAY_TELEGRAM_BOT_USERNAME    — bot nomi (chekdagi QR havolasi uchun)
 *   REPLAY_TELEGRAM_WEBHOOK_SECRET  — webhook maxfiy sarlavhasi (32+ belgi)
 *   REPLAY_TELEGRAM_API_BASE        — ixtiyoriy: o'z Bot API serveringiz (local Bot API
 *                                     2000 MB gacha fayl qabul qiladi)
 *   REPLAY_MAX_PART_MB              — ixtiyoriy: bitta video qismining chegarasi (MB)
 *   REPLAY_UPLOAD_DIR               — ixtiyoriy: vaqtinchalik papka (yuklanayotgan qismlar va
 *                                     saytdagi pleyer keshi `web/`); bo'sh — tizim temp
 *   REPLAY_WEB_CACHE_HOURS          — ixtiyoriy: saytda ko'rish uchun serverga olingan qism
 *                                     shuncha soatdan keyin o'chadi (standart 6)
 *   REPLAY_WEB_CACHE_MB             — ixtiyoriy: shu keshning umumiy hajmi chegarasi (standart 1024)
 */
export const REPLAY_BOT_TOKEN_RE = /^[0-9]+:[A-Za-z0-9_-]{20,}$/;
export const REPLAY_BOT_USERNAME_RE = /^[A-Za-z][A-Za-z0-9_]{4,31}$/;
export const REPLAY_BOT_SECRET_RE = /^[A-Za-z0-9_-]{32,256}$/;

export const OFFICIAL_TELEGRAM_API = 'https://api.telegram.org';
const MB = 1024 * 1024;
/** Rasmiy Bot API fayl yuklash chegarasi 50 MB — zaxira bilan 45 MB */
export const DEFAULT_PART_BYTES = 45 * MB;
const OFFICIAL_MAX_PART_BYTES = 49 * MB;
const CUSTOM_MAX_PART_BYTES = 1900 * MB;

export interface ReplayBotConfig {
  token: string;
  username: string;
  secret: string;
  apiBase: string;
}

/**
 * ConfigService Joi bilan tekshirilgan qiymatni QAYTA TURLAB beradi: `Joi.number()` kalitlari
 * (REPLAY_MAX_PART_MB, REPLAY_WEB_CACHE_*) satr emas, son bo'lib keladi — shuning uchun String().
 */
const clean = (value: unknown) => (value == null ? '' : String(value)).trim();

function apiBaseOf(get: (key: string) => string | undefined): string {
  const raw = clean(get('REPLAY_TELEGRAM_API_BASE')).replace(/\/+$/, '');
  if (!raw) return OFFICIAL_TELEGRAM_API;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return OFFICIAL_TELEGRAM_API;
    return raw;
  } catch {
    return OFFICIAL_TELEGRAM_API;
  }
}

export function replayBotConfig(get: (key: string) => string | undefined): ReplayBotConfig | null {
  const token = clean(get('REPLAY_TELEGRAM_BOT_TOKEN'));
  const username = clean(get('REPLAY_TELEGRAM_BOT_USERNAME')).replace(/^@/, '');
  const secret = clean(get('REPLAY_TELEGRAM_WEBHOOK_SECRET'));
  if (!REPLAY_BOT_TOKEN_RE.test(token) || !REPLAY_BOT_USERNAME_RE.test(username) || !REPLAY_BOT_SECRET_RE.test(secret)) {
    return null;
  }
  return { token, username, secret, apiBase: apiBaseOf(get) };
}

/** Bitta qism chegarasi (bayt): rasmiy API da 49 MB dan oshmaydi */
export function replayMaxPartBytes(get: (key: string) => string | undefined): number {
  const official = apiBaseOf(get) === OFFICIAL_TELEGRAM_API;
  const mb = Number(clean(get('REPLAY_MAX_PART_MB')));
  if (!Number.isFinite(mb) || mb < 5) return DEFAULT_PART_BYTES;
  return Math.min(Math.round(mb * MB), official ? OFFICIAL_MAX_PART_BYTES : CUSTOM_MAX_PART_BYTES);
}

/** Vaqtinchalik papka: yuklanayotgan qismlar (`*.part`) va saytdagi pleyer keshi (`web/`) */
export function replayUploadDir(get: (key: string) => string | undefined): string {
  const configured = clean(get('REPLAY_UPLOAD_DIR'));
  return path.resolve(configured || path.join(os.tmpdir(), 'billiardclub-replay-uploads'));
}

export const DEFAULT_WEB_CACHE_HOURS = 6;
export const DEFAULT_WEB_CACHE_MB = 1024;

/** Saytda ko'rish keshidagi qismning umri (ms): 1–72 soat */
export function replayWebCacheMs(get: (key: string) => string | undefined): number {
  const hours = Number(clean(get('REPLAY_WEB_CACHE_HOURS')));
  const value = Number.isFinite(hours) && hours >= 1 ? Math.min(hours, 72) : DEFAULT_WEB_CACHE_HOURS;
  return Math.round(value * 60 * 60 * 1000);
}

/** Saytda ko'rish keshining umumiy hajmi (bayt): 100 MB – 100 GB */
export function replayWebCacheBytes(get: (key: string) => string | undefined): number {
  const mb = Number(clean(get('REPLAY_WEB_CACHE_MB')));
  const value = Number.isFinite(mb) && mb >= 100 ? Math.min(mb, 102_400) : DEFAULT_WEB_CACHE_MB;
  return Math.round(value * MB);
}

/** Chekdagi QR / tarixdagi havola: bot kodni o'zi qabul qiladi */
export const replayDeepLink = (username: string, code: string): string =>
  `https://t.me/${username}?start=${code}`;
