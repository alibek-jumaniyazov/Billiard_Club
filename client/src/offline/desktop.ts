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

import type { CameraAudioState } from '../types';

/** Avtomatik yangilanish holati (desktop/main.js dan keladi) */
export type DesktopUpdateState =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'ready'
  /** «Yangilash» bosildi: dastur yopilib, o'zi yangilanib, qayta ochilmoqda (1.5.1 dan) */
  | 'installing'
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
  /**
   * Dastur «barcha foydalanuvchilar uchun» (Program Files) o'rnatilgan: yangilashda
   * Windows administrator ruxsatini so'raydi (1.5.1 dan; eski dasturda yo'q)
   */
  needsAdmin?: boolean;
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
  /** Ovoz holati (1.5.1 dan; null — hali yozilmagan) */
  audio?: CameraAudioState | null;
  audioCodec?: string | null;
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
  /** Ovozni yozish (1.5.1 dan; eski dasturda maydon yo'q) */
  audio?: boolean;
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
  /** Ovozni yozish (1.5.1 dan; yuborilmasa — saqlangan tanlov o'zgarmaydi) */
  audio?: boolean;
}

export interface DesktopCamerasStatus {
  available: boolean;
  error: string | null;
  encryption: boolean;
  enabled: boolean;
  running: boolean;
  ffmpeg: {
    ok: boolean;
    version: string | null;
    path: string | null;
    /** «Avtomatik o'rnatish» tugmasi ishlaydi (Windows, desktop 1.4.9 dan) */
    installable?: boolean;
    /** O'rnatish terminali hozir ochiq */
    installing?: boolean;
  };
  quotaGb: number;
  storageDir: string;
  /** Kamera ovozini yozadi (1.5.1 dan) — «Ovozni yozish» sozlamasi shunda ko'rsatiladi */
  audio?: boolean;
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
  /** Kamera oqimidagi ovoz kodeki (1.5.1 dan); null — ovoz yo'q */
  audio?: string | null;
}

/* ---------------------------------------- Avtomatik ulash (tarmoqdan topish, 1.5.0 dan) */

export type DesktopDeviceKind = 'nvr' | 'dvr' | 'camera';

/** Tarmoqda topilgan qurilma (parolsiz ma'lumot) */
export interface DesktopDiscoveredDevice {
  ip: string;
  mac: string | null;
  /** 'hikvision' | 'dahua' | 'uniview' | 'reolink' | 'tplink' | null */
  vendor: string | null;
  kind: DesktopDeviceKind | null;
  model: string | null;
  name: string | null;
  serial: string | null;
  firmware: string | null;
  httpPort: number;
  /** RTSP (554) porti javob berdimi; null — tekshirilmagan (boshqa tarmoqda) */
  rtspOpen: boolean | null;
  /** Hikvision: parol qo'yilganmi; null — noma'lum */
  activated: boolean | null;
  analogChannels: number | null;
  digitalChannels: number | null;
  subnetMask: string | null;
  gateway: string | null;
  dhcp: boolean | null;
  /** Kompyuter tarmog'ida (to'g'ridan-to'g'ri ulanish mumkin) */
  reachable: boolean;
  /** Bir xil IP da bir nechta qurilma (masalan, yangi kameralar zavod IP si bilan) */
  ipConflict: boolean;
  sources: Array<'sadp' | 'onvif' | 'sweep'>;
  /** Shu IP bilan allaqachon saqlangan kameralar soni */
  configured: number;
}

export interface DesktopScanResult {
  devices: DesktopDiscoveredDevice[];
  networks: Array<{ name: string; address: string; prefix: number }>;
  methods: {
    sadp: { count: number; error: string | null };
    onvif: { count: number; error: string | null };
    sweep: { count: number; checked: number; error: string | null };
  };
  durationMs: number;
}

export interface DesktopStreamInfo {
  codec: string | null;
  width: number | null;
  height: number | null;
  fps: number | null;
}

/** Qurilma kanali (NVR da — ulangan kamera; kamerada — o'zi) */
export interface DesktopDeviceChannel {
  /** RTSP kanal raqami (/Streaming/Channels/{channel}01) */
  channel: number;
  name: string;
  online: boolean | null;
  sourceIp: string | null;
  model: string | null;
  main: DesktopStreamInfo | null;
  sub: DesktopStreamInfo | null;
  /** Shu kanal allaqachon qo'shilgan bo'lsa — o'sha kamera */
  saved: { id: string; name: string; stream: 'main' | 'sub'; tableIds: number[] } | null;
}

export type DesktopInspectErrorCode =
  | 'unreachable'
  | 'refused'
  | 'timeout'
  | 'auth'
  | 'locked'
  | 'forbidden'
  | 'not_activated'
  | 'not_hikvision'
  | 'bad_response'
  | 'too_large';

export interface DesktopInspectResult {
  host: string;
  ok: boolean;
  error: { code: DesktopInspectErrorCode | string; message: string; retryLoginTime: number | null; unlockSeconds: number | null } | null;
  /** Asosiy jarayondagi ulanish raqami (parol sahifaga qaytmaydi) */
  session: string | null;
  device: {
    host: string;
    httpPort: number;
    rtspPort: number;
    kind: DesktopDeviceKind;
    model: string | null;
    name: string | null;
    serial: string | null;
    mac: string | null;
    firmware: string | null;
    loginChecked: boolean;
  } | null;
  channels: DesktopDeviceChannel[];
}

export interface DesktopPreviewResult {
  ok: boolean;
  jpeg: string | null;
  via: 'isapi' | 'rtsp' | null;
  error: string | null;
}

export interface DesktopRtspCheck {
  ok: boolean;
  error: string | null;
  code: 'ffmpeg' | 'rtsp' | null;
  codec: string | null;
  width: number | null;
  height: number | null;
  /** Ovoz kodeki (1.5.1 dan); null — oqimda ovoz yo'q */
  audio?: string | null;
}

export interface DesktopAddManyItem {
  session: string;
  channel: number;
  name: string;
  stream: 'main' | 'sub';
  tableIds: number[];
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
  /** FFmpeg ni avtomatik o'rnatish: terminal oynasida winget (1.4.9 dan). Oyna yopilgach — yakuniy holat */
  installFfmpeg?: (lang: 'uz' | 'ru') => Promise<DesktopCamerasStatus>;
  setQuota: (gb: number) => Promise<DesktopCamerasStatus>;
  openFolder: () => Promise<boolean>;
  onStatus: (cb: (status: DesktopCamerasStatus) => void) => () => void;
  /** Avtomatik ulash (1.5.0 dan; eski dasturda yo'q) */
  scan?: () => Promise<DesktopScanResult>;
  inspect?: (params: {
    targets: Array<{ host: string; httpPort?: number }>;
    username: string;
    password: string;
  }) => Promise<{ results: DesktopInspectResult[] }>;
  preview?: (session: string, channel: number) => Promise<DesktopPreviewResult>;
  verifyRtsp?: (session: string, channel: number, stream: 'main' | 'sub') => Promise<DesktopRtspCheck>;
  addMany?: (items: DesktopAddManyItem[]) => Promise<{ added: number; updated: number; status: DesktopCamerasStatus }>;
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
  /**
   * Tayyor yangilanishni darhol o'rnatib, qayta ishga tushirish. 1.5.1 dan: o'rnatgich
   * oynasiz ishlaydi va dastur o'zi qayta ochiladi; tayyor bo'lmasa tekshiruv boshlanadi
   */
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
