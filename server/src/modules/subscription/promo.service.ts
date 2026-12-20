import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { PlatformConfigService } from '../../common/platform-config/platform-config.service';
import { Club } from '../../entities/club.entity';
import { ContractType } from '../../entities/contract.entity';
import { ClubStatus } from '../../entities/enums';
import { PromoSpin } from '../../entities/promo-spin.entity';
import { TelegramService } from '../../telegram/telegram.service';
import { ClubsService } from '../clubs/clubs.service';
import { DAY_MS } from './billing.util';
import { newYearCampaign, pickPrize, WHEEL_SEGMENTS } from './promo-wheel';

/** Aksiyada qatnasha olmaslik sababi */
export type PromoIneligibleReason = 'trial' | 'blocked';

/**
 * "Haqiqiy" (to'lov qilgan) klub: sinovda emas, bloklanmagan va kamida bir marta
 * obuna olgan (subscriptionEndsAt faqat to'lov/shartnoma/uzaytirishda yoziladi —
 * sinovdagi klubda u bo'sh). Obunasi tugagan, lekin ilgari to'lagan klub ham
 * qatnashadi — sovg'a kunlari uni qaytadan ochadi.
 */
export const promoIneligibleReason = (
  club: Pick<Club, 'status' | 'subscriptionEndsAt'>,
): PromoIneligibleReason | null => {
  if (club.status === ClubStatus.BLOCKED) return 'blocked';
  if (club.status === ClubStatus.TRIAL || !club.subscriptionEndsAt) return 'trial';
  return null;
};

/** Obuna tarixidagi bitta yozuv */
export interface SubscriptionHistoryEntry {
  id: string;
  /** trial — bepul sinov, plan — sotib olingan tarif, promo — aksiya sovg'asi, manual — administrator qo'shgan */
  kind: 'trial' | 'plan' | 'promo' | 'manual';
  startDate: Date;
  endDate: Date;
  days: number;
  amount: number;
  createdAt: Date;
  planNameUz: string | null;
  planNameRu: string | null;
  tier: string | null;
  invoiceNumber: string | null;
  paymentMethod: string | null;
  prizeCode: string | null;
  notes: string | null;
}

/**
 * Yangi yil aksiyasi (charxpalak) va klubning obuna tarixi.
 *
 * Aylantirish oqimi bitta tranzaksiyada: klub qatori qulflanadi → shu mavsumda
 * aylantirilmaganligi tekshiriladi → yutuq serverda tanlanadi → kunlar umumiy
 * shartnoma yo'li (ClubsService.applyContractInTransaction, summa 0) bilan
 * obunaga qo'shiladi → aylantirish yoziladi. (clubId, campaign) noyob kaliti —
 * oxirgi himoya: ikki qurilmadan bir vaqtda bosilsa ham ikkinchisi rad etiladi.
 */
@Injectable()
export class PromoService {
  private readonly logger = new Logger(PromoService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly platformConfig: PlatformConfigService,
    private readonly clubsService: ClubsService,
    private readonly telegram: TelegramService,
  ) {}

  /** Charxpalak holati: faolmi, klub qatnasha oladimi, avval nima yutgan */
  async status(clubId: number) {
    const config = await this.platformConfig.get();
    if (!config.newYearPromo) return { active: false as const };

    const campaign = newYearCampaign();
    const club = await this.dataSource.getRepository(Club).findOne({ where: { id: clubId } });
    if (!club) throw new NotFoundException({ key: 'subscription.clubNotFound' });

    const spin = await this.dataSource
      .getRepository(PromoSpin)
      .findOne({ where: { clubId, campaign } });

    return {
      active: true as const,
      campaign,
      eligible: promoIneligibleReason(club) === null,
      reason: promoIneligibleReason(club),
      // Faqat ko'rinish: kod va kunlar. Ehtimollar bu yerda YO'Q.
      segments: WHEEL_SEGMENTS.map((s) => ({ code: s.code, days: s.days, vip: !!s.vip })),
      spin: spin ? this.toSpinView(spin) : null,
    };
  }

  /** Charxpalakni aylantirish — mavsumda bir marta */
  async spin(clubId: number, userId: number | null) {
    const config = await this.platformConfig.get();
    if (!config.newYearPromo) throw new BadRequestException({ key: 'promo.inactive' });
    const campaign = newYearCampaign();

    let result: { spin: PromoSpin; club: Club; endsAt: Date };
    try {
      result = await this.dataSource.transaction(async (manager) => {
        const club = await manager.findOne(Club, {
          where: { id: clubId },
          lock: { mode: 'pessimistic_write' },
        });
        if (!club) throw new NotFoundException({ key: 'subscription.clubNotFound' });

        const reason = promoIneligibleReason(club);
        if (reason === 'blocked') throw new ForbiddenException({ key: 'promo.notEligibleBlocked' });
        if (reason === 'trial') throw new ForbiddenException({ key: 'promo.notEligibleTrial' });

        const existing = await manager.findOne(PromoSpin, { where: { clubId, campaign } });
        if (existing) throw new ConflictException({ key: 'promo.alreadySpun' });

        const { segment } = pickPrize();
        const contract = await this.clubsService.applyContractInTransaction(manager, clubId, {
          type: ContractType.CUSTOM,
          amount: 0,
          durationDays: segment.days,
          notes: `Yangi yil aksiyasi: +${segment.days} kun`,
        });

        const spin = await manager.save(PromoSpin, {
          clubId,
          campaign,
          prizeCode: segment.code,
          days: segment.days,
          contractId: contract.id,
          userId,
        });
        return { spin, club, endsAt: contract.endDate };
      });
    } catch (err) {
      // Parallel ikkinchi bosish: noyob kalit buzildi — "allaqachon aylantirilgan"
      if ((err as { code?: string })?.code === '23505') {
        throw new ConflictException({ key: 'promo.alreadySpun' });
      }
      throw err;
    }

    this.logger.log(
      `Yangi yil aksiyasi: klub #${clubId} +${result.spin.days} kun (${result.spin.prizeCode})`,
    );
    void this.telegram.notify(
      'payment',
      [
        '🎄 <b>Yangi yil aksiyasi — charxpalak</b>',
        '',
        `🏢 Klub: <b>${this.escapeHtml(result.club.name)}</b>`,
        `🎁 Yutuq: +${result.spin.days} kun`,
        `📅 Yangi muddat: ${result.endsAt.toLocaleDateString('uz-UZ')}`,
      ].join('\n'),
    );

    return { ...this.toSpinView(result.spin), subscriptionEndsAt: result.endsAt };
  }

  /**
   * Klubning butun obuna tarixi — eng yangisi birinchi: sotib olingan tariflar
   * (faktura raqami, to'lov usuli bilan), aksiya sovg'alari, administrator
   * qo'shgan shartnomalar va boshidagi bepul sinov.
   */
  async history(clubId: number) {
    const club = await this.dataSource.getRepository(Club).findOne({ where: { id: clubId } });
    if (!club) throw new NotFoundException({ key: 'subscription.clubNotFound' });

    const rows = (await this.dataSource.query(
      `SELECT c.id, c.amount, c."startDate", c."endDate", c.notes, c."createdAt",
              i.number AS "invoiceNumber", i."paymentMethod",
              p."nameUz" AS "planNameUz", p."nameRu" AS "planNameRu", p.tier,
              s."prizeCode"
         FROM contracts c
         LEFT JOIN LATERAL (
              SELECT number, "paymentMethod", "planId" FROM invoices
               WHERE "contractId" = c.id AND status = 'paid'
               ORDER BY id DESC LIMIT 1
         ) i ON true
         LEFT JOIN plans p ON p.id = i."planId"
         LEFT JOIN promo_spins s ON s."contractId" = c.id
        WHERE c."clubId" = $1
        ORDER BY c."startDate" DESC, c.id DESC
        LIMIT 500`,
      [clubId],
    )) as Array<Record<string, unknown>>;

    const entries: SubscriptionHistoryEntry[] = rows.map((r) => {
      const startDate = new Date(r.startDate as string);
      const endDate = new Date(r.endDate as string);
      const kind: SubscriptionHistoryEntry['kind'] = r.prizeCode
        ? 'promo'
        : r.invoiceNumber
          ? 'plan'
          : 'manual';
      return {
        id: `c${r.id as number}`,
        kind,
        startDate,
        endDate,
        days: daysBetween(startDate, endDate),
        amount: Number(r.amount ?? 0),
        createdAt: new Date(r.createdAt as string),
        planNameUz: (r.planNameUz as string) ?? null,
        planNameRu: (r.planNameRu as string) ?? null,
        tier: (r.tier as string) ?? null,
        invoiceNumber: (r.invoiceNumber as string) ?? null,
        paymentMethod: (r.paymentMethod as string) ?? null,
        prizeCode: (r.prizeCode as string) ?? null,
        notes: (r.notes as string) ?? null,
      };
    });

    // Bepul sinov — klub yaratilgandan sinov tugashigacha (eng oxirida, eng eskisi)
    if (club.trialEndsAt) {
      const start = new Date(club.createdAt);
      const end = new Date(club.trialEndsAt);
      if (end.getTime() > start.getTime()) {
        entries.push({
          id: 'trial',
          kind: 'trial',
          startDate: start,
          endDate: end,
          days: daysBetween(start, end),
          amount: 0,
          createdAt: start,
          planNameUz: null,
          planNameRu: null,
          tier: null,
          invoiceNumber: null,
          paymentMethod: null,
          prizeCode: null,
          notes: null,
        });
      }
    }

    const sum = (pick: (e: SubscriptionHistoryEntry) => number) =>
      entries.reduce((acc, e) => acc + pick(e), 0);
    return {
      entries,
      totals: {
        count: entries.length,
        days: sum((e) => e.days),
        paidDays: sum((e) => (e.kind === 'plan' || e.kind === 'manual' ? e.days : 0)),
        bonusDays: sum((e) => (e.kind === 'promo' || e.kind === 'trial' ? e.days : 0)),
        amount: sum((e) => e.amount),
      },
    };
  }

  private toSpinView(spin: PromoSpin) {
    return {
      prizeCode: spin.prizeCode,
      days: spin.days,
      segmentIndex: WHEEL_SEGMENTS.findIndex((s) => s.code === spin.prizeCode),
      createdAt: spin.createdAt,
    };
  }

  private escapeHtml(text: string): string {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
}

/** Ikki sana orasidagi to'liq kunlar (soat mintaqasi siljishiga chidamli yaxlitlash) */
const daysBetween = (start: Date, end: Date): number =>
  Math.max(0, Math.round((end.getTime() - start.getTime()) / DAY_MS));
