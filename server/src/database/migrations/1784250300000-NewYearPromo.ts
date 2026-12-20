import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * YANGI YIL AKSIYASI — charxpalak aylantirishlari.
 *
 * promo_spins: har klub bir mavsumda (campaign) bir marta aylantiradi —
 * (clubId, campaign) noyob. Yutuq kunlari obunaga shartnoma (summa 0) sifatida
 * qo'shiladi, contractId o'sha shartnomaga ishora qiladi.
 *
 * Bezak (qor) va aksiyani yoqish/o'chirish platform_settings dagi
 * platform_config jsonb ichida — alohida ustun kerak emas.
 */
export class NewYearPromo1784250300000 implements MigrationInterface {
  name = 'NewYearPromo1784250300000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "promo_spins" (
        "id" SERIAL NOT NULL,
        "clubId" integer NOT NULL,
        "campaign" varchar(40) NOT NULL,
        "prizeCode" varchar(30) NOT NULL,
        "days" integer NOT NULL,
        "contractId" integer,
        "userId" integer,
        "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "pk_promo_spins" PRIMARY KEY ("id"),
        CONSTRAINT "uq_promo_spins_club_campaign" UNIQUE ("clubId", "campaign"),
        CONSTRAINT "chk_promo_spins_days" CHECK ("days" >= 0),
        CONSTRAINT "fk_promo_spins_club" FOREIGN KEY ("clubId") REFERENCES "clubs"("id") ON DELETE CASCADE,
        CONSTRAINT "fk_promo_spins_contract" FOREIGN KEY ("contractId") REFERENCES "contracts"("id") ON DELETE SET NULL
      )`,
    );
    // Alohida clubId indeksi kerak emas — noyob (clubId, campaign) kaliti uni qoplaydi
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "promo_spins"`);
  }
}
