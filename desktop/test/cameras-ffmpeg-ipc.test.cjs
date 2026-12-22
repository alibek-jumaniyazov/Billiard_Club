const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

/**
 * KAMERALAR IPC — «Avtomatik o'rnatish» (billiardclub:cameras:install-ffmpeg).
 * Bir vaqtda bitta terminal; «o'rnatilmoqda» holati oynalarga darhol yuboriladi; faqat
 * ishonchli oynadan; sahifadan faqat til o'tadi. Terminal o'rniga soxta runInstaller.
 */

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('install-ffmpeg: bitta terminal, holat darhol yuboriladi, faqat ishonchli oynadan', async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cam-ipc-'));
  const toolsDir = path.join(userData, 'tools');
  fs.mkdirSync(toolsDir);
  fs.writeFileSync(path.join(toolsDir, 'install-ffmpeg.ps1'), '');

  const handlers = new Map();
  const sent = [];
  const runs = [];
  let finishRun = null;
  const fakeElectron = {
    app: { getPath: () => userData, isPackaged: false, getVersion: () => '1.4.9' },
    ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
    safeStorage: { isEncryptionAvailable: () => false },
    dialog: {},
    shell: {},
    powerSaveBlocker: { start: () => 1, stop: () => {} },
  };
  const fakeInstaller = {
    SCRIPT_NAME: 'install-ffmpeg.ps1',
    isSupported: () => true,
    scriptDir: () => toolsDir,
    formatExitCode: (code) => String(code),
    runInstaller: (options) => {
      runs.push(options);
      return new Promise((resolve) => {
        finishRun = resolve;
      });
    },
  };
  const originalLoad = Module._load;
  Module._load = function load(request, parent, isMain) {
    if (request === 'electron') return fakeElectron;
    if (request === './ffmpeg-install') return fakeInstaller;
    return originalLoad.call(this, request, parent, isMain);
  };
  let initCameras;
  try {
    ({ initCameras } = require('../cameras.js'));
  } finally {
    Module._load = originalLoad;
  }

  try {
    const win = {
      isDestroyed: () => false,
      webContents: { send: (channel, status) => channel === 'billiardclub:cameras:status' && sent.push(status) },
    };
    initCameras({ appUrl: 'http://127.0.0.1:9', getWindow: () => win, isTrusted: (event) => event?.trusted === true });
    const install = handlers.get('billiardclub:cameras:install-ffmpeg');
    const status = handlers.get('billiardclub:cameras:status');
    assert.equal(typeof install, 'function');

    await assert.rejects(install({ trusted: false }, { lang: 'ru' }), /ruxsat/);
    assert.equal(runs.length, 0, 'begona oyna terminal ochmaydi');

    const first = install({ trusted: true }, { lang: 'ru' });
    await tick();
    assert.equal(runs.length, 1);
    assert.deepEqual(runs[0], { lang: 'ru', dir: toolsDir });
    assert.equal(sent.at(-1)?.ffmpeg.installing, true, 'oynalar «o‘rnatilmoqda» holatini darhol oladi');
    assert.equal((await status({ trusted: true })).ffmpeg.installing, true);
    assert.equal((await status({ trusted: true })).ffmpeg.installable, true);

    const second = install({ trusted: true }, { lang: 'uz" & calc' });
    await tick();
    assert.equal(runs.length, 1, 'qayta bosish ikkinchi terminal ochmaydi');

    finishRun({ code: 0, error: null });
    const [a, b] = await Promise.all([first, second]);
    assert.equal(a.ffmpeg.installing, false);
    assert.equal(b.ffmpeg.installing, false);
    assert.equal(sent.at(-1)?.ffmpeg.installing, false, 'oyna yopilgach holat yangilanadi');

    const third = install({ trusted: true }, { lang: 'ru; calc' });
    await tick();
    assert.equal(runs.length, 2, 'oyna yopilgach yangi terminal ochish mumkin');
    assert.equal(runs[1].lang, 'uz', 'noma’lum til — uz');
    finishRun({ code: 1, error: null });
    assert.equal((await third).ffmpeg.installing, false);
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
  }
});
