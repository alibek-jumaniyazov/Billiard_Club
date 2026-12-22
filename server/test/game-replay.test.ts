import assert from 'node:assert/strict';
import { promises as fsp } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { sanitizeParts, summarizeVideo } from '../src/modules/cameras/cameras.service';
import { mediaOf, ReplayBotApi } from '../src/modules/cameras/replay-bot.api';
import { replayBotConfig, replayDeepLink, replayMaxPartBytes } from '../src/modules/cameras/replay-bot.config';
import { partRefs } from '../src/modules/cameras/replay-bot.service';
import { menuAction, parseCallback, partButton, partCallback, renderCard } from '../src/modules/cameras/replay-bot.texts';
import {
  extractReplayCode,
  formatReplayCode,
  generateReplayCode,
  normalizeReplayCode,
  REPLAY_CODE_ALPHABET,
} from '../src/modules/cameras/replay-code';
import type { SessionVideoClip } from '../src/entities/session-video-clip.entity';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { configuration: setupConfig, webhookUrl: setupWebhookUrl } = require('../scripts/setup-replay-telegram.cjs');

const MB = 1024 * 1024;

test("o'yin kodi: Crockford alifbosi, adashtiriladigan harflar tuzatiladi", () => {
  assert.equal(REPLAY_CODE_ALPHABET.length, 32);
  for (const ch of 'ILOU') assert.ok(!REPLAY_CODE_ALPHABET.includes(ch));
  for (let i = 0; i < 200; i += 1) assert.match(generateReplayCode(), /^[0-9A-HJKMNP-TV-Z]{8}$/);
  assert.equal(generateReplayCode(() => Buffer.from([0, 31, 32, 255, 1, 2, 3, 4])), '0Z0Z1234');

  assert.equal(normalizeReplayCode('k7m2-q9xp'), 'K7M2Q9XP');
  assert.equal(normalizeReplayCode(' K7M2 Q9XP '), 'K7M2Q9XP');
  assert.equal(normalizeReplayCode('OIL0-0000'), '0110' + '0000');
  assert.equal(normalizeReplayCode('K7M2-Q9XU'), null, 'U alifboda yo‘q');
  assert.equal(normalizeReplayCode('K7M2Q9X'), null);
  assert.equal(formatReplayCode('K7M2Q9XP'), 'K7M2-Q9XP');

  assert.equal(extractReplayCode('K7M2-Q9XP'), 'K7M2Q9XP');
  assert.equal(extractReplayCode('Kod: k7m2q9xp'), 'K7M2Q9XP');
  assert.equal(extractReplayCode('код K7M2 Q9XP'), 'K7M2Q9XP');
  // Oddiy suhbat matni kod deb o'qilmaydi (urinishlar hisobi oshmasin)
  assert.equal(extractReplayCode('hello world'), null);
  assert.equal(extractReplayCode('salom qanday ishlaydi'), null);
  assert.equal(extractReplayCode('K7M2-Q9XP iltimos'), null);
});

test("qismlar ro'yxati tekshiruvi va video holati", () => {
  assert.deepEqual(sanitizeParts([{ startSec: 0, durationSec: 60, sizeBytes: 10 }], 45 * MB), [
    { startSec: 0, durationSec: 60, sizeBytes: 10, fileId: null, kind: null },
  ]);
  assert.equal(sanitizeParts([], 45 * MB), null);
  assert.equal(sanitizeParts(undefined, 45 * MB), null);
  assert.equal(sanitizeParts([{ startSec: 0, durationSec: 60, sizeBytes: 46 * MB }], 45 * MB), null, 'chegaradan katta');
  assert.equal(
    sanitizeParts([{ startSec: 0, durationSec: 60, sizeBytes: 1 }, { startSec: 30, durationSec: 60, sizeBytes: 1 }], 45 * MB),
    null,
    'qoplanish',
  );

  const now = Date.now();
  const open = { endedAt: null, expiresAt: null };
  const closed = { endedAt: new Date(now - 1000), expiresAt: new Date(now + 86400000) };
  assert.equal(summarizeVideo(open, [{ state: 'recording' }]), 'recording');
  assert.equal(summarizeVideo(closed, [{ state: 'recording' }]), 'processing');
  assert.equal(summarizeVideo(closed, [{ state: 'recorded' }, { state: 'missing' }]), 'ready');
  assert.equal(summarizeVideo(closed, [{ state: 'missing' }]), 'unavailable');
  assert.equal(summarizeVideo({ ...closed, expiresAt: new Date(now - 1) }, [{ state: 'recorded' }]), 'expired');
  assert.equal(summarizeVideo(closed, []), 'unavailable');
});

test('qism tugmalari va izohlar: vaqt, stol, tartib', () => {
  const start = new Date('2026-12-22T13:05:00Z'); // Toshkent 18:05
  const clips = [
    { id: 9, state: 'recorded', startedAt: new Date(start.getTime() + 3600_000), tableName: 'Stol 2', parts: [{ startSec: 0, durationSec: 600, sizeBytes: 1 }] },
    { id: 7, state: 'recorded', startedAt: start, tableName: 'Stol 1', parts: [
      { startSec: 0, durationSec: 1320, sizeBytes: 1 },
      { startSec: 1320, durationSec: 600, sizeBytes: 1 },
    ] },
    { id: 8, state: 'missing', startedAt: start, tableName: 'Stol 3', parts: [] },
  ] as unknown as SessionVideoClip[];
  const refs = partRefs(clips);
  assert.deepEqual(refs.map((r) => [r.clipId, r.part, r.index, r.total]), [[7, 0, 1, 3], [7, 1, 2, 3], [9, 0, 3, 3]]);
  assert.equal(partButton('uz', 'Asia/Tashkent', refs[0], true), '▶️ Stol 1 · 1-qism · 18:05–18:27');
  assert.equal(partButton('ru', 'Asia/Tashkent', refs[1], false), '▶️ Часть 2 · 18:27–18:37');
  assert.ok(Buffer.byteLength(partCallback('K7M2Q9XP', 2147483647, 199)) <= 64);
  assert.deepEqual(parseCallback('p:K7M2Q9XP:7:1'), { kind: 'part', code: 'K7M2Q9XP', clipId: 7, part: 1 });
  assert.deepEqual(parseCallback('a:K7M2Q9XP'), { kind: 'all', code: 'K7M2Q9XP' });
  assert.deepEqual(parseCallback('l:ru'), { kind: 'lang', lang: 'ru' });
  assert.equal(parseCallback('p:K7M2Q9XU:7:1'), null);
  assert.equal(parseCallback({}), null);
  assert.equal(menuAction('🎬 Получить видео'), 'get');
  assert.equal(menuAction('❓ Yordam'), 'help');
});

test("o'yin kartochkasi: HTML xavfsiz, summa va davomiylik faqat tugagan o'yinda", () => {
  const cardHtml = renderCard('uz', {
    clubName: 'Prime <b>Club</b>',
    timezone: 'Asia/Tashkent',
    currencySymbol: "so'm",
    code: 'K7M2Q9XP',
    tables: ['Stol 1', 'VIP'],
    startedAt: new Date('2026-12-22T13:05:00Z'),
    endedAt: new Date('2026-12-22T14:17:00Z'),
    durationSeconds: 72 * 60,
    totalAmount: 72000,
    state: 'ready',
    partsTotal: 3,
    videoSeconds: 72 * 60,
  });
  // Summa va davomiylikda bo'linmaydigan bo'shliq (NBSP) — solishtirish uchun oddiyga
  const card = cardHtml.replace(/\u00a0/g, ' ');
  assert.ok(card.includes('Prime &lt;b&gt;Club&lt;/b&gt;'));
  assert.ok(card.includes('Stol 1 → VIP'));
  assert.ok(card.includes('22.12.2026 · 18:05–19:17'));
  assert.ok(card.includes('1 soat 12 daq'));
  assert.ok(card.includes('72 000'));
  assert.ok(card.includes('<code>K7M2-Q9XP</code>'));
  assert.ok(card.includes('3 qism'));

  const live = renderCard('ru', {
    clubName: 'X', timezone: 'Asia/Tashkent', currencySymbol: '', code: 'K7M2Q9XP', tables: [],
    startedAt: new Date(), endedAt: null, durationSeconds: null, totalAmount: null, state: 'recording', partsTotal: 0, videoSeconds: 0,
  });
  assert.ok(live.includes('идёт'));
  assert.ok(!live.includes('Итого'));
});

test('bot sozlamasi: token/nom/sir tekshiruvi, qism chegarasi, chuqur havola', () => {
  const env: Record<string, string> = {
    REPLAY_TELEGRAM_BOT_TOKEN: '123456:abcdefghijklmnopqrstuvwxyz',
    REPLAY_TELEGRAM_BOT_USERNAME: '@PrimeReplayBot',
    REPLAY_TELEGRAM_WEBHOOK_SECRET: 'x'.repeat(40),
  };
  const get = (key: string) => env[key];
  assert.deepEqual(replayBotConfig(get), {
    token: env.REPLAY_TELEGRAM_BOT_TOKEN,
    username: 'PrimeReplayBot',
    secret: env.REPLAY_TELEGRAM_WEBHOOK_SECRET,
    apiBase: 'https://api.telegram.org',
  });
  assert.equal(replayBotConfig((key) => (key === 'REPLAY_TELEGRAM_WEBHOOK_SECRET' ? 'short' : env[key])), null);
  assert.equal(replayMaxPartBytes(get), 45 * MB);
  env.REPLAY_MAX_PART_MB = '200';
  assert.equal(replayMaxPartBytes(get), 49 * MB, 'rasmiy API 50 MB dan oshmaydi');
  env.REPLAY_TELEGRAM_API_BASE = 'http://127.0.0.1:8081/';
  assert.equal(replayMaxPartBytes(get), 200 * MB, "o'z Bot API serverida katta qism");
  assert.equal(replayBotConfig(get)?.apiBase, 'http://127.0.0.1:8081');
  assert.equal(replayDeepLink('PrimeReplayBot', 'K7M2Q9XP'), 'https://t.me/PrimeReplayBot?start=K7M2Q9XP');

  assert.equal(setupWebhookUrl('https://billiardclub.uz'), 'https://billiardclub.uz/api/public/replay-telegram/webhook');
  assert.throws(() => setupWebhookUrl('http://localhost:3000'));
  assert.throws(() => setupConfig({}), /REPLAY_TELEGRAM_BOT_TOKEN/);
});

test('Telegram mijozi: multipart video (oqimli), xato turlari, file_id', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'replay-api-'));
  const file = path.join(dir, 'part.mp4');
  await fsp.writeFile(file, Buffer.alloc(1024, 1));
  const calls: Array<{ url: string; body: unknown }> = [];
  let mode: 'ok' | 'blocked' | 'bad' = 'ok';
  const api = new ReplayBotApi('1:TOKEN', 'https://api.telegram.org', async (url, init) => {
    calls.push({ url: String(url), body: init?.body });
    if (mode === 'blocked') return new Response(JSON.stringify({ ok: false, description: 'Forbidden: bot was blocked by the user' }), { status: 403 });
    if (mode === 'bad') return new Response(JSON.stringify({ ok: false, description: 'Bad Request: wrong file' }), { status: 400 });
    return new Response(JSON.stringify({ ok: true, result: { message_id: 1, video: { file_id: 'F1' } } }), { status: 200 });
  }, async () => undefined);

  const ok = await api.upload('42', file, { caption: 'c', durationSec: 61.4, width: 640, height: 360 });
  assert.equal(ok.ok, true);
  assert.deepEqual(mediaOf(ok.result), { fileId: 'F1', kind: 'video' });
  const form = calls[0].body as FormData;
  assert.ok(calls[0].url.endsWith('/bot1:TOKEN/sendVideo'));
  assert.equal(form.get('chat_id'), '42');
  assert.equal(form.get('duration'), '61');
  assert.equal(form.get('supports_streaming'), 'true');
  assert.equal((form.get('video') as Blob).size, 1024);

  const doc = await api.upload('42', file, { caption: 'c' }, true);
  assert.equal(doc.ok, true);
  assert.ok(calls[1].url.endsWith('/sendDocument'));
  assert.ok((calls[1].body as FormData).get('document'));

  mode = 'blocked';
  const blocked = await api.sendMessage('42', 'x');
  assert.equal(blocked.blocked, true);
  assert.equal(calls.length, 3, 'bloklangan chatga qayta urinilmaydi');
  mode = 'bad';
  const bad = await api.sendStored('42', 'video', 'F1', { caption: 'c' });
  assert.equal(bad.permanent, true);
  assert.equal(bad.blocked, false);
  assert.deepEqual(mediaOf({ message_id: 1, document: { file_id: 'D' } }), { fileId: 'D', kind: 'document' });
  await fsp.rm(dir, { recursive: true, force: true });
});
