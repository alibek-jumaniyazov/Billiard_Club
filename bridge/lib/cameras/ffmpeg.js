'use strict';

/**
 * FFMPEG — kamera oqimini yozish, kesish va tekshirish uchun yagona vosita.
 *
 * Qayerdan topiladi (birinchi topilgani):
 *   1) BILLIARDCLUB_FFMPEG muhit o'zgaruvchisi (to'liq yo'l);
 *   2) dastur ichidagi nusxa: <resources>/ffmpeg/ffmpeg(.exe) — o'rnatgich bilan keladi;
 *   3) PATH, WinGet (Gyan.FFmpeg — foydalanuvchi va butun kompyuter uchun o'rnatilgani),
 *      C:\ffmpeg\bin, Program Files\ffmpeg\bin.
 *
 * Yozish `-c:v copy` bilan: kamera siqqan tasvir qayta siqilmaydi — protsessor deyarli
 * band bo'lmaydi (8 kamera ham oddiy kassa kompyuterida yengil ishlaydi).
 *
 * OVOZ: kamera mikrofoni (G.711/G.726/AAC...) yozishda YAGONA formatga o'tkaziladi —
 * AAC-LC, 48 kHz, mono (AUDIO_ENCODE). Sabablari: G.711 ni MPEG-TS saqlay olmaydi, MP4 ga
 * ham sig'maydi; bir xil format bo'laklarni bir-biriga ulashni (concat) kafolatlaydi
 * (kamerada sozlama o'zgarsa ham); Telegram, brauzer va telefon AAC ni to'g'ridan-to'g'ri
 * o'ynaydi. Ovozni siqish protsessorga deyarli yuk emas (bitta kamera ~0.5%).
 */

/** Kamera ovozi uchun yagona format (yozuvchi va «ovozsiz bo'lak» o'rnini to'ldirish uchun) */
const AUDIO_RATE = 48000;
const AUDIO_KBPS = 48;
const AUDIO_ENCODE = ['-c:a', 'aac', '-b:a', `${AUDIO_KBPS}k`, '-ar', String(AUDIO_RATE), '-ac', '1'];

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { inputArgs, explainError, cleanError } = require('./camera-url');

function findFfmpeg({ env = process.env, resourcesPath = null, platform = process.platform } = {}) {
  const exe = platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const probe = platform === 'win32' ? 'ffprobe.exe' : 'ffprobe';
  const candidates = [];
  if (env.BILLIARDCLUB_FFMPEG) candidates.push(env.BILLIARDCLUB_FFMPEG);
  if (resourcesPath) candidates.push(path.join(resourcesPath, 'ffmpeg', exe));
  for (const dir of String(env.PATH || env.Path || '').split(path.delimiter)) {
    if (dir) candidates.push(path.join(dir.replace(/^"|"$/g, ''), exe));
  }
  if (platform === 'win32') {
    // WinGet: foydalanuvchi uchun (LOCALAPPDATA) va butun kompyuter uchun (Program Files)
    // o'rnatilgan paketlar. PATH ni Windows yangilasa ham ishlab turgan dastur eski PATH ni
    // ko'radi — shuning uchun papkalarning o'zi tekshiriladi (dasturni qayta ochish shart emas).
    const wingetRoots = [];
    if (env.LOCALAPPDATA) wingetRoots.push(path.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet'));
    for (const base of [env.ProgramFiles, env['ProgramFiles(x86)']]) {
      if (base) wingetRoots.push(path.join(base, 'WinGet'));
    }
    for (const root of wingetRoots) {
      candidates.push(path.join(root, 'Links', exe));
      const packages = path.join(root, 'Packages');
      let names = [];
      try {
        names = fs.readdirSync(packages).filter((name) => /ffmpeg/i.test(name));
      } catch {
        /* WinGet yo'q */
      }
      for (const pkg of names) {
        try {
          for (const sub of fs.readdirSync(path.join(packages, pkg))) {
            candidates.push(path.join(packages, pkg, sub, 'bin', exe));
          }
        } catch {
          /* papka emas — keyingisi */
        }
      }
    }
    for (const base of [env.ProgramFiles, env['ProgramFiles(x86)'], 'C:\\']) {
      if (base) candidates.push(path.join(base, 'ffmpeg', 'bin', exe));
    }
  } else {
    candidates.push('/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/opt/homebrew/bin/ffmpeg');
  }
  for (const candidate of candidates) {
    try {
      if (!fs.statSync(candidate).isFile()) continue;
      const ffprobe = path.join(path.dirname(candidate), probe);
      return { ffmpeg: candidate, ffprobe: fs.existsSync(ffprobe) ? ffprobe : null };
    } catch {
      /* keyingisi */
    }
  }
  return null;
}

/**
 * Jarayonni ishga tushirib natijasini kutadi. stderr ning oxirgi qismi saqlanadi
 * (xato sababini ko'rsatish uchun), stdout kerak bo'lsa bufer qilinadi.
 */
function run(binary, args, { timeoutMs = 60_000, stdout = false, maxStdout = 8 * 1024 * 1024 } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(binary, args, { windowsHide: true, stdio: ['ignore', stdout ? 'pipe' : 'ignore', 'pipe'] });
    } catch (err) {
      resolve({ code: -1, stderr: err instanceof Error ? err.message : String(err), stdout: Buffer.alloc(0) });
      return;
    }
    const out = [];
    let outSize = 0;
    let err = '';
    let settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stderr: err, stdout: Buffer.concat(out) });
    };
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* allaqachon tugagan */
      }
      err += '\nOperation timed out';
      finish(-2);
    }, timeoutMs);
    if (stdout && child.stdout) {
      child.stdout.on('data', (chunk) => {
        outSize += chunk.length;
        if (outSize <= maxStdout) out.push(chunk);
      });
    }
    child.stderr.on('data', (chunk) => {
      err = (err + chunk.toString('utf8')).slice(-8000);
    });
    child.on('error', (e) => {
      err += `\n${e.message}`;
      finish(-1);
    });
    child.on('close', (code) => finish(code ?? -1));
  });
}

async function ffmpegVersion(ffmpegPath) {
  const res = await run(ffmpegPath, ['-hide_banner', '-version'], { timeoutMs: 8000, stdout: true });
  const line = res.stdout.toString('utf8').split(/\r?\n/)[0] || '';
  const m = /ffmpeg version (\S+)/i.exec(line);
  return res.code === 0 && m ? m[1].slice(0, 60) : null;
}

/** "Stream #0:0: Video: h264 (Main), yuv420p(...), 1920x1080 ..." -> { codec, width, height } */
function parseStreamInfo(text) {
  const m = /Stream #\d+:\d+[^:]*: Video: (\w+)[^\n]*?, (\d{2,5})x(\d{2,5})/.exec(String(text ?? ''));
  if (!m) return null;
  return { codec: m[1].toLowerCase(), width: Number(m[2]), height: Number(m[3]) };
}

/**
 * ffmpeg chiqargan KIRISH oqimlari (chiqish oqimlari — «Output #0» — hisobga olinmaydi):
 *   Input #0, rtsp, from 'rtsp://...':
 *     Stream #0:0: Video: h264 (Main), yuvj420p(pc), 1920x1080, 25 fps
 *     Stream #0:1: Audio: pcm_mulaw, 8000 Hz, mono, s16, 64 kb/s
 * -> { video: {codec,width,height}|null, audio: {codec,sampleRate,channels}|null }.
 * Kirish ro'yxati hali to'liq chiqmagan bo'lsa (yoki ulanib bo'lmagan bo'lsa) — null.
 * `complete` — ffmpeg allaqachon tugagan (matn to'liq): ro'yxat oxirigacha o'qiladi
 * (masalan ovoz dekoderi ochilmay, «Stream mapping» chiqmasdan to'xtagan bo'lsa).
 */
function parseInputStreams(text, { complete = false } = {}) {
  const all = String(text ?? '');
  const begin = all.search(/^Input #0\b/m);
  if (begin < 0) return null;
  const rest = all.slice(begin);
  // Ro'yxat tugaganini bildiradigan qator: undan keyin chiqish (Output) qismi boshlanadi
  const marker = rest.search(/^(?:Stream mapping:|Output #\d|Press \[q\])/m);
  if (marker < 0 && !complete) return null;
  const section = marker < 0 ? rest : rest.slice(0, marker);
  if (!/Stream #\d+:\d+/.test(section)) return null;
  const audioLine = /Stream #\d+:\d+[^:\n]*: Audio: ([^\n]*)/.exec(section);
  let audio = null;
  if (audioLine) {
    const fields = audioLine[1].split(',').map((s) => s.trim());
    const codec = (/^(\w+)/.exec(fields[0])?.[1] ?? '').toLowerCase();
    const rate = fields.map((f) => /^(\d{3,6}) Hz$/.exec(f)).find(Boolean);
    const layout = fields.find((f) => /^(mono|stereo|\d+ channels?|[\d.]+(?:\(\w+\))?)$/.test(f)) ?? '';
    const channels = layout === 'mono' ? 1 : layout === 'stereo' ? 2 : Number(/^(\d+)/.exec(layout)?.[1]) || null;
    if (codec) audio = { codec, sampleRate: rate ? Number(rate[1]) : null, channels };
  }
  return { video: parseStreamInfo(section), audio };
}

/** ffmpeg kodek nomi -> odamga tushunarli: pcm_mulaw -> «G.711μ», aac -> «AAC» */
function audioCodecLabel(codec) {
  const c = String(codec ?? '').toLowerCase();
  if (!c) return '';
  if (c === 'pcm_mulaw') return 'G.711μ';
  if (c === 'pcm_alaw') return 'G.711A';
  if (c.startsWith('adpcm_g726')) return 'G.726';
  if (c === 'g722' || c === 'adpcm_g722') return 'G.722';
  if (c === 'g723_1') return 'G.723';
  if (c === 'g729') return 'G.729';
  if (c === 'aac') return 'AAC';
  if (c === 'opus') return 'Opus';
  if (c === 'mp2' || c === 'mp3') return c.toUpperCase();
  if (c.startsWith('pcm_')) return 'PCM';
  return c.toUpperCase().slice(0, 12);
}

/**
 * Kamerani tekshirish: bitta kadr (JPEG) oladi — ulanish, login/parol va manzil
 * to'g'riligini ko'rsatadi. Parol logga tushmaydi.
 */
async function snapshot(tools, camera, password, { timeoutMs = 15_000, ffmpegMajor = 7 } = {}) {
  if (!tools?.ffmpeg) return { ok: false, error: 'FFmpeg topilmadi' };
  const args = [
    '-hide_banner', '-loglevel', 'info', '-nostats',
    ...inputArgs(camera, password, { ffmpegMajor }),
    '-frames:v', '1',
    '-vf', 'scale=640:-2',
    '-q:v', '5',
    '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1',
  ];
  const res = await run(tools.ffmpeg, args, { timeoutMs, stdout: true, maxStdout: 4 * 1024 * 1024 });
  const info = parseStreamInfo(res.stderr);
  // Ovoz: kamera oqimida ovoz yo'lagi bormi (kodek nomi) — sozlashda ko'rsatiladi
  const audio = parseInputStreams(res.stderr, { complete: true })?.audio?.codec ?? null;
  if (res.code !== 0 || res.stdout.length < 100) {
    return { ok: false, error: explainError(res.stderr), detail: cleanError(res.stderr), ...(info ?? {}), audio };
  }
  return { ok: true, jpeg: res.stdout.toString('base64'), ...(info ?? {}), audio };
}

const saneStart = (value) => {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n < 3600 ? n : null;
};

/**
 * Bo'lak fayli haqida: `start` — fayl boshidagi vaqt belgisi (s), `videoStart` — tasvirning
 * birinchi kadri (s), `audio` — ovoz yo'lagi bormi. ffprobe bo'lmasa — ffmpeg ning o'zi
 * so'raladi (`ffmpeg -i`); u ham bo'lmasa `audio: null` (noma'lum).
 */
async function probeSegment(tools, file) {
  if (tools?.ffprobe) {
    const res = await run(
      tools.ffprobe,
      ['-v', 'error', '-show_entries', 'format=start_time:stream=codec_type,start_time', '-of', 'json', file],
      { timeoutMs: 10_000, stdout: true },
    );
    if (res.code === 0) {
      try {
        const data = JSON.parse(res.stdout.toString('utf8'));
        const streams = Array.isArray(data.streams) ? data.streams : [];
        const start = saneStart(data.format?.start_time) ?? 0;
        const video = streams.find((s) => s.codec_type === 'video');
        return { start, videoStart: saneStart(video?.start_time) ?? start, audio: streams.some((s) => s.codec_type === 'audio') };
      } catch {
        /* pastdagi zaxira yo'l */
      }
    }
  }
  if (tools?.ffmpeg) {
    // Chiqish fayli berilmagan — ffmpeg faylni ochib, oqimlarni yozadi va xato bilan chiqadi (kutilgan)
    const res = await run(tools.ffmpeg, ['-hide_banner', '-i', file], { timeoutMs: 10_000 });
    const head = /^Input #0[\s\S]*?(?=^\S|$(?![\s\S]))/m.exec(res.stderr)?.[0] ?? '';
    if (head) {
      const start = saneStart(/start: (-?[\d.]+)/.exec(head)?.[1]) ?? 0;
      return { start, videoStart: start, audio: /Stream #\d+:\d+[^:\n]*: Audio:/.test(head) };
    }
  }
  return { start: 0, videoStart: 0, audio: null };
}

/** Bo'lak faylining boshlang'ich vaqt belgisi (s). Aniqlab bo'lmasa — 0 */
async function probeStart(tools, file) {
  return (await probeSegment(tools, file)).start;
}

/**
 * Fayl ichida `t` (s) dan oldingi (yoki aynan o'sha) eng yaqin KALIT KADR vaqti. Tasvir
 * nusxalanadi va faqat kalit kadrdan boshlana oladi: qism kadrlar guruhi o'rtasidan
 * boshlansa, ffmpeg tasvirni keyingi kalit kadrgacha tashlab yuboradi, ovoz esa qoladi —
 * qism boshida bir necha soniya qora ekran ovoz bilan. ffprobe bo'lmasa — ffmpeg ning
 * o'zi (faqat kalit kadrlar ochiladi, tez). Aniqlab bo'lmasa — null.
 */
async function keyframeAtOrBefore(tools, file, t) {
  const limit = (Math.max(0, t) + 1).toFixed(3);
  const times = [];
  if (tools?.ffprobe) {
    const res = await run(
      tools.ffprobe,
      ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time,flags', '-of', 'csv=p=0', '-read_intervals', `%+${limit}`, file],
      { timeoutMs: 20_000, stdout: true },
    );
    if (res.code === 0) {
      for (const line of res.stdout.toString('utf8').split(/\r?\n/)) {
        const [pts, flags = ''] = line.split(',');
        if (flags.includes('K') && pts !== '' && Number.isFinite(Number(pts))) times.push(Number(pts));
      }
    }
  }
  if (!times.length && tools?.ffmpeg) {
    // -copyts: vaqt fayl ichidagidek (ffprobe bilan bir xil); stderr dumi — t ga eng yaqinlari
    const res = await run(
      tools.ffmpeg,
      ['-hide_banner', '-nostdin', '-copyts', '-skip_frame', 'nokey', '-t', limit, '-i', file, '-map', '0:v:0', '-vf', 'showinfo', '-f', 'null', '-'],
      { timeoutMs: 30_000 },
    );
    for (const m of res.stderr.matchAll(/pts_time:\s*(-?[\d.]+)/g)) times.push(Number(m[1]));
  }
  const before = times.filter((x) => Number.isFinite(x) && x <= t + 0.0005);
  return before.length ? Math.max(...before) : null;
}

/** ffprobe: davomiylik, o'lcham, kodek, ovoz yo'lagi (ffprobe bo'lmasa — null) */
async function probe(tools, file) {
  if (!tools?.ffprobe) return null;
  const res = await run(
    tools.ffprobe,
    ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,width,height,sample_rate,channels:format=duration', '-of', 'json', file],
    { timeoutMs: 20_000, stdout: true },
  );
  if (res.code !== 0) return null;
  try {
    const data = JSON.parse(res.stdout.toString('utf8'));
    const streams = Array.isArray(data.streams) ? data.streams : [];
    const stream = streams.find((s) => s.codec_type === 'video') ?? {};
    const sound = streams.find((s) => s.codec_type === 'audio') ?? null;
    const duration = Number(data.format?.duration);
    return {
      codec: typeof stream.codec_name === 'string' ? stream.codec_name : null,
      width: Number(stream.width) || null,
      height: Number(stream.height) || null,
      durationSec: Number.isFinite(duration) ? duration : null,
      audio: Boolean(sound),
      audioCodec: typeof sound?.codec_name === 'string' ? sound.codec_name : null,
      audioRate: Number(sound?.sample_rate) || null,
      audioChannels: Number(sound?.channels) || null,
    };
  } catch {
    return null;
  }
}

/** ffconcat ro'yxatidagi yo'l: '/' va bitta tirnoq ekranlangan */
const concatPath = (file) => `'${String(file).replace(/\\/g, '/').replace(/'/g, "'\\''")}'`;

/**
 * Ovozsiz bo'lakka JIM ovoz yo'lagi qo'shilgan nusxa (tasvir qayta siqilmaydi). Bitta
 * qismda ovozli va ovozsiz bo'laklar aralashsa (kamera ovozi vaqtincha o'chgan, dastur
 * yangilangan) — hammasi bir xil tuzilishda bo'lishi kerak, aks holda ulashda ovoz
 * butun qismdan yo'qoladi yoki vaqti siljiydi.
 */
async function withSilentAudio(tools, inFile, outFile, { timeoutMs = 2 * 60_000 } = {}) {
  const args = [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-i', inFile,
    '-f', 'lavfi', '-i', `anullsrc=r=${AUDIO_RATE}:cl=mono`,
    '-map', '0:v:0', '-map', '1:a:0',
    '-c:v', 'copy', ...AUDIO_ENCODE,
    '-shortest',
    '-muxdelay', '0', '-muxpreload', '0',
    '-f', 'mpegts', outFile,
  ];
  const res = await run(tools.ffmpeg, args, { timeoutMs });
  return res.code === 0 && fs.existsSync(outFile) && fs.statSync(outFile).size > 0;
}

/**
 * Bo'laklardan [fromMs, toMs] oralig'ini bitta MP4 ga yig'adi (tasvir qayta siqilmaydi).
 * `pieces` — segments.coverage() natijasi + har biriga `tsStart`, `videoStart`, `audio`
 * (probeSegment). Ovoz: bo'laklarda bo'lsa — MP4 da ham bo'ladi (AAC). faststart —
 * Telegram va brauzerda yuklanib bo'lishini kutmasdan o'ynaydi.
 */
async function buildPart(tools, pieces, outFile, { codec = null, timeoutMs = 10 * 60_000 } = {}) {
  if (!pieces.length) return { ok: false, error: 'Bu oraliqda yozuv yo‘q' };
  const listFile = `${outFile}.ffconcat`;
  const temps = [];
  try {
    const known = pieces.every((p) => typeof p.audio === 'boolean');
    const withAudio = pieces.some((p) => p.audio === true);
    const files = pieces.map((p) => ({ file: p.file, start: p.tsStart, videoStart: p.videoStart }));
    if (known && withAudio) {
      for (let i = 0; i < pieces.length; i += 1) {
        if (pieces[i].audio) continue;
        const twin = `${outFile}.${i}.silent.ts`;
        temps.push(twin);
        if (!(await withSilentAudio(tools, pieces[i].file, twin))) {
          return { ok: false, error: "ovozsiz bo'lakka jim ovoz qo'shib bo'lmadi" };
        }
        // Nusxaning vaqt belgilari boshqacha boshlanishi mumkin — qayta o'lchanadi
        const info = await probeSegment(tools, twin);
        files[i] = { file: twin, start: info.start, videoStart: info.videoStart };
      }
    }

    const lines = ['ffconcat version 1.0'];
    // Vaqt belgisi pastga yaxlitlanadi: kalit kadrdan 1 ms ham keyin bo'lsa, u tashlab yuboriladi
    const stamp = (x) => (Math.floor(x * 1000) / 1000).toFixed(3);
    for (let i = 0; i < pieces.length; i += 1) {
      const piece = pieces[i];
      const { file, start, videoStart } = files[i];
      lines.push(`file ${concatPath(file)}`);
      // inpoint/outpoint — fayl ICHIDAGI vaqt belgisi. Bo'lak nomidagi soat tasvir boshiga
      // to'g'ri keladi, shuning uchun hisob TASVIR boshidan (ovoz undan oldinroq boshlanishi mumkin)
      const fileStart = Number.isFinite(start) ? start : 0;
      const base = Number.isFinite(videoStart) ? videoStart : fileStart;
      const inpoint = Math.max(0, (piece.from - piece.segStart) / 1000);
      const outpoint = (piece.to - piece.segStart) / 1000;
      // Yozuv boshida ovoz birinchi kalit kadrdan oldin keladi — qism qora ekran bilan
      // boshlanmasin: birinchi bo'lak doim tasvir boshlangan joydan olinadi
      const audioLeads = i === 0 && base - fileStart > 0.15;
      if (inpoint > 0.2 || audioLeads) {
        // Qism kalit kadrdan boshlanadi (o'yin boshidan bir-ikki soniya oldinroqdan bo'lishi
        // mumkin) — tasvir va ovoz birga boshlanadi, boshida qora ekran bo'lmaydi
        let cut = base + inpoint;
        if (inpoint > 0.2) {
          const key = await keyframeAtOrBefore(tools, file, cut);
          if (key != null) cut = Math.max(base, key);
        }
        lines.push(`inpoint ${stamp(cut)}`);
      }
      if (piece.to < piece.segEnd - 200) lines.push(`outpoint ${(base + outpoint).toFixed(3)}`);
    }
    fs.writeFileSync(listFile, `${lines.join('\n')}\n`, 'utf8');

    // Ovoz yo'lagi: aniq bo'lsa — majburiy, noma'lum bo'lsa (ffprobe yo'q) — bo'lsa olinadi.
    // Tasvir nusxalanadi, ovoz esa qayta tiklanadi: bo'laklar ulangan joyda AAC kadri
    // (21 ms) chegaraga to'g'ri kelmaydi va har ulanishda ~10 ms bo'shliq qoladi. Bo'shliqni
    // jimlik bilan to'ldirish (aresample) — ovoz uzluksiz, tasvir bilan uzun videoda ham
    // sinxron (pleyer bo'shliqni e'tiborsiz qoldirsa ham siljimaydi). Protsessorga yuk sezilmaydi.
    const audioArgs = !known || withAudio
      ? ['-map', known ? '0:a:0' : '0:a:0?', ...AUDIO_ENCODE, '-af', 'aresample=async=1:min_hard_comp=0.005']
      : [];
    const args = [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'concat', '-safe', '0', '-i', listFile,
      '-map', '0:v:0', '-c:v', 'copy', ...audioArgs,
      ...(codec === 'hevc' ? ['-tag:v', 'hvc1'] : []),
      '-avoid_negative_ts', 'make_zero',
      '-movflags', '+faststart',
      outFile,
    ];
    const res = await run(tools.ffmpeg, args, { timeoutMs });
    if (res.code !== 0 || !fs.existsSync(outFile)) return { ok: false, error: cleanError(res.stderr) || 'ffmpeg xatosi' };
    return { ok: true, sizeBytes: fs.statSync(outFile).size, audio: known ? withAudio : null };
  } finally {
    fs.rmSync(listFile, { force: true });
    for (const temp of temps) fs.rmSync(temp, { force: true });
  }
}

/**
 * Zaxira: qism chegaradan katta chiqsa (kamera bitreyti juda yuqori) — H.264 ga
 * chegaraga sig'adigan bitreyt bilan qayta siqadi. Ovoz (bo'lsa) o'zgarmay qoladi —
 * uning ulushi tasvir bitreytidan ayiriladi.
 */
async function shrinkPart(tools, inFile, outFile, durationSec, maxBytes, { timeoutMs = 20 * 60_000, audio = true } = {}) {
  const totalKbps = Math.floor((maxBytes * 8 * 0.88) / Math.max(1, durationSec) / 1000);
  const kbps = Math.max(150, totalKbps - (audio ? AUDIO_KBPS + 8 : 0));
  const args = [
    '-hide_banner', '-loglevel', 'error', '-y', '-i', inFile,
    '-map', '0:v:0', ...(audio ? ['-map', '0:a:0?', '-c:a', 'copy'] : ['-an']),
    '-vf', "scale='min(1280,iw)':-2",
    '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
    '-b:v', `${kbps}k`, '-maxrate', `${kbps}k`, '-bufsize', `${kbps * 2}k`,
    '-movflags', '+faststart',
    outFile,
  ];
  const res = await run(tools.ffmpeg, args, { timeoutMs });
  if (res.code !== 0 || !fs.existsSync(outFile)) return { ok: false, error: cleanError(res.stderr) || 'ffmpeg xatosi' };
  return { ok: true, sizeBytes: fs.statSync(outFile).size };
}

module.exports = {
  AUDIO_ENCODE,
  AUDIO_RATE,
  findFfmpeg,
  run,
  ffmpegVersion,
  parseStreamInfo,
  parseInputStreams,
  audioCodecLabel,
  snapshot,
  probe,
  probeSegment,
  keyframeAtOrBefore,
  probeStart,
  withSilentAudio,
  buildPart,
  shrinkPart,
  concatPath,
};
