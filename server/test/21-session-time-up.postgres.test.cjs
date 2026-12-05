const assert = require('node:assert/strict');
const { before, after, test } = require('node:test');
const { createDataSource } = require('./postgres-helper.cjs');
const { SessionsService } = require('../src/modules/sessions/sessions.service');
const { LightsService } = require('../src/modules/lights/lights.service');
const { Club } = require('../src/entities/club.entity');
const { Table } = require('../src/entities/table.entity');
const { User } = require('../src/entities/user.entity');
const { Session } = require('../src/entities/session.entity');
const { SessionSegment } = require('../src/entities/session-segment.entity');
const { Settings } = require('../src/entities/settings.entity');
const { ClubBridge } = require('../src/entities/club-bridge.entity');
const { TableLightEvent } = require('../src/entities/table-light-event.entity');
const { Reservation } = require('../src/entities/reservation.entity');
const { LightDriver, LightMode, PaymentMethod, SessionStatus, UserRole } = require('../src/entities/enums');

/**
 * VAQTI TUGAGAN O'YIN AVTOMATIK TO'XTAYDI ("30 daqiqaga", "50 000 so'mga").
 *
 * Cheklov tugagan soniyada:
 *  - o'yin to'xtaydi (status 'paused', pausedAt = expiredAt) — hisob AYNAN shu paytda
 *    muzlaydi, hisob-kitob qachon qilinmasin keyingi vaqt hisoblanmaydi;
 *  - stol chirog'i o'chadi (grace ham, bron oldidan yoqish ham yo'q);
 *  - stol "to'lanmagan" bo'lib hisob-kitobni kutadi; davom ettirish faqat uzaytirish bilan.
 * Oflayn navbatdan kelgan amallar to'xtash bilan to'qnashganda server o'sha PAYT bo'yicha
 * hal qiladi (to'xtash qaytariladi yoki aynan tugash paytida qo'llanadi).
 */

let database;
let nextClub = 0;
before(async () => {
  database = await createDataSource().initialize();
  await database.runMigrations();
});
after(async () => { if (database?.isInitialized) await database.destroy(); });

const MINUTE = 60 * 1000;
const PRICE = 60000; // soatiga: 1 daqiqa = 1 000 so'm

async function fixture(prices = [PRICE], settings = {}) {
  const n = ++nextClub;
  const club = await database.getRepository(Club).save({ name: `Vaqt klubi ${n}` });
  await database.getRepository(Settings).save({
    clubId: club.id, timezone: 'Asia/Tashkent', lightMode: LightMode.BRIDGE, ...settings,
  });
  const tables = [];
  for (let i = 0; i < prices.length; i += 1) {
    tables.push(await database.getRepository(Table).save({
      clubId: club.id, name: `Stol ${i + 1}`, number: i + 1, pricePerHour: prices[i],
    }));
  }
  const user = await database.getRepository(User).save({
    clubId: club.id, name: 'Kassir', username: `vaqt_kassir_${n}_${Date.now()}`, password: 'x', role: UserRole.KASSIR,
  });
  const audit = [];
  const auditService = { log: (entry) => audit.push(entry) };
  const lights = new LightsService(database, database.getRepository(Table), database.getRepository(Settings),
    database.getRepository(ClubBridge), database.getRepository(TableLightEvent));
  const service = new SessionsService(
    database, database.getRepository(Session), database.getRepository(SessionSegment), auditService, lights,
  );
  return { club, table: tables[0], tables, user, service, lights, audit };
}

const stored = (id) => database.getRepository(Session).findOneByOrFail({ id });
const ms = (value) => (value ? new Date(value).getTime() : null);
const iso = (value) => new Date(value).toISOString();
const key = (error) => error?.getResponse?.().key;
const rejectsWith = (code) => (error) => {
  assert.equal(error.getStatus(), 400);
  assert.equal(key(error), code);
  return true;
};

/**
 * O'yin vaqtini o'tmishga suradi (o'yin `shiftMs` oldin boshlangandek): boshlanish,
 * segmentlar, pauza va tugash payti birga siljiydi — soatni kutmasdan "30 daqiqa o'tdi".
 */
async function shiftBack(sessionId, shiftMs) {
  await database.query(
    `UPDATE sessions
        SET "startTime" = "startTime" - $2::int * interval '1 millisecond',
            "pausedAt" = "pausedAt" - $2::int * interval '1 millisecond',
            "planEndsAt" = "planEndsAt" - $2::int * interval '1 millisecond'
      WHERE id = $1`,
    [sessionId, shiftMs],
  );
  await database.query(
    `UPDATE session_segments
        SET "startedAt" = "startedAt" - $2::int * interval '1 millisecond',
            "endedAt" = "endedAt" - $2::int * interval '1 millisecond'
      WHERE "sessionId" = $1`,
    [sessionId, shiftMs],
  );
  return stored(sessionId);
}

test('“30 daqiqaga” o‘yin: tugash payti yoziladi, fon tekshiruvi AYNAN shu paytda to‘xtatadi, hisob muzlaydi', { timeout: 20000 }, async () => {
  const { club, tables, user, service, audit } = await fixture([PRICE, PRICE, PRICE]);
  const started = await service.start(club.id, user, { tableId: tables[0].id, plannedMinutes: 30 });
  assert.equal(ms(started.planEndsAt), ms(started.startTime) + 30 * MINUTE);
  assert.equal(started.expiredAt, null);

  // Boshqa o'yinlarga tegilmaydi: cheklovsiz, pauzadagi va yangi qoidagacha boshlangan (planEndsAt yo'q)
  const plain = await service.start(club.id, user, { tableId: tables[1].id });
  const legacy = await service.start(club.id, user, { tableId: tables[2].id, plannedMinutes: 30 });
  await database.query(`UPDATE sessions SET "planEndsAt" = NULL WHERE id = $1`, [legacy.id]);
  await shiftBack(plain.id, 40 * MINUTE);
  await shiftBack(legacy.id, 40 * MINUTE);

  const shifted = await shiftBack(started.id, 40 * MINUTE);
  const stopAt = ms(shifted.planEndsAt);
  assert.ok(stopAt < Date.now() - 9 * MINUTE);
  assert.ok(await service.stopTimeUpSessions() >= 1);

  const stopped = await stored(started.id);
  assert.equal(stopped.status, SessionStatus.PAUSED);
  assert.equal(ms(stopped.expiredAt), stopAt);
  assert.equal(ms(stopped.pausedAt), stopAt, 'to‘xtash — tugash soniyasida (fon tekshiruvi kechikkani hisoblanmaydi)');
  assert.equal(stopped.planEndsAt, null);
  const log = audit.find((entry) => entry.action === 'session.time_up' && entry.entityId === started.id);
  assert.ok(log, 'audit jurnalida tizim to‘xtatgani yoziladi');
  assert.equal(log.meta.tableId, tables[0].id);
  assert.equal(log.meta.plannedMinutes, 30);

  assert.equal((await stored(plain.id)).status, SessionStatus.ACTIVE);
  assert.equal((await stored(legacy.id)).status, SessionStatus.ACTIVE, 'eski o‘yin avvalgidek davom etadi');
  // Takroriy tekshiruv hech narsani o'zgartirmaydi
  await service.stopTimeUpSessions();
  assert.equal(ms((await stored(started.id)).pausedAt), stopAt);

  // Chek: 30 daqiqa = 30 000, vaqt tugagani ko'rinadi
  const receipt = await service.receipt(club.id, started.id);
  assert.equal(receipt.status, SessionStatus.PAUSED);
  assert.equal(ms(receipt.timeUpAt), stopAt);
  assert.equal(receipt.planEndsAt, null);
  assert.equal(receipt.durationSeconds, 30 * 60);
  assert.equal(receipt.tableAmount, 30000);

  // Bir necha daqiqadan keyingi hisob-kitob ham 30 000
  const result = await service.end(club.id, user, started.id, {
    expectedBarAmount: 0, payments: [{ method: PaymentMethod.CASH, amount: 30000 }],
  });
  assert.equal(result.durationSeconds, 30 * 60);
  assert.equal(result.tableAmount, 30000);
  const done = await stored(started.id);
  assert.equal(done.status, SessionStatus.COMPLETED);
  assert.equal(ms(done.expiredAt), stopAt, 'avtomatik to‘xtagan payt tarixda qoladi');
  assert.equal(done.planEndsAt, null);
});

test('fon tekshiruvi hali yetmagan bo‘lsa ham chek va hisob-kitob tugash paytida to‘xtaydi', { timeout: 20000 }, async () => {
  const { club, table, user, service } = await fixture();
  const started = await service.start(club.id, user, { tableId: table.id, plannedMinutes: 30 });
  const shifted = await shiftBack(started.id, 45 * MINUTE);
  const stopAt = ms(shifted.planEndsAt);
  assert.equal(shifted.status, SessionStatus.ACTIVE, 'bazada hali faol (fon tekshiruvi ishlamagan)');

  const receipt = await service.receipt(club.id, started.id);
  assert.equal(receipt.status, SessionStatus.PAUSED);
  assert.equal(ms(receipt.pausedAt), stopAt);
  assert.equal(ms(receipt.timeUpAt), stopAt);
  assert.equal(receipt.planEndsAt, null);
  assert.equal(receipt.tableAmount, 30000);

  const result = await service.end(club.id, user, started.id, {
    expectedBarAmount: 0, payments: [{ method: PaymentMethod.CASH, amount: 30000 }],
  });
  assert.equal(result.tableAmount, 30000);
  assert.equal(ms((await stored(started.id)).expiredAt), stopAt);
});

test('vaqti tugagan o‘yin: oddiy davom ettirish, pauza va ko‘chirish rad etiladi; uzaytirish AMAL paytidan davom ettiradi', { timeout: 20000 }, async () => {
  const { club, tables, user, service } = await fixture([PRICE, PRICE]);
  const started = await service.start(club.id, user, { tableId: tables[0].id, plannedMinutes: 30 });
  await shiftBack(started.id, 40 * MINUTE);
  await service.stopTimeUpSessions();
  const stopped = await stored(started.id);
  assert.equal(stopped.status, SessionStatus.PAUSED);

  await assert.rejects(() => service.resume(club.id, started.id), rejectsWith('sessions.timeUp'));
  await assert.rejects(() => service.pause(club.id, started.id), rejectsWith('sessions.timeUp'));
  await assert.rejects(
    () => service.transfer(club.id, started.id, { tableId: tables[1].id }),
    rejectsWith('sessions.timeUp'),
  );
  // Oflayn navbatdagi takror pauza/davom ettirish zararsiz — o'yin to'xtagan holda qoladi
  await service.resume(club.id, started.id, { offlineAt: iso(Date.now()) });
  await service.pause(club.id, started.id, { offlineAt: iso(Date.now()) });
  assert.equal(ms((await stored(started.id)).expiredAt), ms(stopped.expiredAt));

  // "+30 daqiqa": 60 daqiqalik reja, o'yin HOZIRDAN davom etadi, kutilgan ~10 daqiqa hisoblanmaydi
  const before = Date.now();
  const extended = await service.updatePlan(club.id, started.id, { plannedMinutes: 60 });
  const after = Date.now();
  assert.equal(extended.status, SessionStatus.ACTIVE);
  assert.equal(extended.expiredAt, null);
  assert.equal(extended.pausedAt, null);
  const waited = extended.totalPausedMs;
  assert.ok(waited >= before - ms(stopped.expiredAt) && waited <= after - ms(stopped.expiredAt));
  assert.ok(ms(extended.planEndsAt) >= before + 30 * MINUTE - 5 && ms(extended.planEndsAt) <= after + 30 * MINUTE + 5);
  // Kutish ochiq segmentga ham yoziladi (ko'chirish va limit hisobi to'g'ri qolsin)
  const [segment] = await database.getRepository(SessionSegment).findBy({ sessionId: started.id });
  assert.equal(segment.pausedMs, waited);

  // Chek: 30 daqiqa o'ynalgan, kutish yo'q
  const receipt = await service.receipt(club.id, started.id);
  assert.ok(receipt.durationSeconds >= 30 * 60 && receipt.durationSeconds <= 30 * 60 + 2);
  assert.equal(receipt.timeUpAt, null);
  assert.equal(ms(receipt.planEndsAt), ms(extended.planEndsAt));
});

test('cheklovni olib tashlash ham vaqti tugagan o‘yinni davom ettiradi (cheklovsiz)', { timeout: 20000 }, async () => {
  const { club, table, user, service } = await fixture();
  const started = await service.start(club.id, user, { tableId: table.id, limitAmount: 30000 });
  await shiftBack(started.id, 45 * MINUTE);
  await service.stopTimeUpSessions();
  assert.equal((await stored(started.id)).status, SessionStatus.PAUSED);

  const open = await service.updatePlan(club.id, started.id, { plannedMinutes: null });
  assert.equal(open.status, SessionStatus.ACTIVE);
  assert.equal(open.limitAmount, null);
  assert.equal(open.planEndsAt, null);
  assert.equal(open.expiredAt, null);
  await service.stopTimeUpSessions();
  assert.equal((await stored(started.id)).status, SessionStatus.ACTIVE, 'cheklovsiz o‘yin to‘xtamaydi');
});

test('oflayn: to‘xtashdan OLDIN bosilgan pauza — to‘xtash qaytariladi; kech kelgan davom ettirish — qayta to‘xtaydi', { timeout: 20000 }, async () => {
  const { club, table, user, service } = await fixture();
  const started = await service.start(club.id, user, { tableId: table.id, plannedMinutes: 30 });
  const shifted = await shiftBack(started.id, 40 * MINUTE);
  const t0 = ms(shifted.startTime);
  await service.stopTimeUpSessions();
  assert.equal(ms((await stored(started.id)).expiredAt), t0 + 30 * MINUTE);

  // Kassa internetsiz 20-daqiqada pauza qilgan edi (server bilmagan va 30-daqiqada to'xtatgan)
  const paused = await service.pause(club.id, started.id, { offlineAt: iso(t0 + 20 * MINUTE) });
  assert.equal(paused.status, SessionStatus.PAUSED);
  assert.equal(ms(paused.pausedAt), t0 + 20 * MINUTE);
  assert.equal(paused.expiredAt, null, 'to‘xtash qaytarildi — o‘sha paytda o‘yin hali davom etayotgan edi');
  assert.equal(paused.planEndsAt, null);

  // 25-daqiqada davom ettirilgan: reja 5 daqiqa suriladi (35-daqiqa) — u ham o'tib ketgan
  const resumed = await service.resume(club.id, started.id, { offlineAt: iso(t0 + 25 * MINUTE) });
  assert.equal(resumed.status, SessionStatus.PAUSED);
  assert.equal(ms(resumed.expiredAt), t0 + 35 * MINUTE);
  assert.equal(resumed.totalPausedMs, 5 * MINUTE);

  // 38-daqiqada oflayn hisob-kitob: 30 daqiqa o'ynalgan = 30 000
  const result = await service.end(club.id, user, started.id, {
    offlineAt: iso(t0 + 38 * MINUTE),
    expectedBarAmount: 0,
    payments: [{ method: PaymentMethod.CASH, amount: 30000 }],
  });
  assert.equal(result.durationSeconds, 30 * 60);
  assert.equal(result.tableAmount, 30000);
  assert.equal(result.offlineMismatch, null);
});

test('oflayn boshlangan o‘yinning vaqti navbat yetguncha tugagan — o‘sha paytda to‘xtagan holda yoziladi', { timeout: 20000 }, async () => {
  const { club, table, user, service } = await fixture();
  const t0 = Date.now() - 50 * MINUTE;
  const started = await service.start(club.id, user, { tableId: table.id, plannedMinutes: 30, offlineAt: iso(t0) });
  const row = await stored(started.id);
  assert.equal(row.status, SessionStatus.PAUSED);
  assert.equal(ms(row.expiredAt), t0 + 30 * MINUTE);
  assert.equal(ms(row.pausedAt), t0 + 30 * MINUTE);
});

test('cheklov o‘ynalgan vaqtdan kichik qilinsa — o‘yin AMAL paytida to‘xtaydi, o‘ynalgan vaqt hisobdan chiqmaydi', { timeout: 20000 }, async () => {
  const { club, table, user, service } = await fixture();
  const started = await service.start(club.id, user, { tableId: table.id, plannedMinutes: 120 });
  await shiftBack(started.id, 60 * MINUTE);

  const before = Date.now();
  const cut = await service.updatePlan(club.id, started.id, { plannedMinutes: 30 });
  assert.equal(cut.status, SessionStatus.PAUSED);
  assert.ok(ms(cut.expiredAt) >= before - 5, 'to‘xtash o‘tmishga (30-daqiqaga) qaytmaydi');
  const receipt = await service.receipt(club.id, started.id);
  assert.ok(receipt.durationSeconds >= 60 * 60 && receipt.durationSeconds <= 60 * 60 + 2);
  assert.ok(receipt.tableAmount >= 60000);
});

test('summa limiti: ko‘chirilganda qolgan pul YANGI stol narxida vaqtga aylanadi', { timeout: 20000 }, async () => {
  const { club, tables, user, service } = await fixture([PRICE, 30000]);
  // 60 000 so'm 60 000/soat stolda — 1 soat. 30 daqiqa o'ynaldi (30 000), qoldi 30 000
  const started = await service.start(club.id, user, { tableId: tables[0].id, limitAmount: 60000 });
  await shiftBack(started.id, 30 * MINUTE);
  const before = Date.now();
  const moved = await service.transfer(club.id, started.id, { tableId: tables[1].id });
  const after = Date.now();
  // Qolgan 30 000 so'm 30 000/soat stolda — yana 1 soat
  assert.ok(ms(moved.planEndsAt) >= before + 60 * MINUTE - 1000 && ms(moved.planEndsAt) <= after + 60 * MINUTE + 1000);
  assert.equal(moved.status, SessionStatus.ACTIVE);
});

test('chiroq: vaqti tugagan stol o‘chiq (bron oldidan ham), hisob-kitobdan keyin grace yo‘q, uzaytirilsa yonadi', { timeout: 20000 }, async () => {
  const { club, tables, user, service, lights } = await fixture([PRICE, PRICE, PRICE], {
    lightOffDelaySec: 120, lightPreOnMinutes: 15,
  });
  for (const [index, table] of tables.entries()) {
    await lights.updateTableDevice(club.id, table.id, { driver: LightDriver.SHELLY_GEN2, host: '192.168.40.20', channel: index });
  }
  const device = async (tableId) => (await lights.bridgeState(club.id)).devices.find((item) => item.tableId === tableId);

  const timed = await service.start(club.id, user, { tableId: tables[0].id, plannedMinutes: 30 });
  const playing = await device(tables[0].id);
  assert.equal(playing.desired, true);
  assert.equal(playing.model.session, 'active');
  assert.equal(ms(playing.model.planEndsAt), ms(timed.planEndsAt), 'markaz chiroqni o‘zi aynan shu soniyada o‘chiradi');

  // Tugash payti o'tdi — fon tekshiruvidan OLDIN ham chiroq o'chiq
  const shifted = await shiftBack(timed.id, 40 * MINUTE);
  const early = await device(tables[0].id);
  assert.equal(early.desired, false);
  assert.equal(early.model.session, null, 'eski markaz ham chiroqni o‘chirsin');
  assert.equal(ms(early.model.timeUpAt), ms(shifted.planEndsAt));

  await service.stopTimeUpSessions();
  // Shu stolga 10 daqiqadan keyin bron — to'lanmagan stolda chiroq baribir yonmaydi
  await database.getRepository(Reservation).save({
    clubId: club.id, tableId: tables[0].id, customerName: 'Bron',
    startsAt: new Date(Date.now() + 10 * MINUTE), endsAt: new Date(Date.now() + 70 * MINUTE), status: 'confirmed',
  });
  const stopped = await device(tables[0].id);
  assert.equal(stopped.desired, false);
  assert.equal(stopped.model.session, null);
  assert.equal(ms(stopped.model.timeUpAt), ms(shifted.planEndsAt));
  assert.equal(stopped.model.planEndsAt, null);

  // Uzaytirildi — yana yonadi
  await service.updatePlan(club.id, timed.id, { plannedMinutes: 60 });
  const extended = await device(tables[0].id);
  assert.equal(extended.desired, true);
  assert.equal(extended.model.session, 'active');
  assert.equal(extended.model.timeUpAt, null);

  // Vaqti tugagan o'yinning hisob-kitobi: "o'yin tugadi" kechikishi (grace) qo'llanmaydi
  const second = await service.start(club.id, user, { tableId: tables[1].id, plannedMinutes: 30 });
  await shiftBack(second.id, 40 * MINUTE);
  await service.stopTimeUpSessions();
  await service.end(club.id, user, second.id, {
    expectedBarAmount: 0, payments: [{ method: PaymentMethod.CASH, amount: 30000 }],
  });
  const paid = await device(tables[1].id);
  assert.equal(paid.desired, false, 'to‘lovdan keyin chiroq qayta yonib ketmaydi');
  assert.equal(paid.model.lastEndAt, null);

  // Taqqoslash: oddiy o'yin tugaganda grace (120 s) avvalgidek ishlaydi
  const normal = await service.start(club.id, user, { tableId: tables[2].id });
  await service.end(club.id, user, normal.id, { paymentMethod: PaymentMethod.CASH });
  const grace = await device(tables[2].id);
  assert.equal(grace.desired, true);
  assert.ok(grace.model.lastEndAt);
});
