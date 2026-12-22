import client, { isGatewayFailure, LONG_TIMEOUT_MS } from './client';
import type { BarSalePayload } from '../utils/barSale';
import type {
  PromoSpinResult,
  PromoStatus,
  SubscriptionHistory,
  ApiResponse,
  AppRelease,
  AppReleaseInfo,
  AuditLog,
  AuthData,
  AuthDeviceSession,
  BarSaleResult,
  BilliardTable,
  BridgeTokenResult,
  CameraAgentInfo,
  CamerasOverview,
  SessionVideo,
  VideoPlayback,
  CashShift,
  Category,
  ChangePasswordPayload,
  Club,
  ClubBlockReason,
  ClubInfo,
  ClubNotification,
  ClubDataOverview,
  ClubDeletePreview,
  ClubDeleteResult,
  ClubStaffActivity,
  ClubStats,
  Contract,
  ContractType,
  Coupon,
  CouponPayload,
  CreateFeedbackPayload,
  CreateManualDebtPayload,
  Customer,
  CustomerPayload,
  CustomerProfile,
  DashboardStats,
  Debt,
  DebtPayment,
  EndSessionPayload,
  EndSessionResult,
  Expense,
  ExpensePayload,
  Feedback,
  FeedbackStatus,
  FeedbackType,
  Invoice,
  InvoiceStatus,
  Lead,
  LeadPayload,
  LeadStatus,
  LightDiscoverQueued,
  LightDiscoverState,
  LightEventView,
  LightMasterResult,
  LightSettingsPayload,
  LightSettingsResult,
  LightsOverview,
  LightTestResult,
  NotificationAudience,
  NotificationBatch,
  NotificationRecipient,
  NotificationStats,
  Order,
  OrderTodayStats,
  PaymentMethod,
  Plan,
  PlanPayload,
  PlatformConfig,
  PlatformHealth,
  PlatformOverview,
  PlatformStats,
  Product,
  ProductsReport,
  PurchasePayload,
  ReleasePlatform,
  Report,
  Reservation,
  ReservationPayload,
  SendNotificationPayload,
  Session,
  SessionPlanPayload,
  SignedLicense,
  SessionReceipt,
  Settings,
  ShiftMode,
  ShiftReport,
  ShiftSchedule,
  StartSessionPayload,
  SubscriptionStatus,
  TableLightConfig,
  TableLightPayload,
  TableLightBulkItem,
  TelegramSettings,
  OwnerReportKind,
  OwnerTelegramChat,
  OwnerTelegramChatPayload,
  OwnerTelegramLink,
  OwnerTelegramSendResult,
  OwnerTelegramStatus,
  TokenPair,
  UpdateSessionPaymentsPayload,
  UpdateSessionPaymentsResult,
  User,
  TiersConfig,
  TierCode,
} from '../types';

const get = async <T>(url: string, params?: object): Promise<ApiResponse<T>> =>
  (await client.get<ApiResponse<T>>(url, { params })).data;

/**
 * Bir martalik amal kaliti — SERVER buni eslab qoladi
 * (server/src/common/idempotency/).
 *
 * NEGA KERAK: so'rov serverga yetib borib BAJARILGAN, lekin javob yo'lda
 * yo'qolgan bo'lishi mumkin. Bunday holatda amalni qayta yuborish pulni ikki
 * marta yozardi. Kalit bilan yuborilganda server ikkinchi so'rovga
 * BIRINCHISINING javobini qaytaradi — amal aynan bir marta bajariladi.
 *
 * Kasса amallari (sessiya boshlash/pauza/davom/buyurtma) uni HAR DOIM yuboradi
 * va tarmoq uzilganda navbatga AYNAN SHU kalit bilan tushadi.
 */
const idem = (key?: string) => (key ? { headers: { 'Idempotency-Key': key } } : undefined);

const post = async <T>(url: string, body?: object, key?: string): Promise<ApiResponse<T>> =>
  (await client.post<ApiResponse<T>>(url, body, idem(key))).data;
const put = async <T>(url: string, body?: object, key?: string): Promise<ApiResponse<T>> =>
  (await client.put<ApiResponse<T>>(url, body, idem(key))).data;
/** DELETE tanasi axios da `config.data` orqali yuboriladi (ommaviy o'chirish) */
const del = async <T>(url: string, body?: object): Promise<ApiResponse<T>> =>
  (await client.delete<ApiResponse<T>>(url, { data: body })).data;
const patch = async <T>(url: string, body?: object): Promise<ApiResponse<T>> =>
  (await client.patch<ApiResponse<T>>(url, body)).data;

/**
 * Kameralar (sinov rejimi): klub kompyuteri o'yin videolarini yozadi, mijoz chekdagi kod
 * bilan videoni Telegram botdan oladi.
 */
export const camerasApi = {
  overview: () => get<CamerasOverview>('/cameras'),
  /** Yangi agent tokeni (eskisi darhol bekor bo'ladi) — faqat desktop dasturga uzatiladi */
  issueToken: () => post<{ token: string }>('/cameras/token', {}),
  update: (body: { enabled?: boolean; retentionDays?: number }) => patch<CameraAgentInfo>('/cameras', body),
  disconnect: () => del<null>('/cameras/agent'),
  /** O'yinlar videolari (ko'pi bilan 100 ta sessiya) */
  sessionVideos: (sessionIds: number[]) =>
    get<SessionVideo[]>('/cameras/videos', { sessionIds: sessionIds.slice(0, 100).join(',') }),
  deleteVideo: (sessionId: number) => del<null>(`/cameras/videos/${sessionId}`),
  /**
   * Saytdagi pleyer: qism serverda bo'lsa — imzoli havola (`url` API ildiziga nisbatan),
   * bo'lmasa klub kompyuteridan so'raladi va holat qaytadi (pleyer takrorlab so'raydi).
   */
  play: (sessionId: number, clipId: number, part: number) =>
    post<VideoPlayback>(`/cameras/videos/${sessionId}/play`, { clipId, part }),
};

/** Klub egasi uchun Telegram bot (faqat admin): ulash, sozlash, sinov va namuna */
export const ownerTelegramApi = {
  status: () => get<OwnerTelegramStatus>('/owner-telegram'),
  /** Bir martalik 15 daqiqalik havola (QR va «Telegram'da ochish» uchun) */
  link: () => post<OwnerTelegramLink>('/owner-telegram/link', {}),
  update: (id: number, body: OwnerTelegramChatPayload) =>
    patch<OwnerTelegramChat>(`/owner-telegram/chats/${id}`, body),
  remove: (id: number) => del<null>(`/owner-telegram/chats/${id}`),
  test: (id: number) => post<OwnerTelegramSendResult>(`/owner-telegram/chats/${id}/test`, {}),
  sendReport: (id: number, kind: OwnerReportKind) =>
    post<OwnerTelegramSendResult>(`/owner-telegram/chats/${id}/report`, { kind }),
  /** Telegram'ga yubormasdan hisobot matni (Telegram HTML) */
  preview: (kind: OwnerReportKind, lang: 'uz' | 'ru') =>
    get<{ text: string }>('/owner-telegram/preview', { kind, lang }),
};

export const authApi = {
  login: (username: string, password: string) =>
    post<AuthData>('/auth/login', { username, password }),
  me: () =>
    get<{ user: User; club: ClubInfo | null; license?: SignedLicense | null }>('/auth/me'),
  /** Refresh sessiya cookie orqali topilib bekor qilinadi */
  logout: () => post<void>('/auth/logout', {}),
  /** Faol qurilmalar (refresh sessiyalar) ro'yxati */
  sessions: () => get<AuthDeviceSession[]>('/auth/sessions'),
  /** Joriy qurilmadan tashqari barchasini bekor qilish */
  revokeOtherSessions: () => del<{ revoked: number }>('/auth/sessions'),
  revokeSession: (jti: string) => del<void>(`/auth/sessions/${jti}`),
  /** O'z parolini almashtirish — yangi token juftligi qaytadi */
  changePassword: (body: ChangePasswordPayload) => put<TokenPair>('/auth/password', body),
};

export const dashboardApi = {
  stats: () => get<DashboardStats>('/dashboard/stats'),
};

export const tablesApi = {
  /** Javob ildizida serverNow bor — driftsiz tiker uchun */
  list: () => get<BilliardTable[]>('/tables'),
  detail: (id: number) => get<BilliardTable>(`/tables/${id}`),
  create: (body: object) => post<BilliardTable>('/tables', body),
  update: (id: number, body: object) => put<BilliardTable>(`/tables/${id}`, body),
  remove: (id: number) => del<void>(`/tables/${id}`),
};

/**
 * Stol chiroqlari — butunlay ixtiyoriy imkoniyat (standart rejim 'off').
 * Sozlash amallari admin/superadmin uchun, override kassir va operatorga ham ochiq.
 */
export const lightsApi = {
  /** Klub rejimi + agent holati + BARCHA stollarning chiroq sozlamalari */
  overview: () => get<LightsOverview>('/lights'),
  updateSettings: (body: LightSettingsPayload) =>
    put<LightSettingsResult>('/lights/settings', body),
  /** Faqat yuborilgan maydonlar yangilanadi; bo'sh satr — qiymatni tozalaydi */
  updateTable: (id: number, body: TableLightPayload) =>
    put<TableLightConfig>(`/lights/tables/${id}`, body),
  /** Bir nechta stol BIR tranzaksiyada (plata kanallari -> stollar) */
  updateTables: (tables: TableLightBulkItem[]) =>
    put<TableLightConfig[]>('/lights/tables', { tables }),
  /** Relega sinov buyrug'i; BRIDGE rejimida javobda queued: true */
  test: (id: number, on: boolean) => post<LightTestResult>(`/lights/tables/${id}/test`, { on }),
  /**
   * Qo'lda yoqish/o'chirish; on=null — override bekor qilinadi.
   * minutes='hold' — muddatsiz: "Avto"/qayta bosilguncha yoki shu stolda o'yin boshlanguncha.
   */
  override: (id: number, on: boolean | null, minutes?: number | 'hold') =>
    post<TableLightConfig>(`/lights/tables/${id}/override`, {
      on,
      ...(minutes === 'hold' ? { hold: true } : minutes !== undefined ? { minutes } : {}),
    }),
  /** Master boshqaruv — BARCHA stollarga birdan; on=null — avtomatikaga qaytaradi */
  master: (on: boolean | null, minutes?: number) =>
    post<LightMasterResult>('/lights/all', {
      on,
      ...(minutes !== undefined ? { minutes } : {}),
    }),
  /** Diagnostika jurnali (limit 1..200) */
  events: (params?: { limit?: number; tableId?: number }) =>
    get<LightEventView[]>('/lights/events', params),
  /** Qurilmalarni qidirishni navbatga qo'yish — skanni lokal agent bajaradi */
  discover: (subnet?: string) =>
    post<LightDiscoverQueued>('/lights/discover', subnet ? { subnet } : {}),
  /** Oxirgi skan natijasi (serverda DB da saqlanadi — instansiyalar orasida umumiy) */
  discovered: () => get<LightDiscoverState>('/lights/discover'),
  /** XOM token faqat shu javobda qaytadi — eski token darhol kuchini yo'qotadi */
  issueBridgeToken: (name?: string) =>
    post<BridgeTokenResult>('/lights/bridge/token', name ? { name } : {}),
};

export const sessionsApi = {
  list: (params?: object) => get<Session[]>('/sessions', params),
  detail: (id: number) => get<Session>(`/sessions/${id}`),
  /** Chek oldindan ko'rish — yakunlamasdan joriy summalar (checkout modal) */
  receipt: (id: number) => get<SessionReceipt>(`/sessions/${id}/receipt`),
  /** `key` — bir martalik amal kaliti (yuqoridagi `idem` izohiga qarang) */
  start: (body: StartSessionPayload, key?: string) => post<Session>('/sessions/start', body, key),
  end: (id: number, body: EndSessionPayload, key?: string) =>
    put<EndSessionResult>(`/sessions/${id}/end`, body, key),
  pause: (id: number, key?: string) => put<Session>(`/sessions/${id}/pause`, undefined, key),
  resume: (id: number, key?: string) => put<Session>(`/sessions/${id}/resume`, undefined, key),
  /**
   * O'yin vaqti cheklovini o'zgartirish: belgilangan vaqt, summa limiti yoki
   * `{ plannedMinutes: null }` — cheklovni olib tashlash (SessionPlanPayload)
   */
  updatePlan: (id: number, plan: SessionPlanPayload, key?: string) =>
    put<Session>(`/sessions/${id}/plan`, plan, key),
  /** Faol sessiyani boshqa stolga ko'chirish */
  transfer: (id: number, tableId: number, key?: string) =>
    post<Session>(`/sessions/${id}/transfer`, { tableId }, key),
  /** `key` — tarmoq uzilsa navbatdagi takror ham AYNAN shu kalit bilan boradi */
  cancel: (id: number, key?: string) => put<Session>(`/sessions/${id}/cancel`, undefined, key),
  /** Yakunlangan o'yinda to'lov turini tuzatish (naqd ↔ karta ↔ o'tkazma) — faqat onlayn */
  updatePayments: (id: number, body: UpdateSessionPaymentsPayload, key?: string) =>
    put<UpdateSessionPaymentsResult>(`/sessions/${id}/payments`, body, key),
};

export const categoriesApi = {
  list: () => get<Category[]>('/categories'),
  create: (body: object) => post<Category>('/categories', body),
  update: (id: number, body: object) => put<Category>(`/categories/${id}`, body),
  remove: (id: number) => del<void>(`/categories/${id}`),
};

export const productsApi = {
  list: (params?: object) => get<Product[]>('/products', params),
  create: (body: object) => post<Product>('/products', body),
  update: (id: number, body: object) => put<Product>(`/products/${id}`, body),
  /** Ombor qoldig'ini DELTA bo'yicha to'g'irlash (mutlaq qiymat yuborilmaydi) */
  adjustStock: (id: number, delta: number, reason?: string) =>
    post<Product>(`/products/${id}/stock`, { delta, ...(reason ? { reason } : {}) }),
  remove: (id: number) => del<void>(`/products/${id}`),
};

export const ordersApi = {
  list: (params?: object) => get<Order[]>('/orders', params),
  todayStats: () => get<OrderTodayStats>('/orders/stats/today'),
  create: (
    body: { sessionId: number; items: Array<{ productId: number; quantity: number }> },
    key?: string,
  ) => post<Order>('/orders', body, key),
  /**
   * STOLSIZ BAR SAVDOSI — billiard o'ynamaydigan mijozga bardan sotish va to'lov.
   * `key` — bir martalik amal kaliti: tarmoq uzilsa navbatga aynan shu kalit bilan tushadi.
   */
  sell: (body: BarSalePayload, key?: string) => post<BarSaleResult>('/orders/sale', body, key),
  /** Ochiq buyurtmani bekor qilish (ombor qaytariladi) */
  cancel: (id: number) => post<Order>(`/orders/${id}/cancel`),
  /** Stoldagi (faol sessiyadagi) ochiq buyurtma — bo'lmasa null */
  openForSession: (sessionId: number) => get<Order | null>(`/orders/open/${sessionId}`),
};

export const debtsApi = {
  list: (params?: object) => get<Debt[]>('/debts', params),
  /** Eski daftardagi qarzni qo'lda kiritish (faqat onlayn); 409 DEBT_DUPLICATE — ehtimol takror */
  create: (body: CreateManualDebtPayload, key?: string) => post<Debt>('/debts', body, key),
  payments: (id: number) => get<DebtPayment[]>(`/debts/${id}/payments`),
  /** `key` — bir martalik amal kaliti: tarmoq uzilsa AYNAN SHU kalit bilan navbatga tushadi */
  pay: (id: number, amount: number, paymentMethod: PaymentMethod, key?: string) =>
    post<Debt>(`/debts/${id}/pay`, { amount, paymentMethod }, key),
  /**
   * Undirilmagan qarzni HISOBDAN CHIQARISH. Sabab audit jurnaliga tushadi —
   * bu pulni yo'q qiladigan amal, uning izi qolishi shart.
   * Server sababni QUERY parametr sifatida oladi (WriteOffDebtDto).
   */
  remove: (id: number, reason?: string) =>
    del<void>(`/debts/${id}${reason ? `?reason=${encodeURIComponent(reason)}` : ''}`),
};

export const reportsApi = {
  get: (type: string, params?: object) => get<Report>(`/reports/${type}`, params),
  /** Bar/mahsulot savdosi hisoboti */
  products: (type: string, params?: object) =>
    get<ProductsReport>('/reports/products', { type, ...params }),
  /** Excel faylni yuklab olish */
  exportExcel: async (type: string, params?: Record<string, string>) => {
    const res = await client.get('/reports/export/excel', {
      params: { type, ...params },
      responseType: 'blob',
      // Katta davr hisoboti serverda o'nlab soniya yasalishi mumkin —
      // umumiy 20 soniyalik muddat bu yerda yetmaydi
      timeout: LONG_TIMEOUT_MS,
    });
    const url = URL.createObjectURL(res.data as Blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `hisobot_${type}_${new Date().toISOString().slice(0, 10)}.xlsx`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },
};

export const staffApi = {
  list: (params?: object) => get<User[]>('/staff', params),
  create: (body: object) => post<User>('/staff', body),
  update: (id: number, body: object) => put<User>(`/staff/${id}`, body),
  remove: (id: number) => del<void>(`/staff/${id}`),
};

export const settingsApi = {
  get: () => get<Settings>('/settings'),
  timezones: () => get<string[]>('/settings/timezones'),
  update: (body: object) => put<Settings>('/settings', body),
};

/** Doimiy mijozlar ro'yxati */
export const customersApi = {
  list: (params?: { search?: string; page?: number; limit?: number }) =>
    get<Customer[]>('/customers', params),
  /** Mijoz profili: statistika + so'nggi sessiyalar */
  profile: (id: number) => get<CustomerProfile>(`/customers/${id}`),
  /** `key` — oflayn navbatga o'tsa ham shu kalit (ikki marta yaratilmasin) */
  create: (body: CustomerPayload & { name: string }, key?: string) =>
    post<Customer>('/customers', body, key),
  update: (id: number, body: CustomerPayload) => put<Customer>(`/customers/${id}`, body),
  remove: (id: number) => del<void>(`/customers/${id}`),
};

/** Xarajatlar (operator ko'rmaydi) */
export const expensesApi = {
  /** Javob ildizida sum — filtrga mos yig'indi */
  list: (params?: { from?: string; to?: string; category?: string; page?: number; limit?: number }) =>
    get<Expense[]>('/expenses', params),
  categories: () => get<string[]>('/expenses/categories'),
  create: (body: ExpensePayload & { category: string; amount: number }) =>
    post<Expense>('/expenses', body),
  update: (id: number, body: ExpensePayload) => put<Expense>(`/expenses/${id}`, body),
  remove: (id: number) => del<void>(`/expenses/${id}`),
};

/** Bronlar — javobda warning/overlaps bo'lishi mumkin (qat'iy blok emas) */
export const reservationsApi = {
  list: (params?: {
    from?: string;
    to?: string;
    status?: string;
    tableId?: number;
    page?: number;
    limit?: number;
  }) => get<Reservation[]>('/reservations', params),
  detail: (id: number) => get<Reservation>(`/reservations/${id}`),
  /** `key` — bir martalik amal kaliti (oflayn navbatga o'tsa ham shu kalit) */
  create: (body: ReservationPayload & { tableId: number; startsAt: string }, key?: string) =>
    post<Reservation>('/reservations', body, key),
  update: (id: number, body: ReservationPayload, key?: string) =>
    put<Reservation>(`/reservations/${id}`, body, key),
  cancel: (id: number, key?: string) => post<Reservation>(`/reservations/${id}/cancel`, {}, key),
};

/** Klub egasi (admin) obuna sahifasi — LOCKED holatda ham ishlaydi */
export const subscriptionApi = {
  status: () => get<SubscriptionStatus>('/subscription'),
  plans: () => get<Plan[]>('/subscription/plans'),
  /** Standart / Pro / VIP: imkoniyat va cheklovlar (taqqoslash jadvali) */
  tiers: () => get<TiersConfig>('/subscription/tiers'),
  purchase: (body: PurchasePayload) => post<Invoice>('/subscription/purchase', body),
  invoices: (params?: { page?: number; limit?: number }) =>
    get<Invoice[]>('/subscription/invoices', params),
  cancelInvoice: (id: number) => del<Invoice>(`/subscription/invoices/${id}`),
  /** Butun obuna tarixi: tariflar, aksiya sovg'alari, qo'lda qo'shilgan muddatlar, sinov */
  history: () => get<SubscriptionHistory>('/subscription/history'),
  /** Yangi yil charxpalagi holati */
  promo: () => get<PromoStatus>('/subscription/promo'),
  /** Charxpalakni aylantirish — mavsumda bir marta, natija serverda tanlanadi */
  spin: () => post<PromoSpinResult>('/subscription/promo/spin'),
};

/** Superadmin savdo paneli: tariflar, kuponlar, hisob-fakturalar */
export const adminBillingApi = {
  /** Tarif darajalari — superadmin har biriga imkoniyat va cheklov belgilaydi */
  tiers: () => get<TiersConfig>('/admin/tiers'),
  updateTiers: (body: TiersConfig) => put<TiersConfig>('/admin/tiers', body),
  plans: () => get<Plan[]>('/admin/plans'),
  createPlan: (body: PlanPayload & { code: string; nameUz: string; nameRu: string; durationDays: number; price: number }) =>
    post<Plan>('/admin/plans', body),
  updatePlan: (id: number, body: PlanPayload) => put<Plan>(`/admin/plans/${id}`, body),
  /** Yumshoq o'chirish — tarif faolsizlantiriladi */
  deactivatePlan: (id: number) => del<Plan>(`/admin/plans/${id}`),

  coupons: () => get<Coupon[]>('/admin/coupons'),
  createCoupon: (body: CouponPayload & { code: string; type: string; value: number }) =>
    post<Coupon>('/admin/coupons', body),
  updateCoupon: (id: number, body: CouponPayload) => put<Coupon>(`/admin/coupons/${id}`, body),
  deactivateCoupon: (id: number) => del<Coupon>(`/admin/coupons/${id}`),

  invoices: (params?: { status?: InvoiceStatus; clubId?: number; page?: number; limit?: number }) =>
    get<Invoice[]>('/admin/invoices', params),
  /** To'lovni tasdiqlash: faktura PAID + shartnoma + obuna uzaytmasi */
  /** unblock — klub bloklangan bo'lsa, to'lov bilan birga blokdan ham chiqarish */
  confirmInvoice: (id: number, paymentMethod?: string, unblock?: boolean) =>
    post<Invoice>(`/admin/invoices/${id}/confirm`, {
      ...(paymentMethod ? { paymentMethod } : {}),
      ...(unblock ? { unblock: true } : {}),
    }),
  rejectInvoice: (id: number, reason?: string) =>
    post<Invoice>(`/admin/invoices/${id}/reject`, reason ? { reason } : {}),
};

/** Fikr-mulohaza — klub tomoni (blok ekranidan ham ishlaydi) */
export const feedbackApi = {
  submit: (body: CreateFeedbackPayload) => post<Feedback>('/feedback', body),
  list: (params?: { page?: number; limit?: number }) => get<Feedback[]>('/feedback', params),
  /** Biriktirilgan rasm — autentifikatsiyalangan blob (statik /uploads yo'q) */
  attachment: (id: number, index: number) =>
    client
      .get<Blob>(`/feedback/${id}/attachments/${index}`, {
        responseType: 'blob',
        // Rasm sekin ulanishda 20 soniyaga sig'masligi mumkin
        timeout: LONG_TIMEOUT_MS,
      })
      .then((res) => res.data),
};

/** Fikr-mulohaza — superadmin paneli */
export const adminFeedbackApi = {
  list: (params?: {
    status?: FeedbackStatus;
    type?: FeedbackType;
    clubId?: number;
    page?: number;
    limit?: number;
  }) => get<Feedback[]>('/admin/feedback', params),
  /** Ochilganda unread -> read ga avtomatik o'tadi */
  detail: (id: number) => get<Feedback>(`/admin/feedback/${id}`),
  updateStatus: (id: number, status: FeedbackStatus) =>
    put<Feedback>(`/admin/feedback/${id}/status`, { status }),
  reply: (id: number, reply: string) => post<Feedback>(`/admin/feedback/${id}/reply`, { reply }),
  /** Biriktirilgan rasm — autentifikatsiyalangan blob (statik /uploads yo'q) */
  attachment: (id: number, index: number) =>
    client
      .get<Blob>(`/admin/feedback/${id}/attachments/${index}`, { responseType: 'blob' })
      .then((res) => res.data),
};

/** Kassa smenalari: ochish/yopish va Z-hisobot (admin, kassir) */
export const shiftsApi = {
  current: () => get<ShiftReport>('/shifts/current'),
  list: (params?: { page?: number; limit?: number }) => get<CashShift[]>('/shifts', params),
  detail: (id: number) => get<ShiftReport>(`/shifts/${id}`),
  /** `key` — bir martalik amal kaliti (tarmoq uzilsa shu kalit bilan navbatga tushadi) */
  open: (body: { openingCash?: number; note?: string }, key?: string) =>
    post<CashShift>('/shifts/open', body, key),
  close: (id: number, body: { countedCash: number; cashOut?: number; note?: string }, key?: string) =>
    post<CashShift>(`/shifts/${id}/close`, body, key),
  /** Smena jadvali (qo'lda/avtomatik rejim, ochilish/yopilish vaqtlari) */
  schedule: () => get<ShiftSchedule>('/shifts/schedule'),
  /** Jadvalni o'zgartirish — faqat klub egasi */
  updateSchedule: (body: { mode?: ShiftMode; openTime?: string; closeTime?: string; openingCash?: number }) =>
    put<ShiftSchedule>('/shifts/schedule', body),
};

/** Landing arizalari (savdo voronkasi) — faqat superadmin. `totals` — holatlar soni */
export const adminLeadsApi = {
  list: (params?: { status?: LeadStatus; search?: string; page?: number; limit?: number }) =>
    get<Lead[]>('/admin/leads', params),
  update: (id: number, body: { status?: LeadStatus; note?: string }) =>
    put<Lead>(`/admin/leads/${id}`, body),
};

/**
 * Klub egasi xabarnomalari. Har bir mutatsiya javobining ildizida yangi
 * `unreadCount` keladi — qo'ng'iroq badge'i qayta so'rovsiz yangilanadi.
 */
export const notificationsApi = {
  list: (params?: {
    page?: number;
    limit?: number;
    status?: 'all' | 'unread' | 'read';
    type?: string;
    search?: string;
  }) => get<ClubNotification[]>('/notifications', params),
  /** Qo'ng'iroq polling'i uchun arzon so'rov */
  unreadCount: () => get<null>('/notifications/unread-count'),
  detail: (id: number) => get<ClubNotification>(`/notifications/${id}`),
  readAll: () => put<null>('/notifications/read-all'),
  read: (id: number) => put<ClubNotification>(`/notifications/${id}/read`),
  unread: (id: number) => put<ClubNotification>(`/notifications/${id}/unread`),
  bulkRead: (ids: number[], read: boolean) =>
    put<null>('/notifications/bulk-read', { ids, read }),
  remove: (id: number) => del<null>(`/notifications/${id}`),
  bulkRemove: (ids: number[]) => del<null>('/notifications', { ids }),
};

/** Superadmin — xabarnoma yuborish va E'LON (batch) bo'yicha tarix */
export const adminNotificationsApi = {
  /** clubId/clubIds berilmasa — auditoriya bo'yicha fan-out (javobda count, batchId) */
  send: (body: SendNotificationPayload) =>
    post<ClubNotification | null>('/admin/notifications', body),
  /** Bitta e'lon = bitta qator (qabul qiluvchilar va o'qish hisobi bilan) */
  history: (params?: {
    page?: number;
    limit?: number;
    type?: string;
    clubId?: number;
    createdById?: number;
    search?: string;
    from?: string;
    to?: string;
    target?: 'any' | 'single' | 'broadcast';
  }) => get<NotificationBatch[]>('/admin/notifications', params),
  batch: (batchId: string) => get<NotificationBatch>(`/admin/notifications/batches/${batchId}`),
  recipients: (
    batchId: string,
    params?: { page?: number; limit?: number; status?: 'all' | 'read' | 'unread'; search?: string },
  ) =>
    get<NotificationRecipient[]>(`/admin/notifications/batches/${batchId}/recipients`, params),
  /** onlyUnread=true — o'qilgan nusxalar saqlanadi (javobda keptCount) */
  recall: (batchId: string, onlyUnread: boolean) =>
    del<null>(`/admin/notifications/batches/${batchId}?onlyUnread=${onlyUnread}`),
  removeRow: (id: number) => del<null>(`/admin/notifications/${id}`),
  stats: () => get<NotificationStats>('/admin/notifications/stats'),
  /** Yuborishdan oldingi "nechta klubga boradi" — javobda count */
  audienceCount: (params: { audience?: NotificationAudience; includeBlocked?: boolean }) =>
    get<null>('/admin/notifications/audience-count', params),
};

/** Platforma boshqaruvi — faqat superadmin */
export const platformApi = {
  stats: () => get<PlatformStats>('/admin/platform/stats'),
  auditLogs: (params?: {
    action?: string;
    clubId?: number;
    userId?: number;
    from?: string;
    to?: string;
    page?: number;
    limit?: number;
  }) => get<AuditLog[]>('/admin/platform/audit-logs', params),
  telegramSettings: () => get<TelegramSettings>('/admin/platform/telegram-settings'),
  updateTelegramSettings: (events: Record<string, boolean>) =>
    put<TelegramSettings>('/admin/platform/telegram-settings', { events }),
  health: () => get<PlatformHealth>('/admin/platform/health'),
  /** Telegram ulanishini sinash — guruhga haqiqiy xabar yuboriladi */
  telegramTest: () =>
    post<{ ok: boolean; chatId: string | null; error?: string }>('/admin/platform/telegram-test'),
  /** Platforma sozlamalari — sinov muddati va eslatma chegaralari */
  config: () => get<PlatformConfig>('/admin/platform/config'),
  updateConfig: (body: Partial<PlatformConfig>) =>
    put<PlatformConfig>('/admin/platform/config', body),

  /**
   * KLUB MA'LUMOTLARI KONSOLI — faqat o'qish, impersonatsiyasiz.
   *
   * "Klubni ko'rish" rejimidan (`viewingClub` + X-Club-Id) farqi: bu yerda
   * sessiya konteksti O'ZGARMAYDI va har bir so'rov `admin.impersonate`
   * jurnal yozuvini hosil qilmaydi. Bir necha klubni ketma-ket ko'rish
   * uchun aynan shu yo'l mo'ljallangan.
   */
  clubOverview: (clubId: number) =>
    get<ClubDataOverview>(`/admin/platform/clubs/${clubId}/overview`),
  clubSessions: (clubId: number, params?: { page?: number; limit?: number }) =>
    get<Session[]>(`/admin/platform/clubs/${clubId}/sessions`, params),
  clubOrders: (clubId: number, params?: { page?: number; limit?: number }) =>
    get<Order[]>(`/admin/platform/clubs/${clubId}/orders`, params),
  clubDebts: (clubId: number, params?: { page?: number; limit?: number }) =>
    get<Debt[]>(`/admin/platform/clubs/${clubId}/debts`, params),
  clubStaff: (clubId: number) =>
    get<ClubStaffActivity[]>(`/admin/platform/clubs/${clubId}/staff`),
  clubActivity: (clubId: number, params?: { page?: number; limit?: number; action?: string }) =>
    get<AuditLog[]>(`/admin/platform/clubs/${clubId}/activity`, params),
};

/** Superadmin paneli — klublar */
export const adminApi = {
  /** Sahifalangan ro'yxat: ?search=&status=&page=&limit= */
  clubs: (params?: { search?: string; status?: string; page?: number; limit?: number }) =>
    get<Club[]>('/admin/clubs', params),
  overview: () => get<PlatformOverview>('/admin/clubs/overview'),
  club: (id: number) => get<Club>(`/admin/clubs/${id}`),
  clubStats: (id: number) => get<ClubStats>(`/admin/clubs/${id}/stats`),
  createClub: (body: object) => post<Club>('/admin/clubs', body),
  updateClub: (id: number, body: object) => put<Club>(`/admin/clubs/${id}`, body),
  /** months yoki until — aynan bittasi; allowShorten: muddatni qisqartirishga rozilik */
  extend: (id: number, body: { months?: number; until?: string; allowShorten?: boolean }) =>
    post<Club>(`/admin/clubs/${id}/extend`, body),
  /** Sabab va klubga ko'rinadigan izoh ixtiyoriy; bloklangan klubga qayta yuborilsa — sabab yangilanadi */
  block: (id: number, body: { reason?: ClubBlockReason; note?: string } = {}) =>
    post<Club>(`/admin/clubs/${id}/block`, body),
  unblock: (id: number) => post<Club>(`/admin/clubs/${id}/unblock`),
  resetPassword: (id: number, password: string) =>
    post<{ username: string }>(`/admin/clubs/${id}/reset-password`, { password }),
  /** Butunlay o'chirishdan oldin: nima o'chadi va nima saqlanadi */
  deletePreview: (id: number) => get<ClubDeletePreview>(`/admin/clubs/${id}/delete-preview`),
  /**
   * Klubni BARCHA ma'lumotlari bilan butunlay o'chirish (qaytarib bo'lmaydi).
   * Tasdiq — klub nomi aynan; platforma to'lov tarixi serverda saqlanadi.
   */
  deleteClub: (id: number, confirmName: string) =>
    post<ClubDeleteResult>(`/admin/clubs/${id}/delete`, { confirmName }),
  contracts: (id: number) => get<Contract[]>(`/admin/clubs/${id}/contracts`),
  addContract: (
    id: number,
    body: { type: ContractType; amount: number; endDate?: string; notes?: string; tier?: TierCode },
  ) => post<Contract>(`/admin/clubs/${id}/contracts`, body),
  removeContract: (id: number, contractId: number) =>
    del<void>(`/admin/clubs/${id}/contracts/${contractId}`),
};

export interface TrialVerificationChallenge {
  id: string;
  token: string;
  telegramUrl: string;
  expiresAt: string;
}

export type TrialVerificationStatus =
  | { status: 'verified'; phone: string }
  | { status: 'pending' | 'expired' | 'used'; phone?: never };

/** Landing sahifadan ro'yxatdan o'tish (autentifikatsiyasiz) */
export const publicApi = {
  /** Ommaviy tariflar — superadmin boshqaradigan faol tariflar (landing narxlari) */
  plans: () => get<Plan[]>('/public/plans'),
  /** Tarif darajalari (Standart / Pro / VIP) — landing narxlar bo'limi uchun */
  tiers: () => get<TiersConfig>('/public/tiers'),
  /** Desktop dasturning so'nggi relizlari (/download sahifasi) */
  releases: () => get<AppReleaseInfo[]>('/public/download'),
  /** Oflayn ruxsatnomani tekshirish uchun ochiq kalit (sir emas) */
  licenseKey: () => get<{ publicKey: string; alg: 'ES256' }>('/public/license-key'),
  /**
   * Landing uchun ommaviy sozlamalar — hozircha sinov muddati.
   * Sayt matnlari ("N kun bepul") shu qiymatdan yig'iladi, shuning uchun
   * superadmin muddatni o'zgartirsa sayt ham darhol to'g'ri yozadi.
   */
  config: () =>
    get<{
      trialDays: number;
      /** Yangi yil bezagi (qor) superadmin tomonidan yoqilganmi */
      newYearDecor?: boolean;
      /** Kameralar sinov rejimi yoqilganmi (menyu va o'yin tarixidagi video) */
      cameraBeta?: boolean;
      trialVerification: { method: 'telegram'; available: boolean };
    }>('/public/config'),
  startTrialVerification: (body: { website?: string }) =>
    post<TrialVerificationChallenge>('/public/trial-verification/start', body),
  trialVerificationStatus: (body: { id: string; token: string }) =>
    post<TrialVerificationStatus>('/public/trial-verification/status', body),
  register: (body: {
    clubName: string;
    ownerName: string;
    phone: string;
    address: string;
    username: string;
    password: string;
    trialVerificationId: string;
    trialVerificationToken: string;
    /** Honeypot maydoni — bo'sh bo'lishi kerak */
    website?: string;
  }) => post<AuthData>('/public/register', body),
  /** Landing "bepul konsultatsiya" arizasi — bazaga yoziladi va Telegram'ga boradi */
  lead: (body: LeadPayload) => post<{ id: number }>('/public/leads', body),
};

/**
 * Desktop relizlarini boshqarish — faqat superadmin.
 *
 * Bo'laklar `FormData` bilan ketadi: faylni JSON ga (base64) o'rash uni 33% ga
 * shishirardi va 200 MB lik o'rnatgichda bu qo'shimcha 70 MB degani.
 */
export const releasesApi = {
  list: () => get<AppRelease[]>('/admin/releases'),
  /*
   * Bo'laklab yuklash — katta o'rnatgich bitta so'rovda server oldidagi
   * proksi (nginx client_max_body_size) chegarasiga urilib 413 olardi.
   * Ketma-ketlik va qayta urinishlar: utils/chunkedUpload.ts.
   */
  startUpload: (body: {
    platform: ReleasePlatform;
    version: string;
    fileName: string;
    size: number;
    notesUz?: string;
    notesRu?: string;
  }) => post<{ uploadId: string; chunkSize: number }>('/admin/releases/uploads', body),
  uploadChunk: (uploadId: string, offset: number, chunk: Blob, signal?: AbortSignal) => {
    const body = new FormData();
    body.append('chunk', chunk, 'chunk.bin');
    return client
      .put<ApiResponse<{ received: number; size: number }>>(`/admin/releases/uploads/${uploadId}`, body, {
        params: { offset },
        timeout: LONG_TIMEOUT_MS,
        signal,
      })
      .then((r) => r.data);
  },
  // Server faylni yig'ib sha512 hisoblaydi (100 MB ~ 1 s) — uzunroq kutish
  completeUpload: (uploadId: string) =>
    client
      .post<ApiResponse<AppRelease>>(`/admin/releases/uploads/${uploadId}/complete`, undefined, {
        timeout: LONG_TIMEOUT_MS,
      })
      .then((r) => r.data),
  abortUpload: (uploadId: string) => del<void>(`/admin/releases/uploads/${uploadId}`),
  publish: (id: number) => post<AppRelease>(`/admin/releases/${id}/publish`),
  unpublish: (id: number) => post<AppRelease>(`/admin/releases/${id}/unpublish`),
  remove: (id: number) => del<void>(`/admin/releases/${id}`),
};

/**
 * Xato TARMOQ uzilishidanmi (serverdan javob umuman kelmadi).
 *
 * NEGA KERAK: oflayn holat ketma-ket 2 ta javobsiz so'rovdan keyin aniqlanadi
 * (net-status.ts — bitta timeout bejiz "oflayn" degani emas). Ya'ni aloqa
 * uzilgandan keyingi BIRINCHI amal hali "onlayn" deb hisoblanadi va oddiy
 * yo'ldan ketib, xato bilan qaytadi. Kassa uchun bu yomon: amal ko'z oldida
 * "bajarilmadi" bo'lib qoladi. Shuning uchun POS amallari xatoni SHU funksiya
 * bilan tekshirib, tarmoq xatosida amalni oflayn navbatga o'tkazadi.
 */
export const isNetworkError = (err: unknown): boolean =>
  typeof err === 'object' &&
  err !== null &&
  'isAxiosError' in err &&
  ((err as { response?: unknown }).response === undefined ||
    // Faqat proksi javob berdi (nginx 502/504, dev-proksi 500) — ilovaga yetmagan
    isGatewayFailure(err as { response?: { status?: number; data?: unknown } }));

/** Server xatosidan foydalanuvchiga ko'rsatiladigan xabarni ajratib oladi */
export const errorMessage = (err: unknown, fallback: string): string => {
  if (err instanceof Error && ['OFFLINE_LICENSE_REQUIRED', 'OFFLINE_QUEUE_WRITE_FAILED'].includes(err.message)) {
    const ru = localStorage.getItem('lang') === 'ru';
    return err.message === 'OFFLINE_LICENSE_REQUIRED'
      ? (ru ? 'Нужно подтвердить офлайн-доступ через интернет.' : 'Oflayn ruxsatni internet orqali tasdiqlash kerak.')
      : (ru ? 'Операция не сохранена: хранилище устройства недоступно или заполнено.' : 'Amal saqlanmadi: qurilma xotirasi mavjud emas yoki to‘lgan.');
  }
  if (typeof err === 'object' && err !== null && 'response' in err) {
    const res = (err as { response?: { data?: { message?: unknown } } }).response;
    // Faqat satr xabar ko'rsatiladi: blob/binar tana yoki obyekt kelsa
    // "[object Object]" o'rniga zaxira matn qaytadi
    if (typeof res?.data?.message === 'string' && res.data.message) return res.data.message;
  }
  return fallback;
};

/**
 * Foydalanuvchiga MA'NOLI xato matni: tarmoq uzilishida "internetni tekshiring",
 * 429 da "juda ko'p urinish", aks holda serverning o'z xabari (yoki fallback).
 * Umumiy "Xatolik yuz berdi" o'rniga — kassir aloqa muammosini server rad
 * etishidan ajrata olsin. POS oqimidan tashqari sahifalar shu bilan chaqiradi.
 */
export const apiErrorMessage = (
  err: unknown,
  t: (key: string) => string,
  fallback?: string,
): string => {
  if (isNetworkError(err)) return t('offline.networkError');
  const status =
    typeof err === 'object' && err !== null && 'response' in err
      ? (err as { response?: { status?: number } }).response?.status
      : undefined;
  if (status === 429) return t('offline.rateLimited');
  return errorMessage(err, fallback ?? t('common.error'));
};
