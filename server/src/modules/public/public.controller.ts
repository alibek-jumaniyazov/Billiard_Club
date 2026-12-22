import { Body, Controller, Get, Headers, HttpCode, Optional, Post, Req, Res } from '@nestjs/common';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { Request, Response } from 'express';
import { Lang, Language } from '../../common/decorators/lang.decorator';
import { LicenseService } from '../../common/license/license.service';
import { PlatformConfigService } from '../../common/platform-config/platform-config.service';
import { PlanTiersService } from '../../common/plan-tiers/plan-tiers.service';
import { Public } from '../../common/decorators/public.decorator';
import { t } from '../../common/i18n/messages';
import { AuthService } from '../auth/auth.service';
import { RegisterDto } from './dto/register.dto';
import { PublicService } from './public.service';
import { TrialVerificationService } from './trial-verification.service';
import { OwnerTelegramService } from '../owner-telegram/owner-telegram.service';
import { StartTrialVerificationDto, TrialVerificationStatusDto } from './dto/trial-verification.dto';

@Controller('public')
export class PublicController {
  constructor(
    private readonly publicService: PublicService,
    private readonly authService: AuthService,
    private readonly license: LicenseService,
    private readonly platformConfig: PlatformConfigService,
    private readonly trialVerification: TrialVerificationService,
    private readonly tiers: PlanTiersService,
    @Optional() private readonly ownerTelegram?: OwnerTelegramService,
  ) {}

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60 * 60 * 1000 } })
  @Post('trial-verification/start')
  async startTrialVerification(@Body() dto: StartTrialVerificationDto, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    return { success: true, data: await this.trialVerification.start(dto.website) };
  }

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60 * 1000 } })
  @HttpCode(200)
  @Post('trial-verification/status')
  async trialVerificationStatus(@Body() dto: TrialVerificationStatusDto, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    return { success: true, data: await this.trialVerification.status(dto.id, dto.token) };
  }

  @Public()
  @SkipThrottle() // Telegram shares delivery IPs. The secret authenticates this route.
  @HttpCode(200)
  @Post('trial-verification/telegram/webhook')
  async trialTelegramWebhook(
    @Headers('x-telegram-bot-api-secret-token') secret: string | undefined,
    @Body() update: unknown,
  ) {
    // Umumiy bot: klub egasi buyruqlari, guruhlar va botni bloklash — egasi xizmatiga;
    // telefonni tasdiqlash (/start trial_..., kontakt) — ro'yxatdan o'tish xizmatiga.
    if (this.ownerTelegram?.isSharedUpdate(update)) {
      return this.ownerTelegram.handleWebhook(secret, update);
    }
    // Validate the nested Telegram shape inside the service; never accept browser contact assertions.
    return this.trialVerification.webhook(secret, update as Parameters<TrialVerificationService['webhook']>[1]);
  }

  /** Landing dan ro'yxatdan o'tish — spam himoyasi: soatiga 5 ta urinish */
  @Public()
  @Throttle({ default: { limit: 5, ttl: 60 * 60 * 1000 } })
  @HttpCode(201)
  @Post('register')
  async register(
    @Body() dto: RegisterDto,
    @Lang() lang: Language,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { refreshToken, ...data } = await this.publicService.register(
      dto,
      {
        ip: req.ip ?? null,
        userAgent: (req.headers['user-agent'] as string | undefined) ?? null,
      },
      lang,
    );
    // Avto-login login bilan bir xil: refresh FAQAT httpOnly cookie orqali
    this.authService.setRefreshCookie(res, refreshToken);
    return { success: true, message: t(lang, 'clubs.created'), data };
  }

  /** Landing uchun faol tariflar — autentifikatsiyasiz ochiq ro'yxat */
  @Public()
  @Get('plans')
  async plans() {
    return { success: true, data: await this.publicService.plans() };
  }

  /** Landing uchun tarif darajalari: Standart / Pro / VIP imkoniyatlari va cheklovlari */
  @Public()
  @Get('tiers')
  async tierList() {
    return { success: true, data: await this.tiers.get() };
  }

  /**
   * Oflayn ruxsatnomani tekshirish uchun OCHIQ kalit.
   *
   * Ochiq kalit — sir emas: u bilan faqat TEKSHIRISH mumkin, imzolash emas.
   * Klient uni bir marta oladi va saqlaydi; internetsiz ishga tushganda
   * saqlangan ruxsatnomani shu kalit bilan tekshiradi.
   */
  @Public()
  @Get('license-key')
  licenseKey() {
    return { success: true, data: this.license.publicKey() };
  }

  /**
   * Landing uchun ommaviy sozlamalar.
   *
   * Hozircha faqat sinov muddati — lekin u MUHIM: landing matnlari
   * ("7 kun bepul") ilgari qat'iy yozilgan edi va superadmin muddatni
   * o'zgartirsa sayt YOLG'ON va'da berib qolardi. Endi matn shu qiymatdan
   * yig'iladi, ya'ni sayt va tizim hech qachon bir-biriga zid bo'lmaydi.
   *
   * Eslatma chegaralari bu yerda ATAYLAB yo'q — ular ichki jarayon
   * sozlamasi va tashqi dunyoga hech qanday aloqasi yo'q.
   */
  @Public()
  @Get('config')
  async config() {
    const { trialDays, newYearDecor, cameraBeta } = await this.platformConfig.get();
    // newYearDecor — faqat bezak (qor) ruxsati; aksiya holati bu yerda YO'Q,
    // u faqat klub egasiga /subscription/promo orqali beriladi
    return {
      success: true,
      data: { trialDays, newYearDecor, cameraBeta, trialVerification: this.trialVerification.availability() },
    };
  }
}
