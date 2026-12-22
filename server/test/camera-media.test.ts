import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, test } from 'node:test';
import { CameraMediaService, DEMAND_TTL_MS, MEDIA_LINK_TTL_MS } from '../src/modules/cameras/camera-media.service';
import {
  DEFAULT_WEB_CACHE_HOURS,
  DEFAULT_WEB_CACHE_MB,
  replayMaxPartBytes,
  replayUploadDir,
  replayWebCacheBytes,
  replayWebCacheMs,
} from '../src/modules/cameras/replay-bot.config';

/**
 * Saytdagi pleyer keshi: saqlash va muddat, hajm chegarasi, qayta ishga tushganda tiklanish,
 * «kerak» so'rovlari va imzoli havola (soxtalashtirib bo'lmaydi, muddati o'tadi).
 */

const MB = 1024 * 1024;
const HOUR = 60 * 60 * 1000;
const dirs: string[] = [];
after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

function setup(env: Record<string, string> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-media-'));
  dirs.push(dir);
  const values: Record<string, string> = { REPLAY_UPLOAD_DIR: dir, JWT_SECRET: 'j'.repeat(48), ...env };
  const config = { get: (key: string) => values[key] };
  const create = (now?: () => number) => {
    const media = new CameraMediaService(config as never);
    if (now) media.now = now;
    media.onModuleInit();
    return media;
  };
  return { dir, create };
}

let seq = 0;
function upload(dir: string, size: number): string {
  const file = path.join(dir, `${(seq += 1)}.part`);
  fs.writeFileSync(file, Buffer.alloc(size, seq % 250));
  return file;
}

const setLimit = (media: CameraMediaService, bytes: number) => Object.assign(media, { maxBytes: bytes });

test('sozlama: muddat va hajm standartlari, chegaralar, papka', () => {
  const get = (values: Record<string, string>) => (key: string) => values[key];
  assert.equal(replayWebCacheMs(get({})), DEFAULT_WEB_CACHE_HOURS * HOUR);
  assert.equal(replayWebCacheMs(get({ REPLAY_WEB_CACHE_HOURS: '' })), DEFAULT_WEB_CACHE_HOURS * HOUR);
  assert.equal(replayWebCacheMs(get({ REPLAY_WEB_CACHE_HOURS: '0.5' })), DEFAULT_WEB_CACHE_HOURS * HOUR);
  assert.equal(replayWebCacheMs(get({ REPLAY_WEB_CACHE_HOURS: '12' })), 12 * HOUR);
  assert.equal(replayWebCacheMs(get({ REPLAY_WEB_CACHE_HOURS: '500' })), 72 * HOUR);
  assert.equal(replayWebCacheBytes(get({})), DEFAULT_WEB_CACHE_MB * MB);
  assert.equal(replayWebCacheBytes(get({ REPLAY_WEB_CACHE_MB: '10' })), DEFAULT_WEB_CACHE_MB * MB);
  assert.equal(replayWebCacheBytes(get({ REPLAY_WEB_CACHE_MB: '4096' })), 4096 * MB);
  assert.equal(replayUploadDir(get({ REPLAY_UPLOAD_DIR: 'rel/dir' })), path.resolve('rel/dir'));
  // ConfigService Joi.number() kalitlarini SON qilib beradi (satr emas) — yiqilmasligi kerak
  const numeric = (values: Record<string, number>) => (key: string) => values[key] as unknown as string | undefined;
  assert.equal(replayWebCacheMs(numeric({ REPLAY_WEB_CACHE_HOURS: 12 })), 12 * HOUR);
  assert.equal(replayWebCacheBytes(numeric({ REPLAY_WEB_CACHE_MB: 2048 })), 2048 * MB);
  assert.equal(replayMaxPartBytes(numeric({ REPLAY_MAX_PART_MB: 5 })), 5 * MB);
  assert.equal(replayUploadDir(get({})), path.join(os.tmpdir(), 'billiardclub-replay-uploads'));
});

test("kesh: saqlanadi, muddati o'tgach o'chadi, fayl yo'qolsa — yo'q", () => {
  const { dir, create } = setup({ REPLAY_WEB_CACHE_HOURS: '2' });
  let now = Date.now();
  const media = create(() => now);
  assert.equal(media.dir, path.join(dir, 'web'));

  const temp = upload(dir, 1000);
  const entry = media.store({ clubId: 3, clipId: 10, part: 1, durationSec: 59.5, width: 640, height: 360 }, temp);
  assert.ok(entry);
  assert.equal(fs.existsSync(temp), false, "vaqtinchalik fayl keshga ko'chdi");
  assert.equal(path.basename(entry.file), '3_10_1.mp4');
  assert.equal(entry.sizeBytes, 1000);
  assert.equal(media.get(10, 1)?.durationSec, 59.5);
  assert.equal(media.get(10, 0), null);

  // Shu qism qayta yuklansa — nusxa almashadi
  const again = media.store({ clubId: 3, clipId: 10, part: 1 }, upload(dir, 1200));
  assert.equal(again?.sizeBytes, 1200);
  assert.equal(media.usedBytes(), 1200);

  now += 2 * HOUR;
  assert.equal(media.get(10, 1), null);
  assert.equal(fs.existsSync(entry.file), false);

  const lost = media.store({ clubId: 3, clipId: 11, part: 0 }, upload(dir, 10));
  assert.ok(lost);
  fs.rmSync(lost.file);
  assert.equal(media.get(11, 0), null);
  // Ko'chirib bo'lmasa (fayl yo'q) — null, chaqiruvchi o'zi hal qiladi
  assert.equal(media.store({ clubId: 3, clipId: 12, part: 0 }, path.join(dir, 'yoq.part')), null);
});

test("hajm chegarasi: eng uzoq ishlatilmagani o'chadi, yangisi saqlanadi", () => {
  const { dir, create } = setup();
  let now = Date.now();
  const media = create(() => now);
  setLimit(media, 2500);
  const a = media.store({ clubId: 1, clipId: 1, part: 0 }, upload(dir, 1000))!;
  const b = media.store({ clubId: 1, clipId: 2, part: 0 }, upload(dir, 1000))!;
  now += 11 * 60_000;
  // A ko'rildi (havola bo'yicha) — B eng uzoq ishlatilmagan
  assert.ok(media.resolve(media.sign(a).token));
  now += 60_000;
  const c = media.store({ clubId: 1, clipId: 3, part: 0 }, upload(dir, 1000))!;
  assert.ok(media.get(1, 0) && media.get(3, 0));
  assert.equal(media.get(2, 0), null);
  assert.equal(fs.existsSync(b.file), false);
  assert.ok(fs.existsSync(a.file) && fs.existsSync(c.file));
  assert.equal(media.usedBytes(), 2000);
});

test("qayta ishga tushish: nusxalar tiklanadi, eskirgani va begona fayllar o'chadi", () => {
  const { dir, create } = setup({ REPLAY_WEB_CACHE_HOURS: '6' });
  const first = create();
  const kept = first.store({ clubId: 5, clipId: 50, part: 2 }, upload(dir, 700))!;
  const old = first.store({ clubId: 5, clipId: 51, part: 0 }, upload(dir, 300))!;
  const stale = new Date(Date.now() - 7 * HOUR);
  fs.utimesSync(old.file, stale, stale);
  fs.writeFileSync(path.join(first.dir, 'begona.txt'), 'x');

  const second = create();
  assert.equal(second.get(50, 2)?.sizeBytes, 700);
  assert.equal(second.get(50, 2)?.clubId, 5);
  assert.equal(second.get(51, 0), null);
  assert.equal(fs.existsSync(old.file), false);
  assert.equal(fs.existsSync(path.join(first.dir, 'begona.txt')), false);
  // Kalit JWT siridan — oldingi ishga tushishdagi havola ham ishlaydi
  assert.ok(second.resolve(first.sign(kept).token));
});

test("«kerak» so'rovlari: yangilanadi, muddati o'tadi, keshdagisi yozuvchiga berilmaydi", () => {
  const { dir, create } = setup();
  let now = Date.now();
  const media = create(() => now);
  assert.equal(media.want(7, 70, 0), true);
  now += 1000;
  assert.equal(media.want(7, 71, 3), true);
  assert.equal(media.want(7, 70, 0), false, "takroriy so'rov — faqat yangilanadi");
  assert.equal(media.want(8, 80, 0), true);
  assert.deepEqual(media.wantedFor(7), [{ clipId: 70, part: 0 }, { clipId: 71, part: 3 }]);
  assert.equal(media.isWanted(7, 70, 0), true);
  assert.equal(media.isWanted(8, 70, 0), false, 'boshqa klub');

  media.store({ clubId: 7, clipId: 71, part: 3 }, upload(dir, 10));
  assert.deepEqual(media.wantedFor(7), [{ clipId: 70, part: 0 }]);

  now += DEMAND_TTL_MS - 500;
  assert.equal(media.isWanted(7, 70, 0), true, 'oxirgi murojaatdan beri hisoblanadi');
  now += 1000;
  assert.equal(media.isWanted(7, 70, 0), false);
  assert.deepEqual(media.wantedFor(7), []);
  assert.equal(media.want(7, 70, 0), true, "muddati o'tgani — yangi so'rov");
  media.release(70, 0);
  assert.equal(media.isWanted(7, 70, 0), false);

  media.want(7, 72, 0);
  media.dropClips([72]);
  assert.equal(media.isWanted(7, 72, 0), false);
});

test("imzoli havola: soxtalashtirib bo'lmaydi, muddati o'tadi, o'chirilgan qism ochilmaydi", () => {
  const { dir, create } = setup({ REPLAY_WEB_CACHE_HOURS: '6' });
  let now = Date.now();
  const media = create(() => now);
  const entry = media.store({ clubId: 9, clipId: 90, part: 4 }, upload(dir, 100))!;
  const { token, expiresAt } = media.sign(entry);
  assert.match(token, /^9-90-4-\d{10}-[0-9a-f]{32}$/);
  assert.ok(Math.abs(new Date(expiresAt).getTime() - (now + MEDIA_LINK_TTL_MS)) < 1000);
  assert.deepEqual(media.verify(token), { clubId: 9, clipId: 90, part: 4 });
  assert.equal(media.resolve(token)?.file, entry.file);

  const [clubId, clipId, part, exp, sig] = token.split('-');
  const flip = sig.slice(0, -1) + (sig.endsWith('a') ? 'b' : 'a');
  for (const bad of [
    `${clubId}-${clipId}-${part}-${exp}-${flip}`,
    `${clubId}-${clipId}-3-${exp}-${sig}`,
    `8-${clipId}-${part}-${exp}-${sig}`,
    `${clubId}-${clipId}-${part}-${Number(exp) + 60}-${sig}`,
    `${token}0`,
    '',
    undefined,
  ]) {
    assert.equal(media.verify(bad), null, String(bad));
  }

  // Boshqa sir bilan imzolangan havola qabul qilinmaydi
  const foreign = setup({ JWT_SECRET: 'k'.repeat(48) }).create();
  assert.equal(foreign.verify(token), null);

  // Kesh nusxasi havoladan oldin tugasa — havola ham shu bilan tugaydi
  now += 5 * HOUR;
  const late = media.sign(entry);
  assert.ok(new Date(late.expiresAt).getTime() <= entry.storedAt + 6 * HOUR);
  now = new Date(expiresAt).getTime() + 1;
  assert.equal(media.verify(token), null, "muddati o'tgan");

  // O'chirildi — havola ishlamaydi
  media.dropClips([90]);
  assert.equal(media.resolve(late.token), null);
  assert.equal(fs.existsSync(entry.file), false);
});
