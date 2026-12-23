import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import { Club } from './club.entity';

/** Video yozuvchi o'zi haqida yuboradigan holat (kamera PAROLLARI bu yerda YO'Q) */
export interface CameraAgentStatus {
  hostname?: string;
  ffmpeg?: { ok: boolean; version?: string | null; error?: string | null };
  disk?: { freeBytes?: number; usedBytes?: number; quotaBytes?: number; low?: boolean; stopped?: boolean };
  cameras?: Array<{
    id: string;
    name: string;
    vendor: string;
    host: string;
    tableIds: number[];
    online: boolean;
    recording: boolean;
    lastError?: string | null;
    codec?: string | null;
    width?: number | null;
    height?: number | null;
    /** Ovoz holati (desktop 1.5.1 dan; eski yozuvchida yo'q) */
    audio?: CameraAudioState | null;
    audioCodec?: string | null;
  }>;
}

/** on — ovoz bilan; none — kamerada ovoz yo'q; off — o'chirilgan; failed — yozib bo'lmadi */
export type CameraAudioState = 'on' | 'none' | 'off' | 'failed';
export const CAMERA_AUDIO_STATES: ReadonlySet<string> = new Set<CameraAudioState>(['on', 'none', 'off', 'failed']);

/**
 * KLUBNING VIDEO YOZUVCHISI — klub kompyuteridagi desktop dastur (kassa yoki alohida
 * kompyuter). Har klubda bittasi: (clubId) noyob.
 *
 * Kamera manzili, logini va paroli SERVERDA SAQLANMAYDI — ular faqat klub kompyuterida
 * (Windows DPAPI bilan shifrlangan). Server faqat holatni (onlayn/oflayn, qaysi stollar
 * qoplangan) biladi: `tableIds` — kamerasi bor stollar, o'yin videosi faqat shularda
 * yaratiladi.
 */
@Entity('camera_agents')
@Unique('uq_camera_agents_club', ['clubId'])
@Unique('uq_camera_agents_token', ['tokenHash'])
@Check('chk_camera_agents_retention', '"retentionDays" BETWEEN 1 AND 90')
export class CameraAgent {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'int' })
  clubId: number;

  @ManyToOne(() => Club, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'clubId' })
  club: Club;

  /** Admin «Video yozish» kalitini yoqqan (o'chiq bo'lsa yangi videolar yaratilmaydi) */
  @Column({ type: 'boolean', default: false })
  enabled: boolean;

  /** Yozuvchi tokenining sha256 xeshi (token o'zi faqat bir marta ko'rsatiladi) */
  @Column({ type: 'varchar', length: 64, nullable: true })
  tokenHash: string | null;

  /** Videolar necha kun saqlanadi (klub kompyuterida ham, botda ham) */
  @Column({ type: 'int', default: 7 })
  retentionDays: number;

  @Column({ type: 'timestamptz', nullable: true })
  lastSeenAt: Date | null;

  @Column({ type: 'varchar', length: 40, nullable: true })
  agentVersion: string | null;

  @Column({ type: 'varchar', length: 64, nullable: true })
  lastIp: string | null;

  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" })
  status: CameraAgentStatus;

  /** Kamera biriktirilgan stollar (yozuvchining oxirgi hisobotidan) */
  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  tableIds: number[];

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
