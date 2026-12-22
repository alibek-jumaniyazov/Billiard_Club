/**
 * DESKTOP QOBIQ KO'PRIGI — veb-ilova tomonidagi yagona kirish nuqtasi.
 *
 * Qobiq (desktop/preload.js) `window.billiardclubDesktop` ni ochadi. Brauzerda
 * u YO'Q, shuning uchun bu yerdagi hamma narsa ixtiyoriy tekshiriladi va
 * brauzerda jimgina "desktop emas" degan javob beradi.
 *
 * Tur e'loni ATAYLAB shu yerda — bitta joyda: ilgari u ConnectionContext
 * ichida turardi va yangilanish API si qo'shilganda ikkita fayl bir xil
 * global interfeysni har xil e'lon qilib, TS to'qnashuvi chiqarardi.
 */

/** Avtomatik yangilanish holati (desktop/main.js dan keladi) */
export type DesktopUpdateState =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'uptodate'
  | 'error';

export interface DesktopUpdateStatus {
  state: DesktopUpdateState;
  /** Yangi versiya raqami — 'available' va 'ready' holatlarida */
  version?: string;
  /** Yuklab olish foizi — 'downloading' holatida */
  percent?: number;
  /** Xato matni — 'error' holatida */
  message?: string;
  /** Foydalanuvchi o'zi boshlagan tekshiruv (menyu) — faqat shunda xabar chiqadi */
  manual?: boolean;
}

/* ------------------------------------------------------------------ */
/*  Chiroq markazi (kassa kompyuterining o'zi relelarni boshqaradi)     */
/* ------------------------------------------------------------------ */

/** Markazdagi bitta stolning holati (desktop/lights.js -> bridge/lib/hub.js status()) */
export interface LightHubTableStatus {
  tableId: number;
  tableNumber: number | null;
  tableName: string | null;
  driver: string;
  /** Hozir yonishi kerakmi (lokal qoida bo'yicha) */
  desired: boolean;
  /** Qayerdan: cloud | view | local | override | override-local */
  source: string;
  /** Oxirgi buyruq natijasi (null — hali yuborilmagan) */
  ok: boolean | null;
  /** Reledan o'qilgan haqiqiy holat (o'qib bo'lmasa null) */
  actual: boolean | null;
  error: string | null;
  at: string | null;
  /** Parol diskda saqlanmagan — internet qaytguncha boshqarilmaydi */
  authMissing: boolean;
}

export interface LightHubCloudStatus {
  configured: boolean;
  online: boolean;
  lastOkAt: string | null;
  lastError: string | null;
  /** Token bekor qilingan / boshqa agent ulangan — markaz relelarga tegmaydi */
  authFailed: boolean;
}

export interface LightHubStatus {
  /** Dvigatel dasturda bormi (eski versiyada yo'q) */
  available: boolean;
  error: string | null;
  /** Windows shifrlash xizmati bor-yo'qligi (token shu bilan saqlanadi) */
  encryption: boolean;
  enabled: boolean;
  running: boolean;
  hub: null | {
    running: boolean;
    kind: string;
    agentVersion: string;
    cloud: LightHubCloudStatus;
    rulesKnown: boolean;
    serverNow: string;
    evidenceAt: string | null;
    tables: LightHubTableStatus[];
  };
}

/** Kassa ekranidagi bitta stolning holati — markazga uzatiladi */
export interface LightHubViewTable {
  tableId: number;
  session: 'active' | 'paused' | null;
  /** Shu holat boshlangan vaqt (ISO) */
  since: string | null;
  /** Amal kassada navbatda — serverga hali yetmagan */
  pending: boolean;
  /** O'yin tugagan vaqt (grace uchun) */
  endedAt: string | null;
  /** Faol o'yin cheklovi ("30 daqiqaga") tugaydigan payt — chiroq AYNAN shu paytda o'chadi */
  planEndsAt?: string | null;
  /** O'yin cheklov tugagani uchun to'xtagan payt (to'lanmagan) — chiroq o'chiq, grace yo'q */
  timeUpAt?: string | null;
}

export interface LightHubView {
  /** Stollar serverdan OXIRGI marta olingan vaqt (server soati, ms) */
  fetchedAt: number | null;
  /** Kassaning server soati bo'yicha "hozir"i (ms) */
  serverNow: number | null;
  tables: LightHubViewTable[];
}

/** Qidiruvda topilgan qurilma (LAN yoki USB) */
export interface LightHubDiscovered {
  driver?: string;
  host?: string;
  serialPort?: string;
  serialNumber?: string;
  id?: string;
  name?: string;
  model?: string;
  mac?: string;
  channels?: number;
  version?: string;
  encrypt?: boolean;
  /** Sozlashda qo'shimcha kiritilishi kerak bo'lgan maydonlar (localKey, deviceKey, entity...) */
  needs?: string[];
}

export interface LightHubTestResult {
  ok: boolean;
  on: boolean;
  actual: boolean | null;
  attempts: number;
  error: string | null;
  latencyMs?: number;
}

/** Tuya IoT bulutidan import qilingan qurilma (lokal kalit bilan) */
export interface TuyaCloudDevice {
  id: string;
  name: string;
  localKey: string;
  ip?: string;
  productName?: string;
  online?: boolean;
  /** Tuya turkumi (masalan "dlq" — automat, "kg" — rele) */
  category?: string;
  /** Bulut modelidan aniqlangan yoqish DP raqami (kompyuter dasturi 1.4.3+) */
  switchDp?: number;
}

export interface DesktopLightsBridge {
  status: () => Promise<LightHubStatus>;
  enable: (token: string) => Promise<LightHubStatus>;
  disable: () => Promise<LightHubStatus>;
  pushView: (view: LightHubView) => void;
  /** hold: true — muddatsiz (eski dastur versiyalari e'tiborsiz qoldiradi va `minutes` ishlatadi) */
  override: (params: { tableIds?: number[] | null; on?: boolean | null; minutes?: number; hold?: boolean }) =>
    Promise<{ tables: number; until: string }>;
  test: (tableId: number, on: boolean) => Promise<LightHubTestResult>;
  discover: (subnet?: string) => Promise<{ subnet: string | null; devices: LightHubDiscovered[] }>;
  tuyaCloud: (params: { accessId: string; accessSecret: string; region: string; userId?: string }) =>
    Promise<TuyaCloudDevice[]>;
  onStatus: (cb: (status: LightHubStatus) => void) => () => void;
}

/* ------------------------------------------------ Kameralar (desktop/cameras.js) */

export interface DesktopCameraState {
  id: string;
  online: boolean;
  recording: boolean;
  lastError: string | null;
  codec: string | null;
  width: number | null;
  height: number | null;
}

/** Shu kompyuterda saqlangan kamera — parolsiz (faqat «parol saqlangan» belgisi) */
export interface DesktopCamera {
  id: string;
  name: string;
  vendor: string;
  host: string;
  port: number;
  channel: number;
  stream: 'main' | 'sub';
  username: string;
  url: string;
  tableIds: number[];
  hasPassword: boolean;
  state: DesktopCameraState | null;
}

/** Saqlash/sinov uchun kamera ma'lumoti (parol alohida uzatiladi) */
export interface DesktopCameraInput {
  id?: string | null;
  name: string;
  vendor: string;
  host?: string;
  port?: number | null;
  channel?: number;
  stream?: 'main' | 'sub';
  username?: string;
  url?: string;
  tableIds: number[];
}

export interface DesktopCamerasStatus {
  available: boolean;
  error: string | null;
  encryption: boolean;
  enabled: boolean;
  running: boolean;
  ffmpeg: { ok: boolean; version: string | null; path: string | null };
  quotaGb: number;
  storageDir: string;
  agent: {
    connected: boolean;
    authFailed: boolean;
    lastError: string | null;
    serverEnabled: boolean;
    retentionDays: number;
    disk: { freeBytes?: number; usedBytes?: number; quotaBytes?: number; low?: boolean; stopped?: boolean } | null;
    clips: { recording: number; waiting: number; recorded: number };
    uploads: { queued: number; active: boolean; last: { at: string; result: string; error?: string } | null };
  } | null;
  cameras: DesktopCamera[];
  vendors: Array<{ id: string; label: string; port: number }>;
}

export interface DesktopCameraTestResult {
  ok: boolean;
  error: string | null;
  /** JPEG (base64) — kameradan olingan bitta kadr */
  jpeg: string | null;
  codec: string | null;
  width: number | null;
  height: number | null;
}

export interface DesktopCamerasBridge {
  status: () => Promise<DesktopCamerasStatus>;
  enable: (token: string) => Promise<DesktopCamerasStatus>;
  disable: () => Promise<DesktopCamerasStatus>;
  /** password: null — o'zgartirmaslik (manzil o'zgarsa saqlangan parol o'chadi) */
  save: (camera: DesktopCameraInput, password: string | null) =>
    Promise<{ camera: DesktopCamera; passwordCleared: boolean; status: DesktopCamerasStatus }>;
  remove: (id: string) => Promise<DesktopCamerasStatus>;
  test: (camera: DesktopCameraInput, password: string | null) => Promise<DesktopCameraTestResult>;
  chooseFfmpeg: () => Promise<DesktopCamerasStatus>;
  detectFfmpeg: () => Promise<DesktopCamerasStatus>;
  setQuota: (gb: number) => Promise<DesktopCamerasStatus>;
  openFolder: () => Promise<boolean>;
  onStatus: (cb: (status: DesktopCamerasStatus) => void) => () => void;
}

export interface DesktopBridge {
  isDesktop: boolean;
  /** Ilova versiyasi (package.json dagi `version`) */
  version: string;
  /** Electron versiyasi — faqat diagnostika uchun */
  electron: string;
  reportPending: (count: number) => void;
  /** Yangilanishni QO'LDA tekshirish */
  checkForUpdates?: () => void;
  /** Tayyor yangilanishni darhol o'rnatib, qayta ishga tushirish */
  quitAndInstall?: () => void;
  /**
   * Yangilanish holatiga obuna. Qaytaradi: obunani bekor qiluvchi funksiya.
   * Chaqirilganda joriy holat DARHOL bir marta yuboriladi (React
   * komponenti kech ulanib, holatni butunlay o'tkazib yubormasligi uchun).
   */
  onUpdateStatus?: (cb: (status: DesktopUpdateStatus) => void) => () => void;
  /** Chiroq markazi — 1.4.0 dan; eski dasturda yo'q */
  lights?: DesktopLightsBridge;
  /** Kameralar (sinov rejimi) — 1.4.8 dan; eski dasturda yo'q */
  cameras?: DesktopCamerasBridge;
}

declare global {
  interface Window {
    billiardclubDesktop?: DesktopBridge;
  }
}

/** Ilova Electron qobig'ida ishlayaptimi */
export const isDesktop = (): boolean => Boolean(window.billiardclubDesktop?.isDesktop);

/** Qobiq ko'prigi (brauzerda `undefined`) */
export const desktopBridge = (): DesktopBridge | undefined => window.billiardclubDesktop;

/** Chiroq markazi ko'prigi (brauzerda va eski desktop dasturda `undefined`) */
export const desktopLights = (): DesktopLightsBridge | undefined => window.billiardclubDesktop?.lights;

/** Kameralar ko'prigi (brauzerda va eski desktop dasturda `undefined`) */
export const desktopCameras = (): DesktopCamerasBridge | undefined => window.billiardclubDesktop?.cameras;
