/** Server bilan umumiy domen tiplari */

export type UserRole = 'superadmin' | 'admin' | 'kassir' | 'operator';
export type ClubStatus = 'trial' | 'active' | 'expired' | 'blocked';
export type TableStatus = 'free' | 'busy';
export type SessionStatus = 'active' | 'paused' | 'completed' | 'cancelled';
export type OrderStatus = 'open' | 'closed' | 'cancelled';
export type PaymentMethod = 'cash' | 'card' | 'transfer';
export type InvoiceStatus = 'pending' | 'paid' | 'cancelled' | 'expired';
export type CouponType = 'percent' | 'fixed';
export type FeedbackType = 'suggestion' | 'complaint' | 'bug' | 'feature';
export type FeedbackPriority = 'low' | 'medium' | 'high';
export type FeedbackStatus = 'unread' | 'read' | 'resolved' | 'rejected';
export type ReservationStatus = 'pending' | 'confirmed' | 'seated' | 'cancelled' | 'no_show';
export type ClubNotificationType = 'info' | 'warning' | 'promo' | 'maintenance';
/**
 * Stol chirog'ini boshqaruvchi rele turi ('none' — chiroq ulanmagan).
 * mqtt/tcp/modbus_tcp/serial — FAQAT lokal agent (bridge) rejimida ishlaydi.
 */
export type LightDriver =
  | 'none'
  | 'shelly_gen1'
  | 'shelly_gen2'
  | 'tasmota'
  | 'esphome'
  | 'home_assistant'
  | 'mqtt'
  | 'tcp'
  | 'modbus_tcp'
  | 'serial'
  | 'http'
  /** Tuya / Smart Life (lokal protokol) — chiroq markazi orqali */
  | 'tuya'
  /** Sonoff eWeLink LAN / DIY rejimi */
  | 'sonoff'
  /** RS485 (USB adapter) Modbus RTU platalar */
  | 'modbus_rtu'
  /** "USBRelay" HID platalar */
  | 'usb_hid';
/** Klubning chiroq rejimi: o'chiq / lokal agent orqali / to'g'ridan-to'g'ri */
export type LightMode = 'off' | 'bridge' | 'direct';

export interface User {
  id: number;
  name: string;
  username: string;
  role: UserRole;
  isActive: boolean;
  lastLogin: string | null;
  clubId: number | null;
  createdAt: string;
  updatedAt: string;
}

/* ---------- Tarif darajalari (server: common/plan-tiers/tiers.ts bilan bir xil) ---------- */

export type TierCode = 'standard' | 'pro' | 'vip';

/** Darajaga qarab yopiladigan bo'limlar */
export type FeatureKey =
  | 'bar'
  | 'orders'
  | 'debts'
  | 'reports'
  | 'customers'
  | 'reservations'
  | 'expenses'
  | 'shifts'
  | 'staff'
  | 'lights';

/** Soni cheklanadigan narsalar (null — cheksiz). staff — hisoblar egasi bilan */
export type LimitKey = 'tables' | 'staff';

export interface TierDefinition {
  code: TierCode;
  nameUz: string;
  nameRu: string;
  taglineUz: string;
  taglineRu: string;
  limits: Record<LimitKey, number | null>;
  features: Record<FeatureKey, boolean>;
}

export type TiersConfig = Record<TierCode, TierDefinition>;

/** Klubning amaldagi huquqlari (/auth/me va /subscription) */
export interface Entitlements {
  tier: TierCode;
  limits: Record<LimitKey, number | null>;
  features: Record<FeatureKey, boolean>;
}

/** Klubni bloklash sababi (server: ClubBlockReason). Matnlari — i18n `locked.reason.*` */
export type ClubBlockReason =
  | 'free_plan_abuse'
  | 'unpaid'
  | 'rules_violation'
  | 'suspicious_activity'
  | 'owner_request'
  | 'other';

export interface ClubInfo {
  id: number;
  name: string;
  status: ClubStatus;
  trialEndsAt: string | null;
  subscriptionEndsAt: string | null;
  effectiveEndsAt: string | null;
  isExpired: boolean;
  /** Eski server javobida bo'lmasligi mumkin — unda hech narsa yopilmaydi */
  tier?: TierCode;
  entitlements?: Entitlements | null;
  /** Bloklangan klub: tayyor sabab, superadmin izohi va sana (eski javobda bo'lmaydi) */
  blockReason?: ClubBlockReason | null;
  blockNote?: string | null;
  blockedAt?: string | null;
}

export interface Club extends ClubInfo {
  ownerName: string | null;
  phone: string | null;
  address: string | null;
  notes: string | null;
  daysLeft: number | null;
  createdAt: string;
  updatedAt: string;
}

export type ContractType = 'monthly' | 'quarterly' | 'semiannual' | 'yearly' | 'custom';

export interface Contract {
  id: number;
  /** Klub butunlay o'chirilgan bo'lsa null — shartnoma daromad tarixida qoladi */
  clubId: number | null;
  /** O'chirilgan klubning nomi (tarixda ko'rsatish uchun) */
  clubName?: string | null;
  type: ContractType;
  amount: number;
  startDate: string;
  endDate: string;
  notes: string | null;
  createdAt: string;
  club?: Club | null;
}

/** Klubni butunlay o'chirishdan oldingi xulosa (GET /admin/clubs/:id/delete-preview) */
export interface ClubDeletePreview {
  club: { id: number; name: string };
  /** Jadval bo'yicha o'chiriladigan yozuvlar soni (kalit — jadval nomi, masalan "sessions") */
  counts: Record<string, number>;
  /** Saqlanadigan platforma to'lov tarixi va o'chiriladigan to'lanmagan so'rovlar */
  billing: {
    contracts: number;
    contractsAmount: number;
    paidInvoices: number;
    paidInvoicesAmount: number;
    unpaidInvoices: number;
  };
}

/** Butunlay o'chirish natijasi (POST /admin/clubs/:id/delete) */
export interface ClubDeleteResult {
  club: { id: number; name: string };
  deleted: Record<string, number>;
  kept: { contracts: number; invoices: number };
  deletedInvoices: number;
}

export interface PlatformOverview {
  clubs: { total: number; trial: number; active: number; expired: number; blocked: number };
  income: { total: number; thisMonth: number; thisYear: number };
  incomeByMonth: Array<{ month: string; amount: number }>;
  expiringSoon: Club[];
  recentContracts: Contract[];
}

export interface ClubStats {
  club: Club;
  adminUsername: string | null;
  users: number;
  tables: number;
  activeSessions: number;
  totalSessions: number;
  monthlyRevenue: number;
  unpaidDebts: number;
  lastActivityAt: string | null;
}

export interface BilliardTable {
  id: number;
  clubId: number;
  name: string;
  number: number;
  pricePerHour: number;
  status: TableStatus;
  description: string | null;
  /** Zona / zal ("VIP zal", "Pul") — panel shu bo'yicha guruhlanadi */
  zone?: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  /*
   * Chiroq boshqaruvi (ixtiyoriy imkoniyat) — standart holatda driver 'none'.
   * DIQQAT: rele ULANISH ma'lumotlari (parol, manzil, shablon URL lar) bu
   * javobda YO'Q — ular faqat admin paneliga (GET /lights) chiqadi.
   */
  lightDriver?: LightDriver;
  lightChannel?: number;
  lightInverted?: boolean;
  /** Qo'lda boshqaruv (override) qiymati — sessiya holatidan ustun turadi */
  lightOverrideOn?: boolean | null;
  lightOverrideUntil?: string | null;
  /** Oxirgi ma'lum HAQIQIY holat (agent/server hisobotidan) */
  lightState?: boolean | null;
  lightSyncedAt?: string | null;
  /** Confirmed report expiry, also bounded by bridge heartbeat freshness. */
  lightFreshUntil?: string | null;
  lightError?: string | null;
  /**
   * Chiroq boshqaruvi shu stolda haqiqatan ishlaydimi: klub rejimi 'off' emas
   * VA relesi sozlangan. Faqat GET /tables javobida keladi — stol kartasidagi
   * lampochka tugmasi shunga qarab ko'rsatiladi.
   */
  lightControl?: boolean;
  sessions?: Session[];
  todayCompletedSessions?: number;
}

/**
 * Drayverga xos qo'shimcha sozlamalar (`lightConfig` jsonb ustuni).
 * Parol/token BU YERDA saqlanmaydi — u alohida `auth` maydonida.
 */
export interface LightDeviceConfig {
  /** Qo'shimcha rele kanallari (bitta stolda 2–3 lampa); asosiy `channel` bilan BIRGA */
  channels?: number[];

  /* home_assistant */
  entityId?: string;

  /* esphome */
  entity?: string;

  /* mqtt (faqat bridge) */
  topic?: string;
  onPayload?: string;
  offPayload?: string;
  stateTopic?: string;
  stateOnValue?: string;
  retain?: boolean;
  qos?: 0 | 1;

  /* modbus_tcp (faqat bridge) */
  unitId?: number;
  coil?: number;

  /* tcp (faqat bridge) */
  onHex?: string;
  offHex?: string;
  onAscii?: string;
  offAscii?: string;
  expectHex?: string;

  /* serial (faqat bridge) */
  serialPort?: string;
  baudRate?: number;

  /** Shu stol uchun holatni o'qib tekshirish (klub sozlamasidan ustun) */
  verify?: boolean;

  /* serial: tayyor shablon (LC Technology USB rele, CH340) */
  preset?: 'lcus';

  /* tuya / sonoff */
  deviceId?: string;
  version?: '3.1' | '3.3' | '3.4' | '3.5';
  dps?: number[];
  encrypt?: boolean;
  outlets?: boolean;

  /* modbus_tcp / modbus_rtu */
  framing?: 'tcp' | 'rtu';
  mode?: 'coil' | 'register';
  register?: number;
  registerOn?: number;
  registerOff?: number;
  registerReadback?: boolean;
  parity?: 'none' | 'even' | 'odd';
  stopBits?: 1 | 2;

  /* usb_hid */
  serialNumber?: string;
}

/**
 * Stolning rele sozlamalari va oxirgi holati (GET /lights, PUT /lights/tables/:id).
 * Rele paroli/tokeni HECH QACHON qaytarilmaydi — faqat `hasAuth` bildiriladi.
 * `host`/`config` faqat admin/superadmin javobida to'ldiriladi (aks holda null).
 */
export interface TableLightConfig {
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
  /** Drayverga xos sozlamalar (parolsiz) */
  config: LightDeviceConfig | null;
  overrideOn: boolean | null;
  overrideUntil: string | null;
  state: boolean | null;
  syncedAt: string | null;
  error: string | null;
  /* Quyidagi uchtasi faqat GET /lights javobida bo'ladi */
  overrideActive?: boolean;
  sessionStatus?: 'active' | 'paused' | null;
  /** Kerakli holat (override -> sessiya -> grace -> bron oldidan) */
  desired?: boolean;
}

/** Panel ro'yxatidagi stol — `TableLightConfig` bilan bir xil shakl */
export type LightTableView = TableLightConfig;

/** Klub agentining (bridge) holati — token hech qachon qaytarilmaydi */
export interface BridgeStatus {
  exists: boolean;
  name: string | null;
  lastSeenAt: string | null;
  /** Agent so'nggi 60 soniyada murojaat qilgan va faol */
  online: boolean;
  agentVersion: string | null;
}

/** Chiroq paneli uchun to'liq ko'rinish (GET /lights) */
export interface LightsOverview {
  mode: LightMode;
  offOnPause: boolean;
  /** Sessiya tugagach chiroq shuncha soniya yoniq qoladi (grace), 0..3600 */
  offDelaySec: number;
  /** Bron boshlanishidan shuncha daqiqa oldin yoqiladi, 0..120 */
  preOnMinutes: number;
  /** Majburiy qayta qo'llash oralig'i (soniya), 10..3600 */
  forceSyncSec: number;
  /** Qurilmadan haqiqiy holatni o'qib tekshirish */
  verify: boolean;
  serverNow: string;
  forceSyncMs: number;
  bridge: BridgeStatus;
  /** BARCHA stollar (chiroq ulanmaganlari ham) — number bo'yicha tartiblangan */
  tables: LightTableView[];
  /** Sozlamalarni tahrirlash huquqi (admin/superadmin) */
  canEdit: boolean;
}

/** Klub sozlamasi saqlangandan keyingi javob (PUT /lights/settings) */
export interface LightSettingsResult {
  mode: LightMode;
  offOnPause: boolean;
  offDelaySec: number;
  preOnMinutes: number;
  forceSyncSec: number;
  verify: boolean;
}

/** Diagnostika jurnali yozuvi (GET /lights/events) */
export interface LightEventView {
  id: number;
  at: string;
  tableId: number;
  tableNumber: number;
  tableName: string;
  /** Qo'llangan mantiqiy holat (xatoda null) */
  isOn: boolean | null;
  /** 'session'|'override'|'master'|'test'|'sync'|'drift'|'settings' */
  source: string;
  ok: boolean;
  error: string | null;
  userName: string | null;
}

/** Agent qidiruvida topilgan qurilma: tarmoqdagi rele yoki USB/COM plata */
export interface DiscoveredDevice {
  host?: string;
  /** COM port ('COM3') */
  serialPort?: string;
  /** USB HID plata ID */
  serialNumber?: string;
  /** Tuya/Sonoff qurilma ID si */
  id?: string;
  /** Tuya protokol versiyasi */
  version?: string;
  /** Sonoff eWeLink LAN (shifrlangan) */
  encrypt?: boolean;
  mac?: string;
  model?: string;
  name?: string;
  /** Taxmin qilingan drayver */
  driver?: LightDriver;
  channels?: number;
}

/** Qidiruv natijasi (GET /lights/discover) */
export interface LightDiscoverState {
  scannedAt: string | null;
  running: boolean;
  /** Skanerlangan tarmoq ('192.168.1') — agent o'zi tanlagan bo'lsa ham qaytadi */
  subnet: string | null;
  devices: DiscoveredDevice[];
}

/** Qidiruvni navbatga qo'yish natijasi (POST /lights/discover) */
export interface LightDiscoverQueued {
  queued: boolean;
  bridgeOnline: boolean;
}

/** Master boshqaruv natijasi (POST /lights/all) */
export interface LightMasterResult {
  affected: number;
}

/** Qurilmani sinash natijasi (POST /lights/tables/:id/test) */
export interface LightTestResult {
  ok: boolean;
  /** BRIDGE rejimida buyruq agentga navbatga qo'yiladi — natija bir necha soniyadan keyin */
  queued: boolean;
  error: string | null;
  bridgeOnline: boolean | null;
}

/** Yangi bridge tokeni — XOM token FAQAT shu javobda ko'rinadi */
export interface BridgeTokenResult {
  token: string;
  bridge: {
    id: number;
    name: string;
    isActive: boolean;
    lastSeenAt: string | null;
    agentVersion: string | null;
    createdAt: string;
  };
}

/** Ro'yxatdagi doimiy mijoz */
export interface Customer {
  id: number;
  clubId: number;
  name: string;
  phone: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Mijoz profili: statistika + so'nggi sessiyalar (GET /customers/:id) */
export interface CustomerProfile {
  customer: Customer;
  stats: { totalSessions: number; totalSpent: number; openDebt: number };
  recentSessions: Session[];
}

/** Sessiya segmenti — transfer tarixi (stol/narx oralig'i) */
export interface SessionSegment {
  id: number;
  sessionId: number;
  tableId: number;
  pricePerHour: number;
  startedAt: string;
  endedAt: string | null;
  pausedMs: number;
  createdAt: string;
  table?: BilliardTable;
}

/** Segment bo'yicha hisoblangan band (chek/receipt va end natijasi uchun) */
export interface SegmentBillingItem {
  id: number;
  tableId: number;
  pricePerHour: number;
  startedAt: string;
  endedAt: string | null;
  pausedMs: number;
  billedSeconds: number;
  amount: number;
}

/** Bo'lib to'lash yozuvi (split payment) */
export interface SessionPayment {
  id: number;
  clubId: number;
  sessionId: number;
  saleId: number | null;
  method: PaymentMethod;
  amount: number;
  createdAt: string;
}

/** Hisob-kitob yozuvi — sessiya yakunida haqiqatda to'langan pul */
export interface Sale {
  id: number;
  clubId: number;
  sessionId: number;
  userId: number | null;
  tableAmount: number;
  barAmount: number;
  totalAmount: number;
  paymentMethod: PaymentMethod;
  discount: number;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  user?: User | null;
}

export interface Session {
  id: number;
  clubId: number;
  tableId: number;
  userId: number | null;
  customerName: string | null;
  customerPhone: string | null;
  /** Ro'yxatdagi mijoz (bo'lsa) */
  customerId: number | null;
  startTime: string;
  endTime: string | null;
  pausedAt: string | null;
  totalPausedMs: number;
  /** Belgilangan o'yin vaqti (daqiqa) — tugaganda o'yin avtomatik to'xtaydi; null — cheklanmagan */
  plannedMinutes?: number | null;
  /**
   * Summa limiti ("50 000 so'mga o'ynayman") — stol summasi shu qiymatga
   * yetganda o'yin avtomatik to'xtaydi. plannedMinutes bilan birga qo'yilmaydi.
   * Qolgan vaqt joriy narxdan hisoblanadi (utils/session.ts: sessionLimitLeftMs).
   */
  limitAmount?: number | null;
  /**
   * FAOL o'yin cheklovi AYNAN tugaydigan payt (server hisoblagan; pauzada va
   * cheklovsiz o'yinda null). Kassa summani shu paytda muzlatadi, chiroq o'chadi.
   * `undefined` — qiymat serverdan emas (oflayn boshlangan/o'zgartirilgan o'yin):
   * kassa uni o'zi hisoblaydi (utils/session.ts: computePlanEndMs).
   * null cheklov bilan — yangi qoida joriy qilinishidan oldin boshlangan o'yin
   * (avvalgidek faqat ogohlantirish).
   */
  planEndsAt?: string | null;
  /**
   * O'yin cheklovi tugagani uchun AVTOMATIK to'xtagan payt — stol "to'lanmagan,
   * hisob-kitob qiling" holatida (status 'paused', pausedAt = expiredAt).
   */
  expiredAt?: string | null;
  /** Sessiya boshlanganida muhrlangan soatlik narx */
  pricePerHour: number | null;
  durationMinutes: number | null;
  /** Faol o'yin davomiyligi soniyalarda (sekundlik hisob) */
  durationSeconds: number | null;
  /** Kassaga yozilgan stol summasi (yaxlitlash yoqilgan bo'lsa — yaxlit) */
  tableAmount: number;
  /**
   * Stol summasini yaxlitlash qadami — o'yin boshlanganda klub sozlamasidan
   * muhrlanadi (0 yoki yo'q — aniq summa). Jonli summa shu bilan ko'rsatiladi.
   */
  roundingStep?: number;
  /** Yakunda qo'llangan yaxlitlash farqi: yaxlit − aniq (aniq = tableAmount − tableRounding) */
  tableRounding?: number;
  barAmount: number;
  totalAmount: number;
  status: SessionStatus;
  paymentMethod: PaymentMethod | null;
  isPaid: boolean;
  /** Qo'lda tuzatish: musbat — ustama, manfiy — chegirma */
  adjustmentAmount: number;
  adjustmentReason: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  table?: BilliardTable;
  user?: User | null;
  customer?: Customer | null;
  orders?: Order[];
  sale?: Sale | null;
  segments?: SessionSegment[];
  payments?: SessionPayment[];
  /**
   * Detal javobida (yakunlangan o'yin): pul tushgan YOPILGAN smena ID si. Bunday
   * o'yinda to'lov turini faqat admin o'zgartiradi; Z-hisobot o'zgarmaydi.
   */
  closedShiftId?: number | null;
  /** Detal javobida keladi — soat siljishini hisoblash uchun */
  serverNow?: string;
  /**
   * FAQAT KLIENT TOMONIDA. Sessiya internet yo'q paytda boshlangan va hali
   * serverga yuborilmagan — uning haqiqiy `id` si yo'q (`id` manfiy sintetik
   * qiymat). Barcha amallar unga `$local:` havolasi bilan navbat orqali boradi.
   * Manba: src/offline/overlay.ts
   */
  offlineLocalId?: string;
  /**
   * FAQAT KLIENT TOMONIDA. Navbatdagi (hali yuborilmagan) oflayn ko'chirishlar.
   * Jonli summa segmentlar bo'yicha AYNAN shu nuqtalarda bo'linadi — server
   * ham ko'chirishni o'sha paytga qo'llaydi (offline/overlay.ts: withOfflineTransfers).
   */
  offlineTransfers?: OfflineSessionTransfer[];
}

/** Oflayn ko'chirish nuqtasi — overlay qo'yadi, segment hisobi shundan quriladi */
export interface OfflineSessionTransfer {
  /** Ko'chirish bosilgan payt (server soati bo'yicha, ISO) */
  at: string;
  fromTableId: number;
  toTableId: number;
  fromPricePerHour: number;
  toPricePerHour: number;
  /** Ko'chirish paytidagi sessiyaning jami pauzasi — yopilgan segment pauzasi shundan chiqadi */
  totalPausedMs: number;
}

/** Stolsiz bar savdosi natijasi (POST /orders/sale) — kassa ekrani va chek uchun */
export interface BarSaleResult {
  orderId: number;
  saleId: number;
  items: Array<{ productId: number; name: string; quantity: number; price: number; subtotal: number }>;
  /** Pozitsiyalar yig'indisi (chegirmadan oldin) */
  barAmount: number;
  discount: number;
  /** To'lanadigan summa (chegirmadan keyin) */
  totalAmount: number;
  paidNow: number;
  payments: Array<{ method: PaymentMethod; amount: number }>;
  totalDebt: number;
  debtId: number | null;
  customerId: number | null;
  customerName: string | null;
  soldAt: string;
  serverNow: string;
}

/** Chek oldindan ko'rish (GET /sessions/:id/receipt) — live yoki yakunlangan */
export interface SessionReceiptBarItem {
  productId: number;
  /** Mahsulot o'chirilgan bo'lsa null */
  name: string | null;
  quantity: number;
  /** Birlik narxi; mahsulot turli narxda qo'shilgan bo'lsa null */
  price: number | null;
  subtotal: number;
}

export interface SessionReceipt {
  serverNow: string;
  sessionId: number;
  status: SessionStatus;
  live: boolean;
  startTime: string;
  endTime?: string | null;
  pausedAt?: string | null;
  totalPausedMs: number;
  /** Faqat live chekda: faol o'yin cheklovi tugaydigan payt — summa shu paytda muzlaydi */
  planEndsAt?: string | null;
  /** O'yin cheklovi tugagani uchun to'xtagan payt (to'lanmagan, hisob-kitob kutilmoqda) */
  timeUpAt?: string | null;
  durationSeconds: number | null;
  durationMinutes: number | null;
  /** Faqat live chekda: joriy segment narxi */
  pricePerHour?: number;
  /** Stol summasi (yaxlitlash yoqilgan bo'lsa — yaxlit) */
  tableAmount: number;
  /** O'yinga muhrlangan yaxlitlash qadami (0 — o'chiq) */
  roundingStep?: number;
  /** Yaxlitlash farqi: yaxlit − aniq */
  tableRounding?: number;
  /** Aniq sekundlik stol summasi */
  tableAmountExact?: number;
  barAmount: number;
  /** Bar pozitsiyalari (bekor qilinmagan buyurtmalar, mahsulot bo'yicha jamlangan) */
  barItems?: SessionReceiptBarItem[];
  /** Faqat yakunlangan chekda */
  adjustmentAmount?: number;
  adjustmentReason?: string | null;
  totalAmount?: number;
  /** Faqat live chekda: stol + bar */
  grossAmount?: number;
  segments: Array<SessionSegment | SegmentBillingItem>;
}

/** To'lov turini tuzatish (o'yinlar tarixi): summa o'zgarmaydi, faqat usul */
export interface UpdateSessionPaymentsPayload {
  payments: Array<{ method: PaymentMethod; amount: number }>;
  reason?: string;
}

export interface UpdateSessionPaymentsResult {
  /** false — taqsimot avvalgisi bilan bir xil edi (hech narsa yozilmadi) */
  changed: boolean;
  /** O'yin yopilgan smenada bo'lsa — o'sha smena ID si (Z-hisobot o'zgarmaydi) */
  closedShiftId: number | null;
  /** Yangilangan detal (to'lov satrlari bilan) */
  session: Session;
}

export interface EndSessionResult {
  sessionId: number;
  durationSeconds: number;
  durationMinutes: number;
  /** Kassaga yozilgan stol summasi (yaxlitlash yoqilgan bo'lsa — yaxlit) */
  tableAmount: number;
  /** Aniq sekundlik stol summasi */
  tableAmountExact?: number;
  /** Yaxlitlash farqi: yaxlit − aniq */
  tableRounding?: number;
  /** Qo'llangan yaxlitlash qadami (0 — o'chiq) */
  roundingStep?: number;
  barAmount: number;
  discount: number;
  adjustmentAmount: number;
  adjustmentReason: string | null;
  totalAmount: number;
  paidNow: number;
  payments: Array<{ method: PaymentMethod; amount: number }>;
  totalDebt: number;
  debtId: number | null;
  isDebt: boolean;
  segments: SegmentBillingItem[] | null;
  session: Session;
  serverNow: string;
  /** Hisob yopilgan vaqt (oflayn yakunlashda — kassada bosilgan payt) */
  endTime?: string;
  /** Oflayn hisob-kitobda olingan pul server hisobidan farq qildi */
  offlineMismatch?: { expected: number; collected: number; difference: number } | null;
}

export interface Category {
  id: number;
  clubId: number;
  name: string;
  description: string | null;
  icon: string | null;
  isActive: boolean;
  products?: Product[];
}

export interface Product {
  id: number;
  clubId: number;
  categoryId: number;
  name: string;
  price: number;
  stock: number;
  unit: string;
  description: string | null;
  isActive: boolean;
  category?: Category;
}

export interface OrderItem {
  id: number;
  orderId: number;
  productId: number;
  quantity: number;
  price: number;
  subtotal: number;
  product?: Product;
}

export interface Order {
  id: number;
  clubId: number;
  /** O'yindagi buyurtma; stolsiz bar savdosida null */
  sessionId: number | null;
  tableId: number | null;
  userId: number | null;
  /** Stolsiz bar savdosining mijozi (ixtiyoriy) */
  customerId?: number | null;
  customerName?: string | null;
  totalAmount: number;
  status: OrderStatus;
  notes: string | null;
  createdAt: string;
  items?: OrderItem[];
  table?: BilliardTable | null;
  user?: User | null;
}

/**
 * Buyurtmalar sahifasi ko'rsatkichlari. open va cancelled maydonlari
 * yangi — eski server ularni qaytarmaydi, shu bois ixtiyoriy.
 */
export interface OrderTodayStats {
  todayAmount: number;
  todayCount: number;
  /** Hozir ochiq hisoblar (davom etayotgan o'yinlar) */
  openCount?: number;
  openAmount?: number;
  /** Bugun bekor qilinganlar — pul nazorati */
  cancelledCount?: number;
  cancelledAmount?: number;
}

export interface Debt {
  id: number;
  clubId: number;
  sessionId: number | null;
  userId: number | null;
  customerName: string;
  customerPhone: string | null;
  /** Ro'yxatdagi mijoz (bo'lsa) — oflayn to'lovlar navbatida bog'liqlik kaliti */
  customerId?: number | null;
  tableAmount: number;
  barAmount: number;
  totalDebt: number;
  paidAmount: number;
  remainingDebt: number;
  description: string | null;
  isPaid: boolean;
  paidAt: string | null;
  dueDate: string | null;
  /**
   * Qarz HISOBDAN CHIQARILGAN (undirilmagan, lekin undan voz kechilgan).
   * Bunday qarz `isPaid: true` bo'ladi, lekin u TO'LANGAN emas — ro'yxatda
   * alohida belgi bilan ko'rsatiladi, aks holda klub egasi undirilmagan
   * summani tushum deb o'ylardi.
   */
  writtenOffAt: string | null;
  writtenOffReason: string | null;
  /**
   * Qarz manbai: 'sale' — kassada (o'yin yoki bar savdosi); 'manual' — eski daftardan
   * qo'lda kiritilgan. Qo'lda kiritilgani hisobotdagi "yangi qarzlar"ga kirmaydi.
   */
  source?: 'sale' | 'manual';
  /** Daftardagi sana ('YYYY-MM-DD') — faqat qo'lda kiritilgan qarzda */
  incurredOn?: string | null;
  createdAt: string;
  session?: Session | null;
  user?: User | null;
}

/** Qarz qo'shish (eski daftardan): ro'yxatdagi mijoz yoki ism (+ telefon) */
export interface CreateManualDebtPayload {
  customerId?: number;
  customerName?: string;
  customerPhone?: string;
  amount: number;
  /** 'YYYY-MM-DD' — daftardagi sana, bugundan keyin emas */
  incurredOn: string;
  description?: string;
  /** "Ehtimol takror" ogohlantirishidan keyin baribir qo'shish */
  allowDuplicate?: boolean;
}

export interface DebtPayment {
  id: number;
  debtId: number;
  clubId: number;
  userId: number | null;
  amount: number;
  paymentMethod: PaymentMethod;
  createdAt: string;
  user?: User | null;
}

export interface Settings {
  id: number;
  clubId: number;
  clubName: string;
  phone: string | null;
  address: string | null;
  currency: string;
  currencySymbol: string;
  defaultTablePrice: number;
  /**
   * "Stolda yig'ilgan pulni yaxlitlash": 0 — o'chiq, aks holda qadam
   * (100 / 500 / 1000 / 5000). Eski serverda maydon bo'lmasligi mumkin.
   */
  tableRoundingStep?: number;
  workingHoursStart: string;
  workingHoursEnd: string;
  /** Klub vaqt mintaqasi — "bugun/hafta/oy" chegaralari shu bo'yicha */
  timezone: string;
  logo: string | null;
}

/** Dashboard "so'nggi to'lovlar" qatori */
export interface RecentPayment {
  amount: number;
  method: PaymentMethod;
  createdAt: string;
  sessionId: number | null;
  customerName: string | null;
  tableId: number | null;
  tableName: string | null;
  tableNumber: number | null;
  /** Stolsiz bar savdosi (o'yinsiz sotuv). Eski serverda yo'q */
  barSale?: boolean;
}

export interface DashboardStats {
  totalTables: number;
  freeTables: number;
  busyTables: number;
  dailyRevenue: number;
  monthlyRevenue: number;
  totalCustomers: number;
  activeSessions: number;
  activeSessionsData: Session[];
  recentSessions: Session[];
  last7Days: Array<{ date: string; revenue: number }>;
  weekRevenue: number;
  monthRevenue: number;
  occupancyPercent: number;
  mostUsedTables: Array<{
    tableId: number | null;
    name: string | null;
    number: number | null;
    sessions: number;
    revenue: number;
  }>;
  topCustomers: Array<{
    customerId: number | null;
    name: string | null;
    sessions: number;
    totalSpent: number;
  }>;
  peakHours: Array<{ hour: number; sessions: number }>;
  expenses: { today: number; week: number; month: number };
  recentPayments: RecentPayment[];
  timezone: string;
}

export interface ReportSummary {
  collectedRevenue: number;
  billedRevenue: number;
  tableRevenue: number;
  /** Yaxlitlash natijasi (yaxlit − aniq) — stol tushumiga shuncha qo'shilgan/ayirilgan */
  tableRounding?: number;
  /** Bar tushumi: stoldagi bar + stolsiz bar savdosi */
  barRevenue: number;
  /** Stolsiz bar savdolari (bar tushumining bir qismi). Eski serverda yo'q */
  barSales?: { count: number; amount: number };
  totalSessions: number;
  avgSessionDuration: number;
  debtsCreated: number;
  debtsCollected: number;
  expensesTotal: number;
  profit: number;
  paymentBreakdown: Record<PaymentMethod, number>;
}

export interface Report {
  period: { from: string; to: string; type: string };
  sessions: Session[];
  pagination: Pagination;
  summary: ReportSummary;
}

/** Bar/mahsulot savdosi hisoboti qatori (GET /reports/products) */
export interface ProductSalesRow {
  productId: number;
  productName: string;
  categoryName: string | null;
  quantity: number;
  revenue: number;
}

export interface ProductsReport {
  period: { from: string; to: string; type: string };
  products: ProductSalesRow[];
  totals: { quantity: number; revenue: number };
}

/** Xarajat yozuvi */
export interface Expense {
  id: number;
  clubId: number;
  userId: number | null;
  category: string;
  amount: number;
  description: string | null;
  spentAt: string;
  createdAt: string;
  user?: User | null;
}

/** Bron — stolni oldindan band qilish */
export interface Reservation {
  id: number;
  clubId: number;
  tableId: number;
  customerId: number | null;
  customerName: string | null;
  customerPhone: string | null;
  startsAt: string;
  durationMinutes: number | null;
  status: ReservationStatus;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  table?: BilliardTable;
  customer?: Customer | null;
}

/**
 * Superadmin konsoli: klubning qisqacha holati.
 * Server: GET /admin/platform/clubs/:clubId/overview
 */
export interface ClubDataOverview {
  club: {
    id: number;
    name: string;
    status: ClubStatus;
    effectiveEndsAt: string | null;
    createdAt: string;
  };
  revenueToday: number;
  revenueTotal: number;
  sessionsToday: number;
  activeSessions: number;
  staffCount: number;
  openDebtAmount: number;
  openDebtCount: number;
  /** Oxirgi o'yin ochilgan payt — klub umuman ishlayaptimi degan savolga javob */
  lastActivityAt: string | null;
}

/** Superadmin konsoli: klub xodimining 30 kunlik faolligi */
export interface ClubStaffActivity {
  id: number;
  name: string;
  username: string;
  role: UserRole;
  lastLogin: string | null;
  isActive: boolean;
  sessions30d: number;
  revenue30d: number;
}

/**
 * Platforma sozlamalari (superadmin boshqaradi).
 *
 * Bu qiymatlar ilgari serverda KODDA qat'iy yozilgan edi. Endi ular bitta
 * manbadan keladi va o'zgartirilgani zahoti ro'yxatdan o'tish, klub
 * yaratish, landing matnlari va eslatma cron'ida amal qiladi.
 */
export interface PlatformConfig {
  /** Bepul sinov muddati (kun). 0 — sinovsiz. */
  trialDays: number;
  /** Obuna tugashidan necha kun oldin eslatma yuborilsin (bo'sh = o'chirilgan) */
  expiryReminderDays: number[];
  /** Sinovdagi klub qaysi tarif darajasida ishlaydi (standart VIP) */
  trialTier: TierCode;
  /** Yangi yil bezagi (qor) — yoqilsa foydalanuvchi o'zida yoqib-o'chira oladi */
  newYearDecor: boolean;
  /** Yangi yil aksiyasi — charxpalak (faqat to'lov qilgan klublar) */
  newYearPromo: boolean;
  /** Kameralar (sinov rejimi): o'yin videosi va Telegram bot orqali yuborish */
  cameraBeta?: boolean;
}

/* ------------------------------------------------ Kameralar (sinov rejimi) */

/** Klub kompyuteri (yozuvchi) xabar qilgan kamera holati — parolsiz */
export interface CameraAgentCamera {
  id: string;
  name: string;
  vendor: string;
  host: string;
  tableIds: number[];
  online: boolean;
  recording: boolean;
  lastError?: string | null;
  codec?: string | null;
  width?: number | null;
  height?: number | null;
  /** Ovoz holati (desktop 1.5.1 dan) */
  audio?: CameraAudioState | null;
  /** Kamera ovoz kodeki (ffmpeg nomi, masalan pcm_mulaw) */
  audioCodec?: string | null;
}

/** on — ovoz bilan yozilmoqda; none — kamera ovoz bermaydi; off — o'chirilgan; failed — yozib bo'lmadi */
export type CameraAudioState = 'on' | 'none' | 'off' | 'failed';

export interface CameraAgentInfo {
  connected: boolean;
  /** Video yozish yoqilganmi (admin sozlamasi) */
  enabled: boolean;
  retentionDays: number;
  online: boolean;
  lastSeenAt: string | null;
  agentVersion: string | null;
  tableIds: number[];
  status: {
    hostname?: string;
    ffmpeg?: { ok: boolean; version?: string | null; error?: string | null };
    disk?: { freeBytes?: number; usedBytes?: number; quotaBytes?: number; low?: boolean; stopped?: boolean };
    cameras?: CameraAgentCamera[];
  };
}

/** GET /cameras */
export interface CamerasOverview {
  /** Superadmin sinov rejimini yoqqanmi */
  beta: boolean;
  bot: { enabled: boolean; username: string | null };
  agent: CameraAgentInfo | null;
  stats: { videos7d: number; requested7d: number };
}

export type SessionVideoState = 'recording' | 'processing' | 'ready' | 'unavailable' | 'expired';
export type SessionVideoClipState = 'pending' | 'recording' | 'recorded' | 'missing' | 'failed' | 'expired';

/** O'yin videosi (GET /cameras/videos?sessionIds=) */
export interface SessionVideo {
  sessionId: number;
  /** 8 belgili kod (bot uchun) */
  code: string;
  /** Ko'rsatish uchun: XXXX-XXXX */
  displayCode: string;
  state: SessionVideoState;
  /** https://t.me/<bot>?start=<kod> — bot sozlanmagan bo'lsa null */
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
    state: SessionVideoClipState;
    recordedSeconds: number;
    sizeBytes: number;
    parts: number;
    /** Saytdagi pleyer uchun qismlar (eski server bermasa — yo'q) */
    partList?: SessionVideoPart[];
    error: string | null;
  }>;
}

/** Video qismi: vaqt bo'lak boshidan sekundlarda */
export interface SessionVideoPart {
  startSec: number;
  durationSec: number;
  sizeBytes: number;
  /** Saytda ko'rish mumkin (klub kompyuterida yoki serverda bor) */
  available: boolean;
}

export type VideoPlaybackUnavailableReason = 'recording' | 'not_recorded' | 'lost' | 'expired' | 'deleted' | 'no_recorder';

/** POST /cameras/videos/:sessionId/play javobi */
export type VideoPlayback =
  | { state: 'ready'; url: string; expiresAt: string; sizeBytes: number; durationSec: number }
  | {
      state: 'preparing';
      /** Klub kompyuteri aloqada */
      recorderOnline: boolean;
      /** Kompyuter boshqa qismni yuklayapti — navbatda */
      queued: boolean;
      received: number | null;
      size: number | null;
    }
  | { state: 'unavailable'; reason: VideoPlaybackUnavailableReason };

/** Charxpalak sektori — faqat ko'rinish (ehtimollar serverda, maxfiy) */
export interface PromoSegment {
  code: string;
  days: number;
  vip: boolean;
}

export interface PromoSpinResult {
  prizeCode: string;
  days: number;
  /** WHEEL segmentlari ichidagi tartib raqami (g'ildirak shu sektorda to'xtaydi) */
  segmentIndex: number;
  createdAt: string;
  /** Faqat aylantirish javobida — yangi obuna tugash sanasi */
  subscriptionEndsAt?: string;
}

/** GET /subscription/promo */
export type PromoStatus =
  | { active: false }
  | {
      active: true;
      campaign: string;
      eligible: boolean;
      reason: 'trial' | 'blocked' | null;
      segments: PromoSegment[];
      spin: PromoSpinResult | null;
    };

/** Obuna tarixidagi bitta davr */
export interface SubscriptionHistoryEntry {
  id: string;
  kind: 'trial' | 'plan' | 'promo' | 'manual';
  startDate: string;
  endDate: string;
  days: number;
  amount: number;
  createdAt: string;
  planNameUz: string | null;
  planNameRu: string | null;
  tier: TierCode | null;
  invoiceNumber: string | null;
  paymentMethod: string | null;
  prizeCode: string | null;
  notes: string | null;
}

export interface SubscriptionHistory {
  entries: SubscriptionHistoryEntry[];
  totals: { count: number; days: number; paidDays: number; bonusDays: number; amount: number };
}

/** Desktop dastur qaysi platforma uchun */
export type ReleasePlatform = 'win' | 'mac' | 'linux' | 'android';

/**
 * Desktop dasturning nashr etilgan relizi (/download sahifasi uchun).
 *
 * `url` — serverdagi NISBIY yo'l (`/api/public/download/win`). Absolyut manzil
 * ataylab qaytarilmaydi: ilova bir vaqtning o'zida billiardclub.uz da ham,
 * lokal dev serverda ham, klubning o'z serverida ham turishi mumkin —
 * nisbiy yo'l uchalasida ham to'g'ri ishlaydi.
 */
export interface AppReleaseInfo {
  platform: ReleasePlatform;
  version: string;
  fileName: string;
  /** Bayt */
  size: number;
  sha512: string;
  notesUz: string | null;
  notesRu: string | null;
  publishedAt: string | null;
  url: string;
}

/** Superadmin ko'radigan to'liq reliz yozuvi (nashr etilmaganlari ham) */
export interface AppRelease extends AppReleaseInfo {
  id: number;
  storedName: string;
  isPublished: boolean;
  downloads: number;
  uploadedById: number | null;
  createdAt: string;
  updatedAt: string;
}

/** Obuna tarifi: daraja × muddat (uz+ru nomlar birga keladi, klient tanlaydi) */
export interface Plan {
  id: number;
  code: string;
  tier: TierCode;
  nameUz: string;
  nameRu: string;
  descriptionUz: string | null;
  descriptionRu: string | null;
  durationDays: number;
  price: number;
  isActive: boolean;
  sortOrder: number;
  features: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

/** Chegirma kuponi */
export interface Coupon {
  id: number;
  code: string;
  type: CouponType;
  value: number;
  maxUses: number | null;
  usedCount: number;
  validFrom: string | null;
  validTo: string | null;
  isActive: boolean;
  planId: number | null;
  plan?: Plan | null;
  createdAt: string;
}

/** Hisob-faktura — obuna to'lovi yozuvi */
export interface Invoice {
  id: number;
  /** Klub butunlay o'chirilgan bo'lsa null — faqat to'langan faktura tarixda qoladi */
  clubId: number | null;
  /** O'chirilgan klubning nomi (tarixda ko'rsatish uchun) */
  clubName?: string | null;
  planId: number | null;
  contractId: number | null;
  number: string;
  amount: number;
  discountAmount: number;
  couponId: number | null;
  status: InvoiceStatus;
  paymentMethod: string | null;
  paidAt: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  club?: Club | null;
  plan?: Plan | null;
  contract?: Contract | null;
  coupon?: Coupon | null;
}

/** Obuna holati (GET /subscription) */
export interface SubscriptionStatus {
  club: {
    id: number;
    name: string;
    status: ClubStatus;
    trialEndsAt: string | null;
    subscriptionEndsAt: string | null;
    effectiveEndsAt: string | null;
    isExpired: boolean;
    daysLeft: number | null;
    tier: TierCode;
  };
  entitlements: Entitlements;
  /** Hozir band: faol stollar va hisoblar (egasi bilan) */
  usage: Record<LimitKey, number>;
  currentInvoice: Invoice | null;
  lastInvoice: Invoice | null;
  activePlan: Plan | null;
}

/** Fikr-mulohaza (taklif / shikoyat / xatolik / imkoniyat) */
export interface Feedback {
  id: number;
  clubId: number;
  userId: number;
  type: FeedbackType;
  priority: FeedbackPriority;
  category: string | null;
  subject: string;
  message: string;
  attachments: string[] | null;
  status: FeedbackStatus;
  reply: string | null;
  repliedById: number | null;
  repliedAt: string | null;
  createdAt: string;
  updatedAt: string;
  club?: Club;
  user?: User;
  repliedBy?: User | null;
}

/** Smena hisoboti (Z-hisobot) — server ShiftSummary bilan bir xil */
export interface ShiftSummary {
  from: string;
  to: string;
  sessionsCount: number;
  /** Stolsiz bar savdolari soni (bar tushumiga kiradi). Eski yozuvlarda yo'q */
  barSalesCount?: number;
  tableRevenue: number;
  barRevenue: number;
  billedRevenue: number;
  discounts: number;
  collectedSales: number;
  debtPayments: number;
  collected: number;
  byMethod: { cash: number; card: number; transfer: number };
  debtsCreated: number;
  expenses: number;
  activeSessions: number;
}

/** Kassa smenasi */
export interface CashShift {
  id: number;
  clubId: number;
  openedById: number | null;
  openedByName: string | null;
  openedAt: string;
  openingCash: number;
  openingNote: string | null;
  closedById: number | null;
  closedByName: string | null;
  closedAt: string | null;
  cashOut: number | null;
  expectedCash: number | null;
  countedCash: number | null;
  difference: number | null;
  closingNote: string | null;
  summary: ShiftSummary | null;
  /** Smenani jadval ochgan/yopgan (avtomatik rejim). Eski serverda maydon yo'q */
  openedAuto?: boolean;
  closedAuto?: boolean;
  /** Yopilish vaqti kelganda o'yinlar davom etgani uchun yopish kechiktirilgan payt */
  autoCloseDeferredAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export type ShiftMode = 'manual' | 'auto';

/** Smena jadvali: rejim va avtomatik ochilish/yopilish vaqtlari (klub vaqtida, HH:MM) */
export interface ShiftSchedule {
  mode: ShiftMode;
  openTime: string;
  closeTime: string;
  /** Avtomatik ochilgan smenaning boshlang'ich naqdi */
  openingCash: number;
  timezone: string;
  /** Avtomatik rejimda keyingi ochilish/yopilish (ISO), qo'lda rejimda null */
  nextOpenAt: string | null;
  nextCloseAt: string | null;
  /** Ish vaqti boshlangan, smena keyingi daqiqada avtomatik ochiladi */
  openPending?: boolean;
}

/** GET /shifts/current va /shifts/:id — smena + (jonli yoki muhrlangan) hisobot */
export interface ShiftReport {
  shift: CashShift | null;
  summary: ShiftSummary | null;
  expectedCash: number | null;
  /** Faqat /shifts/current: smena jadvali (eski serverda yo'q) */
  schedule?: ShiftSchedule;
}

/** Landing arizasi (bepul konsultatsiya) — savdo voronkasi holati */
export type LeadStatus = 'new' | 'contacted' | 'converted' | 'rejected';

export interface Lead {
  id: number;
  name: string;
  phone: string;
  clubName: string | null;
  tablesCount: number | null;
  message: string | null;
  lang: string | null;
  source: string;
  status: LeadStatus;
  note: string | null;
  createdAt: string;
  updatedAt: string;
}

/** POST /public/leads tanasi; `website` — honeypot (bo'sh bo'lishi kerak) */
export interface LeadPayload {
  name: string;
  phone: string;
  clubName?: string;
  tablesCount?: number;
  message?: string;
  lang?: 'uz' | 'ru';
  website?: string;
}

/** Klub xabarnomasi (superadmindan) */
export interface ClubNotification {
  id: number;
  clubId: number;
  /** Bitta yuborishning (fan-out) guruh kaliti */
  batchId: string;
  title: string;
  body: string;
  type: ClubNotificationType | string;
  createdById: number | null;
  readAt: string | null;
  createdAt: string;
  club?: Club;
  createdBy?: User | null;
}

/** Superadmin tarixidagi bitta e'lon — fan-out qatorlari guruhlangan holda */
export interface NotificationBatch {
  batchId: string;
  title: string;
  body: string;
  type: ClubNotificationType | string;
  createdAt: string;
  createdById: number | null;
  createdByName: string | null;
  recipients: number;
  readCount: number;
  unreadCount: number;
  readRatePercent: number;
  /** Faqat recipients === 1 bo'lganda to'ldiriladi */
  clubId: number | null;
  clubName: string | null;
}

/** E'lonning bitta qabul qiluvchisi (drill-down jadvali) */
export interface NotificationRecipient {
  id: number;
  clubId: number;
  clubName: string;
  clubStatus: ClubStatus;
  readAt: string | null;
}

/** Xabarnomalar bo'yicha umumiy ko'rsatkichlar (superadmin) */
export interface NotificationStats {
  batches: number;
  recipients: number;
  read: number;
  unread: number;
  readRatePercent: number;
  batches30d: number;
  recipients30d: number;
}

/** Ommaviy e'lon auditoriyasi — klub holati bo'yicha segment */
export type NotificationAudience = 'all' | 'trial' | 'active' | 'expired';

/** Audit jurnali yozuvi */
export interface AuditLog {
  id: number;
  clubId: number | null;
  userId: number | null;
  actorRole: string | null;
  action: string;
  entity: string | null;
  entityId: number | null;
  method: string | null;
  path: string | null;
  ip: string | null;
  userAgent: string | null;
  meta: Record<string, unknown> | null;
  createdAt: string;
  club?: Club | null;
}

/** Platforma statistikasi (GET /admin/platform/stats) */
export interface PlatformStats {
  clubsByStatus: Record<ClubStatus, number>;
  newClubsPerMonth: Array<{ month: string; count: number }>;
  conversion: { totalClubs: number; convertedClubs: number; ratePercent: number };
  revenuePerMonth: Array<{ month: string; revenue: number }>;
  sessions: { activeNow: number; startedToday: number };
}

/** Telegram hodisa sozlamalari (GET/PUT /admin/platform/telegram-settings) */
export interface TelegramSettings {
  events: Record<string, boolean>;
  updatedAt?: string | null;
}

/** Texnik holat (GET /admin/platform/health) */
export interface PlatformHealth {
  status: 'ok' | 'degraded';
  db: { status: 'up' | 'down'; latencyMs: number | null };
  uptimeSeconds: number;
  version: string;
  memory: { rssMb: number; heapUsedMb: number };
}

/** Faol refresh sessiya (qurilma) — GET /auth/sessions */
export interface AuthDeviceSession {
  jti: string;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
  expiresAt: string;
  current: boolean;
}

export interface Pagination {
  total: number;
  page: number;
  limit: number;
  pages: number;
}

export interface ApiResponse<T> {
  success: boolean;
  message?: string;
  code?: string;
  data: T;
  pagination?: Pagination;
  totals?: Record<string, number>;
  errors?: unknown;
  /** Tanlangan javoblarda: server vaqti (soat siljishini hisoblash uchun) */
  serverNow?: string;
  /** Club timezone for date-filtered records such as reservations. */
  timezone?: string;
  /** GET /notifications va har bir xabarnoma mutatsiyasi: o'qilmaganlar soni */
  unreadCount?: number;
  /** GET /expenses: filtrga mos xarajatlar yig'indisi */
  sum?: number;
  /** Nechta yozuvga ta'sir qildi (xabarnoma yuborish/belgilash/o'chirish) */
  count?: number;
  /** POST /admin/notifications: yaratilgan e'lon (batch) identifikatori */
  batchId?: string;
  /** DELETE /admin/notifications/batches/:batchId: o'chirilmagan (o'qilgan) nusxalar */
  keptCount?: number;
  /** POST/PUT /reservations: to'qnashuv ogohlantirishi */
  warning?: string;
  overlaps?: Reservation[];
  /**
   * OFLAYN: javob serverdan emas, lokal keshdan berildi. Sahifalar shu
   * bayroqqa qarab "ma'lumot eski" holatini ko'rsatishi mumkin
   * (umumiy chiziq AppLayout dagi ConnectionBanner da).
   */
  fromCache?: boolean;
  /** Kesh qachon yozilgani (ms) — `fromCache` bo'lganda */
  cachedAt?: number;
}

/**
 * Server imzolagan oflayn ruxsatnoma (ES256).
 *
 * Klient uni faqat SAQLAYDI va TEKSHIRADI — tarkibini o'zgartira olmaydi.
 * To'liq izoh: client/src/offline/license.ts
 */
export interface SignedLicense {
  payload: string;
  signature: string;
  alg: 'ES256';
}

export interface AuthData {
  user: User;
  club: ClubInfo | null;
  /** Oflayn obuna nazorati uchun — superadminda null */
  license?: SignedLicense | null;
  accessToken: string;
  /** Eski klientlar mosligi uchun tanada ham keladi — endi SAQLANMAYDI (httpOnly cookie) */
  refreshToken?: string;
}

/** PUT /auth/password natijasi — yangi token juftligi */
export interface TokenPair {
  accessToken: string;
  refreshToken?: string;
}

// ==================== So'rov tanasi (payload) tiplari ====================

export interface StartSessionPayload {
  tableId: number;
  customerName?: string;
  customerPhone?: string;
  notes?: string;
  /** Belgilangan o'yin vaqti (daqiqa); yo'q — cheklanmagan */
  plannedMinutes?: number;
  /** Summa limiti; plannedMinutes bilan BIRGA yuborilmaydi */
  limitAmount?: number;
}

/**
 * O'yin vaqti cheklovini o'zgartirish (PUT /sessions/:id/plan):
 *  - { plannedMinutes: N }    — belgilangan vaqt (summa limiti bo'lsa olib tashlanadi);
 *  - { limitAmount: X }       — summa limiti (belgilangan vaqt bo'lsa olib tashlanadi);
 *  - { plannedMinutes: null } — cheklovni butunlay olib tashlash.
 */
export type SessionPlanPayload = { plannedMinutes: number | null } | { limitAmount: number };

export interface EndSessionPayload {
  paymentMethod?: PaymentMethod;
  /** Bo'lib to'lash: yig'indi (totalAmount - qarz) ga teng bo'lishi shart */
  payments?: Array<{ method: PaymentMethod; amount: number }>;
  /** Qo'lda tuzatish: musbat — ustama, manfiy — chegirma; sabab majburiy */
  adjustment?: { amount: number; reason: string };
  discount?: number;
  /**
   * Kassir ekranida ko'rsatilgan bar summasi. Server o'zi hisoblagani bilan
   * mos kelmasa 409 qaytaradi — kassa oynasi ochiq turganda boshqa terminaldan
   * qo'shilgan ichimlik tufayli noto'g'ri pul olinib ketmasligi uchun.
   */
  expectedBarAmount?: number;
  /**
   * Yaxlitlash yoqilgan o'yinda kassir ekranida ko'rsatilgan YAXLIT stol
   * summasi: "Yakunlash" bosilgandan server yozguncha taymer yaxlitlash
   * chegarasidan o'tib ketsa ham kassaga ekrandagi summa yoziladi.
   */
  expectedTableAmount?: number;
  notes?: string;
  isDebt?: boolean;
  isTableDebt?: boolean;
  isBarDebt?: boolean;
  customerName?: string;
  customerPhone?: string;
  /**
   * Ro'yxatdagi mijoz — qarz shu mijozga yoziladi (server mavjudligini qayta
   * tekshiradi). Internetsiz qarz faqat shu maydon bilan qabul qilinadi.
   */
  customerId?: number;
  /** Oflayn navbatdan: kassada "Yakunlash" bosilgan payt (server chegaralaydi) */
  offlineAt?: string;
}

export interface ChangePasswordPayload {
  currentPassword: string;
  newPassword: string;
}

export interface PurchasePayload {
  planId: number;
  couponCode?: string;
}

export interface PlanPayload {
  code?: string;
  tier?: TierCode;
  nameUz?: string;
  nameRu?: string;
  descriptionUz?: string;
  descriptionRu?: string;
  durationDays?: number;
  price?: number;
  sortOrder?: number;
  isActive?: boolean;
  features?: Record<string, unknown>;
}

/** Kupon yaratish/tahrirlash. Tahrirlashda null — maydonni TOZALASH */
export interface CouponPayload {
  code?: string;
  type?: CouponType;
  value?: number;
  maxUses?: number | null;
  validFrom?: string | null;
  validTo?: string | null;
  planId?: number | null;
  isActive?: boolean;
}

export interface CreateFeedbackPayload {
  type: FeedbackType;
  priority: FeedbackPriority;
  category?: string;
  subject: string;
  message: string;
  /** base64 data-URL lar, eng ko'pi 3 ta */
  attachments?: string[];
}

export interface SendNotificationPayload {
  title: string;
  body: string;
  type?: ClubNotificationType;
  /** Aynan bitta klubga */
  clubId?: number;
  /** Tanlangan bir nechta klubga */
  clubIds?: number[];
  /** clubId ham, clubIds ham berilmasa — auditoriya bo'yicha fan-out */
  audience?: NotificationAudience;
  /** Faqat auditoriya bo'yicha yuborishga taalluqli */
  includeBlocked?: boolean;
}

export interface CustomerPayload {
  name?: string;
  phone?: string;
  notes?: string;
}

export interface ExpensePayload {
  category?: string;
  amount?: number;
  description?: string;
  spentAt?: string;
}

/** Klubning chiroq rejimi va vaqt sozlamalari (PUT /lights/settings) */
export interface LightSettingsPayload {
  mode: LightMode;
  offOnPause?: boolean;
  /** Sessiya tugagach chiroq yoniq qoladigan vaqt (soniya), 0..3600 */
  offDelaySec?: number;
  /** Bron oldidan yoqish (daqiqa), 0..120 */
  preOnMinutes?: number;
  /** Majburiy sinxronizatsiya oralig'i (soniya), 10..3600 */
  forceSyncSec?: number;
  /** Holatni qurilmadan o'qib tekshirish */
  verify?: boolean;
}

/**
 * Stolning rele sozlamalari (PUT /lights/tables/:id).
 * Faqat yuborilgan maydonlar yangilanadi; null yoki bo'sh satr — tozalaydi.
 */
/** Bir nechta stolni bir martada sozlash (PUT /lights/tables) */
export interface TableLightBulkItem extends TableLightPayload {
  tableId: number;
}

export interface TableLightPayload {
  driver?: LightDriver;
  host?: string | null;
  channel?: number;
  inverted?: boolean;
  /** Basic-auth "user:parol" yoki Home Assistant uchun token */
  auth?: string | null;
  onUrl?: string | null;
  offUrl?: string | null;
  /** Drayverga xos sozlamalar; null — tozalaydi */
  config?: LightDeviceConfig | null;
}

export interface ReservationPayload {
  tableId?: number;
  customerId?: number;
  customerName?: string;
  customerPhone?: string;
  startsAt?: string;
  durationMinutes?: number;
  status?: ReservationStatus;
  notes?: string;
}

/* ----------------------------------------- Klub egasi uchun Telegram bot */

/** Darhol xabar turlari (har chat uchun alohida yoqiladi) */
export type OwnerAlertKey = 'cancel' | 'discount' | 'shift' | 'debt' | 'prices' | 'stock';
export const OWNER_ALERT_KEYS: readonly OwnerAlertKey[] = ['cancel', 'discount', 'shift', 'debt', 'prices', 'stock'];
export type OwnerReportKind = 'yesterday' | 'today' | 'week' | 'live';

export interface OwnerTelegramChat {
  id: number;
  chatType: 'private' | 'group' | 'supergroup' | string;
  title: string | null;
  isActive: boolean;
  /** 'stopped' — /stop bosilgan; 'blocked' — bot bloklangan yoki guruhdan chiqarilgan */
  inactiveReason: string | null;
  lang: 'uz' | 'ru';
  dailyReport: boolean;
  /** Klub vaqti bo'yicha 'HH:mm' */
  reportTime: string;
  periodReports: boolean;
  alerts: Record<OwnerAlertKey, boolean>;
  lastSentAt: string | null;
  lastError: string | null;
  linkedByName: string | null;
  createdAt: string;
}

export interface OwnerTelegramStatus {
  /** Platformada bot sozlanganmi (OWNER_TELEGRAM_* .env da) */
  available: boolean;
  botUsername: string | null;
  maxChats: number;
  chats: OwnerTelegramChat[];
}

export interface OwnerTelegramLink {
  botUsername: string;
  url: string;
  groupUrl: string;
  expiresAt: string;
}

export interface OwnerTelegramChatPayload {
  dailyReport?: boolean;
  reportTime?: string;
  periodReports?: boolean;
  lang?: 'uz' | 'ru';
  alerts?: Partial<Record<OwnerAlertKey, boolean>>;
}

export interface OwnerTelegramSendResult {
  ok: boolean;
  blocked?: boolean;
  error?: string;
}
