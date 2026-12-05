const assert = require('node:assert/strict');
const { test } = require('node:test');
const Module = require('node:module');

/**
 * Kassa ekrani -> preload.js -> asosiy jarayon (lights.js) -> chiroq markazi (bridge/lib/hub.js).
 *
 * "30 daqiqaga" o'yin maydonlari (`planEndsAt`, `timeUpAt`) butun yo'l bo'ylab yetib borishi
 * SHART: kassa ma'lumoti bulutdan yangiroq bo'lsa markaz o'yin cheklovini aynan shundan oladi.
 * Ular yo'lda tushib qolsa chiroq vaqt tugaganda o'chmaydi, hisob-kitobdan keyin esa grace
 * bilan qayta yonadi.
 */

// Electron o'rniga soxta modul: preload ochgan API va yuborilgan IPC xabarlari ushlanadi
const sent = [];
let desktopApi = null;
const fakeElectron = {
  contextBridge: { exposeInMainWorld: (_key, api) => { desktopApi = api; } },
  ipcRenderer: {
    send: (channel, payload) => sent.push({ channel, payload }),
    invoke: async () => null,
    on: () => {},
    removeListener: () => {},
  },
  app: {},
  ipcMain: {},
  safeStorage: {},
};
const originalLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  return request === 'electron' ? fakeElectron : originalLoad.call(this, request, parent, isMain);
};
let sanitizeView;
try {
  require('../preload.js');
  ({ sanitizeView } = require('../lights.js'));
} finally {
  Module._load = originalLoad;
}

const drivers = require('../../bridge/lib/drivers');
const { LightHub } = require('../../bridge/lib/hub');

const relays = new Map();
drivers.register({
  name: 'desktop_view_fake',
  readback: () => true,
  lockKey: (device) => `fake:${device.host}`,
  async write(device, physical) {
    relays.set(device.tableId, physical);
  },
  async read(device) {
    return [relays.has(device.tableId) ? relays.get(device.tableId) : null];
  },
});

const T = Date.parse('2026-12-05T18:00:00Z');
const MIN = 60_000;
const iso = (ms) => new Date(ms).toISOString();

/** Kassa ekrani yuborgan ko'rinish preload va asosiy jarayondan o'tib markazga shu holda yetadi */
function throughShell(view) {
  sent.length = 0;
  desktopApi.lights.pushView(view);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].channel, 'billiardclub:lights:view');
  // IPC xabarni strukturaviy nusxalab uzatadi
  return sanitizeView(structuredClone(sent[0].payload));
}

function setup(t, model, rules) {
  const clock = { t: T };
  relays.clear();
  const hub = new LightHub({ now: () => clock.t, sleep: async () => {} });
  hub.start();
  t.after(() => hub.stop());
  hub.applyCloudData({
    version: `v-${T}`, serverNow: iso(T), forceSyncMs: 3_600_000, verify: false, rules,
    devices: [{
      tableId: 1, tableNumber: 1, tableName: 'Stol 1', driver: 'desktop_view_fake', host: 'relay-1',
      channel: 0, inverted: false, auth: null, onUrl: null, offUrl: null, config: null,
      desired: false, commandRevision: 'rev-1',
      model: { session: null, lastEndAt: null, overrideOn: null, overrideUntil: null, reservations: [], ...model },
    }],
  });
  return { hub, clock };
}

async function relay(hub) {
  await hub.reconcile();
  return relays.get(1);
}

test('preload va asosiy jarayon "30 daqiqaga" maydonlarini o‘tkazadi, begona turlarni tashlaydi', () => {
  const view = throughShell({
    fetchedAt: iso(T),
    serverNow: iso(T),
    tables: [
      { tableId: 1, session: 'active', since: iso(T), pending: false, endedAt: null, planEndsAt: iso(T + 30 * MIN), timeUpAt: null, extra: 'x' },
      { tableId: 2, session: null, since: T, pending: true, endedAt: null, planEndsAt: null, timeUpAt: T - MIN },
      { tableId: 3, session: 'active', planEndsAt: { at: 1 }, timeUpAt: ['x'] },
    ],
  });
  assert.deepEqual(view, {
    fetchedAt: iso(T),
    serverNow: iso(T),
    tables: [
      { tableId: 1, session: 'active', since: iso(T), pending: false, endedAt: null, planEndsAt: iso(T + 30 * MIN), timeUpAt: null },
      { tableId: 2, session: null, since: T, pending: true, endedAt: null, planEndsAt: null, timeUpAt: T - MIN },
      { tableId: 3, session: 'active', since: null, pending: false, endedAt: null, planEndsAt: null, timeUpAt: null },
    ],
  });
});

test('kassa ma’lumoti yangiroq: "30 daqiqaga" o‘yinda chiroq AYNAN tugash soniyasida o‘chadi', async (t) => {
  const rules = { offOnPause: false, offDelaySec: 300, preOnMinutes: 0 };
  const { hub, clock } = setup(t, {}, rules);
  const planEndsAt = T + 31 * MIN;

  // Bulut surati (T) o'yindan oldingi; kassa o'yinni serverdan T+1 da olgan — kassa ma'lumoti g'olib
  clock.t = T + MIN;
  hub.cloud.online = false;
  hub.pushView(throughShell({ fetchedAt: iso(T + MIN), serverNow: iso(T + MIN), tables: [
    { tableId: 1, session: 'active', since: iso(T + MIN), pending: false, endedAt: null, planEndsAt: iso(planEndsAt), timeUpAt: null },
  ] }));
  assert.equal(await relay(hub), true);

  clock.t = planEndsAt - 1;
  assert.equal(await relay(hub), true);
  clock.t = planEndsAt;
  assert.equal(await relay(hub), false, 'vaqt tugadi — chiroq o‘chishi kerak');
});

test('vaqt tugab o‘chgan chiroq internetsiz hisob-kitobdan keyin grace bilan qayta YONMAYDI', async (t) => {
  const rules = { offOnPause: false, offDelaySec: 300, preOnMinutes: 0 };
  const planEndsAt = T + 10 * MIN;
  const { hub, clock } = setup(t, { session: 'active', planEndsAt: iso(planEndsAt) }, rules);
  assert.equal(await relay(hub), true);

  clock.t = planEndsAt + 1000;
  hub.cloud.online = false;
  assert.equal(await relay(hub), false);

  // Kassa internetsiz hisob-kitob qildi (navbatda): stol bo'sh, `timeUpAt` bilan — grace yo'q
  clock.t = planEndsAt + 2 * MIN;
  hub.pushView(throughShell({ fetchedAt: iso(T), tables: [
    { tableId: 1, session: null, since: iso(planEndsAt + 2 * MIN), pending: true, endedAt: null, planEndsAt: null, timeUpAt: iso(planEndsAt) },
  ] }));
  assert.equal(await relay(hub), false, 'hisob-kitobdan keyin chiroq qayta yonmasligi kerak');
});
