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
 * Yozish `-c copy` bilan: kamera siqqan tasvir qayta siqilmaydi — protsessor deyarli
 * band bo'lmaydi (8 kamera ham oddiy kassa kompyuterida yengil ishlaydi).
 */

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
  if (res.code !== 0 || res.stdout.length < 100) {
    return { ok: false, error: explainError(res.stderr), detail: cleanError(res.stderr), ...(info ?? {}) };
  }
  return { ok: true, jpeg: res.stdout.toString('base64'), ...(info ?? {}) };
}

/** Bo'lak faylining boshlang'ich vaqt belgisi (s). ffprobe bo'lmasa — 0 */
async function probeStart(tools, file) {
  if (!tools?.ffprobe) return 0;
  const res = await run(tools.ffprobe, ['-v', 'error', '-show_entries', 'format=start_time', '-of', 'default=nw=1:nk=1', file], {
    timeoutMs: 10_000,
    stdout: true,
  });
  const value = Number(res.stdout.toString('utf8').trim());
  return res.code === 0 && Number.isFinite(value) && value >= 0 && value < 3600 ? value : 0;
}

/** ffprobe: davomiylik, o'lcham, kodek (ffprobe bo'lmasa — null) */
async function probe(tools, file) {
  if (!tools?.ffprobe) return null;
  const res = await run(
    tools.ffprobe,
    ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,width,height:format=duration', '-of', 'json', file],
    { timeoutMs: 20_000, stdout: true },
  );
  if (res.code !== 0) return null;
  try {
    const data = JSON.parse(res.stdout.toString('utf8'));
    const stream = data.streams?.[0] ?? {};
    const duration = Number(data.format?.duration);
    return {
      codec: typeof stream.codec_name === 'string' ? stream.codec_name : null,
      width: Number(stream.width) || null,
      height: Number(stream.height) || null,
      durationSec: Number.isFinite(duration) ? duration : null,
    };
  } catch {
    return null;
  }
}

/** ffconcat ro'yxatidagi yo'l: '/' va bitta tirnoq ekranlangan */
const concatPath = (file) => `'${String(file).replace(/\\/g, '/').replace(/'/g, "'\\''")}'`;

/**
 * Bo'laklardan [fromMs, toMs] oralig'ini bitta MP4 ga yig'adi (qayta siqmasdan).
 * `pieces` — segments.coverage() natijasi. faststart — Telegram va brauzerda
 * yuklanib bo'lishini kutmasdan o'ynaydi.
 */
async function buildPart(tools, pieces, outFile, { codec = null, timeoutMs = 10 * 60_000 } = {}) {
  if (!pieces.length) return { ok: false, error: 'Bu oraliqda yozuv yo‘q' };
  const listFile = `${outFile}.ffconcat`;
  const lines = ['ffconcat version 1.0'];
  for (const piece of pieces) {
    lines.push(`file ${concatPath(piece.file)}`);
    // inpoint/outpoint — fayl ICHIDAGI vaqt belgisi: fayl boshidagi siljish (tsStart) qo'shiladi
    const base = Number.isFinite(piece.tsStart) ? piece.tsStart : 0;
    const inpoint = (piece.from - piece.segStart) / 1000;
    const outpoint = (piece.to - piece.segStart) / 1000;
    if (inpoint > 0.2) lines.push(`inpoint ${(base + inpoint).toFixed(3)}`);
    if (piece.to < piece.segEnd - 200) lines.push(`outpoint ${(base + outpoint).toFixed(3)}`);
  }
  fs.writeFileSync(listFile, `${lines.join('\n')}\n`, 'utf8');
  try {
    const args = [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'concat', '-safe', '0', '-i', listFile,
      '-map', '0:v:0', '-c', 'copy',
      ...(codec === 'hevc' ? ['-tag:v', 'hvc1'] : []),
      '-avoid_negative_ts', 'make_zero',
      '-movflags', '+faststart',
      outFile,
    ];
    const res = await run(tools.ffmpeg, args, { timeoutMs });
    if (res.code !== 0 || !fs.existsSync(outFile)) return { ok: false, error: cleanError(res.stderr) || 'ffmpeg xatosi' };
    return { ok: true, sizeBytes: fs.statSync(outFile).size };
  } finally {
    fs.rmSync(listFile, { force: true });
  }
}

/**
 * Zaxira: qism chegaradan katta chiqsa (kamera bitreyti juda yuqori) — H.264 ga
 * chegaraga sig'adigan bitreyt bilan qayta siqadi.
 */
async function shrinkPart(tools, inFile, outFile, durationSec, maxBytes, { timeoutMs = 20 * 60_000 } = {}) {
  const kbps = Math.max(150, Math.floor((maxBytes * 8 * 0.88) / Math.max(1, durationSec) / 1000));
  const args = [
    '-hide_banner', '-loglevel', 'error', '-y', '-i', inFile,
    '-map', '0:v:0', '-an',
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
  findFfmpeg,
  run,
  ffmpegVersion,
  parseStreamInfo,
  snapshot,
  probe,
  probeStart,
  buildPart,
  shrinkPart,
  concatPath,
};
