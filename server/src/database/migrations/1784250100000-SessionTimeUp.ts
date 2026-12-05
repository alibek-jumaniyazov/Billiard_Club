import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * VAQTI TUGAGAN O'YIN AVTOMATIK TO'XTAYDI ("30 daqiqaga", "50 000 so'mga").
 *
 *  - `sessions.planEndsAt`: faol o'yin cheklovi aynan tugaydigan payt. Fon tekshiruvi
 *    (har 2 soniyada) va chiroq qoidasi shu ustunga tayanadi.
 *  - `sessions.expiredAt`: o'yin cheklov tugagani uchun avtomatik to'xtagan payt —
 *    stol "to'lanmagan, hisob-kitob qiling" holatida (pausedAt = expiredAt).
 *  - Qisman indeks: tekshiruv faqat cheklovli FAOL o'yinlarni ko'radi.
 *
 * Mavjud o'yinlarga ATAYLAB qiymat yozilmaydi: deploy paytida davom etayotgan
 * cheklovli o'yin avvalgidek (faqat ogohlantirish) tugaydi — o'yin o'rtasida chiroq
 * kutilmaganda o'chmaydi va o'ynalgan vaqt hisobdan tushib qolmaydi. Bunday o'yin
 * davom ettirilsa yoki cheklovi o'zgartirilsa — yangi qoida qo'llanadi.
 */
export class SessionTimeUp1784250100000 implements MigrationInterface {
  name = 'SessionTimeUp1784250100000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "planEndsAt" timestamptz`);
    await queryRunner.query(`ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "expiredAt" timestamptz`);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_sessions_planEndsAt_active" ON "sessions" ("planEndsAt")
        WHERE "status" = 'active' AND "planEndsAt" IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_sessions_planEndsAt_active"`);
    await queryRunner.query(`ALTER TABLE "sessions" DROP COLUMN IF EXISTS "expiredAt"`);
    await queryRunner.query(`ALTER TABLE "sessions" DROP COLUMN IF EXISTS "planEndsAt"`);
  }
}
