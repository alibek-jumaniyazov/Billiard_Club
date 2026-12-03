import { BadRequestException, ConflictException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, DataSource, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { resolveOfflineAt } from '../../common/offline/offline-at';
import { clubTimezone, localDayKey } from '../../common/time/club-day';
import { Customer } from '../../entities/customer.entity';
import { Debt } from '../../entities/debt.entity';
import { DebtPayment } from '../../entities/debt-payment.entity';
import { PaymentMethod } from '../../entities/enums';
import { Session } from '../../entities/session.entity';
import { User } from '../../entities/user.entity';
import { normalizePhone } from '../customers/customers.service';
import { CreateManualDebtDto, ListDebtsQueryDto, PayDebtDto, WriteOffDebtDto } from './dto/debts.dto';

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Daftardagi sananing quyi chegarasi — undan eskisi kiritishdagi xato deb hisoblanadi */
const MIN_INCURRED_ON = '2000-01-01';

/** 'YYYY-MM-DD' haqiqiy taqvim sanasimi (masalan 2026-02-30 — yo'q) */
const isCalendarDate = (value: string): boolean => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
};

const formatAmount = (n: number) => new Intl.NumberFormat('ru-RU').format(n);
const formatDay = (isoDay: string) => isoDay.split('-').reverse().join('.');

@Injectable()
export class DebtsService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(Debt) private readonly debtRepo: Repository<Debt>,
    // Global AuditModule ro'yxatdan o'tmagan bo'lsa ham servis ishga tushaveradi
    @Optional() private readonly auditService?: AuditService,
  ) {}

  async findAll(clubId: number, query: ListDebtsQueryDto) {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, 100);
    const status = query.status ?? 'unpaid';

    const qb = this.debtRepo
      .createQueryBuilder('debt')
      .leftJoinAndSelect('debt.session', 'session')
      .leftJoinAndSelect('debt.user', 'user')
      .where('debt.clubId = :clubId', { clubId });

    // "To'langan" filtri HISOBDAN CHIQARILGAN qarzlarni ATAYLAB istisno qiladi:
    // ular ham `isPaid = true` bo'ladi, lekin PUL OLINMAGAN. Bir ro'yxatga
    // qo'shilsa, "to'langan qarzlar" yig'indisi undirilmagan summani ham
    // ko'rsatib, klub egasini chalg'itardi. Ular alohida 'written_off'
    // filtrida ko'rinadi.
    if (status === 'unpaid') qb.andWhere('debt.isPaid = false');
    else if (status === 'paid') {
      qb.andWhere('debt.isPaid = true').andWhere('debt."writtenOffAt" IS NULL');
    } else if (status === 'written_off') {
      qb.andWhere('debt."writtenOffAt" IS NOT NULL');
    }

    if (query.search) {
      qb.andWhere(
        new Brackets((b) => {
          b.where('debt.customerName ILIKE :search', { search: `%${query.search}%` }).orWhere(
            'debt.customerPhone ILIKE :search',
            { search: `%${query.search}%` },
          );
          // Telefon kanonik saqlanadi — kassir yozgan formatdan raqamlarni ajratib
          // ham qidiramiz ('+998 90 123 45 67' -> '998901234567')
          const digits = (query.search ?? '').replace(/\D/g, '');
          if (digits) b.orWhere('debt.customerPhone ILIKE :digits', { digits: `%${digits}%` });
        }),
      );
    }

    const [rows, total] = await qb
      .orderBy('debt.createdAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    // Sahifadagi emas — BUTUN filtr bo'yicha jami qoldiq (avvalgi noto'g'ri statistika tuzatildi)
    const totalsQb = this.debtRepo
      .createQueryBuilder('debt')
      .select('COALESCE(SUM(debt.remainingDebt), 0)', 'totalRemaining')
      .addSelect('COALESCE(SUM(debt.totalDebt), 0)', 'totalDebt')
      .where('debt.clubId = :clubId', { clubId });
    // Yig'indi filtri ro'yxat filtri bilan AYNAN bir xil bo'lishi shart
    if (status === 'unpaid') totalsQb.andWhere('debt.isPaid = false');
    else if (status === 'paid') {
      totalsQb.andWhere('debt.isPaid = true').andWhere('debt."writtenOffAt" IS NULL');
    } else if (status === 'written_off') {
      totalsQb.andWhere('debt."writtenOffAt" IS NOT NULL');
    }
    if (query.search) {
      totalsQb.andWhere(
        new Brackets((b) => {
          b.where('debt.customerName ILIKE :search', { search: `%${query.search}%` }).orWhere(
            'debt.customerPhone ILIKE :search',
            { search: `%${query.search}%` },
          );
          // Telefon kanonik saqlanadi — kassir yozgan formatdan raqamlarni ajratib
          // ham qidiramiz ('+998 90 123 45 67' -> '998901234567')
          const digits = (query.search ?? '').replace(/\D/g, '');
          if (digits) b.orWhere('debt.customerPhone ILIKE :digits', { digits: `%${digits}%` });
        }),
      );
    }
    const totals = await totalsQb.getRawOne<{ totalRemaining: string; totalDebt: string }>();

    return {
      data: rows,
      totals: {
        totalRemaining: parseFloat(totals?.totalRemaining ?? '0'),
        totalDebt: parseFloat(totals?.totalDebt ?? '0'),
      },
      pagination: { total, page, limit, pages: Math.ceil(total / limit) },
    };
  }

  /**
   * QO'LDA QARZ KIRITISH — eski (qog'oz) daftardagi qarzni tizimga ko'chirish.
   *
   *  - Qarz BOSHLANG'ICH QOLDIQ sifatida yoziladi (`source = 'manual'`): u shu davrda
   *    sotilgan narsa emas, shuning uchun tushum, hisobot va smenadagi "yangi qarzlar"ga
   *    kirmaydi. Ochiq qarzlar, mijoz qarzi va undirish esa odatdagidek — mijoz
   *    to'laganda pul kassaga va tushumga tushadi.
   *  - `incurredOn` — daftardagi sana (klub vaqti bo'yicha bugundan keyin emas).
   *  - Mijoz: ro'yxatdan (`customerId`) yoki ism + telefon. Telefon bo'yicha mavjud
   *    mijozga bog'lanadi; yangi mijoz yaratilmaydi (o'yin hisob-kitobidagi kabi).
   *  - TAKRORDAN HIMOYA: daftarni ko'chirishda bir qatorni ikki marta kiritish oson.
   *    Shu mijozga shu sanada shu summa qo'lda kiritilgan bo'lsa — 409 DEBT_DUPLICATE;
   *    xodim tasdiqlasa (`allowDuplicate`) yoziladi.
   *  - Har yozuv audit jurnaliga tushadi (kim, kimga, qancha, qaysi sana).
   */
  async createManual(clubId: number, user: User, dto: CreateManualDebtDto): Promise<Debt> {
    const amount = round2(dto.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException({ key: 'debts.invalidAmount' });
    }
    const today = localDayKey(await clubTimezone(this.dataSource, clubId), new Date());
    const incurredOn = dto.incurredOn ?? today;
    if (!isCalendarDate(incurredOn) || incurredOn < MIN_INCURRED_ON) {
      throw new BadRequestException({ key: 'debts.invalidDate' });
    }
    if (incurredOn > today) throw new BadRequestException({ key: 'debts.futureDate' });
    const description = dto.description?.trim() || null;

    const created = await this.dataSource.transaction(async (manager) => {
      let customerName = dto.customerName?.trim() || null;
      let customerPhone = normalizePhone(dto.customerPhone);
      let customerId: number | null = null;
      if (dto.customerId !== undefined) {
        // Ro'yxatdagi mijoz — ism va telefon yozuvdan (eng ishonchli manba)
        const listed = await manager.findOne(Customer, { where: { id: dto.customerId, clubId } });
        if (!listed) throw new BadRequestException({ key: 'debts.customerNotFound' });
        customerName = listed.name;
        customerPhone = listed.phone;
        customerId = listed.id;
      } else if (customerPhone) {
        const linked = await manager.findOne(Customer, {
          where: { clubId, phone: customerPhone },
          select: { id: true },
        });
        customerId = linked?.id ?? null;
      }
      if (!customerName) throw new BadRequestException({ key: 'debts.customerRequired' });

      if (!dto.allowDuplicate) {
        // Kim: ro'yxatdagi mijoz -> telefon (faqat raqamlari: "+998…" va "998…" bir xil)
        // -> ism (telefonsiz yozuvlar orasida, katta-kichik harfsiz)
        const who =
          customerId !== null
            ? { sql: `"customerId" = $4`, value: customerId as number | string }
            : customerPhone
              ? { sql: `regexp_replace("customerPhone", '[^0-9]', '', 'g') = $4`, value: customerPhone.replace(/\D/g, '') }
              : { sql: `"customerPhone" IS NULL AND lower("customerName") = lower($4)`, value: customerName };
        const duplicates = (await manager.query(
          `SELECT id FROM debts
            WHERE "clubId" = $1 AND "source" = 'manual' AND "incurredOn" = $2 AND "totalDebt" = $3
              AND ${who.sql}
            LIMIT 1`,
          [clubId, incurredOn, amount, who.value],
        )) as Array<{ id: number }>;
        if (duplicates.length > 0) {
          throw new ConflictException({
            key: 'debts.manualDuplicate',
            code: 'DEBT_DUPLICATE',
            args: { name: customerName, date: formatDay(incurredOn), amount: formatAmount(amount) },
          });
        }
      }

      return manager.save(Debt, {
        clubId,
        sessionId: null,
        userId: user.id,
        customerName,
        customerPhone: customerPhone ?? null,
        customerId,
        tableAmount: 0,
        barAmount: 0,
        totalDebt: amount,
        paidAmount: 0,
        remainingDebt: amount,
        description,
        isPaid: false,
        source: 'manual' as const,
        incurredOn,
      });
    });

    // Tranzaksiya muvaffaqiyatli yakunlangach (orqaga qaytgan yozuv izi qolmasin)
    this.auditService?.log({
      action: 'debt.manual_create',
      clubId,
      userId: user.id,
      actorRole: user.role,
      entity: 'debt',
      entityId: created.id,
      meta: {
        amount,
        customerName: created.customerName,
        customerPhone: created.customerPhone,
        customerId: created.customerId,
        incurredOn,
        description,
        duplicateConfirmed: dto.allowDuplicate === true,
      },
    });

    return (await this.debtRepo.findOne({
      where: { id: created.id, clubId },
      relations: { session: true, user: true },
    })) as Debt;
  }

  /** Qarz to'lovlari tarixi (kim, qachon, qancha) */
  async payments(clubId: number, debtId: number) {
    const debt = await this.debtRepo.findOne({ where: { id: debtId, clubId } });
    if (!debt) throw new NotFoundException({ key: 'debts.notFound' });

    return this.dataSource.getRepository(DebtPayment).find({
      where: { debtId, clubId },
      relations: { user: true },
      order: { createdAt: 'DESC' },
    });
  }

  /**
   * Qarz to'lovi:
   *  - Tranzaksiya + qator qulfi (parallel to'lovlar yo'qolmaydi)
   *  - Summa qoldiqdan oshmaydi, manfiy bo'lishi mumkin emas (DTO + shu yerda)
   *  - Har to'lov debt_payments ga alohida yoziladi (kassir bilan) —
   *    tushum hisobotlariga qarz undirilgan pul ham kiradi
   */
  async pay(clubId: number, user: User, debtId: number, dto: PayDebtDto) {
    const { debt: paid, clamp } = await this.dataSource.transaction(async (manager) => {
      const debt = await manager.findOne(Debt, {
        where: { id: debtId, clubId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!debt) throw new NotFoundException({ key: 'debts.notFound' });

      /**
       * OFLAYN TO'LOV (navbatdan kelgan, `offlineAt` bor): pul internetsiz
       * paytda ALLAQACHON olingan. To'lov o'sha paytga yoziladi — busiz u
       * qayta yuborilgan paytdagi smenaga tushib, ikki smenada soxta farq
       * chiqarardi. To'lov qarz yozilishidan oldin bo'la olmaydi (pastki chegara).
       *
       * Qolgan tekshiruvlar ONLAYN bilan AYNAN bir xil va 4xx bilan RAD ETADI:
       * masalan oflayn paytda boshqa kassa shu qarzni to'liq yopgan bo'lsa,
       * ikkinchi to'lov jimgina yozilmaydi — navbatda xato bo'lib turadi va
       * kassir ortiqcha olingan pulni o'zi hal qiladi (pul hech qachon
       * ko'rinmasdan "yutilmaydi").
       */
      const moment = resolveOfflineAt(dto.offlineAt, debt.createdAt);

      if (debt.isPaid) throw new BadRequestException({ key: 'debts.alreadyPaid' });

      const amount = round2(dto.amount);
      if (!Number.isFinite(amount) || amount <= 0) {
        throw new BadRequestException({ key: 'debts.invalidAmount' });
      }
      if (amount > debt.remainingDebt + 0.001) {
        throw new BadRequestException({
          key: 'debts.amountExceedsRemaining',
          args: { remaining: debt.remainingDebt },
        });
      }

      const newPaid = round2(debt.paidAmount + amount);
      const newRemaining = round2(Math.max(0, debt.totalDebt - newPaid));
      const isPaid = newRemaining <= 0;

      await manager.update(Debt, debt.id, {
        paidAmount: newPaid,
        remainingDebt: newRemaining,
        isPaid,
        paidAt: isPaid ? moment.at : null,
      });

      // Qarz to'liq undirilgach sessiya ham "to'langan" bo'ladi: aks holda
      // Excel hisobotidagi "To'langan" ustuni undirilgan sessiyani abadiy
      // "yo'q" deb ko'rsatib turardi. Sessiyada boshqa yopilmagan qarz
      // qolmaganda belgilanadi.
      if (isPaid && debt.sessionId) {
        const stillOpen = await manager.count(Debt, {
          where: { sessionId: debt.sessionId, isPaid: false },
        });
        if (stillOpen === 0) {
          await manager.update(Session, { id: debt.sessionId, clubId }, { isPaid: true });
        }
      }

      await manager.save(DebtPayment, {
        debtId: debt.id,
        clubId,
        userId: user.id,
        amount,
        paymentMethod: dto.paymentMethod ?? PaymentMethod.CASH,
        // Tushum hisobotlari va smena Z-hisoboti `createdAt` bo'yicha yig'adi —
        // oflayn to'lov HAQIQIY olingan vaqtga yoziladi (onlaynda — hozir)
        ...(moment.offline ? { createdAt: moment.at } : {}),
      });

      return {
        debt: await manager.findOne(Debt, { where: { id: debt.id }, relations: { session: true } }),
        clamp: moment.clamped
          ? { requested: dto.offlineAt ?? null, applied: moment.at.toISOString() }
          : null,
      };
    });

    // Kesilgan muhr — kutilmagan holat (klient soati noto'g'ri). Pul vaqtiga
    // ta'sir qilgani uchun tranzaksiya muvaffaqiyatli tugagach iz qoldiriladi.
    if (clamp) {
      this.auditService?.log({
        action: 'debt.offline_time_clamped',
        clubId,
        userId: user.id,
        actorRole: user.role,
        entity: 'debt',
        entityId: debtId,
        meta: clamp,
      });
    }
    return paid;
  }

  /**
   * UNDIRILMAGAN qarzni HISOBDAN CHIQARISH (faqat admin, faqat to'lovsiz
   * qarzlar). To'lov tarixi bor qarz chiqarilmaydi — moliyaviy iz yo'qolmasligi
   * uchun.
   *
   * QATOR O'CHIRILMAYDI (ataylab). Avval bu yerda `DELETE` bor edi va shu
   * sababli o'tgan davr hisoboti keyinchalik o'zgarib ketardi: `debtsCreated`
   * jonli jadvaldan `createdAt` oralig'i bo'yicha hisoblanadi, ya'ni iyulda
   * yozilib avgustda o'chirilgan qarz IYUL hisobotidan ham yo'qolardi.
   * Endi qator saqlanadi, faqat qoldiq nolga tushadi:
   *   - `remainingDebt = 0` -> "joriy qarz" yig'indilari (boshqaruv paneli,
   *     mijoz profili, qarzlar sahifasi) o'zi to'g'ri bo'lib qoladi;
   *   - `isPaid = true`  -> qarz yopilgan hisoblanadi;
   *   - `writtenOff*`    -> qachon, kim, nega.
   *
   * PUL NAZORATI: amal klubning haqiqiy debitor qarzini yo'q qiladi, shuning
   * uchun kim, qaysi mijozning qancha qarzini, nima sababdan chiqargani
   * HAR DOIM audit jurnaliga ham yoziladi.
   */
  async remove(clubId: number, user: User, debtId: number, dto: WriteOffDebtDto = {}) {
    const reason = dto.reason?.trim() || null;

    const removed = await this.dataSource.transaction(async (manager) => {
      const debt = await manager.findOne(Debt, {
        where: { id: debtId, clubId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!debt) throw new NotFoundException({ key: 'debts.notFound' });

      const paymentsCount = await manager.count(DebtPayment, { where: { debtId: debt.id } });
      if (paymentsCount > 0 || debt.paidAmount > 0) {
        throw new BadRequestException({ key: 'debts.hasPayments' });
      }
      // Ikki marta chiqarilmasin (parallel so'rov qulf ostida ushlanadi)
      if (debt.writtenOffAt || debt.isPaid) {
        throw new BadRequestException({ key: 'debts.alreadyPaid' });
      }

      const now = new Date();
      await manager.update(Debt, debt.id, {
        remainingDebt: 0,
        isPaid: true,
        writtenOffAt: now,
        writtenOffReason: reason,
        writtenOffById: user.id,
      });

      // Sessiyada boshqa ochiq qarz qolmagan bo'lsa u ham "to'langan" bo'ladi —
      // `pay()` dagi bilan AYNAN bir xil qoida. Aks holda hisobdan chiqarilgan
      // qarzli sessiya Excel eksportida abadiy "To'langan: Yo'q" bo'lib qolardi.
      if (debt.sessionId) {
        const stillOpen = await manager.count(Debt, {
          where: { sessionId: debt.sessionId, isPaid: false },
        });
        if (stillOpen === 0) {
          await manager.update(Session, { id: debt.sessionId, clubId }, { isPaid: true });
        }
      }

      return {
        totalDebt: debt.totalDebt,
        remainingDebt: debt.remainingDebt,
        customerName: debt.customerName,
        customerPhone: debt.customerPhone,
        sessionId: debt.sessionId,
      };
    });

    // Tranzaksiya muvaffaqiyatli yakunlangach yoziladi (orqaga qaytgan
    // tranzaksiya soxta "hisobdan chiqarildi" yozuvini qoldirmasligi uchun)
    this.auditService?.log({
      action: 'debt.writeoff',
      clubId,
      userId: user.id,
      actorRole: user.role,
      entity: 'debt',
      entityId: debtId,
      meta: { ...removed, reason },
    });

    return true;
  }
}
