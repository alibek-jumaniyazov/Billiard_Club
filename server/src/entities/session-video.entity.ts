import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import { Club } from './club.entity';
import { Session } from './session.entity';
import { SessionVideoClip } from './session-video-clip.entity';

/**
 * O'YIN VIDEOSI — bitta sessiya (o'yin) uchun bitta yozuv.
 *
 * `code` — mijozga chekda beriladigan 8 belgili kod (Crockford base32, masalan
 * K7M2-Q9XP). Kodni bilgan odam videoni Telegram botdan oladi, shuning uchun u tasodifiy
 * (taxmin qilib bo'lmaydi) va global noyob. Video o'zi `clips` da — stol bo'yicha
 * bo'laklar (o'yin boshqa stolga ko'chirilsa, har stol alohida bo'lak).
 */
@Entity('session_videos')
@Unique('uq_session_videos_session', ['sessionId'])
@Unique('uq_session_videos_code', ['code'])
@Index('idx_session_videos_club_created', ['clubId', 'createdAt'])
export class SessionVideo {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'int' })
  clubId: number;

  @ManyToOne(() => Club, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'clubId' })
  club: Club;

  @Column({ type: 'int' })
  sessionId: number;

  @ManyToOne(() => Session, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'sessionId' })
  session: Session;

  @Column({ type: 'varchar', length: 8 })
  code: string;

  @Column({ type: 'timestamptz' })
  startedAt: Date;

  /** NULL — o'yin hali davom etmoqda */
  @Column({ type: 'timestamptz', nullable: true })
  endedAt: Date | null;

  /** Saqlash muddati tugaydigan payt (o'yin tugaganda hisoblanadi) */
  @Column({ type: 'timestamptz', nullable: true })
  expiresAt: Date | null;

  /** Botda necha marta so'ralgan (statistika) */
  @Column({ type: 'int', default: 0 })
  requestCount: number;

  @Column({ type: 'timestamptz', nullable: true })
  lastRequestedAt: Date | null;

  @OneToMany(() => SessionVideoClip, (clip) => clip.video)
  clips: SessionVideoClip[];

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
