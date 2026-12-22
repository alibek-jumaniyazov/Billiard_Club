'use strict';

/**
 * BITTA KAMERA YOZUVCHISI — ffmpeg jarayonini boshqaradi.
 *
 * Kamera oqimi QAYTA SIQILMAYDI (`-c copy`): ~60 s lik MPEG-TS bo'laklarga yoziladi.
 * TS — uzilishga chidamli format: kompyuter o'chib qolsa ham yozilgan qism o'qiladi.
 * Ulanish uzilsa yozuvchi o'zi qayta ulanadi (1 s → 30 s gacha oshib boruvchi kutish),
 * har ulanish — yangi papka (`run-<vaqt>`): vaqt chizig'i aralashmaydi.
 * Kamera "jim" qolsa (TCP ochiq, lekin kadr kelmaydi) — 90 s dan keyin qayta ulanadi.
 */

const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');
const { inputArgs, explainError, cleanError, redactUrl } = require('./camera-url');
const { parseStreamInfo } = require('./ffmpeg');

const BACKOFF_MS = [1000, 2000, 5000, 10_000, 20_000, 30_000];
const HEALTHY_AFTER_MS = 60_000;
const STALL_MS = 90_000;
const STOP_GRACE_MS = 6000;

function recordArgs(camera, password, runDir, { segmentSeconds = 60, ffmpegMajor = 7 } = {}) {
  const encode = camera.vendor === 'test'
    // Sinov kamerasi xom kadr beradi — kichik H.264 ga siqiladi
    ? ['-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p', '-g', '30', '-b:v', '600k']
    : ['-c', 'copy'];
  return [
    '-hide_banner', '-loglevel', 'info', '-nostats',
    '-fflags', '+genpts',
    ...inputArgs(camera, password, { ffmpegMajor }),
    '-map', '0:v:0', '-an', '-sn', '-dn',
    ...encode,
    '-f', 'segment',
    '-segment_time', String(segmentSeconds),
    '-segment_format', 'mpegts',
    '-reset_timestamps', '1',
    // TS muxer odatda 1.4 s siljish qo'shadi — bo'lak 0 dan boshlansin (kesish aniq bo'ladi)
    '-muxdelay', '0', '-muxpreload', '0',
    '-strftime', '1',
    path.join(runDir, '%Y%m%d-%H%M%S.ts'),
  ];
}

class CameraRecorder extends EventEmitter {
  /**
   * @param {object} options
   * @param {object} options.camera     normalizeCamera() natijasi
   * @param {() => string} options.getPassword
   * @param {{ffmpeg: string}} options.tools
   * @param {string} options.dir        shu kamera papkasi
   */
  constructor({ camera, getPassword, tools, dir, log = () => {}, segmentSeconds = 60, ffmpegMajor = 7, now = () => Date.now(), onPid = () => {} }) {
    super();
    this.onPid = onPid;
    this.camera = camera;
    this.getPassword = getPassword;
    this.tools = tools;
    this.dir = dir;
    this.log = log;
    this.segmentSeconds = segmentSeconds;
    this.ffmpegMajor = ffmpegMajor;
    this.now = now;

    this.wanted = false;
    this.child = null;
    this.runDir = null;
    this.startedAt = 0;
    this.restartTimer = null;
    this.watchdog = null;
    this.failures = 0;
    this.stderrTail = '';
    this.info = null;
    this.lastProgressAt = 0;
    this.recording = false;
    this.online = null;
    this.lastError = null;
    this.stopping = null;
    this.stopRequested = null;
  }

  status() {
    return {
      online: this.online,
      recording: this.recording,
      lastError: this.lastError,
      codec: this.info?.codec ?? null,
      width: this.info?.width ?? null,
      height: this.info?.height ?? null,
    };
  }

  /** Yozishni boshlash (takror chaqirish xavfsiz) */
  start() {
    this.wanted = true;
    if (this.child || this.restartTimer) return;
    this.spawnNow();
  }

  /** Yozishni to'xtatish: ffmpeg ga «q» — joriy bo'lak to'g'ri yopiladi */
  async stop() {
    this.wanted = false;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    const child = this.child;
    if (!child) {
      this.setRecording(false);
      return;
    }
    if (this.stopping) return this.stopping;
    this.stopRequested = child;
    this.stopping = new Promise((resolve) => {
      const done = () => resolve();
      child.once('close', done);
      try {
        child.stdin.write('q');
        child.stdin.end();
      } catch {
        /* stdin yopilgan */
      }
      setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          /* tugagan */
        }
      }, STOP_GRACE_MS).unref?.();
    }).finally(() => {
      this.stopping = null;
    });
    return this.stopping;
  }

  spawnNow() {
    this.restartTimer = null;
    if (!this.wanted) return;
    if (!this.tools?.ffmpeg) {
      this.fail('FFmpeg topilmadi');
      return;
    }
    let password = '';
    try {
      password = this.camera.vendor === 'test' ? '' : this.getPassword() || '';
    } catch {
      password = '';
    }
    this.runDir = path.join(this.dir, `run-${this.now()}`);
    try {
      fs.mkdirSync(this.runDir, { recursive: true });
    } catch (err) {
      this.fail(`Papka yaratib bo'lmadi: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    const args = recordArgs(this.camera, password, this.runDir, { segmentSeconds: this.segmentSeconds, ffmpegMajor: this.ffmpegMajor });
    let child;
    try {
      child = spawn(this.tools.ffmpeg, args, { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
    } catch (err) {
      this.fail(err instanceof Error ? err.message : String(err));
      return;
    }
    this.child = child;
    if (child.pid) this.onPid(child.pid, true);
    this.startedAt = this.now();
    this.lastProgressAt = this.now();
    this.stderrTail = '';
    this.log('info', `Kamera «${this.camera.name}»: yozish boshlandi`);

    child.stdin.on('error', () => {
      /* jarayon tugagan bo'lishi mumkin */
    });
    child.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      this.stderrTail = (this.stderrTail + text).slice(-6000);
      if (!this.info) {
        const info = parseStreamInfo(this.stderrTail);
        if (info) {
          this.info = info;
          this.emit('change');
        }
      }
      if (/Opening '.*\.ts' for writing/.test(text)) {
        this.lastProgressAt = this.now();
        if (!this.recording || this.online !== true || this.lastError) {
          this.online = true;
          this.lastError = null;
          this.setRecording(true);
        }
      }
    });
    child.on('error', (err) => {
      this.stderrTail += `\n${err.message}`;
    });
    child.on('close', (code) => this.onExit(child, code));

    this.watchdog = setInterval(() => this.checkProgress(), 15_000);
    this.watchdog.unref?.();
  }

  /** Kadr kelmay qolsa (fayl o'smayapti) — qayta ulanadi */
  checkProgress() {
    if (!this.child || !this.runDir) return;
    let latest = 0;
    try {
      for (const name of fs.readdirSync(this.runDir)) {
        const mtime = fs.statSync(path.join(this.runDir, name)).mtimeMs;
        if (mtime > latest) latest = mtime;
      }
    } catch {
      /* papka hali bo'sh */
    }
    if (latest > this.lastProgressAt) this.lastProgressAt = latest;
    if (this.now() - this.lastProgressAt > STALL_MS) {
      this.log('warn', `Kamera «${this.camera.name}»: kadr kelmayapti — qayta ulanadi`);
      this.stderrTail += '\nOperation timed out';
      try {
        this.child.kill('SIGKILL');
      } catch {
        /* tugagan */
      }
    }
  }

  onExit(child, code) {
    if (child.pid) this.onPid(child.pid, false);
    if (this.child !== child) return;
    this.child = null;
    if (this.watchdog) {
      clearInterval(this.watchdog);
      this.watchdog = null;
    }
    this.removeEmptyRun();
    const ranMs = this.now() - this.startedAt;
    const requested = this.stopRequested === child;
    this.stopRequested = null;
    if (!this.wanted || requested) {
      this.setRecording(false);
      this.log('info', `Kamera «${this.camera.name}»: yozish to'xtatildi`);
      // To'xtatilayotgan paytda yana kerak bo'lib qoldi (yangi o'yin) — darhol qayta boshlanadi
      if (this.wanted) this.spawnNow();
      return;
    }
    // Kutilmagan to'xtash: sabab — ffmpeg xabaridan (parolsiz)
    const reason = explainError(this.stderrTail);
    if (ranMs > HEALTHY_AFTER_MS) this.failures = 0;
    this.failures += 1;
    this.online = /Login|parol|manzil|rad etdi|ulanib|o'qib/.test(reason) ? false : this.online;
    this.lastError = reason;
    this.setRecording(false);
    this.log('warn', `Kamera «${this.camera.name}»: ffmpeg to'xtadi (kod ${code}): ${redactUrl(cleanError(this.stderrTail)).slice(-200)}`);
    const delay = BACKOFF_MS[Math.min(BACKOFF_MS.length - 1, this.failures - 1)];
    this.restartTimer = setTimeout(() => this.spawnNow(), delay);
    this.restartTimer.unref?.();
    this.emit('change');
  }

  /** Ulanib bo'lmagan urinish bo'sh papka qoldirmasin */
  removeEmptyRun() {
    if (!this.runDir) return;
    try {
      if (fs.readdirSync(this.runDir).length === 0) fs.rmdirSync(this.runDir);
    } catch {
      /* papka yo'q */
    }
  }

  fail(message) {
    this.lastError = message;
    this.online = false;
    this.setRecording(false);
    this.log('error', `Kamera «${this.camera.name}»: ${message}`);
    if (this.wanted) {
      this.restartTimer = setTimeout(() => this.spawnNow(), 30_000);
      this.restartTimer.unref?.();
    }
    this.emit('change');
  }

  setRecording(value) {
    if (this.recording === value) return;
    this.recording = value;
    this.emit('change');
  }

  /** Dastur yopilmoqda: kutmasdan to'xtatish (TS bo'lak shunda ham o'qiladi) */
  kill() {
    this.wanted = false;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.watchdog) {
      clearInterval(this.watchdog);
      this.watchdog = null;
    }
    if (this.child) {
      try {
        this.child.kill('SIGKILL');
      } catch {
        /* tugagan */
      }
    }
  }

  /** Hozir yozilayotgan papka (oxirgi bo'lak «ochiq» hisoblanadi) */
  activeRunDir() {
    return this.child ? this.runDir : null;
  }
}

module.exports = { CameraRecorder, recordArgs };
