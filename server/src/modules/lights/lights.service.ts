import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash, randomBytes } from 'crypto';
import { DataSource, IsNull, Not, Raw, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { PlanTiersService } from '../../common/plan-tiers/plan-tiers.service';
import { ClubBridge } from '../../entities/club-bridge.entity';
import type { Club } from '../../entities/club.entity';
import { BRIDGE_ONLY_DRIVERS, LightDriver, LightMode } from '../../entities/enums';
import type { LightDeviceConfig } from '../../entities/light-config.type';
import { Settings } from '../../entities/settings.entity';
import { Table } from '../../entities/table.entity';
import { TableLightEvent } from '../../entities/table-light-event.entity';
import { User } from '../../entities/user.entity';
import {
  applyLight,
  isAllowedHostPort,
  isAllowedHttpPort,
  isDirectAllowedHost,
  isPrivateHost,
  isValidHost,
  LightConfigError,
  LightHttpError,
  LightTarget,
  readLight,
  supportsLightReadback,
} from './drivers/light-driver';
import { LightConfigDto, UpdateLightSettingsDto, UpdateTableLightDto } from './dto/lights.dto';
import { lightOutputKeys } from './device-outputs';
import { returningRows } from '../../common/db/returning-rows';

/** Bitta stol chirog'ining kerakli holati + rele ulanish ma'lumotlari */
export interface LightDeviceState extends LightTarget {
  tableId: number;
  tableNumber: number;
  tableName: string;
  host: string;
  /** Kerakli holat: chiroq yonishi kerakmi */
  desired: boolean;
  /** Echo in bridge reports to reject results for an obsolete command/config. */
  commandRevision?: string;
  /** Internal optimistic write guard, stripped from the bridge response. */
  reportVersion?: string;
  /**
   * Chiroq markazi uchun XOM holat (faqat bridge javobida): bulut bilan aloqa
   * uzilganda ham kerakli holatni serverdagi qoida bilan o'zi hisoblaydi.
   */
  model?: LightDeviceModel;
}

/** Stolning chiroq qoidasiga kiradigan xom qiymatlari (bridge/lib/rules.js bilan bir xil) */
export interface LightDeviceModel {
  /** Vaqti tugagan (to'xtagan, to'lanmagan) o'yin — null: stolda o'ynalmayapti */
  session: 'active' | 'paused' | null;
  lastEndAt: string | null;
  overrideOn: boolean | null;
  overrideUntil: string | null;
  reservations: string[];
  /**
   * FAOL o'yin cheklovi ("30 daqiqaga") tugaydigan payt — markaz chiroqni internetsiz
   * ham AYNAN shu soniyada o'chiradi. Eski markazlar bu maydonni bilmaydi: ular uchun
   * tugagan o'yin `session: null` bo'lib keladi (server hisobi bilan bir xil natija).
   */
  planEndsAt?: string | null;
  /** O'yin cheklovi tugagani uchun to'xtagan payt (session: null bilan) */
  timeUpAt?: string | null;
}

/** Agent (yoki server) hisobotining bitta qatori */
export interface LightReportItem {
  tableId: number;
  ok: boolean;
  /** Agent QO'LLAGAN (kerakli) holat */
  on: boolean | null;
  /** Qurilmadan O'QILGAN haqiqiy holat (verify) — o'qilmagan bo'lsa null */
  actual?: boolean | null;
  /** Nechinchi urinishda bajarildi */
  attempts?: number | null;
  /** Qurilma javobining kechikishi, ms */
  latencyMs?: number | null;
  error?: string | null;
  commandRevision?: string;
  /**
   * Rele IP manzili O'ZGARGAN (Wi‑Fi/router qayta yoqilib DHCP boshqa IP bergan): agent
   * releni qurilma ID si bo'yicha shu YANGI manzilda topdi (faqat Tuya) — stol sozlamasi
   * yangilanadi (`applyReport`).
   */
  host?: string | null;
}

/**
 * Diagnostika jurnalidagi hodisa sababi.
 * `table_light_events."source"` ustuni bilan bir xil ro'yxat.
 */
export type LightEventSource =
  | 'session'
  | 'override'
  | 'master'
  | 'test'
  | 'sync'
  | 'drift'
  | 'settings';

/**
 * Klub panelida ko'rsatiladigan stol qatori.
 * DIQQAT: `lightAuth` (rele paroli/tokeni) HECH QACHON qaytarilmaydi — faqat
 * o'rnatilgan-o'rnatilmaganligi (`hasAuth`) bildiriladi. `config` esa qaytadi,
 * chunki unda parol saqlanmaydi (u alohida ustunda).
 */
export interface LightTableConfig {
  tableId: number;
  tableNumber: number;
  tableName: string;
  isActive: boolean;
  driver: LightDriver;
  host: string | null;
  channel: number;
  inverted: boolean;
  hasAuth: boolean;
  onUrl: string | null;
  offUrl: string | null;
  config: LightDeviceConfig | null;
  overrideOn: boolean | null;
  overrideUntil: Date | null;
  state: boolean | null;
  syncedAt: Date | null;
  error: string | null;
}

/** Panel qatori: sozlamalar + joriy kerakli/haqiqiy holat */
export interface LightTableView extends LightTableConfig {
  overrideActive: boolean;
  sessionStatus: string | null;
  desired: boolean;
}

/** Klub agentining (bridge) holati — token HECH QACHON qaytarilmaydi */
export interface LightBridgeStatus {
  exists: boolean;
  name: string | null;
  lastSeenAt: Date | null;
  online: boolean;
  agentVersion: string | null;
}

/** Klub paneli uchun to'liq ko'rinish */
export interface LightOverview {
  mode: LightMode;
  offOnPause: boolean;
  offDelaySec: number;
  preOnMinutes: number;
  forceSyncSec: number;
  verify: boolean;
  serverNow: string;
  forceSyncMs: number;
  bridge: LightBridgeStatus;
  tables: LightTableView[];
}

/** Diagnostika jurnalining bitta qatori (panel uchun) */
export interface LightEventView {
  id: number;
  at: Date;
  tableId: number;
  tableNumber: number;
  tableName: string;
  isOn: boolean | null;
  source: string;
  ok: boolean;
  error: string | null;
  userName: string | null;
}

/** Qidiruvda topilgan qurilma: tarmoqdagi rele yoki kompyuterga ulangan USB/COM plata */
export interface DiscoveredDevice {
  host?: string;
  serialPort?: string;
  serialNumber?: string;
  id?: string;
  version?: string;
  encrypt?: boolean;
  mac?: string;
  model?: string;
  name?: string;
  driver?: LightDriver;
  channels?: number;
}

/**
 * Agent yuborgan qidiruv natijasini saqlashga tayyorlaydi: faqat ma'lum
 * maydonlar qoladi, manzili yo'q yozuv (IP ham, COM port ham, USB plata ham
 * emas) tashlab yuboriladi.
 */
export function cleanDiscovered(devices: DiscoveredDevice[]): DiscoveredDevice[] {
  const text = (value: unknown, max: number) =>
    typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined;
  const out: DiscoveredDevice[] = [];
  for (const device of devices) {
    if (!device || typeof device !== 'object') continue;
    const host = text(device.host, 60);
    const serialPort = text(device.serialPort, 60);
    const serialNumber = text(device.serialNumber, 40);
    // Bitta HID plata ID siz ham boshqariladi — manzili yo'q bo'lsa ham qoladi
    if (!host && !serialPort && !serialNumber && device.driver !== LightDriver.USB_HID) continue;
    const id = text(device.id, 64);
    const entry: DiscoveredDevice = {
      ...(host ? { host } : {}),
      ...(serialPort ? { serialPort } : {}),
      ...(serialNumber ? { serialNumber } : {}),
      ...(id && /^[A-Za-z0-9]+$/.test(id) ? { id } : {}),
      ...(text(device.version, 10) ? { version: text(device.version, 10) } : {}),
      ...(typeof device.encrypt === 'boolean' ? { encrypt: device.encrypt } : {}),
      ...(text(device.mac, 40) ? { mac: text(device.mac, 40) } : {}),
      ...(text(device.model, 60) ? { model: text(device.model, 60) } : {}),
      ...(text(device.name, 60) ? { name: text(device.name, 60) } : {}),
      ...(device.driver && Object.values(LightDriver).includes(device.driver) ? { driver: device.driver } : {}),
      ...(Number.isInteger(device.channels) && (device.channels as number) >= 1 && (device.channels as number) <= 32
        ? { channels: device.channels }
        : {}),
    };
    out.push(entry);
  }
  return out;
}

/** Agentga beriladigan vazifa (hozircha faqat qurilma qidirish) */
export interface LightBridgeTask {
  id: string;
  type: 'discover';
  subnet?: string;
}

/** `GET /lights/discover` javobi */
export interface LightDiscoverResult {
  scannedAt: string | null;
  running: boolean;
  /** Agent HAQIQATDA skanerlagan pastki tarmoq ('192.168.1'), noma'lum bo'lsa null */
  subnet: string | null;
  devices: DiscoveredDevice[];
}

/** Uzun-polling uchun bir martalik surat (bridge.controller shuni ishlatadi) */
export interface LightBridgeState {
  settings: ClubLightSettings;
  devices: LightDeviceState[];
  version: string;
  /** Chiroq markazi lokal hisob uchun klub qoidalari (bridge/lib/rules.js) */
  rules: { offOnPause: boolean; offDelaySec: number; preOnMinutes: number };
  /**
   * Klubda hozir VAQTGA bog'liq o'tish kutilyaptimi (grace/bron oldidan oynasi).
   * Kutilmasa uzun-polling qadamini uzaytirish mumkin — DB yuki kamayadi.
   */
  timeSensitive: boolean;
}

/** Klubning chiroq sozlamalari (kesh qiymati) */
export interface ClubLightSettings {
  mode: LightMode;
  offOnPause: boolean;
  offDelaySec: number;
  preOnMinutes: number;
  forceSyncSec: number;
  verify: boolean;
}

/** Sinov natijasining sababi (klientga tushunarli xabar tanlash uchun) */
export type LightTestReason = 'not_configured' | 'mode_off' | 'unreachable' | 'queued' | 'unconfirmed' | null;

/** Relega so'rov timeouti */
const LIGHT_TIMEOUT_MS = 3000;

/** Klub sozlamalari keshi muddati — har sessiya amalida DB ga bormaslik uchun */
const SETTINGS_CACHE_TTL_MS = 30 * 1000;

/**
 * Muvaffaqiyatli qo'llangan holat shuncha vaqtdan keyin majburiy qayta yuboriladi.
 * Endi bu faqat STANDART qiymat — haqiqiy oraliq klub sozlamasidan olinadi
 * (`settings."lightForceSyncSec"`).
 */
export const FORCE_SYNC_MS = 60 * 1000;

/** Qo'lda boshqaruv (override) muddati chegaralari, daqiqada */
const OVERRIDE_MIN_MINUTES = 1;
const OVERRIDE_MAX_MINUTES = 24 * 60;

/**
 * Muddatsiz qo'lda boshqaruv ("hold") muddati — 30 kun. Alohida ustun o'rniga
 * uzoq muddat yoziladi: shunda eski kompyuter dasturlari (chiroq markazi faqat
 * `overrideUntil > now` ni tekshiradi) ham uni darhol to'g'ri bajaradi.
 * Mijoz `overrideUntil` 48 soatdan uzoq bo'lsa "o'chirmaguningizcha" deb ko'rsatadi.
 */
export const OVERRIDE_HOLD_MINUTES = 30 * 24 * 60;

/** BRIDGE rejimidagi sinov uchun qo'yiladigan override muddati */
const TEST_OVERRIDE_MINUTES = 5;

/** Agent shu vaqt ichida murojaat qilgan bo'lsa "onlayn" hisoblanadi */
const BRIDGE_ONLINE_MS = 60 * 1000;

/** Bir klub uchun bir vaqtda kutayotgan uzun-pollinglar chegarasi */
const MAX_WAITERS_PER_CLUB = 32;

/**
 * Vazifa navbatda shuncha vaqt turadi: agent uni umuman olmasa yoki natija
 * kelmasa, shu muddatdan keyin vazifa "muddati o'tgan" deb hisoblanadi.
 */
const TASK_TTL_MS = 3 * 60 * 1000;

/**
 * Agent vazifani olgandan keyin javob shuncha vaqt kutiladi; kelmasa vazifa
 * agentga QAYTA beriladi (javob yo'lda yo'qolgan yoki agent qayta ishga tushgan).
 */
const TASK_RETAKE_MS = 60 * 1000;

/**
 * Vazifani agentga BERISH mumkin bo'lgan shart (WHERE ga qo'shiladi):
 *  - navbatda vazifa bor va muddati o'tmagan;
 *  - hali umuman berilmagan YOKI berilganiga TASK_RETAKE_MS dan ko'p vaqt o'tgan
 *    (javob yo'lda yo'qolgan / agent qayta ishga tushgan — vazifa qayta beriladi).
 * Satr faqat konstantalardan yig'iladi — unga foydalanuvchi ma'lumoti tushmaydi.
 */
const TASK_TAKEABLE_SQL = `
  AND "pendingTaskId" IS NOT NULL
  AND "pendingTaskAt" > now() - make_interval(secs => ${TASK_TTL_MS / 1000})
  AND ("taskStartedAt" IS NULL
       OR "taskStartedAt" < now() - make_interval(secs => ${TASK_RETAKE_MS / 1000}))`;

/** Saqlanadigan qurilmalar soni chegarasi */
const DISCOVER_MAX_DEVICES = 256;

/** Diagnostika jurnalining saqlash muddati (kun) */
const EVENTS_RETENTION_DAYS = 30;

/** Jurnalni tozalash bo'lagi: bitta ulkan DELETE o'rniga kichik qadamlar */
const EVENTS_CLEANUP_BATCH = 5000;

/** Tozalash sikli hech qachon cheksiz aylanmasin (5000 * 400 = 2 mln qator) */
const EVENTS_CLEANUP_MAX_STEPS = 400;

/** reconcile(): DIRECT klublar shu hajmdagi bo'laklarda parallel yuritiladi */
const RECONCILE_CHUNK = 5;

/**
 * syncClub(): bitta klub ICHIDAGI qurilmalar shu hajmda parallel qo'llanadi.
 * Aks holda 40 stolli DIRECT klubda relelar javob bermay qolsa, har 30 soniyalik
 * reconcile RECONCILE_CHUNK ta klubni parallel yuritganda ~40 tadan chiquvchi
 * soket bir vaqtda ~12 s ushlanib, umumiy serverda file-descriptor portlashiga
 * olib kelardi. Agentdagi MAX_PARALLEL=8 (bridge/agent.js) bilan atayin bir xil.
 */
const SYNC_DEVICE_CHUNK = 8;

/** Sekin javob bergan qurilma — debug logga chiqadi */
const SLOW_DEVICE_MS = 2000;

/**
 * Buyruq yuborilgan, lekin qurilma holati baribir kerakli holatga kelmadi.
 * Odatiy sabablari: `inverted` noto'g'ri qo'yilgan yoki mexanik kalit
 * relening holatini ushlab turibdi. Matnda manzil YO'Q (panelga chiqadi).
 */
const DRIFT_REJECTED = "Rele buyruqni qabul qilmadi (holat mos kelmadi)";
const VERIFICATION_FAILED = "Rele holatini tasdiqlab bo'lmadi";

/**
 * ULANISH xatosining foydalanuvchiga ko'rinadigan YAGONA matni.
 * Haqiqiy sabab (HTTP status, ECONNREFUSED, timeout) faqat server logiga
 * yoziladi: aks holda `lightError` javobi klub admini uchun ochiq/yopiq/
 * filtrlangan portni aniqlaydigan skaner vositasiga aylanardi.
 * SOZLAMA xatolari bunga kirmaydi — ular tushunarli qoladi (LightConfigError).
 */
const DEVICE_UNREACHABLE = "Qurilmaga ulanib bo'lmadi";

/** Manzil operator ochgan CIDR ro'yxatiga kirmadi (DIRECT rejim) */
const HOST_NOT_ALLOWED = "Bu manzil DIRECT rejimda ruxsat etilmagan (operator ro'yxatida yo'q)";

/** driver='http' shabloni ruxsat etilmagan portga murojaat qilmoqda */
const PORT_NOT_ALLOWED = "Bu port DIRECT rejimda ruxsat etilmagan";

/** MQTT mavzusida joker belgilar bo'lmasligi kerak (bu buyruq mavzusi) */
const MQTT_TOPIC_INVALID_RE = /[#+]/;

/** ESPHome switch obyekti nomi */
const ESPHOME_ENTITY_RE = /^[a-z0-9_]+$/;

/** Home Assistant entity id ('switch.stol_3') */
const HA_ENTITY_ID_RE = /^[a-z_]+\.[a-z0-9_]+$/;

/** Hex satri: ajratkichlar olib tashlangandan keyin juft sonli hex raqamlar */
const HEX_SEPARATOR_RE = /[\s:-]/g;
const HEX_BODY_RE = /^[0-9a-f]+$/i;

/** desiredState SQL natijasining xom qatori */
interface DesiredRow {
  tableId: number;
  tableNumber: number;
  tableName: string;
  driver: LightDriver;
  host: string | null;
  channel: number;
  inverted: boolean;
  auth: string | null;
  onUrl: string | null;
  offUrl: string | null;
  config: LightDeviceConfig | null;
  overrideOn: boolean | null;
  overrideActive: boolean;
  overrideUntil?: Date | null;
  sessionStatus: string | null;
  /** O'yin cheklovi tugagan (to'lanmagan, hisob-kitob kutilmoqda) — chiroq o'chiq */
  timeUp?: boolean;
  /** Faol o'yin cheklovi 5 soniya ichida tugaydi (uzun-polling qadami uchun) */
  planSoon?: boolean;
  /** Faol o'yin cheklovi tugaydigan payt */
  planEndsAt?: Date | null;
  /** O'yin cheklov tugagani uchun to'xtagan payt */
  expiredAt?: Date | null;
  offOnPause: boolean;
  graceActive: boolean;
  preOnActive: boolean;
  offDelaySec: number;
  preOnMinutes: number;
  reportVersion?: string;
  /** Oxirgi yakunlangan o'yin vaqti (faqat grace yoqilgan bo'lsa olinadi) */
  lastEndAt?: Date | null;
  /** Keyingi 24 soatdagi bronlar boshlanishi (faqat bron oldidan yoqish yoqilgan bo'lsa) */
  reservationStarts?: Date[] | null;
}

/**
 * overview() SQL natijasining xom qatori (panel uchun — BARCHA stollar).
 * `auth` (rele paroli) ATAYLAB tanlanmaydi — panelga hech qachon chiqmaydi.
 */
interface PanelRow extends Omit<DesiredRow, 'auth'> {
  isActive: boolean;
  hasAuth: boolean;
  overrideUntil: Date | null;
  state: boolean | null;
  syncedAt: Date | null;
  error: string | null;
}

/** `club_bridges` dagi qidiruv natijasi qatori (panel uchun) */
interface BridgeTaskRow {
  lastDiscoverAt: Date | null;
  /** `{ subnet, devices }` — agent yuborgan oxirgi natija */
  lastDiscover: { subnet?: string | null; devices?: unknown[] } | null;
  /** Navbatda muddati o'tmagan vazifa turibdimi */
  running: boolean;
}

/** Bo'sh satr null ga aylantiriladi (maydonni tozalash uchun) */
const normalizeText = (value: string | null | undefined): string | null => {
  const text = (value ?? '').trim();
  return text === '' ? null : text;
};

/**
 * Stol chiroqlarini boshqarish yadrosi (butunlay OPT-IN, standart rejim 'off').
 *
 * Asosiy g'oya: alohida buyruq navbati YO'Q — "kerakli holat" (desired state)
 * har safar DB dan hisoblanadi (ustuvorlik yuqoridan pastga):
 *   1. tables."lightOverrideUntil" > now()  -> "lightOverrideOn" hammasidan ustun
 *   2. status='active' sessiya             -> yoniq
 *   3. status='paused' sessiya             -> settings."lightOffOnPause" hal qiladi
 *      (2-3) o'yin cheklovi tugagan sessiya ("30 daqiqaga" — vaqti tugab to'xtagan,
 *      to'lanmagan) -> o'chiq, AYNAN planEndsAt soniyasidan
 *   4. grace: oxirgi yakunlangan sessiya   -> "lightOffDelaySec" soniya yoniq qoladi
 *      (vaqti tugab to'xtagan o'yindan keyin grace yo'q — chiroq qayta yonmaydi)
 *   5. bron oldidan                        -> "lightPreOnMinutes" daqiqa oldin yonadi
 *   6. aks holda                           -> o'chiq
 * Shu sababli sessiya tranzaksiyalariga (boshlash/pauza/transfer/yakunlash)
 * umuman tegilmaydi — ular AYNAN hozirgidek ishlayveradi.
 *
 * Ikki rejim:
 *   BRIDGE — klubdagi lokal agent GET /api/bridge/state ga o'zi keladi va qo'llaydi;
 *   DIRECT — server relega o'zi murojaat qiladi (faqat lokal IP, SSRF himoyasi).
 *
 * Chiroq bilan bog'liq HECH BIR xato asosiy oqimni to'xtatmaydi: sinxronlash
 * metodlari throw qilmaydi, xatolar logga va tables."lightError" ga yoziladi.
 * Faqat controllerdan chaqiriladigan metodlar (updateTableDevice, setOverride,
 * testDevice, ...) validatsiya xatolarini throw qiladi.
 */
@Injectable()
export class LightsService {
  private readonly logger = new Logger(LightsService.name);

  /** clubId -> sozlamalar keshi (30 s): rejim + forceSyncSec + verify birga */
  private readonly settingsCache = new Map<
    number,
    { value: ClubLightSettings; loadedAt: number }
  >();

  /** DIRECT rejimda bir klub bir vaqtda faqat bir marta sinxronlansin */
  private readonly syncingClubs = new Set<number>();
  /** Serialize writes per table; reread desired after waiting behind old work. */
  private readonly deviceOperations = new Map<string, Promise<unknown>>();

  /**
   * clubId -> uyg'otishni kutayotgan resolverlar.
   * Holat o'zgarganda (`pokeClub`) shu klubning uzun-pollinglari DARHOL uyg'onadi,
   * ya'ni o'yin boshlanishi bilan chiroq ~50 ms ichida yonadi.
   */
  private readonly waiters = new Map<number, Set<() => void>>();

  /**
   * Rele buyruqni QABUL QILMAGAN stollar: `${clubId}:${tableId}` -> qachongacha
   * drift uchun qayta qo'llash urinilmaydi.
   *
   * Sababi: `inverted` noto'g'ri qo'yilgan yoki mexanik kalit relening holatini
   * ushlab turgan bo'lsa, "qo'lla -> o'qi -> mos emas -> qayta qo'lla" sikli har
   * majburiy sinxronizatsiyada takrorlanib, qurilmani ham, jurnalni ham behuda
   * yuklardi. Endi bir oynada faqat BIR marta qayta qo'llanadi.
   */
  private readonly driftGuard = new Map<string, number>();

  /** Cron takrorlanmasin (oldingi yurish tugamagan bo'lsa o'tkazib yuboriladi) */
  private reconcileRunning = false;

  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(Table) private readonly tableRepo: Repository<Table>,
    @InjectRepository(Settings) private readonly settingsRepo: Repository<Settings>,
    @InjectRepository(ClubBridge) private readonly bridgeRepo: Repository<ClubBridge>,
    @InjectRepository(TableLightEvent)
    private readonly eventRepo: Repository<TableLightEvent>,
    // Global AuditModule ro'yxatdan o'tmagan bo'lsa ham servis ishga tushaveradi
    @Optional() private readonly auditService?: AuditService,
    @Optional() private readonly tiers?: PlanTiersService,
  ) {}

  /**
   * Klub tarifida "Chiroq avtomatikasi" bormi. Yo'q bo'lsa avtomatika to'xtaydi:
   * kerakli holat bo'sh qaytadi (agent ham, DIRECT rejim ham hech narsani
   * yoqib-o'chirmaydi), boshqaruv API'si esa 403 (RequireFeature).
   */
  private async lightsAllowed(clubId: number): Promise<boolean> {
    if (!this.tiers) return true;
    const rows: Array<{ tier: string }> = await this.dataSource.query('SELECT "tier" FROM "clubs" WHERE "id" = $1', [clubId]);
    if (!rows.length) return true;
    return this.tiers.hasFeature({ tier: rows[0].tier as Club['tier'] }, 'lights');
  }

  // ---------------------------------------------------------------------------
  // Kerakli holat (desired state)
  // ---------------------------------------------------------------------------

  /**
   * Klubning chiroq ulangan barcha faol stollari va ularning kerakli holati.
   * Bitta so'rov: stollar + ustidagi active/paused sessiya + oxirgi yakunlangan
   * sessiya (grace) + yaqinlashayotgan bron (pre-on) + settings.
   * Bir stolda ikkita ochiq sessiya bo'lib qolsa 'active' 'paused' dan ustun.
   *
   * DIQQAT: grace va pre-on VAQT o'tishi bilan o'zgaradi, shuning uchun bu
   * so'rov uzun-polling ichida har soniyada qayta bajariladi (bridge.controller)
   * va DIRECT rejimdagi cron ham (30 s) buni ushlaydi.
   */
  async desiredState(clubId: number): Promise<LightDeviceState[]> {
    return (await this.desiredRows(clubId)).map((row) => this.toDeviceState(row));
  }

  /**
   * Kerakli holat so'rovining XOM qatorlari.
   * `desiredState` va `bridgeState` shu yerdan foydalanadi — ikkinchisiga
   * qatorlardagi `graceActive`/`preOnActive` ham kerak (uzun-polling qadamini
   * tanlash uchun), shuning uchun so'rov alohida metodga ajratilgan.
   */
  private async desiredRows(clubId: number): Promise<DesiredRow[]> {
    if (!(await this.lightsAllowed(clubId))) return [];
    const rows: DesiredRow[] = await this.dataSource.query(
      `SELECT t.id                                   AS "tableId",
              t.number                               AS "tableNumber",
              t.name                                 AS "tableName",
              t."lightDriver"                        AS "driver",
              t."lightHost"                          AS "host",
              t."lightChannel"                       AS "channel",
              t."lightInverted"                      AS "inverted",
              t."lightAuth"                          AS "auth",
              t."lightOnUrl"                         AS "onUrl",
              t."lightOffUrl"                        AS "offUrl",
              t."lightConfig"                        AS "config",
              t."updatedAt"::text                    AS "reportVersion",
              t."lightOverrideOn"                    AS "overrideOn",
              t."lightOverrideUntil"                 AS "overrideUntil",
              (t."lightOverrideUntil" IS NOT NULL
                 AND t."lightOverrideUntil" > now()) AS "overrideActive",
              s.status                               AS "sessionStatus",
              -- O'yin cheklovi ("30 daqiqaga") tugagan: to'xtagan, to'lanmagan — chiroq
              -- o'chiq. Fon tekshiruvi holatni yozguncha ham AYNAN tugash soniyasidan
              ((s.status = 'active' AND s."planEndsAt" IS NOT NULL AND s."planEndsAt" <= now())
                 OR (s.status = 'paused' AND s."expiredAt" IS NOT NULL))
                                                     AS "timeUp",
              (s.status = 'active' AND s."planEndsAt" IS NOT NULL
                 AND s."planEndsAt" <= now() + interval '5 seconds')
                                                     AS "planSoon",
              s."planEndsAt"                         AS "planEndsAt",
              s."expiredAt"                          AS "expiredAt",
              COALESCE(st."lightOffOnPause", false)  AS "offOnPause",
              -- Vaqti tugab to'xtagan o'yin yakunlangach chiroq qayta YONMAYDI (grace yo'q)
              (fin."endTime" IS NOT NULL AND fin."expiredAt" IS NULL
                 AND COALESCE(st."lightOffDelaySec", 0) > 0
                 AND fin."endTime" > now() - make_interval(secs => COALESCE(st."lightOffDelaySec", 0)))
                                                     AS "graceActive",
              (res.id IS NOT NULL AND COALESCE(st."lightPreOnMinutes", 0) > 0)
                                                     AS "preOnActive",
              COALESCE(st."lightOffDelaySec", 0)     AS "offDelaySec",
              COALESCE(st."lightPreOnMinutes", 0)    AS "preOnMinutes",
              -- Chiroq markazi internetsiz ham grace va bron oldidan yoqishni
              -- o'zi hisoblashi uchun XOM qiymatlar (bridge/lib/rules.js)
              CASE WHEN fin."expiredAt" IS NULL THEN fin."endTime" END
                                                     AS "lastEndAt",
              upcoming.starts                        AS "reservationStarts"
       FROM tables t
       LEFT JOIN settings st ON st."clubId" = t."clubId"
       LEFT JOIN LATERAL (
         SELECT se.status, se."planEndsAt", se."expiredAt"
         FROM sessions se
         WHERE se."tableId" = t.id AND se.status IN ('active', 'paused')
         ORDER BY (se.status = 'active') DESC, se."startTime" DESC
         LIMIT 1
       ) s ON true
       LEFT JOIN LATERAL (
         SELECT se."endTime", se."expiredAt"
         FROM sessions se
         WHERE se."tableId" = t.id
           -- Grace o'chiq bo'lsa (standart: 0) bu qidiruv umuman kerak emas:
           -- PG shartni "One-Time Filter" ga aylantirib LATERAL ni o'tkazib yuboradi
           AND COALESCE(st."lightOffDelaySec", 0) > 0
           AND se.status IN ('completed', 'cancelled')
           AND se."endTime" IS NOT NULL
         ORDER BY se."endTime" DESC
         LIMIT 1
       ) fin ON true
       LEFT JOIN LATERAL (
         SELECT r.id
         FROM reservations r
         WHERE r."tableId" = t.id
           -- "Bron oldidan yoqish" o'chiq bo'lsa bronlar ham qidirilmaydi
           AND COALESCE(st."lightPreOnMinutes", 0) > 0
           AND r.status IN ('pending', 'confirmed')
           AND r."startsAt" > now()
           AND r."startsAt" <= now() + make_interval(mins => COALESCE(st."lightPreOnMinutes", 0))
         LIMIT 1
       ) res ON true
       LEFT JOIN LATERAL (
         -- Keyingi 24 soatdagi bronlar (internetsiz ishlash chegarasi bilan bir xil):
         -- aloqa uzilsa ham chiroq markazi bron oldidan o'z vaqtida yoqadi
         SELECT array_agg(u."startsAt" ORDER BY u."startsAt") AS starts
         FROM (
           SELECT r2."startsAt"
           FROM reservations r2
           WHERE r2."tableId" = t.id
             AND COALESCE(st."lightPreOnMinutes", 0) > 0
             AND r2.status IN ('pending', 'confirmed')
             AND r2."startsAt" > now()
             AND r2."startsAt" <= now() + interval '24 hours'
           ORDER BY r2."startsAt"
           LIMIT 20
         ) u
       ) upcoming ON true
       WHERE t."clubId" = $1
         AND t."isActive" = true
         AND t."lightDriver" <> 'none'
         AND (t."lightHost" IS NOT NULL
              OR t."lightOnUrl" IS NOT NULL
              OR t."lightConfig" IS NOT NULL
              -- USB HID platada manzil ham, majburiy sozlama ham yo'q (bitta plata)
              OR t."lightDriver" = 'usb_hid')
       ORDER BY t.id`,
      [clubId],
    );

    return rows;
  }

  /** Xom qatordan agent/DIRECT rejim uchun qurilma tavsifi */
  private toDeviceState(row: DesiredRow): LightDeviceState {
    return {
      tableId: Number(row.tableId),
      tableNumber: Number(row.tableNumber),
      tableName: row.tableName,
      driver: row.driver,
      host: row.host ?? '',
      channel: Number(row.channel),
      inverted: row.inverted,
      auth: row.auth,
      onUrl: row.onUrl,
      offUrl: row.offUrl,
      config: row.config ?? null,
      desired: this.resolveDesired(row),
      reportVersion: row.reportVersion,
    };
  }

  /**
   * Chiroq markazi uchun XOM holat: o'yin, oxirgi tugash vaqti, qo'lda boshqaruv
   * va bronlar. Markaz bulut bilan aloqa uzilganda ham shu qiymatlardan kerakli
   * holatni serverdagi qoida bilan o'zi hisoblaydi (bridge/lib/rules.js).
   */
  private toDeviceModel(row: DesiredRow): LightDeviceModel {
    const iso = (value: Date | string | null | undefined): string | null => {
      if (!value) return null;
      const date = value instanceof Date ? value : new Date(value);
      return Number.isNaN(date.getTime()) ? null : date.toISOString();
    };
    // Vaqti tugagan o'yin markaz uchun "o'yin yo'q": eski markaz ham chiroqni o'chiradi
    const timeUp = row.timeUp === true;
    const session = !timeUp && (row.sessionStatus === 'active' || row.sessionStatus === 'paused')
      ? row.sessionStatus
      : null;
    return {
      session,
      lastEndAt: iso(row.lastEndAt),
      overrideOn: typeof row.overrideOn === 'boolean' ? row.overrideOn : null,
      overrideUntil: iso(row.overrideUntil),
      reservations: (Array.isArray(row.reservationStarts) ? row.reservationStarts : [])
        .map((value) => iso(value))
        .filter((value): value is string => value !== null),
      planEndsAt: session === 'active' ? iso(row.planEndsAt) : null,
      timeUpAt: timeUp ? iso(row.expiredAt ?? row.planEndsAt) : null,
    };
  }

  /**
   * Uzun-polling uchun BITTA suratga olish: sozlamalar + qurilmalar + version +
   * `timeSensitive`.
   *
   * `timeSensitive` — klubda hozir VAQTGA bog'liq o'tish kutilyaptimi (grace
   * oynasi ochiq yoki bron oldidan yoqish oynasi ichida bron bor). Kutilmasa
   * uzun-polling kerakli holatni har soniyada emas, kamroq qayta hisoblaydi:
   * DB dagi har qanday o'zgarish baribir `pokeClub` bilan DARHOL uyg'otadi,
   * shuning uchun javob tezligi yomonlashmaydi, 24/7 DB yuki esa kamayadi.
   */
  async bridgeState(clubId: number): Promise<LightBridgeState> {
    const settings = await this.clubLightSettings(clubId);
    const tag = this.settingsTag(settings);

    const rules = {
      offOnPause: settings.offOnPause,
      offDelaySec: settings.offDelaySec,
      preOnMinutes: settings.preOnMinutes,
    };
    const rulesTag = `${tag}:${rules.offOnPause ? 1 : 0}:${rules.offDelaySec}:${rules.preOnMinutes}`;

    // Rejim 'bridge' bo'lmasa agentga bo'sh ro'yxat beriladi (relega tegilmaydi)
    if (settings.mode !== LightMode.BRIDGE) {
      return { settings, rules, devices: [], version: this.stateVersion([], rulesTag), timeSensitive: false };
    }

    const rows = await this.desiredRows(clubId);
    const devices = rows.map((row) => {
      const device = this.toDeviceState(row);
      device.model = this.toDeviceModel(row);
      device.commandRevision = createHash('sha256')
        .update(`${this.stateVersion([device], rulesTag)}:${row.overrideUntil ? new Date(row.overrideUntil).toISOString() : ''}`)
        .digest('hex');
      return device;
    });
    return {
      settings,
      rules,
      devices,
      version: this.stateVersion(devices, rulesTag),
      // Override MUDDATI tugashi ham vaqtga bog'liq o'tish: u tugagach DB da hech
      // narsa o'zgarmaydi va `pokeClub` chaqirilmaydi, shuning uchun bunday klubda
      // qadam qisqartirilmasa chiroq avtomatik holatga kech qaytardi
      timeSensitive: rows.some(
        (row) => row.graceActive || row.preOnActive || row.overrideActive || row.planSoon === true,
      ),
    };
  }

  /**
   * Uzun-polling versiyasiga qo'shiladigan sozlama "belgisi": rejim, majburiy
   * sinxronizatsiya oralig'i va verify o'zgarsa ham agent yangi javob oladi.
   */
  settingsTag(settings: ClubLightSettings): string {
    return `${settings.mode}:${settings.forceSyncSec}:${settings.verify ? 1 : 0}`;
  }

  /**
   * Kerakli ro'yxatning barqaror sha1 xeshi — bridge uzun-pollingi shunga tayanadi.
   * Xeshga faqat `desired` emas, ULANISH maydonlari ham kiradi: admin manzilni
   * yoki drayverni o'zgartirsa ham agent darhol yangi ro'yxatni oladi.
   * `extra` — ro'yxatdan tashqaridagi qiymatlar (forceSyncMs, verify).
   */
  stateVersion(devices: LightDeviceState[], extra = ''): string {
    const payload = [...devices]
      .sort((a, b) => a.tableId - b.tableId)
      .map((device) =>
        [
          device.tableId,
          device.commandRevision ?? '',
          device.desired ? 1 : 0,
          device.driver,
          device.host,
          device.channel,
          device.inverted ? 1 : 0,
          device.auth ?? '',
          device.onUrl ?? '',
          device.offUrl ?? '',
          device.config ? JSON.stringify(device.config) : '',
          // Xom holat o'zgarsa (o'yin tugadi, bron qo'shildi) markaz yangi javob oladi
          device.model ? JSON.stringify(device.model) : '',
        ].join('|'),
      )
      .join(';');
    return createHash('sha1').update(`${extra}#${payload}`).digest('hex');
  }

  /**
   * Klubning chiroq sozlamalari (30 s kesh): rejim, pauza qoidasi, grace,
   * bron oldidan yoqish, majburiy sinxronizatsiya oralig'i va verify.
   * HECH QACHON throw qilmaydi — DB xatosi bo'lsa eski kesh yoki standart qiymat.
   */
  async clubLightSettings(clubId: number): Promise<ClubLightSettings> {
    const cached = this.settingsCache.get(clubId);
    if (cached && Date.now() - cached.loadedAt < SETTINGS_CACHE_TTL_MS) return cached.value;

    try {
      const settings = await this.settingsRepo.findOne({
        where: { clubId },
        select: {
          id: true,
          lightMode: true,
          lightOffOnPause: true,
          lightOffDelaySec: true,
          lightPreOnMinutes: true,
          lightForceSyncSec: true,
          lightVerify: true,
        },
      });
      const value = this.toClubSettings(settings);
      this.settingsCache.set(clubId, { value, loadedAt: Date.now() });
      return value;
    } catch (err) {
      // DB xatosi chiroq tufayli asosiy oqimga chiqmasin — eski kesh yoki standart
      this.logger.error(`Chiroq sozlamalari o'qilmadi (club=${clubId}): ${(err as Error).message}`);
      return cached?.value ?? this.toClubSettings(null);
    }
  }

  /** Klub chiroq rejimi — sozlamalar yo'q yoki xato bo'lsa 'off' */
  async clubLightMode(clubId: number): Promise<LightMode> {
    return (await this.clubLightSettings(clubId)).mode;
  }

  /** Sozlama o'zgarganda keshni darhol bekor qilish uchun */
  invalidateModeCache(clubId: number): void {
    this.settingsCache.delete(clubId);
  }

  // ---------------------------------------------------------------------------
  // Tezkor uyg'otish (instant wake)
  // ---------------------------------------------------------------------------

  /**
   * Klub holati o'zgardi — shu klubning uzun-pollinglarini DARHOL uyg'otadi.
   * HECH QACHON throw qilmaydi (sessiya oqimidan ham chaqirilishi mumkin).
   *
   * Ko'p instansiyali deploy uchun bu YAGONA mexanizm emas: uzun-polling baribir
   * har POLL_STEP_MS da kerakli holatni qayta hisoblaydi — uyg'otish faqat
   * kechikishni qisqartiradi.
   */
  pokeClub(clubId: number): void {
    try {
      const bucket = this.waiters.get(clubId);
      if (!bucket || bucket.size === 0) return;
      // Avval ro'yxatdan olib tashlaymiz: resolverlar ichida qayta yozilmasin
      this.waiters.delete(clubId);
      for (const wake of [...bucket]) {
        try {
          wake();
        } catch {
          // Bitta kutuvchining xatosi qolganlarini uyg'otishga halaqit bermasin
        }
      }
    } catch (err) {
      this.logger.warn(`Uyg'otish xatosi (club=${clubId}): ${(err as Error).message}`);
    }
  }

  /**
   * Uyg'otishni yoki `ms` tugashini kutadi (qaysi biri avval bo'lsa).
   * Chegaradan ortiq kutuvchi bo'lsa oddiy taymer bilan kutiladi — bitta klub
   * cheksiz resolverlar to'plab qo'ymasin.
   */
  waitForChange(clubId: number, ms: number): Promise<void> {
    const delay = Math.max(0, ms);
    return new Promise<void>((resolve) => {
      let bucket = this.waiters.get(clubId);
      if (bucket && bucket.size >= MAX_WAITERS_PER_CLUB) {
        const plain = setTimeout(resolve, delay);
        if (typeof plain.unref === 'function') plain.unref();
        return;
      }
      if (!bucket) {
        bucket = new Set<() => void>();
        this.waiters.set(clubId, bucket);
      }

      const owned = bucket;
      let timer: NodeJS.Timeout | undefined;
      let done = false;
      const finish = (): void => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        owned.delete(finish);
        // Faqat O'ZIMIZNING to'plamimiz bo'sh qolgan bo'lsa kalitni tozalaymiz
        if (owned.size === 0 && this.waiters.get(clubId) === owned) this.waiters.delete(clubId);
        resolve();
      };

      owned.add(finish);
      timer = setTimeout(finish, delay);
      // Node jarayoni faqat shu taymer uchun tirik turmasin
      if (typeof timer.unref === 'function') timer.unref();
    });
  }

  // ---------------------------------------------------------------------------
  // Klub paneli: ko'rinish va sozlamalar
  // ---------------------------------------------------------------------------

  /**
   * Panel uchun to'liq ko'rinish: klub rejimi, agent holati va BARCHA stollar
   * (chiroq ulanmaganlari ham — ularni shu yerdan sozlash mumkin).
   * Sozlamalar keshdan emas, DB dan o'qiladi — panel doim yangi qiymatni ko'rsatsin.
   */
  async overview(clubId: number): Promise<LightOverview> {
    const settings = await this.settingsRepo.findOne({ where: { clubId } });
    const resolved = this.toClubSettings(settings);

    const rows: PanelRow[] = await this.dataSource.query(
      `SELECT t.id                                   AS "tableId",
              t.number                               AS "tableNumber",
              t.name                                 AS "tableName",
              t."isActive"                           AS "isActive",
              t."lightDriver"                        AS "driver",
              t."lightHost"                          AS "host",
              t."lightChannel"                       AS "channel",
              t."lightInverted"                      AS "inverted",
              (t."lightAuth" IS NOT NULL)            AS "hasAuth",
              t."lightOnUrl"                         AS "onUrl",
              t."lightOffUrl"                        AS "offUrl",
              t."lightConfig"                        AS "config",
              t."lightOverrideOn"                    AS "overrideOn",
              t."lightOverrideUntil"                 AS "overrideUntil",
              (t."lightOverrideUntil" IS NOT NULL
                 AND t."lightOverrideUntil" > now()) AS "overrideActive",
              t."lightState"                         AS "state",
              t."lightSyncedAt"                      AS "syncedAt",
              t."lightError"                         AS "error",
              s.status                               AS "sessionStatus",
              -- O'yin cheklovi ("30 daqiqaga") tugagan: to'xtagan, to'lanmagan — chiroq
              -- o'chiq. Fon tekshiruvi holatni yozguncha ham AYNAN tugash soniyasidan
              ((s.status = 'active' AND s."planEndsAt" IS NOT NULL AND s."planEndsAt" <= now())
                 OR (s.status = 'paused' AND s."expiredAt" IS NOT NULL))
                                                     AS "timeUp",
              (s.status = 'active' AND s."planEndsAt" IS NOT NULL
                 AND s."planEndsAt" <= now() + interval '5 seconds')
                                                     AS "planSoon",
              s."planEndsAt"                         AS "planEndsAt",
              s."expiredAt"                          AS "expiredAt",
              COALESCE(st."lightOffOnPause", false)  AS "offOnPause",
              -- Vaqti tugab to'xtagan o'yin yakunlangach chiroq qayta YONMAYDI (grace yo'q)
              (fin."endTime" IS NOT NULL AND fin."expiredAt" IS NULL
                 AND COALESCE(st."lightOffDelaySec", 0) > 0
                 AND fin."endTime" > now() - make_interval(secs => COALESCE(st."lightOffDelaySec", 0)))
                                                     AS "graceActive",
              (res.id IS NOT NULL AND COALESCE(st."lightPreOnMinutes", 0) > 0)
                                                     AS "preOnActive",
              COALESCE(st."lightOffDelaySec", 0)     AS "offDelaySec",
              COALESCE(st."lightPreOnMinutes", 0)    AS "preOnMinutes"
       FROM tables t
       LEFT JOIN settings st ON st."clubId" = t."clubId"
       LEFT JOIN LATERAL (
         SELECT se.status, se."planEndsAt", se."expiredAt"
         FROM sessions se
         WHERE se."tableId" = t.id AND se.status IN ('active', 'paused')
         ORDER BY (se.status = 'active') DESC, se."startTime" DESC
         LIMIT 1
       ) s ON true
       LEFT JOIN LATERAL (
         SELECT se."endTime", se."expiredAt"
         FROM sessions se
         WHERE se."tableId" = t.id
           -- Grace o'chiq bo'lsa sessiyalar jadvaliga umuman kirilmaydi
           AND COALESCE(st."lightOffDelaySec", 0) > 0
           AND se.status IN ('completed', 'cancelled')
           AND se."endTime" IS NOT NULL
         ORDER BY se."endTime" DESC
         LIMIT 1
       ) fin ON true
       LEFT JOIN LATERAL (
         SELECT r.id
         FROM reservations r
         WHERE r."tableId" = t.id
           -- "Bron oldidan yoqish" o'chiq bo'lsa bronlar ham qidirilmaydi
           AND COALESCE(st."lightPreOnMinutes", 0) > 0
           AND r.status IN ('pending', 'confirmed')
           AND r."startsAt" > now()
           AND r."startsAt" <= now() + make_interval(mins => COALESCE(st."lightPreOnMinutes", 0))
         LIMIT 1
       ) res ON true
       WHERE t."clubId" = $1
       ORDER BY t.number, t.id`,
      [clubId],
    );

    return {
      mode: resolved.mode,
      offOnPause: resolved.offOnPause,
      offDelaySec: resolved.offDelaySec,
      preOnMinutes: resolved.preOnMinutes,
      forceSyncSec: resolved.forceSyncSec,
      verify: resolved.verify,
      serverNow: new Date().toISOString(),
      forceSyncMs: resolved.forceSyncSec * 1000,
      bridge: await this.bridgeStatus(clubId),
      tables: rows.map((row) => ({
        tableId: Number(row.tableId),
        tableNumber: Number(row.tableNumber),
        tableName: row.tableName,
        isActive: row.isActive,
        driver: row.driver,
        host: row.host,
        channel: Number(row.channel),
        inverted: row.inverted,
        hasAuth: row.hasAuth,
        onUrl: row.onUrl,
        offUrl: row.offUrl,
        config: row.config ?? null,
        overrideOn: row.overrideOn,
        overrideUntil: row.overrideUntil,
        overrideActive: row.overrideActive,
        state: row.state,
        syncedAt: row.syncedAt,
        error: row.error,
        sessionStatus: row.sessionStatus,
        desired: this.resolveDesired(row),
      })),
    };
  }

  /** Klub agentining holati (token qaytarilmaydi) */
  async bridgeStatus(clubId: number): Promise<LightBridgeStatus> {
    const bridge = await this.bridgeRepo.findOne({ where: { clubId } });
    if (!bridge) {
      return { exists: false, name: null, lastSeenAt: null, online: false, agentVersion: null };
    }
    const lastSeenMs = bridge.lastSeenAt ? new Date(bridge.lastSeenAt).getTime() : 0;
    return {
      exists: true,
      name: bridge.name,
      lastSeenAt: bridge.lastSeenAt,
      online: bridge.isActive && Date.now() - lastSeenMs < BRIDGE_ONLINE_MS,
      agentVersion: bridge.agentVersion,
    };
  }

  /**
   * Klubning chiroq sozlamalari. Sozlamalar yozuvi bo'lmasa yaratiladi
   * (settings.service dagi kabi, parallel so'rovga chidamli).
   */
  async updateSettings(
    clubId: number,
    dto: UpdateLightSettingsDto,
  ): Promise<ClubLightSettings> {
    let settings = await this.settingsRepo.findOne({ where: { clubId } });
    if (!settings) {
      try {
        settings = await this.settingsRepo.save({ clubId });
      } catch (err) {
        settings = await this.settingsRepo.findOne({ where: { clubId } });
        if (!settings) throw err;
      }
    }

    settings.lightMode = dto.mode;
    // NOT NULL ustunlar: @IsOptional() literal `null` ni ham o'tkazib yuboradi,
    // shuning uchun `!= null` (undefined ham, null ham e'tiborsiz qoldiriladi)
    if (dto.offOnPause != null) settings.lightOffOnPause = dto.offOnPause;
    if (dto.offDelaySec != null) settings.lightOffDelaySec = dto.offDelaySec;
    if (dto.preOnMinutes != null) settings.lightPreOnMinutes = dto.preOnMinutes;
    if (dto.forceSyncSec != null) settings.lightForceSyncSec = dto.forceSyncSec;
    if (dto.verify != null) settings.lightVerify = dto.verify;
    const saved = await this.settingsRepo.save(settings);

    // Kesh darhol bekor qilinadi, agentlar uyg'otiladi, so'ng fon rejimida
    // moslashtirish (kutilmaydi — sozlama saqlash chiroq tufayli sekinlashmasin)
    this.invalidateModeCache(clubId);
    this.pokeClub(clubId);
    void this.syncClub(clubId, 'settings');

    return this.toClubSettings(saved);
  }

  /**
   * Stolning rele sozlamalari. Faqat yuborilgan maydonlar yangilanadi;
   * bo'sh satr yoki null — qiymatni tozalaydi.
   * Manzil FORMATI va drayverga xos maydonlar shu yerda tekshiriladi; DIRECT
   * rejimdagi "faqat lokal IP" cheklovi buyruq yuborilayotganda (applyDevice)
   * qo'llanadi — rejim keyin o'zgarishi mumkinligi uchun.
   */
  async updateTableDevice(
    clubId: number,
    tableId: number,
    dto: UpdateTableLightDto,
  ): Promise<LightTableConfig> {
    const [saved] = await this.saveTableDevices(clubId, [{ ...dto, tableId }]);
    return saved;
  }

  /**
   * Bir nechta stolni BIR MARTADA sozlash — masalan 8 kanalli plata 8 ta stolga.
   * Hammasi bitta tranzaksiyada: bittasi xato bo'lsa hech biri saqlanmaydi, va
   * rele chiqishlari ro'yxat ICHIDA ham, boshqa stollar bilan ham takrorlanmasligi
   * tekshiriladi.
   */
  async updateTableDevices(
    clubId: number,
    items: Array<UpdateTableLightDto & { tableId: number }>,
  ): Promise<LightTableConfig[]> {
    return this.saveTableDevices(clubId, items);
  }

  /** Stol yozuvi + so'rov -> yangi rele sozlamasi (yuborilmagan maydon eskicha qoladi) */
  private nextDeviceSettings(table: Table, dto: UpdateTableLightDto) {
    // `channel`/`inverted` — NOT NULL ustunlar: `!= null` (undefined ham, null
    // ham eski qiymatni qoldiradi). Qolganlari nullable — ular `!== undefined`
    // bo'yicha tozalanishi mumkin (normalizeText null ni ham qabul qiladi).
    return {
      driver: dto.driver ?? table.lightDriver,
      host: dto.host !== undefined ? normalizeText(dto.host) : table.lightHost,
      channel: dto.channel != null ? dto.channel : table.lightChannel,
      inverted: dto.inverted != null ? dto.inverted : table.lightInverted,
      auth: dto.auth !== undefined ? normalizeText(dto.auth) : table.lightAuth,
      onUrl: dto.onUrl !== undefined ? normalizeText(dto.onUrl) : table.lightOnUrl,
      offUrl: dto.offUrl !== undefined ? normalizeText(dto.offUrl) : table.lightOffUrl,
      config:
        dto.config !== undefined
          ? this.sanitizeConfig(dto.config)
          : this.sanitizeConfig(table.lightConfig),
    };
  }

  private async saveTableDevices(
    clubId: number,
    items: Array<UpdateTableLightDto & { tableId: number }>,
  ): Promise<LightTableConfig[]> {
    if (!items.length) return [];
    const ids = items.map((item) => item.tableId);
    if (new Set(ids).size !== ids.length) {
      throw new BadRequestException({ key: 'lights.duplicateTable' });
    }
    const mode = await this.clubLightMode(clubId);

    const saved = await this.dataSource.transaction(async (manager) => {
      // Concurrent setup requests for one club must not assign one relay output
      // twice. Independent clubs remain isolated and do not block one another.
      await manager.query('SELECT pg_advisory_xact_lock($1, $2)', [23918, clubId]);
      // Ulanish maydonlari (auth/host/URL/config) entityda `select: false` — bu yerda
      // ataylab qo'shib o'qiymiz: yuborilmagan maydon eski qiymatida qolsin va
      // javobdagi `hasAuth` to'g'ri hisoblansin
      const tables = await manager.getRepository(Table).createQueryBuilder('t')
        .addSelect(['t.lightHost', 't.lightAuth', 't.lightOnUrl', 't.lightOffUrl', 't.lightConfig'])
        .where('t."clubId" = :clubId AND t.id IN (:...ids)', { clubId, ids })
        .getMany();
      if (tables.length !== ids.length) throw new NotFoundException({ key: 'tables.notFound' });
      const byId = new Map(tables.map((table) => [table.id, table]));

      for (const item of items) {
        const table = byId.get(item.tableId)!;
        const next = this.nextDeviceSettings(table, item);
        if (next.host && !isValidHost(next.host)) {
          throw new BadRequestException({ key: 'lights.invalidHost' });
        }
        // Klub 'direct' rejimida bo'lsa MQTT/TCP/Modbus/serial va boshqa lokal
        // drayverlarni saqlashga ruxsat berilmaydi — bulut server ularni bajara olmaydi
        if (next.driver !== LightDriver.NONE && BRIDGE_ONLY_DRIVERS.includes(next.driver)
          && mode === LightMode.DIRECT) {
          throw new BadRequestException({ key: 'lights.driverBridgeOnly' });
        }
        this.assertDeviceConfig(next.driver, next.host, next.onUrl, next.offUrl, next.config, Boolean(next.auth));

        table.lightDriver = next.driver;
        table.lightHost = next.host;
        table.lightChannel = next.channel;
        table.lightInverted = next.inverted;
        table.lightAuth = next.auth;
        table.lightOnUrl = next.onUrl;
        table.lightOffUrl = next.offUrl;
        table.lightConfig = next.config;
        // Sozlama o'zgardi — oldingi holat/xato endi ishonchsiz, qayta sinxronlanadi
        table.lightState = null;
        table.lightSyncedAt = null;
        table.lightError = null;
      }

      // Rele chiqishlari: avval ro'yxatning o'zi ichida, keyin qolgan stollar bilan
      const taken = new Map<string, number>();
      const ordered = [...tables].sort((a, b) => a.number - b.number);
      for (const table of ordered) {
        for (const key of lightOutputKeys(this.toDevice(table, false))) {
          const owner = taken.get(key);
          if (owner !== undefined) {
            throw new BadRequestException({ key: 'lights.outputInUse', args: { table: owner } });
          }
          taken.set(key, table.number);
        }
      }
      if (taken.size > 0) {
        const others = await manager.getRepository(Table).createQueryBuilder('t')
          .addSelect(['t.lightHost', 't.lightConfig'])
          .where('t."clubId" = :clubId AND t.id NOT IN (:...ids) AND t."lightDriver" <> :none',
            { clubId, ids, none: LightDriver.NONE })
          .getMany();
        for (const other of others) {
          if (lightOutputKeys(this.toDevice(other, false)).some((key) => taken.has(key))) {
            throw new BadRequestException({ key: 'lights.outputInUse', args: { table: other.number } });
          }
        }
      }
      return manager.getRepository(Table).save(tables);
    });

    for (const table of saved) {
      // Sozlama o'zgardi (masalan `inverted` to'g'rilandi) — drift "tinch qo'yish"
      // belgisi ham bekor qilinadi, aks holda tuzatish keyingi oynagacha kutardi
      this.driftGuard.delete(this.driftKey(clubId, table.id));
    }
    // Javob kutilmaydi — chiroq hech qachon so'rovni sekinlashtirmasligi kerak
    this.pokeClub(clubId);
    for (const table of saved) void this.syncTable(clubId, table.id, 'settings');
    const byId = new Map(saved.map((table) => [table.id, table]));
    return items.map((item) => this.toConfig(byId.get(item.tableId)!));
  }

  // ---------------------------------------------------------------------------
  // Sinxronlash (DIRECT rejim)
  // ---------------------------------------------------------------------------

  /**
   * Bitta stolning chirog'ini kerakli holatga keltiradi.
   * BRIDGE rejimida darhol qaytadi — agent holatni o'zi olib qo'llaydi.
   * HECH QACHON throw qilmaydi (sessiya amallaridan fire-and-forget chaqirish uchun).
   */
  async syncTable(
    clubId: number,
    tableId: number,
    source: LightEventSource = 'session',
    userId: number | null = null,
  ): Promise<void> {
    try {
      const settings = await this.clubLightSettings(clubId);
      if (settings.mode !== LightMode.DIRECT) return;

      const devices = await this.desiredState(clubId);
      const device = devices.find((item) => item.tableId === tableId);
      if (!device) return;

      await this.applyDevice(clubId, device, {
        source,
        userId,
        verify: settings.verify,
        forceSyncMs: settings.forceSyncSec * 1000,
      });
    } catch (err) {
      this.logger.error(
        `Chiroqni sinxronlash xatosi (club=${clubId}, table=${tableId}): ${(err as Error).message}`,
      );
    }
  }

  /**
   * Sessiya amali (boshlash / pauza / davom ettirish / transfer / yakunlash /
   * bekor qilish) sodir bo'lgach chaqiriladi.
   *
   * Avval QO'LDA BOSHQARUV (override) bekor qilinadi, keyin chiroq avtomatik
   * holatga keltiriladi. Sababi: kassir bo'sh stolda chiroqni qo'lda o'chirsa,
   * override 30 daqiqa amal qilardi va shu oraliqda BOSHLANGAN o'yin davomida
   * stol qorong'i qolardi. Sessiya amali — foydalanuvchining aniq niyati,
   * shuning uchun undan keyin doim avtomatika ustun turadi.
   *
   * HECH QACHON throw qilmaydi (sessiya oqimidan fire-and-forget chaqiriladi).
   */
  async onSessionChanged(clubId: number, tableId: number): Promise<void> {
    try {
      // Faqat override o'rnatilgan bo'lsa yoziladi — ortiqcha UPDATE qilinmaydi
      await this.tableRepo.update(
        { id: tableId, clubId, lightOverrideUntil: Not(IsNull()) },
        { lightOverrideOn: null, lightOverrideUntil: null },
      );
    } catch (err) {
      this.logger.error(
        `Chiroq override'ini bekor qilib bo'lmadi (club=${clubId}, table=${tableId}): ${(err as Error).message}`,
      );
    }
    // Agent uzun-pollingi DARHOL uyg'onsin — o'yin boshlanishi bilan chiroq yonadi
    this.pokeClub(clubId);
    await this.syncTable(clubId, tableId, 'session');
  }

  /**
   * DIRECT rejimda klubning barcha chiroqlarini moslashtiradi.
   * Oxirgi ma'lum holat kerakli holatga teng va yaqinda muvaffaqiyatli qo'llangan
   * bo'lsa — qayta yuborilmaydi (rele bekorga bezovta qilinmasin), aks holda
   * qayta qo'llanadi. Majburiy takrorlash oralig'i klub sozlamasidan
   * (`lightForceSyncSec`) olinadi.
   */
  async syncClub(clubId: number, source: LightEventSource = 'sync'): Promise<void> {
    if (this.syncingClubs.has(clubId)) return;
    this.syncingClubs.add(clubId);
    try {
      const settings = await this.clubLightSettings(clubId);
      if (settings.mode !== LightMode.DIRECT) return;

      const devices = await this.desiredState(clubId);
      if (devices.length === 0) return;

      const known = await this.lastKnownStates(clubId);
      const now = Date.now();
      const forceSyncMs = settings.forceSyncSec * 1000;

      const pending = devices.filter((device) => {
        const state = known.get(device.tableId);
        const syncedAt = state?.lightSyncedAt ? new Date(state.lightSyncedAt).getTime() : 0;
        // Holat mos va yaqinda muvaffaqiyatli qo'llangan bo'lsa — tegilmaydi
        return !(
          !state?.lightError &&
          state?.lightState === device.desired &&
          now - syncedAt < forceSyncMs
        );
      });
      if (pending.length === 0) return;

      // Parallel, LEKIN bir klub ichida ≤ SYNC_DEVICE_CHUNK: javob bermaydigan
      // rele qolganlarini kutdirib qo'ymasin, ammo bir vaqtda ochiladigan
      // chiquvchi ulanishlar soni ham cheklanib tursin (agent runPool bilan mos).
      for (let index = 0; index < pending.length; index += SYNC_DEVICE_CHUNK) {
        const chunk = pending.slice(index, index + SYNC_DEVICE_CHUNK);
        await Promise.allSettled(
          chunk.map((device) =>
            this.applyDevice(clubId, device, {
              source,
              userId: null,
              verify: settings.verify,
              forceSyncMs,
            }),
          ),
        );
      }
    } catch (err) {
      this.logger.error(
        `Klub chiroqlarini sinxronlash xatosi (club=${clubId}): ${(err as Error).message}`,
      );
    } finally {
      this.syncingClubs.delete(clubId);
    }
  }

  /**
   * Har 30 soniyada FAQAT lightMode='direct' klublarni moslashtiradi.
   * BRIDGE rejimidagi klublar bu yerda umuman qatnashmaydi — ular uchun agent
   * o'zi uzun-polling qiladi. Grace/bron oldidan yoqish vaqtga bog'liq bo'lgani
   * uchun bu cron ularni ham ushlaydi. Butun tanasi try/catch ichida.
   */
  @Cron('*/30 * * * * *')
  async reconcile(): Promise<void> {
    if (this.reconcileRunning) return;
    this.reconcileRunning = true;
    try {
      const rows: Array<{ clubId: number }> = await this.dataSource.query(
        `SELECT s."clubId" AS "clubId" FROM settings s WHERE s."lightMode" = 'direct'`,
      );
      // Klublar 5 talik bo'laklarda PARALLEL yuritiladi: javob bermaydigan bitta
      // klub (rele osilib qolgan) qolganlarini kechiktirib qo'ymasin.
      // Bo'lak hajmi cheklangan — bir vaqtda ochiladigan ulanishlar ko'paymasin.
      for (let index = 0; index < rows.length; index += RECONCILE_CHUNK) {
        const chunk = rows.slice(index, index + RECONCILE_CHUNK);
        // syncClub o'zi ichida xatolarni yutadi — allSettled qo'shimcha himoya
        await Promise.allSettled(chunk.map((row) => this.syncClub(Number(row.clubId), 'sync')));
      }
    } catch (err) {
      this.logger.error(`Chiroq reconcile xatosi: ${(err as Error).message}`);
    } finally {
      this.reconcileRunning = false;
    }
  }

  /**
   * Kunlik tozalash: diagnostika jurnalining 30 kundan eski yozuvlari,
   * muddati o'tgan agent vazifalari va xotiradagi eskirgan belgilar o'chiriladi.
   *
   * O'chirish 5000 talik BO'LAKLARDA bajariladi: bitta ulkan DELETE uzoq
   * tranzaksiya ochib, jadvalni bloklab turardi. Filtr "at" bo'yicha —
   * unga migratsiyada alohida indeks qo'shilgan (seq scan bo'lmasin).
   * Butun tanasi try/catch ichida — hech qachon jarayonni to'xtatmaydi.
   */
  @Cron('0 20 3 * * *')
  async cleanupEvents(): Promise<void> {
    try {
      let total = 0;
      for (let step = 0; step < EVENTS_CLEANUP_MAX_STEPS; step += 1) {
        const result: unknown = await this.dataSource.query(
          `DELETE FROM table_light_events
           WHERE id IN (
             SELECT id FROM table_light_events
             WHERE "at" < now() - make_interval(days => $1)
             LIMIT $2
           )`,
          [EVENTS_RETENTION_DAYS, EVENTS_CLEANUP_BATCH],
        );
        // node-postgres DELETE uchun [rows, affected] qaytaradi
        const affected = Array.isArray(result) ? Number(result[1] ?? 0) : 0;
        total += affected;
        // Bo'lak to'lmadi — eski yozuv qolmadi
        if (affected < EVENTS_CLEANUP_BATCH) break;
      }
      if (total > 0) {
        this.logger.log(`Chiroq jurnali tozalandi: ${total} ta eski yozuv o'chirildi`);
      }
    } catch (err) {
      this.logger.error(`Chiroq jurnalini tozalash xatosi: ${(err as Error).message}`);
    }
    await this.pruneExpiredTasks();
    this.pruneDriftGuard();
  }

  // ---------------------------------------------------------------------------
  // Qo'lda boshqaruv va sinov
  // ---------------------------------------------------------------------------

  /**
   * Qo'lda boshqaruv (override): on=null bo'lsa bekor qilinadi va chiroq
   * avtomatik (sessiyaga bog'liq) holatga qaytadi. Aks holda `minutes` davomida
   * berilgan qiymat ustun turadi; `'hold'` — muddatsiz (bekor qilinguncha yoki
   * shu stolda o'yin amali bo'lguncha). Sinxronlash kutilmaydi (fire-and-forget).
   */
  async setOverride(
    clubId: number,
    tableId: number,
    on: boolean | null,
    minutes: number | 'hold',
    userId: number | null = null,
  ): Promise<Table> {
    // toConfig() dagi `hasAuth`/`config` to'g'ri qaytishi uchun yopiq ustunlar ham o'qiladi
    const table = await this.findTableWithAuth(clubId, tableId);
    if (!table) throw new NotFoundException({ key: 'tables.notFound' });

    if (on === null) {
      table.lightOverrideOn = null;
      table.lightOverrideUntil = null;
    } else {
      const safeMinutes = minutes === 'hold'
        ? OVERRIDE_HOLD_MINUTES
        : Math.min(
            Math.max(Math.round(Number(minutes) || 0), OVERRIDE_MIN_MINUTES),
            OVERRIDE_MAX_MINUTES,
          );
      table.lightOverrideOn = on;
      table.lightOverrideUntil = new Date(Date.now() + safeMinutes * 60_000);
    }

    const saved = await this.tableRepo.save(table);

    // Qo'lda aralashuv — DOIM jurnalga yoziladi (rejimdan qat'i nazar)
    void this.logEvent({
      clubId,
      tableId,
      isOn: on,
      source: 'override',
      ok: true,
      error: null,
      userId,
    });

    // Agent darhol uyg'onsin, javob esa kutilmaydi
    this.pokeClub(clubId);
    void this.syncTable(clubId, tableId, 'override', userId);
    return saved;
  }

  /**
   * Master boshqaruv: klubning BARCHA chiroq ulangan faol stollariga bir vaqtda
   * override qo'yadi (on=true/false) yoki hammasini avtomatikaga qaytaradi
   * (on=null). Zalni yopish/ochish paytida bitta tugma bilan boshqarish uchun.
   * Qaytadi: nechta stol o'zgardi.
   */
  async setOverrideAll(
    clubId: number,
    on: boolean | null,
    minutes: number,
    userId: number | null = null,
  ): Promise<number> {
    const safeMinutes = Math.min(
      Math.max(Math.round(Number(minutes) || 0), OVERRIDE_MIN_MINUTES),
      OVERRIDE_MAX_MINUTES,
    );

    // Faqat chiroq sozlangan faol stollar (qolganlarida override ma'nosiz)
    const rows: Array<{ id: number }> = await this.dataSource.query(
      `SELECT t.id
       FROM tables t
       WHERE t."clubId" = $1 AND t."isActive" = true AND t."lightDriver" <> 'none'
       ORDER BY t.id`,
      [clubId],
    );
    const ids = rows.map((row) => Number(row.id));
    if (ids.length === 0) return 0;

    await this.tableRepo.update(
      { clubId, isActive: true, lightDriver: Not(LightDriver.NONE) },
      on === null
        ? { lightOverrideOn: null, lightOverrideUntil: null }
        : {
            lightOverrideOn: on,
            lightOverrideUntil: new Date(Date.now() + safeMinutes * 60_000),
          },
    );

    // Bitta insert bilan barcha stollar uchun jurnal yozuvi
    void this.logEvents(
      ids.map((tableId) => ({
        clubId,
        tableId,
        isOn: on,
        source: 'master' as LightEventSource,
        ok: true,
        error: null,
        userId,
      })),
    );

    this.pokeClub(clubId);
    void this.syncClub(clubId, 'master');
    return ids.length;
  }

  /**
   * Qurilmani sinash.
   *  - DIRECT: server relega o'zi murojaat qiladi, natija DARHOL qaytadi.
   *  - BRIDGE: bulut server lokal tarmoqqa chiqa olmaydi, shuning uchun sinov
   *    5 daqiqalik override qo'yish orqali bajariladi: kerakli holat o'zgaradi ->
   *    version o'zgaradi -> agent uzun-pollingdan darhol uyg'onib qo'llaydi.
   *    Javobda agentning OXIRGI hisoboti qaytariladi; haqiqiy natija bir necha
   *    soniyadan keyin stol yozuvida (lightState/lightError) ko'rinadi.
   */
  async testDevice(
    clubId: number,
    tableId: number,
    on: boolean,
    userId: number | null = null,
  ): Promise<{ ok: boolean; error: string | null; reason: LightTestReason }> {
    // DIRECT rejimda relega auth/config kerak — yopiq ustunlarni ataylab o'qiymiz
    const table = await this.findTableWithAuth(clubId, tableId);
    if (!table) throw new NotFoundException({ key: 'tables.notFound' });
    if (table.lightDriver === LightDriver.NONE) {
      return {
        ok: false,
        error: 'Bu stolda chiroq sozlanmagan (drayver: none)',
        reason: 'not_configured',
      };
    }

    const settings = await this.clubLightSettings(clubId);
    if (settings.mode === LightMode.OFF) {
      return { ok: false, error: "Chiroq boshqaruvi o'chirilgan (rejim: off)", reason: 'mode_off' };
    }

    if (settings.mode === LightMode.DIRECT) {
      const error = await this.applyDevice(clubId, this.toDevice(table, on), {
        source: 'test',
        userId,
        verify: settings.verify,
        always: true,
        forceSyncMs: settings.forceSyncSec * 1000,
      });
      // Sinovdan keyin qurilma holati kerakli holatdan farq qilishi mumkin —
      // paneldagi/agentdagi kuzatuvchilar buni darhol ko'rsin
      this.pokeClub(clubId);
      const verified = (table.lightConfig?.verify ?? settings.verify) && supportsLightReadback(this.toDevice(table, on));
      return { ok: error === null, error, reason: error !== null ? 'unreachable' : verified ? null : 'unconfirmed' };
    }

    // BRIDGE: buyruqni agentga override orqali yetkazamiz
    await this.setOverride(clubId, tableId, on, TEST_OVERRIDE_MINUTES, userId);
    return { ok: false, error: null, reason: 'queued' };
  }

  // ---------------------------------------------------------------------------
  // Diagnostika jurnali
  // ---------------------------------------------------------------------------

  /**
   * Oxirgi hodisalar (eng yangisi birinchi). Faqat shu klubning yozuvlari.
   * `limit` controllerda 1..200 oralig'ida tekshiriladi, bu yerda ham cheklanadi.
   */
  async events(clubId: number, limit = 50, tableId?: number): Promise<LightEventView[]> {
    const safeLimit = Math.min(Math.max(Math.round(Number(limit) || 0), 1), 200);
    const params: unknown[] = [clubId];
    let filter = '';
    if (tableId != null && Number.isInteger(tableId) && tableId > 0) {
      params.push(tableId);
      filter = ` AND e."tableId" = $${params.length}`;
    }
    params.push(safeLimit);

    const rows: LightEventView[] = await this.dataSource.query(
      `SELECT e.id            AS "id",
              e."at"          AS "at",
              e."tableId"     AS "tableId",
              t.number        AS "tableNumber",
              t.name          AS "tableName",
              e."isOn"        AS "isOn",
              e."source"      AS "source",
              e."ok"          AS "ok",
              e."error"       AS "error",
              u.name          AS "userName"
       FROM table_light_events e
       JOIN tables t ON t.id = e."tableId"
       LEFT JOIN users u ON u.id = e."userId"
       WHERE e."clubId" = $1${filter}
       ORDER BY e."at" DESC, e.id DESC
       LIMIT $${params.length}`,
      params,
    );

    return rows.map((row) => ({
      id: Number(row.id),
      at: row.at,
      tableId: Number(row.tableId),
      tableNumber: Number(row.tableNumber),
      tableName: row.tableName,
      isOn: row.isOn,
      source: row.source,
      ok: row.ok,
      error: row.error,
      userName: row.userName,
    }));
  }

  // ---------------------------------------------------------------------------
  // Qurilma qidirish (discover) — navbat va natija `club_bridges` jadvalida
  //
  // Ilgari ular jarayon XOTIRASIDA edi: ko'p instansiyali deployda vazifa
  // boshqa instansiyaga kelgan agentga yetib bormasdi, panel esa `queued: true`
  // deb ko'rsatardi. Endi navbat DB da va vazifa TASDIQLANMAGUNCHA saqlanadi:
  // natija kelmasa yoki javob yo'qolsa u agentga qayta beriladi.
  // ---------------------------------------------------------------------------

  /**
   * Qidiruvni navbatga qo'yadi. Skanni faqat klubdagi agent bajara oladi
   * (bulut server LAN ni ko'rmaydi), shuning uchun agent umuman ulanmagan bo'lsa
   * vazifa yaratilmaydi.
   */
  async queueDiscover(
    clubId: number,
    subnet?: string,
  ): Promise<{ queued: boolean; bridgeOnline: boolean }> {
    const bridge = await this.bridgeStatus(clubId);
    if (!bridge.exists) return { queued: false, bridgeOnline: false };

    const clean = normalizeText(subnet)?.slice(0, 20) ?? null;
    await this.dataSource.query(
      `UPDATE club_bridges
       SET "pendingTaskId" = $2,
           "pendingTaskType" = 'discover',
           "pendingTaskSubnet" = $3,
           "pendingTaskAt" = now(),
           -- Yangi vazifa: oldingi "olingan" belgisi tozalanadi
           "taskStartedAt" = NULL
       WHERE "clubId" = $1`,
      [clubId, randomBytes(8).toString('hex'), clean],
    );

    // Agent uzun-pollingi darhol uyg'onsin — vazifa bir zumda yetib boradi
    this.pokeClub(clubId);
    return { queued: true, bridgeOnline: bridge.online };
  }

  /**
   * Klub uchun agent olishi kerak bo'lgan vazifa bormi (uzun-pollingni uzish uchun).
   * HECH QACHON throw qilmaydi — uzun-polling siklidan chaqiriladi.
   */
  async hasPendingTasks(clubId: number): Promise<boolean> {
    try {
      const rows: Array<{ id: number }> = await this.dataSource.query(
        `SELECT b.id FROM club_bridges b
         WHERE b."clubId" = $1 ${TASK_TAKEABLE_SQL}
         LIMIT 1`,
        [clubId],
      );
      return rows.length > 0;
    } catch (err) {
      this.logger.warn(
        `Vazifa navbatini o'qib bo'lmadi (club=${clubId}): ${(err as Error).message}`,
      );
      return false;
    }
  }

  /**
   * Vazifalarni agentga BERADI. Vazifa navbatdan O'CHIRILMAYDI — faqat
   * `taskStartedAt` qo'yiladi: javob yo'lda yo'qolsa (yoki agent qayta ishga
   * tushsa) vazifa TASK_RETAKE_MS dan keyin qayta beriladi. Navbatdan chiqishi
   * uchun natija kelishi (`saveDiscovered`) yoki muddati o'tishi kerak.
   *
   * UPDATE ... RETURNING atomar: ikkita instansiya bir vaqtda so'rasa ham
   * vazifa faqat bittasiga tegadi.
   */
  async takeTasks(clubId: number): Promise<LightBridgeTask[]> {
    try {
      // UPDATE ... RETURNING → TypeORM `[rows, rowCount]` qaytaradi (returningRows izohi).
      // Avval natija to'g'ridan-to'g'ri map qilinardi: har javobda id siz ikkita
      // soxta "discover" vazifa ketib, agent har siklda 2 s uxlardi (chiroq
      // kechikishi ~2 s, qurilma qidirish esa umuman ishlamasdi).
      const rows = returningRows<{
        pendingTaskId: string;
        pendingTaskType: string | null;
        pendingTaskSubnet: string | null;
      }>(
        await this.dataSource.query(
          `UPDATE club_bridges
           SET "taskStartedAt" = now()
           WHERE "clubId" = $1 ${TASK_TAKEABLE_SQL}
           RETURNING "pendingTaskId", "pendingTaskType", "pendingTaskSubnet"`,
          [clubId],
        ),
      );
      return rows
        .filter((row) => typeof row.pendingTaskId === 'string' && row.pendingTaskId.length > 0)
        // Hozircha yagona tur — notanish turdagi yozuv agentga berilmaydi
        // (u muddati o'tguncha navbatda qoladi va keyin tozalanadi)
        .filter((row) => (row.pendingTaskType ?? 'discover') === 'discover')
        .map((row) => ({
          id: row.pendingTaskId,
          type: 'discover' as const,
          ...(row.pendingTaskSubnet ? { subnet: row.pendingTaskSubnet } : {}),
        }));
    } catch (err) {
      this.logger.warn(`Vazifani berib bo'lmadi (club=${clubId}): ${(err as Error).message}`);
      return [];
    }
  }

  /**
   * Agent yuborgan qidiruv natijasi. Natija `club_bridges."lastDiscover"` ga
   * yoziladi (vaqtinchalik yordamchi ma'lumot, `{ subnet, devices }` shaklida)
   * va shu bilan vazifa navbatdan CHIQADI.
   *
   * Vazifa FAQAT `taskId` aynan mos kelganda yopiladi. `taskId` yuborilmasa
   * (eski agent yoki qayta ishga tushgan agent) navbatdagi vazifaga UMUMAN
   * tegilmaydi — aks holda natija kelgan lahzada admin qo'ygan YANGI qidiruv
   * jimgina o'chib ketardi va skan hech qachon boshlanmasdi.
   */
  async saveDiscovered(
    clubId: number,
    taskId: string | undefined,
    subnet: string | null,
    devices: DiscoveredDevice[],
  ): Promise<number> {
    const limited = cleanDiscovered(devices).slice(0, DISCOVER_MAX_DEVICES);
    try {
      await this.dataSource.query(
        `UPDATE club_bridges
         SET "lastDiscoverAt" = now(),
             "lastDiscover" = $2::jsonb,
             -- Vazifa faqat AYNAN shu natija tegishli bo'lsa yopiladi
             "pendingTaskId" = CASE WHEN "pendingTaskId" = $3::varchar
                                    THEN NULL ELSE "pendingTaskId" END,
             "pendingTaskType" = CASE WHEN "pendingTaskId" = $3::varchar
                                    THEN NULL ELSE "pendingTaskType" END,
             "pendingTaskSubnet" = CASE WHEN "pendingTaskId" = $3::varchar
                                    THEN NULL ELSE "pendingTaskSubnet" END,
             "pendingTaskAt" = CASE WHEN "pendingTaskId" = $3::varchar
                                    THEN NULL ELSE "pendingTaskAt" END,
             "taskStartedAt" = CASE WHEN "pendingTaskId" = $3::varchar
                                    THEN NULL ELSE "taskStartedAt" END
         WHERE "clubId" = $1`,
        [clubId, JSON.stringify({ subnet: subnet ?? null, devices: limited }), taskId ?? null],
      );
    } catch (err) {
      this.logger.warn(
        `Qidiruv natijasini saqlab bo'lmadi (club=${clubId}): ${(err as Error).message}`,
      );
      return 0;
    }
    return limited.length;
  }

  /** Panel uchun qidiruv holati va oxirgi natija */
  async discoverResult(clubId: number): Promise<LightDiscoverResult> {
    const empty: LightDiscoverResult = {
      scannedAt: null,
      running: false,
      subnet: null,
      devices: [],
    };
    try {
      const rows: BridgeTaskRow[] = await this.dataSource.query(
        `SELECT b."lastDiscoverAt", b."lastDiscover",
                -- "ishlamoqda": navbatda muddati o'tmagan vazifa turibdi
                (b."pendingTaskId" IS NOT NULL
                   AND b."pendingTaskAt" > now() - make_interval(secs => $2)) AS "running"
         FROM club_bridges b
         WHERE b."clubId" = $1`,
        [clubId, TASK_TTL_MS / 1000],
      );
      const row = rows[0];
      if (!row) return empty;

      const payload = row.lastDiscover ?? null;
      const devices = Array.isArray(payload?.devices)
        ? (payload.devices as DiscoveredDevice[]).slice(0, DISCOVER_MAX_DEVICES)
        : [];
      return {
        scannedAt: row.lastDiscoverAt ? new Date(row.lastDiscoverAt).toISOString() : null,
        running: row.running === true,
        subnet: payload?.subnet ?? null,
        devices,
      };
    } catch (err) {
      this.logger.warn(
        `Qidiruv natijasini o'qib bo'lmadi (club=${clubId}): ${(err as Error).message}`,
      );
      return empty;
    }
  }

  // ---------------------------------------------------------------------------
  // Hisobot (agent -> server)
  // ---------------------------------------------------------------------------

  /**
   * Agent (yoki DIRECT rejimdagi server) hisobotini stol yozuvlariga yozadi.
   * Boshqa klubning stoli yuborilsa — jimgina o'tkazib yuboriladi (clubId filtri).
   *
   * `actual` (qurilmadan O'QILGAN holat) berilgan bo'lsa `lightState` aynan shu
   * qiymatga yoziladi; u agent qo'llagan holatdan farq qilsa hodisa 'drift'
   * sifatida jurnalga tushadi. Har bir hisobot uchun ortiqcha yozuv YOZILMAYDI —
   * jurnalga faqat holat o'zgargan yoki xato paydo bo'lgan qatorlar tushadi.
   *
   * `host` — Tuya relesi YANGI IP manzilda topildi (router qayta yoqilib DHCP boshqa IP
   * bergan): natijalar yozilgach stol sozlamasi shu manzilga yangilanadi (`healTuyaHost`).
   */
  async applyReport(clubId: number, results: LightReportItem[]): Promise<number> {
    const current = await this.bridgeState(clubId);
    if (current.settings.mode !== LightMode.BRIDGE) return 0;
    const devices = new Map(current.devices.map((device) => [device.tableId, device]));
    const moved: Array<{ tableId: number; from: string; to: string }> = [];
    let accepted = 0;
    for (const item of results) {
      const tableId = Number(item.tableId);
      const device = devices.get(tableId);
      if (!device) continue; // Includes cross-club, disabled and removed devices.
      if (item.commandRevision && item.commandRevision !== device.commandRevision) continue;
      // Rele yangi manzilda javob berdi — natija quyida rad etilsa ham (masalan, kerakli
      // holat shu orada o'zgargan) manzil to'g'ri: sozlama baribir yangilanadi
      const movedTo = this.movedTuyaHost(device, item);
      if (movedTo) moved.push({ tableId, from: device.host, to: movedTo });
      // Old agents cannot echo revisions, but a result for the opposite desired
      // state is still obsolete. Never promote delivery into readback evidence.
      if (item.on != null && item.on !== device.desired) continue;
      const actual = typeof item.actual === 'boolean' ? item.actual : null;
      const drifted = actual !== null && actual !== device.desired;
      const verificationMissing = (device.config?.verify ?? current.settings.verify)
        && supportsLightReadback(device) && actual === null;
      const success = item.ok && !drifted && !verificationMissing;
      const error = drifted ? DRIFT_REJECTED
        : item.ok && verificationMissing ? VERIFICATION_FAILED
        : this.withAttempts(item.error, item.attempts);
      const saved = await this.recordResult(
        clubId, tableId, success, actual, success ? null : error,
        { source: drifted ? 'drift' : 'sync', userId: null }, actual,
        device.reportVersion,
      );
      if (saved) accepted += 1;
    }
    // Manzil natijalardan KEYIN yangilanadi: `recordResult` tekshiradigan `updatedAt`
    // versiyasi shu yangilanishdan oldin o'qilgan
    let healed = 0;
    for (const move of moved) {
      if (await this.healTuyaHost(clubId, move.tableId, move.from, move.to)) healed += 1;
    }
    // Yangi manzil holat versiyasiga kiradi — agentlar uni uzun-pollingda darhol oladi
    if (healed > 0) this.pokeClub(clubId);
    return accepted;
  }

  /**
   * Agent hisobotidagi YANGI rele manzili qabul qilinadimi (qabul qilinsa — manzil).
   * Shartlar:
   *   - drayver Tuya: rele qurilma ID si bo'yicha topiladi, manzilda BOSHQA rele bo'lsa
   *     kalit mos kelmaydi — ya'ni topilgan manzil aynan shu stolning relesi;
   *   - buyruq bajarilgan (`ok`) va hisobot JORIY sozlamaga tegishli (`commandRevision`
   *     mos — revision manzilni ham o'z ichiga oladi, ya'ni agent aynan serverdagi
   *     hozirgi manzil bilan ishlagan; admin shu orada manzilni o'zgartirgan bo'lsa
   *     eski hisobot uni bosib ketmaydi);
   *   - lokal tarmoq IPv4 manzili (xususiy oraliq, ixtiyoriy port).
   */
  private movedTuyaHost(device: LightDeviceState, item: LightReportItem): string | null {
    if (!item.ok || !item.commandRevision || item.commandRevision !== device.commandRevision) return null;
    if (device.driver !== LightDriver.TUYA || !device.host) return null;
    const host = typeof item.host === 'string' ? item.host.trim() : '';
    if (!host || host.length > 60 || host === device.host) return null;
    if (!isValidHost(host) || !isPrivateHost(host)) return null;
    return host;
  }

  /**
   * Tuya relesining yangi IP manzilini stol sozlamasiga yozadi. Faqat sozlama hali
   * AYNAN eski manzilda va drayver Tuya bo'lsa (shu orada admin o'zgartirmagan).
   * Kalit, kanal va holat o'zgarmaydi — rele o'sha, faqat manzili boshqa. Audit
   * jurnaliga yoziladi. HECH QACHON throw qilmaydi.
   * @returns sozlama yangilandimi
   */
  private async healTuyaHost(clubId: number, tableId: number, from: string, to: string): Promise<boolean> {
    try {
      const updated = await this.tableRepo.update(
        { id: tableId, clubId, lightDriver: LightDriver.TUYA, lightHost: from },
        { lightHost: to },
      );
      if (!updated.affected) return false;
    } catch (err) {
      this.logger.warn(`Rele manzilini yangilab bo'lmadi (table=${tableId}): ${(err as Error).message}`);
      return false;
    }
    this.logger.log(`Tuya rele manzili yangilandi (club=${clubId}, table=${tableId}): ${from} -> ${to}`);
    this.auditService?.log({
      action: 'lights.host_auto_update',
      clubId,
      userId: null,
      actorRole: null,
      entity: 'table',
      entityId: tableId,
      meta: { from, to },
    });
    return true;
  }

  // ---------------------------------------------------------------------------
  // Bridge tokeni
  // ---------------------------------------------------------------------------

  /**
   * Klub uchun yangi bridge tokeni chiqaradi (mavjud yozuv bo'lsa yangilanadi —
   * eski token darhol kuchini yo'qotadi). Xom token DB ga YOZILMAYDI, faqat
   * sha256 xeshi; token UI da bir marta ko'rsatiladi va boshqa tiklanmaydi.
   *
   * Amal audit jurnaliga yoziladi: bu token bilan `GET /api/bridge/state`
   * orqali klubning BARCHA relelari paroli (`lightAuth`) ochiq matnda o'qiladi,
   * ya'ni tokenni kim va qachon olgani izlanadigan bo'lishi shart.
   */
  async issueToken(
    clubId: number,
    name?: string,
    user?: User | null,
  ): Promise<{ token: string; bridge: ClubBridge }> {
    const token = randomBytes(32).toString('base64url');
    const tokenHash = this.hashToken(token);

    let bridge = await this.bridgeRepo.findOne({ where: { clubId } });
    if (bridge) {
      bridge.tokenHash = tokenHash;
      bridge.isActive = true;
      // Yangi token = yangi o'rnatish: eski agent ko'rsatkichlari tozalanadi
      bridge.lastSeenAt = null;
      bridge.agentVersion = null;
      bridge.lastIp = null;
      if (name) bridge.name = name.slice(0, 100);
    } else {
      bridge = this.bridgeRepo.create({
        clubId,
        tokenHash,
        ...(name ? { name: name.slice(0, 100) } : {}),
      });
    }

    const saved = await this.bridgeRepo.save(bridge);

    // Yozuv saqlangandan keyin (fire-and-forget — audit hech qachon so'rovni buzmaydi)
    this.auditService?.log({
      action: 'lights.bridge_token_issue',
      clubId,
      userId: user?.id ?? null,
      actorRole: user?.role ?? null,
      entity: 'club_bridge',
      entityId: saved.id,
      meta: { name: saved.name },
    });

    return { token, bridge: saved };
  }

  /** Xom tokenni sha256 xeshi bo'yicha topish (faqat faol bridge) */
  async findByToken(rawToken: string): Promise<ClubBridge | null> {
    const token = rawToken?.trim();
    if (!token) return null;
    return this.bridgeRepo.findOne({ where: { tokenHash: this.hashToken(token), isActive: true } });
  }

  /** Agent "tirikligi" belgilari — xatosi hech qachon so'rovni buzmaydi */
  async touchBridge(
    bridge: ClubBridge,
    agentVersion?: string | null,
    ip?: string | null,
  ): Promise<void> {
    try {
      await this.bridgeRepo.update(bridge.id, {
        lastSeenAt: new Date(),
        ...(agentVersion ? { agentVersion: agentVersion.slice(0, 30) } : {}),
        ...(ip ? { lastIp: ip.slice(0, 60) } : {}),
      });
    } catch (err) {
      this.logger.warn(
        `Bridge holatini yangilab bo'lmadi (id=${bridge.id}): ${(err as Error).message}`,
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Ichki yordamchilar
  // ---------------------------------------------------------------------------

  /**
   * Stol yozuvi + yopiq ulanish maydonlari (`lightAuth`, `lightHost`, shablon
   * URL lar, `lightConfig`) — ular entityda `select: false`, ya'ni oddiy findOne
   * ularni qaytarmaydi. Faqat chiroq oqimining ichida ishlatiladi: bu yerdan
   * olingan entity API javobiga TO'G'RIDAN-TO'G'RI berilmaydi, doim toConfig()
   * orqali (u parolni emas, faqat `hasAuth` ni chiqaradi) uzatiladi.
   */
  private async findTableWithAuth(clubId: number, tableId: number): Promise<Table | null> {
    return this.tableRepo
      .createQueryBuilder('t')
      .addSelect(['t.lightAuth', 't.lightHost', 't.lightOnUrl', 't.lightOffUrl', 't.lightConfig'])
      .where('t.id = :tableId', { tableId })
      .andWhere('t.clubId = :clubId', { clubId })
      .getOne();
  }

  /**
   * Kerakli holat qoidasi (ustuvorlik yuqoridan pastga):
   * override -> active -> paused -> grace -> bron oldidan -> o'chiq.
   * O'yin cheklovi tugagan (to'xtagan, to'lanmagan) o'yin — chiroq o'chiq.
   */
  private resolveDesired(row: {
    overrideActive: boolean;
    overrideOn: boolean | null;
    sessionStatus: string | null;
    timeUp?: boolean;
    offOnPause: boolean;
    graceActive: boolean;
    preOnActive: boolean;
  }): boolean {
    if (row.overrideActive && row.overrideOn !== null) return row.overrideOn;
    if (row.sessionStatus === 'active') return row.timeUp !== true;
    if (row.sessionStatus === 'paused') return !row.offOnPause && row.timeUp !== true;
    if (row.graceActive) return true;
    if (row.preOnActive) return true;
    return false;
  }

  /** Sozlamalar yozuvidan (yoki uning yo'qligidan) kesh qiymatini yig'ish */
  private toClubSettings(settings: Settings | null | undefined): ClubLightSettings {
    return {
      mode: settings?.lightMode ?? LightMode.OFF,
      offOnPause: settings?.lightOffOnPause ?? false,
      offDelaySec: settings?.lightOffDelaySec ?? 0,
      preOnMinutes: settings?.lightPreOnMinutes ?? 0,
      forceSyncSec: settings?.lightForceSyncSec ?? FORCE_SYNC_MS / 1000,
      verify: settings?.lightVerify ?? true,
    };
  }

  /** Stol yozuvidan panel uchun xavfsiz ko'rinish (lightAuth qaytarilmaydi) */
  toConfig(table: Table): LightTableConfig {
    return {
      tableId: table.id,
      tableNumber: table.number,
      tableName: table.name,
      isActive: table.isActive,
      driver: table.lightDriver,
      host: table.lightHost,
      channel: table.lightChannel,
      inverted: table.lightInverted,
      hasAuth: table.lightAuth !== null,
      onUrl: table.lightOnUrl,
      offUrl: table.lightOffUrl,
      config: table.lightConfig ?? null,
      overrideOn: table.lightOverrideOn,
      overrideUntil: table.lightOverrideUntil,
      state: table.lightState,
      syncedAt: table.lightSyncedAt,
      error: table.lightError,
    };
  }

  /** driver='http' shabloni: http/https sxemasi va to'g'ri host bo'lishi shart */
  private isValidTemplateUrl(template: string | null): boolean {
    if (!template) return false;
    try {
      const parsed = new URL(template);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
      return isValidHost(parsed.host);
    } catch {
      return false;
    }
  }

  /**
   * `lightConfig` ni tozalash: faqat tanilgan maydonlar, bo'sh satrlar olib
   * tashlanadi. Hech qanday ma'noli maydon qolmasa null qaytadi (jsonb ustuni
   * bo'sh obyekt bilan to'lib ketmasin).
   */
  private sanitizeConfig(
    raw: LightConfigDto | LightDeviceConfig | null | undefined,
  ): LightDeviceConfig | null {
    if (!raw || typeof raw !== 'object') return null;

    const text = (value: unknown, max: number): string | undefined => {
      if (typeof value !== 'string') return undefined;
      const clean = value.trim();
      return clean === '' ? undefined : clean.slice(0, max);
    };
    const int = (value: unknown): number | undefined => {
      if (typeof value !== 'number' || !Number.isInteger(value)) return undefined;
      return value;
    };

    const config: LightDeviceConfig = {};

    if (Array.isArray(raw.channels)) {
      const channels: number[] = [];
      for (const item of raw.channels) {
        const value = Number(item);
        if (!Number.isInteger(value) || value < 0 || value > 32) continue;
        if (!channels.includes(value)) channels.push(value);
        if (channels.length >= 8) break;
      }
      if (channels.length > 0) config.channels = channels;
    }

    const entityId = text(raw.entityId, 120)?.toLowerCase();
    if (entityId) config.entityId = entityId;
    const entity = text(raw.entity, 60)?.toLowerCase();
    if (entity) config.entity = entity;

    const topic = text(raw.topic, 200);
    if (topic) config.topic = topic;
    const onPayload = text(raw.onPayload, 200);
    if (onPayload) config.onPayload = onPayload;
    const offPayload = text(raw.offPayload, 200);
    if (offPayload) config.offPayload = offPayload;
    const stateTopic = text(raw.stateTopic, 200);
    if (stateTopic) config.stateTopic = stateTopic;
    const stateOnValue = text(raw.stateOnValue, 200);
    if (stateOnValue) config.stateOnValue = stateOnValue;
    if (typeof raw.retain === 'boolean') config.retain = raw.retain;
    if (raw.qos === 0 || raw.qos === 1) config.qos = raw.qos;

    const unitId = int(raw.unitId);
    if (unitId !== undefined && unitId >= 0 && unitId <= 247) config.unitId = unitId;
    const coil = int(raw.coil);
    if (coil !== undefined && coil >= 0 && coil <= 65535) config.coil = coil;

    const onHex = text(raw.onHex, 512);
    if (onHex) config.onHex = onHex;
    const offHex = text(raw.offHex, 512);
    if (offHex) config.offHex = offHex;
    const onAscii = text(raw.onAscii, 256);
    if (onAscii) config.onAscii = onAscii;
    const offAscii = text(raw.offAscii, 256);
    if (offAscii) config.offAscii = offAscii;
    const expectHex = text(raw.expectHex, 512);
    if (expectHex) config.expectHex = expectHex;

    const serialPort = text(raw.serialPort, 120);
    if (serialPort) config.serialPort = serialPort;
    const baudRate = int(raw.baudRate);
    // Chegara agentnikiga TENG (921600): ilgari 1 000 000 gacha saqlanardi-yu,
    // agent uni jimgina qisqartirardi — saqlangan qiymat aldab qo'yardi
    if (baudRate !== undefined && baudRate >= 300 && baudRate <= 921_600) {
      config.baudRate = baudRate;
    }

    if (typeof raw.verify === 'boolean') config.verify = raw.verify;

    // --- yangi rele turlari (chiroq markazi) ---
    if (raw.preset === 'lcus') config.preset = 'lcus';
    const deviceId = text(raw.deviceId, 40);
    if (deviceId && /^[A-Za-z0-9]{6,40}$/.test(deviceId)) config.deviceId = deviceId;
    if (raw.version === '3.1' || raw.version === '3.3' || raw.version === '3.4' || raw.version === '3.5') {
      config.version = raw.version;
    }
    if (Array.isArray(raw.dps)) {
      const dps: number[] = [];
      for (const item of raw.dps) {
        const value = Number(item);
        if (!Number.isInteger(value) || value < 1 || value > 255 || dps.includes(value)) continue;
        dps.push(value);
        if (dps.length >= 9) break;
      }
      if (dps.length > 0) config.dps = dps;
    }
    if (typeof raw.encrypt === 'boolean') config.encrypt = raw.encrypt;
    if (typeof raw.outlets === 'boolean') config.outlets = raw.outlets;
    if (raw.framing === 'tcp' || raw.framing === 'rtu') config.framing = raw.framing;
    if (raw.mode === 'coil' || raw.mode === 'register') config.mode = raw.mode;
    for (const field of ['register', 'registerOn', 'registerOff'] as const) {
      const value = int(raw[field]);
      if (value !== undefined && value >= 0 && value <= 65535) config[field] = value;
    }
    if (typeof raw.registerReadback === 'boolean') config.registerReadback = raw.registerReadback;
    if (raw.parity === 'none' || raw.parity === 'even' || raw.parity === 'odd') config.parity = raw.parity;
    if (raw.stopBits === 1 || raw.stopBits === 2) config.stopBits = raw.stopBits;
    const serialNumber = text(raw.serialNumber, 16);
    if (serialNumber && /^[A-Za-z0-9]{1,16}$/.test(serialNumber)) config.serialNumber = serialNumber;

    return Object.keys(config).length > 0 ? config : null;
  }

  /**
   * Drayverga MOS maydonlar to'liq to'ldirilganini tekshiradi.
   * Xato kalitlari: `lights.invalidHost` (manzil/URL), `lights.invalidConfig`
   * (drayverga xos maydonlar).
   */
  private assertDeviceConfig(
    driver: LightDriver,
    host: string | null,
    onUrl: string | null,
    offUrl: string | null,
    config: LightDeviceConfig | null,
    /** Parol/kalit saqlanganmi (yoki shu so'rovda kelganmi) — Tuya/Sonoff uchun */
    hasAuth = false,
  ): void {
    if (driver === LightDriver.NONE) return;

    const invalidHost = (): never => {
      throw new BadRequestException({ key: 'lights.invalidHost' });
    };
    const invalidConfig = (): never => {
      throw new BadRequestException({ key: 'lights.invalidConfig' });
    };

    // Hex/ASCII juftliklari: yoqish va o'chirish uchun kamida bittadan shakl kerak
    const hasBytes = (hex?: string, ascii?: string): boolean =>
      (!!hex && this.isValidHex(hex)) || (!!ascii && ascii.length > 0);

    switch (driver) {
      case LightDriver.HTTP:
        // Shablon URL lar majburiy: yoqish ham, o'chirish ham kerak
        if (!this.isValidTemplateUrl(onUrl) || !this.isValidTemplateUrl(offUrl)) invalidHost();
        return;

      case LightDriver.HOME_ASSISTANT:
        if (!host) invalidHost();
        if (!config?.entityId || !HA_ENTITY_ID_RE.test(config.entityId)) invalidConfig();
        break;

      case LightDriver.ESPHOME:
        if (!host) invalidHost();
        if (!config?.entity || !ESPHOME_ENTITY_RE.test(config.entity)) invalidConfig();
        break;

      case LightDriver.MQTT: {
        const topic = config?.topic ?? '';
        if (!topic || topic.length > 200 || MQTT_TOPIC_INVALID_RE.test(topic)) invalidConfig();
        // `stateTopic` ham xuddi shunday tekshiriladi: joker belgili obuna
        // ('#'/'+') begona stolning xabarini shu stolning holati deb qabul
        // qilishga olib kelardi (agent obunani aynan shu satr bilan ochadi)
        const stateTopic = config?.stateTopic ?? '';
        if (stateTopic && (stateTopic.length > 200 || MQTT_TOPIC_INVALID_RE.test(stateTopic))) {
          invalidConfig();
        }
        break;
      }

      case LightDriver.MODBUS_TCP:
        if (!host) invalidHost();
        // unitId/coil chegaralari sanitizeConfig da qo'llangan (default: unitId=1, coil=channel)
        break;

      case LightDriver.TCP:
        // Xom TCP da port majburiy — qurilma standart HTTP portida turmaydi
        if (!host || !host.includes(':')) invalidHost();
        if (
          !hasBytes(config?.onHex, config?.onAscii) ||
          !hasBytes(config?.offHex, config?.offAscii)
        ) {
          invalidConfig();
        }
        break;

      case LightDriver.SERIAL:
        if (!config?.serialPort) invalidConfig();
        // LCUS shablonida baytlar kanal bo'yicha agentning o'zida hisoblanadi
        if (
          config?.preset !== 'lcus' &&
          (!hasBytes(config?.onHex, config?.onAscii) || !hasBytes(config?.offHex, config?.offAscii))
        ) {
          invalidConfig();
        }
        break;

      case LightDriver.TUYA:
        // Manzil (IP), qurilma ID si va lokal kalit — uchalasi ham kerak
        if (!host) invalidHost();
        if (!config?.deviceId || !hasAuth) invalidConfig();
        break;

      case LightDriver.SONOFF:
        if (!host) invalidHost();
        // Shifrlangan (eWeLink LAN) rejimda deviceid va devicekey majburiy
        if (config?.encrypt === true && (!config.deviceId || !hasAuth)) invalidConfig();
        break;

      case LightDriver.MODBUS_RTU:
        if (!config?.serialPort) invalidConfig();
        break;

      case LightDriver.USB_HID:
        // Manzil kerak emas — plata shu kompyuterga USB orqali ulangan
        break;

      default:
        // shelly_gen1 / shelly_gen2 / tasmota — faqat manzil kerak
        if (!host) invalidHost();
        break;
    }

    // Hex satrlari berilgan bo'lsa shakli tekshiriladi (drayverdan qat'i nazar)
    for (const hex of [config?.onHex, config?.offHex, config?.expectHex]) {
      if (hex && !this.isValidHex(hex)) invalidConfig();
    }
  }

  /** 'A0 01:01-A2' ko'rinishidagi hex satri to'g'rimi (juft sonli hex raqamlar) */
  private isValidHex(value: string): boolean {
    const body = value.replace(HEX_SEPARATOR_RE, '');
    return body.length > 0 && body.length % 2 === 0 && HEX_BODY_RE.test(body);
  }

  /** Stol yozuvidan qurilma tavsifini yig'ish (sinov uchun desired qo'lda beriladi) */
  private toDevice(table: Table, desired: boolean): LightDeviceState {
    return {
      tableId: table.id,
      tableNumber: table.number,
      tableName: table.name,
      driver: table.lightDriver,
      host: table.lightHost ?? '',
      channel: table.lightChannel,
      inverted: table.lightInverted,
      auth: table.lightAuth,
      onUrl: table.lightOnUrl,
      offUrl: table.lightOffUrl,
      config: table.lightConfig ?? null,
      desired,
    };
  }

  /**
   * DIRECT rejimda bitta qurilmaga buyruq yuboradi va natijani yozib qo'yadi.
   * Throw qilmaydi — xato matnini qaytaradi (null = muvaffaqiyat).
   *
   * `verify` yoqilgan bo'lsa buyruqdan keyin qurilmadan HAQIQIY holat o'qiladi:
   * u kerakli holatdan farq qilsa (drift) buyruq BIR marta qayta yuboriladi va
   * jurnalga 'drift' yozuvi tushadi (faqat holat oldingisidan farq qilsa).
   * Qayta yuborishdan keyin ham mos kelmasa — rele buyruqni qabul qilmagan
   * hisoblanadi: xato yoziladi va shu forceSync oynasida boshqa urinilmaydi.
   */
  private async applyDevice(
    clubId: number,
    device: LightDeviceState,
    options: {
      source: LightEventSource;
      userId?: number | null;
      verify: boolean;
      always?: boolean;
      /** Drift uchun qayta qo'llash oynasi (ms) — klub sozlamasidan */
      forceSyncMs?: number;
    },
  ): Promise<string | null> {
    const key = this.driftKey(clubId, device.tableId);
    const previous = this.deviceOperations.get(key) ?? Promise.resolve();
    const operation = previous.catch(() => undefined).then(async () => {
      const settings = await this.clubLightSettings(clubId);
      if (settings.mode !== LightMode.DIRECT) return null;
      // A queued reconcile may contain a snapshot from before a session end.
      // Resolve it after the previous command completes so it cannot turn an
      // already-finished table back on. Manual tests keep their explicit target.
      const latest = options.source === 'test' ? device
        : (await this.desiredState(clubId)).find((item) => item.tableId === device.tableId);
      if (!latest) return null;
      return this.applyDeviceNow(clubId, latest, { ...options, verify: settings.verify });
    });
    this.deviceOperations.set(key, operation);
    try { return await operation; }
    finally {
      if (this.deviceOperations.get(key) === operation) this.deviceOperations.delete(key);
    }
  }

  private async applyDeviceNow(
    clubId: number,
    device: LightDeviceState,
    options: {
      source: LightEventSource;
      userId?: number | null;
      verify: boolean;
      always?: boolean;
      /** Drift uchun qayta qo'llash oynasi (ms) — klub sozlamasidan */
      forceSyncMs?: number;
    },
  ): Promise<string | null> {
    const event = {
      source: options.source,
      userId: options.userId ?? null,
      always: options.always,
    };

    const hosts = this.hostsOf(device);
    if (hosts.length === 0) {
      return this.fail(clubId, device.tableId, "Rele manzili noto'g'ri yoki ko'rsatilmagan", event);
    }
    for (const host of hosts) {
      // DIQQAT: xato matniga MANZIL qo'shilmaydi — u tables."lightError" ga
      // yoziladi va GET /tables, GET /lights orqali kassirga ham ko'rinardi.
      // To'liq matn (manzil bilan) faqat server logiga chiqadi.
      if (!isValidHost(host)) {
        return this.fail(clubId, device.tableId, "Rele manzili noto'g'ri formatda", event, {
          detail: `manzil: ${host}`,
        });
      }
      // SSRF himoyasi: server faqat lokal tarmoqqa chiqadi
      if (!isPrivateHost(host)) {
        return this.fail(
          clubId,
          device.tableId,
          'Faqat lokal tarmoq manzili ruxsat etiladi',
          event,
          { detail: `manzil: ${host}` },
        );
      }
      // Ikkinchi qatlam: bulutli deployda serverning O'Z ichki xizmatlari ham
      // xususiy oraliqlarda turadi, shuning uchun manzil operator ochgan
      // LIGHTS_DIRECT_ALLOWED_CIDRS ro'yxatida ham bo'lishi SHART
      // (ro'yxat bo'sh bo'lsa — standart holat — DIRECT rejim hech qayerga chiqmaydi)
      if (!isDirectAllowedHost(host)) {
        return this.fail(clubId, device.tableId, HOST_NOT_ALLOWED, event, {
          detail: `manzil: ${host}`,
        });
      }
      // Uchinchi qatlam: manzildagi PORT ham cheklanadi. Bu tekshiruv BARCHA
      // drayverlarga tegishli — aks holda drayverni almashtirib (masalan
      // shelly -> tasmota) ruxsat etilgan tarmoq ichidagi istalgan portni
      // tekshirib ko'rish mumkin bo'lardi (port-skaner).
      if (!isAllowedHostPort(host)) {
        return this.fail(clubId, device.tableId, PORT_NOT_ALLOWED, event, {
          detail: `manzil: ${host}`,
        });
      }
    }

    // driver='http' — ixtiyoriy shablon URL: port ham cheklanadi, aks holda
    // xususiy manzildagi PostgreSQL/Redis/ichki panel portlarini tekshirib
    // bo'lardi (port-skaner). Ruxsat: 80, 443, 8080, 8081, 8123
    if (device.driver === LightDriver.HTTP) {
      for (const template of [device.onUrl, device.offUrl]) {
        if (template && !isAllowedHttpPort(template)) {
          return this.fail(clubId, device.tableId, PORT_NOT_ALLOWED, event, {
            detail: `url: ${template}`,
          });
        }
      }
    }

    const guardKey = this.driftKey(clubId, device.tableId);
    const guardMs = options.forceSyncMs ?? FORCE_SYNC_MS;
    // Qo'lda sinov — foydalanuvchining aniq niyati: "tinch qo'yish" belgisi
    // bekor qilinadi va urinish YANGIDAN boshlanadi (admin `inverted` ni
    // to'g'rilagan bo'lishi mumkin)
    if (options.always) this.driftGuard.delete(guardKey);
    const startedAt = Date.now();
    try {
      await applyLight(device, device.desired, LIGHT_TIMEOUT_MS);

      let applied: boolean | null = null;
      // Holatni o'qib tekshirish: stol sozlamasi klub sozlamasidan ustun
      if ((device.config?.verify ?? options.verify) && supportsLightReadback(device)) {
        const actual = await readLight(device, LIGHT_TIMEOUT_MS, device.desired);
        if (actual === null) return this.fail(clubId, device.tableId, VERIFICATION_FAILED, event, { state: null });
        if (actual !== null && actual !== device.desired) {
          // Drift jurnalga FAQAT holat oldingi ma'lum holatdan farq qilganda
          // yoziladi — aks holda har majburiy sinxronizatsiyada (30 s) bir xil
          // yozuv to'planardi
          await this.logDriftIfChanged(clubId, device.tableId, actual);

          if (Date.now() < (this.driftGuard.get(guardKey) ?? 0)) {
            // Shu oynada allaqachon qayta qo'llangan va rele qabul qilmagan —
            // ketma-ket ikkinchi apply+read qilinmaydi (cheksiz sikl oldini olish)
            return this.fail(clubId, device.tableId, DRIFT_REJECTED, event, { state: actual });
          }

          // Bir marta qayta qo'llanadi
          await applyLight(device, device.desired, LIGHT_TIMEOUT_MS);
          const recheck = await readLight(device, LIGHT_TIMEOUT_MS, device.desired);
          if (recheck === null) return this.fail(clubId, device.tableId, VERIFICATION_FAILED, event, { state: null });
          if (recheck !== null && recheck !== device.desired) {
            // Rele buyruqni qabul qilmadi: `inverted` noto'g'ri qo'yilgan yoki
            // mexanik kalit holatni ushlab turibdi. Keyingi oynagacha tinch qo'yamiz.
            this.driftGuard.set(guardKey, Date.now() + guardMs);
            return this.fail(clubId, device.tableId, DRIFT_REJECTED, event, { state: recheck });
          }
          applied = recheck;
          this.driftGuard.delete(guardKey);
        } else if (actual !== null) {
          applied = actual;
          this.driftGuard.delete(guardKey);
        }
      }

      const latency = Date.now() - startedAt;
      if (latency >= SLOW_DEVICE_MS) {
        this.logger.debug(`Rele sekin javob berdi (table=${device.tableId}): ${latency} ms`);
      }

      await this.recordResult(clubId, device.tableId, true, applied, null, event);
      return null;
    } catch (err) {
      // Qurilma javobining TANASI faqat serverning logiga tushadi — u
      // tables."lightError" orqali panelga chiqib ketmasligi kerak
      if (err instanceof LightHttpError && err.body) {
        this.logger.warn(`Rele javobi (table=${device.tableId}): ${err.body}`);
      }
      // SOZLAMA xatosi tushunarli qoladi (klub egasi relesini sozlay olishi kerak)
      if (err instanceof LightConfigError) {
        return this.fail(clubId, device.tableId, err.message, event);
      }
      // ULANISH xatosi (HTTP status / ECONNREFUSED / timeout) — foydalanuvchiga
      // qat'iy matn, haqiqiy sabab esa FAQAT server logiga (`detail`)
      return this.fail(clubId, device.tableId, DEVICE_UNREACHABLE, event, {
        detail: `sabab: ${(err as Error).message}`,
      });
    }
  }

  /**
   * 'drift' hodisasini FAQAT haqiqiy o'zgarishda jurnalga yozadi: qurilmadan
   * o'qilgan holat oldingi ma'lum holat (`tables."lightState"`) bilan bir xil
   * bo'lsa yozuv qo'shilmaydi. HECH QACHON throw qilmaydi.
   */
  private async logDriftIfChanged(
    clubId: number,
    tableId: number,
    actual: boolean,
  ): Promise<void> {
    try {
      const previous = await this.tableRepo.findOne({
        where: { id: tableId, clubId },
        select: { id: true, lightState: true },
      });
      if (!previous || previous.lightState === actual) return;
      await this.logEvent({
        clubId,
        tableId,
        isOn: actual,
        source: 'drift',
        ok: true,
        error: null,
        userId: null,
      });
    } catch (err) {
      this.logger.warn(
        `Drift yozuvini qo'shib bo'lmadi (table=${tableId}): ${(err as Error).message}`,
      );
    }
  }

  /**
   * Xatoni yozib, o'sha matnni qaytaradi.
   * `extra.detail` — FAQAT server logiga qo'shiladigan tafsilot (masalan rele
   * manzili); u DB ga va API javoblariga hech qachon chiqmaydi.
   * `extra.state` — xato bilan birga yozib qo'yiladigan haqiqiy holat (drift).
   */
  private async fail(
    clubId: number,
    tableId: number,
    message: string,
    event: { source: LightEventSource; userId: number | null; always?: boolean },
    extra?: { detail?: string; state?: boolean | null },
  ): Promise<string> {
    this.logger.warn(
      `Chiroq xatosi (table=${tableId}): ${message}${extra?.detail ? ` [${extra.detail}]` : ''}`,
    );
    await this.recordResult(clubId, tableId, false, null, message, event, extra?.state);
    return message;
  }

  /**
   * tables."lightState"/"lightSyncedAt"/"lightError" ni yangilaydi va MA'NOLI
   * o'zgarishda diagnostika jurnaliga yozuv qo'shadi.
   *
   * Jurnalga yoziladigan hollar: holat haqiqatan o'zgardi, YANGI xato paydo
   * bo'ldi yoki `always` bayrog'i qo'yilgan (qo'lda sinov). Har bir majburiy
   * sinxronizatsiyada yozuv qo'shilmaydi — aks holda jadval behuda to'lardi.
   *
   * `failedState` — xato bo'lsa ham qurilmadan O'QILGAN holat ma'lum bo'lsa
   * (drift) u yozib qo'yiladi: shunda keyingi yurishda "o'zgarish" deb
   * hisoblanmaydi va bir xil hodisa qayta-qayta jurnalga tushmaydi.
   *
   * DB xatosi yutiladi: chiroq hech qachon asosiy oqimni buzmaydi.
   */
  private async recordResult(
    clubId: number,
    tableId: number,
    ok: boolean,
    on: boolean | null,
    error: string | null,
    event: { source: LightEventSource; userId: number | null; always?: boolean } | null = null,
    failedState?: boolean | null,
    expectedVersion?: string,
  ): Promise<boolean> {
    const message = (error ?? "Noma'lum xato").slice(0, 300);
    try {
      const previous = await this.tableRepo.findOne({
        where: { id: tableId, clubId },
        select: { id: true, lightState: true, lightError: true },
      });
      if (!previous) return false;

      const updated = await this.tableRepo.update(
        { id: tableId, clubId,
          ...(expectedVersion ? { updatedAt: Raw((alias) => `${alias} = CAST(:lightReportVersion AS timestamptz)`,
            { lightReportVersion: expectedVersion }) } : {}),
        },
        ok
          ? { lightState: on, lightSyncedAt: new Date(), lightError: null }
          : {
              lightError: message,
              lightState: failedState ?? null,
            },
      );
      // Configuration/session/another report changed after revision validation.
      // Keep its evidence intact and let the agent fetch/retry the new target.
      if (updated.affected === 0) return false;

      if (event) {
        const changed = ok ? previous.lightState !== on || previous.lightError !== null : previous.lightError !== message;
        if (changed || event.always) {
          void this.logEvent({
            clubId,
            tableId,
            isOn: ok ? on : null,
            source: event.source,
            ok,
            error: ok ? null : message,
            userId: event.userId,
          });
        }
      }
      return true;
    } catch (err) {
      this.logger.error(
        `Chiroq holatini yozib bo'lmadi (table=${tableId}): ${(err as Error).message}`,
      );
      return false;
    }
  }

  /** Bitta jurnal yozuvi — HECH QACHON throw qilmaydi */
  private async logEvent(entry: {
    clubId: number;
    tableId: number;
    isOn: boolean | null;
    source: LightEventSource;
    ok: boolean;
    error: string | null;
    userId: number | null;
  }): Promise<void> {
    await this.logEvents([entry]);
  }

  /** Bir nechta jurnal yozuvi (master boshqaruv) — HECH QACHON throw qilmaydi */
  private async logEvents(
    entries: Array<{
      clubId: number;
      tableId: number;
      isOn: boolean | null;
      source: LightEventSource;
      ok: boolean;
      error: string | null;
      userId: number | null;
    }>,
  ): Promise<void> {
    if (entries.length === 0) return;
    try {
      await this.eventRepo.insert(
        entries.map((entry) => ({
          clubId: entry.clubId,
          tableId: entry.tableId,
          isOn: entry.isOn,
          source: entry.source,
          ok: entry.ok,
          error: entry.error ? entry.error.slice(0, 300) : null,
          userId: entry.userId,
        })),
      );
    } catch (err) {
      // Jurnal — diagnostika vositasi: uni yozib bo'lmasa ham chiroq ishlayveradi
      this.logger.warn(`Chiroq jurnaliga yozib bo'lmadi: ${(err as Error).message}`);
    }
  }

  /** Xato matniga urinishlar sonini qo'shish (300 belgi chegarasida) */
  private withAttempts(error: string | null | undefined, attempts?: number | null): string {
    const base = (error ?? "Noma'lum xato").trim() || "Noma'lum xato";
    if (typeof attempts !== 'number' || attempts <= 1) return base.slice(0, 300);
    return `${base} (urinishlar: ${attempts})`.slice(0, 300);
  }

  /** Stollarning oxirgi ma'lum holati (syncClub da ortiqcha so'rovlarni oldini olish uchun) */
  private async lastKnownStates(clubId: number): Promise<
    Map<
      number,
      { lightState: boolean | null; lightSyncedAt: Date | null; lightError: string | null }
    >
  > {
    const rows: Array<{
      id: number;
      lightState: boolean | null;
      lightSyncedAt: Date | null;
      lightError: string | null;
    }> = await this.dataSource.query(
      `SELECT t.id, t."lightState", t."lightSyncedAt", t."lightError"
       FROM tables t
       WHERE t."clubId" = $1 AND t."isActive" = true AND t."lightDriver" <> 'none'`,
      [clubId],
    );
    return new Map(
      rows.map((row) => [
        Number(row.id),
        {
          lightState: row.lightState,
          lightSyncedAt: row.lightSyncedAt,
          lightError: row.lightError,
        },
      ]),
    );
  }

  /**
   * Qurilma murojaat qiladigan manzillar ro'yxati (tekshirish uchun).
   * driver='http' bo'lsa shablon URL laridan hostlar ajratiladi; URL noto'g'ri
   * yoki sxemasi http/https bo'lmasa — bo'sh ro'yxat (ya'ni rad etiladi).
   */
  private hostsOf(device: LightDeviceState): string[] {
    if (device.driver !== LightDriver.HTTP) {
      return device.host ? [device.host] : [];
    }
    const templates = [device.onUrl, device.offUrl].filter((url): url is string => !!url);
    if (templates.length === 0) return [];

    const hosts: string[] = [];
    for (const template of templates) {
      try {
        const parsed = new URL(template);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return [];
        hosts.push(parsed.host);
      } catch {
        return [];
      }
    }
    return hosts;
  }

  /**
   * Muddati o'tgan vazifalarni navbatdan tozalash (agent umuman javob bermagan).
   * Vazifa allaqachon `TASK_TAKEABLE_SQL` sharti bilan berilmay qo'yiladi — bu
   * shunchaki jadvalni toza saqlash uchun. HECH QACHON throw qilmaydi.
   */
  private async pruneExpiredTasks(): Promise<void> {
    try {
      await this.dataSource.query(
        `UPDATE club_bridges
         SET "pendingTaskId" = NULL, "pendingTaskType" = NULL,
             "pendingTaskSubnet" = NULL, "pendingTaskAt" = NULL, "taskStartedAt" = NULL
         WHERE "pendingTaskId" IS NOT NULL
           AND "pendingTaskAt" <= now() - make_interval(secs => $1)`,
        [TASK_TTL_MS / 1000],
      );
    } catch (err) {
      this.logger.warn(`Eski vazifalarni tozalab bo'lmadi: ${(err as Error).message}`);
    }
  }

  /** Drift belgisining kaliti */
  private driftKey(clubId: number, tableId: number): string {
    return `${clubId}:${tableId}`;
  }

  /** Muddati o'tgan drift belgilarini xotiradan olib tashlash */
  private pruneDriftGuard(): void {
    const now = Date.now();
    for (const [key, until] of this.driftGuard) {
      if (until <= now) this.driftGuard.delete(key);
    }
  }

  private hashToken(rawToken: string): string {
    return createHash('sha256').update(rawToken).digest('hex');
  }
}
