import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ClubId } from '../../common/decorators/club-id.decorator';
import { CurrentClub } from '../../common/decorators/current-club.decorator';
import { PlanTiersService } from '../../common/plan-tiers/plan-tiers.service';
import { Club } from '../../entities/club.entity';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Lang, Language } from '../../common/decorators/lang.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { t } from '../../common/i18n/messages';
import { UserRole } from '../../entities/enums';
import { User } from '../../entities/user.entity';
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
import { SessionsService } from './sessions.service';

@Controller('sessions')
export class SessionsController {
  constructor(
    private readonly sessionsService: SessionsService,
    private readonly tiers: PlanTiersService,
  ) {}

  @Get()
  async findAll(@ClubId() clubId: number, @Query() query: ListSessionsQueryDto) {
    const { data, pagination } = await this.sessionsService.findAll(clubId, query);
    return { success: true, data, pagination };
  }

  /** Chek oldindan ko'rish — yakunlamasdan joriy sekundlik summalar (checkout modal) */
  @Get(':id/receipt')
  async receipt(@ClubId() clubId: number, @Param('id', ParseIntPipe) id: number) {
    const data = await this.sessionsService.receipt(clubId, id);
    return { success: true, data };
  }

  @Get(':id')
  async findOne(@ClubId() clubId: number, @Param('id', ParseIntPipe) id: number) {
    const data = await this.sessionsService.findOne(clubId, id);
    return { success: true, data };
  }

  @Roles(UserRole.SUPERADMIN, UserRole.ADMIN, UserRole.KASSIR, UserRole.OPERATOR)
  @Post('start')
  async start(
    @ClubId() clubId: number,
    @CurrentUser() user: User,
    @Body() dto: StartSessionDto,
    @Lang() lang: Language,
  ) {
    const data = await this.sessionsService.start(clubId, user, dto);
    return { success: true, message: t(lang, 'sessions.started'), data };
  }

  /**
   * Hisob-kitob (o'yinni yakunlash) — admin, kassir va operator.
   * Operator kassir bilan bir xil: summani qo'lda tuzatish faqat admin uchun
   * (sessions.service.ts: end), o'yinni bekor qilish va smena — admin/kassir.
   */
  @Roles(UserRole.SUPERADMIN, UserRole.ADMIN, UserRole.KASSIR, UserRole.OPERATOR)
  @HttpCode(200)
  @Put(':id/end')
  async end(
    @ClubId() clubId: number,
    @CurrentUser() user: User,
    @CurrentClub() club: Club | undefined,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EndSessionDto,
    @Lang() lang: Language,
  ) {
    // Qarzga yozish — "Qarzlar daftari" imkoniyati (tarif). Superadmin tekshirilmaydi.
    if (dto.isDebt === true && club && user.role !== UserRole.SUPERADMIN) {
      try {
        await this.tiers.assertFeature(club, 'debts');
      } catch (err) {
        // OFLAYN navbatdan kelgan qarz: 403 ni navbat VAQTINCHALIK deb qayta-qayta
        // yuboradi va urinishlar tugagach BUTUN navbatni to'xtatadi. Tarif rad
        // etgani esa doimiy sabab — 400 bilan darhol "xato" bo'lib ko'rinsin va
        // faqat shu o'yinga bog'liq amallar kutsin (xabar va kod o'zgarmaydi)
        if (dto.offlineAt !== undefined && err instanceof ForbiddenException) {
          throw new BadRequestException(err.getResponse());
        }
        throw err;
      }
    }
    const data = await this.sessionsService.end(clubId, user, id, dto);
    return {
      success: true,
      message: t(lang, data.isDebt ? 'sessions.endedWithDebt' : 'sessions.ended'),
      data,
    };
  }

  @Roles(UserRole.SUPERADMIN, UserRole.ADMIN, UserRole.KASSIR, UserRole.OPERATOR)
  @HttpCode(200)
  @Put(':id/pause')
  async pause(
    @ClubId() clubId: number,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: OfflineAtDto,
    @Lang() lang: Language,
  ) {
    const data = await this.sessionsService.pause(clubId, id, dto);
    return { success: true, message: t(lang, 'sessions.paused'), data };
  }

  @Roles(UserRole.SUPERADMIN, UserRole.ADMIN, UserRole.KASSIR, UserRole.OPERATOR)
  @HttpCode(200)
  @Put(':id/resume')
  async resume(
    @ClubId() clubId: number,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: OfflineAtDto,
    @Lang() lang: Language,
  ) {
    const data = await this.sessionsService.resume(clubId, id, dto);
    return { success: true, message: t(lang, 'sessions.resumed'), data };
  }

  /**
   * O'yin vaqti cheklovini o'zgartirish: belgilangan vaqt ("+30 daqiqa"),
   * summa limiti yoki cheklovni olib tashlash — pulga ta'sir qilmaydi
   */
  @Roles(UserRole.SUPERADMIN, UserRole.ADMIN, UserRole.KASSIR, UserRole.OPERATOR)
  @HttpCode(200)
  @Put(':id/plan')
  async updatePlan(
    @ClubId() clubId: number,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdatePlanDto,
    @Lang() lang: Language,
  ) {
    const data = await this.sessionsService.updatePlan(clubId, id, dto);
    const key = data.limitAmount != null ? 'sessions.limitUpdated' : 'sessions.planUpdated';
    return { success: true, message: t(lang, key), data };
  }

  /**
   * Sessiyani boshqa stolga ko'chirish — faqat faol sessiya. Oflayn navbatdan
   * (`offlineAt` bilan) kelganda vaqt o'sha paytda bo'linadi va audit yoziladi.
   */
  @Roles(UserRole.SUPERADMIN, UserRole.ADMIN, UserRole.KASSIR, UserRole.OPERATOR)
  @HttpCode(200)
  @Post(':id/transfer')
  async transfer(
    @ClubId() clubId: number,
    @CurrentUser() user: User,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: TransferSessionDto,
    @Lang() lang: Language,
  ) {
    const data = await this.sessionsService.transfer(clubId, id, dto, user);
    return { success: true, message: t(lang, 'sessions.transferred'), data };
  }

  /**
   * To'lov turini tuzatish (o'yinlar tarixi): yakunlangan o'yinda olingan pulning
   * usuli o'zgaradi (naqd ↔ karta ↔ o'tkazma), summasi emas. Pul izi o'zgarishi —
   * bekor qilish kabi faqat admin va kassir; kassir chegaralari servisda (yopilgan
   * smena va eski o'yin — faqat admin). Har o'zgarish audit jurnaliga yoziladi.
   */
  @Roles(UserRole.SUPERADMIN, UserRole.ADMIN, UserRole.KASSIR)
  @HttpCode(200)
  @Put(':id/payments')
  async updatePayments(
    @ClubId() clubId: number,
    @CurrentUser() user: User,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateSessionPaymentsDto,
    @Lang() lang: Language,
  ) {
    const data = await this.sessionsService.updatePayments(clubId, user, id, dto);
    return {
      success: true,
      message: t(lang, data.changed ? 'sessions.paymentsUpdated' : 'sessions.paymentsUnchanged'),
      data,
    };
  }

  /**
   * Bekor qilish — hisobni nolga tushiradi, shuning uchun HAR DOIM audit
   * jurnaliga yoziladi; kassir faqat qisqa va barsiz sessiyani bekor qila oladi
   * (servis ichida tekshiriladi).
   */
  @Roles(UserRole.SUPERADMIN, UserRole.ADMIN, UserRole.KASSIR)
  @HttpCode(200)
  @Put(':id/cancel')
  async cancel(
    @ClubId() clubId: number,
    @CurrentUser() user: User,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CancelSessionDto,
    @Lang() lang: Language,
  ) {
    const data = await this.sessionsService.cancel(clubId, user, id, dto);
    return { success: true, message: t(lang, 'sessions.cancelled'), data };
  }
}
