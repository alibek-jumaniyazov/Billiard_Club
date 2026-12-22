import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import { BigIntTransformer } from '../common/transformers/numeric.transformer';
import { Club } from './club.entity';
import { SessionSegment } from './session-segment.entity';
import { SessionVideo } from './session-video.entity';

/**
 * Bo'lak holati:
 *  - pending    — o'yin boshlandi, yozuvchi hali yozishni boshlamagan;
 *  - recording  — yozilmoqda (yoki o'yin tugadi, yozuvchi hali yakunlamagan);
 *  - recorded   — tayyor: `parts` da qismlar (Telegram cheklovi uchun ~45 MB dan);
 *  - missing    — stolda kamera yo'q edi / yozuvchi o'chiq edi;
 *  - failed     — kamera ulanmadi yoki yozuv buzildi (`error`);
 *  - expired    — saqlash muddati tugadi yoki admin o'chirdi.
 */
export type ClipState = 'pending' | 'recording' | 'recorded' | 'missing' | 'failed' | 'expired';
export const CLIP_STATES: readonly ClipState[] = ['pending', 'recording', 'recorded', 'missing', 'failed', 'expired'];

/** Telegramga yuboriladigan bitta qism (vaqt oralig'i bo'lak boshidan sekundlarda) */
export interface ClipPart {
  startSec: number;
  durationSec: number;
  sizeBytes: number;
  /** Telegram file_id — bir marta yuklangach, keyingi so'rovlarga darhol shu yuboriladi */
  fileId?: string | null;
  /**
   * Telegram qaysi turda saqladi: file_id faqat o'z metodiga mos (sendVideo /
   * sendAnimation / sendDocument). Video sifatida qabul qilinmasa — fayl bo'lib boradi.
   */
  kind?: 'video' | 'animation' | 'document' | null;
  /**
   * Klub kompyuteridagi yozuv o'chgan (disk to'lgan, dastur qayta o'rnatilgan) va qism
   * Telegramga hali yuklanmagan edi — endi yuborib bo'lmaydi.
   */
  lost?: boolean;
}

/**
 * O'yin videosining bitta stoldagi bo'lagi — sessiya segmentiga (session_segments)
 * bir-birga mos: o'yin boshqa stolga ko'chirilsa yangi segment, demak yangi bo'lak.
 * (segmentId) noyob — sessiya o'zgarganda qayta moslash (reconcile) ikki marta
 * yozuv yaratmaydi.
 */
@Entity('session_video_clips')
@Unique('uq_session_video_clips_segment', ['segmentId'])
@Check('chk_session_video_clips_state', `"state" IN ('pending', 'recording', 'recorded', 'missing', 'failed', 'expired')`)
@Index('idx_session_video_clips_video', ['videoId'])
@Index('idx_session_video_clips_active', ['clubId'], { where: `"state" IN ('pending', 'recording')` })
export class SessionVideoClip {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'int' })
  videoId: number;

  @ManyToOne(() => SessionVideo, (video) => video.clips, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'videoId' })
  video: SessionVideo;

  @Column({ type: 'int' })
  clubId: number;

  @ManyToOne(() => Club, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'clubId' })
  club: Club;

  @Column({ type: 'int' })
  segmentId: number;

  @ManyToOne(() => SessionSegment, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'segmentId' })
  segment: SessionSegment;

  @Column({ type: 'int' })
  tableId: number;

  /** Stol nomi — muhrlangan (stol keyin qayta nomlansa ham videoda o'sha nom) */
  @Column({ type: 'varchar', length: 100, nullable: true })
  tableName: string | null;

  @Column({ type: 'timestamptz' })
  startedAt: Date;

  /** NULL — bo'lak hali ochiq (o'yin shu stolda davom etmoqda) */
  @Column({ type: 'timestamptz', nullable: true })
  endedAt: Date | null;

  @Column({ type: 'varchar', length: 20, default: 'pending' })
  state: ClipState;

  @Column({ type: 'int', default: 0 })
  recordedSeconds: number;

  @Column({ type: 'bigint', default: 0, transformer: new BigIntTransformer() })
  sizeBytes: number;

  @Column({ type: 'varchar', length: 300, nullable: true })
  error: string | null;

  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  parts: ClipPart[];

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
