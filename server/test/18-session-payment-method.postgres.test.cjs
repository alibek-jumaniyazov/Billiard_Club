const assert = require('node:assert/strict');
const { before, after, test } = require('node:test');
const { createDataSource } = require('./postgres-helper.cjs');
const { SessionsService } = require('../src/modules/sessions/sessions.service');
const { ShiftsService } = require('../src/modules/shifts/shifts.service');
const { CashShift } = require('../src/entities/cash-shift.entity');
const { Club } = require('../src/entities/club.entity');
const { Session } = require('../src/entities/session.entity');
const { SessionSegment } = require('../src/entities/session-segment.entity');
const { Settings } = require('../src/entities/settings.entity');
const { Table } = require('../src/entities/table.entity');
const { User } = require('../src/entities/user.entity');
const { UserRole } = require('../src/entities/enums');

/**
 * TO'LOV TURINI TUZATISH (o'yinlar tarixi): yakunlangan o'yinda olingan pulning
 * USULI o'zgaradi (naqd ↔ karta ↔ o'tkazma), summasi va vaqti emas. Smena kassasi
 * (kutilgan naqd) shu usulga bog'liq — shuning uchun kassir chegaralari, audit
 * jurnali va yopilgan smenaning o'zgarmasligi alohida tekshiriladi.
 */

let database;
let nextClub = 0;
before(async () => {
  database = await createDataSource().initialize();
  await database.runMigrations();
});
after(async () => { if (database?.isInitialized) await database.destroy(); });

const round2 = (n) => Math.round(n * 100) / 100;

async function fixture() {
  const n = ++nextClub;
  const club = await database.getRepository(Club).save({ name: `To'lov turi klubi ${n}` });
  await database.getRepository(Settings).save({ clubId: club.id, timezone: 'Asia/Tashkent', tableRoundingStep: 0 });
  const table = await database.getRepository(Table).save({ clubId: club.id, name: 'Stol 1', number: 1, pricePerHour: 15000 });
  const user = (role) =>
    database.getRepository(User).save({
      clubId: club.id, name: role, username: `paymethod_${role}_${n}_${Date.now()}`, password: 'x', role,
    });
  const kassir = await user(UserRole.KASSIR);
  const admin = await user(UserRole.ADMIN);
  const logged = [];
  const audit = { log: (entry) => logged.push(entry), subscribe: () => () => undefined };
  const service = new SessionsService(
    database, database.getRepository(Session), database.getRepository(SessionSegment), audit,
  );
  const shifts = new ShiftsService(database.getRepository(CashShift), database.getRepository(Settings), database, audit);
  return { club, table, kassir, admin, service, shifts, logged };
}

/** Bir soat o'ynalgan o'yin HOZIR yakunlanadi — pul joriy smenaga tushadi */
async function play(ctx, endBody) {
  const started = await ctx.service.start(ctx.club.id, ctx.kassir, {
    tableId: ctx.table.id,
    offlineAt: new Date(Date.now() - 3600 * 1000).toISOString(),
  });
  const result = await ctx.service.end(ctx.club.id, ctx.kassir, started.id, endBody);
  return { id: started.id, paid: result.paidNow };
}

const update = (ctx, user, id, payments, reason) =>
  ctx.service.updatePayments(ctx.club.id, user, id, { payments, ...(reason ? { reason } : {}) });

const rowsOf = (id) =>
  database.query(
    `SELECT method, amount::float AS amount, "createdAt"::text AS "createdAt"
       FROM session_payments WHERE "sessionId" = $1 ORDER BY id`,
    [id],
  );
const methodsOf = async (id) =>
  (
    await database.query(
      `SELECT s."paymentMethod" AS session, sa."paymentMethod" AS sale, sa."totalAmount"::float AS collected
         FROM sessions s JOIN sales sa ON sa."sessionId" = s.id WHERE s.id = $1`,
      [id],
    )
  )[0];
const rejectsWithKey = (key) => (err) => {
  assert.equal(err?.getResponse?.()?.key, key, `kutilgan: ${key}, kelgan: ${err?.message}`);
  return true;
};
const methodLog = (ctx) => ctx.logged.filter((entry) => entry.action === 'session.payment_method');

test("naqd → karta: summa va vaqt o'zgarmaydi; smena kassasi yangi usulni ko'radi; jurnalga yoziladi", { timeout: 20000 }, async () => {
  const ctx = await fixture();
  await ctx.shifts.open(ctx.club.id, ctx.kassir, { openingCash: 100000 });
  const game = await play(ctx, { paymentMethod: 'cash' });
  assert.ok(game.paid > 0);
  const [original] = await rowsOf(game.id);
  assert.equal((await ctx.shifts.current(ctx.club.id)).summary.byMethod.cash, game.paid);

  const res = await update(ctx, ctx.kassir, game.id, [{ method: 'card', amount: game.paid }], 'mijoz kartada to‘lagan');
  assert.equal(res.changed, true);
  assert.equal(res.closedShiftId, null);
  assert.equal(res.session.closedShiftId, null);
  assert.deepEqual(res.session.payments.map((p) => [p.method, p.amount]), [['card', game.paid]]);

  const rows = await rowsOf(game.id);
  assert.deepEqual(rows.map((r) => [r.method, r.amount]), [['card', game.paid]]);
  assert.equal(rows[0].createdAt, original.createdAt, "to'lov vaqti mikrosekundgacha saqlanadi");
  assert.deepEqual(await methodsOf(game.id), { session: 'card', sale: 'card', collected: game.paid });

  const current = await ctx.shifts.current(ctx.club.id);
  assert.deepEqual(current.summary.byMethod, { cash: 0, card: game.paid, transfer: 0 });
  assert.equal(current.summary.collected, game.paid);
  assert.equal(current.expectedCash, 100000, 'kassada kutilgan naqd kamayadi');

  assert.equal(methodLog(ctx).length, 1);
  assert.equal(methodLog(ctx)[0].userId, ctx.kassir.id);
  assert.equal(methodLog(ctx)[0].entityId, game.id);
  assert.deepEqual(methodLog(ctx)[0].meta, {
    before: [{ method: 'cash', amount: game.paid }],
    after: [{ method: 'card', amount: game.paid }],
    amount: game.paid,
    reason: 'mijoz kartada to‘lagan',
    closedShiftId: null,
  });

  // Takror (bir xil taqsimot) — o'zgarish yo'q, jurnalga ikkinchi marta yozilmaydi
  const again = await update(ctx, ctx.kassir, game.id, [{ method: 'card', amount: game.paid }]);
  assert.equal(again.changed, false);
  assert.equal(methodLog(ctx).length, 1);
});

test("bo'lib to'lash: karta → naqd + karta; tiyin farqi singdiriladi, bir xil usul jamlanadi; noto'g'ri summa rad etiladi", { timeout: 20000 }, async () => {
  const ctx = await fixture();
  const game = await play(ctx, { paymentMethod: 'card' });
  const cash = 5000;
  const card = round2(game.paid - cash);

  await assert.rejects(
    update(ctx, ctx.kassir, game.id, [{ method: 'cash', amount: cash }, { method: 'card', amount: card + 1000 }]),
    rejectsWithKey('sessions.paymentsMismatch'),
  );
  assert.deepEqual((await rowsOf(game.id)).map((r) => r.method), ['card'], "rad etilganda hech narsa o'zgarmaydi");
  assert.equal(methodLog(ctx).length, 0);

  const res = await update(ctx, ctx.kassir, game.id, [
    { method: 'card', amount: round2(card + 0.01) },
    { method: 'cash', amount: cash },
  ]);
  assert.equal(res.changed, true);
  assert.deepEqual((await rowsOf(game.id)).map((r) => [r.method, r.amount]), [['cash', cash], ['card', card]]);
  // Sotuv yozuvidagi usul — eng katta ulush
  assert.deepEqual(await methodsOf(game.id), { session: 'card', sale: 'card', collected: game.paid });

  const merged = await update(ctx, ctx.kassir, game.id, [
    { method: 'cash', amount: 2000 },
    { method: 'card', amount: card },
    { method: 'cash', amount: 3000 },
  ]);
  assert.equal(merged.changed, false, "bir usulning bo'laklari jamlanadi — taqsimot o'sha-o'sha");

  const transfer = await update(ctx, ctx.kassir, game.id, [{ method: 'transfer', amount: game.paid }]);
  assert.equal(transfer.changed, true);
  assert.deepEqual(await methodsOf(game.id), { session: 'transfer', sale: 'transfer', collected: game.paid });
});

test("chegaralar: faol va pul olinmagan o'yin; kassir yopilgan smena va eski o'yinni tuzata olmaydi, admin tuzatadi — Z-hisobot o'zgarmaydi", { timeout: 20000 }, async () => {
  const ctx = await fixture();

  const active = await ctx.service.start(ctx.club.id, ctx.kassir, { tableId: ctx.table.id });
  await assert.rejects(
    update(ctx, ctx.kassir, active.id, [{ method: 'card', amount: 1000 }]),
    rejectsWithKey('sessions.paymentsNotEditable'),
  );
  await ctx.service.cancel(ctx.club.id, ctx.admin, active.id, {});

  const customerId = (await database.query(
    `INSERT INTO customers ("clubId", name, phone) VALUES ($1, 'Qarzdor', '+998900000018') RETURNING id`,
    [ctx.club.id],
  ))[0].id;
  const debtGame = await play(ctx, { payments: [], isDebt: true, isTableDebt: true, customerName: 'Qarzdor', customerId });
  assert.equal(debtGame.paid, 0);
  await assert.rejects(
    update(ctx, ctx.admin, debtGame.id, [{ method: 'card', amount: 1000 }]),
    rejectsWithKey('sessions.paymentsNothingPaid'),
  );

  // Yopilgan smenadagi o'yin
  const shift = await ctx.shifts.open(ctx.club.id, ctx.kassir, { openingCash: 0 });
  const game = await play(ctx, { paymentMethod: 'cash' });
  await ctx.shifts.close(ctx.club.id, ctx.kassir, shift.id, { countedCash: game.paid });
  assert.equal((await ctx.service.findOne(ctx.club.id, game.id)).closedShiftId, shift.id);

  await assert.rejects(
    update(ctx, ctx.kassir, game.id, [{ method: 'card', amount: game.paid }]),
    rejectsWithKey('sessions.paymentsShiftClosed'),
  );
  assert.deepEqual((await rowsOf(game.id)).map((r) => r.method), ['cash']);

  const byAdmin = await update(ctx, ctx.admin, game.id, [{ method: 'card', amount: game.paid }], 'terminal cheki topildi');
  assert.equal(byAdmin.changed, true);
  assert.equal(byAdmin.closedShiftId, shift.id);
  assert.equal(methodLog(ctx).at(-1).meta.closedShiftId, shift.id);
  assert.equal(methodLog(ctx).at(-1).actorRole, UserRole.ADMIN);
  const stored = await ctx.shifts.findOne(ctx.club.id, shift.id);
  assert.deepEqual(stored.summary.byMethod, { cash: game.paid, card: 0, transfer: 0 }, "yopilgan smena Z-hisoboti o'zgarmaydi");
  assert.equal(stored.expectedCash, game.paid);

  // 24 soatdan eski o'yin (yopilgan smenada emas)
  const old = await play(ctx, { paymentMethod: 'cash' });
  await database.query(`UPDATE sessions SET "endTime" = now() - interval '25 hours' WHERE id = $1`, [old.id]);
  await assert.rejects(
    update(ctx, ctx.kassir, old.id, [{ method: 'card', amount: old.paid }]),
    rejectsWithKey('sessions.paymentsEditExpired'),
  );
  assert.equal((await update(ctx, ctx.admin, old.id, [{ method: 'card', amount: old.paid }])).changed, true);
});
