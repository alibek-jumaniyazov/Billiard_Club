'use strict';

/**
 * BITTA KAMERA YOZUVCHISI — ffmpeg jarayonini boshqaradi.
 *
 * Kamera tasviri QAYTA SIQILMAYDI (`-c:v copy`): ~60 s lik MPEG-TS bo'laklarga yoziladi.
 * TS — uzilishga chidamli format: kompyuter o'chib qolsa ham yozilgan qism o'qiladi.
 * Ulanish uzilsa yozuvchi o'zi qayta ulanadi (1 s → 30 s gacha oshib boruvchi kutish),
 * har ulanish — yangi papka (`run-<vaqt>`): vaqt chizig'i aralashmaydi.
 * Kamera "jim" qolsa (TCP ochiq, lekin kadr kelmaydi) — 90 s dan keyin qayta ulanadi.
 *
 * OVOZ (kamerada mikrofon bo'lsa): ixtiyoriy yo'lak (`-map 0:a:0?`) — ovozi yo'q kamera
 * avvalgidek yoziladi. Ovoz AAC ga o'tkaziladi (ffmpeg.js: AUDIO_ENCODE), vaqt belgilari
 * bo'yicha tekislanadi (`aresample=async`) — uzilishda ovoz tasvirdan siljimaydi.
 * Kamera ovoz yo'lagini e'lon qilib, ovoz bermasa yoki uni o'qib bo'lmasa, ffmpeg tasvirni
 * ham yozmay kutib qoladi — shunda shu kamera ovozsiz yozishga o'tadi (video yo'qolmaydi)
 * va 30 daqiqadan keyin ovoz yana sinab ko'riladi.
 */

const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');
const { inputArgs, explainError, cleanError, redactUrl } = require('./camera-url');
const { AUDIO_ENCODE, parseStreamInfo, parseInputStreams, audioCodecLabel } = require('./ffmpeg');

const BACKOFF_MS = [1000, 2000, 5000, 10_000, 20_000, 30_000];
const HEALTHY_AFTER_MS = 60_000;
const STALL_MS = 90_000;
const STOP_GRACE_MS = 6000;
/**
 * Kirish ochilgandan keyin shuncha vaqtda birinchi bo'lak ochilmasa — ovoz to'sib qo'ygan.
 * Kalit kadr oralig'i uzun kameralar (H.264+/Smart Codec, 10–16 s) ham sig'adi.
 */
const AUDIO_INIT_MS = 25_000;
/** Ovoz «ishlamaydi» deb topilsa, qayta sinashgacha: 30 daqiqa, keyin 2 soat, 8 soat, ko'pi bilan 24 soat */
const AUDIO_RETRY_MS = 30 * 60_000;
const AUDIO_RETRY_MAX_MS = 24 * 3600_000;
/** Bu xatolar tarmoq/login sababli — ovozda ayb yo'q (oddiy qayta ulanish) */
// Katta-kichik harf muhim: «Encoder not found» kabi ovoz xatolari bu yerga tushmasin
const NETWORK_ERROR_RE = /\b401\b|Unauthorized|authorization failed|\b404\b|DESCRIBE failed|Connection refused|Connection reset|[Tt]imed out|No route to host|Network is unreachable|Broken pipe|Server returned|End of file/;

/** 90 daqiqa -> «1.5 soat», 30 daqiqa -> «30 daqiqa» */
function humanWait(ms) {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 90) return `${Math.max(1, minutes)} daqiqa`;
  const hours = Math.round((ms / 3600_000) * 10) / 10;
  return `${hours} soat`;
}

function recordArgs(camera, password, runDir, { segmentSeconds = 60, ffmpegMajor = 7, audio = true } = {}) {
  const video = camera.vendor === 'test'
    // Sinov kamerasi xom kadr beradi — kichik H.264 ga siqiladi
    ? ['-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p', '-g', '30', '-b:v', '600k']
    : ['-c:v', 'copy'];
  const withAudio = audio && camera.audio !== false;
  const sound = withAudio
    // first_pts=0: ovoz tasvirdan kechroq kelsa boshi jimlik bilan to'ldiriladi (sinxron qoladi)
    ? ['-map', '0:a:0?', ...AUDIO_ENCODE, '-af', 'aresample=async=1:first_pts=0']
    : ['-an'];
  return [
    '-hide_banner', '-loglevel', 'info', '-nostats',
    '-fflags', '+genpts',
    ...inputArgs(camera, password, { ffmpegMajor }),
    '-map', '0:v:0', ...sound, '-sn', '-dn',
    ...video,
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
  constructor({
    camera,
    getPassword,
    tools,
    dir,
    log = () => {},
    segmentSeconds = 60,
    ffmpegMajor = 7,
    now = () => Date.now(),
    onPid = () => {},
    // Sinovlar uchun: jarayon ochish va ovoz kutish chegaralari
    spawnProcess = spawn,
    audioInitMs = AUDIO_INIT_MS,
    audioRetryMs = AUDIO_RETRY_MS,
  }) {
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
    this.spawnProcess = spawnProcess;
    this.audioInitMs = audioInitMs;
    this.audioRetryMs = audioRetryMs;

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

    // Ovoz: shu ishga tushishda yoqilganmi, kamera oqimida bormi, yozuv boshlandimi
    this.audioBlockedUntil = 0;
    this.audioFailures = 0;
    this.audioState = null;
    this.audioCodec = null;
    this.audioTimer = null;
    this.restartNow = false;
    this.run = { audio: false, inputAt: 0, inputAudio: null, opened: false };
  }

  status() {
    return {
      online: this.online,
      recording: this.recording,
      lastError: this.lastError,
      codec: this.info?.codec ?? null,
      width: this.info?.width ?? null,
      height: this.info?.height ?? null,
      // on — ovoz bilan yozilmoqda; none — kamera ovoz bermaydi; off — sozlamada o'chirilgan;
      // failed — kamerada ovoz bor, lekin yozib bo'lmadi (video ovozsiz yozilmoqda)
      audio: this.camera.audio === false ? 'off' : this.audioState,
      audioCodec: this.audioCodec,
    };
  }

  /** Shu ishga tushishda ovoz yoziladimi (sozlama + «ishlamadi» bloki) */
  audioWanted() {
    return this.camera.audio !== false && this.now() >= this.audioBlockedUntil;
  }

  setAudioState(value) {
    if (this.audioState === value) return;
    this.audioState = value;
    this.emit('change');
  }

  clearAudioTimer() {
    if (this.audioTimer) {
      clearTimeout(this.audioTimer);
      this.audioTimer = null;
    }
  }

  /**
   * Ovoz yozuvni to'sdi (kirish ochildi, lekin bo'lak boshlanmadi yoki ffmpeg yiqildi):
   * shu kamera vaqtincha ovozsiz yoziladi. Video yo'qolmasligi ovozdan muhimroq.
   */
  blockAudio(reason) {
    const label = audioCodecLabel(this.run.inputAudio?.codec) || 'noma’lum';
    // Har takror muvaffaqiyatsizlikda kutish 4 barobar uzayadi: buzuq ovozli kamera
    // har o'yin boshida yozuvni kechiktirmasin
    this.audioFailures += 1;
    const wait = Math.min(AUDIO_RETRY_MAX_MS, this.audioRetryMs * 4 ** (this.audioFailures - 1));
    this.audioBlockedUntil = this.now() + wait;
    this.audioState = 'failed';
    this.log('warn', `Kamera «${this.camera.name}»: ovozni yozib bo'lmadi (${label}, ${reason}) — video ovozsiz yoziladi, ovoz ${humanWait(wait)}dan keyin qayta sinaladi`);
    this.emit('change');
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
    const audio = this.audioWanted();
    const args = recordArgs(this.camera, password, this.runDir, { segmentSeconds: this.segmentSeconds, ffmpegMajor: this.ffmpegMajor, audio });
    let child;
    try {
      child = this.spawnProcess(this.tools.ffmpeg, args, { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
    } catch (err) {
      this.fail(err instanceof Error ? err.message : String(err));
      return;
    }
    this.child = child;
    if (child.pid) this.onPid(child.pid, true);
    this.startedAt = this.now();
    this.lastProgressAt = this.now();
    this.stderrTail = '';
    this.run = { audio, inputAt: 0, inputAudio: null, opened: false };
    this.clearAudioTimer();
    this.log('info', `Kamera «${this.camera.name}»: yozish boshlandi${audio ? '' : ' (ovozsiz)'}`);

    child.stdin.on('error', () => {
      /* jarayon tugagan bo'lishi mumkin */
    });
    child.stderr.on('data', (chunk) => {
      if (this.child !== child) return;
      const text = chunk.toString('utf8');
      this.stderrTail = (this.stderrTail + text).slice(-6000);
      if (!this.run.inputAt) this.onInputParsed(child);
      if (!this.info) {
        // Zaxira: kirish ro'yxati to'liq tanilmagan bo'lsa ham kodek va o'lcham ko'rinsin
        const info = parseStreamInfo(this.stderrTail);
        if (info) {
          this.info = info;
          this.emit('change');
        }
      }
      if (/Opening '.*\.ts' for writing/.test(text)) {
        this.lastProgressAt = this.now();
        if (!this.run.opened) this.onFirstSegment();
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

  /**
   * Kamera oqimlari ma'lum bo'ldi (ffmpeg «Input #0» ro'yxati). Ovoz yoqilgan va kamerada
   * ovoz bo'lsa — yozuv `audioInitMs` ichida boshlanishi kerak, aks holda ovoz to'sgan.
   */
  onInputParsed(child, { complete = false } = {}) {
    const input = parseInputStreams(this.stderrTail, { complete });
    if (!input) return;
    this.run.inputAt = this.now();
    this.run.inputAudio = input.audio;
    let changed = false;
    // Kamerada kodek/o'lcham o'zgargan bo'lishi mumkin — har ulanishda yangilanadi
    const video = input.video;
    if (video && (this.info?.codec !== video.codec || this.info?.width !== video.width || this.info?.height !== video.height)) {
      this.info = video;
      changed = true;
    }
    const codec = input.audio?.codec ?? null;
    if (codec !== this.audioCodec) {
      this.audioCodec = codec;
      changed = true;
    }
    if (changed) this.emit('change');
    if (this.run.audio && input.audio && !this.run.opened) {
      this.clearAudioTimer();
      this.audioTimer = setTimeout(() => {
        this.audioTimer = null;
        if (this.child !== child || this.run.opened) return;
        this.blockAudio('ovoz kelmayapti');
        this.restartNow = true;
        this.stderrTail += '\nAudio stalled';
        try {
          child.kill('SIGKILL');
        } catch {
          /* tugagan */
        }
      }, this.audioInitMs);
      this.audioTimer.unref?.();
    }
  }

  /** Birinchi bo'lak ochildi — ovoz holati aniq */
  onFirstSegment() {
    this.run.opened = true;
    this.clearAudioTimer();
    if (this.camera.audio === false) this.setAudioState('off');
    else if (!this.run.inputAudio) this.setAudioState(this.run.inputAt ? 'none' : this.audioState);
    else if (this.run.audio) {
      this.audioFailures = 0;
      this.setAudioState('on');
    } else this.setAudioState('failed');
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
    // ffmpeg kirishni ochib, chiqishni sozlashda yiqilgan bo'lsa «Stream mapping» chiqmaydi —
    // kirish ro'yxati to'liq matndan o'qiladi (ovoz aybdormi — shunga qarab aniqlanadi)
    if (!this.run.inputAt) this.onInputParsed(child, { complete: true });
    this.child = null;
    this.clearAudioTimer();
    if (this.watchdog) {
      clearInterval(this.watchdog);
      this.watchdog = null;
    }
    this.removeEmptyRun();
    const ranMs = this.now() - this.startedAt;
    const requested = this.stopRequested === child;
    this.stopRequested = null;
    const restartNow = this.restartNow;
    this.restartNow = false;
    if (!this.wanted || requested) {
      this.setRecording(false);
      this.log('info', `Kamera «${this.camera.name}»: yozish to'xtatildi`);
      // To'xtatilayotgan paytda yana kerak bo'lib qoldi (yangi o'yin) — darhol qayta boshlanadi
      if (this.wanted) this.spawnNow();
      return;
    }
    // Kamera ochildi, oqimida ovoz bor, lekin birorta bo'lak yozilmay ffmpeg to'xtadi va
    // sabab tarmoq/login emas — demak ovozda (o'qib bo'lmaydigan kodek va h.k.):
    // darhol ovozsiz qayta boshlanadi
    const audioFault = this.run.audio && this.run.inputAt && this.run.inputAudio && !this.run.opened && !NETWORK_ERROR_RE.test(this.stderrTail);
    if (!restartNow && audioFault) {
      this.blockAudio(`ffmpeg kod ${code}`);
      this.log('warn', `Kamera «${this.camera.name}»: ffmpeg xabari: ${redactUrl(cleanError(this.stderrTail)).slice(-200)}`);
      this.setRecording(false);
      this.restartTimer = setTimeout(() => this.spawnNow(), 500);
      this.restartTimer.unref?.();
      return;
    }
    if (restartNow) {
      this.setRecording(false);
      this.restartTimer = setTimeout(() => this.spawnNow(), 500);
      this.restartTimer.unref?.();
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
    this.clearAudioTimer();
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
