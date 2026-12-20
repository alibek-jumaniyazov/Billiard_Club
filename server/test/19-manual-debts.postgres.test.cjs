const assert = require('node:assert/strict');
const { before, after, test } = require('node:test');
const { createDataSource } = require('./postgres-helper.cjs');
const { DebtsService } = require('../src/modules/debts/debts.service');
const { ReportsService } = require('../src/modules/reports/reports.service');
const { ShiftsService } = require('../src/modules/shifts/shifts.service');
const { CashShift } = require('../src/entities/cash-shift.entity');
const { Settings } = require('../src/entities/settings.entity');
const { Debt } = require('../src/entities/debt.entity');
const { Session } = require('../src/entities/session.entity');

/**
 * QO'LDA KIRITILGAN QARZ — eski (qog'oz) daftardagi qarzni tizimga ko'chirish.
 *
 * U BOSHLANG'ICH QOLDIQ: ochiq qarzlar ro'yxati va yig'indisiga kiradi, lekin hisobot
 * va smenadagi "yangi qarzlar"ga KIRMAYDI (shu davrda sotilmagan). Mijoz to'laganda
 * pul odatdagidek tushum va kassaga tushadi. Daftarni ko'chirishda bir qatorni ikki
 * marta kiritish oson — takror ogohlantiriladi.
 */

let database;
let seq = 0;
before(async () => {
  database = await createDataSource().initialize();
  await database.runMigrations();
});
after(async () => { if (database?.isInitialized) await database.destroy(); });

const TZ = 'Asia/Tashkent';
/** Klub vaqti bo'yicha kun ('YYYY-MM-DD'), bugundan `shift` kun keyin */
const clubDay = (shift = 0) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(Date.now() + shift * 86_400_000));

async function fixture() {
  const n = ++seq;
  const one = async (sql, params) => (await database.query(sql, params))[0];
  const clubId = (await one(`INSERT INTO clubs (name, status) VALUES ($1, 'active') RETURNING id`, [`Daftar klubi ${n}`])).id;
  await database.query(`INSERT INTO settings ("clubId", timezone) VALUES ($1, $2)`, [clubId, TZ]);
  const user = async (role) => ({
    id: (await one(
      `INSERT INTO users (name, username, password, role, "clubId") VALUES ($1, $2, 'x', $3, $4) RETURNING id`,
      [`Xodim ${role}`, `manual_debt_${role}_${n}_${Date.now()}`, role, clubId],
    )).id,
    role,
    clubId,
  });
  const kassir = await user('kassir');
  const logged = [];
  const audit = { log: (entry) => logged.push(entry), subscribe: () => () => undefined };
  const debts = new DebtsService(database, database.getRepository(Debt), audit);
  return { clubId, kassir, logged, debts, one, audit };
}

const rejectsWithKey = (key, code) => (err) => {
  const response = err?.getResponse?.();
  assert.equal(response?.key, key, `kutilgan: ${key}, kelgan: ${err?.message}`);
  if (code) assert.equal(response?.code, code);
  return true;
};

test("qo'lda qarz: ochiq qarzlarga kiradi, \"yangi qarzlar\"ga kirmaydi; to'lovi tushum va kassaga tushadi", { timeout: 20000 }, async () => {
  const ctx = await fixture();
  const shifts = new ShiftsService(database.getRepository(CashShift), database.getRepository(Settings), database, ctx.audit);
  await shifts.open(ctx.clubId, ctx.kassir, { openingCash: 0 });
  const customerId = (await ctx.one(
    `INSERT INTO customers ("clubId", name, phone) VALUES ($1, 'Sardor', '+998901112233') RETURNING id`,
    [ctx.clubId],
  )).id;

  // Kassada yozilgan (sotuv) qarz — "yangi qarzlar"ga kiradi, taqqoslash uchun
  await database.query(
    `INSERT INTO debts ("clubId", "customerName", "totalDebt", "remainingDebt", "barAmount") VALUES ($1, 'Kassa qarzi', 5000, 5000, 5000)`,
    [ctx.clubId],
  );

  const incurredOn = clubDay(-14);
  const debt = await ctx.debts.createManual(ctx.clubId, ctx.kassir, {
    customerId,
    amount: 120000,
    incurredOn,
    description: "  3 ta o'yin va choy  ",
  });
  assert.equal(debt.source, 'manual');
  assert.equal(debt.incurredOn, incurredOn);
  assert.equal(debt.customerName, 'Sardor', "ro'yxatdagi mijoz ismi");
  assert.equal(debt.customerPhone, '+998901112233');
  assert.equal(debt.customerId, customerId);
  assert.equal(debt.sessionId, null);
  assert.deepEqual(
    [debt.totalDebt, debt.remainingDebt, debt.paidAmount, debt.tableAmount, debt.barAmount, debt.isPaid],
    [120000, 120000, 0, 0, 0, false],
  );
  assert.equal(debt.description, "3 ta o'yin va choy");
  assert.equal(debt.user?.id, ctx.kassir.id, 'kim kiritgani');

  // Telefon bo'yicha bog'lanadi, telefon kanonik saqlanadi; sana berilmasa — bugun
  const byPhone = await ctx.debts.createManual(ctx.clubId, ctx.kassir, {
    customerName: 'Sardor aka',
    customerPhone: '+998 (90) 111-22-33',
    amount: 30000,
  });
  assert.equal(byPhone.customerPhone, '+998901112233');
  assert.equal(byPhone.customerId, customerId);
  assert.equal(byPhone.incurredOn, clubDay());

  const list = await ctx.debts.findAll(ctx.clubId, { status: 'unpaid' });
  assert.equal(list.totals.totalRemaining, 155000, 'ochiq qarzlar yig‘indisiga kiradi');
  assert.equal(list.data[0].id, byPhone.id, "oxirgi kiritilgan — ro'yxat boshida");

  const reports = new ReportsService(database, database.getRepository(Session));
  let report = await reports.getReport(ctx.clubId, 'daily', { page: 1, limit: 10 });
  assert.equal(report.summary.debtsCreated, 5000, "daftardan kiritilgan qarz bugungi \"yangi qarzlar\"ga kirmaydi");
  let current = await shifts.current(ctx.clubId);
  assert.equal(current.summary.debtsCreated, 5000);

  // Mijoz qisman to'ladi — naqd kassaga va tushumga tushadi
  await ctx.debts.pay(ctx.clubId, ctx.kassir, debt.id, { amount: 50000, paymentMethod: 'cash' });
  current = await shifts.current(ctx.clubId);
  assert.equal(current.summary.debtPayments, 50000);
  assert.equal(current.summary.byMethod.cash, 50000);
  assert.equal(current.expectedCash, 50000);
  report = await reports.getReport(ctx.clubId, 'daily', { page: 1, limit: 10 });
  assert.equal(report.summary.collectedRevenue, 50000);
  assert.equal((await ctx.debts.findAll(ctx.clubId, { status: 'unpaid' })).totals.totalRemaining, 105000);

  const entries = ctx.logged.filter((entry) => entry.action === 'debt.manual_create');
  assert.equal(entries.length, 2);
  assert.equal(entries[0].entityId, debt.id);
  assert.equal(entries[0].userId, ctx.kassir.id);
  assert.deepEqual(entries[0].meta, {
    amount: 120000,
    customerName: 'Sardor',
    customerPhone: '+998901112233',
    customerId,
    incurredOn,
    description: "3 ta o'yin va choy",
    duplicateConfirmed: false,
  });
});

test("tekshiruvlar: kelajak va noto'g'ri sana, ismsiz, ro'yxatda yo'q mijoz; takror ogohlantiriladi, tasdiq bilan yoziladi", { timeout: 20000 }, async () => {
  const ctx = await fixture();
  const create = (dto) => ctx.debts.createManual(ctx.clubId, ctx.kassir, dto);
  const count = async () =>
    Number((await ctx.one(`SELECT count(*) AS n FROM debts WHERE "clubId" = $1`, [ctx.clubId])).n);

  await assert.rejects(create({ customerName: 'Ali', amount: 1000, incurredOn: clubDay(1) }), rejectsWithKey('debts.futureDate'));
  await assert.rejects(create({ customerName: 'Ali', amount: 1000, incurredOn: '2026-02-30' }), rejectsWithKey('debts.invalidDate'));
  await assert.rejects(create({ customerName: 'Ali', amount: 1000, incurredOn: '1999-12-31' }), rejectsWithKey('debts.invalidDate'));
  await assert.rejects(create({ customerName: '   ', amount: 1000 }), rejectsWithKey('debts.customerRequired'));
  await assert.rejects(create({ customerId: 999999, amount: 1000 }), rejectsWithKey('debts.customerNotFound'));
  await assert.rejects(create({ customerName: 'Ali', amount: 0 }), rejectsWithKey('debts.invalidAmount'));
  assert.equal(await count(), 0, 'rad etilganda hech narsa yozilmaydi');

  const day = clubDay(-3);
  await create({ customerName: 'Ali', amount: 50000, incurredOn: day });
  await assert.rejects(
    create({ customerName: '  ali ', amount: 50000, incurredOn: day }),
    rejectsWithKey('debts.manualDuplicate', 'DEBT_DUPLICATE'),
  );
  // Boshqa sana, boshqa summa yoki boshqa odam — takror emas
  await create({ customerName: 'Ali', amount: 50000, incurredOn: clubDay(-4) });
  await create({ customerName: 'Ali', amount: 60000, incurredOn: day });
  await create({ customerName: 'Vali', amount: 50000, incurredOn: day });
  await create({ customerName: 'Ali', customerPhone: '+998901234567', amount: 50000, incurredOn: day });
  await assert.rejects(
    create({ customerName: 'Alisher', customerPhone: '998901234567', amount: 50000, incurredOn: day }),
    rejectsWithKey('debts.manualDuplicate', 'DEBT_DUPLICATE'),
  );
  assert.equal(await count(), 5);

  // Xodim tasdiqladi — yoziladi, jurnalda belgilanadi
  const confirmed = await create({ customerName: 'Ali', amount: 50000, incurredOn: day, allowDuplicate: true });
  assert.equal(confirmed.source, 'manual');
  assert.equal(await count(), 6);
  assert.equal(ctx.logged.at(-1).meta.duplicateConfirmed, true);
});
