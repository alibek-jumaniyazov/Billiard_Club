import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Ip,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
  BadRequestException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { ClubId } from '../../common/decorators/club-id.decorator';
import { Lang, Language } from '../../common/decorators/lang.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { SkipSubscription } from '../../common/decorators/skip-subscription.decorator';
import { USER_THROTTLER, UserThrottlerGuard } from '../../common/guards/user-throttler.guard';
import { t } from '../../common/i18n/messages';
import { UserRole } from '../../entities/enums';
import { CameraMediaService } from './camera-media.service';
import { CameraPlaybackService } from './camera-playback.service';
import { CameraUploadsService, UPLOAD_CHUNK_BYTES } from './camera-uploads.service';
import { CamerasService } from './cameras.service';
import {
  BeginPartUploadDto,
  CameraAgentReportDto,
  PlayVideoPartDto,
  SessionVideosQueryDto,
  UpdateCameraSettingsDto,
} from './dto/cameras.dto';
import { ReplayBotService } from './replay-bot.service';

/**
 * «Kameralar (beta)» — klub admini: video yozuvchi kompyuterni ulash, sozlamalar.
 * O'yinlar tarixidagi video holati — tarixni ko'ra oladigan barcha xodimlarga.
 */
@Controller('cameras')
export class CamerasController {
  constructor(
    private readonly cameras: CamerasService,
    private readonly playback: CameraPlaybackService,
  ) {}

  @Roles(UserRole.ADMIN)
  @Get()
  async overview(@ClubId() clubId: number) {
    return { success: true, data: await this.cameras.overview(clubId) };
  }

  /** Kompyuterni ulash: bir martalik token (desktop dastur o'zi saqlaydi, sahifaga qaytmaydi) */
  @Roles(UserRole.ADMIN)
  @Throttle({ [USER_THROTTLER]: { limit: 20, ttl: 60 * 60 * 1000 } })
  @UseGuards(UserThrottlerGuard)
  @Post('token')
  async token(@ClubId() clubId: number) {
    return { success: true, data: await this.cameras.issueToken(clubId) };
  }

  @Roles(UserRole.ADMIN)
  @Patch()
  async update(@ClubId() clubId: number, @Body() dto: UpdateCameraSettingsDto, @Lang() lang: Language) {
    const data = await this.cameras.updateSettings(clubId, dto);
    return { success: true, message: t(lang, 'cameras.settingsSaved'), data };
  }

  @Roles(UserRole.ADMIN)
  @Delete('agent')
  async disconnect(@ClubId() clubId: number, @Lang() lang: Language) {
    await this.cameras.disconnect(clubId);
    return { success: true, message: t(lang, 'cameras.disconnected'), data: null };
  }

  @Roles(UserRole.SUPERADMIN, UserRole.ADMIN, UserRole.KASSIR, UserRole.OPERATOR)
  @Get('videos')
  async videos(@ClubId() clubId: number, @Query() query: SessionVideosQueryDto) {
    const ids = query.sessionIds.split(',').map(Number);
    return { success: true, data: await this.cameras.sessionVideos(clubId, ids) };
  }

  /**
   * Saytdagi pleyer: qism tayyor bo'lsa — imzoli havola, aks holda klub kompyuteridan
   * so'raladi va holat qaytadi. Pleyer tayyor bo'lguncha 1–2 soniyada takrorlaydi —
   * shu sabab IP bo'yicha umumiy limit emas, foydalanuvchi bo'yicha alohida limit.
   */
  @Roles(UserRole.SUPERADMIN, UserRole.ADMIN, UserRole.KASSIR, UserRole.OPERATOR)
  @SkipThrottle()
  @Throttle({ [USER_THROTTLER]: { limit: 150, ttl: 60_000 } })
  @UseGuards(UserThrottlerGuard)
  @HttpCode(200)
  @Post('videos/:sessionId/play')
  async play(
    @ClubId() clubId: number,
    @Param('sessionId', ParseIntPipe) sessionId: number,
    @Body() dto: PlayVideoPartDto,
  ) {
    return { success: true, data: await this.playback.play(clubId, sessionId, dto.clipId, dto.part) };
  }

  /** Mijoz so'rovi bilan o'yin videosini o'chirish (maxfiylik) */
  @Roles(UserRole.ADMIN)
  @Delete('videos/:sessionId')
  async deleteVideo(
    @ClubId() clubId: number,
    @Param('sessionId', ParseIntPipe) sessionId: number,
    @Lang() lang: Language,
  ) {
    await this.cameras.deleteVideo(clubId, sessionId);
    return { success: true, message: t(lang, 'cameras.videoDeleted'), data: null };
  }
}

/** Uzun-polling: holat o'zgarmasa javob shuncha ushlanadi */
const LONG_POLL_MS = 25_000;
const MIN_HOLD_MS = 1000;
/** Bitta klub uchun bir vaqtda ushlanadigan uzun-pollinglar */
const MAX_HELD_POLLS_PER_CLUB = 2;

/**
 * Video yozuvchi (klub kompyuteridagi desktop dastur) protokoli.
 *
 * Yozuvchi serverga O'ZI chiqadi (outbound HTTPS) — router sozlash, port ochish kerak
 * emas. Autentifikatsiya: X-Camera-Token sarlavhasi (sha256 xeshi bazada).
 * @SkipSubscription — obuna holati xizmat ichida hisobga olinadi (yozuvchi xato bilan
 * aylanib qolmasin); @Throttle — IP bo'yicha cheklov.
 */
@Public()
@SkipSubscription()
@Controller('camera-agent')
export class CameraAgentController {
  private readonly heldPolls = new Map<number, number>();

  constructor(
    private readonly cameras: CamerasService,
    private readonly uploads: CameraUploadsService,
  ) {}

  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('state')
  async state(
    @Headers('x-camera-token') token: string | undefined,
    @Query('v') clientVersion: string | undefined,
    @Query('hold') holdRaw: string | undefined,
    @Ip() ip: string,
  ) {
    const agent = await this.cameras.requireAgent(token);
    await this.cameras.touchAgent(agent, ip);
    const clubId = agent.clubId;
    const hold = Number(holdRaw);
    const holdMs = Number.isFinite(hold) && hold > 0 ? Math.min(LONG_POLL_MS, Math.max(MIN_HOLD_MS, Math.round(hold))) : LONG_POLL_MS;
    const deadline = Date.now() + holdMs;

    let state = await this.cameras.agentState(agent);
    const held = (this.heldPolls.get(clubId) ?? 0) < MAX_HELD_POLLS_PER_CLUB;
    if (held) this.heldPolls.set(clubId, (this.heldPolls.get(clubId) ?? 0) + 1);
    try {
      while (held && clientVersion && state.version === clientVersion && Date.now() < deadline) {
        await this.cameras.waitForChange(clubId, Math.min(5000, Math.max(0, deadline - Date.now())));
        state = await this.cameras.agentState(agent);
      }
    } finally {
      if (held) {
        const left = (this.heldPolls.get(clubId) ?? 1) - 1;
        if (left > 0) this.heldPolls.set(clubId, left);
        else this.heldPolls.delete(clubId);
      }
    }
    return { success: true, data: { version: state.version, serverNow: new Date().toISOString(), ...state.payload } };
  }

  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @HttpCode(200)
  @Post('report')
  async report(
    @Headers('x-camera-token') token: string | undefined,
    @Body() dto: CameraAgentReportDto,
    @Ip() ip: string,
  ) {
    const agent = await this.cameras.requireAgent(token);
    return { success: true, data: await this.cameras.agentReport(agent, dto, ip) };
  }

  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @HttpCode(200)
  @Post('uploads')
  async begin(@Headers('x-camera-token') token: string | undefined, @Body() dto: BeginPartUploadDto) {
    const agent = await this.cameras.requireAgent(token);
    return { success: true, data: await this.uploads.begin(agent, dto) };
  }

  @Throttle({ default: { limit: 240, ttl: 60_000 } })
  @Put('uploads/:uploadId')
  @UseInterceptors(FileInterceptor('chunk', { limits: { fileSize: UPLOAD_CHUNK_BYTES } }))
  async chunk(
    @Headers('x-camera-token') token: string | undefined,
    @Param('uploadId') uploadId: string,
    @Query('offset') offsetRaw: string | undefined,
    @UploadedFile() chunk: { buffer?: Buffer } | undefined,
  ) {
    const agent = await this.cameras.requireAgent(token);
    if (!chunk?.buffer) throw new BadRequestException({ message: 'chunk_required', code: 'chunk_required' });
    const offset = Number(offsetRaw ?? 0);
    return { success: true, data: this.uploads.appendChunk(agent, uploadId, offset, chunk.buffer) };
  }

  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @HttpCode(200)
  @Post('uploads/:uploadId/complete')
  async complete(@Headers('x-camera-token') token: string | undefined, @Param('uploadId') uploadId: string) {
    const agent = await this.cameras.requireAgent(token);
    return { success: true, data: this.uploads.complete(agent, uploadId) };
  }
}

/**
 * Saytdagi pleyer uchun video oqimi. `<video>` sarlavha yubora olmaydi — kirish IMZOLI
 * havola bilan (klub, bo'lak, qism va muddat HMAC bilan bog'langan, bir necha soat).
 * Express `sendFile` Range (206), ETag va shartli so'rovlarni o'zi bajaradi — oldinga-
 * orqaga o'tkazish butun faylni qayta yuklamaydi.
 */
@Public()
@SkipSubscription()
@SkipThrottle()
@Controller('camera-media')
export class CameraMediaController {
  constructor(private readonly media: CameraMediaService) {}

  @Get(':token')
  stream(@Param('token') token: string, @Query('download') download: string | undefined, @Res() res: Response): void {
    const entry = this.media.resolve(token);
    if (!entry) {
      res.status(404).json({ success: false, message: 'video_not_found' });
      return;
    }
    res.setHeader('Cache-Control', 'private, max-age=3600');
    // Havola imzoli — API boshqa domenda bo'lsa ham (VITE_API_BASE_URL) pleyer o'ynay olsin
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Content-Disposition', download === '1' ? 'attachment' : 'inline');
    res.sendFile(entry.file, { acceptRanges: true, cacheControl: false, headers: { 'Content-Type': 'video/mp4' } }, (err) => {
      // Ko'rish to'xtatildi / oldinga o'tkazildi — brauzer so'rovni uzadi, bu xato emas
      if (err && !res.headersSent) res.status(404).end();
    });
  }
}

/**
 * O'yin videosi boti webhooki — ommaviy marshrut, maxfiy sarlavha
 * (X-Telegram-Bot-Api-Secret-Token) bilan tekshiriladi.
 */
@Controller('public/replay-telegram')
export class ReplayBotWebhookController {
  constructor(private readonly bot: ReplayBotService) {}

  @Public()
  @SkipSubscription()
  @SkipThrottle()
  @HttpCode(200)
  @Post('webhook')
  async webhook(@Headers('x-telegram-bot-api-secret-token') secret: string | undefined, @Body() update: unknown) {
    return this.bot.handleWebhook(secret, update);
  }
}
