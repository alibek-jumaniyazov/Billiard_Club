import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * AVTOMATIK SMENALAR — klub ikki rejimdan birini tanlaydi:
 *  - 'manual' (standart, avvalgidek): smenani kassir ochadi va kassani sanab yopadi;
 *  - 'auto': smena har kuni `shiftOpenTime` da o'zi ochiladi va `shiftCloseTime` da
 *    o'zi yopiladi (klub vaqt mintaqasida). Qo'lda ochish/yopish ham ishlayveradi.
 *
 * settings:
 *  - shiftMode, shiftOpenTime, shiftCloseTime — jadval. Mavjud klublarda vaqtlar
 *    ish vaqtidan (workingHoursStart/End) olinadi, rejim esa 'manual' qoladi —
 *    deploydan keyin hech bir klubda xatti-harakat o'zgarmaydi;
 *  - shiftOpeningCash — avtomatik ochilgan smenaning boshlang'ich naqdi (maydalik).
 *
 * cash_shifts:
 *  - openedAuto / closedAuto — smenani jadval ochgan/yopgan (xodim emas);
 *  - autoCloseDeferredAt — yopilish vaqti kelganda o'yinlar davom etayotgani uchun
 *    yopish kechiktirilgan payt (egaga bu haqda bir marta xabar boriladi).
 */
export class AutoShifts1784250200000 implements MigrationInterface {
  name = 'AutoShifts1784250200000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "shiftMode" varchar(10) NOT NULL DEFAULT 'manual'`,
    );
    await queryRunner.query(
      `ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "shiftOpenTime" varchar(5) NOT NULL DEFAULT '10:00'`,
    );
    await queryRunner.query(
      `ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "shiftCloseTime" varchar(5) NOT NULL DEFAULT '02:00'`,
    );
    await queryRunner.query(
      `ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "shiftOpeningCash" numeric(14,2) NOT NULL DEFAULT 0`,
    );
    // Mavjud klublar: jadval ish vaqtidan (faqat to'g'ri HH:MM qiymatlar)
    await queryRunner.query(
      `UPDATE "settings"
          SET "shiftOpenTime" = "workingHoursStart"
        WHERE "workingHoursStart" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`,
    );
    await queryRunner.query(
      `UPDATE "settings"
          SET "shiftCloseTime" = "workingHoursEnd"
        WHERE "workingHoursEnd" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`,
    );
    await queryRunner.query(
      `ALTER TABLE "settings" ADD CONSTRAINT "chk_settings_shift_mode" CHECK ("shiftMode" IN ('manual', 'auto'))`,
    );
    await queryRunner.query(
      `ALTER TABLE "settings" ADD CONSTRAINT "chk_settings_shift_opening_cash" CHECK ("shiftOpeningCash" >= 0)`,
    );

    await queryRunner.query(
      `ALTER TABLE "cash_shifts" ADD COLUMN IF NOT EXISTS "openedAuto" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `ALTER TABLE "cash_shifts" ADD COLUMN IF NOT EXISTS "closedAuto" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(`ALTER TABLE "cash_shifts" ADD COLUMN IF NOT EXISTS "autoCloseDeferredAt" timestamptz`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "cash_shifts" DROP COLUMN IF EXISTS "autoCloseDeferredAt"`);
    await queryRunner.query(`ALTER TABLE "cash_shifts" DROP COLUMN IF EXISTS "closedAuto"`);
    await queryRunner.query(`ALTER TABLE "cash_shifts" DROP COLUMN IF EXISTS "openedAuto"`);
    await queryRunner.query(`ALTER TABLE "settings" DROP CONSTRAINT IF EXISTS "chk_settings_shift_opening_cash"`);
    await queryRunner.query(`ALTER TABLE "settings" DROP CONSTRAINT IF EXISTS "chk_settings_shift_mode"`);
    await queryRunner.query(`ALTER TABLE "settings" DROP COLUMN IF EXISTS "shiftOpeningCash"`);
    await queryRunner.query(`ALTER TABLE "settings" DROP COLUMN IF EXISTS "shiftCloseTime"`);
    await queryRunner.query(`ALTER TABLE "settings" DROP COLUMN IF EXISTS "shiftOpenTime"`);
    await queryRunner.query(`ALTER TABLE "settings" DROP COLUMN IF EXISTS "shiftMode"`);
  }
}
