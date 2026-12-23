import type { CameraAudioState, SessionVideo, SessionVideoClipState, SessionVideoState } from '../types';
import type { DesktopCamera, DesktopCameraState } from '../offline/desktop';

/**
 * Kameralar (sinov rejimi) — sof yordamchilar: holat ranglari, hajm, kamera holati.
 * Sahifa (pages/Cameras.tsx), o'yin tarixi va chek shulardan foydalanadi.
 */

export const RETENTION_OPTIONS = [1, 3, 7, 14, 30, 60, 90] as const;

/** Ishlab chiqaruvchi nomi (brauzerda — desktop ro'yxatisiz); bridge/lib/cameras/camera-url.js bilan bir xil */
const VENDOR_LABELS: Record<string, string> = {
  hikvision: 'Hikvision',
  dahua: 'Dahua',
  uniview: 'Uniview',
  reolink: 'Reolink',
  tplink: 'TP-Link',
  custom: 'RTSP',
};

export const vendorLabelOf = (vendor: string, desktopVendors?: ReadonlyArray<{ id: string; label: string }>): string =>
  desktopVendors?.find((v) => v.id === vendor)?.label ?? VENDOR_LABELS[vendor] ?? vendor;

/** Kamera manzili ro'yxatda: sinov kamerasida — yo'q, maxsus RTSP da — faqat host */
export const cameraHostLabel = (vendor: string, host: string | null | undefined): string =>
  vendor === 'test' ? '' : String(host ?? '');

/** Hajm: 1536 -> "1.5 KB", 3.2e9 -> "3.0 GB" */
export const formatBytes = (bytes: number | null | undefined): string => {
  const n = Math.max(0, Number(bytes) || 0);
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = n;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? Math.round(value) : value.toFixed(value >= 100 ? 0 : 1)} ${units[unit]}`;
};

/** Video holati -> Tag rangi */
export const videoStateColor = (state: SessionVideoState): string =>
  ({ recording: 'red', processing: 'gold', ready: 'green', unavailable: 'default', expired: 'default' })[state] ?? 'default';

/** Kamera holati: yozmoqda / ulangan / ulanmagan / hali tekshirilmagan */
export type CameraLiveState = 'recording' | 'online' | 'offline' | 'unknown';

export const cameraLiveState = (state: Pick<DesktopCameraState, 'online' | 'recording'> | null | undefined): CameraLiveState => {
  if (!state) return 'unknown';
  if (state.recording) return 'recording';
  if (state.online === true) return 'online';
  if (state.online === false) return 'offline';
  return 'unknown';
};

/** H.265 (HEVC) — ba'zi telefonlarda Telegram videosi ochilmasligi mumkin */
export const isHevc = (codec: string | null | undefined): boolean => /^(hevc|h265|h\.265)$/i.test(String(codec ?? ''));

/** Kamera ovoz kodeki (ffmpeg nomi) -> odamga tushunarli; bridge/lib/cameras/ffmpeg.js bilan bir xil */
export const audioCodecLabel = (codec: string | null | undefined): string => {
  const c = String(codec ?? '').toLowerCase();
  if (!c) return '';
  if (c === 'pcm_mulaw') return 'G.711μ';
  if (c === 'pcm_alaw') return 'G.711A';
  if (c.startsWith('adpcm_g726')) return 'G.726';
  if (c === 'g722' || c === 'adpcm_g722') return 'G.722';
  if (c === 'g723_1') return 'G.723';
  if (c === 'g729') return 'G.729';
  if (c === 'aac') return 'AAC';
  if (c === 'opus') return 'Opus';
  if (c === 'mp2' || c === 'mp3') return c.toUpperCase();
  if (c.startsWith('pcm_')) return 'PCM';
  return c.toUpperCase().slice(0, 12);
};

const AUDIO_STATES: ReadonlySet<string> = new Set<CameraAudioState>(['on', 'none', 'off', 'failed']);

/**
 * Kamera ovoz holati ro'yxat uchun: yozuvchi xabari (yozib ko'rilgandan keyin), bo'lmasa
 * sozlama — o'chirilgan bo'lsa «off». Noma'lum (hali yozilmagan / eski dastur) — null.
 */
export const cameraAudioState = (
  reported: string | null | undefined,
  enabled?: boolean,
): CameraAudioState | null => {
  if (enabled === false) return 'off';
  return reported && AUDIO_STATES.has(reported) ? (reported as CameraAudioState) : null;
};

/** Desktopdagi kamera: sozlama + yozuvchi holati */
export const desktopAudioState = (camera: Pick<DesktopCamera, 'audio' | 'state'>): CameraAudioState | null =>
  cameraAudioState(camera.state?.audio, camera.audio);

/** Yozuvchi xabar qiladigan ma'lum xato kodlari (qolganlari — matn sifatida) */
const CLIP_ERRORS = new Set([
  'not_recorded',
  'no_camera',
  'ffmpeg_missing',
  'recording_disabled',
  'data_lost',
  'deleted',
  'invalid_parts',
  'disk_full',
]);

/** Bo'lak xatosi uchun i18n kalit (`cameras.err_*`) yoki null — matnni o'zini ko'rsatish */
export const clipErrorKey = (error: string | null | undefined): string | null =>
  error && CLIP_ERRORS.has(error) ? `cameras.err_${error}` : null;

/** Bo'lak tugagan, lekin video yo'q holatlari */
export const CLIP_PROBLEM_STATES: ReadonlySet<SessionVideoClipState> = new Set(['missing', 'failed', 'expired']);

/**
 * Holat yorlig'i (i18n kaliti). Saqlash muddati hali tugamagan-u, video klub kompyuteridan
 * o'chib ketgan bo'lsa (disk to'lgan) — «muddati o'tgan» emas, «saqlanmagan» (bot ham shunday aytadi).
 */
export const videoStateKey = (
  video: Pick<SessionVideo, 'state' | 'expiresAt'> & { clips: ReadonlyArray<{ error: string | null }> },
  now = Date.now(),
): string => {
  const lost =
    video.state === 'expired' &&
    video.clips.length > 0 &&
    video.clips.every((c) => c.error === 'data_lost') &&
    (!video.expiresAt || new Date(video.expiresAt).getTime() > now);
  return lost ? 'cameras.state_lost' : `cameras.state_${video.state}`;
};

/** Video yozilayotgan yoki tayyorlanayotgan bo'lsa — ro'yxat davriy yangilanadi */
export const videoIsLive = (video: Pick<SessionVideo, 'state'> | null | undefined): boolean =>
  video?.state === 'recording' || video?.state === 'processing';

/** Bot nomi havoladan: https://t.me/PrimeReplayBot?start=X -> PrimeReplayBot */
export const botUsernameOf = (botLink: string | null | undefined): string | null => {
  const m = /^https:\/\/t\.me\/([A-Za-z0-9_]{5,32})(?:\?|$)/.exec(String(botLink ?? ''));
  return m ? m[1] : null;
};

/** Daqiqa va soat bilan qisqa davomiylik: 4320 s -> { h: 1, m: 12 } */
export const splitDuration = (seconds: number): { h: number; m: number } => {
  const total = Math.max(0, Math.round(seconds / 60));
  return { h: Math.floor(total / 60), m: total % 60 };
};

/* ---------------------------------------------------------------- Saytdagi pleyer */

/** Pleyer ro'yxatidagi bitta qism (butun o'yin bo'yicha tartib — botdagi «3-qism» bilan bir xil) */
export interface PlayablePart {
  /** `${clipId}:${part}` */
  key: string;
  clipId: number;
  /** Bo'lak ichidagi tartib (0 dan) */
  part: number;
  /** O'yin bo'yicha tartib raqami (1 dan) */
  index: number;
  tableName: string | null;
  /** Haqiqiy vaqt oralig'i (ISO) */
  from: string;
  to: string;
  durationSec: number;
  sizeBytes: number;
  available: boolean;
}

/** Yozib bo'lingan bo'laklarning qismlari — vaqt bo'yicha (stol ko'chsa ham ketma-ket) */
export const videoParts = (video: Pick<SessionVideo, 'clips'>): PlayablePart[] => {
  const clips = video.clips
    .filter((c) => c.state === 'recorded' && (c.partList?.length ?? 0) > 0)
    .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt) || a.id - b.id);
  const out: PlayablePart[] = [];
  for (const clip of clips) {
    const start = Date.parse(clip.startedAt);
    (clip.partList ?? []).forEach((p, part) => {
      out.push({
        key: `${clip.id}:${part}`,
        clipId: clip.id,
        part,
        index: out.length + 1,
        tableName: clip.tableName,
        from: new Date(start + p.startSec * 1000).toISOString(),
        to: new Date(start + (p.startSec + p.durationSec) * 1000).toISOString(),
        durationSec: p.durationSec,
        sizeBytes: p.sizeBytes,
        available: p.available,
      });
    });
  }
  return out;
};

/** Berilgan qismdan keyingi (step=1) yoki oldingi (step=-1) ko'rsa bo'ladigan qism */
export const adjacentPart = (parts: readonly PlayablePart[], key: string | null, step: 1 | -1): PlayablePart | null => {
  const at = parts.findIndex((p) => p.key === key);
  if (at < 0) return null;
  for (let i = at + step; i >= 0 && i < parts.length; i += step) if (parts[i].available) return parts[i];
  return null;
};

const pad2 = (n: number) => String(n).padStart(2, '0');

/**
 * Qism vaqt oralig'i (mahalliy vaqt): «21:36–21:48». Qism bitta daqiqa ichida bo'lsa (masalan,
 * o'yin oxiridagi qisqa qism) — soniyalar bilan «21:36:09–21:36:52», aks holda «21:36–21:36» chiqardi.
 */
export const partTimeRange = (from: string, to: string): string => {
  const a = new Date(from);
  const b = new Date(to);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return '—';
  const hm = (d: Date) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const withSeconds = hm(a) === hm(b);
  const fmt = (d: Date) => (withSeconds ? `${hm(d)}:${pad2(d.getSeconds())}` : hm(d));
  return `${fmt(a)}–${fmt(b)}`;
};

/** Yuklash foizi (0–100); hajm noma'lum bo'lsa null */
export const uploadPercent = (received: number | null | undefined, size: number | null | undefined): number | null => {
  if (received == null || !size || size <= 0) return null;
  return Math.max(0, Math.min(100, Math.floor((received / size) * 100)));
};

/** Yuklab olinadigan fayl nomi: video-4PEA-3NQX-2.mp4 */
export const videoFileName = (displayCode: string, index: number): string =>
  `video-${displayCode.replace(/[^0-9A-Za-z-]/g, '')}-${index}.mp4`;
