const assert = require('node:assert/strict');
const { test } = require('node:test');
const Module = require('node:module');

/**
 * KAMERALAR (desktop) — parol va manzil qoidalari, sahifa -> asosiy jarayon ko'prigi.
 *
 * Eng muhim xavfsizlik qoidasi: kamera manzili o'zgarsa saqlangan parol ishlatilmaydi
 * (aks holda saytdagi xato manzilni o'z serveriga burib parolni olib qo'yardi).
 */

const invoked = [];
let desktopApi = null;
const fakeElectron = {
  contextBridge: { exposeInMainWorld: (_key, api) => { desktopApi = api; } },
  ipcRenderer: {
    send: () => {},
    invoke: async (channel, payload) => {
      invoked.push({ channel, payload });
      return null;
    },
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
let upsertCamera;
let publicCamera;
try {
  require('../preload.js');
  ({ upsertCamera, publicCamera } = require('../cameras.js'));
} finally {
  Module._load = originalLoad;
}
const { normalizeCamera } = require('../../bridge/lib/cameras/camera-url');

const seal = (text) => `sealed(${text})`;
let n = 0;
const makeId = () => `cam_test${String(++n).padStart(8, '0')}`;
const norm = (input) => {
  const result = normalizeCamera(input);
  assert.equal(result.error, undefined, result.error);
  return result.camera;
};

test('parol: saqlanadi, manzil o‘zgarsa o‘chadi, sahifaga chiqmaydi', () => {
  let { cameras, camera } = upsertCamera([], norm({ name: 'Stol 1', host: '192.168.1.64', username: 'admin', tableIds: [1] }), 'Sirli', seal, makeId);
  assert.equal(camera.passwordSealed, 'sealed(Sirli)');
  assert.equal(cameras.length, 1);
  const pub = publicCamera(camera);
  assert.equal(pub.hasPassword, true);
  assert.equal(pub.audio, true, 'ovoz sukut bo‘yicha yoziladi');
  assert.equal(publicCamera({ ...camera, audio: undefined }).audio, true, 'eski sozlama (maydonsiz) — ovoz yoqilgan');
  assert.equal(publicCamera({ ...camera, audio: false }).audio, false);
  assert.ok(!JSON.stringify(pub).includes('Sirli'));

  // Faqat nomi o'zgardi — parol qoladi
  let result = upsertCamera(cameras, norm({ id: camera.id, name: 'Stol 1 (burchak)', host: '192.168.1.64', username: 'admin', tableIds: [1] }), null, seal, makeId);
  assert.equal(result.camera.passwordSealed, 'sealed(Sirli)');
  assert.equal(result.passwordCleared, false);
  assert.equal(result.camera.passwordVersion, camera.passwordVersion, 'yozuvchi qayta yaratilmaydi');

  // Manzil boshqa xostga burildi, parol berilmadi — saqlangan parol o'chadi
  result = upsertCamera(result.cameras, norm({ id: camera.id, name: 'Stol 1', host: '203.0.113.9', username: 'admin', tableIds: [1] }), null, seal, makeId);
  assert.equal(result.camera.passwordSealed, '');
  assert.equal(result.passwordCleared, true);

  // Yangi parol bilan — saqlanadi, versiya oshadi (yozuvchi yangi parol bilan qayta ulanadi)
  const before = result.camera.passwordVersion;
  result = upsertCamera(result.cameras, norm({ id: camera.id, name: 'Stol 1', host: '203.0.113.9', username: 'admin', tableIds: [1] }), 'Yangi', seal, makeId);
  assert.equal(result.camera.passwordSealed, 'sealed(Yangi)');
  assert.ok(result.camera.passwordVersion > before);
  ({ cameras } = result);

  // Begona id bilan saqlab bo'lmaydi
  assert.throws(() => upsertCamera(cameras, norm({ id: 'cam_begona0000000', name: 'X', host: '10.0.0.1' }), null, seal, makeId), /topilmadi/);
});

test('bitta stol — bitta kamera; kamera soni cheklangan', () => {
  let { cameras } = upsertCamera([], norm({ name: 'A', host: '10.0.0.1', tableIds: [1, 2] }), '', seal, makeId);
  ({ cameras } = upsertCamera(cameras, norm({ name: 'B', host: '10.0.0.2', tableIds: [2, 3] }), '', seal, makeId));
  assert.deepEqual(cameras.map((c) => c.tableIds), [[1], [2, 3]]);
  let list = [];
  for (let i = 0; i < 32; i += 1) ({ cameras: list } = upsertCamera(list, norm({ name: `K${i}`, host: '10.0.0.1' }), '', seal, makeId));
  assert.throws(() => upsertCamera(list, norm({ name: 'ortiqcha', host: '10.0.0.1' }), '', seal, makeId), /32/);
});

test('preload: faqat ma’lum maydonlar o‘tadi, parol alohida', async () => {
  assert.equal(typeof desktopApi.cameras.save, 'function');
  await desktopApi.cameras.save({ name: 'Stol 2', vendor: 'hikvision', host: '192.168.1.65', tableIds: ['2', 'x', 3], evil: () => 1, __proto__: { polluted: true } }, 'parol');
  const { channel, payload } = invoked.at(-1);
  assert.equal(channel, 'billiardclub:cameras:save');
  assert.deepEqual(Object.keys(payload.camera).sort(), ['channel', 'host', 'id', 'name', 'port', 'stream', 'tableIds', 'url', 'username', 'vendor']);
  assert.deepEqual(payload.camera.tableIds, [2, 3]);
  assert.equal(payload.password, 'parol');
  // Ovoz: faqat aniq true/false o'tadi, boshqa qiymat — tashlanadi (saqlangan tanlov qoladi)
  await desktopApi.cameras.save({ name: 'Stol 2', vendor: 'hikvision', host: '192.168.1.65', audio: false });
  assert.equal(invoked.at(-1).payload.camera.audio, false);
  await desktopApi.cameras.save({ name: 'Stol 2', vendor: 'hikvision', host: '192.168.1.65', audio: 'ha' });
  assert.equal('audio' in invoked.at(-1).payload.camera, false);
  await desktopApi.cameras.test({ id: 'cam_x', name: 'Stol 2' });
  assert.equal(invoked.at(-1).payload.password, null, 'parol berilmasa — null (saqlangan parol faqat manzil o‘zgarmagan bo‘lsa)');
  await desktopApi.cameras.enable(12345);
  assert.deepEqual(invoked.at(-1), { channel: 'billiardclub:cameras:enable', payload: { token: '12345' } });
  await desktopApi.cameras.installFfmpeg('ru');
  assert.deepEqual(invoked.at(-1), { channel: 'billiardclub:cameras:install-ffmpeg', payload: { lang: 'ru' } });
  await desktopApi.cameras.installFfmpeg('ru" & calc.exe');
  assert.deepEqual(invoked.at(-1).payload, { lang: 'uz' }, 'FFmpeg o‘rnatishga sahifadan faqat ro‘yxatdagi til o‘tadi');
});
