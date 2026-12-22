import { Column, CreateDateColumn, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

/**
 * O'yin videosi botining chati: tanlangan til va noto'g'ri kod urinishlari cheklovi
 * (kodni taxmin qilib topishning oldini olish — oyna ichida bir necha xatodan keyin
 * vaqtincha bloklanadi).
 */
@Entity('replay_chats')
export class ReplayChat {
  @PrimaryColumn({ type: 'bigint' })
  chatId: string;

  @Column({ type: 'varchar', length: 2, default: 'uz' })
  lang: string;

  @Column({ type: 'int', default: 0 })
  failedAttempts: number;

  @Column({ type: 'timestamptz', nullable: true })
  windowStartedAt: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  blockedUntil: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
