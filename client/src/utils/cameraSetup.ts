import type { BilliardTable } from '../types';
import type {
  DesktopAddManyItem,
  DesktopCamerasBridge,
  DesktopDeviceKind,
  DesktopDiscoveredDevice,
  DesktopInspectResult,
  DesktopStreamInfo,
} from '../offline/desktop';

/**
 * Kameralarni avtomatik ulash ustasi — sof yordamchilar (testlanadi).
 * Usta: tarmoqdan topish -> login/parol -> kanallarni stollarga biriktirish -> qo'shish.
 */

/** Ustaga kerakli desktop chaqiruvlari (1.5.0 dan) */
export interface CameraSetupHub {
  scan: NonNullable<DesktopCamerasBridge['scan']>;
  inspect: NonNullable<DesktopCamerasBridge['inspect']>;
  preview: NonNullable<DesktopCamerasBridge['preview']>;
  verifyRtsp: NonNullable<DesktopCamerasBridge['verifyRtsp']>;
  addMany: NonNullable<DesktopCamerasBridge['addMany']>;
}

/** Desktop dasturi avtomatik ulashni qo'llaydimi (eski versiyada — null) */
export function setupHubOf(hub: DesktopCamerasBridge | null | undefined): CameraSetupHub | null {
  if (!hub) return null;
  const { scan, inspect, preview, verifyRtsp, addMany } = hub;
  if (![scan, inspect, preview, verifyRtsp, addMany].every((fn) => typeof fn === 'function')) return null;
  return {
    scan: () => hub.scan!(),
    inspect: (params) => hub.inspect!(params),
    preview: (session, channel) => hub.preview!(session, channel),
    verifyRtsp: (session, channel, stream) => hub.verifyRtsp!(session, channel, stream),
    addMany: (items) => hub.addMany!(items),
  };
}

/** Ustadagi bitta kanal (kamera) qatori */
export interface SetupRow {
  /** `${session}:${channel}` */
  key: string;
  session: string;
  host: string;
  deviceKind: DesktopDeviceKind;
  deviceLabel: string;
  channel: number;
  channelName: string;
  online: boolean | null;
  sourceIp: string | null;
  main: DesktopStreamInfo | null;
  sub: DesktopStreamInfo | null;
  /** Avval qo'shilgan bo'lsa — kamera id (saqlashda yangilanadi) */
  savedId: string | null;
  /** Shu kamera NVR kanali sifatida ham bor (to'g'ridan-to'g'ri qo'shish shart emas) */
  duplicate: boolean;
  selected: boolean;
  name: string;
  /** Nom foydalanuvchi tomonidan o'zgartirilganmi (bo'lmasa stol tanlanganda o'zi yangilanadi) */
  nameTouched: boolean;
  tableIds: number[];
}

const IPV4_RE = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
export const isIPv4 = (value: string): boolean => IPV4_RE.test(value.trim());

const ipNum = (ip: string): number => ip.split('.').reduce((acc, octet) => acc * 256 + Number(octet), 0);

/** Usta orqali ulanadimi: kompyuter tarmog'ida, faollashtirilgan, IP to'qnashuvisiz, Hikvision (yoki noma'lum) */
export const isConnectable = (device: DesktopDiscoveredDevice): boolean =>
  device.reachable && device.activated !== false && !device.ipConflict && (device.vendor === 'hikvision' || device.vendor === null);

export const isRecorder = (device: Pick<DesktopDiscoveredDevice, 'kind'>): boolean => device.kind === 'nvr' || device.kind === 'dvr';

/**
 * Standart tanlov: NVR/DVR topilsa — faqat ular (barcha kameralar bitta parol bilan, NVR orqali),
 * aks holda ulanadigan barcha kameralar.
 */
export function defaultSelection(devices: DesktopDiscoveredDevice[]): string[] {
  const ok = devices.filter(isConnectable);
  const recorders = ok.filter(isRecorder);
  return (recorders.length ? recorders : ok).map((device) => device.ip);
}

/** Qo'lda yozilgan IP — ro'yxatdagi qurilma ko'rinishida */
export function manualDevice(ip: string): DesktopDiscoveredDevice {
  return {
    ip: ip.trim(),
    mac: null,
    vendor: null,
    kind: null,
    model: null,
    name: null,
    serial: null,
    firmware: null,
    httpPort: 80,
    rtspOpen: null,
    activated: null,
    analogChannels: null,
    digitalChannels: null,
    subnetMask: null,
    gateway: null,
    dhcp: null,
    reachable: true,
    ipConflict: false,
    sources: [],
    configured: 0,
  };
}

/**
 * Boshqa tarmoqdagi qurilma uchun kompyuter tarmog'idan taklif qilinadigan IP: x.x.x.64 dan
 * boshlab birinchi bo'sh manzil (kompyuter va topilgan qurilmalar manzillari band).
 */
export function suggestIp(networkAddress: string | null | undefined, taken: string[] = []): string | null {
  if (!networkAddress || !isIPv4(networkAddress)) return null;
  const prefix = networkAddress.split('.').slice(0, 3).join('.');
  const busy = new Set([networkAddress, ...taken]);
  for (let last = 64; last <= 250; last += 1) {
    const ip = `${prefix}.${last}`;
    if (!busy.has(ip)) return ip;
  }
  return null;
}

const normalize = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[‘’ʻʼ`´]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();

const escapeRe = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Kanal nomidan stolni taxmin qilish: «Stol 3», «3-stol», «Table 3», «Стол 3»,
 * yoki stol nomi to'liq («VIP 2»). Ishonchli moslik bo'lmasa — null (admin suratga qarab tanlaydi).
 */
export function suggestTable(channelName: string, tables: BilliardTable[]): number | null {
  const name = normalize(channelName);
  if (!name) return null;
  const exact = tables.find((table) => normalize(table.name) === name);
  if (exact) return exact.id;
  // Lookbehind ishlatilmaydi — eski Safari sahifani ocholmay qolardi
  const m = /(?:stol|table|стол|tbl)\s*[-#№.]?\s*(\d{1,3})(?!\d)|(?:^|\D)(\d{1,3})\s*[-.]?\s*(?:stol|table|стол)/i.exec(name);
  if (m) {
    const n = Number(m[1] ?? m[2]);
    const byNumber = tables.find((table) => table.number === n);
    if (byNumber) return byNumber.id;
  }
  const contained = tables.filter((table) => {
    const tableName = normalize(table.name);
    return tableName.length >= 3 && new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(tableName)}($|[^\\p{L}\\p{N}])`, 'u').test(name);
  });
  return contained.length === 1 ? contained[0].id : null;
}

/** Inspect natijalaridan kanal qatorlari */
export function buildRows(results: DesktopInspectResult[], tables: BilliardTable[]): SetupRow[] {
  const ok = results.filter((r) => r.ok && r.session && r.device);
  // NVR kanallaridagi kamera IP lari — o'sha kameralar alohida ham tanlangan bo'lsa takror
  const viaRecorder = new Set(
    ok.filter((r) => r.device?.kind !== 'camera').flatMap((r) => r.channels.map((c) => c.sourceIp).filter((ip): ip is string => Boolean(ip))),
  );
  const rows: SetupRow[] = [];
  for (const r of ok) {
    const device = r.device!;
    for (const c of r.channels) {
      const duplicate = device.kind === 'camera' && viaRecorder.has(r.host);
      const suggested = c.saved?.tableIds?.length ? c.saved.tableIds : [suggestTable(c.name, tables)].filter((id): id is number => id !== null);
      rows.push({
        key: `${r.session}:${c.channel}`,
        session: r.session!,
        host: r.host,
        deviceKind: device.kind,
        deviceLabel: device.model || r.host,
        channel: c.channel,
        channelName: c.name,
        online: c.online,
        sourceIp: c.sourceIp,
        main: c.main,
        sub: c.sub,
        savedId: c.saved?.id ?? null,
        duplicate,
        selected: !duplicate && c.online !== false,
        name: c.saved?.name ?? c.name,
        nameTouched: Boolean(c.saved),
        tableIds: suggested,
      });
    }
  }
  // Taklif qilingan stol ikki qatorda chiqsa — birinchisida qoladi
  const used = new Set<number>();
  for (const row of [...rows].sort((a, b) => Number(b.selected) - Number(a.selected))) {
    row.tableIds = row.tableIds.filter((id) => {
      if (used.has(id)) return false;
      used.add(id);
      return true;
    });
  }
  return rows;
}

const byDeviceThenChannel = (a: SetupRow, b: SetupRow): number =>
  (isIPv4(a.host) && isIPv4(b.host) ? ipNum(a.host) - ipNum(b.host) : a.host.localeCompare(b.host)) || a.channel - b.channel;

/**
 * «Tartib bo'yicha»: tanlangan kanallar (qurilma, kanal raqami bo'yicha) -> faol stollar
 * (stol raqami bo'yicha). Natija: qator kaliti -> stollar.
 */
export function assignInOrder(rows: SetupRow[], tables: BilliardTable[]): Map<string, number[]> {
  const sortedTables = tables.filter((table) => table.isActive !== false).sort((a, b) => a.number - b.number);
  const selected = rows.filter((row) => row.selected).sort(byDeviceThenChannel);
  const out = new Map<string, number[]>();
  selected.forEach((row, index) => out.set(row.key, sortedTables[index] ? [sortedTables[index].id] : []));
  return out;
}

/** Bir nechta tanlangan kameraga biriktirilgan stollar */
export function duplicateTables(rows: SetupRow[]): Set<number> {
  const seen = new Set<number>();
  const dup = new Set<number>();
  for (const row of rows) {
    if (!row.selected) continue;
    for (const id of row.tableIds) {
      if (seen.has(id)) dup.add(id);
      seen.add(id);
    }
  }
  return dup;
}

/** Qo'shish uchun elementlar (faqat tanlanganlar) */
export function toAddItems(rows: SetupRow[], stream: 'main' | 'sub'): DesktopAddManyItem[] {
  return rows
    .filter((row) => row.selected)
    .sort(byDeviceThenChannel)
    .map((row) => ({
      session: row.session,
      channel: row.channel,
      name: (row.name.trim() || row.channelName).slice(0, 60),
      stream,
      tableIds: row.tableIds,
    }));
}

/** Oqim haqida qisqa: «640×360 · H.264 · 25 fps» */
export function streamLabel(info: DesktopStreamInfo | null | undefined): string {
  if (!info) return '';
  const codec = info.codec === 'hevc' ? 'H.265' : info.codec === 'h264' ? 'H.264' : info.codec ? info.codec.toUpperCase() : null;
  return [info.width && info.height ? `${info.width}×${info.height}` : null, codec, info.fps ? `${info.fps} fps` : null]
    .filter(Boolean)
    .join(' · ');
}

/** Inspect xato kodi -> i18n kalit */
export function inspectErrorKey(code: string | null | undefined): string {
  const known = ['auth', 'locked', 'unreachable', 'refused', 'timeout', 'forbidden', 'not_activated', 'not_hikvision'];
  return code && known.includes(code) ? `cameras.wiz_err_${code}` : 'cameras.wiz_err_other';
}
