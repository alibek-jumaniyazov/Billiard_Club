const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { before, after, test } = require('node:test');
const { createDataSource } = require('./postgres-helper.cjs');
const { SessionsService } = require('../src/modules/sessions/sessions.service');
const { CamerasService } = require('../src/modules/cameras/cameras.service');
const { ReplayBotService } = require('../src/modules/cameras/replay-bot.service');
const { CameraUploadsService } = require('../src/modules/cameras/camera-uploads.service');
const { CameraMediaService } = require('../src/modules/cameras/camera-media.service');
const { CameraPlaybackService } = require('../src/modules/cameras/camera-playback.service');
const { CameraMediaController } = require('../src/modules/cameras/cameras.controller');
const { Club } = require('../src/entities/club.entity');
const { Table } = require('../src/entities/table.entity');
const { User } = require('../src/entities/user.entity');
const { Session } = require('../src/entities/session.entity');
const { SessionSegment } = require('../src/entities/session-segment.entity');
const { Settings } = require('../src/entities/settings.entity');
const { CameraAgent } = require('../src/entities/camera-agent.entity');
const { SessionVideo } = require('../src/entities/session-video.entity');
const { SessionVideoClip } = require('../src/entities/session-video-clip.entity');
const { PaymentMethod, UserRole } = require('../src/entities/enums');

/**
 * O'YIN VIDEOSI (haqiqiy Postgres, soxta Telegram — tarmoqqa hech narsa chiqmaydi):
 *  - kamerali stolda o'yin boshlanishi bilan kodli video va bo'lak yaratiladi,
 *    kamerasiz stolda — yo'q; ko'chirishda eski bo'lak yopiladi, yangisi ochiladi;
 *  - yozuvchi holati/hisoboti, kamera manzilidagi parol serverga tushmaydi;
 *  - bot: kod -> kartochka, o'yin davom etsa «tayyor bo'lganda xabar», tayyor bo'lganda
 *    qism tugmalari; qism so'ralganda yozuvchi bo'laklab yuklaydi, bot Telegramga yuboradi,
 *    ikkinchi mijozga file_id bilan bir zumda;
 *  - noto'g'ri kod urinishlari cheklovi, o'chirish (maxfiylik), bekor qilish, muddati;
 *  - saytdagi pleyer: qism kompyuterdan so'raladi, server keshiga tushadi, imzoli havola
 *    bilan Range (206) orqali beriladi; bot bilan bir-birini qayta yuklashdan tejaydi.
 */

let database;
let n = 0;
const tempDirs = [];
before(async () => {
  database = await createDataSource().initialize();
  await database.runMigrations();
});
after(async () => {
  if (database?.isInitialized) await database.destroy();
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

const SECRET = 'replay-secret-0123456789-abcdefghijklmnop';
const ENV = {
  REPLAY_TELEGRAM_BOT_TOKEN: '123456:TEST_TOKEN_abcdefghijklmnopqrstuv',
  REPLAY_TELEGRAM_BOT_USERNAME: 'PrimeReplayBot',
  REPLAY_TELEGRAM_WEBHOOK_SECRET: SECRET,
};
const MB = 1024 * 1024;

/** Soxta Telegram: barcha chaqiruvlarni yozib boradi */
function fakeTelegram() {
  const calls = [];
  let nextFile = 0;
  const fetchImpl = async (url, init) => {
    const method = String(url).split('/').pop();
    let payload;
    if (init.body instanceof FormData) {
      payload = {};
      for (const [key, value] of init.body.entries()) {
        payload[key] = typeof value === 'string' ? value : { size: value.size, type: value.type, name: value.name };
      }
      payload.multipart = true;
    } else {
      payload = JSON.parse(init.body);
    }
    calls.push({ method, payload });
    let result = true;
    if (method === 'sendMessage') result = { message_id: calls.length };
    if (method === 'sendVideo') {
      const fileId = payload.multipart ? `FILE_${++nextFile}` : payload.video;
      result = { message_id: calls.length, video: { file_id: fileId } };
    }
    return new Response(JSON.stringify({ ok: true, result }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  return { calls, fetchImpl };
}

async function fixture({ beta = true, bot: withBot = true } = {}) {
  const k = ++n;
  const club = await database.getRepository(Club).save({ name: `Video klubi ${k}` });
  await database.getRepository(Settings).save({
    clubId: club.id, clubName: 'Prime Billiard', timezone: 'Asia/Tashkent', currencySymbol: "so'm",
  });
  const tables = [];
  for (let i = 0; i < 3; i += 1) {
    tables.push(await database.getRepository(Table).save({
      clubId: club.id, name: `Stol ${i + 1}`, number: i + 1, pricePerHour: 60000,
    }));
  }
  const user = await database.getRepository(User).save({
    clubId: club.id, name: 'Kassir', username: `video_kassir_${k}_${Date.now()}`, password: 'x', role: UserRole.KASSIR,
  });
  // Har fixture o'z vaqtinchalik papkasida (yuklashlar va saytdagi pleyer keshi)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-replay-test-'));
  tempDirs.push(dir);
  const env = { ...(withBot ? ENV : {}), REPLAY_UPLOAD_DIR: dir };
  const configService = { get: (key) => env[key] };
  const media = new CameraMediaService(configService);
  media.onModuleInit();
  const platformConfig = {
    get: async () => ({ trialDays: 7, expiryReminderDays: [], trialTier: 'vip', newYearDecor: false, newYearPromo: false, cameraBeta: beta }),
  };
  const cameras = new CamerasService(
    database,
    database.getRepository(CameraAgent),
    database.getRepository(SessionVideo),
    database.getRepository(SessionVideoClip),
    platformConfig,
    configService,
    media,
  );
  const telegram = fakeTelegram();
  const bot = new ReplayBotService(database, configService, cameras, media);
  bot.fetchImpl = telegram.fetchImpl;
  bot.chatGapMs = 0;
  bot.onModuleInit();
  const uploads = new CameraUploadsService(database, configService, cameras, bot, media);
  uploads.onModuleInit();
  const playback = new CameraPlaybackService(database, cameras, media, uploads);
  const sessions = new SessionsService(
    database, database.getRepository(Session), database.getRepository(SessionSegment), { log: () => undefined }, undefined, cameras,
  );
  return { club, tables, user, cameras, bot, uploads, sessions, telegram, media, playback, dir };
}

/** Yozuvchini ulaydi va berilgan stollarga kamera biriktiradi */
async function connectAgent(f, tableIds) {
  const { token } = await f.cameras.issueToken(f.club.id);
  let agent = await f.cameras.requireAgent(token);
  await f.cameras.agentReport(agent, {
    agentVersion: '1.5.0-test',
    hostname: 'KASSA-PC',
    ffmpeg: { ok: true, version: '7.1' },
    cameras: [{
      id: 'cam1', name: 'Zal kamerasi', vendor: 'hikvision', host: 'rtsp://admin:Sirli$Parol@192.168.1.64:554',
      tableIds, online: true, recording: false, audio: 'on', audioCodec: 'pcm_mulaw',
    }],
  }, '10.0.0.5');
  agent = await f.cameras.requireAgent(token);
  return { token, agent };
}

const videoOf = (sessionId) => database.getRepository(SessionVideo).findOneBy({ sessionId });
const clipsOf = (videoId) => database.getRepository(SessionVideoClip).find({ where: { videoId }, order: { id: 'ASC' } });

async function waitFor(check, label, timeoutMs = 4000) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > until) assert.fail(`kutilgan holat bo'lmadi: ${label}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

const webhook = (f, update) => f.bot.handleWebhook(SECRET, update);
const message = (chatId, text) => ({ message: { text, chat: { id: chatId, type: 'private' }, from: { language_code: 'uz' } } });
const press = (chatId, data) => ({ callback_query: { id: `cb${Date.now()}`, data, from: { id: chatId }, message: { chat: { id: chatId, type: 'private' } } } });
const sent = (f, chatId) => f.telegram.calls.filter((c) => String(c.payload.chat_id) === String(chatId));
const lastText = (f, chatId) => sent(f, chatId).filter((c) => c.method === 'sendMessage').at(-1)?.payload.text ?? '';

test("kamerali stolda o'yin: kod, bo'laklar, bot, bo'laklab yuklash va file_id qayta ishlatilishi", { timeout: 30000 }, async () => {
  const f = await fixture();
  const [t1, t2, t3] = f.tables;
  const { agent, token } = await connectAgent(f, [t1.id, t2.id, 999999]);

  // Begona stol qabul qilinmaydi, manzildagi login/parol serverga tushmaydi
  assert.deepEqual(agent.tableIds, [t1.id, t2.id]);
  assert.equal(agent.status.cameras[0].host, '192.168.1.64:554');
  assert.ok(!JSON.stringify(agent.status).includes('Parol'));
  // Kamera ovozi holati saqlanadi; noma'lum qiymat — null (yangi yozuvchi hisoboti rad etilmaydi)
  assert.deepEqual([agent.status.cameras[0].audio, agent.status.cameras[0].audioCodec], ['on', 'pcm_mulaw']);
  const cam1 = agent.status.cameras[0];
  await f.cameras.agentReport(agent, {
    agentVersion: '1.6.0-test',
    cameras: [{ id: cam1.id, name: cam1.name, vendor: cam1.vendor, host: cam1.host, tableIds: [t1.id, t2.id], online: true, recording: false, audio: 'kelajak' }],
  }, '10.0.0.5');
  const reread = await f.cameras.requireAgent(token);
  assert.deepEqual([reread.status.cameras[0].audio, reread.status.cameras[0].audioCodec], [null, null]);
  assert.deepEqual(reread.tableIds, [t1.id, t2.id]);

  // Kamerasiz stol — video yo'q
  const plain = await f.sessions.start(f.club.id, f.user, { tableId: t3.id });
  await f.cameras.onSessionChanged(f.club.id, plain.id);
  assert.equal(await videoOf(plain.id), null);

  // Kamerali stol — kodli video va ochiq bo'lak
  const game = await f.sessions.start(f.club.id, f.user, { tableId: t1.id });
  await f.cameras.onSessionChanged(f.club.id, game.id);
  const video = await videoOf(game.id);
  assert.ok(video, 'video yaratildi');
  assert.match(video.code, /^[0-9A-HJKMNP-TV-Z]{8}$/);
  let clips = await clipsOf(video.id);
  assert.equal(clips.length, 1);
  assert.equal(clips[0].tableId, t1.id);
  assert.equal(clips[0].state, 'pending');
  assert.equal(clips[0].endedAt, null);

  let state = await f.cameras.agentState(agent);
  assert.equal(state.payload.enabled, true);
  assert.deepEqual(state.payload.clips.map((c) => c.id), [clips[0].id]);
  assert.equal(state.payload.maxPartBytes, 45 * MB);

  // Yozilmoqda
  await f.cameras.agentReport(agent, {
    agentVersion: '1.5.0-test',
    clips: [{ id: clips[0].id, state: 'recording', recordedSeconds: 12, sizeBytes: 1500 }],
  }, null);
  assert.equal((await clipsOf(video.id))[0].state, 'recording');

  // Ko'chirish: uzun-polling darhol uyg'onadi, eski bo'lak yopiladi, yangisi ochiladi
  const woke = f.cameras.waitForChange(f.club.id, 10000).then(() => Date.now());
  const movedAt = Date.now();
  await f.sessions.transfer(f.club.id, game.id, { tableId: t2.id }, f.user);
  await f.cameras.onSessionChanged(f.club.id, game.id);
  assert.ok((await woke) - movedAt < 3000, 'yozuvchi kutmasdan uyg\'ondi');
  clips = await clipsOf(video.id);
  assert.equal(clips.length, 2);
  assert.ok(clips[0].endedAt, 'birinchi stol bo\'lagi yopildi');
  assert.equal(clips[1].tableId, t2.id);
  assert.equal(clips[1].endedAt, null);

  // Bot: noto'g'ri sir — rad
  await assert.rejects(() => f.bot.handleWebhook('wrong', message(501, '/start')), (e) => e.getStatus() === 401);

  // Bot: o'yin davom etmoqda — kartochka va «tayyor bo'lganda yuboraman»
  await webhook(f, message(501, `/start ${video.code}`));
  await f.bot.idle();
  let text = lastText(f, 501);
  assert.match(text, /Prime Billiard/);
  assert.match(text, /davom etmoqda/);
  assert.ok(text.includes(`${video.code.slice(0, 4)}-${video.code.slice(4)}`));

  // O'yin tugadi — video yopiladi, saqlash muddati hisoblanadi
  await f.sessions.end(f.club.id, f.user, game.id, { expectedBarAmount: 0, paymentMethod: PaymentMethod.CASH });
  await f.cameras.onSessionChanged(f.club.id, game.id);
  const ended = await videoOf(game.id);
  assert.ok(ended.endedAt && ended.expiresAt);
  assert.ok(Math.abs(ended.expiresAt.getTime() - ended.endedAt.getTime() - 7 * 86400000) < 1000);
  clips = await clipsOf(video.id);
  assert.ok(clips.every((c) => c.endedAt), 'hamma bo\'lak yopiq');

  // Yozuvchi yakunladi: 1-stol 2 qism, 2-stol 1 qism -> kutayotgan chatga «tayyor» va tugmalar
  await f.cameras.agentReport(agent, {
    agentVersion: '1.5.0-test',
    clips: [
      { id: clips[0].id, state: 'recorded', recordedSeconds: 420, sizeBytes: 50 * MB, parts: [
        { startSec: 0, durationSec: 300, sizeBytes: 40 * MB },
        { startSec: 300, durationSec: 120, sizeBytes: 10 * MB },
      ] },
      { id: clips[1].id, state: 'recorded', recordedSeconds: 60, sizeBytes: 5 * MB, parts: [
        { startSec: 0, durationSec: 60, sizeBytes: 5 * MB },
      ] },
    ],
  }, null);
  const readyMsg = await waitFor(
    () => sent(f, 501).find((c) => c.method === 'sendMessage' && /Video tayyor/.test(c.payload.text)),
    'tayyor xabari',
  );
  const keyboard = readyMsg.payload.reply_markup.inline_keyboard;
  assert.equal(keyboard.length, 4, '3 qism + «Hammasini yuborish»');
  assert.match(keyboard[0][0].text, /Stol 1 · 1-qism/);
  assert.match(keyboard[2][0].text, /Stol 2 · 3-qism/);
  assert.equal(keyboard[1][0].callback_data, `p:${video.code}:${clips[0].id}:1`);

  // Mijoz 2-qismni tanlaydi -> navbat, yozuvchiga vazifa
  await webhook(f, press(501, keyboard[1][0].callback_data));
  await f.bot.idle();
  assert.match(lastText(f, 501), /2-qism tayyorlanmoqda/);
  state = await f.cameras.agentState(agent);
  assert.deepEqual(state.payload.jobs, [{ clipId: clips[0].id, part: 1 }]);

  // Bo'laklab yuklash (takroriy bo'lak e'tiborsiz) -> Telegramga multipart, file_id saqlanadi
  const size = 6 * MB + 123;
  const data = Buffer.alloc(size, 7);
  const { uploadId, chunkBytes } = await f.uploads.begin(agent, { clipId: clips[0].id, part: 1, sizeBytes: size, durationSec: 120, width: 640, height: 360 });
  assert.equal(chunkBytes, 4 * MB);
  f.uploads.appendChunk(agent, uploadId, 0, data.subarray(0, chunkBytes));
  f.uploads.appendChunk(agent, uploadId, 0, data.subarray(0, chunkBytes));
  const progress = f.uploads.appendChunk(agent, uploadId, chunkBytes, data.subarray(chunkBytes));
  assert.deepEqual(progress, { received: size, size });
  f.uploads.complete(agent, uploadId);
  const upload = await waitFor(
    () => sent(f, 501).find((c) => c.method === 'sendVideo' && c.payload.multipart),
    'multipart yuklash',
  );
  assert.equal(upload.payload.video.size, size);
  assert.equal(upload.payload.supports_streaming, 'true');
  assert.equal(upload.payload.width, '640');
  assert.match(upload.payload.caption, /2\/3-qism/);
  const storedPart = await waitFor(async () => (await clipsOf(video.id))[0].parts[1].fileId, 'file_id saqlandi');
  assert.equal(storedPart, 'FILE_1');
  assert.deepEqual((await f.cameras.agentState(agent)).payload.jobs, [], 'vazifa yopildi');

  // Ikkinchi mijoz: o'sha qism file_id bilan bir zumda (qayta yuklashsiz)
  await webhook(f, message(502, video.code.toLowerCase()));
  await webhook(f, press(502, `p:${video.code}:${clips[0].id}:1`));
  await f.bot.idle();
  const instant = sent(f, 502).find((c) => c.method === 'sendVideo');
  assert.equal(instant.payload.video, 'FILE_1');
  assert.equal(instant.payload.multipart, undefined);
  assert.equal(f.telegram.calls.filter((c) => c.method === 'sendVideo' && c.payload.multipart).length, 1);

  // Kompyuterdagi keraksiz fayllar
  const { drop } = await f.cameras.agentReport(agent, { agentVersion: '1.5.0-test', inventory: [clips[0].id, clips[1].id, 987654] }, null);
  assert.deepEqual(drop, [987654]);

  // Tarix sahifasi uchun holat
  const [summary] = await f.cameras.sessionVideos(f.club.id, [game.id, plain.id]);
  assert.equal(summary.state, 'ready');
  assert.equal(summary.botLink, `https://t.me/PrimeReplayBot?start=${video.code}`);
  assert.equal(summary.clips.length, 2);

  // O'chirish (maxfiylik): bot «muddati tugagan», kompyuter fayllarni o'chiradi
  await f.cameras.deleteVideo(f.club.id, game.id);
  await webhook(f, message(503, video.code));
  await f.bot.idle();
  assert.match(lastText(f, 503), /saqlash muddati tugagan/);
  const after = await f.cameras.agentReport(agent, { agentVersion: '1.5.0-test', inventory: [clips[0].id, clips[1].id] }, null);
  assert.deepEqual(after.drop.sort(), [clips[0].id, clips[1].id].sort());
});

test("noto'g'ri kodlar cheklanadi, oddiy matn urinish hisoblanmaydi", { timeout: 20000 }, async () => {
  const f = await fixture();
  await webhook(f, message(601, 'salom, qanday ishlaydi?'));
  await f.bot.idle();
  assert.match(lastText(f, 601), /8 belgidan/);
  for (let i = 0; i < 5; i += 1) await webhook(f, message(601, 'ZZZZ-ZZZ' + i));
  await f.bot.idle();
  assert.match(lastText(f, 601), /topilmadi/);
  await webhook(f, message(601, 'ZZZZ-ZZZ9'));
  await f.bot.idle();
  assert.match(lastText(f, 601), /Juda ko'p noto'g'ri urinish/);
  await webhook(f, message(601, 'ZZZZ-ZZZ8'));
  await f.bot.idle();
  assert.match(lastText(f, 601), /Juda ko'p noto'g'ri urinish/);
});

test("bekor qilingan o'yin videosi o'chadi; beta o'chiq bo'lsa video yaratilmaydi", { timeout: 20000 }, async () => {
  const f = await fixture();
  const { agent } = await connectAgent(f, [f.tables[0].id]);
  const game = await f.sessions.start(f.club.id, f.user, { tableId: f.tables[0].id });
  await f.cameras.onSessionChanged(f.club.id, game.id);
  assert.ok(await videoOf(game.id));
  await f.sessions.cancel(f.club.id, f.user, game.id, { reason: 'xato boshlandi' });
  await f.cameras.onSessionChanged(f.club.id, game.id);
  assert.equal(await videoOf(game.id), null);
  assert.deepEqual((await f.cameras.agentState(agent)).payload.clips, []);

  const off = await fixture({ beta: false });
  const offAgent = await database.getRepository(CameraAgent).save({ clubId: off.club.id, enabled: true, tokenHash: 'a'.repeat(64), tableIds: [off.tables[0].id] });
  const g2 = await off.sessions.start(off.club.id, off.user, { tableId: off.tables[0].id });
  await off.cameras.onSessionChanged(off.club.id, g2.id);
  assert.equal(await videoOf(g2.id), null);
  assert.equal((await off.cameras.agentState(offAgent)).payload.enabled, false);
  await assert.rejects(() => off.cameras.issueToken(off.club.id), (e) => e.getStatus() === 403);
});

test("kompyuterda o'chib ketgan video: bot haqiqiy sababni aytadi («muddati tugagan» emas)", { timeout: 20000 }, async () => {
  const f = await fixture();
  const { agent } = await connectAgent(f, [f.tables[0].id]);
  const game = await f.sessions.start(f.club.id, f.user, { tableId: f.tables[0].id });
  await f.cameras.onSessionChanged(f.club.id, game.id);
  await f.sessions.end(f.club.id, f.user, game.id, { expectedBarAmount: 0, paymentMethod: PaymentMethod.CASH });
  await f.cameras.onSessionChanged(f.club.id, game.id);
  const video = await videoOf(game.id);
  const [clip] = await clipsOf(video.id);
  await f.cameras.agentReport(agent, {
    agentVersion: '1.5.0-test',
    clips: [{ id: clip.id, state: 'recorded', recordedSeconds: 60, sizeBytes: 5 * MB, parts: [{ startSec: 0, durationSec: 60, sizeBytes: 5 * MB }] }],
  }, null);
  // Telegramga yuklanmasdan kompyuterdan o'chdi (disk to'lgan)
  await f.cameras.agentReport(agent, {
    agentVersion: '1.5.0-test',
    clips: [{ id: clip.id, state: 'failed', recordedSeconds: 0, sizeBytes: 0, error: 'data_lost' }],
  }, null);
  assert.equal((await clipsOf(video.id))[0].state, 'expired');
  await webhook(f, message(701, video.code));
  await f.bot.idle();
  let text = lastText(f, 701);
  assert.match(text, /klub kompyuterida saqlanib qolmagan/);
  assert.doesNotMatch(text, /muddati tugagan/);

  // Saqlash muddati ham o'tgach — odatdagi «muddati tugagan»
  await database.query(`UPDATE session_videos SET "expiresAt" = now() - interval '1 minute' WHERE id = $1`, [video.id]);
  await webhook(f, message(701, video.code));
  await f.bot.idle();
  text = lastText(f, 701);
  assert.match(text, /saqlash muddati tugagan/);
});

test("yozuvchi tegmagan bo'lak «yozilmagan», muddati o'tgan video «tugagan» bo'ladi", { timeout: 20000 }, async () => {
  const f = await fixture();
  await connectAgent(f, [f.tables[0].id]);
  const game = await f.sessions.start(f.club.id, f.user, { tableId: f.tables[0].id });
  await f.cameras.onSessionChanged(f.club.id, game.id);
  await f.sessions.end(f.club.id, f.user, game.id, { expectedBarAmount: 0, paymentMethod: PaymentMethod.CASH });
  await f.cameras.onSessionChanged(f.club.id, game.id);
  const video = await videoOf(game.id);
  await database.query(`UPDATE session_video_clips SET "endedAt" = now() - interval '7 hours' WHERE "videoId" = $1`, [video.id]);
  await f.cameras.sweep();
  assert.equal((await clipsOf(video.id))[0].state, 'missing');
  let [summary] = await f.cameras.sessionVideos(f.club.id, [game.id]);
  assert.equal(summary.state, 'unavailable');

  await database.query(`UPDATE session_videos SET "expiresAt" = now() - interval '1 minute' WHERE id = $1`, [video.id]);
  await f.cameras.sweep();
  assert.equal((await clipsOf(video.id))[0].state, 'expired');
  [summary] = await f.cameras.sessionVideos(f.club.id, [game.id]);
  assert.equal(summary.state, 'expired');
});

/* ======================================================= Saytdagi pleyer */

/** Kamerali stolda tugagan o'yin; yozuvchi qismlarni xabar qiladi */
async function finishedGame(f, agent, parts) {
  const game = await f.sessions.start(f.club.id, f.user, { tableId: f.tables[0].id });
  await f.cameras.onSessionChanged(f.club.id, game.id);
  await f.sessions.end(f.club.id, f.user, game.id, { expectedBarAmount: 0, paymentMethod: PaymentMethod.CASH });
  await f.cameras.onSessionChanged(f.club.id, game.id);
  const video = await videoOf(game.id);
  const [clip] = await clipsOf(video.id);
  await f.cameras.agentReport(agent, {
    agentVersion: '1.5.0-test',
    clips: [{
      id: clip.id,
      state: 'recorded',
      recordedSeconds: parts.reduce((sum, p) => sum + p.durationSec, 0),
      sizeBytes: parts.reduce((sum, p) => sum + p.sizeBytes, 0),
      parts,
    }],
  }, null);
  return { game, video, clip: (await clipsOf(video.id))[0] };
}

/** Yozuvchi kabi: qismni bo'laklab yuklaydi */
async function uploadPart(f, agent, clipId, part, data) {
  const { uploadId, chunkBytes } = await f.uploads.begin(agent, { clipId, part, sizeBytes: data.length, durationSec: 60, width: 640, height: 360 });
  for (let offset = 0; offset < data.length; offset += chunkBytes) {
    f.uploads.appendChunk(agent, uploadId, offset, data.subarray(offset, offset + chunkBytes));
  }
  f.uploads.complete(agent, uploadId);
}

/** Pleyer havolasi haqiqiy HTTP orqali (Express sendFile — Range, ETag) */
async function withMediaServer(f, run) {
  const express = require('express');
  const app = express();
  const controller = new CameraMediaController(f.media);
  app.get('/camera-media/:token', (req, res) => controller.stream(req.params.token, req.query.download, res));
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    return await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

test("saytdagi pleyer: qism kompyuterdan olinadi, serverda vaqtincha turadi, imzoli havola bilan oqimda beriladi", { timeout: 30000 }, async () => {
  // Bot sozlanmagan klub — saytda ko'rish baribir ishlaydi
  const f = await fixture({ bot: false });
  const { agent } = await connectAgent(f, [f.tables[0].id]);
  const { game, clip } = await finishedGame(f, agent, [
    { startSec: 0, durationSec: 300, sizeBytes: 20 * MB },
    { startSec: 300, durationSec: 60, sizeBytes: 4 * MB },
  ]);

  const [summary] = await f.cameras.sessionVideos(f.club.id, [game.id]);
  assert.deepEqual(
    summary.clips[0].partList.map((p) => [p.startSec, p.durationSec, p.sizeBytes, p.available]),
    [[0, 300, 20 * MB, true], [300, 60, 4 * MB, true]],
  );

  // Begona klub va noma'lum qism — topilmadi
  const stranger = await fixture({ bot: false });
  await assert.rejects(() => stranger.playback.play(stranger.club.id, game.id, clip.id, 0), (e) => e.getStatus() === 404);
  await assert.rejects(() => f.playback.play(f.club.id, game.id, clip.id, 5), (e) => e.getStatus() === 404);

  // 1) Pleyer ochildi -> yozuvchi darhol uyg'onadi va vazifa oladi
  const woke = f.cameras.waitForChange(f.club.id, 5000).then(() => true);
  let status = await f.playback.play(f.club.id, game.id, clip.id, 1);
  assert.deepEqual(status, { state: 'preparing', recorderOnline: true, queued: false, received: null, size: null });
  assert.equal(await woke, true);
  assert.deepEqual((await f.cameras.agentState(agent)).payload.jobs, [{ clipId: clip.id, part: 1 }]);

  // 2) Yuklash davomida — kelgan baytlar; boshqa qism so'ralsa — navbatda
  const data = Buffer.alloc(5 * MB + 777);
  for (let i = 0; i < data.length; i += 1) data[i] = i % 251;
  const begin = await f.uploads.begin(agent, { clipId: clip.id, part: 1, sizeBytes: data.length, durationSec: 60, width: 640, height: 360 });
  f.uploads.appendChunk(agent, begin.uploadId, 0, data.subarray(0, begin.chunkBytes));
  status = await f.playback.play(f.club.id, game.id, clip.id, 1);
  assert.deepEqual(status, { state: 'preparing', recorderOnline: true, queued: false, received: begin.chunkBytes, size: data.length });
  status = await f.playback.play(f.club.id, game.id, clip.id, 0);
  assert.equal(status.queued, true);
  f.uploads.appendChunk(agent, begin.uploadId, begin.chunkBytes, data.subarray(begin.chunkBytes));
  f.uploads.complete(agent, begin.uploadId);

  // 3) Tayyor: imzoli havola; yozuvchida faqat hali kutilayotgan 0-qism qoldi
  status = await f.playback.play(f.club.id, game.id, clip.id, 1);
  assert.equal(status.state, 'ready');
  assert.equal(status.sizeBytes, data.length);
  assert.equal(status.durationSec, 60);
  assert.match(status.url, /^\/camera-media\/\d+-\d+-1-\d{10}-[0-9a-f]{32}$/);
  assert.ok(new Date(status.expiresAt).getTime() > Date.now() + 60 * 60_000);
  assert.deepEqual((await f.cameras.agentState(agent)).payload.jobs, [{ clipId: clip.id, part: 0 }]);
  const token = status.url.split('/').pop();

  // 4) HTTP: Range (206) — oldinga o'tkazish; to'liq (200); yuklab olish; soxta havolalar — 404
  await withMediaServer(f, async (base) => {
    let res = await fetch(`${base}/camera-media/${token}`, { headers: { Range: 'bytes=100-1123' } });
    assert.equal(res.status, 206);
    assert.equal(res.headers.get('content-range'), `bytes 100-1123/${data.length}`);
    assert.equal(res.headers.get('content-type'), 'video/mp4');
    assert.equal(res.headers.get('accept-ranges'), 'bytes');
    assert.equal(res.headers.get('cross-origin-resource-policy'), 'cross-origin');
    assert.ok(Buffer.from(await res.arrayBuffer()).equals(data.subarray(100, 1124)));

    res = await fetch(`${base}/camera-media/${token}`);
    assert.equal(res.status, 200);
    assert.equal(Number(res.headers.get('content-length')), data.length);
    assert.match(res.headers.get('content-disposition'), /^inline/);
    assert.ok(res.headers.get('etag'));
    assert.ok(Buffer.from(await res.arrayBuffer()).equals(data));

    res = await fetch(`${base}/camera-media/${token}?download=1`);
    assert.match(res.headers.get('content-disposition'), /^attachment/);
    await res.arrayBuffer();

    const [clubId, clipId, part, exp, sig] = token.split('-');
    const flip = sig.slice(0, -1) + (sig.endsWith('a') ? 'b' : 'a');
    for (const bad of [
      `${clubId}-${clipId}-${part}-${exp}-${flip}`,
      `${clubId}-${clipId}-0-${exp}-${sig}`,
      `${Number(clubId) + 1}-${clipId}-${part}-${exp}-${sig}`,
      `${clubId}-${clipId}-${part}-${Number(exp) + 3600}-${sig}`,
      'tasodifiy',
    ]) {
      res = await fetch(`${base}/camera-media/${bad}`);
      assert.equal(res.status, 404, bad);
      await res.arrayBuffer();
    }
  });

  // 5) Yozuvchi uzildi — serverda yo'q qism uchun aniq sabab (kutib qolmaydi)
  await f.cameras.disconnect(f.club.id);
  assert.deepEqual(await f.playback.play(f.club.id, game.id, clip.id, 0), { state: 'unavailable', reason: 'no_recorder' });
  assert.equal((await f.playback.play(f.club.id, game.id, clip.id, 1)).state, 'ready', 'serverdagi nusxa ishlayveradi');

  // 6) O'chirish (maxfiylik): serverdagi nusxa ham, havola ham darhol yo'q
  const cachedFile = f.media.get(clip.id, 1).file;
  assert.ok(fs.existsSync(cachedFile));
  await f.cameras.deleteVideo(f.club.id, game.id);
  assert.equal(fs.existsSync(cachedFile), false);
  assert.equal(f.media.resolve(token), null);
  assert.deepEqual(await f.playback.play(f.club.id, game.id, clip.id, 1), { state: 'unavailable', reason: 'deleted' });
});

test("sayt va bot bir-birini tejaydi: saytda ko'rilgan qism botga darhol, botga yuklangani saytga darhol", { timeout: 30000 }, async () => {
  const f = await fixture();
  const { agent } = await connectAgent(f, [f.tables[0].id]);
  const { game, video, clip } = await finishedGame(f, agent, [
    { startSec: 0, durationSec: 120, sizeBytes: 3 * MB },
    { startSec: 120, durationSec: 120, sizeBytes: 3 * MB },
  ]);
  const part0 = Buffer.alloc(2 * MB + 11, 1);
  const part1 = Buffer.alloc(2 * MB + 22, 2);
  const videoSends = () => f.telegram.calls.filter((c) => c.method === 'sendVideo');

  // Saytda 0-qism ko'rildi -> serverda nusxa; botda hech kim kutmagan — Telegramga hech narsa ketmaydi
  assert.equal((await f.playback.play(f.club.id, game.id, clip.id, 0)).state, 'preparing');
  await uploadPart(f, agent, clip.id, 0, part0);
  assert.equal((await f.playback.play(f.club.id, game.id, clip.id, 0)).state, 'ready');
  await f.bot.idle();
  assert.equal(videoSends().length, 0);

  // Mijoz botda 0-qismni so'raydi -> kompyuterga vazifa yo'q, serverdagi nusxadan darhol
  await webhook(f, message(801, video.code));
  await webhook(f, press(801, `p:${video.code}:${clip.id}:0`));
  await f.bot.idle();
  const fromCache = await waitFor(() => sent(f, 801).find((c) => c.method === 'sendVideo'), 'nusxadan yuborildi');
  assert.equal(fromCache.payload.multipart, true);
  assert.equal(fromCache.payload.video.size, part0.length);
  await waitFor(async () => (await clipsOf(video.id))[0].parts[0].fileId, 'file_id saqlandi');
  assert.ok(fs.existsSync(f.media.get(clip.id, 0).file), "saytdagi nusxa o'chmadi");
  // Kompyuter baribir boshlasa — server «allaqachon bor» deydi (qayta yuklanmaydi)
  await assert.rejects(
    () => f.uploads.begin(agent, { clipId: clip.id, part: 0, sizeBytes: part0.length }),
    (e) => e.getResponse().code === 'already_uploaded',
  );

  // Mijoz 1-qismni so'raydi -> kompyuter yuklaydi -> bot yuboradi, nusxa saytga ham qoladi
  await webhook(f, press(801, `p:${video.code}:${clip.id}:1`));
  await f.bot.idle();
  assert.deepEqual((await f.cameras.agentState(agent)).payload.jobs, [{ clipId: clip.id, part: 1 }]);
  await uploadPart(f, agent, clip.id, 1, part1);
  await waitFor(async () => (await clipsOf(video.id))[0].parts[1].fileId, 'file_id saqlandi');
  const ready = await f.playback.play(f.club.id, game.id, clip.id, 1);
  assert.equal(ready.state, 'ready');
  assert.equal(ready.sizeBytes, part1.length);
  assert.equal(videoSends().length, 2);

  // Serverdagi nusxa tugagan bo'lsa — Telegramda bor qism ham sayt uchun kompyuterdan qayta olinadi
  f.media.dropClips([clip.id]);
  assert.equal((await f.playback.play(f.club.id, game.id, clip.id, 1)).state, 'preparing');
  assert.deepEqual((await f.cameras.agentState(agent)).payload.jobs, [{ clipId: clip.id, part: 1 }]);
  await uploadPart(f, agent, clip.id, 1, part1);
  assert.equal((await f.playback.play(f.club.id, game.id, clip.id, 1)).state, 'ready');
  await f.bot.idle();
  assert.equal(videoSends().length, 2, 'botga qayta yuborilmadi');
});

test("kompyuterda o'chgan, Telegramda bor qism: botda yuboriladi, saytda kutib qolmasdan «saqlanmagan»", { timeout: 20000 }, async () => {
  const f = await fixture();
  const { agent } = await connectAgent(f, [f.tables[0].id]);
  const { game, video, clip } = await finishedGame(f, agent, [
    { startSec: 0, durationSec: 60, sizeBytes: 2 * MB },
    { startSec: 60, durationSec: 60, sizeBytes: 2 * MB },
  ]);
  await database.query(
    `UPDATE session_video_clips
        SET parts = jsonb_set(jsonb_set(parts, '{0,fileId}', '"FILE_X"'), '{0,kind}', '"video"')
      WHERE id = $1`,
    [clip.id],
  );
  const lost = { agentVersion: '1.5.0-test', clips: [{ id: clip.id, state: 'failed', recordedSeconds: 0, sizeBytes: 0, error: 'data_lost' }] };
  await f.cameras.agentReport(agent, lost, null);
  let [row] = await clipsOf(video.id);
  assert.equal(row.state, 'recorded');
  assert.equal(row.error, 'data_lost');
  assert.equal(row.parts[0].fileId, 'FILE_X');
  assert.equal(row.parts[1].lost, true);
  // Takroriy hisobot — o'zgarish yo'q
  const updatedAt = row.updatedAt.getTime();
  await f.cameras.agentReport(agent, lost, null);
  [row] = await clipsOf(video.id);
  assert.equal(row.updatedAt.getTime(), updatedAt);

  const [summary] = await f.cameras.sessionVideos(f.club.id, [game.id]);
  assert.deepEqual(summary.clips[0].partList.map((p) => p.available), [false, false]);
  assert.deepEqual(await f.playback.play(f.club.id, game.id, clip.id, 0), { state: 'unavailable', reason: 'lost' });
  assert.deepEqual(await f.playback.play(f.club.id, game.id, clip.id, 1), { state: 'unavailable', reason: 'lost' });
  assert.deepEqual((await f.cameras.agentState(agent)).payload.jobs, []);

  // Bot: Telegramdagi qism file_id bilan yuboriladi
  await webhook(f, message(901, video.code));
  await webhook(f, press(901, `p:${video.code}:${clip.id}:0`));
  await f.bot.idle();
  const stored = await waitFor(() => sent(f, 901).find((c) => c.method === 'sendVideo'), 'file_id bilan');
  assert.equal(stored.payload.video, 'FILE_X');

  // O'yin hali davom etayotgan stol — «yozilmoqda»
  const live = await f.sessions.start(f.club.id, f.user, { tableId: f.tables[0].id });
  await f.cameras.onSessionChanged(f.club.id, live.id);
  const [liveClip] = await clipsOf((await videoOf(live.id)).id);
  assert.deepEqual(await f.playback.play(f.club.id, live.id, liveClip.id, 0), { state: 'unavailable', reason: 'recording' });
});
