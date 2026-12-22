import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, DataSource, EntityManager, In, IsNull, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { returningRows } from '../../common/db/returning-rows';
import { normalizeRoundingStep, settleTableRounding } from '../../common/money/table-rounding';
import { clubTimezone, parseDateParts, zonedMidnight } from '../../common/time/club-day';
import { clampOfflineAt } from '../../common/time/offline-at';
import { Customer } from '../../entities/customer.entity';
import { Debt } from '../../entities/debt.entity';
import {
  OrderStatus,
  PaymentMethod,
  SessionStatus,
  TableStatus,
  UserRole,
} from '../../entities/enums';
import { Order } from '../../entities/order.entity';
import { OrderItem } from '../../entities/order-item.entity';
import { Product } from '../../entities/product.entity';
import { Sale } from '../../entities/sale.entity';
import { Session } from '../../entities/session.entity';
import { SessionPayment } from '../../entities/session-payment.entity';
import { SessionSegment } from '../../entities/session-segment.entity';
import { Settings } from '../../entities/settings.entity';
import { Table } from '../../entities/table.entity';
import { User } from '../../entities/user.entity';
import { normalizePhone } from '../customers/customers.service';
import { CamerasService } from '../cameras/cameras.service';
import { LightsService } from '../lights/lights.service';
import {
  CancelSessionDto,
  EndSessionDto,
  ListSessionsQueryDto,
  OfflineAtDto,
  StartSessionDto,
  TransferSessionDto,
  UpdatePlanDto,
  UpdateSessionPaymentsDto,
} from './dto/sessions.dto';
import { checkLimitAmount, LIMIT_MAX_MINUTES, LIMIT_MIN_MINUTES } from './session-limit';
import { computePlanEndMs } from './session-plan';

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Vaqti tugagan o'yinlarni to'xtatuvchi fon tekshiruvi oralig'i. Pul va kassa ekrani
 * bunga bog'liq EMAS (to'xtash payti — rejadagi tugash payti, tekshiruv ishlagan payt
 * emas; kassa va chiroq markazi tugashni o'zi aynan o'sha soniyada hisoblaydi).
 * Oraliq faqat holat bazaga qanchalik tez muhrlanishini va server boshqaradigan
 * (DIRECT) chiroqlar qanchalik tez o'chishini belgilaydi.
 */
const TIME_UP_SWEEP_MS = 2000;

/** Xato matni uchun summa: butun so'mgacha, ming ajratkichli ("3 334") */
const formatAmount = (n: number) => new Intl.NumberFormat('ru-RU').format(n);

/**
 * Bo'lib to'lashda kassir summani KO'RGAN oni bilan server yakunni YOZGAN oni
 * orasida stol taymeri ishlab turadi (pul sanash, terminal javobi, tarmoq).
 * Shu oynadagi farq eng yirik to'lov satriga singdiriladi — bu real kassa
 * xatti-harakati: qoldiq karta/naqd satriga tushadi. Oynadan kattasi RAD
 * ETILADI: demak kassir juda eskirgan summani ko'rib turibdi.
 *
 * DIQQAT: singdirish faqat BIR TOMONLAMA — hisob o'sgan holat uchun. Kassir
 * hisobdan KO'PROQ summa kiritsa (ortiqcha to'lov) hech qachon qabul qilinmaydi.
 */
const PAYMENT_DRIFT_SECONDS = 900;

/**
 * YAXLITLASH: kassir ekranidagi yaxlit stol summasi (expectedTableAmount)
 * qabul qilinadigan oyna. "Yakunlash" bosilgan oni bilan server yozgan oni
 * orasidagi kechikish (chekni oxirgi tekshirish, tarmoq) — soniyalar; 2 daqiqa
 * sekin mobil tarmoqda ham yetarli, shu bilan birga soxta "eski" summa bilan
 * pul kamaytirishga yo'l qo'ymaydigan darajada qisqa.
 */
const ROUNDING_GRACE_SECONDS = 120;

/**
 * Kassir (KASSIR roli) admin ruxsatisiz bekor qila oladigan sessiya chegarasi.
 * Undan uzunroq yoki bar buyurtmasi bor sessiyani bekor qilish — pulni yo'q
 * qilish demakdir, shuning uchun admin/superadmin talab qilinadi.
 */
const CASHIER_CANCEL_MAX_SECONDS = 600;

/**
 * Oflayn hisob-kitobda olingan pul server hisobidan farq qilganda tuzatish
 * sababiga yoziladigan belgi — o'yinlar tarixida va hisobotda shu so'z bilan
 * qidiriladi (masalan, boshqa kassada qo'shilgan ichimlik to'lanmay qolgan).
 */
const OFFLINE_MISMATCH_REASON = 'Oflayn hisob-kitob farqi';

/**
 * To'lov turini tuzatish (o'yinlar tarixi): kassir faqat shu muddat ichida yakunlangan
 * va smenasi hali yopilmagan o'yinni tuzata oladi — kech topilgan xato admin orqali.
 */
const PAYMENT_EDIT_WINDOW_HOURS = 24;

/** To'lov usullarining doimiy tartibi (chek, audit va taqqoslash shu tartibda) */
const METHOD_ORDER: readonly PaymentMethod[] = [PaymentMethod.CASH, PaymentMethod.CARD, PaymentMethod.TRANSFER];

/** To'lov satrlarini usul bo'yicha jamlaydi; nol satrlar tashlanadi */
const mergePayments = (
  rows: ReadonlyArray<{ method: PaymentMethod; amount: number }>,
): Array<{ method: PaymentMethod; amount: number }> => {
  const sums = new Map<PaymentMethod, number>();
  for (const row of rows) sums.set(row.method, round2((sums.get(row.method) ?? 0) + Number(row.amount)));
  return METHOD_ORDER.filter((method) => (sums.get(method) ?? 0) > 0).map((method) => ({
    method,
    amount: sums.get(method) as number,
  }));
};

/** Sotuv/sessiya yozuvidagi usul — eng katta ulushli (teng bo'lsa METHOD_ORDER bo'yicha birinchisi) */
const dominantMethod = (rows: ReadonlyArray<{ method: PaymentMethod; amount: number }>): PaymentMethod =>
  rows.reduce((best, row) => (row.amount > best.amount ? row : best), rows[0]).method;

/** Segment bo'yicha hisoblangan bandning ko'rinishi (chek/receipt uchun) */
interface SegmentBillingItem {
  id: number;
  tableId: number;
  pricePerHour: number;
  startedAt: Date;
  endedAt: Date | null;
  pausedMs: number;
  billedSeconds: number;
  amount: number;
}

/**
 * SEKUNDLIK HISOB MODELI (v2):
 *  - Faol soniyalar: activeSeconds = floor(activeMs / 1000),
 *    activeMs = (tugash - boshlanish) - totalPausedMs - joriy tugallanmagan pauza.
 *  - Narx: round2(pricePerHour * soniyalar / 3600). durationMinutes = ceil(soniyalar / 60)
 *    faqat KO'RSATISH uchun saqlanadi, hisob har doim soniyalarda.
 *  - Segmentlar (session_segments): devor-soat oraliqlar [startedAt, endedAt ?? sessiya tugashi].
 *    Pauzalar sessiyada global, lekin resume() pauza davomiyligini JORIY ochiq segmentning
 *    pausedMs ustuniga ham qo'shadi. Pauzada transfer TAQIQLANGAN, shuning uchun bitta pauza
 *    hech qachon segment chegarasidan oshmaydi. Segment hisobi:
 *      billedSeconds = floor((min(endedAt ?? now, sessiyaTugashi) - startedAt - pausedMs) / 1000)
 *    Jami stol summasi = segmentlar summalarining yig'indisi (har biri round2).
 *  - Segmentlarsiz eski sessiyalar (v2 dan avval boshlangan) session.pricePerHour muhri
 *    bo'yicha sekundlik hisobda yakunlanadi (legacy yo'l).
 *
 * QULFLASH TARTIBI (deadlock oldini olish): sessiya -> stollar (id o'sish tartibida)
 * -> buyurtmalar; mahsulotlar id o'sish tartibida. start() faqat stolni qulflaydi.
 */
@Injectable()
export class SessionsService {
  private readonly logger = new Logger(SessionsService.name);
  /** Fon tekshiruvi bir vaqtda faqat bitta ishlasin (sekin baza — ustma-ust tushmasin) */
  private timeUpSweepRunning = false;

  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(Session) private readonly sessionRepo: Repository<Session>,
    @InjectRepository(SessionSegment)
    private readonly segmentRepo: Repository<SessionSegment>,
    // Global AuditModule ro'yxatdan o'tmagan bo'lsa ham servis ishga tushaveradi
    @Optional() private readonly auditService?: AuditService,
    // Chiroq moduli ixtiyoriy: ulanmagan bo'lsa sessiya oqimi aynan avvalgidek ishlaydi
    @Optional() private readonly lights?: LightsService,
    // O'yin videosi (kameralar) ham ixtiyoriy: xatosi yoki yo'qligi o'yin oqimiga ta'sir qilmaydi
    @Optional() private readonly cameras?: CamerasService,
  ) {}

  async findAll(clubId: number, query: ListSessionsQueryDto) {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, 100);

    // Ro'yxatda segments/payments YUKLANMAYDI (N+1 oldini olish) — faqat detalda
    const qb = this.sessionRepo
      .createQueryBuilder('session')
      .leftJoinAndSelect('session.table', 'table')
      .leftJoinAndSelect('session.user', 'user')
      .where('session.clubId = :clubId', { clubId });

    if (query.status) {
      qb.andWhere('session.status = :status', { status: query.status });
    } else {
      qb.andWhere('session.status != :cancelled', { cancelled: SessionStatus.CANCELLED });
    }
    if (query.tableId) qb.andWhere('session.tableId = :tableId', { tableId: query.tableId });
    if (query.search) {
      // Telefonlar KANONIK ko'rinishda saqlanadi ('+998901234567'), lekin kassir
      // ularni odam yozadigan shaklda ('+998 90 123 45 67', '90-123-45-67')
      // qidiradi — shuning uchun raqamlar bo'yicha ham solishtiramiz
      const digits = query.search.replace(/\D/g, '');
      qb.andWhere(
        new Brackets((b) => {
          b.where('session.customerName ILIKE :search', { search: `%${query.search}%` }).orWhere(
            'session.customerPhone ILIKE :search',
            { search: `%${query.search}%` },
          );
          if (digits) {
            b.orWhere('session.customerPhone ILIKE :digits', { digits: `%${digits}%` });
          }
        }),
      );
    }
    // Sana filtri KLUB mintaqasida va YARIM OCHIQ oraliqda (hisobotlar/xarajatlar
    // bilan bir xil ta'rif): avval 'YYYY-MM-DD' UTC yarim tun deb o'qilib, 'to'
    // esa yopiq (<=) edi — shu sababli ?from=X&to=X bo'sh ro'yxat qaytarardi.
    if (query.from || query.to) {
      const tz = await clubTimezone(this.dataSource, clubId);
      // 'YYYY-MM-DD' — klub mintaqasidagi yarim tun; to'liq ISO o'zgarishsiz o'tadi
      const parseBound = (value: string, endExclusive = false): Date => {
        const raw = value.trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
          const { year, month, day } = parseDateParts(raw);
          return zonedMidnight(tz, year, month, endExclusive ? day + 1 : day);
        }
        const date = new Date(raw);
        if (Number.isNaN(date.getTime())) {
          throw new BadRequestException({ key: 'reports.invalidRange' });
        }
        return date;
      };
      if (query.from) {
        qb.andWhere('session.startTime >= :from', { from: parseBound(query.from) });
      }
      if (query.to) {
        qb.andWhere('session.startTime < :to', { to: parseBound(query.to, true) });
      }
    }

    const [rows, total] = await qb
      .orderBy('session.createdAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    return {
      data: rows,
      pagination: { total, page, limit, pages: Math.ceil(total / limit) },
    };
  }

  async findOne(clubId: number, id: number) {
    const session = await this.sessionRepo.findOne({
      where: { id, clubId },
      relations: {
        table: true,
        user: true,
        orders: { items: { product: true } },
        sale: true,
        segments: { table: true },
        payments: true,
      },
      order: { segments: { startedAt: 'ASC', id: 'ASC' } },
    });
    if (!session) throw new NotFoundException({ key: 'sessions.notFound' });
    // Yopilgan smenadagi o'yin: to'lov turini faqat admin tuzatadi (o'yinlar tarixi buni oldindan ko'rsatadi)
    const closedShiftId =
      session.status === SessionStatus.COMPLETED && session.endTime
        ? await this.closedShiftAt(this.dataSource.manager, clubId, new Date(session.endTime))
        : null;
    // serverNow — mijoz soat siljishini (clock offset) hisoblashi uchun
    return { ...session, closedShiftId, serverNow: new Date().toISOString() };
  }

  /**
   * Shu paytdagi pulni o'z ichiga olgan YOPILGAN smena (bo'lsa). Smena hisobi o'yin
   * pulini sessiya yakuni (endTime) bo'yicha oladi — [openedAt, closedAt) oralig'i.
   */
  private async closedShiftAt(manager: EntityManager, clubId: number, at: Date): Promise<number | null> {
    const rows = (await manager.query(
      `SELECT id FROM cash_shifts
        WHERE "clubId" = $1 AND "closedAt" IS NOT NULL AND "openedAt" <= $2 AND "closedAt" > $2
        ORDER BY id DESC
        LIMIT 1`,
      [clubId, at],
    )) as Array<{ id: number }>;
    return rows[0]?.id ?? null;
  }

  /**
   * Chek oldindan ko'rish (checkout modal): sessiyani YAKUNLAMASDAN joriy
   * sekundlik summalarni qaytaradi. Yakunlangan sessiya uchun saqlangan qiymatlar.
   */
  async receipt(clubId: number, id: number) {
    const session = await this.sessionRepo.findOne({
      where: { id, clubId },
      relations: { table: true },
    });
    if (!session) throw new NotFoundException({ key: 'sessions.notFound' });

    const segments = await this.segmentRepo.find({
      where: { sessionId: id },
      order: { startedAt: 'ASC', id: 'ASC' },
    });

    const now = new Date();
    // Kassa oynasida "Bar summasi" ostida nima olingani ko'rinsin
    const barItems = await this.receiptBarItems(clubId, id);

    if (session.status === SessionStatus.COMPLETED || session.status === SessionStatus.CANCELLED) {
      return {
        serverNow: now.toISOString(),
        sessionId: session.id,
        status: session.status,
        live: false,
        startTime: session.startTime,
        endTime: session.endTime,
        // O'yin vaqti tugagani uchun avtomatik to'xtagan bo'lsa — qachon
        timeUpAt: session.expiredAt,
        durationSeconds: session.durationSeconds,
        durationMinutes: session.durationMinutes,
        totalPausedMs: session.totalPausedMs,
        tableAmount: session.tableAmount,
        // Yaxlitlash: kassaga yozilgan summa + aniq sekundlik summa va farq
        roundingStep: normalizeRoundingStep(session.roundingStep),
        tableRounding: session.tableRounding,
        tableAmountExact: round2(session.tableAmount - session.tableRounding),
        barAmount: session.barAmount,
        barItems,
        adjustmentAmount: session.adjustmentAmount,
        adjustmentReason: session.adjustmentReason,
        totalAmount: session.totalAmount,
        segments,
      };
    }

    // VAQTI TUGAGAN O'YIN: hisob tugash paytida muzlagan. Fon tekshiruvi holatni hali
    // bazaga yozmagan bo'lsa ham (2 soniyagacha) chek aynan shu paytdagi summani beradi —
    // kassa oynasi bilan server yakuni bir so'mga ham farq qilmasin
    let status = session.status;
    let pausedAt = session.pausedAt;
    let timeUpAt: Date | null = session.status === SessionStatus.PAUSED ? session.expiredAt : null;
    if (
      status === SessionStatus.ACTIVE &&
      session.planEndsAt &&
      new Date(session.planEndsAt).getTime() <= now.getTime()
    ) {
      status = SessionStatus.PAUSED;
      pausedAt = session.planEndsAt;
      timeUpAt = session.planEndsAt;
    }

    // Joriy tugallanmagan pauza (pauzada turgan bo'lsa)
    const currentPauseMs =
      status === SessionStatus.PAUSED && pausedAt
        ? Math.max(0, now.getTime() - new Date(pausedAt).getTime())
        : 0;
    const totalPausedMs = session.totalPausedMs + currentPauseMs;
    const activeMs = Math.max(
      0,
      now.getTime() - new Date(session.startTime).getTime() - totalPausedMs,
    );
    const durationSeconds = Math.floor(activeMs / 1000);

    let tableAmount: number;
    let segmentItems: SegmentBillingItem[] | null = null;
    let currentPricePerHour: number;
    if (segments.length > 0) {
      const billing = this.billSegments(segments, now, currentPauseMs);
      tableAmount = billing.tableAmount;
      segmentItems = billing.items;
      const openSegment = segments.find((s) => !s.endedAt);
      currentPricePerHour = openSegment?.pricePerHour ?? segments[segments.length - 1].pricePerHour;
    } else {
      // Legacy: segmentlarsiz sessiya — muhrlangan narxda sekundlik hisob
      currentPricePerHour = session.pricePerHour ?? session.table?.pricePerHour ?? 0;
      tableAmount = round2((currentPricePerHour * durationSeconds) / 3600);
    }

    // barAmount buyurtmalar modulida jonli yangilanadi (sessiya qulfi ostida)
    const barAmount = round2(session.barAmount);

    // Yaxlitlash (o'yinga muhrlangan qadam) — kassa oynasi bilan bir xil qiymat
    const roundingStep = normalizeRoundingStep(session.roundingStep);
    const settled = settleTableRounding(tableAmount, roundingStep);

    return {
      serverNow: now.toISOString(),
      sessionId: session.id,
      status,
      live: true,
      startTime: session.startTime,
      pausedAt,
      totalPausedMs,
      // Faol o'yin cheklovi tugaydigan payt — kassa oynasi summani AYNAN shu paytda muzlatadi
      planEndsAt: status === SessionStatus.ACTIVE ? session.planEndsAt : null,
      // O'yin cheklov tugagani uchun to'xtagan payt (to'lanmagan, hisob-kitob kutilmoqda)
      timeUpAt,
      durationSeconds,
      durationMinutes: Math.ceil(durationSeconds / 60),
      pricePerHour: currentPricePerHour,
      tableAmount: settled.amount,
      roundingStep,
      tableRounding: settled.rounding,
      tableAmountExact: tableAmount,
      barAmount,
      barItems,
      grossAmount: round2(settled.amount + barAmount),
      segments: segmentItems ?? segments,
    };
  }

  /**
   * O'yinning bar pozitsiyalari — bekor qilinmagan buyurtmalardan, mahsulot bo'yicha
   * jamlangan (birinchi qo'shilgan tartibda). Mahsulot turli narxda qo'shilgan bo'lsa
   * birlik narxi `null` (faqat jami ko'rsatiladi). Mahsulot o'chirilgan bo'lsa nomi null.
   */
  private async receiptBarItems(clubId: number, sessionId: number): Promise<
    Array<{ productId: number; name: string | null; quantity: number; price: number | null; subtotal: number }>
  > {
    const rows = (await this.dataSource.query(
      `SELECT oi."productId", MIN(p.name) AS name,
              SUM(oi.quantity)::int AS quantity,
              CASE WHEN MIN(oi.price) = MAX(oi.price) THEN MIN(oi.price)::float END AS price,
              SUM(oi.subtotal)::float AS subtotal
         FROM order_items oi
         JOIN orders o ON o.id = oi."orderId"
         LEFT JOIN products p ON p.id = oi."productId"
        WHERE o."clubId" = $1 AND o."sessionId" = $2 AND o.status <> 'cancelled'
        GROUP BY oi."productId"
        ORDER BY MIN(oi.id)`,
      [clubId, sessionId],
    )) as Array<{ productId: number; name: string | null; quantity: number; price: number | null; subtotal: number }>;
    return rows.map((row) => ({ ...row, subtotal: round2(row.subtotal) }));
  }

  /**
   * Yangi o'yin boshlash. Stol band bo'lsa — RAD ETILADI (avvalgi
   * "eski sessiyani naqd to'landi deb yopish" xatti-harakati olib tashlandi:
   * u yig'ilmagan pulni kassaga yozar va rol nazoratini chetlab o'tardi).
   * Poyga holatlaridan stol qatori qulfi + DB partial unique indeks himoya qiladi.
   *
   * Oflayn vaqt muhri (`offlineAt`) barcha amallarda bitta qoida bilan
   * chegaralanadi — common/time/offline-at.ts: clampOfflineAt.
   */
  async start(clubId: number, user: User, dto: StartSessionDto) {
    const result = await this.dataSource.transaction(async (manager) => {
      const table = await manager.findOne(Table, {
        where: { id: dto.tableId, clubId, isActive: true },
        lock: { mode: 'pessimistic_write' },
      });
      if (!table) throw new NotFoundException({ key: 'tables.notFound' });

      const existing = await manager.findOne(Session, {
        where: {
          tableId: table.id,
          status: In([SessionStatus.ACTIVE, SessionStatus.PAUSED]),
        },
      });
      if (existing) throw new BadRequestException({ key: 'sessions.tableBusy' });

      // O'YIN VAQTI CHEKLOVI: belgilangan vaqt YOKI summa limiti (ikkalasi emas).
      // Oflayn navbatdan kelgan o'yin (offlineAt bor) shu tekshiruvlar tufayli
      // HECH QACHON rad etilmaydi: mijoz allaqachon o'ynab bo'lgan, rad javobi
      // butun o'yinni yo'qotardi. Yaroqsiz limit shunchaki qo'yilmaydi — u
      // ogohlantirish chegarasi xolos, pul hisobiga ta'sir qilmaydi.
      const queuedOffline = dto.offlineAt !== undefined;
      let plannedMinutes = dto.plannedMinutes ?? null;
      let limitAmount = dto.limitAmount != null ? round2(dto.limitAmount) : null;
      if (plannedMinutes !== null && limitAmount !== null) {
        if (!queuedOffline) throw new BadRequestException({ key: 'sessions.planOrLimit' });
        limitAmount = null;
      }
      if (limitAmount !== null) {
        const problem = this.limitProblem(limitAmount, table.pricePerHour);
        if (problem && !queuedOffline) throw problem;
        if (problem) limitAmount = null;
      }

      // Telefon KANONIK ko'rinishda saqlanadi (customers bilan bir xil kalit) —
      // aks holda mijoz profili sessiyani/qarzni topa olmaydi
      const customerName = dto.customerName?.trim() || null;
      const customerPhone = normalizePhone(dto.customerPhone);

      // YAXLITLASH qadami o'yinga muhrlanadi (klub sozlamasidan): barcha
      // kassalar jonli summani shu bilan ko'rsatadi, yakun ham shu bilan.
      // Sozlama qatori hali yaratilmagan klubda — 0 (aniq summa)
      const clubSettings = await manager.findOne(Settings, {
        where: { clubId },
        select: { id: true, tableRoundingStep: true },
      });
      const roundingStep = normalizeRoundingStep(clubSettings?.tableRoundingStep);

      // OFLAYN: o'yin internetsiz boshlangan bo'lsa HAQIQIY boshlanish vaqti
      // klientdan keladi (chegaralangan — clampOfflineAt izohiga qarang).
      // Bo'lmasa avvalgidek server vaqti ishlatiladi.
      const [startTime, startClamped] = clampOfflineAt(dto.offlineAt);
      // Kesilgan qiymat — kutilmagan holat (klient soati juda noto'g'ri yoki
      // navbat 24 soatdan ko'p kutgan). Pulga ta'sir qilgani uchun iz qoldiramiz.
      if (startClamped) {
        this.auditService?.log({
          action: 'session.offline_time_clamped',
          clubId,
          userId: user.id,
          actorRole: user.role,
          entity: 'session',
          entityId: 0,
          meta: { requested: dto.offlineAt ?? null, applied: startTime.toISOString() },
        });
      }

      const session = await manager.save(Session, {
        clubId,
        tableId: table.id,
        userId: user.id,
        customerName,
        customerPhone,
        startTime,
        status: SessionStatus.ACTIVE,
        totalPausedMs: 0,
        // Narx muhrlanadi: keyin stol narxi o'zgarsa ham hisob shu narxda
        pricePerHour: table.pricePerHour,
        notes: dto.notes ?? null,
        plannedMinutes,
        limitAmount,
        roundingStep,
      });

      // Birinchi segment: hisob segmentlar bo'yicha yuritiladi (transfer tarixi)
      await manager.save(SessionSegment, {
        sessionId: session.id,
        tableId: table.id,
        pricePerHour: table.pricePerHour,
        startedAt: session.startTime,
        endedAt: null,
        pausedMs: 0,
      });

      // Cheklovli o'yin ("30 daqiqaga", "50 000 so'mga"): AYNAN tugash payti. Oflayn
      // boshlangan va kech kelgan o'yinning vaqti allaqachon tugagan bo'lsa — o'sha
      // paytda to'xtagan holda yoziladi (kassada ham shunday to'xtagan edi)
      await this.refreshPlanEnd(manager, session, startTime);

      // DIQQAT: bu yerda BO'SH buyurtma YARATILMAYDI. Avval har sessiyaga
      // 0 so'mlik OPEN buyurtma yozilardi — u bar statistikasini shishirar,
      // buyurtmalar ro'yxatini axlat qatorlar bilan to'ldirar va orders.createdAt
      // ni "sessiya boshlanishi"ga bog'lab hisobotlarni chalg'itardi.
      // orders.create() kerak bo'lganda ochiq buyurtmani o'zi yaratadi.

      // Ro'yxatdagi mijozga bog'lash (telefon bo'yicha) — statistika uchun
      const linked = await this.linkCustomer(manager, clubId, customerName, customerPhone);
      if (linked) await manager.update(Session, session.id, { customerId: linked });

      await manager.update(Table, table.id, { status: TableStatus.BUSY });

      const fresh = await manager.findOne(Session, {
        where: { id: session.id },
        relations: { table: true },
      });
      return { ...fresh!, serverNow: new Date().toISOString() };
    });

    // Chiroq — fire-and-forget; xato sessiyani buzmaydi
    void this.lights?.onSessionChanged(clubId, result.tableId).catch(() => undefined);
    void this.cameras?.onSessionChanged(clubId, result.id);
    return result;
  }

  async pause(clubId: number, id: number, dto: OfflineAtDto = {}) {
    const offline = dto.offlineAt !== undefined;
    const result = await this.dataSource.transaction(async (manager) => {
      const session = await this.lockSession(manager, clubId, id);
      // OFLAYN: pauza internetsiz bosilgan bo'lsa HAQIQIY vaqti klientdan
      // keladi. Aks holda navbat yuborilgan payt yozilib, oflayn o'tgan pauza
      // vaqti mijozga hisoblanib ketardi. Quyi chegara — sessiya boshlanishi.
      const [pausedAt] = clampOfflineAt(dto.offlineAt, session.startTime);
      await this.settleTimeUp(manager, session, pausedAt);
      if (this.isTimeUp(session)) {
        // O'yin vaqti tugagani uchun allaqachon to'xtagan. Oflayn navbatdagi takroriy
        // pauza — zararsiz (o'yin baribir to'xtagan): navbat to'xtab qolmasin
        if (!offline) throw new BadRequestException({ key: 'sessions.timeUp' });
      } else {
        if (session.status !== SessionStatus.ACTIVE) {
          throw new BadRequestException({ key: 'sessions.onlyActivePausable' });
        }
        // Pauzada cheklov tugash payti yo'q — davom ettirilganda qayta hisoblanadi
        await manager.update(Session, id, {
          status: SessionStatus.PAUSED,
          pausedAt,
          planEndsAt: null,
        });
      }
      const fresh = await manager.findOne(Session, { where: { id }, relations: { table: true } });
      return { ...fresh!, serverNow: new Date().toISOString() };
    });

    // Chiroq — fire-and-forget; xato sessiyani buzmaydi
    void this.lights?.onSessionChanged(clubId, result.tableId).catch(() => undefined);
    return result;
  }

  /**
   * Summa limiti shu narxda yaroqlimi. Yaroqsiz bo'lsa — foydalanuvchiga
   * tushunarli (chegara summasi ko'rsatilgan) xato qaytadi, yaroqli bo'lsa null.
   */
  private limitProblem(limitAmount: number, pricePerHour: number): BadRequestException | null {
    const problem = checkLimitAmount(limitAmount, pricePerHour);
    if (!problem) return null;
    if (problem.key === 'sessions.limitTooSmall') {
      return new BadRequestException({
        key: problem.key,
        // Butun so'mgacha YUQORIGA: ko'rsatilgan summani kiritgan kassir o'tadi
        args: { min: formatAmount(Math.ceil(problem.min)), minutes: LIMIT_MIN_MINUTES },
      });
    }
    if (problem.key === 'sessions.limitTooLarge') {
      return new BadRequestException({
        key: problem.key,
        args: { max: formatAmount(Math.floor(problem.max)), hours: LIMIT_MAX_MINUTES / 60 },
      });
    }
    return new BadRequestException({ key: problem.key });
  }

  /**
   * O'yin vaqti cheklovini o'zgartirish: belgilangan vaqt ("+30 daqiqa"),
   * summa limiti yoki cheklovni olib tashlash (UpdatePlanDto izohiga qarang).
   * Cheklov tugagan onda o'yin avtomatik to'xtaydi (session-plan.ts).
   *
   * VAQTI TUGAGAN o'yinda bu — UZAYTIRISH: o'yin amal paytidan davom etadi (chiroq
   * yonadi), tugashdan beri o'tgan kutish hisoblanmaydi (pauza kabi). Cheklov olib
   * tashlansa o'yin cheklovsiz davom etadi.
   *
   * OFLAYN (`offlineAt` bor): kassir qiymatni internetsiz paytda kiritgan va
   * narxga bog'liq tekshiruvlar (5 daqiqa / 24 soat, bepul stol) o'sha payt
   * kassir ekranidagi narx bo'yicha bajarilgan. Server ularni qayta RAD
   * ETMAYDI va qiymatni o'zgartirmaydi: narx farqi faqat boshqa kassada
   * parallel ko'chirishdan chiqadi, rad javobi esa navbatda shu o'yinning
   * keyingi (pulli) amallarini — masalan hisob-kitobni — to'xtatib qo'yardi.
   * Limit pulga ta'sir qilmaydi, shuning uchun kassir kiritgani aynan yoziladi.
   * Shakl tekshiruvi (musbat summa, vaqt yoki limit — bittasi) o'z kuchida.
   */
  async updatePlan(clubId: number, id: number, dto: UpdatePlanDto) {
    const offline = dto.offlineAt !== undefined;
    const result = await this.dataSource.transaction(async (manager) => {
      const session = await this.lockSession(manager, clubId, id);
      if (session.status !== SessionStatus.ACTIVE && session.status !== SessionStatus.PAUSED) {
        throw new BadRequestException({ key: 'sessions.alreadyEnded' });
      }
      if (dto.plannedMinutes != null && dto.limitAmount != null) {
        throw new BadRequestException({ key: 'sessions.planOrLimit' });
      }
      // Amal payti (oflayn — kassada bosilgan payt): cheklov holati shu paytga moslanadi
      const [at] = clampOfflineAt(dto.offlineAt, session.startTime);
      await this.settleTimeUp(manager, session, at);

      let limitAmount: number | null = null;
      if (dto.limitAmount != null) {
        limitAmount = round2(dto.limitAmount);
      }
      if (limitAmount !== null && !offline) {
        // JORIY narx: ochiq segment (transferdan keyin — yangi stol narxi);
        // segmentlarsiz eski sessiyada muhrlangan narx, u ham bo'lmasa stol narxi
        const openSegment = await manager.findOne(SessionSegment, {
          where: { sessionId: id, endedAt: IsNull() },
        });
        let pricePerHour = openSegment?.pricePerHour ?? session.pricePerHour;
        if (pricePerHour == null) {
          const table = await manager.findOne(Table, { where: { id: session.tableId } });
          pricePerHour = table?.pricePerHour ?? 0;
        }
        const problem = this.limitProblem(limitAmount, pricePerHour);
        if (problem) throw problem;
      }

      // VAQTI TUGAGAN o'yin uzaytirildi (yoki cheklov olib tashlandi): o'yin AMAL
      // paytidan davom etadi. Tugashdan beri o'tgan kutish — pauza kabi hisoblanmaydi
      // (resume() bilan bir xil: sessiyaga ham, joriy ochiq segmentga ham yoziladi)
      if (this.isTimeUp(session) && session.pausedAt) {
        const resumedAt = new Date(Math.max(at.getTime(), new Date(session.pausedAt).getTime()));
        const waitedMs = resumedAt.getTime() - new Date(session.pausedAt).getTime();
        const patch = {
          status: SessionStatus.ACTIVE,
          pausedAt: null,
          expiredAt: null,
          totalPausedMs: session.totalPausedMs + waitedMs,
        };
        await manager.update(Session, id, patch);
        await manager.increment(SessionSegment, { sessionId: id, endedAt: IsNull() }, 'pausedMs', waitedMs);
        Object.assign(session, patch);
      }

      // Ikkalasi bir-birini istisno qiladi: biri qo'yilsa ikkinchisi tozalanadi
      const plan = {
        plannedMinutes: limitAmount !== null ? null : (dto.plannedMinutes ?? null),
        limitAmount,
      };
      await manager.update(Session, id, plan);
      Object.assign(session, plan);
      // Yangi cheklovning AYNAN tugash payti (pauzadagi o'yinda — davom ettirilganda)
      await this.refreshPlanEnd(manager, session, at);
      const fresh = await manager.findOne(Session, { where: { id }, relations: { table: true } });
      return { ...fresh!, serverNow: new Date().toISOString() };
    });

    // Chiroq: uzaytirilgan o'yinda yana yonadi, yangi tugash payti chiroq markaziga yetadi
    void this.lights?.onSessionChanged(clubId, result.tableId).catch(() => undefined);
    return result;
  }

  async resume(clubId: number, id: number, dto: OfflineAtDto = {}) {
    const offline = dto.offlineAt !== undefined;
    const result = await this.dataSource.transaction(async (manager) => {
      const session = await this.lockSession(manager, clubId, id);
      const [requestedAt] = clampOfflineAt(dto.offlineAt, session.startTime);
      await this.settleTimeUp(manager, session, requestedAt);
      if (this.isTimeUp(session)) {
        // Vaqti tugagan o'yin oddiy "davom ettirish" bilan qaytmaydi — cheklov baribir
        // tugagan. Uzaytirish (updatePlan) yoki hisob-kitob kerak. Oflayn navbatdagi
        // takror esa zararsiz: o'yin to'xtagan holda qoladi, navbat to'xtab qolmaydi
        if (!offline) throw new BadRequestException({ key: 'sessions.timeUp' });
        const fresh = await manager.findOne(Session, { where: { id }, relations: { table: true } });
        return { ...fresh!, serverNow: new Date().toISOString() };
      }
      if (session.status !== SessionStatus.PAUSED || !session.pausedAt) {
        throw new BadRequestException({ key: 'sessions.notPaused' });
      }
      // OFLAYN: davom ettirish vaqti ham klientdan kelishi mumkin — aks holda
      // pauza navbat yuborilgunicha davom etgan hisoblanib, mijozdan KAM pul
      // olinardi. Quyi chegara — pauza boshlangan payt (manfiy davomiylik yo'q).
      const [resumedAt] = clampOfflineAt(dto.offlineAt, session.pausedAt);
      const pausedDuration = Math.max(
        0,
        resumedAt.getTime() - new Date(session.pausedAt).getTime(),
      );
      const patch = {
        status: SessionStatus.ACTIVE,
        pausedAt: null,
        totalPausedMs: session.totalPausedMs + pausedDuration,
      };
      await manager.update(Session, id, patch);
      // Pauza JORIY ochiq segmentga ham yoziladi — segment hisobi to'g'ri bo'lishi uchun
      // (sessiya qatori qulfi ostidamiz, parallel resume bo'lishi mumkin emas)
      await manager.increment(
        SessionSegment,
        { sessionId: id, endedAt: IsNull() },
        'pausedMs',
        pausedDuration,
      );
      Object.assign(session, patch);
      // Cheklovli o'yin: pauza qancha davom etgan bo'lsa, tugash payti shuncha suriladi
      await this.refreshPlanEnd(manager, session, resumedAt);
      const fresh = await manager.findOne(Session, { where: { id }, relations: { table: true } });
      return { ...fresh!, serverNow: new Date().toISOString() };
    });

    // Chiroq — fire-and-forget; xato sessiyani buzmaydi
    void this.lights?.onSessionChanged(clubId, result.tableId).catch(() => undefined);
    return result;
  }

  /**
   * Sessiyani boshqa stolga ko'chirish (transfer). Faqat FAOL sessiya uchun;
   * pauzada taqiqlanadi (pauza segment chegarasidan oshmasligi invarianti).
   * Tranzaksiya ichida: sessiya qulfi -> ikkala stol id O'SISH TARTIBIDA qulflanadi
   * (parallel transferlar deadlock bo'lmasligi uchun). Joriy segment yopiladi,
   * yangi stolning JORIY narxida yangi segment ochiladi.
   *
   * OFLAYN (`offlineAt` bor) — ko'chirish internetsiz paytda bosilgan:
   *  - segment AYNAN o'sha paytda bo'linadi: natija o'sha paytda bajarilgan
   *    onlayn ko'chirish bilan bir xil (eski stol narxi — o'sha paytgacha,
   *    yangi stol narxi — o'sha paytdan). Vaqt clampOfflineAt bilan
   *    chegaralanadi; quyi chegara — sessiya va joriy (ochiq) segment boshlanishi;
   *  - `fromTableId` mos kelmasa (o'yin oraliqda boshqa kassada ko'chirilgan)
   *    RAD ETILADI — eskirgan ko'chirish vaqtni noto'g'ri stol narxida bo'lardi;
   *  - sessiya hozir pauzada bo'lsa: pauza ko'chirish paytidan KEYIN boshlangan
   *    bo'lsagina qabul qilinadi (u to'liq yangi segmentga tegishli — invariant
   *    buzilmaydi), aks holda onlayn kabi rad etiladi.
   * Rad javoblari 400 — navbat ularni vaqtinchalik deb qayta urmaydi, kassirga
   * darhol "xato" bo'lib ko'rinadi.
   */
  async transfer(clubId: number, id: number, dto: TransferSessionDto, user?: User) {
    const offline = dto.offlineAt !== undefined;
    const { data: result, offlineApplied } = await this.dataSource.transaction(async (manager) => {
      const session = await this.lockSession(manager, clubId, id);
      // Cheklov holati ko'chirish PAYTIGA moslanadi (oflayn — kassada bosilgan payt)
      const [requestedAt] = clampOfflineAt(dto.offlineAt, session.startTime);
      await this.settleTimeUp(manager, session, requestedAt);
      // Vaqti tugagan (to'xtagan) o'yinni ko'chirib bo'lmaydi — avval uzaytirish kerak
      if (this.isTimeUp(session)) {
        throw new BadRequestException({ key: 'sessions.timeUp' });
      }
      if (!offline && session.status === SessionStatus.PAUSED) {
        throw new BadRequestException({ key: 'sessions.transferWhilePaused' });
      }
      if (session.status !== SessionStatus.ACTIVE && session.status !== SessionStatus.PAUSED) {
        throw new BadRequestException({ key: 'sessions.alreadyEnded' });
      }
      if (dto.fromTableId !== undefined && dto.fromTableId !== session.tableId) {
        throw new BadRequestException({ key: 'sessions.transferConflict' });
      }
      if (dto.tableId === session.tableId) {
        throw new BadRequestException({ key: 'sessions.transferSameTable' });
      }

      // Ikkala stolni id o'sish tartibida qulflaymiz (deadlock oldini olish)
      const lockedTables = new Map<number, Table>();
      const tableIds = [session.tableId, dto.tableId].sort((a, b) => a - b);
      for (const tableId of tableIds) {
        const table = await manager.findOne(Table, {
          where: { id: tableId, clubId },
          lock: { mode: 'pessimistic_write' },
        });
        if (table) lockedTables.set(tableId, table);
      }
      const oldTable = lockedTables.get(session.tableId);
      const newTable = lockedTables.get(dto.tableId);
      if (!newTable || !newTable.isActive) {
        throw new NotFoundException({ key: 'tables.notFound' });
      }

      // Yangi stol band bo'lmasligi kerak (holat + faol sessiya tekshiruvi)
      const busySession = await manager.findOne(Session, {
        where: {
          tableId: newTable.id,
          status: In([SessionStatus.ACTIVE, SessionStatus.PAUSED]),
        },
      });
      if (busySession || newTable.status === TableStatus.BUSY) {
        throw new BadRequestException({ key: 'sessions.tableBusy' });
      }

      const openSegment = await manager.findOne(SessionSegment, {
        where: { sessionId: session.id, endedAt: IsNull() },
      });

      // Bo'linish payti: onlayn — hozir; oflayn — kassada bosilgan payt
      // (joriy segment boshlanishidan oldin bo'la olmaydi)
      let at = new Date();
      let offlineApplied: { at: Date; clamped: boolean; fromTableId: number } | null = null;
      if (offline) {
        const floorMs = Math.max(
          new Date(session.startTime).getTime(),
          openSegment ? new Date(openSegment.startedAt).getTime() : 0,
        );
        const [offlineAt, clamped] = clampOfflineAt(dto.offlineAt, new Date(floorMs));
        at = offlineAt;
        offlineApplied = { at, clamped, fromTableId: session.tableId };
      }
      if (session.status === SessionStatus.PAUSED) {
        // Faqat oflaynda shu yerga yetadi: pauza ko'chirishdan KEYIN boshlangan
        // bo'lsa u butunlay yangi segmentga tegishli (resume uni ochiq segmentga
        // qo'shadi). Ko'chirishdan oldin boshlangan pauza chegaradan oshardi.
        const pausedAtMs = session.pausedAt ? new Date(session.pausedAt).getTime() : NaN;
        if (!(pausedAtMs >= at.getTime())) {
          throw new BadRequestException({ key: 'sessions.transferWhilePaused' });
        }
      }

      // Joriy ochiq segmentni yopamiz; legacy sessiyada (segmentlarsiz)
      // birinchi segmentni retrospektiv yaratamiz — hisob uzluksiz qoladi
      if (openSegment) {
        await manager.update(SessionSegment, openSegment.id, { endedAt: at });
      } else {
        await manager.save(SessionSegment, {
          sessionId: session.id,
          tableId: session.tableId,
          pricePerHour: session.pricePerHour ?? oldTable?.pricePerHour ?? 0,
          startedAt: session.startTime,
          endedAt: at,
          // Shu paytgacha yig'ilgan pauzalar to'liq shu segmentga tegishli
          pausedMs: session.totalPausedMs,
        });
      }

      // Yangi segment — yangi stolning JORIY narxida
      await manager.save(SessionSegment, {
        sessionId: session.id,
        tableId: newTable.id,
        pricePerHour: newTable.pricePerHour,
        startedAt: at,
        endedAt: null,
        pausedMs: 0,
      });

      await manager.update(Table, session.tableId, { status: TableStatus.FREE });
      await manager.update(Table, newTable.id, { status: TableStatus.BUSY });

      await manager.update(Session, session.id, {
        tableId: newTable.id,
        // Ko'rsatish uchun joriy segment narxi; hisob baribir segmentlar bo'yicha
        pricePerHour: newTable.pricePerHour,
      });
      session.pricePerHour = newTable.pricePerHour;
      // Summa limiti: qolgan pul YANGI stol narxida vaqtga aylanadi — tugash payti
      // qayta hisoblanadi (belgilangan vaqtda o'zgarmaydi)
      await this.refreshPlanEnd(manager, session, at);

      // Ochiq buyurtma ham yangi stolga ko'chadi: aks holda ko'chirilgandan
      // keyin buyurtilgan ichimliklar buyurtmalar ro'yxatida va stol bo'yicha
      // bar hisobotida ESKI stol nomi bilan ko'rinardi
      await manager.update(
        Order,
        { sessionId: session.id, status: OrderStatus.OPEN },
        { tableId: newTable.id },
      );

      const fresh = await manager.findOne(Session, {
        where: { id: session.id },
        relations: { table: true, segments: true },
        order: { segments: { startedAt: 'ASC', id: 'ASC' } },
      });
      return { data: { ...fresh!, serverNow: new Date().toISOString() }, offlineApplied };
    });

    // Oflayn ko'chirish jurnalga: kechikib kelgan va o'tmish vaqtida bo'lingan
    // hisob (narx farqi pulga ta'sir qiladi) egaga izlanadigan bo'lsin
    if (offlineApplied) {
      this.auditService?.log({
        action: 'session.offline_transfer',
        clubId,
        userId: user?.id ?? null,
        actorRole: user?.role ?? null,
        entity: 'session',
        entityId: result.id,
        meta: {
          requested: dto.offlineAt ?? null,
          applied: offlineApplied.at.toISOString(),
          clamped: offlineApplied.clamped,
          fromTableId: offlineApplied.fromTableId,
          toTableId: result.tableId,
        },
      });
    }

    // Chiroq — fire-and-forget; xato sessiyani buzmaydi. Transferda IKKALA stol
    // moslashtiriladi: eskisi endigina yopilgan segmentdan olinadi (oxirgidan
    // oldingi segment), yangisi — result.tableId
    const segments = result.segments ?? [];
    const previousTableId = segments.length > 1 ? segments[segments.length - 2].tableId : null;
    if (previousTableId !== null && previousTableId !== result.tableId) {
      void this.lights?.onSessionChanged(clubId, previousTableId).catch(() => undefined);
    }
    void this.lights?.onSessionChanged(clubId, result.tableId).catch(() => undefined);
    void this.cameras?.onSessionChanged(clubId, id);
    return result;
  }

  /**
   * O'yinni yakunlash va hisob-kitob (SEKUNDLIK ANIQLIK).
   * - Stol summasi segmentlar bo'yicha; segmentlarsiz eski sessiyalar — legacy yo'l
   * - Yaxlitlash (sozlamada yoqilgan bo'lsa): stol summasi o'yinga muhrlangan
   *   qadamga yaxlitlanadi, farq tableRounding da saqlanadi
   * - Chegirma tekshiriladi (0 <= discount <= stol+bar)
   * - Qo'lda tuzatish (adjustment): totalAmount = max(0, jami - chegirma + tuzatish)
   * - Qarz: umumiy summadan oshmaydigan qilib chegaralanadi
   * - Bo'lib to'lash: payments yig'indisi = totalAmount - qarz (0.01 chidamlilik)
   * - Sale = HAQIQATDA hozir to'langan pul (tushum hisobotlari uchun)
   * - Kassir (userId) Sale va Debt yozuvlariga muhrlanadi
   */
  async end(clubId: number, user: User, id: number, dto: EndSessionDto) {
    // Qo'lda tuzatish FAQAT admin/superadmin uchun — kassir to'g'ridan-to'g'ri API
    // orqali summani nol qilib yoki oshirib yubora olmasligi kerak (UI ham shunday gate qiladi)
    if (dto.adjustment && user.role !== UserRole.ADMIN && user.role !== UserRole.SUPERADMIN) {
      throw new ForbiddenException({ key: 'sessions.adjustmentForbidden' });
    }
    /**
     * OFLAYN HISOB-KITOB (navbatdan kelgan, `offlineAt` bor): kassir internetsiz
     * paytda mijozdan pulni ALLAQACHON olgan. Shuning uchun:
     *  - yakunlash vaqti — o'sha "Yakunlash" bosilgan payt (chegaralangan);
     *  - bar yoki to'lov summasi server hisobidan farq qilsa RAD ETILMAYDI
     *    (rad etish olingan pulni "yo'q" qilmaydi, faqat navbatni to'xtatadi):
     *    haqiqatda olingan summa yoziladi, farq tuzatish sifatida muhrlanadi
     *    va audit jurnali + o'yinlar tarixida admin'ga ko'rinadi;
     *  - `payments` (bo'sh bo'lsa ham) — kassada HAQIQATDA olingan pul ro'yxati;
     *  - qarz FAQAT ro'yxatdagi mijozga (`customerId`) yoziladi va mijoz shu
     *    yerda QAYTA tekshiriladi: topilmasa amal 400 bilan rad etiladi —
     *    navbatda "xato" bo'lib ko'rinadi, jimgina yo'qolmaydi.
     * Onlayn oqim (offlineAt yo'q) avvalgidek: 409 va paymentsMismatch himoyasi.
     */
    const offline = dto.offlineAt !== undefined;
    const result = await this.dataSource.transaction(async (manager) => {
      const session = await this.lockSession(manager, clubId, id);
      if (session.status !== SessionStatus.ACTIVE && session.status !== SessionStatus.PAUSED) {
        throw new BadRequestException({ key: 'sessions.alreadyEnded' });
      }

      // VAQTI TUGAGAN O'YIN: hisob AYNAN tugash paytigacha — fon tekshiruvi hali yetmagan
      // bo'lsa ham, hisob-kitob tugashdan keyingi vaqtni hisoblamaydi. Oflayn yakun
      // tugashdan OLDIN bosilgan bo'lsa — o'sha paytgacha (to'xtash qaytariladi)
      const [requestedEnd] = offline
        ? clampOfflineAt(dto.offlineAt, session.startTime)
        : [new Date()];
      await this.settleTimeUp(manager, session, requestedEnd);

      const table = await manager.findOne(Table, {
        where: { id: session.tableId },
        lock: { mode: 'pessimistic_write' },
      });

      // Segmentlar vaqtdan OLDIN o'qiladi: oflayn yakunlash vaqti oxirgi segment
      // (transfer) boshlanishidan oldin bo'la olmaydi
      const segments = await manager.find(SessionSegment, {
        where: { sessionId: session.id },
        order: { startedAt: 'ASC', id: 'ASC' },
      });

      // Davomiylik: pauza vaqtlari ayiriladi (joriy tugallanmagan pauza ham)
      const floorMs = Math.max(
        new Date(session.startTime).getTime(),
        session.status === SessionStatus.PAUSED && session.pausedAt
          ? new Date(session.pausedAt).getTime()
          : 0,
        ...segments.map((s) => new Date(s.startedAt).getTime()),
      );
      // Onlayn: cheklov tekshirilgan AYNAN o'sha payt (oraliqda tugash o'tib ketmasin)
      const [endTime, endClamped] = offline
        ? clampOfflineAt(dto.offlineAt, new Date(floorMs))
        : [requestedEnd, false];
      const currentPauseMs =
        session.status === SessionStatus.PAUSED && session.pausedAt
          ? Math.max(0, endTime.getTime() - new Date(session.pausedAt).getTime())
          : 0;
      const totalPausedMs = session.totalPausedMs + currentPauseMs;
      const activeMs = Math.max(
        0,
        endTime.getTime() - new Date(session.startTime).getTime() - totalPausedMs,
      );
      // SEKUNDLIK hisob: floor(activeMs/1000); daqiqa faqat ko'rsatish uchun
      const durationSeconds = Math.floor(activeMs / 1000);
      const durationMinutes = Math.ceil(durationSeconds / 60);

      // Segmentlarni yopamiz va stol summasini segmentlar bo'yicha hisoblaymiz
      const openSegment = segments.find((s) => !s.endedAt);
      if (openSegment) {
        // Joriy pauza ochiq segmentga yoziladi (resume bo'lmagan, sessiya pauzada yakunlandi)
        openSegment.endedAt = endTime;
        openSegment.pausedMs += currentPauseMs;
        await manager.update(SessionSegment, openSegment.id, {
          endedAt: endTime,
          pausedMs: openSegment.pausedMs,
        });
      }

      let tableAmount: number;
      let segmentItems: SegmentBillingItem[] | null = null;
      if (segments.length > 0) {
        const billing = this.billSegments(segments, endTime);
        tableAmount = billing.tableAmount;
        segmentItems = billing.items;
      } else {
        // LEGACY: v2 dan avval boshlangan sessiya (segment yozuvlari yo'q) —
        // muhrlangan narxda sekundlik hisob
        const pricePerHour = session.pricePerHour ?? (table ? table.pricePerHour : 0);
        tableAmount = round2((pricePerHour * durationSeconds) / 3600);
      }

      /**
       * STOL SUMMASINI YAXLITLASH (Sozlamalar → Hisob-kitob). Qadam o'yinga
       * muhrlangan — kassa ekrani ham AYNAN shu qadam bilan ko'rsatgan.
       * Kassaga, qarzga va hisobotlarga yaxlit summa yoziladi; aniq sekundlik
       * summa yo'qolmaydi: tableRounding = yaxlit − aniq (chekda va tarixda).
       * Kassir ko'rgan yaxlit summa qisqa oynada qabul qilinadi
       * (common/money/table-rounding.ts: settleTableRounding izohi).
       */
      const roundingStep = normalizeRoundingStep(session.roundingStep);
      const tableAmountExact = tableAmount;
      const settledTable = settleTableRounding(
        tableAmountExact,
        roundingStep,
        dto.expectedTableAmount,
        (this.maxPricePerHour(segments, session) * ROUNDING_GRACE_SECONDS) / 3600,
      );
      tableAmount = settledTable.amount;
      const tableRounding = settledTable.rounding;

      // Ochiq buyurtmalarni yopamiz va bar summasini yig'amiz
      const openOrders = await manager.find(Order, {
        where: { sessionId: session.id, status: OrderStatus.OPEN },
        lock: { mode: 'pessimistic_write' },
      });
      let barAmount = 0;
      for (const order of openOrders) {
        barAmount += order.totalAmount;
        await manager.update(Order, order.id, { status: OrderStatus.CLOSED });
      }
      barAmount = round2(barAmount);

      // TO'LOV HIMOYASI: kassir ko'rgan bar summasi bilan server hisoblaganini
      // solishtiramiz. Kassa oynasi ochiq turganda ofitsiant boshqa terminaldan
      // ichimlik qo'shsa (yoki buyurtmani bekor qilsa), kassir ESKI summani
      // ko'rib turgan bo'ladi — jimgina noto'g'ri pul olinmasligi uchun 409
      // qaytaramiz, klient chekni yangilab, yangi summani qayta tasdiqlaydi.
      // Stol vaqti tekshirilmaydi: u har soniyada o'sadi (soxta rad etish bo'lardi).
      // OFLAYN yakunlashda rad etilmaydi — farq pastda to'lov bilan solishtiriladi.
      if (
        !offline &&
        dto.expectedBarAmount !== undefined &&
        Math.abs(round2(dto.expectedBarAmount) - barAmount) > 0.01
      ) {
        throw new ConflictException({
          key: 'sessions.barChanged',
          args: { expected: round2(dto.expectedBarAmount), actual: barAmount },
        });
      }

      const gross = round2(tableAmount + barAmount);
      // Oflaynda boshqa terminal bar buyurtmasini bekor qilgan bo'lsa, kassir
      // ko'rgan chegirma yangi summadan katta chiqishi mumkin — kesamiz
      const discount = offline
        ? Math.min(round2(dto.discount ?? 0), gross)
        : round2(dto.discount ?? 0);
      if (discount < 0 || discount > gross) {
        throw new BadRequestException({ key: 'sessions.invalidDiscount' });
      }

      // Qo'lda tuzatish: musbat — ustama, manfiy — qo'shimcha chegirma (sabab majburiy)
      let adjustmentAmount = round2(dto.adjustment?.amount ?? 0);
      let adjustmentReason = dto.adjustment ? dto.adjustment.reason.trim() : null;
      let totalAmount = Math.max(0, round2(gross - discount + adjustmentAmount));
      /** Oflayn hisob-kitobda olingan pul server hisobidan farq qilsa — to'ldiriladi */
      let offlineMismatch: { expected: number; collected: number; difference: number } | null = null;

      // Qarz hisobi
      const isDebt = dto.isDebt === true;
      let totalDebt = 0;
      let debtRecord: Debt | null = null;
      let customerName = dto.customerName?.trim() || session.customerName;
      // Telefon KANONIK ko'rinishda: customers jadvalidagi kalit bilan bir xil
      // bo'lmasa mijoz profilidagi "sarflagan puli"/"ochiq qarzi" 0 bo'lib qolardi
      let customerPhone = normalizePhone(dto.customerPhone) ?? normalizePhone(session.customerPhone);
      let customerId: number | null = null;

      /**
       * RO'YXATDAGI MIJOZ (`customerId`) — kassir mijozni ro'yxatdan tanlagan
       * (oflaynda — kassadagi keshdan). Server uni QAYTA tekshiradi: keshdagi
       * mijoz oraliqda o'chirilgan bo'lishi mumkin. Qarz yozilayotganda
       * topilmasa — rad etiladi (qarz egasiz qolmasin); qarzsiz hisob-kitobda
       * esa bog'lash shunchaki telefon bo'yicha davom etadi (pul oqimi to'xtamaydi).
       * Ism va telefon ro'yxatdagi yozuvdan olinadi — eng ishonchli manba.
       */
      const listed = dto.customerId !== undefined
        ? await manager.findOne(Customer, { where: { id: dto.customerId, clubId } })
        : null;
      if (listed) {
        customerName = listed.name;
        customerPhone = listed.phone;
        customerId = listed.id;
      } else if (dto.customerId !== undefined && isDebt) {
        throw new BadRequestException({ key: 'sessions.debtCustomerNotFound' });
      } else if (offline && isDebt) {
        // Internetsiz qarz faqat ro'yxatdagi mijozga: erkin yozilgan ism bilan
        // yozilgan qarzni keyin undirib bo'lmasligi mumkin (kim ekani noma'lum)
        throw new BadRequestException({ key: 'sessions.offlineDebtNeedsCustomer' });
      } else {
        customerId = await this.linkCustomer(manager, clubId, customerName, customerPhone);
      }

      if (isDebt) {
        if (!customerName) {
          throw new BadRequestException({ key: 'sessions.debtNeedsCustomer' });
        }
        if (!dto.isTableDebt && !dto.isBarDebt) {
          throw new BadRequestException({ key: 'sessions.debtNeedsComponent' });
        }
        const tDebt = dto.isTableDebt ? tableAmount : 0;
        const bDebt = dto.isBarDebt ? barAmount : 0;
        // Chegirma/tuzatish qo'llangan umumiy summadan oshmasin
        totalDebt = round2(Math.min(tDebt + bDebt, totalAmount));

        if (totalDebt > 0) {
          debtRecord = await manager.save(Debt, {
            clubId,
            sessionId: session.id,
            userId: user.id,
            customerName,
            customerPhone: customerPhone ?? null,
            customerId,
            tableAmount: round2(Math.min(tDebt, totalDebt)),
            barAmount: round2(Math.max(0, totalDebt - Math.min(tDebt, totalDebt))),
            totalDebt,
            paidAmount: 0,
            remainingDebt: totalDebt,
            description: dto.notes ?? null,
            isPaid: false,
            // Oflayn hisob-kitob: qarz kassada "Yakunlash" bosilgan paytga yoziladi
            ...(offline ? { createdAt: endTime } : {}),
          });
        }
      }

      let paidNow = round2(totalAmount - totalDebt);

      /**
       * Bo'lib to'lash / olingan pul ro'yxati.
       *  - ONLAYN: BO'SH ro'yxat berilmagani kabi qabul qilinadi (100% qarz holati);
       *    berilsa yig'indi hozir to'lanadigan summaga teng bo'lishi shart.
       *  - OFLAYN: ro'yxat (BO'SH bo'lsa ham) — kassada HAQIQATDA olingan pul.
       *    Bo'sh ro'yxat = "hech narsa olinmadi" (to'liq chegirma, 100% qarz,
       *    bepul stol). Avval u onlayn kabi "berilmagan" deb o'qilardi va server
       *    o'zi hisoblagan summani NAQD OLINGAN deb yozardi: masalan to'liq
       *    chegirmadan keyin boshqa kassada bar qo'shilgan bo'lsa, kassaga
       *    tushmagan pul tushum bo'lib ketar va farq belgilanmasdi.
       */
      let payments: Array<{ method: PaymentMethod; amount: number }>;
      let paymentMethod: PaymentMethod;
      const collectedList = dto.payments !== undefined && (dto.payments.length > 0 || offline);
      if (collectedList) {
        payments = (dto.payments ?? []).map((p) => ({ method: p.method, amount: round2(p.amount) }));
        const paymentsSum = round2(payments.reduce((sum, p) => sum + p.amount, 0));
        const diff = round2(paidNow - paymentsSum);
        // Hisob O'SGAN holat (diff > 0): farq oynadan kichik bo'lsa eng yirik
        // to'lov satriga SINGDIRILADI — natijada sum(session_payments) HAR DOIM
        // sales.totalAmount ga TENG bo'ladi (avvalgi 0.01 chidamlilik ikkalasini
        // bir-biridan uzib qo'yar, hisobotdagi to'lov taqsimoti to'g'ri kelmasdi).
        // Hisobdan KO'P kiritilgan bo'lsa (diff < 0) — bu kassirning xatosi,
        // singdirilmaydi, darhol rad etiladi.
        // Yaxlitlash yoqilgan bo'lsa summa vaqt bilan birga BIR QADAMGACHA
        // sakrab o'sadi (46 000 → 47 000) — oyna shu qadamga kengaytiriladi
        const driftAllowance = round2(
          (this.maxPricePerHour(segments, session) * PAYMENT_DRIFT_SECONDS) / 3600 + 0.01 + roundingStep,
        );
        // Bo'sh ro'yxatda farqni singdiradigan to'lov satri YO'Q: server
        // hisobida to'lanadigan summa chiqsa, u olinmagan pul — farq sifatida
        // belgilanadi (diff >= 0, chunki paidNow manfiy bo'lmaydi)
        const outOfRange = payments.length === 0
          ? diff !== 0
          : diff < -0.01 || diff > driftAllowance;
        // OFLAYN: kassa vaqti oflayn muhrga teng, ya'ni farq faqat boshqa
        // terminaldagi o'zgarish (bar, bekor qilingan buyurtma) yoki kesilgan
        // vaqtdan bo'ladi. Pul allaqachon olingan — yoziladi, farq muhrlanadi.
        if (offline && outOfRange) {
          offlineMismatch = {
            expected: paidNow,
            collected: paymentsSum,
            difference: round2(paymentsSum - paidNow),
          };
          adjustmentAmount = round2(adjustmentAmount + offlineMismatch.difference);
          adjustmentReason = [adjustmentReason, OFFLINE_MISMATCH_REASON].filter(Boolean).join(' · ');
          totalAmount = round2(totalAmount + offlineMismatch.difference);
          paidNow = paymentsSum;
        } else if (outOfRange) {
          throw new BadRequestException({ key: 'sessions.paymentsMismatch' });
        }
        // Oflayn farq yuqorida summaning o'ziga yozildi — to'lov satrlari o'zgarmaydi.
        // (Bo'sh ro'yxatda diff !== 0 har doim farq sifatida yuqorida tushadi.)
        if (diff !== 0 && !offlineMismatch && payments.length > 0) {
          let largest = 0;
          for (let i = 1; i < payments.length; i++) {
            if (payments[i].amount > payments[largest].amount) largest = i;
          }
          const adjusted = round2(payments[largest].amount + diff);
          if (adjusted < 0) throw new BadRequestException({ key: 'sessions.paymentsMismatch' });
          payments[largest] = { ...payments[largest], amount: adjusted };
        }
        if (payments.length > 0) {
          // Orqaga moslik: Sale.paymentMethod = eng katta ulushli usul
          const sumByMethod = new Map<PaymentMethod, number>();
          for (const p of payments) {
            sumByMethod.set(p.method, round2((sumByMethod.get(p.method) ?? 0) + p.amount));
          }
          paymentMethod = [...sumByMethod.entries()].sort((a, b) => b[1] - a[1])[0][0];
        } else {
          // Hech narsa olinmagan (oflayn) — sotuv yozuvidagi usul shunchaki standart
          paymentMethod = dto.paymentMethod ?? PaymentMethod.CASH;
        }
      } else {
        paymentMethod = dto.paymentMethod ?? PaymentMethod.CASH;
        payments = paidNow > 0 ? [{ method: paymentMethod, amount: paidNow }] : [];
      }

      await manager.update(Session, session.id, {
        endTime,
        durationMinutes,
        durationSeconds,
        totalPausedMs,
        tableAmount,
        tableRounding,
        barAmount,
        totalAmount,
        status: SessionStatus.COMPLETED,
        paymentMethod,
        isPaid: totalDebt === 0,
        adjustmentAmount,
        adjustmentReason,
        customerName,
        customerPhone: customerPhone ?? null,
        ...(customerId !== null ? { customerId } : {}),
        notes: dto.notes ?? session.notes,
        pausedAt: null,
        // expiredAt tarix uchun qoladi ("vaqt tugagani uchun to'xtagan o'yin")
        planEndsAt: null,
      });

      if (table) {
        await manager.update(Table, table.id, { status: TableStatus.FREE });
      }

      /**
       * Oflayn hisob-kitob: pul kassada "Yakunlash" bosilgan paytda olingan.
       * Sotuv va to'lov yozuvlari ham O'SHA vaqt bilan yoziladi — aks holda
       * kechasi uzilgan internet tiklanganda tushum keyingi kunga yoki boshqa
       * smenaga (hisobotlar createdAt bo'yicha yig'adi) tushib qolardi.
       */
      const paidAt = offline ? { createdAt: endTime } : {};

      // Hisob-kitob yozuvi: haqiqatda hozir olingan pul
      const sale = await manager.save(Sale, {
        clubId,
        sessionId: session.id,
        userId: user.id,
        tableAmount,
        barAmount,
        totalAmount: paidNow,
        paymentMethod,
        discount,
        notes: dto.notes ?? null,
        ...paidAt,
      });

      // Bo'lib to'lash yozuvlari (bitta usulda ham bitta yozuv yoziladi)
      for (const p of payments) {
        if (p.amount <= 0) continue;
        await manager.save(SessionPayment, {
          clubId,
          sessionId: session.id,
          saleId: sale.id,
          method: p.method,
          amount: p.amount,
          ...paidAt,
        });
      }

      return {
        sessionId: session.id,
        durationSeconds,
        durationMinutes,
        tableAmount,
        tableAmountExact,
        tableRounding,
        roundingStep,
        barAmount,
        discount,
        adjustmentAmount,
        adjustmentReason,
        totalAmount,
        paidNow,
        payments,
        totalDebt,
        debtId: debtRecord?.id ?? null,
        isDebt: totalDebt > 0,
        segments: segmentItems,
        endTime: endTime.toISOString(),
        endClamped,
        offlineMismatch,
      };
    });

    // Oflayn hisob-kitob — har doim jurnalga: kechikib kelgan pul yozuvi va
    // (bo'lsa) olingan summa bilan server hisobi farqi egaga izlanadigan bo'lsin
    if (this.auditService && offline) {
      this.auditService.log({
        action: result.offlineMismatch ? 'session.offline_mismatch' : 'session.offline_end',
        clubId,
        userId: user.id,
        actorRole: user.role,
        entity: 'session',
        entityId: result.sessionId,
        meta: {
          requested: dto.offlineAt ?? null,
          applied: result.endTime,
          clamped: result.endClamped,
          mismatch: result.offlineMismatch,
          // Internetsiz yozilgan qarz — kimga va qancha (keyin izlash uchun)
          ...(result.totalDebt > 0
            ? { debt: result.totalDebt, debtId: result.debtId, customerId: dto.customerId ?? null }
            : {}),
        },
      });
    }

    // Qo'lda tuzatish audit jurnaliga yoziladi (tranzaksiya muvaffaqiyatli yakunlangach)
    if (this.auditService && result.adjustmentAmount !== 0 && !result.offlineMismatch) {
      this.auditService.log({
        action: 'session.adjust',
        clubId,
        userId: user.id,
        actorRole: user.role,
        entity: 'session',
        entityId: result.sessionId,
        meta: {
          adjustmentAmount: result.adjustmentAmount,
          adjustmentReason: result.adjustmentReason,
          totalAmount: result.totalAmount,
        },
      });
    }

    // Chegirma ham audit jurnaliga yoziladi: qo'lda tuzatishdan (adjustment)
    // farqli ravishda chegirmani KASSIR ham qo'llashi mumkin — kim, qancha
    // chegirma bergani egaga ko'rinadigan/izlanadigan bo'lishi uchun.
    if (this.auditService && result.discount > 0) {
      this.auditService.log({
        action: 'session.discount',
        clubId,
        userId: user.id,
        actorRole: user.role,
        entity: 'session',
        entityId: result.sessionId,
        meta: { discount: result.discount, totalAmount: result.totalAmount },
      });
    }

    const session = await this.sessionRepo.findOne({
      where: { id: result.sessionId },
      relations: { table: true },
    });

    // Chiroq — fire-and-forget; xato sessiyani buzmaydi
    if (session) void this.lights?.onSessionChanged(clubId, session.tableId).catch(() => undefined);
    void this.cameras?.onSessionChanged(clubId, result.sessionId);

    return { ...result, session, serverNow: new Date().toISOString() };
  }

  /**
   * TO'LOV TURINI TUZATISH (o'yinlar tarixi): yakunlangan o'yinda OLINGAN pulning
   * usuli o'zgaradi — naqd ↔ karta ↔ o'tkazma yoki ular orasida bo'lish. SUMMA
   * o'zgarmaydi: yangi satrlar yig'indisi sotuvda olingan summaga teng bo'lishi shart.
   * Chek, qarz va tushum o'sha-o'sha; smena, hisobot va dashboard usulni jonli
   * hisoblagani uchun o'zi to'g'rilanadi. Satrlarning vaqti (createdAt) saqlanadi —
   * pul boshqa kun yoki smenaga ko'chib ketmaydi.
   *
   * PUL NAZORATI: naqdni "karta" deb yozish kassada kutilgan naqdni kamaytiradi —
   * pulni yashirishning eng oson yo'li. Shuning uchun:
   *  - har o'zgarish audit jurnaliga (avval → keyin, sabab) yoziladi va egaga xabar ketadi;
   *  - kassir faqat smenasi YOPILMAGAN va oxirgi {PAYMENT_EDIT_WINDOW_HOURS} soatda
   *    yakunlangan o'yinni tuzata oladi; qolgani — admin/superadmin;
   *  - yopilgan smenaning Z-hisoboti (saqlangan yig'indi va kassa farqi) O'ZGARMAYDI:
   *    u yopilgan paytdagi haqiqiy sanoq. Tuzatish hisobotlarda ko'rinadi.
   */
  async updatePayments(clubId: number, user: User, id: number, dto: UpdateSessionPaymentsDto) {
    const isManager = user.role === UserRole.ADMIN || user.role === UserRole.SUPERADMIN;
    const reason = dto.reason?.trim() || null;
    const result = await this.dataSource.transaction(async (manager) => {
      // Qulflash tartibi end() bilan bir xil: sessiya -> sotuv
      const session = await manager.findOne(Session, {
        where: { id, clubId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!session) throw new NotFoundException({ key: 'sessions.notFound' });
      if (session.status !== SessionStatus.COMPLETED || !session.endTime) {
        throw new BadRequestException({ key: 'sessions.paymentsNotEditable' });
      }
      const sale = await manager.findOne(Sale, {
        where: { sessionId: id, clubId },
        lock: { mode: 'pessimistic_write' },
      });
      const collected = round2(sale?.totalAmount ?? 0);
      // To'liq qarzga yozilgan (pul olinmagan) o'yinda tuzatadigan to'lov yo'q
      if (!sale || collected <= 0) throw new BadRequestException({ key: 'sessions.paymentsNothingPaid' });

      const endTime = new Date(session.endTime);
      const closedShiftId = await this.closedShiftAt(manager, clubId, endTime);
      if (!isManager) {
        if (closedShiftId !== null) throw new ForbiddenException({ key: 'sessions.paymentsShiftClosed' });
        if (Date.now() - endTime.getTime() > PAYMENT_EDIT_WINDOW_HOURS * 3_600_000) {
          throw new ForbiddenException({
            key: 'sessions.paymentsEditExpired',
            args: { hours: PAYMENT_EDIT_WINDOW_HOURS },
          });
        }
      }

      const next = mergePayments(dto.payments.map((p) => ({ method: p.method, amount: round2(p.amount) })));
      const diff = round2(collected - next.reduce((sum, p) => sum + p.amount, 0));
      if (next.length === 0 || Math.abs(diff) > 0.01) {
        throw new BadRequestException({ key: 'sessions.paymentsMismatch' });
      }
      if (diff !== 0) {
        // Tiyin farqi eng yirik satrga singdiriladi: sum(session_payments) = sales.totalAmount
        const largest = next.indexOf(next.reduce((best, p) => (p.amount > best.amount ? p : best), next[0]));
        next[largest] = { ...next[largest], amount: round2(next[largest].amount + diff) };
      }

      const rows = await manager.find(SessionPayment, { where: { saleId: sale.id }, order: { id: 'ASC' } });
      // Eski (to'lov satrlarisiz) sotuv — butun summa sotuvdagi usulda olingan
      const before = rows.length > 0 ? mergePayments(rows) : [{ method: sale.paymentMethod, amount: collected }];
      const same =
        before.length === next.length &&
        before.every((p, i) => p.method === next[i].method && Math.abs(p.amount - next[i].amount) < 0.005);
      if (same) return { changed: false, before, after: next, collected, closedShiftId };

      // Satrlar usul bo'yicha qayta yoziladi; vaqt — asl to'lov vaqti, MIKROSEKUNDGACHA
      // (matn sifatida ko'chiriladi: JS Date millisekundga qisqartirardi)
      const [{ paidAt }] = (await manager.query(
        `SELECT COALESCE(
                  (SELECT sp."createdAt" FROM session_payments sp WHERE sp."saleId" = sa.id ORDER BY sp.id LIMIT 1),
                  sa."createdAt"
                )::text AS "paidAt"
           FROM sales sa WHERE sa.id = $1`,
        [sale.id],
      )) as Array<{ paidAt: string }>;
      await manager.delete(SessionPayment, { saleId: sale.id });
      for (const p of next) {
        await manager.query(
          `INSERT INTO session_payments ("clubId", "sessionId", "saleId", method, amount, "createdAt")
           VALUES ($1, $2, $3, $4, $5, $6::timestamptz)`,
          [clubId, id, sale.id, p.method, p.amount, paidAt],
        );
      }
      const method = dominantMethod(next);
      await manager.update(Sale, sale.id, { paymentMethod: method });
      await manager.update(Session, id, { paymentMethod: method });
      return { changed: true, before, after: next, collected, closedShiftId };
    });

    if (result.changed && this.auditService) {
      this.auditService.log({
        action: 'session.payment_method',
        clubId,
        userId: user.id,
        actorRole: user.role,
        entity: 'session',
        entityId: id,
        meta: {
          before: result.before,
          after: result.after,
          amount: result.collected,
          reason,
          closedShiftId: result.closedShiftId,
        },
      });
    }

    return {
      changed: result.changed,
      closedShiftId: result.closedShiftId,
      session: await this.findOne(clubId, id),
    };
  }

  /**
   * Bekor qilish: buyurtmalar bekor bo'ladi va OMBOR QAYTARILADI
   * (avval bekor qilingan sessiyalar omborni "yeb ketardi").
   * Ochiq segment ham yopiladi — jadval izchil qoladi.
   *
   * PUL NAZORATI: bekor qilish — hisobni NOLGA tushirish demak, ya'ni eng oson
   * "pulni yo'q qilish" yo'li. Shuning uchun:
   *  - yig'ilib qolgan summa (stol + bar) bekor qilishdan AVVAL hisoblanadi va
   *    audit jurnaliga kim/qancha/nima sababdan deb yoziladi;
   *  - kassir faqat ADASHIB boshlangan sessiyani bekor qila oladi (bar
   *    buyurtmasi yo'q va {CASHIER_CANCEL_MAX_SECONDS} soniyadan qisqa),
   *    undan kattasi uchun admin/superadmin talab qilinadi.
   *
   * OFLAYN (`offlineAt` bor): "Bekor qilish" internetsiz paytda bosilgan.
   * O'yin AYNAN o'sha paytda to'xtagan hisoblanadi — yakun vaqti, o'chirilgan
   * summa (audit) va kassir chegarasi shu payt bo'yicha (navbat necha soat
   * kechiksa ham natija bir xil). Vaqt clampOfflineAt bilan chegaralanadi.
   */
  async cancel(clubId: number, user: User, id: number, dto: CancelSessionDto = {}) {
    const isManager = user.role === UserRole.ADMIN || user.role === UserRole.SUPERADMIN;
    const offline = dto.offlineAt !== undefined;
    let endClamped = false;
    const result = await this.dataSource.transaction(async (manager) => {
      const session = await this.lockSession(manager, clubId, id);
      if (session.status !== SessionStatus.ACTIVE && session.status !== SessionStatus.PAUSED) {
        throw new BadRequestException({ key: 'sessions.onlyActiveCancellable' });
      }
      // Bekor qilinayotgan summa ham vaqti tugagan o'yinda tugash paytigacha hisoblanadi
      const [requestedEnd] = offline
        ? clampOfflineAt(dto.offlineAt, session.startTime)
        : [new Date()];
      await this.settleTimeUp(manager, session, requestedEnd);

      const orders = await manager.find(Order, {
        where: { sessionId: session.id, status: OrderStatus.OPEN },
        lock: { mode: 'pessimistic_write' },
      });

      // NOLGA TUSHIRILAYOTGAN summani AVVAL hisoblaymiz — audit jurnaliga
      // "qancha pul o'chirildi" deb yozish va rol chegarasini tekshirish uchun.
      // Segmentlar vaqtdan OLDIN o'qiladi: oflayn yakun oxirgi segment
      // (ko'chirish) boshlanishidan oldin bo'la olmaydi
      const segments = await manager.find(SessionSegment, {
        where: { sessionId: session.id },
        order: { startedAt: 'ASC', id: 'ASC' },
      });

      let endTime = requestedEnd;
      if (offline) {
        const floorMs = Math.max(
          new Date(session.startTime).getTime(),
          session.status === SessionStatus.PAUSED && session.pausedAt
            ? new Date(session.pausedAt).getTime()
            : 0,
          ...segments.map((s) => new Date(s.startedAt).getTime()),
        );
        [endTime, endClamped] = clampOfflineAt(dto.offlineAt, new Date(floorMs));
      }
      const currentPauseMs =
        session.status === SessionStatus.PAUSED && session.pausedAt
          ? Math.max(0, endTime.getTime() - new Date(session.pausedAt).getTime())
          : 0;
      const totalPausedMs = session.totalPausedMs + currentPauseMs;
      const voidedSeconds = Math.floor(
        Math.max(0, endTime.getTime() - new Date(session.startTime).getTime() - totalPausedMs) /
          1000,
      );
      const voidedTableAmount =
        segments.length > 0
          ? this.billSegments(segments, endTime, currentPauseMs).tableAmount
          : round2(((session.pricePerHour ?? 0) * voidedSeconds) / 3600);
      const voidedBarAmount = round2(orders.reduce((sum, o) => sum + o.totalAmount, 0));

      // Kassir faqat adashib boshlangan (qisqa va barsiz) sessiyani bekor qiladi.
      // OFLAYN amalda 400: navbat 401/403 ni VAQTINCHALIK (token muddati) deb
      // qayta-qayta yuboradi — biznes qoidasi rad etgani esa darhol va aniq
      // sababi bilan "xato" bo'lib ko'rinishi kerak (masalan boshqa kassada bar
      // qo'shilgan o'yinni kassir internetsiz bekor qilgan bo'lsa)
      if (!isManager && (voidedBarAmount > 0 || voidedSeconds > CASHIER_CANCEL_MAX_SECONDS)) {
        if (offline) throw new BadRequestException({ key: 'sessions.cancelNeedsAdmin' });
        throw new ForbiddenException({ key: 'sessions.cancelNeedsAdmin' });
      }

      // Ombor qaytarish: mahsulot bo'yicha yig'ib, o'sish tartibida qulflaymiz
      // (createOrder bilan bir xil tartib — deadlock oldini oladi)
      const restoreByProduct = new Map<number, number>();
      for (const order of orders) {
        const items = await manager.find(OrderItem, { where: { orderId: order.id } });
        for (const item of items) {
          restoreByProduct.set(
            item.productId,
            (restoreByProduct.get(item.productId) ?? 0) + item.quantity,
          );
        }
        await manager.update(Order, order.id, { status: OrderStatus.CANCELLED });
      }
      const productIds = [...restoreByProduct.keys()].sort((a, b) => a - b);
      for (const productId of productIds) {
        await manager.increment(Product, { id: productId }, 'stock', restoreByProduct.get(productId)!);
      }

      // Ochiq segmentni yopamiz (joriy pauza ham unga yoziladi)
      const openSegment = await manager.findOne(SessionSegment, {
        where: { sessionId: session.id, endedAt: IsNull() },
      });
      if (openSegment) {
        await manager.update(SessionSegment, openSegment.id, {
          endedAt: endTime,
          pausedMs: openSegment.pausedMs + currentPauseMs,
        });
      }

      await manager.update(Session, session.id, {
        status: SessionStatus.CANCELLED,
        endTime,
        totalPausedMs,
        tableAmount: 0,
        barAmount: 0,
        totalAmount: 0,
        notes: dto.reason?.trim() || session.notes,
        pausedAt: null,
        planEndsAt: null,
      });
      await manager.update(Table, session.tableId, { status: TableStatus.FREE });

      const fresh = await manager.findOne(Session, { where: { id }, relations: { table: true } });
      return {
        ...fresh!,
        serverNow: new Date().toISOString(),
        voided: {
          tableAmount: voidedTableAmount,
          barAmount: voidedBarAmount,
          durationSeconds: voidedSeconds,
          restoredProducts: [...restoreByProduct.entries()].map(([productId, quantity]) => ({
            productId,
            quantity,
          })),
        },
      };
    });

    // Bekor qilish HAR DOIM audit jurnaliga tushadi: kim, qaysi sessiyani,
    // qancha summani va nima sababdan o'chirgani egaga ko'rinadigan bo'lsin.
    // Oflayn bekor qilishda — qachon bosilgani va navbatdan qachon kelgani ham
    this.auditService?.log({
      action: 'session.cancel',
      clubId,
      userId: user.id,
      actorRole: user.role,
      entity: 'session',
      entityId: id,
      meta: {
        ...result.voided,
        reason: dto.reason?.trim() || null,
        ...(offline
          ? {
              offline: {
                requested: dto.offlineAt ?? null,
                applied: result.endTime ? new Date(result.endTime).toISOString() : null,
                clamped: endClamped,
              },
            }
          : {}),
      },
    });

    // Chiroq — fire-and-forget; xato sessiyani buzmaydi
    void this.lights?.onSessionChanged(clubId, result.tableId).catch(() => undefined);
    void this.cameras?.onSessionChanged(clubId, id);
    return result;
  }

  /* ------------------------------------------ O'yin vaqti cheklovi tugashi */

  /**
   * FON TEKSHIRUVI: cheklovi ("30 daqiqaga", "50 000 so'mga") tugagan faol o'yinlarni
   * AYNAN tugash paytida to'xtatadi va stol chirog'ini o'chiradi (onSessionChanged).
   * O'yin "to'lanmagan" holatda stolda qoladi — kassir hisob-kitob qiladi yoki uzaytiradi.
   *
   * Bitta atomar UPDATE: parallel amal (hisob-kitob, pauza, uzaytirish) bilan
   * to'qnashmaydi — qator qulfini kutadi va shartni yangi qiymat bo'yicha qayta
   * tekshiradi; bir nechta server nusxasida ham har o'yin faqat bir marta to'xtaydi.
   * To'xtash payti (pausedAt) — rejadagi tugash payti, tekshiruv ishlagan payt emas:
   * kechikish pulga ta'sir qilmaydi.
   *
   * @returns to'xtatilgan o'yinlar soni
   */
  @Interval(TIME_UP_SWEEP_MS)
  async stopTimeUpSessions(): Promise<number> {
    if (this.timeUpSweepRunning) return 0;
    this.timeUpSweepRunning = true;
    try {
      const rows = returningRows<{
        id: number;
        clubId: number;
        tableId: number;
        expiredAt: Date;
        plannedMinutes: number | null;
        limitAmount: string | number | null;
      }>(
        await this.dataSource.query(
          `UPDATE sessions
              SET status = 'paused',
                  "pausedAt" = "planEndsAt",
                  "expiredAt" = "planEndsAt",
                  "planEndsAt" = NULL,
                  "updatedAt" = now()
            WHERE status = 'active'
              AND "planEndsAt" IS NOT NULL
              AND "planEndsAt" <= now()
        RETURNING id, "clubId", "tableId", "expiredAt", "plannedMinutes", "limitAmount"`,
        ),
      );
      for (const row of rows) {
        const clubId = Number(row.clubId);
        // Kim to'xtatdi: tizim (foydalanuvchi yo'q) — o'yinlar tarixida izlanadigan bo'lsin
        this.auditService?.log({
          action: 'session.time_up',
          clubId,
          entity: 'session',
          entityId: Number(row.id),
          meta: {
            tableId: Number(row.tableId),
            expiredAt: new Date(row.expiredAt).toISOString(),
            plannedMinutes: row.plannedMinutes ?? null,
            limitAmount: row.limitAmount == null ? null : Number(row.limitAmount),
          },
        });
        // Chiroq — fire-and-forget; xato o'yinni buzmaydi
        void this.lights?.onSessionChanged(clubId, Number(row.tableId)).catch(() => undefined);
      }
      return rows.length;
    } catch (err) {
      this.logger.error(`Vaqti tugagan o'yinlarni to'xtatishda xato: ${(err as Error).message}`);
      return 0;
    } finally {
      this.timeUpSweepRunning = false;
    }
  }

  /** O'yin cheklovi tugagani uchun to'xtagan (to'lanmagan, hisob-kitob kutilmoqda) */
  private isTimeUp(session: Session): boolean {
    return session.status === SessionStatus.PAUSED && session.expiredAt != null;
  }

  /**
   * O'yin cheklovi holatini AMAL paytiga moslaydi (amal hisobidan OLDIN chaqiriladi):
   *  1. O'yin cheklov tugagani uchun to'xtagan, amal esa (oflayn navbatdan) undan OLDIN
   *     bosilgan — to'xtash qaytariladi: o'sha paytda o'yin hali davom etayotgan edi.
   *     Amaldan keyin tugash payti qayta hisoblanadi (refreshPlanEnd) va o'yin kerak
   *     bo'lsa yana to'g'ri paytda to'xtaydi.
   *  2. Faol o'yin cheklovi amal paytigacha tugagan (fon tekshiruvi hali yetmagan) —
   *     o'yin AYNAN tugash paytida to'xtatiladi: amal (masalan hisob-kitob) tugashdan
   *     keyingi vaqtni hisoblamaydi.
   * Sessiya qatori qulflangan bo'lishi SHART; `session` obyekti ham yangilanadi.
   */
  private async settleTimeUp(manager: EntityManager, session: Session, at: Date): Promise<void> {
    const atMs = at.getTime();
    if (this.isTimeUp(session) && atMs < new Date(session.expiredAt as Date).getTime()) {
      // To'xtashdan beri sessiyada hech narsa o'zgarmagan (har qanday amal to'xtashni
      // bekor qiladi) — to'xtashdan oldingi holat aynan qaytadi
      const patch = {
        status: SessionStatus.ACTIVE,
        pausedAt: null,
        planEndsAt: session.expiredAt,
        expiredAt: null,
      };
      await manager.update(Session, session.id, patch);
      Object.assign(session, patch);
    }
    if (
      session.status === SessionStatus.ACTIVE &&
      session.planEndsAt &&
      new Date(session.planEndsAt).getTime() <= atMs
    ) {
      const stoppedAt = new Date(session.planEndsAt);
      const patch = {
        status: SessionStatus.PAUSED,
        pausedAt: stoppedAt,
        expiredAt: stoppedAt,
        planEndsAt: null,
      };
      await manager.update(Session, session.id, patch);
      Object.assign(session, patch);
    }
  }

  /**
   * Cheklov tugaydigan paytni QAYTA hisoblaydi va yozadi — FAOL o'yinning vaqti yoki
   * cheklovi o'zgargan har amaldan keyin (boshlash, davom ettirish, uzaytirish,
   * ko'chirish). Pauzadagi va cheklovsiz o'yinda — null.
   *
   * `floorAt` — amal payti. Hisoblangan payt undan OLDIN chiqsa (masalan limit
   * allaqachon o'ynalgan summadan kichik qilib qo'yildi) o'yin AMAL PAYTIDA to'xtaydi:
   * o'tmishga qaytib, chiroq yoniq o'ynalgan vaqt hisobdan chiqarib tashlanmaydi.
   *
   * Tugash payti hozirdan oldin bo'lsa (oflayn navbatdan kech kelgan amal) o'yin darhol
   * o'sha paytda to'xtatiladi. Sessiya qatori qulflangan bo'lishi SHART.
   */
  private async refreshPlanEnd(manager: EntityManager, session: Session, floorAt: Date): Promise<void> {
    let planEndsAt: Date | null = null;
    if (
      session.status === SessionStatus.ACTIVE &&
      (session.plannedMinutes != null || session.limitAmount != null)
    ) {
      let segments: SessionSegment[] = [];
      let fallbackPrice = 0;
      // Segmentlar faqat summa limitida kerak (oldingi stollar summasi, joriy narx)
      if (session.limitAmount != null) {
        segments = await manager.find(SessionSegment, {
          where: { sessionId: session.id },
          order: { startedAt: 'ASC', id: 'ASC' },
        });
        if (segments.length === 0 && session.pricePerHour == null) {
          const table = await manager.findOne(Table, { where: { id: session.tableId } });
          fallbackPrice = table?.pricePerHour ?? 0;
        }
      }
      const endMs = computePlanEndMs(session, segments, fallbackPrice);
      if (endMs !== null) planEndsAt = new Date(Math.max(endMs, floorAt.getTime()));
    }
    const currentMs = session.planEndsAt ? new Date(session.planEndsAt).getTime() : null;
    if (currentMs !== (planEndsAt ? planEndsAt.getTime() : null)) {
      await manager.update(Session, session.id, { planEndsAt });
      session.planEndsAt = planEndsAt;
    }
    // Oflayn navbatdan kech kelgan amal: yangi tugash payti ham o'tib ketgan bo'lishi mumkin
    await this.settleTimeUp(manager, session, new Date());
  }

  /**
   * Segmentlar bo'yicha sekundlik hisob.
   * openExtraPausedMs — hali resume/yakun bo'lmagan JORIY pauza (faqat ochiq segmentga
   * virtual qo'shiladi; oldindan ko'rishda ishlatiladi, yozuvlar o'zgarmaydi).
   *
   * KUMULYATIV YAXLITLASH: har segment ALOHIDA floor qilinsa, har transferda
   * bir soniyagacha hisoblanmay qolardi va chekdagi segment satrlari umumiy
   * davomiylikka teng bo'lmasdi. Shuning uchun soniyalar YIG'INDI millisekunddan
   * chiqariladi: segment_i = floor(cum_i/1000) - floor(cum_{i-1}/1000).
   * Natijada sum(billedSeconds) === floor(jami faol ms / 1000) === durationSeconds.
   */
  private billSegments(
    segments: SessionSegment[],
    at: Date,
    openExtraPausedMs = 0,
  ): { items: SegmentBillingItem[]; tableAmount: number } {
    const atMs = at.getTime();
    let cumulativeMs = 0;
    let previousSeconds = 0;
    const items: SegmentBillingItem[] = segments.map((seg) => {
      const endMs = seg.endedAt ? Math.min(new Date(seg.endedAt).getTime(), atMs) : atMs;
      const pausedMs = seg.pausedMs + (seg.endedAt ? 0 : openExtraPausedMs);
      const activeMs = Math.max(0, endMs - new Date(seg.startedAt).getTime() - pausedMs);
      cumulativeMs += activeMs;
      const cumulativeSeconds = Math.floor(cumulativeMs / 1000);
      const billedSeconds = Math.max(0, cumulativeSeconds - previousSeconds);
      previousSeconds = cumulativeSeconds;
      return {
        id: seg.id,
        tableId: seg.tableId,
        pricePerHour: seg.pricePerHour,
        startedAt: seg.startedAt,
        endedAt: seg.endedAt,
        pausedMs,
        billedSeconds,
        amount: round2((seg.pricePerHour * billedSeconds) / 3600),
      };
    });
    const tableAmount = round2(items.reduce((sum, i) => sum + i.amount, 0));
    return { items, tableAmount };
  }

  /**
   * Sessiyaning eng qimmat soatlik narxi — bo'lib to'lashdagi vaqt driftiga
   * beriladigan chidamlilikni hisoblash uchun (eng yomon holatdan kelib chiqamiz).
   */
  private maxPricePerHour(segments: SessionSegment[], session: Session): number {
    const fromSegments = segments.reduce((max, seg) => Math.max(max, seg.pricePerHour), 0);
    return Math.max(fromSegments, session.pricePerHour ?? 0);
  }

  /**
   * Telefon bo'yicha RO'YXATDAGI mijozni topib, customerId ni bog'laydi.
   * Faqat O'QISH: yangi mijoz YARATILMAYDI. Sabab — kassa tranzaksiyasi ichida
   * INSERT urinishi unique-violation bilan tushsa, PostgreSQL butun
   * tranzaksiyani "aborted" holatiga o'tkazadi va hisob-kitob yiqilardi.
   * Bog'lanmasa null qaytadi va oqim aynan avvalgidek davom etadi.
   */
  private async linkCustomer(
    manager: EntityManager,
    clubId: number,
    _name: string | null,
    phone: string | null,
  ): Promise<number | null> {
    if (!phone) return null;
    const customer = await manager.findOne(Customer, {
      where: { clubId, phone },
      select: { id: true },
    });
    return customer?.id ?? null;
  }

  private async lockSession(manager: EntityManager, clubId: number, id: number): Promise<Session> {
    const session = await manager.findOne(Session, {
      where: { id, clubId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!session) throw new NotFoundException({ key: 'sessions.notFound' });
    return session;
  }
}
