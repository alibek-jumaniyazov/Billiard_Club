const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const Module = require('node:module');
const { EventEmitter } = require('node:events');

/**
 * AVTOMATIK YANGILANISH (desktop/updater.js) — electron va electron-updater soxta.
 *  - yuklab olingan yangilanish ekrandan yo'qolmaydi (keyingi tekshiruv/xato uni o'chirmaydi);
 *  - «Yangilash» bosilganda o'rnatgich JIM ishga tushadi va dastur O'ZI qayta ochiladi;
 *  - yuborilmagan amal bo'lsa so'raladi, bekor qilinsa o'rnatilmaydi;
 *  - o'rnatish boshlanmasa yoki xato bersa — tugma qaytadi;
 *  - Program Files ga o'rnatilgan (yozib bo'lmaydigan) dasturda `needsAdmin`.
 */

const UPDATER = path.join(__dirname, '..', 'updater.js');
const TRUSTED = { trusted: true };
const HOUR = 60 * 60 * 1000;

const flush = () => new Promise((resolve) => setImmediate(resolve));

function setup(t, { packaged = true, confirm = async () => true, appDirWritable = true } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });

  const handlers = new Map();
  const listeners = new Map();
  const sent = [];
  const win = { isDestroyed: () => false, webContents: { send: (channel, status) => sent.push({ channel, ...status }) } };
  const fakeElectron = {
    app: { isPackaged: packaged },
    ipcMain: {
      handle: (channel, fn) => handlers.set(channel, fn),
      on: (channel, fn) => listeners.set(channel, fn),
    },
  };
  const updater = new EventEmitter();
  updater.checks = 0;
  updater.installs = [];
  updater.onInstall = null;
  updater.checkForUpdates = () => {
    updater.checks += 1;
    return Promise.resolve(null);
  };
  updater.quitAndInstall = (isSilent, isForceRunAfter) => {
    updater.installs.push({ isSilent, isForceRunAfter });
    updater.onInstall?.();
  };
  updater.setFeedURL = (options) => {
    updater.feed = options;
  };
  const writes = [];
  const realFs = require('node:fs');
  const fakeFs = {
    ...realFs,
    writeFileSync: (file) => {
      writes.push(file);
      if (!appDirWritable) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
    },
    unlinkSync: () => {},
  };

  const originalLoad = Module._load;
  Module._load = function load(request, parent, isMain) {
    if (request === 'electron') return fakeElectron;
    if (request === 'electron-updater') return { autoUpdater: updater };
    if (request === 'fs' && parent?.filename === UPDATER) return fakeFs;
    return originalLoad.call(this, request, parent, isMain);
  };
  let mod;
  try {
    delete require.cache[UPDATER];
    mod = require(UPDATER);
    // electron-updater initUpdater ichida yuklanadi — almashtirish shu paytgacha turadi
    mod.initUpdater({
      feedBase: 'https://billiardclub.uz/',
      getWindow: () => win,
      isTrusted: (event) => event?.trusted === true,
      confirmRestart: confirm,
    });
  } finally {
    Module._load = originalLoad;
  }
  t.after(() => mod.stopUpdater());

  const status = () => handlers.get('billiardclub:update-status')(TRUSTED);
  const click = (event = TRUSTED) => listeners.get('billiardclub:quit-and-install')(event);
  const manualCheck = () => listeners.get('billiardclub:check-updates')(TRUSTED);
  const last = () => sent[sent.length - 1];
  const download = (version = '1.5.2') => {
    updater.emit('update-available', { version });
    updater.emit('download-progress', { percent: 42.5 });
    updater.emit('update-downloaded', { version });
  };
  return { updater, sent, writes, status, click, manualCheck, last, download };
}

test('feed manzili serverdan olinadi, birinchi tekshiruv 20 soniyadan keyin, keyin har 4 soatda', (t) => {
  const s = setup(t);
  assert.deepEqual(s.updater.feed, { provider: 'generic', url: 'https://billiardclub.uz/api/public/updates' });
  assert.equal(s.updater.autoDownload, true);
  assert.equal(s.updater.autoInstallOnAppQuit, true, 'bosilmasa — dastur yopilganda o‘rnatiladi');
  t.mock.timers.tick(19_999);
  assert.equal(s.updater.checks, 0);
  t.mock.timers.tick(1);
  assert.equal(s.updater.checks, 1);
  assert.deepEqual(s.last(), { channel: 'billiardclub:update-status', state: 'checking', manual: false });
});

test('yuklab olish holatlari oynaga boradi; tayyor yangilanish keyingi tekshiruv va xatodan yo‘qolmaydi', (t) => {
  const s = setup(t);
  t.mock.timers.tick(20_000);
  assert.equal(s.updater.checks, 1);
  s.download('1.5.2');
  assert.deepEqual(
    s.sent.map((x) => [x.state, x.version, x.percent]),
    [['checking', undefined, undefined], ['available', '1.5.2', undefined], ['downloading', '1.5.2', 42.5], ['ready', '1.5.2', undefined]],
  );
  // 4 soatlik fon tekshiruvi: tarmoqqa chiqilmaydi, tayyor holat qayta yuboriladi
  t.mock.timers.tick(4 * HOUR);
  assert.equal(s.updater.checks, 1, 'faqat birinchi (20 s) tekshiruv — yuklangandan keyin qayta tekshirilmaydi');
  assert.equal(s.last().state, 'ready');
  // Internet xatosi «Yangilash» tugmasini ekrandan olib tashlamaydi
  s.updater.emit('error', new Error('net::ERR_INTERNET_DISCONNECTED'));
  assert.deepEqual([s.last().state, s.last().version], ['ready', '1.5.2']);
  assert.deepEqual(s.status(), { state: 'ready', version: '1.5.2' });
  // Qo'lda tekshiruv ham darhol tayyor holatni qaytaradi (xabar uchun manual belgisi bilan)
  s.manualCheck();
  assert.deepEqual([s.last().state, s.last().manual], ['ready', true]);
});

test('«Yangilash»: o‘rnatgich jim ishga tushadi va dastur o‘zi qayta ochiladi (isSilent, isForceRunAfter)', async (t) => {
  const s = setup(t);
  s.download('1.5.2');
  s.click({ trusted: false });
  await flush();
  t.mock.timers.tick(5000);
  assert.equal(s.updater.installs.length, 0, 'ishonchsiz oynadan kelgan buyruq e’tiborsiz');

  s.click();
  await flush();
  assert.deepEqual([s.last().state, s.last().version], ['installing', '1.5.2']);
  assert.equal(s.updater.installs.length, 0, '«Yangilanmoqda» xabari chiqib ulgursin');
  t.mock.timers.tick(900);
  assert.deepEqual(s.updater.installs, [{ isSilent: true, isForceRunAfter: true }]);
  // Takroriy bosish ikkinchi o'rnatgichni ishga tushirmaydi
  s.click();
  await flush();
  t.mock.timers.tick(900);
  assert.equal(s.updater.installs.length, 1);
});

test('yuborilmagan amal: so‘raladi, bekor qilinsa o‘rnatilmaydi va tugma qaytadi', async (t) => {
  let asked = 0;
  let answer = false;
  const s = setup(t, { confirm: async () => { asked += 1; return answer; } });
  s.download('1.5.2');
  s.click();
  await flush();
  t.mock.timers.tick(5000);
  assert.equal(asked, 1);
  assert.equal(s.updater.installs.length, 0);
  assert.equal(s.last().state, 'ready');
  answer = true;
  s.click();
  await flush();
  t.mock.timers.tick(900);
  assert.equal(asked, 2);
  assert.equal(s.updater.installs.length, 1);
});

test('hali yuklanmagan yangilanish: bosish tekshiruv va yuklab olishni boshlaydi, o‘rnatmaydi', async (t) => {
  const s = setup(t);
  s.click();
  await flush();
  assert.equal(s.updater.checks, 1);
  assert.deepEqual([s.last().state, s.last().manual], ['checking', true]);
  // Yuklab olinayotganda yana bosilsa — boshidan boshlanmaydi
  s.updater.emit('update-available', { version: '1.5.2' });
  s.updater.emit('download-progress', { percent: 10 });
  s.click();
  s.manualCheck();
  await flush();
  assert.equal(s.updater.checks, 1);
  assert.deepEqual([s.last().state, s.last().percent, s.last().version], ['downloading', 10, '1.5.2']);
  t.mock.timers.tick(5000);
  assert.equal(s.updater.installs.length, 0);
});

test('dastur yopilmay qolsa (o‘rnatgich boshlanmadi) — 30 soniyadan keyin tugma qaytadi', async (t) => {
  const s = setup(t);
  s.download('1.5.2');
  s.click();
  await flush();
  t.mock.timers.tick(900);
  assert.equal(s.last().state, 'installing');
  t.mock.timers.tick(30_000);
  assert.deepEqual([s.last().state, s.last().version], ['ready', '1.5.2']);
  s.click();
  await flush();
  t.mock.timers.tick(900);
  assert.equal(s.updater.installs.length, 2, 'qayta bosish mumkin');
});

test('o‘rnatishda xato: xabar ko‘rinadi, keyingi tekshiruv yangilanishni qaytadan yuklaydi', async (t) => {
  const s = setup(t);
  s.download('1.5.2');
  s.updater.onInstall = () => s.updater.emit('error', new Error("No update filepath provided, can't quit and install"));
  s.click();
  await flush();
  t.mock.timers.tick(900);
  assert.deepEqual([s.last().state, s.last().message], ['error', "No update filepath provided, can't quit and install"]);
  s.manualCheck();
  assert.equal(s.updater.checks, 1, 'tayyor holat tozalandi — tarmoqdan qayta tekshiriladi');
  assert.equal(s.last().state, 'checking');
});

test('Program Files (yozib bo‘lmaydi): holatda needsAdmin; oddiy papkada yo‘q', (t) => {
  const locked = setup(t, { appDirWritable: false });
  assert.equal(locked.writes.length, 1);
  assert.equal(path.dirname(locked.writes[0]), path.dirname(process.execPath));
  assert.deepEqual(locked.status(), { state: 'idle', needsAdmin: true });
  locked.download('1.5.2');
  assert.equal(locked.last().needsAdmin, true);
});

test('oddiy papka: needsAdmin yo‘q', (t) => {
  const s = setup(t);
  assert.deepEqual(s.status(), { state: 'idle' });
});

test('o‘rnatilmagan (dev) dastur: bosilganda sabab ko‘rsatiladi, hech narsa o‘rnatilmaydi', async (t) => {
  const s = setup(t, { packaged: false });
  s.click();
  await flush();
  assert.deepEqual(
    [s.last().state, s.last().message, s.last().manual],
    ['error', "Yangilanish faqat o'rnatilgan dasturda tekshiriladi", true],
  );
  assert.equal(s.updater.checks, 0);
  assert.equal(s.updater.feed, undefined);
});
