import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * QO'LDA KIRITILGAN QARZLAR — eski (qog'oz) daftardagi qarzlarni tizimga ko'chirish.
 *
 *  - `debts.source`: 'sale' — o'yin hisob-kitobi yoki bar savdosida yozilgan qarz
 *    (barcha mavjud qatorlar); 'manual' — xodim "Qarz qo'shish" orqali kiritgan.
 *    Qo'lda kiritilgan qarz — boshlang'ich qoldiq: u shu davrda sotilgan narsa emas,
 *    shuning uchun hisobot va smenadagi "yangi qarzlar" yig'indisiga KIRMAYDI.
 *    Ochiq qarzlar va mijoz qarziga esa kiradi; undirilgan pul odatdagidek tushum.
 *  - `debts.incurredOn`: qarz paydo bo'lgan sana (daftardagi). Tizimda yozilgan
 *    qarzda bo'sh — uning sanasi `createdAt`.
 */
export class ManualDebts1784250000000 implements MigrationInterface {
  name = 'ManualDebts1784250000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "debts" ADD COLUMN IF NOT EXISTS "source" varchar(16) NOT NULL DEFAULT 'sale'`,
    );
    await queryRunner.query(
      `ALTER TABLE "debts" ADD CONSTRAINT "chk_debts_source" CHECK ("source" IN ('sale', 'manual'))`,
    );
    await queryRunner.query(`ALTER TABLE "debts" ADD COLUMN IF NOT EXISTS "incurredOn" date`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Qo'lda kiritilgan qarzlar O'CHIRILMAYDI (moliyaviy yozuv) — faqat belgi yo'qoladi
    await queryRunner.query(`ALTER TABLE "debts" DROP COLUMN IF EXISTS "incurredOn"`);
    await queryRunner.query(`ALTER TABLE "debts" DROP CONSTRAINT IF EXISTS "chk_debts_source"`);
    await queryRunner.query(`ALTER TABLE "debts" DROP COLUMN IF EXISTS "source"`);
  }
}
