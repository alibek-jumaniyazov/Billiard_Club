import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { CRON_LOCK, withCronLock } from '../../common/cron/cron-lock';
import { PlanTiersService } from '../../common/plan-tiers/plan-tiers.service';
import type { TierCode } from '../../common/plan-tiers/tiers';
import { decideShiftAction, shiftScheduleState } from '../../common/time/shift-schedule';
import { safeTimezone } from '../settings/timezones';
import { ShiftsService } from './shifts.service';

interface AutoClubRow {
  clubId: number;
  tier: string;
  timezone: string | null;
  shiftOpenTime: string;
  shiftCloseTime: string;
  shiftOpeningCash: string | number | null;
}

/**
 * AVTOMATIK SMENALAR: har daqiqada avtomatik rejimdagi klublar tekshiriladi va
 * smena jadval bo'yicha ochiladi/yopiladi (qaror — common/time/shift-schedule.ts).
 *
 * Faqat faol (sinov yoki to'langan, muddati o'tmagan) va tarifida "Smena va kassa"
 * bo'lgan klublar. Ko'p instansiyali deploy'da cron bitta instansiyada ishlaydi
 * (advisory lock). Ikki marta ochilish/yopilishdan DB ham himoya qiladi: bitta ochiq
 * smena — unique indeks, yopish — qator qulfi.
 *
 * Telegram xabarlari (smena ochildi/yopildi, yopish kechiktirildi) audit jurnali
 * orqali owner-alerts.service ga boradi — bu yerda alohida yuborilmaydi.
 */
@Injectable()
export class ShiftScheduleService {
  private readonly logger = new Logger(ShiftScheduleService.name);
  private running = false;

  constructor(
    private readonly dataSource: DataSource,
    private readonly shifts: ShiftsService,
    private readonly tiers: PlanTiersService,
  ) {}

  @Cron('15 * * * * *')
  async tick(): Promise<void> {
    // Oldingi yurish tugamagan bo'lsa (sekin DB) — bu daqiqa o'tkazib yuboriladi
    if (this.running) return;
    this.running = true;
    try {
      await withCronLock(this.dataSource, CRON_LOCK.shiftSchedule, async () => {
        await this.runDue(new Date());
      });
    } finally {
      this.running = false;
    }
  }

  /** @returns amal bajarilgan klublar soni (testlar uchun) */
  async runDue(now: Date): Promise<number> {
    const rows = (await this.dataSource.query(
      `SELECT s."clubId", c.tier, s.timezone, s."shiftOpenTime", s."shiftCloseTime", s."shiftOpeningCash"
         FROM settings s
         JOIN clubs c ON c.id = s."clubId"
        WHERE s."shiftMode" = 'auto'
          AND c.status::text IN ('trial', 'active')
          AND (COALESCE(c."subscriptionEndsAt", c."trialEndsAt") IS NULL
               OR COALESCE(c."subscriptionEndsAt", c."trialEndsAt") > $1)
        ORDER BY s."clubId"`,
      [now],
    )) as AutoClubRow[];

    let acted = 0;
    for (const row of rows) {
      try {
        if (!(await this.tiers.hasFeature({ tier: row.tier as TierCode }, 'shifts'))) continue;
        if (await this.runClub(row, now)) acted += 1;
      } catch (err) {
        this.logger.error(`Avtomatik smena (klub ${row.clubId}): ${(err as Error).message}`);
      }
    }
    return acted;
  }

  /**
   * Bitta klub: avval yopish (kerak bo'lsa), keyin ochish. 24 soatlik rejimda yoki
   * kechikkan yopishda ikkalasi bitta tekshiruvda bajariladi — smenalar orasida
   * bo'shliq qolmaydi.
   */
  private async runClub(row: AutoClubRow, now: Date): Promise<boolean> {
    const clubId = Number(row.clubId);
    const tz = safeTimezone(row.timezone);
    const info = { openTime: row.shiftOpenTime, closeTime: row.shiftCloseTime };
    const state = shiftScheduleState(tz, info.openTime, info.closeTime, now);
    if (!state) return false;

    let acted = false;
    for (let step = 0; step < 2; step++) {
      const openShift = await this.shifts.findOpen(clubId);
      const action = decideShiftAction({
        state,
        now,
        openShift,
        openedSinceWindowStart: state.current ? await this.shifts.openedSince(clubId, state.current.start) : true,
        activeSessions: openShift ? await this.shifts.activeSessionsCount(clubId) : 0,
      });

      if (action.type === 'none') break;
      if (action.type === 'open') {
        const opened = await this.shifts.openAuto(clubId, Number(row.shiftOpeningCash ?? 0), info, now);
        acted = acted || opened !== null;
        break;
      }
      if (action.type === 'defer') {
        const activeSessions = await this.shifts.activeSessionsCount(clubId);
        const marked = await this.shifts.markAutoCloseDeferred(clubId, openShift!.id, {
          ...info,
          dueAt: action.dueAt,
          activeSessions,
        });
        acted = acted || marked;
        break;
      }
      // close — keyin yangi smena ochilishi kerakmi, qayta tekshiriladi
      const closed = await this.shifts.closeAuto(clubId, openShift!.id, { ...info, reason: action.reason }, now);
      acted = acted || closed !== null;
      if (!closed) break;
    }
    return acted;
  }
}
