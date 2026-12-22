const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { rtspUrl, normalizeCamera, redactUrl, explainError, ffmpegMajorOf, inputArgs } = require('../lib/cameras/camera-url');
const { parseSegmentName, listSegments, coverage, planParts, segmentsToDelete, summarize } = require('../lib/cameras/segments');
const { findFfmpeg, parseStreamInfo, concatPath } = require('../lib/cameras/ffmpeg');
const { recordArgs } = require('../lib/cameras/recorder');

/**
 * KAMERA YOZUVCHISI — sof qismlar: kamera manzillari, bo'laklar hisob-kitobi.
 * (Haqiqiy ffmpeg bilan to'liq oqim — cameras-agent.test.cjs)
 */

const MB = 1024 * 1024;

const cam = (over = {}) => normalizeCamera({ name: 'Stol 1', host: '192.168.1.64', username: 'admin', tableIds: [1], ...over }).camera;

test('ishlab chiqaruvchilar: RTSP manzillari to‘g‘ri quriladi', () => {
  assert.equal(rtspUrl(cam(), 'Sirli$Parol@1'), 'rtsp://admin:Sirli%24Parol%401@192.168.1.64:554/Streaming/Channels/102');
  assert.equal(rtspUrl(cam({ stream: 'main' }), 'x'), 'rtsp://admin:x@192.168.1.64:554/Streaming/Channels/101');
  assert.equal(rtspUrl(cam({ channel: 3, port: 10554 }), 'x'), 'rtsp://admin:x@192.168.1.64:10554/Streaming/Channels/302');
  assert.equal(rtspUrl(cam({ vendor: 'dahua', channel: 2 }), 'x'), 'rtsp://admin:x@192.168.1.64:554/cam/realmonitor?channel=2&subtype=1');
  assert.equal(rtspUrl(cam({ vendor: 'uniview' }), 'x'), 'rtsp://admin:x@192.168.1.64:554/unicast/c1/s1/live');
  assert.equal(rtspUrl(cam({ vendor: 'reolink', stream: 'main' }), 'x'), 'rtsp://admin:x@192.168.1.64:554/h264Preview_01_main');
  assert.equal(rtspUrl(cam({ vendor: 'tplink' }), 'x'), 'rtsp://admin:x@192.168.1.64:554/stream2');
  assert.equal(rtspUrl(cam({ username: '' }), 'x'), 'rtsp://192.168.1.64:554/Streaming/Channels/102', 'loginsiz kamera');
  const custom = cam({ vendor: 'custom', url: 'rtsp://10.0.0.5:8554/live/ch1?token=a' });
  assert.equal(custom.host, '10.0.0.5:8554');
  assert.equal(rtspUrl(custom, 'p w'), 'rtsp://admin:p%20w@10.0.0.5:8554/live/ch1?token=a');
});

test('kamera ma’lumotlari tekshiriladi, parol manzilga yozilmaydi', () => {
  assert.match(normalizeCamera({ name: '', host: '1.2.3.4' }).error, /nomini/);
  assert.match(normalizeCamera({ name: 'A', host: '1.2.3.4; rm -rf' }).error, /IP/);
  assert.match(normalizeCamera({ name: 'A', host: 'cam.local', port: 70000 }).error, /Port/);
  assert.match(normalizeCamera({ name: 'A', host: 'cam.local', channel: 0 }).error, /Kanal/);
  assert.match(normalizeCamera({ name: 'A', vendor: 'custom', url: 'http://x' }).error, /rtsp/);
  assert.match(normalizeCamera({ name: 'A', vendor: 'custom', url: 'rtsp://u:p@10.0.0.5/live' }).error, /alohida/);
  assert.equal(normalizeCamera({ name: 'Sinov', vendor: 'test' }).camera.host, 'test');
  assert.deepEqual(normalizeCamera({ name: 'A', host: 'cam.local', tableIds: [3, '3', 0, -1, 2.5, 4] }).camera.tableIds, [3, 4]);
  assert.equal(normalizeCamera({ name: 'A', host: 'cam.local', vendor: 'nope' }).camera.vendor, 'hikvision');
  // Faqat tarmoq protokollari: manzil orqali diskdagi faylni o'qib bo'lmaydi
  const args = inputArgs(cam(), 'x');
  assert.equal(args[args.indexOf('-protocol_whitelist') + 1], 'rtsp,rtsps,rtp,srtp,udp,tcp,tls');
  assert.ok(args.includes('-timeout'));
  assert.ok(inputArgs(cam(), 'x', { ffmpegMajor: 4 }).includes('-stimeout'), 'FFmpeg 4.x');
});

test('parol logga tushmaydi, xatolar tushunarli', () => {
  assert.equal(redactUrl('Error rtsp://admin:Sirli@192.168.1.64:554/x'), 'Error rtsp://admin:***@192.168.1.64:554/x');
  assert.equal(redactUrl('rtsps://u@h/x'), 'rtsps://u:***@h/x');
  assert.match(explainError('method DESCRIBE failed: 401 Unauthorized'), /Login yoki parol/);
  assert.match(explainError('method DESCRIBE failed: 404 Not Found'), /manzili/);
  assert.match(explainError('Connection to tcp://192.168.1.64:554 failed: Connection timed out'), /ulanib bo'lmadi/);
  assert.equal(ffmpegMajorOf('9.0.2-essentials_build-www.gyan.dev'), 9);
  assert.equal(ffmpegMajorOf('n7.1'), 7);
  assert.equal(ffmpegMajorOf('4.4.2-0ubuntu0.22.04.1'), 4);
  assert.equal(ffmpegMajorOf('N-118000-gabc'), 99);
  assert.deepEqual(
    parseStreamInfo('  Stream #0:0: Video: h264 (Main), yuv420p(progressive), 640x360, 15 fps'),
    { codec: 'h264', width: 640, height: 360 },
  );
  assert.equal(concatPath("C:\\a b\\it's.ts"), "'C:/a b/it'\\''s.ts'");
});

test('yozish buyrug‘i: qayta siqmasdan, faqat video, 60 s lik TS bo‘laklar', () => {
  const args = recordArgs(cam(), 'x', path.join('C:', 'rec', 'run-1'), { segmentSeconds: 60 });
  const at = (flag) => args[args.indexOf(flag) + 1];
  assert.equal(at('-c'), 'copy');
  assert.ok(args.includes('-an'));
  assert.equal(at('-f'), 'segment');
  assert.equal(at('-segment_time'), '60');
  assert.equal(at('-muxdelay'), '0');
  assert.ok(args[args.length - 1].endsWith('%Y%m%d-%H%M%S.ts'));
  const testArgs = recordArgs(cam({ vendor: 'test' }), '', 'run');
  assert.equal(testArgs[testArgs.indexOf('-c:v') + 1], 'libx264');
});

function makeSegments(t0) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'segs-'));
  const run = path.join(dir, 'run-1');
  fs.mkdirSync(run);
  const name = (ms) => {
    const d = new Date(ms);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.ts`;
  };
  for (let i = 0; i < 5; i += 1) {
    const start = t0 + i * 60_000;
    const file = path.join(run, name(start));
    fs.writeFileSync(file, Buffer.alloc(6 * MB + i)); // ~6 MB/daqiqa
    const end = new Date(start + 60_000);
    fs.utimesSync(file, end, end);
  }
  fs.writeFileSync(path.join(run, 'junk.txt'), 'x');
  return { dir, run };
}

test('bo‘laklar: vaqt chizig‘i, o‘yin oralig‘i, qismlarga bo‘lish', () => {
  const t0 = new Date(2026, 11, 22, 18, 0, 0).getTime();
  assert.equal(parseSegmentName('20261222-180000.ts'), t0);
  assert.equal(parseSegmentName('20261222-180000.mp4'), null);
  const { dir, run } = makeSegments(t0);
  try {
    const segs = listSegments(dir, { activeRunDir: run, now: t0 + 4 * 60_000 + 20_000 });
    assert.equal(segs.length, 5);
    assert.equal(segs[0].end, t0 + 60_000);
    assert.equal(segs[4].open, true);
    assert.equal(segs[4].end, t0 + 4 * 60_000 + 20_000, 'yozilayotgan bo‘lak oxiri — hozir');

    // O'yin 18:00:30 – 18:03:30
    const pieces = coverage(segs, t0 + 30_000, t0 + 210_000);
    assert.equal(pieces.length, 4);
    assert.equal(pieces[0].from, t0 + 30_000);
    assert.equal(pieces[3].to, t0 + 210_000);
    assert.equal(summarize(pieces).recordedSeconds, 180);

    // 10 MB chegara (90% = 9 MB): har qism ~1.5 daqiqa
    const parts = planParts(pieces, t0 + 30_000, 10 * MB);
    assert.ok(parts.length >= 2);
    assert.equal(parts[0].startSec, 0);
    let expected = 0;
    for (const p of parts) {
      assert.ok(Math.abs(p.startSec - expected) < 0.2, 'qismlar ketma-ket');
      assert.ok(p.sizeBytes <= 10 * MB);
      expected = p.startSec + p.durationSec;
    }
    assert.ok(Math.abs(expected - 180) < 0.5);
    // Katta chegara — bitta qism
    assert.equal(planParts(pieces, t0 + 30_000, 45 * MB).length, 1);

    // Uzilish (kamera o'chgan) — qism bo'linadi
    const gapped = [pieces[0], { ...pieces[2] }];
    const split = planParts(gapped, t0 + 30_000, 45 * MB);
    assert.equal(split.length, 2);
    assert.equal(split[1].startSec, 90);

    // Tozalash: saqlanadigan oraliqqa tegmaydigan va eski bo'laklar
    const later = t0 + 60 * 60_000;
    const closed = listSegments(dir, { now: later });
    const del = segmentsToDelete(closed, [{ from: t0 + 70_000, to: t0 + 100_000 }], { now: later, keepRecentMs: 10 * 60_000 });
    // 18:01 dagi bo'lak o'yin oralig'iga tegadi — qoladi, qolganlari o'chadi
    assert.deepEqual(del.map((s) => s.start), [t0, t0 + 120_000, t0 + 180_000, t0 + 240_000]);
    assert.equal(segmentsToDelete(segs, [], { now: t0 + 4 * 60_000 + 20_000, keepRecentMs: 0 }).some((s) => s.open), false, 'yozilayotgani o‘chmaydi');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('FFmpeg topiladi: muhit o‘zgaruvchisi va PATH', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ffm-'));
  try {
    const exe = path.join(dir, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
    fs.writeFileSync(exe, '');
    assert.equal(findFfmpeg({ env: { BILLIARDCLUB_FFMPEG: exe } }).ffmpeg, exe);
    assert.equal(findFfmpeg({ env: { PATH: dir } }).ffmpeg, exe);
    assert.equal(findFfmpeg({ env: { PATH: '' }, platform: 'linux' })?.ffmpeg ?? null, fs.existsSync('/usr/bin/ffmpeg') ? '/usr/bin/ffmpeg' : null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('FFmpeg topiladi: WinGet — foydalanuvchi va butun kompyuter uchun o‘rnatilgan', { skip: process.platform !== 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ffw-'));
  try {
    // winget paketi: <ildiz>\Packages\Gyan.FFmpeg.Essentials_...\ffmpeg-<versiya>-essentials_build\bin
    const packages = (root) => path.join(root, 'Packages');
    const bin = (root) => path.join(packages(root), 'Gyan.FFmpeg.Essentials_Microsoft.Winget.Source_8wekyb3d8bbwe', 'ffmpeg-9.0.2-essentials_build', 'bin');
    const machineRoot = path.join(dir, 'pf', 'WinGet');
    fs.mkdirSync(bin(machineRoot), { recursive: true });
    fs.writeFileSync(path.join(bin(machineRoot), 'ffmpeg.exe'), '');
    fs.writeFileSync(path.join(bin(machineRoot), 'ffprobe.exe'), '');
    // Packages ichidagi «ffmpeg» nomli oddiy fayl qidiruvni to'xtatmaydi (alifboda oldin keladi)
    fs.writeFileSync(path.join(packages(machineRoot), 'ffmpeg-notes.txt'), '');
    const machine = findFfmpeg({ env: { PATH: '', ProgramFiles: path.join(dir, 'pf') }, platform: 'win32' });
    assert.equal(machine.ffmpeg, path.join(bin(machineRoot), 'ffmpeg.exe'));
    assert.equal(machine.ffprobe, path.join(bin(machineRoot), 'ffprobe.exe'));

    // Foydalanuvchi uchun o'rnatilgani (LOCALAPPDATA\Microsoft\WinGet) birinchi tekshiriladi
    const userRoot = path.join(dir, 'la', 'Microsoft', 'WinGet');
    fs.mkdirSync(bin(userRoot), { recursive: true });
    fs.writeFileSync(path.join(bin(userRoot), 'ffmpeg.exe'), '');
    const user = findFfmpeg({ env: { PATH: '', LOCALAPPDATA: path.join(dir, 'la'), ProgramFiles: path.join(dir, 'pf') }, platform: 'win32' });
    assert.equal(user.ffmpeg, path.join(bin(userRoot), 'ffmpeg.exe'));
    assert.equal(user.ffprobe, null, 'ffprobe yonida bo‘lmasa — null');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('disk chegarasi: joy kam bo‘lsa yangi videolar saqlanadi, juda to‘lsa yozuv to‘xtaydi', async () => {
  const { CameraAgent, CRITICAL_FREE_BYTES, STOP_FREE_BYTES, FRESH_KEEP_MS } = require('../lib/cameras/agent');
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cam-disk-'));
  const GB = 1024 ** 3;
  let free = 2 * GB; // 3 GB dan kam (joy kam), 1 GB dan ko'p (hali xavfli emas)
  let now = Date.UTC(2026, 11, 22, 12, 0, 0);
  const logs = [];
  const camera = { ...normalizeCamera({ name: 'Sinov', vendor: 'test', tableIds: [1] }).camera, id: 'cam_x' };
  const agent = new CameraAgent({
    serverUrl: 'http://127.0.0.1:9',
    token: 'cam_' + 'a'.repeat(40),
    storageDir,
    tools: null,
    agentVersion: 'test',
    cameras: [camera],
    freeSpace: () => free,
    now: () => now,
    log: (level, message) => logs.push(`${level}: ${message}`),
  });
  const clip = (id, endedAgoMs, extra = {}) => ({
    id, tableId: 1, tableName: 'Stol 1', cameraId: 'cam_x', startedAt: null, endedAt: null,
    localStart: now - endedAgoMs - 60_000, localEnd: now - endedAgoMs, state: 'recorded',
    parts: [{ startSec: 0, durationSec: 60, sizeBytes: 1000 }], recordedSeconds: 60, sizeBytes: 1000,
    finalizedAt: now - endedAgoMs + 15_000, codec: 'h264', error: null, reported: null, ...extra,
  });
  agent.clips.set(1, clip(1, FRESH_KEEP_MS + 60 * 60_000)); // 13 soat oldin tugagan
  agent.clips.set(2, clip(2, 10 * 60_000)); // 10 daqiqa oldin tugagan
  try {
    await agent.housekeep();
    assert.equal(agent.clips.get(1).state, 'lost', 'eski video o‘chirildi');
    assert.equal(agent.clips.get(1).error, 'data_lost');
    assert.equal(agent.clips.get(2).state, 'recorded', 'yangi video saqlandi');
    assert.equal(agent.disk.low, true);
    assert.equal(agent.disk.stopped, false);

    // Disk juda to'ldi (1 GB dan kam) — yangi video ham o'chiriladi, yozish esa hali davom etadi
    free = CRITICAL_FREE_BYTES - 1;
    await agent.housekeep();
    assert.equal(agent.clips.get(2).state, 'lost');
    assert.equal(agent.diskStopped, false);

    // Videolarni o'chirish ham yetmadi — yozuv to'xtaydi; joy bo'shasa (oraliq bilan) qayta yoqiladi
    free = STOP_FREE_BYTES - 1;
    agent.watchDisk();
    assert.equal(agent.diskStopped, true);
    assert.equal(agent.disk.stopped, true);
    // Shu payt o'yin tugasa — sababi aniq: «disk_full»
    agent.serverEnabled = true;
    agent.tools = { ffmpeg: 'ffmpeg', ffprobe: null };
    const open = clip(3, 20_000, { state: 'pending', parts: null, recordedSeconds: 0, sizeBytes: 0, finalizedAt: null });
    agent.clips.set(3, open);
    agent.finalize(open);
    assert.equal(open.state, 'missing');
    assert.equal(open.error, 'disk_full');

    free = STOP_FREE_BYTES + 1;
    now += 60_000;
    agent.watchDisk();
    assert.equal(agent.diskStopped, true, 'chegarada «sakramaydi»');
    free = 2 * STOP_FREE_BYTES;
    now += 60_000;
    agent.watchDisk();
    assert.equal(agent.diskStopped, false);
    assert.ok(logs.some((l) => l.startsWith('error:') && l.includes("yozuvi to'xtatildi")));
    assert.ok(logs.some((l) => l.includes('qayta yoqildi')));
    assert.ok(!logs.some((l) => l.includes('topilmadi')), 'o‘zimiz o‘chirgan video «topilmadi» deb yozilmaydi');
  } finally {
    clearTimeout(agent.saveTimer);
    clearTimeout(agent.statusTimer);
    fs.rmSync(storageDir, { recursive: true, force: true });
  }
});
