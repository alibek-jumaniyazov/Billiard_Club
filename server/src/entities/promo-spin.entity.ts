import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import { Club } from './club.entity';
import { Contract } from './contract.entity';

/**
 * Aksiya charxpalagining bitta aylantirilishi (masalan, Yangi yil aksiyasi).
 *
 * Bir klub bir mavsumda FAQAT BIR MARTA aylantiradi — bu DB darajasida
 * (clubId, campaign) noyob kaliti bilan kafolatlanadi: ikki qurilmadan bir
 * vaqtda bosilsa ham ikkinchi yozuv yaratilmaydi.
 *
 * Yutuq obunaga shartnoma (summa 0) sifatida qo'shiladi — `contractId` o'sha
 * yozuvga ishora qiladi, obuna tarixida "aksiya sovg'asi" deb ko'rinadi.
 */
@Entity('promo_spins')
@Unique('uq_promo_spins_club_campaign', ['clubId', 'campaign'])
@Check('chk_promo_spins_days', '"days" >= 0')
export class PromoSpin {
  @PrimaryGeneratedColumn()
  id: number;

  /** (clubId, campaign) noyob kaliti clubId bo'yicha qidiruvni ham qoplaydi */
  @Column({ type: 'int' })
  clubId: number;

  @ManyToOne(() => Club, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'clubId' })
  club: Club;

  /** Aksiya mavsumi kaliti, masalan 'new-year-2027' */
  @Column({ type: 'varchar', length: 40 })
  campaign: string;

  /** Tushgan sektor kodi (masalan 'days-3') */
  @Column({ type: 'varchar', length: 30 })
  prizeCode: string;

  /** Obunaga qo'shilgan kunlar */
  @Column({ type: 'int' })
  days: number;

  /** Yutuq yozilgan shartnoma (o'chirilsa — null, aylantirish tarixi qoladi) */
  @Column({ type: 'int', nullable: true })
  contractId: number | null;

  @ManyToOne(() => Contract, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'contractId' })
  contract: Contract | null;

  /** Kim aylantirgan (klub egasi) */
  @Column({ type: 'int', nullable: true })
  userId: number | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
