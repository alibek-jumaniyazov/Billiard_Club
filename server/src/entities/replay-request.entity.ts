import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Club } from './club.entity';
import { SessionVideo } from './session-video.entity';
import { SessionVideoClip } from './session-video-clip.entity';

export type ReplayRequestStatus = 'waiting' | 'sent' | 'failed' | 'expired';

/**
 * Botdagi so'rov navbati:
 *  - clipId + partIndex >= 0 — aynan shu qismni yuborish (yozuvchi yuklagach yuboriladi);
 *  - clipId NULL, partIndex -1 — «tayyor bo'lganda xabar ber» (o'yin hali tugamagan yoki
 *    yozuvchi videoni hali yakunlamagan).
 * Bitta chat bir narsani bir vaqtda faqat bir marta kutadi — buni ifodali noyob indeks
 * (uq_replay_requests_waiting) kafolatlaydi: tugmani ikki marta bosish ikki nusxa bermaydi.
 */
@Entity('replay_requests')
@Check('chk_replay_requests_status', `"status" IN ('waiting', 'sent', 'failed', 'expired')`)
// Ifodali indeks (COALESCE) — faqat migratsiyada; TypeORM unga tegmasin
@Index('uq_replay_requests_waiting', { synchronize: false })
@Index('idx_replay_requests_club_waiting', ['clubId'], { where: `"status" = 'waiting'` })
export class ReplayRequest {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'int' })
  videoId: number;

  @ManyToOne(() => SessionVideo, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'videoId' })
  video: SessionVideo;

  @Column({ type: 'int', nullable: true })
  clipId: number | null;

  @ManyToOne(() => SessionVideoClip, { onDelete: 'CASCADE', nullable: true })
  @JoinColumn({ name: 'clipId' })
  clip: SessionVideoClip | null;

  @Column({ type: 'int', default: -1 })
  partIndex: number;

  @Column({ type: 'int' })
  clubId: number;

  @ManyToOne(() => Club, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'clubId' })
  club: Club;

  /** Telegram chat ID (bigint — satr sifatida) */
  @Column({ type: 'bigint' })
  chatId: string;

  @Column({ type: 'varchar', length: 2, default: 'uz' })
  lang: string;

  @Column({ type: 'varchar', length: 20, default: 'waiting' })
  status: ReplayRequestStatus;

  @Column({ type: 'varchar', length: 300, nullable: true })
  error: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
