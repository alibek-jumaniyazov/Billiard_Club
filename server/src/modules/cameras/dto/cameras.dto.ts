import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

/* ============================================================ Admin (klub) */

export class UpdateCameraSettingsDto {
  /** «Video yozish» kaliti (o'chirilsa yangi o'yinlar uchun video yaratilmaydi) */
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  /** Saqlash muddati, kun */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(90)
  retentionDays?: number;
}

/** Tarixdagi sahifa o'yinlari uchun video holati: ?sessionIds=12,13,14 */
export class SessionVideosQueryDto {
  @IsString()
  @Matches(/^\d{1,10}(,\d{1,10}){0,99}$/)
  sessionIds: string;
}

/** Saytdagi pleyer: o'yin videosining bitta qismini ko'rish (POST /cameras/videos/:sessionId/play) */
export class PlayVideoPartDto {
  @IsInt()
  @Min(1)
  clipId: number;

  @IsInt()
  @Min(0)
  @Max(199)
  part: number;
}

/* ================================================== Video yozuvchi (agent) */

export class AgentFfmpegDto {
  @IsBoolean()
  ok: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  version?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  error?: string;
}

export class AgentDiskDto {
  @IsOptional()
  @IsNumber()
  @Min(0)
  freeBytes?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  usedBytes?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  quotaBytes?: number;

  @IsOptional()
  @IsBoolean()
  low?: boolean;

  /** Diskda joy qolmagani uchun yozuv to'xtatilgan */
  @IsOptional()
  @IsBoolean()
  stopped?: boolean;
}

/** Kamera holati — PAROLSIZ (yozuvchi manzildan login/parolni olib tashlab yuboradi) */
export class AgentCameraDto {
  @IsString()
  @MaxLength(64)
  id: string;

  @IsString()
  @MaxLength(100)
  name: string;

  @IsString()
  @MaxLength(30)
  vendor: string;

  @IsString()
  @MaxLength(255)
  host: string;

  @IsArray()
  @ArrayMaxSize(64)
  @IsInt({ each: true })
  tableIds: number[];

  @IsBoolean()
  online: boolean;

  @IsBoolean()
  recording: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  lastError?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  codec?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(20000)
  width?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(20000)
  height?: number;

  /**
   * Ovoz: on — ovoz bilan yozilmoqda; none — kamera ovoz bermaydi; off — sozlamada
   * o'chirilgan; failed — kamerada ovoz bor, lekin yozib bo'lmadi (video ovozsiz).
   * Qat'iy ro'yxat emas — yangi yozuvchi boshqa qiymat yuborsa hisobot rad etilmaydi
   * (servis noma'lum qiymatni null qiladi).
   */
  @IsOptional()
  @IsString()
  @MaxLength(12)
  audio?: string;

  /** Kamera ovoz kodeki (ffmpeg nomi, masalan pcm_mulaw) */
  @IsOptional()
  @IsString()
  @MaxLength(20)
  audioCodec?: string;
}

export class AgentClipPartDto {
  @IsNumber()
  @Min(0)
  startSec: number;

  @IsNumber()
  @Min(0.5)
  durationSec: number;

  @IsInt()
  @Min(1)
  sizeBytes: number;
}

export class AgentClipReportDto {
  @IsInt()
  @Min(1)
  id: number;

  @IsIn(['recording', 'recorded', 'missing', 'failed'])
  state: 'recording' | 'recorded' | 'missing' | 'failed';

  @IsInt()
  @Min(0)
  recordedSeconds: number;

  @IsNumber()
  @Min(0)
  sizeBytes: number;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  error?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => AgentClipPartDto)
  parts?: AgentClipPartDto[];
}

/** Yozuvchi -> server hisoboti (POST /api/camera-agent/report) */
export class CameraAgentReportDto {
  @IsString()
  @MaxLength(40)
  agentVersion: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  hostname?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => AgentFfmpegDto)
  ffmpeg?: AgentFfmpegDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => AgentDiskDto)
  disk?: AgentDiskDto;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @ValidateNested({ each: true })
  @Type(() => AgentCameraDto)
  cameras?: AgentCameraDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => AgentClipReportDto)
  clips?: AgentClipReportDto[];

  /** Kompyuterda fayli bor bo'laklar — server keraksizlarini o'chirishni aytadi */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5000)
  @IsInt({ each: true })
  inventory?: number[];
}

/** Qismni yuklashni boshlash (POST /api/camera-agent/uploads) */
export class BeginPartUploadDto {
  @IsInt()
  @Min(1)
  clipId: number;

  @IsInt()
  @Min(0)
  @Max(199)
  part: number;

  @IsInt()
  @Min(1)
  sizeBytes: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  durationSec?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(20000)
  width?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(20000)
  height?: number;
}
