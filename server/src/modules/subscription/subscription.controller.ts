import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Lang, Language } from '../../common/decorators/lang.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { SkipSubscription } from '../../common/decorators/skip-subscription.decorator';
import { t } from '../../common/i18n/messages';
import { UserRole } from '../../entities/enums';
import { User } from '../../entities/user.entity';
import { ListMyInvoicesQueryDto, PurchaseDto } from './dto/subscription.dto';
import { SubscriptionService } from './subscription.service';
import { PromoService } from './promo.service';

/**
 * Klub egasi (admin) uchun obuna sahifasi API si.
 * MUHIM: barcha endpointlar @SkipSubscription — muddati tugagan (LOCKED)
 * klub egasi ham obuna sotib olishi kerak. Shu sababli klub konteksti
 * request.clubId dan emas, JWT foydalanuvchisining clubId sidan olinadi
 * (SubscriptionGuard skip qilinganda request.clubId o'rnatilmaydi).
 */
@Roles(UserRole.ADMIN)
@SkipSubscription()
@Controller('subscription')
export class SubscriptionController {
  constructor(
    private readonly subscriptionService: SubscriptionService,
    private readonly promoService: PromoService,
  ) {}

  /** Obuna holati: muddatlar, qolgan kunlar, joriy/oxirgi faktura, faol tarif */
  @Get()
  async status(@CurrentUser() user: User) {
    const data = await this.subscriptionService.status(this.clubIdOf(user));
    return { success: true, data };
  }

  /** Faol tariflar katalogi (uz+ru maydonlar birga, klient tanlaydi) */
  @Get('plans')
  async plans() {
    const data = await this.subscriptionService.plans();
    return { success: true, data };
  }

  /** Tarif darajalari: har birining imkoniyatlari va cheklovlari (taqqoslash jadvali uchun) */
  @Get('tiers')
  async tiers() {
    return { success: true, data: await this.subscriptionService.tiers() };
  }

  /** To'lov so'rovi: PENDING hisob-faktura yaratiladi, superadmin xabardor qilinadi */
  @Post('purchase')
  async purchase(@CurrentUser() user: User, @Body() dto: PurchaseDto, @Lang() lang: Language) {
    const data = await this.subscriptionService.purchase(this.clubIdOf(user), dto);
    return { success: true, message: t(lang, 'subscription.purchaseCreated'), data };
  }

  /**
   * Obuna tarixi: sotib olingan tariflar, aksiya sovg'alari, administrator
   * qo'shgan muddatlar va bepul sinov — qachon, qancha kunga, qancha summaga.
   */
  @Get('history')
  async history(@CurrentUser() user: User) {
    return { success: true, data: await this.promoService.history(this.clubIdOf(user)) };
  }

  /** Yangi yil charxpalagi holati (aksiya o'chiq bo'lsa — { active: false }) */
  @Get('promo')
  async promo(@CurrentUser() user: User) {
    return { success: true, data: await this.promoService.status(this.clubIdOf(user)) };
  }

  /** Charxpalakni aylantirish — mavsumda bir marta; yutuq obunaga darhol qo'shiladi */
  @Post('promo/spin')
  @HttpCode(200)
  async spin(@CurrentUser() user: User, @Lang() lang: Language) {
    const data = await this.promoService.spin(this.clubIdOf(user), user.id ?? null);
    return { success: true, message: t(lang, 'promo.won', { days: data.days }), data };
  }

  /** O'z hisob-fakturalari tarixi (sahifalangan) */
  @Get('invoices')
  async invoices(@CurrentUser() user: User, @Query() query: ListMyInvoicesQueryDto) {
    const { data, pagination } = await this.subscriptionService.myInvoices(
      this.clubIdOf(user),
      query,
    );
    return { success: true, data, pagination };
  }

  /** O'zining PENDING fakturasini bekor qilish */
  @Delete('invoices/:id')
  async cancelInvoice(
    @CurrentUser() user: User,
    @Param('id', ParseIntPipe) id: number,
    @Lang() lang: Language,
  ) {
    const data = await this.subscriptionService.cancelMyInvoice(this.clubIdOf(user), id);
    return { success: true, message: t(lang, 'subscription.invoiceCancelled'), data };
  }

  /** Admin foydalanuvchining klubi — kontekst bo'lmasa rad etiladi */
  private clubIdOf(user: User): number {
    if (!user?.clubId) {
      throw new ForbiddenException({ key: 'subscription.clubContextRequired' });
    }
    return user.clubId;
  }
}
