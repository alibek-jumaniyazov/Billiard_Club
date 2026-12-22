const assert = require('node:assert/strict');
const { before, after, test } = require('node:test');
const { createDataSource } = require('./postgres-helper.cjs');
const { ShiftsService } = require('../src/modules/shifts/shifts.service');
const { ShiftScheduleService } = require('../src/modules/shifts/shift-schedule.service');
const { SessionsService } = require('../src/modules/sessions/sessions.service');
const { LightsService, OVERRIDE_HOLD_MINUTES } = require('../src/modules/lights/lights.service');
const { Club } = require('../src/entities/club.entity');
const { Table } = require('../src/entities/table.entity');
const { User } = require('../src/entities/user.entity');
const { Session } = require('../src/entities/session.entity');
const { SessionSegment } = require('../src/entities/session-segment.entity');
const { Settings } = require('../src/entities/settings.entity');
const { CashShift } = require('../src/entities/cash-shift.entity');
const { ClubBridge } = require('../src/entities/club-bridge.entity');
const { TableLightEvent } = require('../src/entities/table-light-event.entity');
const { ClubStatus, LightDriver, LightMode, UserRole } = require('../src/entities/enums');

/**
 * AVTOMATIK SMENALAR (haqiqiy Postgres): jadval bo'yicha ochish/yopish, o'yinlar
 * davom etayotganda yopishni kechiktirish, 24 soatlik smena, qo'lda rejim va
 * muddati o'tgan klubga tegilmasligi, jurnal (Telegram xabari shu yerdan ketadi).
 * Oxirida — stol kartasidagi chiroqni muddatsiz yoqish (30 daqiqada o'chmaydi).
 */

let database;
let nextClub = 0;
before(async () => {
  database = await createDataSource().initialize();
  await database.runMigrations();
});
after(async () => { if (database?.isInitialized) await database.destroy(); });

/** Toshkent devor soati (UTC+5) -> Date */
const tk = (iso) => new Date(`${iso}+05:00`);

async function fixture(schedule = {}, clubFields = {}) {
  const n = ++nextClub;
  const club = await database.getRepository(Club).save({ name: `Smena klubi ${n}`, ...clubFields });
  await database.getRepository(Settings).save({
    clubId: club.id,
    timezone: 'Asia/Tashkent',
    shiftMode: 'auto',
    shiftOpenTime: '10:00',
    shiftCloseTime: '02:00',
    shiftOpeningCash: 50000,
    ...schedule,
  });
  const table = await database.getRepository(Table).save({ clubId: club.id, name: 'Stol 1', number: 1, pricePerHour: 30000 });
  const user = await database.getRepository(User).save({
    clubId: club.id, name: 'Kassir', username: `shift_kassir_${n}_${Date.now()}`, password: 'x', role: UserRole.KASSIR,
  });
  const audits = [];
  const audit = { log: (entry) => audits.push(entry) };
  const shifts = new ShiftsService(database.getRepository(CashShift), database.getRepository(Settings), database, audit);
  const tiers = { hasFeature: async () => true };
  const cron = new ShiftScheduleService(database, shifts, tiers);
  const sessions = new SessionsService(database, database.getRepository(Session), database.getRepository(SessionSegment));
  return { club, table, user, audits, shifts, cron, sessions };
}

const shiftsOf = (clubId) => database.getRepository(CashShift).find({ where: { clubId }, order: { id: 'ASC' } });
const actions = (audits, clubId) => audits.filter((a) => a.clubId === clubId).map((a) => a.action);

test('ish vaqti boshlanganda smena o‘zi ochiladi (bir marta), yopilish vaqtida o‘zi yopiladi', { timeout: 20000 }, async () => {
  const { club, audits, cron } = await fixture();

  await cron.runDue(tk('2026-12-20T09:59:15'));
  assert.equal((await shiftsOf(club.id)).length, 0, 'ish vaqtidan oldin ochilmaydi');

  await cron.runDue(tk('2026-12-20T10:00:15'));
  await cron.runDue(tk('2026-12-20T10:01:15'));
  let rows = await shiftsOf(club.id);
  assert.equal(rows.length, 1, 'takroriy tekshiruv ikkinchi smena ochmaydi');
  assert.equal(rows[0].openedAuto, true);
  assert.equal(rows[0].openedById, null);
  assert.equal(rows[0].openingCash, 50000);
  assert.equal(rows[0].openedAt.toISOString(), tk('2026-12-20T10:00:15').toISOString());
  const open = audits.find((a) => a.action === 'shift.open' && a.clubId === club.id);
  assert.equal(open.userId, null);
  assert.equal(open.actorRole, 'system');
  assert.deepEqual(open.meta.schedule, { openTime: '10:00', closeTime: '02:00' });
  assert.equal(open.meta.auto, true);

  await cron.runDue(tk('2026-12-21T01:59:15'));
  assert.equal((await shiftsOf(club.id))[0].closedAt, null, 'yopilish vaqtidan oldin ochiq');

  await cron.runDue(tk('2026-12-21T02:00:15'));
  rows = await shiftsOf(club.id);
  assert.equal(rows.length, 1, 'ish vaqtidan tashqarida yangi smena ochilmaydi');
  const closed = rows[0];
  assert.equal(closed.closedAt.toISOString(), tk('2026-12-21T02:00:15').toISOString());
  assert.equal(closed.closedAuto, true);
  assert.equal(closed.countedCash, null, 'kassa sanalmagan');
  assert.equal(closed.difference, null);
  assert.equal(closed.expectedCash, 50000, 'kutilgan naqd = boshlang‘ich + naqd tushum');
  assert.ok(closed.summary, 'Z-hisobot muhrlangan');
  const close = audits.find((a) => a.action === 'shift.close' && a.clubId === club.id);
  assert.equal(close.meta.auto, true);
  assert.equal(close.meta.reason, 'scheduled');

  // Ertasiga yana ochiladi
  await cron.runDue(tk('2026-12-21T10:00:15'));
  rows = await shiftsOf(club.id);
  assert.equal(rows.length, 2);
  assert.equal(rows[1].closedAt, null);
  assert.deepEqual(actions(audits, club.id), ['shift.open', 'shift.close', 'shift.open']);
});

test("o'yin davom etsa yopish kechiktiriladi (xabar bir marta), o'yin tugagach yopiladi", { timeout: 20000 }, async () => {
  const { club, table, user, audits, cron, sessions } = await fixture();
  await cron.runDue(tk('2026-12-20T10:00:15'));
  const game = await sessions.start(club.id, user, { tableId: table.id });

  await cron.runDue(tk('2026-12-21T02:00:15'));
  await cron.runDue(tk('2026-12-21T02:01:15'));
  let [shift] = await shiftsOf(club.id);
  assert.equal(shift.closedAt, null, "o'yin ketayotganda yopilmaydi");
  assert.ok(shift.autoCloseDeferredAt, 'kechiktirish belgilandi');
  const deferred = audits.filter((a) => a.action === 'shift.auto_close_deferred' && a.clubId === club.id);
  assert.equal(deferred.length, 1, 'egaga bir marta xabar');
  assert.equal(deferred[0].meta.activeSessions, 1);
  assert.equal(deferred[0].meta.dueAt, tk('2026-12-21T02:00:00').toISOString());

  await database.getRepository(Session).update({ id: game.id }, { status: 'completed', endTime: tk('2026-12-21T02:20:00') });
  await cron.runDue(tk('2026-12-21T02:21:15'));
  [shift] = await shiftsOf(club.id);
  assert.equal(shift.closedAt.toISOString(), tk('2026-12-21T02:21:15').toISOString());
  assert.equal(shift.closedAuto, true);
  const close = audits.find((a) => a.action === 'shift.close' && a.clubId === club.id);
  assert.equal(close.meta.reason, 'scheduled');
  assert.ok(close.meta.deferredSince);
});

test("o'yin keyingi ish kunigacha tugamasa — eski smena majburan yopilib, yangisi darhol ochiladi", { timeout: 20000 }, async () => {
  const { club, table, user, audits, cron, sessions } = await fixture();
  await cron.runDue(tk('2026-12-20T10:00:15'));
  await sessions.start(club.id, user, { tableId: table.id });
  await cron.runDue(tk('2026-12-21T02:00:15'));
  await cron.runDue(tk('2026-12-21T10:00:15'));
  const rows = await shiftsOf(club.id);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].closedAt.toISOString(), tk('2026-12-21T10:00:15').toISOString());
  assert.equal(rows[1].openedAt.toISOString(), tk('2026-12-21T10:00:15').toISOString(), 'smenalar orasida bo‘shliq yo‘q');
  const close = audits.find((a) => a.action === 'shift.close' && a.clubId === club.id);
  assert.equal(close.meta.reason, 'forced');
  assert.equal(close.meta.activeSessions, 1);
});

test('24 soatlik smena (08:00–08:00): bitta tekshiruvda yopiladi va yangisi ochiladi', { timeout: 20000 }, async () => {
  const { club, cron } = await fixture({ shiftOpenTime: '08:00', shiftCloseTime: '08:00' });
  await cron.runDue(tk('2026-12-20T08:00:15'));
  await cron.runDue(tk('2026-12-21T08:00:15'));
  const rows = await shiftsOf(club.id);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].closedAt.toISOString(), tk('2026-12-21T08:00:15').toISOString());
  assert.equal(rows[1].closedAt, null);
});

test("kassir ish vaqtida smenani qo'lda yopsa, avtomatika uni qayta ochmaydi; qo'lda yopish avvalgidek", { timeout: 20000 }, async (t) => {
  const { club, user, cron, shifts } = await fixture();
  await cron.runDue(tk('2026-12-20T10:00:15'));
  const [auto] = await shiftsOf(club.id);
  // Qo'lda yopish vaqti — o'sha ish oynasi ichida (haqiqiy sana emas): aks holda test
  // faqat 20-dekabrda o'tardi, keyingi kunlarda avtomatika yangi oyna smenasini ochadi
  t.mock.timers.enable({ apis: ['Date'], now: tk('2026-12-20T14:30:00').getTime() });
  let closed;
  try {
    closed = await shifts.close(club.id, user, auto.id, { countedCash: 50000 });
  } finally {
    t.mock.timers.reset();
  }
  assert.equal(closed.closedAt.toISOString(), tk('2026-12-20T14:30:00').toISOString());
  assert.equal(closed.closedAuto, false);
  assert.equal(closed.countedCash, 50000);
  await cron.runDue(new Date(closed.closedAt.getTime() + 60_000));
  assert.equal((await shiftsOf(club.id)).length, 1, 'qayta ochilmadi');
});

test("qo'lda rejim, muddati o'tgan yoki bloklangan klub — avtomatika tegmaydi", { timeout: 20000 }, async () => {
  const manual = await fixture({ shiftMode: 'manual' });
  const expired = await fixture({}, { status: ClubStatus.TRIAL, trialEndsAt: tk('2026-12-01T00:00:00') });
  const blocked = await fixture({}, { status: ClubStatus.BLOCKED });
  for (const item of [manual, expired, blocked]) {
    await item.cron.runDue(tk('2026-12-20T12:00:15'));
    assert.equal((await shiftsOf(item.club.id)).length, 0, item.club.name);
  }
});

test('jadval: ko‘rinish va o‘zgartirish (jurnalga yoziladi, noto‘g‘ri vaqt yozilmaydi)', { timeout: 20000 }, async () => {
  const { club, user, audits, shifts } = await fixture({ shiftMode: 'manual' });
  let view = await shifts.schedule(club.id, tk('2026-12-20T12:00:00'));
  assert.equal(view.mode, 'manual');
  assert.equal(view.nextOpenAt, null);

  view = await shifts.updateSchedule(club.id, { mode: 'auto', openTime: '09:30', closeTime: '23:00', openingCash: 100000 }, { id: user.id, role: 'admin' });
  assert.equal(view.mode, 'auto');
  assert.equal(view.openTime, '09:30');
  assert.equal(view.openingCash, 100000);
  assert.ok(view.nextOpenAt && view.nextCloseAt);

  // Ish vaqti ichida, smena hali ochilmagan — "hozir ochiladi"
  const pending = await shifts.schedule(club.id, tk('2026-12-20T12:00:00'));
  assert.equal(pending.openPending, true);
  assert.equal(pending.nextOpenAt, tk('2026-12-20T12:00:00').toISOString());
  // Ish vaqtidan tashqarida — keyingi ochilish ertalab
  const night = await shifts.schedule(club.id, tk('2026-12-20T23:30:00'));
  assert.equal(night.openPending, false);
  assert.equal(night.nextOpenAt, tk('2026-12-21T09:30:00').toISOString());
  const log = audits.find((a) => a.action === 'settings.shift_schedule' && a.clubId === club.id);
  assert.equal(log.meta.before.mode, 'manual');
  assert.equal(log.meta.after.mode, 'auto');

  await shifts.updateSchedule(club.id, { openTime: '9:30' }, { id: user.id, role: 'admin' });
  assert.equal((await shifts.schedule(club.id)).openTime, '09:30', "noto'g'ri format e'tiborsiz");

  const current = await shifts.current(club.id);
  assert.equal(current.schedule.mode, 'auto', 'joriy smena javobida jadval ham bor');
});

test("stol kartasidan qo'lda yoqilgan chiroq muddatsiz turadi, o'yin amali uni bekor qiladi", { timeout: 20000 }, async () => {
  const club = await database.getRepository(Club).save({ name: `Chiroq hold ${++nextClub}` });
  await database.getRepository(Settings).save({ clubId: club.id, timezone: 'Asia/Tashkent', lightMode: LightMode.BRIDGE });
  const table = await database.getRepository(Table).save({
    clubId: club.id, name: 'Stol 1', number: 1, pricePerHour: 25000,
    lightDriver: LightDriver.SHELLY_GEN2, lightHost: '192.168.30.21', lightChannel: 0,
  });
  const lights = new LightsService(database, database.getRepository(Table), database.getRepository(Settings),
    database.getRepository(ClubBridge), database.getRepository(TableLightEvent));

  const before = Date.now();
  const saved = await lights.setOverride(club.id, table.id, true, 'hold', null);
  const until = saved.lightOverrideUntil.getTime();
  assert.equal(saved.lightOverrideOn, true);
  assert.ok(until - before >= OVERRIDE_HOLD_MINUTES * 60_000 - 5_000, '30 kunlik muddat');
  assert.ok(until - before > 24 * 60 * 60_000, '24 soatlik oddiy chegaradan uzoq');

  // Oddiy muddat avvalgidek cheklanadi
  const timed = await lights.setOverride(club.id, table.id, false, 99999, null);
  assert.ok(timed.lightOverrideUntil.getTime() - Date.now() <= 24 * 60 * 60_000 + 5_000);

  await lights.setOverride(club.id, table.id, true, 'hold', null);
  await lights.onSessionChanged(club.id, table.id);
  const row = await database.getRepository(Table).findOneByOrFail({ id: table.id });
  assert.equal(row.lightOverrideOn, null, "o'yin amali qo'lda boshqaruvni bekor qiladi");
  assert.equal(row.lightOverrideUntil, null);
});
