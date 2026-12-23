const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { CameraAgent, findFfmpeg, ffmpegVersion, normalizeCamera } = require('../lib/cameras');
const { probe, probeSegment, keyframeAtOrBefore, buildPart, run } = require('../lib/cameras/ffmpeg');

/**
 * KAMERA AGENTI — HAQIQIY FFmpeg bilan to'liq oqim (soxta server):
 *   o'yin boshlandi -> sinov kamerasi yozadi -> o'yin tugadi -> qismlar ro'yxati ->
 *   mijoz so'radi -> MP4 yig'ildi -> bo'laklab yuklandi (tarmoq uzilishi bilan) ->
 *   server o'chirishni aytdi -> fayllar tozalandi.
 * FFmpeg topilmasa test o'tkazib yuboriladi.
 */

const TOKEN = 'cam_' + 'a'.repeat(40);
const MB = 1024 * 1024;
const tools = findFfmpeg();

function fakeServer() {
  const state = {
    version: 1, enabled: true, clips: [], jobs: [], reports: [], uploads: new Map(), completed: [], drop: [],
    // Tarmoq uzilishi (bir marta) va server oldidagi proksi chegarasi (nginx client_max_body_size)
    failNextChunk: true, maxBodyBytes: 150 * 1024, rejected413: 0, waiters: new Set(),
  };
  const bump = () => {
    state.version += 1;
    for (const wake of state.waiters) wake();
    state.waiters.clear();
  };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const body = Buffer.concat(chunks);
      const url = new URL(req.url, 'http://localhost');
      const send = (status, data) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(status < 400 ? { success: true, data } : { success: false, message: 'x', ...data }));
      };
      if (req.headers['x-camera-token'] !== TOKEN) return send(401, {});
      const route = url.pathname.replace('/api/camera-agent/', '');
      if (req.method === 'GET' && route === 'state') {
        if (url.searchParams.get('v') === String(state.version)) {
          await new Promise((resolve) => {
            const timer = setTimeout(resolve, 300);
            state.waiters.add(() => {
              clearTimeout(timer);
              resolve();
            });
          });
        }
        return send(200, {
          version: String(state.version),
          serverNow: new Date().toISOString(),
          enabled: state.enabled,
          retentionDays: 7,
          maxPartBytes: 45 * MB,
          clips: state.clips,
          jobs: state.jobs,
        });
      }
      if (req.method === 'POST' && route === 'report') {
        state.reports.push(JSON.parse(body.toString('utf8')));
        return send(200, { drop: state.drop.splice(0) });
      }
      if (req.method === 'POST' && route === 'uploads') {
        const meta = JSON.parse(body.toString('utf8'));
        const id = `u${state.uploads.size + 1}`;
        state.uploads.set(id, { meta, received: 0, parts: [] });
        return send(200, { uploadId: id, chunkBytes: 512 * 1024 });
      }
      const chunk = /^uploads\/([^/]+)$/.exec(route);
      if (req.method === 'PUT' && chunk) {
        const up = state.uploads.get(chunk[1]);
        const offset = Number(url.searchParams.get('offset'));
        if (body.length > state.maxBodyBytes) {
          state.rejected413 += 1;
          res.writeHead(413, { 'Content-Type': 'text/html' });
          return res.end('<html><body>413 Request Entity Too Large</body></html>');
        }
        if (offset > 0 && state.failNextChunk) {
          state.failNextChunk = false; // bir marta tarmoq/server uzilishi
          return send(503, {});
        }
        const boundary = /boundary=(?:"([^"]+)"|([^;]+))/.exec(req.headers['content-type'] || '');
        const b = boundary[1] || boundary[2];
        const start = body.indexOf('\r\n\r\n') + 4;
        const end = body.indexOf(Buffer.from(`\r\n--${b}`), start);
        const data = body.subarray(start, end);
        if (offset === up.received) {
          up.parts.push(Buffer.from(data));
          up.received += data.length;
        }
        return send(200, { received: up.received, size: up.meta.sizeBytes });
      }
      const done = /^uploads\/([^/]+)\/complete$/.exec(route);
      if (req.method === 'POST' && done) {
        const up = state.uploads.get(done[1]);
        const buffer = Buffer.concat(up.parts);
        if (buffer.length !== up.meta.sizeBytes) return send(400, { code: 'incomplete' });
        state.completed.push({ meta: up.meta, buffer });
        return send(200, { accepted: true });
      }
      return send(404, {});
    });
  });
  return { server, state, bump };
}

async function waitFor(fn, timeoutMs, label) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = fn();
    if (value) return value;
    if (Date.now() > until) throw new Error(`kutilgan holat kelmadi: ${label}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

const reportedClip = (state, id, wanted) => {
  for (let i = state.reports.length - 1; i >= 0; i -= 1) {
    const clip = (state.reports[i].clips || []).find((c) => c.id === id && (!wanted || c.state === wanted));
    if (clip) return clip;
  }
  return null;
};

test('kamera agenti: yozish -> qismlar -> bo‘laklab yuklash -> tozalash (haqiqiy FFmpeg)', { skip: !tools && 'FFmpeg topilmadi', timeout: 120_000 }, async () => {
  const { server, state, bump } = fakeServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cam-agent-'));
  const version = await ffmpegVersion(tools.ffmpeg);
  const testCam = { ...normalizeCamera({ name: 'Sinov kamera', vendor: 'test', tableIds: [5] }).camera, id: 'cam_test' };
  const hikCam = {
    ...normalizeCamera({ name: 'Hikvision zal', vendor: 'hikvision', host: '127.0.0.1', port: 9, username: 'admin', tableIds: [6] }).camera,
    id: 'cam_hik',
  };
  const logs = [];
  const agent = new CameraAgent({
    serverUrl: `http://127.0.0.1:${server.address().port}`,
    token: TOKEN,
    storageDir,
    tools,
    ffmpegVersion: version,
    agentVersion: 'test-1',
    cameras: [testCam, hikCam],
    getPassword: (id) => (id === 'cam_hik' ? 'Sirli$Parol' : ''),
    log: (level, message) => logs.push(`${level}: ${message}`),
    segmentSeconds: 2,
    timing: {
      holdMs: 300, tickMs: 250, postRollMs: 1500, finalizeAfterMs: 3500, reportGapMs: 150,
      progressEveryMs: 1000, heartbeatMs: 4000, housekeepMs: 600_000, keepRecentMs: 0,
      probeEveryMs: 600_000, doneTtlMs: 60_000, retryJobMs: 1000,
    },
  });
  try {
    // 1) O'yin boshlandi (stol 5 — sinov kamerasi)
    const startedAt = Date.now() - 300;
    state.clips = [{ id: 1, tableId: 5, tableName: 'Stol 5', startedAt: new Date(startedAt).toISOString(), endedAt: null }];
    agent.start();
    bump();
    await waitFor(() => reportedClip(state, 1, 'recording'), 30_000, 'yozilmoqda');
    assert.equal(agent.status().cameras.find((c) => c.id === 'cam_test').recording, true);
    // Sinov kamerasida «mikrofon» bor — ovoz bilan yozilmoqda, serverga ham shunday xabar qilinadi
    await waitFor(() => state.reports.some((r) => r.cameras?.some((c) => c.id === 'cam_test' && c.audio === 'on')), 10_000, 'ovoz holati');
    const reportedCam = state.reports.findLast((r) => r.cameras?.some((c) => c.id === 'cam_test' && c.audio === 'on')).cameras.find((c) => c.id === 'cam_test');
    assert.ok(reportedCam.audioCodec, 'kamera ovoz kodeki xabar qilinadi');
    assert.equal(agent.status().cameras.find((c) => c.id === 'cam_test').audio, 'on');

    // Idle Hikvision kamera: port yopiq — «ulanmagan», parol hech qayerda yo'q
    await agent.probeIdleCameras();
    await waitFor(() => state.reports.some((r) => r.cameras?.some((c) => c.id === 'cam_hik' && c.online === false && c.lastError)), 10_000, 'hik holati');
    const hik = state.reports.at(-1).cameras.find((c) => c.id === 'cam_hik');
    assert.equal(hik.host, '127.0.0.1:9');
    assert.equal(hik.recording, false);

    // 2) ~7 s o'ynaldi -> tugadi
    await new Promise((r) => setTimeout(r, 7000));
    const endedAt = Date.now();
    state.clips = [{ ...state.clips[0], endedAt: new Date(endedAt).toISOString() }];
    bump();
    const recorded = await waitFor(() => reportedClip(state, 1, 'recorded'), 20_000, 'yozib bo‘lindi');
    const clipSeconds = (endedAt - startedAt) / 1000;
    assert.equal(recorded.parts.length, 1);
    assert.ok(recorded.parts[0].startSec <= 4, `boshlanish kechikishi: ${recorded.parts[0].startSec}`);
    assert.ok(recorded.recordedSeconds >= clipSeconds - 5 && recorded.recordedSeconds <= clipSeconds + 1, `yozildi: ${recorded.recordedSeconds} / ${clipSeconds}`);
    assert.ok(recorded.parts[0].sizeBytes > 10_000);
    // O'yin tugagach kamera to'xtaydi (+zaxira)
    await waitFor(() => agent.status().cameras.find((c) => c.id === 'cam_test').recording === false, 10_000, 'to‘xtadi');

    // 3) Mijoz qismni so'radi -> MP4 yig'ilib bo'laklab yuklanadi (bitta uzilish bilan)
    state.jobs = [{ clipId: 1, part: 0 }];
    bump();
    const upload = await waitFor(() => state.completed[0], 40_000, 'yuklandi');
    assert.equal(state.failNextChunk, false, 'uzilish sinaldi');
    assert.ok(state.rejected413 >= 2, 'proksi 413 qaytardi');
    assert.equal(agent.chunkLimit, 128 * 1024, 'bo‘lak 512 -> 256 -> 128 KB ga kichraydi va eslab qolinadi');
    assert.ok(logs.some((l) => l.includes('(413)')));
    assert.equal(upload.meta.clipId, 1);
    assert.equal(upload.meta.part, 0);
    assert.ok(upload.buffer.length > 64 * 1024, 'bir nechta bo‘lak');
    const out = path.join(storageDir, 'got.mp4');
    fs.writeFileSync(out, upload.buffer);
    const info = await probe(tools, out);
    if (info) {
      assert.equal(info.codec, 'h264');
      assert.equal(info.width, 640);
      // Mijozga borgan videoda ovoz bor: AAC, 48 kHz, mono
      assert.equal(info.audio, true, 'videoda ovoz yo‘lagi bor');
      assert.equal(info.audioCodec, 'aac');
      assert.equal(info.audioRate, 48000);
      assert.equal(info.audioChannels, 1);
      assert.ok(Math.abs(info.durationSec - recorded.parts[0].durationSec) < 3, `davomiylik ${info.durationSec} ~ ${recorded.parts[0].durationSec}`);
      assert.equal(upload.meta.width, 640);
    }
    assert.equal(upload.buffer.subarray(4, 8).toString('latin1'), 'ftyp', 'MP4 fayl');
    assert.ok(logs.some((l) => l.includes('Video qismi yuklandi') && l.includes('ovoz bilan')), 'logda — ovoz bilan');
    state.jobs = [];
    bump();
    assert.deepEqual(fs.readdirSync(path.join(storageDir, 'work')), [], 'vaqtinchalik fayl qolmadi');

    // 4) Kompyuterda yozuvi yo'q qism so'raldi -> serverga «data_lost»
    state.jobs = [{ clipId: 77, part: 0 }];
    bump();
    const lost = await waitFor(() => reportedClip(state, 77, 'failed'), 10_000, 'data_lost');
    assert.equal(lost.error, 'data_lost');
    state.jobs = [];
    bump();

    // 5) Server videoni o'chirishni aytdi -> fayllar tozalanadi
    state.clips = [];
    state.drop = [1];
    bump();
    await waitFor(() => state.drop.length === 0, 10_000, 'drop yuborildi');
    await waitFor(() => !agent.clips.has(1), 5000, 'indeksdan o‘chdi');
    await agent.housekeep();
    const left = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) walk(path.join(dir, e.name));
        else if (e.name.endsWith('.ts')) left.push(e.name);
      }
    };
    walk(path.join(storageDir, 'cams'));
    assert.deepEqual(left, [], 'video bo‘laklari o‘chirildi');

    // Parol hech qaysi hisobotga yoki logga tushmadi
    assert.ok(!JSON.stringify(state.reports).includes('Sirli'));
    assert.ok(!logs.join('\n').includes('Sirli'));
  } finally {
    await agent.stop();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(storageDir, { recursive: true, force: true });
  }
});

test('qism kadrlar guruhi o‘rtasidan boshlansa: kalit kadrdan — boshida qora ekran yo‘q, tasvir va ovoz birga (haqiqiy FFmpeg)', { skip: !tools && 'FFmpeg topilmadi', timeout: 90_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cam-key-'));
  try {
    // Yozuvchi kabi: 4 s lik bo'laklar, kalit kadr har 1 s da (kameralarda odatda 1–4 s), ovoz bilan
    const made = await run(tools.ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=8000',
      '-t', '8', '-map', '0:v', '-map', '1:a',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '25', '-keyint_min', '25', '-sc_threshold', '0', '-bf', '0',
      '-c:a', 'aac', '-ar', '48000', '-ac', '1',
      '-f', 'segment', '-segment_time', '4', '-reset_timestamps', '1', '-segment_format', 'mpegts', path.join(dir, 'seg-%d.ts'),
    ], { timeoutMs: 60_000 });
    assert.equal(made.code, 0, made.stderr);
    const seg0 = path.join(dir, 'seg-0.ts');
    const seg1 = path.join(dir, 'seg-1.ts');

    // Kalit kadr qidiruvi: ffprobe bilan ham, ffprobe yo'q bo'lsa ffmpeg ning o'zi bilan ham bir xil
    const first = await probeSegment(tools, seg0);
    for (const t of [tools, { ffmpeg: tools.ffmpeg, ffprobe: null }]) {
      const key = await keyframeAtOrBefore(t, seg0, first.videoStart + 1.5);
      assert.ok(key != null && Math.abs(key - (first.videoStart + 1)) < 0.05, `kalit kadr ~1 s da (${key})`);
      const exact = await keyframeAtOrBefore(t, seg0, first.videoStart + 2);
      assert.ok(Math.abs(exact - (first.videoStart + 2)) < 0.05, `aynan kalit kadrda — o'zi (${exact})`);
    }

    // O'yin 1,5 s da boshlangan: qism 1 s dagi kalit kadrdan (yarim soniya oldinroqdan) boshlanadi
    const T = 1_000_000;
    const pieces = [
      { file: seg0, segStart: T, segEnd: T + 4000, from: T + 1500, to: T + 4000 },
      { file: seg1, segStart: T + 4000, segEnd: T + 8000, from: T + 4000, to: T + 8000 },
    ];
    for (const p of pieces) {
      const info = await probeSegment(tools, p.file);
      Object.assign(p, { tsStart: info.start, videoStart: info.videoStart, audio: info.audio });
    }
    const out = path.join(dir, 'part.mp4');
    const built = await buildPart(tools, pieces, out, { codec: 'h264' });
    assert.equal(built.ok, true, built.error);
    assert.equal(built.audio, true);
    const info = await probe(tools, out);
    assert.equal(info.audio, true);
    assert.ok(Math.abs(info.durationSec - 7) < 0.2, `davomiylik ~7 s (${info.durationSec})`);
    if (tools.ffprobe) {
      const res = await run(tools.ffprobe, ['-v', 'error', '-show_entries', 'stream=codec_type,start_time', '-of', 'json', out], { stdout: true });
      const starts = Object.fromEntries(JSON.parse(res.stdout.toString('utf8')).streams.map((s) => [s.codec_type, Number(s.start_time)]));
      // Kalit kadrga tekislanmasa tasvir keyingi kalit kadrdan (0,5 s) boshlanardi — ovoz bilan qora ekran.
      // Endi farq bitta ovoz paketicha (~0,1 s, ko'zga sezilmaydi)
      assert.ok(starts.video <= 0.2, `tasvir boshidan (${starts.video} s) — qora ekran yo'q`);
      assert.ok(starts.audio <= 0.2, `ovoz boshidan (${starts.audio} s)`);
      assert.ok(Math.abs(starts.video - starts.audio) <= 0.2, 'tasvir va ovoz birga boshlanadi');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
