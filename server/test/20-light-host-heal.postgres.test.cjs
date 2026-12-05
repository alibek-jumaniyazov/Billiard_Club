const assert = require('node:assert/strict');
const { before, after, test } = require('node:test');
const { createDataSource } = require('./postgres-helper.cjs');
const { LightsService } = require('../src/modules/lights/lights.service');
const { Club } = require('../src/entities/club.entity');
const { Table } = require('../src/entities/table.entity');
const { Settings } = require('../src/entities/settings.entity');
const { ClubBridge } = require('../src/entities/club-bridge.entity');
const { TableLightEvent } = require('../src/entities/table-light-event.entity');
const { LightDriver, LightMode } = require('../src/entities/enums');

/**
 * TUYA RELE IP MANZILI O'ZGARDI (Wi-Fi/router qayta yoqildi, DHCP boshqa IP berdi):
 * chiroq markazi releni qurilma ID si bo'yicha yangi manzilda topadi va hisobotda `host`
 * yuboradi — server stol sozlamasini yangilaydi (audit bilan), agentlar yangi holat
 * versiyasini oladi. Faqat Tuya, faqat lokal tarmoq IPv4 va faqat JORIY sozlama uchun.
 */

let database;
let nextClub = 0;
before(async () => {
  database = await createDataSource().initialize();
  await database.runMigrations();
});
after(async () => { if (database?.isInitialized) await database.destroy(); });

const OLD_HOST = '192.168.40.70';
const NEW_HOST = '192.168.40.83';
const TEST_KEY = '0123456789abcdef';

async function fixture(count = 1) {
  const club = await database.getRepository(Club).save({ name: `Host heal ${++nextClub}` });
  await database.getRepository(Settings).save({
    clubId: club.id, timezone: 'Asia/Tashkent', lightMode: LightMode.BRIDGE,
  });
  const tables = await database.getRepository(Table).save(Array.from({ length: count }, (_, index) => ({
    clubId: club.id, name: `Stol ${index + 1}`, number: index + 1, pricePerHour: 25000,
  })));
  const audits = [];
  const audit = { log: (entry) => audits.push(entry) };
  const service = new LightsService(database, database.getRepository(Table), database.getRepository(Settings),
    database.getRepository(ClubBridge), database.getRepository(TableLightEvent), audit);
  let woke = 0;
  const poke = service.pokeClub.bind(service);
  service.pokeClub = (clubId) => {
    woke += 1;
    poke(clubId);
  };
  return { club, tables, service, audits, woke: () => woke };
}

const tuya = (host, deviceId) => ({
  driver: LightDriver.TUYA, host, auth: TEST_KEY, config: { deviceId, version: '3.5', dps: [16] },
});

async function hostOf(tableId) {
  const [row] = await database.query('SELECT "lightHost" FROM tables WHERE id = $1', [tableId]);
  return row.lightHost;
}

const revisionOf = (state, tableId) => state.devices.find((device) => device.tableId === tableId).commandRevision;

test('yangi lokal IP: sozlama yangilanadi, audit yoziladi, versiya o‘zgaradi, natija ham qabul qilinadi', { timeout: 15000 }, async () => {
  const { club, tables: [table], service, audits, woke } = await fixture();
  await service.updateTableDevice(club.id, table.id, tuya(OLD_HOST, 'bf1234567890abcdefgh'));
  const before = await service.bridgeState(club.id);
  const [device] = before.devices;
  const wokeBefore = woke();
  const report = {
    tableId: table.id, ok: true, on: false, actual: false, commandRevision: device.commandRevision, host: NEW_HOST,
  };

  // Natija agent ishlagan (eski) revision bo'yicha yoziladi, keyin manzil yangilanadi
  assert.equal(await service.applyReport(club.id, [report]), 1);
  assert.equal(await hostOf(table.id), NEW_HOST);
  assert.equal(woke() - wokeBefore, 1, 'agentlarning uzun-pollingi uyg‘otildi');
  assert.deepEqual(audits, [{
    action: 'lights.host_auto_update', clubId: club.id, userId: null, actorRole: null,
    entity: 'table', entityId: table.id, meta: { from: OLD_HOST, to: NEW_HOST },
  }]);

  const after = await service.bridgeState(club.id);
  assert.notEqual(after.version, before.version, 'agentlar yangi manzilni oladi');
  assert.equal(after.devices[0].host, NEW_HOST);
  assert.notEqual(after.devices[0].commandRevision, device.commandRevision);
  // Rele o'sha: kalit, qurilma ID, DP va holat o'zgarmadi
  assert.equal(after.devices[0].auth, TEST_KEY);
  assert.deepEqual(after.devices[0].config, device.config);
  const saved = await database.getRepository(Table).findOneByOrFail({ id: table.id });
  assert.equal(saved.lightDriver, LightDriver.TUYA);
  assert.equal(saved.lightState, false);
  assert.equal(saved.lightError, null);
  assert.ok(saved.lightSyncedAt instanceof Date);

  // O'sha hisobot takror kelsa (eski revision) — hech narsa o'zgarmaydi
  assert.equal(await service.applyReport(club.id, [report]), 0);
  assert.equal(await hostOf(table.id), NEW_HOST);
  assert.equal(audits.length, 1);
  // Yangi revision bilan, manzil o'sha — yangilash ham, uyg'otish ham yo'q
  const wokeAfter = woke();
  assert.equal(await service.applyReport(club.id, [{
    ...report, commandRevision: after.devices[0].commandRevision,
  }]), 1);
  assert.equal(audits.length, 1);
  assert.equal(woke(), wokeAfter);
});

test('IP lar almashdi: ikkala stol bitta hisobotda o‘z manziliga o‘tadi (port saqlanadi)', { timeout: 15000 }, async () => {
  const { club, tables: [first, second], service, audits } = await fixture(2);
  await service.updateTableDevice(club.id, first.id, tuya('192.168.40.70', 'bfaaaaaaaaaaaaaaaaaa'));
  await service.updateTableDevice(club.id, second.id, tuya('192.168.40.71:6668', 'bfbbbbbbbbbbbbbbbbbb'));
  const state = await service.bridgeState(club.id);
  const item = (table, host) => ({
    tableId: table.id, ok: true, on: false, actual: false, commandRevision: revisionOf(state, table.id), host,
  });

  assert.equal(await service.applyReport(club.id, [
    item(first, '192.168.40.71'),
    item(second, '192.168.40.70:6668'),
  ]), 2);
  assert.equal(await hostOf(first.id), '192.168.40.71');
  assert.equal(await hostOf(second.id), '192.168.40.70:6668');
  assert.deepEqual(audits.map((entry) => [entry.entityId, entry.meta.from, entry.meta.to]), [
    [first.id, '192.168.40.70', '192.168.40.71'],
    [second.id, '192.168.40.71:6668', '192.168.40.70:6668'],
  ]);
});

test('qabul qilinmaydi: tashqi/loopback IP, nom, noto‘g‘ri format, xato natija, revisionsiz, Tuya emas, eski revision', { timeout: 15000 }, async () => {
  const { club, tables: [table, shelly], service, audits, woke } = await fixture(2);
  await service.updateTableDevice(club.id, table.id, tuya(OLD_HOST, 'bfcccccccccccccccccc'));
  await service.updateTableDevice(club.id, shelly.id, { driver: LightDriver.SHELLY_GEN2, host: '192.168.40.20', channel: 0 });
  const state = await service.bridgeState(club.id);
  const report = (overrides) => ({
    tableId: table.id, ok: true, on: false, actual: false, commandRevision: revisionOf(state, table.id), ...overrides,
  });
  const wokeBefore = woke();

  // Lokal tarmoqdan tashqari, loopback/link-local, nom va noto'g'ri formatdagi manzillar
  for (const host of ['8.8.8.8', '127.0.0.1:6668', '169.254.10.20', 'relay.local', '192.168.40.300', '192.168.40.83:99999']) {
    // eslint-disable-next-line no-await-in-loop
    await service.applyReport(club.id, [report({ host })]);
  }
  // Natija xato (rele ishlamadi) yoki revisionsiz (eski agent) — manzilga ishonib bo'lmaydi
  await service.applyReport(club.id, [report({ ok: false, error: 'timeout', host: NEW_HOST })]);
  await service.applyReport(club.id, [report({ commandRevision: undefined, host: NEW_HOST })]);
  // Tuya emas: boshqa drayverlarda rele qurilma ID si bo'yicha topilmaydi
  await service.applyReport(club.id, [{
    tableId: shelly.id, ok: true, on: false, actual: false, commandRevision: revisionOf(state, shelly.id), host: '192.168.40.21',
  }]);
  assert.equal(await hostOf(table.id), OLD_HOST);
  assert.equal(await hostOf(shelly.id), '192.168.40.20');
  assert.deepEqual(audits, []);
  assert.equal(woke(), wokeBefore);

  // Admin shu orada manzilni o'zgartirdi — eski revisionli hisobot uni bosib ketmaydi
  await service.updateTableDevice(club.id, table.id, { host: '192.168.40.90' });
  await service.applyReport(club.id, [report({ host: NEW_HOST })]);
  assert.equal(await hostOf(table.id), '192.168.40.90');
  assert.deepEqual(audits, []);
});

test('poyga: natija yozilgach admin manzilni o‘zgartirsa, agent topgan manzil uni bosib ketmaydi', { timeout: 15000 }, async () => {
  const { club, tables: [table], service, audits } = await fixture();
  await service.updateTableDevice(club.id, table.id, tuya(OLD_HOST, 'bfdddddddddddddddddd'));
  const [device] = (await service.bridgeState(club.id)).devices;
  const original = service.recordResult.bind(service);
  service.recordResult = async (...args) => {
    const saved = await original(...args);
    // Revision tekshirilgandan va natija yozilgandan keyin, manzil yangilanishidan OLDIN
    await database.query(`UPDATE tables SET "lightHost" = '192.168.40.91' WHERE id = $1`, [table.id]);
    return saved;
  };
  assert.equal(await service.applyReport(club.id, [{
    tableId: table.id, ok: true, on: false, actual: false, commandRevision: device.commandRevision, host: NEW_HOST,
  }]), 1);
  assert.equal(await hostOf(table.id), '192.168.40.91');
  assert.deepEqual(audits, []);
});
