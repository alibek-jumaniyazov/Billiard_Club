import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CameraAgent } from '../../entities/camera-agent.entity';
import { SessionVideoClip } from '../../entities/session-video-clip.entity';
import { SessionVideo } from '../../entities/session-video.entity';
import { CameraMediaService } from './camera-media.service';
import { CameraPlaybackService } from './camera-playback.service';
import { CameraUploadsService } from './camera-uploads.service';
import {
  CameraAgentController,
  CameraMediaController,
  CamerasController,
  ReplayBotWebhookController,
} from './cameras.controller';
import { CamerasService } from './cameras.service';
import { ReplayBotService } from './replay-bot.service';

/**
 * O'YIN VIDEOSI (kameralar, sinov rejimi): o'yin boshidan oxirigacha stol kamerasi
 * yozuvi, kod bilan Telegram botdan olish va o'yin tarixidagi pleyerda ko'rish.
 * Sessiyalar moduli CamerasService ni
 * ixtiyoriy (@Optional) oladi — bu modul o'chirilsa ham o'yin oqimi aynan avvalgidek.
 */
@Module({
  imports: [TypeOrmModule.forFeature([CameraAgent, SessionVideo, SessionVideoClip])],
  controllers: [CamerasController, CameraAgentController, CameraMediaController, ReplayBotWebhookController],
  providers: [CameraMediaService, CamerasService, ReplayBotService, CameraUploadsService, CameraPlaybackService],
  exports: [CamerasService],
})
export class CamerasModule {}
