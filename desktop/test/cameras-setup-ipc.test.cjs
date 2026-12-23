const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

/**
 * KAMERALAR IPC — avtomatik ulash: scan / inspect / preview / verify-rtsp / add-many.
 * Parol faqat asosiy jarayonda (sessiya) turadi va faqat lokal manzilga ketadi; noto'g'ri
 * paroldan keyin qayta urinilmaydi; bloklangan qurilmaga blok tugaguncha so'rov yuborilmaydi;
 * bir nechta kamera bir yo'la stollarga biriktiriladi. Haqiqiy qurilma o'rniga soxta dvigatel.
 */

const realEngine = require('../../bridge/lib/cameras');
const { rtspUrl } = require('../../bridge/lib/cameras/camera-url');
const { IsapiError } = realEngine.hikvision;

const T = { trusted: true };
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(300, 7)]);

function setup() {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cam-setup-'));
  const handlers = new Map();
  const calls = { scan: 0, inspect: [], picture: [], snapshot: [] };
  const networks = realEngine.localNetworks({ LAN: [{ address: '192.168.1.3', netmask: '255.255.255.0', family: 'IPv4' }] }, '192.168.1.3');
  const nvrChannels = [1, 2, 3].map((channel) => ({
    channel,
    name: channel === 3 ? 'Kassa' : `Stol ${channel}`,
    online: channel !== 3,
    sourceIp: `192.168.254.${channel + 1}`,
    model: 'DS-2CD1043G0-I',
    main: { codec: 'h264', width: 1920, height: 1080, fps: 25 },
    sub: { codec: 'h264', width: 640, height: 360, fps: 25 },
  }));
  const fakeEngine = {
    ...realEngine,
    findFfmpeg: () => ({ ffmpeg: 'C:/fake/ffmpeg.exe', ffprobe: null }),
    ffmpegVersion: async () => '7.1',
    localNetworks: () => networks,
    scanNetwork: async () => {
      calls.scan += 1;
      await new Promise((resolve) => setTimeout(resolve, 30));
      return {
        devices: [
          { ip: '192.168.1.64', mac: 'c0:56:e3:00:00:01', vendor: 'hikvision', kind: 'nvr', model: 'DS-7608NI-K2', httpPort: 80, reachable: true, ipConflict: false, activated: true },
          { ip: '192.168.1.70', mac: null, vendor: null, kind: null, model: null, httpPort: 80, reachable: true, ipConflict: false, activated: null },
        ],
        networks: [{ name: 'LAN', address: '192.168.1.3', prefix: 24 }],
        methods: { sadp: { count: 1, error: null }, onvif: { count: 0, error: null }, sweep: { count: 2, checked: 253, error: null } },
        durationMs: 30,
      };
    },
    inspectDevice: async ({ host, httpPort, username, password }) => {
      calls.inspect.push({ host, httpPort, username, password });
      if (host === '192.168.1.65') throw new IsapiError('locked', 'bloklangan', { unlockSeconds: 600, retryLoginTime: 0 });
      if (password !== 'Togri-Parol1') throw new IsapiError('auth', 'Login yoki parol noto‘g‘ri (yana 2 ta urinish)', { retryLoginTime: 2 });
      return {
        device: { host, httpPort, rtspPort: 10554, kind: 'nvr', model: 'DS-7608NI-K2', name: 'NVR', serial: 'S1', mac: 'c0:56:e3:00:00:01', firmware: 'V4', loginChecked: true },
        channels: nvrChannels,
      };
    },
    fetchPicture: async (conn, channel, kind) => {
      calls.picture.push({ ...conn, channel, kind });
      return channel === 1 ? JPEG : null;
    },
    snapshot: async (tools, camera, password, opts) => {
      calls.snapshot.push({ camera, password, opts });
      return { ok: true, jpeg: 'QUJD', codec: 'h264', width: 640, height: 360, audio: 'pcm_mulaw' };
    },
  };
  const fakeElectron = {
    app: { getPath: () => userData, isPackaged: false, getVersion: () => '1.5.0' },
    ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(`enc:${s}`, 'utf8'),
      decryptString: (b) => Buffer.from(b).toString('utf8').replace(/^enc:/, ''),
    },
    dialog: {},
    shell: {},
    powerSaveBlocker: { start: () => 1, stop: () => {} },
  };
  const originalLoad = Module._load;
  Module._load = function load(request, parent, isMain) {
    if (request === 'electron') return fakeElectron;
    if (path.isAbsolute(request) && request.endsWith(path.join('cameras', 'index.js'))) return fakeEngine;
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    delete require.cache[require.resolve('../cameras.js')];
    const { initCameras } = require('../cameras.js');
    // Dvigatel initCameras ichida yuklanadi — almashtirish shu paytgacha turadi
    initCameras({ appUrl: 'http://127.0.0.1:9', getWindow: () => null, isTrusted: (event) => event?.trusted === true });
  } finally {
    Module._load = originalLoad;
  }
  const call = (name, payload) => handlers.get(`billiardclub:cameras:${name}`)(T, payload);
  const config = () => JSON.parse(fs.readFileSync(path.join(userData, 'cameras', 'cameras.json'), 'utf8'));
  return { userData, handlers, calls, call, config, cleanup: () => fs.rmSync(userData, { recursive: true, force: true }) };
}

test('scan: faqat ishonchli oynadan, bir vaqtda bitta qidiruv, saqlangan kameralar soni', async () => {
  const s = setup();
  try {
    await assert.rejects(s.handlers.get('billiardclub:cameras:scan')({ trusted: false }, {}), /ruxsat/);
    const [a, b] = await Promise.all([s.call('scan'), s.call('scan')]);
    assert.equal(s.calls.scan, 1, 'parallel chaqiruvlar bitta qidiruvni kutadi');
    assert.deepEqual(a.devices.map((d) => [d.ip, d.configured]), [['192.168.1.64', 0], ['192.168.1.70', 0]]);
    assert.deepEqual(a, b);
  } finally {
    s.cleanup();
  }
});

test('inspect: parol sahifaga qaytmaydi, lokal bo‘lmagan manzil rad etiladi, noto‘g‘ri parol', async () => {
  const s = setup();
  try {
    await assert.rejects(s.call('inspect', { targets: [{ host: '8.8.8.8' }], username: 'admin', password: 'x' }), /lokal tarmoq/);
    await assert.rejects(s.call('inspect', { targets: [{ host: 'evil.example.com' }], username: 'admin', password: 'x' }), /lokal tarmoq/);
    await assert.rejects(s.call('inspect', { targets: [{ host: '192.168.1.64' }], username: 'admin', password: '' }), /Parol/);
    await assert.rejects(s.call('inspect', { targets: [{ host: '192.168.1.64' }], username: 'ad min', password: 'x' }), /Login/);
    await assert.rejects(s.call('inspect', { targets: [], username: 'admin', password: 'x' }), /tanlanmagan/);
    assert.equal(s.calls.inspect.length, 0, 'tekshiruvdan o‘tmagan so‘rov qurilmaga yetmaydi');

    const wrong = await s.call('inspect', { targets: [{ host: '192.168.1.64' }], username: 'admin', password: 'xato' });
    assert.equal(s.calls.inspect.length, 1, 'bitta qurilmaga bitta urinish');
    assert.deepEqual(wrong.results[0].error, { code: 'auth', message: 'Login yoki parol noto‘g‘ri (yana 2 ta urinish)', retryLoginTime: 2, unlockSeconds: null });
    assert.equal(wrong.results[0].session, null);

    const ok = await s.call('inspect', { targets: [{ host: '192.168.1.64', httpPort: 80 }, { host: '192.168.1.64' }], username: 'admin', password: 'Togri-Parol1' });
    assert.equal(s.calls.inspect.length, 2, 'takroriy manzil bir marta');
    const [r] = ok.results;
    assert.equal(r.ok, true);
    assert.match(r.session, /^[0-9a-f]{24}$/);
    assert.equal(r.device.rtspPort, 10554);
    assert.deepEqual(r.channels.map((c) => [c.channel, c.saved]), [[1, null], [2, null], [3, null]]);
    assert.ok(!JSON.stringify(ok).includes('Togri-Parol1'), 'javobda parol yo‘q');
  } finally {
    s.cleanup();
  }
});

test('inspect: bloklangan qurilmaga blok tugaguncha qayta so‘rov yuborilmaydi', async () => {
  const s = setup();
  try {
    const first = await s.call('inspect', { targets: [{ host: '192.168.1.65' }], username: 'admin', password: 'Togri-Parol1' });
    assert.equal(first.results[0].error.code, 'locked');
    const again = await s.call('inspect', { targets: [{ host: '192.168.1.65' }], username: 'admin', password: 'Togri-Parol1' });
    assert.equal(again.results[0].error.code, 'locked');
    assert.ok(again.results[0].error.unlockSeconds > 0 && again.results[0].error.unlockSeconds <= 600);
    assert.equal(s.calls.inspect.length, 1, 'ikkinchi marta qurilmaga murojaat yo‘q');
  } finally {
    s.cleanup();
  }
});

test('preview va verify-rtsp: sessiya paroli ishlatiladi, begona sessiya va kanal rad etiladi', async () => {
  const s = setup();
  try {
    const { results } = await s.call('inspect', { targets: [{ host: '192.168.1.64' }], username: 'admin', password: 'Togri-Parol1' });
    const session = results[0].session;

    const p1 = await s.call('preview', { session, channel: 1 });
    assert.deepEqual(p1, { ok: true, jpeg: JPEG.toString('base64'), via: 'isapi', error: null });
    assert.deepEqual(s.calls.picture[0], { host: '192.168.1.64', httpPort: 80, username: 'admin', password: 'Togri-Parol1', channel: 1, kind: 'nvr' });

    // ISAPI surat bermasa — RTSP (FFmpeg) orqali, NVR ning RTSP porti bilan
    const p2 = await s.call('preview', { session, channel: 2 });
    assert.deepEqual([p2.ok, p2.via, p2.jpeg], [true, 'rtsp', 'QUJD']);
    const snap = s.calls.snapshot.at(-1);
    assert.equal(snap.password, 'Togri-Parol1');
    assert.equal(rtspUrl(snap.camera, 'P'), 'rtsp://admin:P@192.168.1.64:10554/Streaming/Channels/202');

    const v = await s.call('verify-rtsp', { session, channel: 1, stream: 'main' });
    assert.deepEqual(v, { ok: true, error: null, code: null, codec: 'h264', width: 640, height: 360, audio: 'pcm_mulaw' });
    assert.equal(rtspUrl(s.calls.snapshot.at(-1).camera, 'P'), 'rtsp://admin:P@192.168.1.64:10554/Streaming/Channels/101');

    await assert.rejects(s.call('preview', { session: 'f'.repeat(24), channel: 1 }), /muddati tugadi/);
    await assert.rejects(s.call('preview', { session: '../etc', channel: 1 }), /muddati tugadi/);
    await assert.rejects(s.call('preview', { session, channel: 9 }), /kanal topilmadi/);
  } finally {
    s.cleanup();
  }
});

test('add-many: bir nechta kamera bir yo‘la, stollarga biriktiriladi; qayta qo‘shilsa — yangilanadi', async () => {
  const s = setup();
  try {
    const first = await s.call('inspect', { targets: [{ host: '192.168.1.64' }], username: 'admin', password: 'Togri-Parol1' });
    const session = first.results[0].session;

    await assert.rejects(
      s.call('add-many', { items: [{ session, channel: 1, name: 'A', tableIds: [5] }, { session, channel: 2, name: 'B', tableIds: [5] }] }),
      /Bitta stol ikki kameraga/,
    );
    await assert.rejects(s.call('add-many', { items: [{ session, channel: 1, name: 'A' }, { session, channel: 1, name: 'B' }] }), /ikki marta/);
    await assert.rejects(s.call('add-many', { items: [{ session, channel: 7, name: 'A' }] }), /kanal topilmadi/);
    assert.equal(fs.existsSync(path.join(s.userData, 'cameras', 'cameras.json')), false, 'xato bo‘lsa hech narsa yozilmaydi');

    const res = await s.call('add-many', {
      items: [
        { session, channel: 1, name: 'Stol 1 kamerasi', stream: 'sub', tableIds: [1] },
        { session, channel: 2, name: '', stream: 'main', tableIds: [2, 3] },
      ],
    });
    assert.deepEqual([res.added, res.updated], [2, 0]);
    const saved = s.config().cameras;
    assert.deepEqual(
      saved.map((c) => [c.name, c.vendor, c.host, c.port, c.channel, c.stream, c.username, c.tableIds, c.passwordSealed]),
      [
        ['Stol 1 kamerasi', 'hikvision', '192.168.1.64', 10554, 1, 'sub', 'admin', [1], Buffer.from('enc:Togri-Parol1').toString('base64')],
        ['Kanal 2', 'hikvision', '192.168.1.64', 10554, 2, 'main', 'admin', [2, 3], Buffer.from('enc:Togri-Parol1').toString('base64')],
      ],
    );
    assert.ok(!fs.readFileSync(path.join(s.userData, 'cameras', 'cameras.json'), 'utf8').includes('Togri-Parol1'), 'parol ochiq saqlanmaydi');
    assert.equal(res.status.cameras.length, 2);
    await assert.rejects(s.call('preview', { session, channel: 1 }), /muddati tugadi/, 'ishlatilgan sessiya unutiladi');

    // Qayta ulanish: saqlangan kanal belgilanadi, qo'shish — yangilaydi (takror yaratmaydi)
    const again = await s.call('inspect', { targets: [{ host: '192.168.1.64' }], username: 'admin', password: 'Togri-Parol1' });
    const ch2 = again.results[0].channels.find((c) => c.channel === 2);
    assert.deepEqual(ch2.saved, { id: saved[1].id, name: 'Kanal 2', stream: 'main', tableIds: [2, 3] });
    const scan = await s.call('scan');
    assert.equal(scan.devices.find((d) => d.ip === '192.168.1.64').configured, 2);

    const upd = await s.call('add-many', { items: [{ session: again.results[0].session, channel: 2, name: 'Stol 2–3', stream: 'sub', tableIds: [1, 2] }] });
    assert.deepEqual([upd.added, upd.updated], [0, 1]);
    const after = s.config().cameras;
    assert.equal(after.length, 2);
    assert.equal(after[1].id, saved[1].id);
    assert.deepEqual(after.map((c) => c.tableIds), [[], [1, 2]], 'stol boshqa kameradan olinadi — har stolga bitta kamera');
  } finally {
    s.cleanup();
  }
});

test('ovoz: sukut bo‘yicha yoqilgan, tanlov saqlanadi (eski sahifa va qayta qo‘shishda ham), sinov kodekni qaytaradi', async () => {
  const s = setup();
  try {
    const { results } = await s.call('inspect', { targets: [{ host: '192.168.1.64' }], username: 'admin', password: 'Togri-Parol1' });
    await s.call('add-many', { items: [{ session: results[0].session, channel: 1, name: 'Stol 1', stream: 'sub', tableIds: [1] }] });
    let [saved] = s.config().cameras;
    assert.equal(saved.audio, true, 'yangi kamera — ovoz bilan');

    const base = { id: saved.id, name: 'Stol 1', vendor: 'hikvision', host: '192.168.1.64', port: 10554, channel: 1, stream: 'sub', username: 'admin', tableIds: [1] };
    const off = await s.call('save', { camera: { ...base, audio: false } });
    assert.equal(off.camera.audio, false);
    assert.equal(s.config().cameras[0].audio, false);
    assert.equal(s.config().cameras[0].passwordSealed, saved.passwordSealed, 'ovozni o‘chirish parolga tegmaydi');

    // Sahifaning eski nusxasi «audio» yubormaydi — tanlov o'zgarmaydi
    const legacy = await s.call('save', { camera: { ...base, name: 'Stol 1 (burchak)' } });
    assert.equal(legacy.camera.audio, false);
    assert.equal(s.config().cameras[0].audio, false);

    // Ustadan qayta qo'shilsa ham avvalgi tanlov qoladi
    const again = await s.call('inspect', { targets: [{ host: '192.168.1.64' }], username: 'admin', password: 'Togri-Parol1' });
    await s.call('add-many', { items: [{ session: again.results[0].session, channel: 1, name: 'Stol 1', stream: 'sub', tableIds: [1] }] });
    [saved] = s.config().cameras;
    assert.equal(saved.audio, false);
    assert.equal(s.config().cameras.length, 1);

    const on = await s.call('save', { camera: { ...base, audio: true } });
    assert.equal(on.camera.audio, true);
    assert.equal(on.status.cameras[0].audio, true);

    const tested = await s.call('test', { camera: base });
    assert.equal(tested.ok, true);
    assert.equal(tested.audio, 'pcm_mulaw', 'sinov natijasida ovoz kodeki');
  } finally {
    s.cleanup();
  }
});
