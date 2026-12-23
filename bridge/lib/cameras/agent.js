'use strict';

/**
 * KAMERA AGENTI (sinov rejimi) — klub kompyuterida o'yin videolarini yozadi.
 *
 * Ish tartibi:
 *  1. Server bilan uzun-polling (`/api/camera-agent/state`): qaysi stolda o'yin ketyapti
 *     (bo'laklar — clips) va mijozlar qaysi video qismini so'radi (jobs).
 *  2. O'yin boshlansa — shu stol kamerasi yozishni boshlaydi; o'yin tugagach (+8 s zaxira)
 *     to'xtaydi. Bir kamera bir nechta stolni ko'rsa — yozuv bitta, bo'laklar alohida.
 *  3. O'yin tugagach yozuv qismlarga bo'linadi (Telegram chegarasi) va serverga faqat
 *     qismlar RO'YXATI yuboriladi — video shu kompyuterda qoladi.
 *  4. Mijoz botda kodni yozib qismni so'rasa — o'sha qism MP4 ga yig'iladi (qayta
 *     siqmasdan) va 4 MB lik bo'laklarda serverga yuklanadi; server Telegramga uzatadi.
 *  5. Saqlash muddati o'tgan / server o'chirgan yozuvlar va disk chegarasi — avtomatik
 *     tozalanadi (eng eski o'yin birinchi).
 *
 * Kamera parollari faqat shu kompyuterda (shifrlangan, desktop qobig'ida) — serverga
 * hech qachon chiqmaydi; hisobotda kamera manzili login/parolsiz.
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { execFileSync } = require('node:child_process');
const { errText, fetchWithTimeout } = require('../common');
const { CameraRecorder } = require('./recorder');
const seg = require('./segments');
const ff = require('./ffmpeg');
const { ffmpegMajorOf, safeHost } = require('./camera-url');

const MB = 1024 * 1024;
const GB = 1024 * MB;
const DAY_MS = 24 * 60 * 60 * 1000;

const DEFAULTS = {
  holdMs: 25_000,
  tickMs: 2000,
  postRollMs: 8000,
  finalizeAfterMs: 15_000,
  reportGapMs: 2000,
  progressEveryMs: 15_000,
  heartbeatMs: 60_000,
  housekeepMs: 5 * 60_000,
  keepRecentMs: 10 * 60_000,
  probeEveryMs: 60_000,
  doneTtlMs: 5 * 60_000,
  retryJobMs: 60_000,
};
const REQUEST_TIMEOUT_MS = 20_000;
const CHUNK_TIMEOUT_MS = 120_000;
/** Proksi 413 qaytarsa bo'lak shu o'lchamgacha kichrayadi */
const MIN_CHUNK_BYTES = 64 * 1024;
const ERROR_BACKOFF_MS = [2000, 5000, 10_000, 30_000, 60_000];
const DEFAULT_MAX_PART_BYTES = 45 * MB;
const DEFAULT_QUOTA_BYTES = 100 * GB;
const MIN_FREE_BYTES = 3 * GB;
/** Shundan kam qolsa — eng yangi o'yin videolari ham o'chiriladi (kompyuter va kassa dasturi uchun joy) */
const CRITICAL_FREE_BYTES = 1 * GB;
/** Videolarni o'chirish ham yetmasa (diskni boshqa fayllar to'ldirgan) — yangi yozuv to'xtaydi */
const STOP_FREE_BYTES = 512 * MB;
/**
 * Diskda joy kam bo'lsa ham shuncha vaqt ichida tugagan o'yin videolari saqlanadi: mijozlar
 * odatda o'sha kuni so'raydi, diskni esa ko'pincha boshqa fayllar to'ldirgan bo'ladi —
 * yangi videoni o'chirish kamomadni baribir yopmaydi.
 */
const FRESH_KEEP_MS = 12 * 60 * 60 * 1000;
/** Yozish paytida bo'sh joy shu oraliqda tekshiriladi */
const DISK_WATCH_MS = 30_000;
const MAX_STATE_CLIPS = 300;
/** Yakunlangan, lekin videosi yo'q bo'laklar hisobotdan keyin shuncha saqlanadi */
const KEEP_EMPTY_MS = 60 * 60 * 1000;
/**
 * Server bilan aloqa uzilib, o'yin tugagani kelmasa ham yozish shundan oshmaydi
 * (kompyuter cheksiz yozib diskni to'ldirmasin).
 */
const MAX_OPEN_MS = 16 * 60 * 60 * 1000;

const OPEN_STATES = new Set(['pending', 'recording']);

const clampInt = (value, min, max, fallback) => {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

/** Bo'lak holatining «barmoq izi» — o'zgarmagan bo'lsa qayta yuborilmaydi */
const reportKey = (rec) => `${rec.state}|${rec.recordedSeconds}|${rec.sizeBytes}|${rec.error ?? ''}|${rec.parts ? rec.parts.length : 0}`;

class CameraAgent extends EventEmitter {
  /**
   * @param {object} options
   * @param {string} options.serverUrl      masalan https://billiardclub.uz
   * @param {string} options.token          kamera agenti tokeni (admin panelidan)
   * @param {string} options.storageDir     yozuvlar papkasi
   * @param {{ffmpeg: string, ffprobe: string|null}|null} options.tools  findFfmpeg() natijasi
   * @param {string|null} [options.ffmpegVersion]
   * @param {string} options.agentVersion
   * @param {object[]} [options.cameras]   normalizeCamera() natijalari (id bilan)
   * @param {(cameraId: string) => string} [options.getPassword]
   * @param {(dir: string) => number|null} [options.freeSpace]  bo'sh joy (baytda); testlarda almashtiriladi
   */
  constructor({
    serverUrl,
    token,
    storageDir,
    tools,
    ffmpegVersion = null,
    agentVersion,
    hostname = os.hostname(),
    cameras = [],
    getPassword = () => '',
    quotaBytes = DEFAULT_QUOTA_BYTES,
    freeSpace = diskFree,
    log = () => {},
    now = () => Date.now(),
    segmentSeconds = 60,
    timing = {},
  }) {
    super();
    this.serverUrl = String(serverUrl || '').replace(/\/+$/, '');
    this.token = token;
    this.storageDir = storageDir;
    this.camsDir = path.join(storageDir, 'cams');
    this.workDir = path.join(storageDir, 'work');
    this.indexFile = path.join(storageDir, 'index.json');
    this.pidFile = path.join(storageDir, 'ffmpeg-pids.json');
    this.pids = new Set();
    this.tools = tools;
    this.ffmpegVersion = ffmpegVersion;
    this.ffmpegMajor = ffmpegMajorOf(ffmpegVersion);
    this.agentVersion = String(agentVersion || 'camera-agent').slice(0, 40);
    this.hostname = String(hostname || '').slice(0, 100);
    this.getPassword = getPassword;
    this.quotaBytes = Math.max(2 * GB, Number(quotaBytes) || DEFAULT_QUOTA_BYTES);
    this.freeSpace = freeSpace;
    this.log = log;
    this.now = now;
    this.segmentSeconds = segmentSeconds;
    this.timing = { ...DEFAULTS, ...timing };

    this.cameras = [];
    this.recorders = new Map();
    this.clips = new Map();
    this.reachable = new Map();

    this.running = false;
    this.connected = false;
    this.authFailed = false;
    this.lastError = null;
    this.serverEnabled = false;
    this.retentionDays = 7;
    this.maxPartBytes = DEFAULT_MAX_PART_BYTES;
    this.clockOffsetMs = 0;
    this.stateVersion = '';
    this.disk = null;
    /** Diskda joy qolmagani uchun yozuv to'xtatilgan */
    this.diskStopped = false;
    this.diskCheckedAt = null;

    this.jobQueue = [];
    this.jobKeys = new Set();
    this.jobDone = new Map();
    this.jobActive = null;
    this.lastUpload = null;
    /** Proksi (nginx client_max_body_size) qabul qilgan eng katta bo'lak — 413 dan keyin eslab qolinadi */
    this.chunkLimit = null;
    /** Bo'lak fayllari haqida (vaqt belgisi, ovoz bormi) — ffprobe ni qayta chaqirmaslik uchun */
    this.segCache = new Map();

    this.lastReportAt = 0;
    this.lastProgressAt = 0;
    this.urgent = true;
    this.reporting = false;
    this.housekeeping = null;
    this.timers = [];
    this.saveTimer = null;
    this.statusTimer = null;
    this.controller = null;
    this.sleepers = new Set();
    this.probeTimer = null;

    this.setCameras(cameras);
  }

  /* ------------------------------------------------------------ Hayot sikli */

  start() {
    if (this.running) return;
    this.running = true;
    this.authFailed = false;
    this.controller = new AbortController();
    fs.mkdirSync(this.camsDir, { recursive: true });
    // Avvalgi ishga tushish kutilmaganda uzilgan bo'lsa (elektr, xato) — qolib ketgan ffmpeg lar
    killStaleFfmpeg(this.pidFile, this.log);
    this.loadIndex();
    // Avvalgi ishga tushishdan qolgan yarim yig'ilgan fayllar
    fs.rmSync(this.workDir, { recursive: true, force: true });
    const every = (ms, fn) => {
      const timer = setInterval(() => {
        try {
          fn();
        } catch (err) {
          this.log('error', `Kamera agenti: ${errText(err)}`);
        }
      }, ms);
      timer.unref?.();
      this.timers.push(timer);
    };
    every(this.timing.tickMs, () => this.tick());
    every(this.timing.housekeepMs, () => void this.housekeep());
    every(this.timing.probeEveryMs, () => void this.probeIdleCameras());
    void this.housekeep();
    void this.pollLoop();
    this.probeSoon();
    this.log('info', `Kamera agenti ishga tushdi (${this.cameras.length} ta kamera)`);
    this.emitStatus();
  }

  async stop() {
    if (!this.running) return;
    this.running = false;
    this.controller?.abort();
    for (const wake of [...this.sleepers]) wake();
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
    if (this.probeTimer) {
      clearTimeout(this.probeTimer);
      this.probeTimer = null;
    }
    await Promise.all([...this.recorders.values()].map((r) => r.stop().catch(() => undefined)));
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.saveIndex();
    this.log('info', "Kamera agenti to'xtatildi");
    this.emitStatus();
  }

  /** Dastur yopilmoqda: ffmpeg jarayonlari darhol (sinxron) to'xtatiladi, indeks saqlanadi */
  killNow() {
    this.running = false;
    this.controller?.abort();
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
    for (const recorder of this.recorders.values()) recorder.kill();
    this.saveIndex();
  }

  trackPid(pid, alive) {
    if (alive) this.pids.add(pid);
    else this.pids.delete(pid);
    try {
      fs.mkdirSync(this.storageDir, { recursive: true });
      fs.writeFileSync(this.pidFile, JSON.stringify([...this.pids]), 'utf8');
    } catch {
      /* muhim emas */
    }
  }

  /** Kameralar ro'yxati o'zgardi (qo'shildi, tahrirlandi, o'chirildi) */
  setCameras(cameras) {
    const list = (Array.isArray(cameras) ? cameras : []).filter((c) => c && typeof c.id === 'string');
    const next = new Map(list.map((c) => [c.id, c]));
    for (const [id, recorder] of this.recorders) {
      const camera = next.get(id);
      // Manzil/oqim o'zgarsa yozuvchi yangidan yaratiladi (yangi papka — yangi vaqt chizig'i)
      if (!camera || JSON.stringify(cameraSignature(camera)) !== JSON.stringify(cameraSignature(recorder.camera))) {
        void recorder.stop();
        this.recorders.delete(id);
      } else {
        recorder.camera = camera;
      }
    }
    this.cameras = list;
    for (const rec of this.clips.values()) {
      if (rec.finalizedAt == null && OPEN_STATES.has(rec.state) && (!rec.cameraId || !next.has(rec.cameraId))) {
        rec.cameraId = this.cameraForTable(rec.tableId)?.id ?? rec.cameraId ?? null;
      }
    }
    this.urgent = true;
    if (this.running) {
      this.tick();
      this.probeSoon();
    }
    this.emitStatus();
  }

  probeSoon() {
    if (this.probeTimer) return;
    this.probeTimer = setTimeout(() => {
      this.probeTimer = null;
      void this.probeIdleCameras();
    }, 3000);
    this.probeTimer.unref?.();
  }

  cameraForTable(tableId) {
    return this.cameras.find((c) => Array.isArray(c.tableIds) && c.tableIds.includes(Number(tableId))) ?? null;
  }

  cameraDir(cameraId) {
    return path.join(this.camsDir, String(cameraId).replace(/[^A-Za-z0-9_-]/g, '_'));
  }

  recorderFor(camera) {
    let recorder = this.recorders.get(camera.id);
    if (!recorder) {
      recorder = new CameraRecorder({
        camera,
        getPassword: () => this.getPassword(camera.id),
        tools: this.tools,
        dir: this.cameraDir(camera.id),
        log: this.log,
        segmentSeconds: this.segmentSeconds,
        ffmpegMajor: this.ffmpegMajor,
        now: this.now,
        onPid: (pid, alive) => this.trackPid(pid, alive),
      });
      recorder.on('change', () => {
        this.urgent = true;
        this.emitStatus();
      });
      this.recorders.set(camera.id, recorder);
    }
    return recorder;
  }

  /* --------------------------------------------------------- Mahalliy indeks */

  loadIndex() {
    try {
      const data = JSON.parse(fs.readFileSync(this.indexFile, 'utf8'));
      for (const rec of Array.isArray(data?.clips) ? data.clips : []) {
        if (Number.isInteger(rec?.id) && rec.id > 0 && typeof rec.state === 'string') this.clips.set(rec.id, rec);
      }
    } catch {
      /* birinchi ishga tushish */
    }
  }

  saveIndex() {
    try {
      fs.mkdirSync(this.storageDir, { recursive: true });
      const tmp = `${this.indexFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, clips: [...this.clips.values()] }), 'utf8');
      fs.renameSync(tmp, this.indexFile);
    } catch (err) {
      this.log('error', `Kamera indeksini saqlab bo'lmadi: ${errText(err)}`);
    }
  }

  saveIndexSoon() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveIndex();
    }, 1000);
    this.saveTimer.unref?.();
  }

  /* --------------------------------------------------------------- Server */

  async api(method, route, { body, form, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
    const headers = { 'X-Camera-Token': this.token, Accept: 'application/json' };
    let payload;
    if (form) payload = form;
    else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetchWithTimeout(
      `${this.serverUrl}/api/camera-agent/${route}`,
      { method, headers, body: payload },
      timeoutMs,
      this.controller?.signal,
    );
    let json = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    if (res.status === 401) {
      const error = new Error('token bekor qilingan (401)');
      error.authFailed = true;
      error.status = 401;
      throw error;
    }
    if (!res.ok || !json || json.success !== true) {
      const error = new Error(`/api/camera-agent/${route.split('?')[0]}: HTTP ${res.status}${json?.code ? ` (${json.code})` : ''}`);
      error.status = res.status;
      error.code = json?.code ?? null;
      throw error;
    }
    return json.data;
  }

  sleep(ms) {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.sleepers.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      timer.unref?.();
      this.sleepers.add(done);
    });
  }

  async pollLoop() {
    let failures = 0;
    while (this.running) {
      try {
        const query = `?v=${encodeURIComponent(this.stateVersion || '')}&hold=${this.timing.holdMs}`;
        const data = await this.api('GET', `state${query}`, { timeoutMs: this.timing.holdMs + 15_000 });
        failures = 0;
        if (!this.connected || this.lastError) {
          this.connected = true;
          this.lastError = null;
          this.emitStatus();
        }
        this.applyState(data);
      } catch (err) {
        if (!this.running) break;
        failures += 1;
        this.connected = false;
        if (err.authFailed) {
          // Admin kompyuterni uzgan (token bekor qilingan) — yozish to'xtaydi
          this.authFailed = true;
          this.serverEnabled = false;
          this.lastError = 'Kompyuter serverdan uzilgan — kameralar sahifasida qayta ulang';
          this.tick();
        } else {
          this.lastError = `Server bilan aloqa yo'q: ${errText(err)}`;
        }
        this.emitStatus();
        await this.sleep(err.authFailed ? 60_000 : ERROR_BACKOFF_MS[Math.min(failures, ERROR_BACKOFF_MS.length) - 1]);
      }
    }
  }

  /** Server holati: ochiq o'yinlar (bo'laklar) va yuklash vazifalari */
  applyState(data) {
    if (!data || typeof data !== 'object') return;
    const serverNow = Date.parse(data.serverNow);
    if (Number.isFinite(serverNow)) this.clockOffsetMs = serverNow - this.now();
    this.stateVersion = typeof data.version === 'string' ? data.version.slice(0, 64) : '';
    const wasEnabled = this.serverEnabled;
    this.serverEnabled = data.enabled === true;
    this.authFailed = false;
    this.retentionDays = clampInt(data.retentionDays, 1, 90, 7);
    const maxPart = Number(data.maxPartBytes);
    this.maxPartBytes = Number.isFinite(maxPart) && maxPart >= 5 * MB ? maxPart : DEFAULT_MAX_PART_BYTES;

    let changed = false;
    const list = Array.isArray(data.clips) ? data.clips : [];
    const seen = new Set();
    for (const item of list) {
      const id = Number(item?.id);
      const startedAt = Date.parse(item?.startedAt);
      if (!Number.isInteger(id) || id <= 0 || !Number.isFinite(startedAt)) continue;
      seen.add(id);
      const endedAt = item.endedAt ? Date.parse(item.endedAt) : null;
      let rec = this.clips.get(id);
      if (!rec) {
        const tableId = Number(item.tableId);
        rec = {
          id,
          tableId,
          tableName: typeof item.tableName === 'string' ? item.tableName.slice(0, 100) : null,
          cameraId: this.cameraForTable(tableId)?.id ?? null,
          startedAt,
          endedAt: null,
          localStart: startedAt - this.clockOffsetMs,
          localEnd: null,
          state: 'pending',
          parts: null,
          recordedSeconds: 0,
          sizeBytes: 0,
          error: null,
          codec: null,
          reported: null,
          finalizedAt: null,
        };
        this.clips.set(id, rec);
        changed = true;
        this.log('info', `O'yin boshlandi: ${rec.tableName ?? `stol #${tableId}`} (bo'lak #${id})`);
      }
      if (!rec.cameraId && rec.finalizedAt == null) rec.cameraId = this.cameraForTable(rec.tableId)?.id ?? null;
      if (endedAt != null && Number.isFinite(endedAt) && rec.endedAt == null) {
        rec.endedAt = endedAt;
        rec.localEnd = endedAt - this.clockOffsetMs;
        changed = true;
      }
    }
    // Server endi kutmayotgan yozilmagan bo'laklar (o'yin bekor qilindi, video o'chirildi)
    if (list.length < MAX_STATE_CLIPS) {
      for (const rec of [...this.clips.values()]) {
        if (rec.finalizedAt == null && OPEN_STATES.has(rec.state) && !seen.has(rec.id)) {
          this.clips.delete(rec.id);
          changed = true;
        }
      }
    }

    for (const job of Array.isArray(data.jobs) ? data.jobs : []) {
      const clipId = Number(job?.clipId);
      const part = Number(job?.part);
      if (!Number.isInteger(clipId) || !Number.isInteger(part) || part < 0) continue;
      const key = `${clipId}:${part}`;
      if (this.jobKeys.has(key)) continue;
      const doneAt = this.jobDone.get(key);
      if (doneAt != null && this.now() < doneAt) continue;
      this.jobKeys.add(key);
      this.jobQueue.push({ clipId, part, key });
    }
    for (const [key, until] of this.jobDone) if (this.now() >= until) this.jobDone.delete(key);

    if (changed) {
      this.urgent = true;
      this.saveIndexSoon();
    }
    if (wasEnabled !== this.serverEnabled) this.urgent = true;
    this.tick();
    if (this.jobQueue.length > 0) void this.runJobs();
    this.emitStatus();
  }

  /* ---------------------------------------------------------- Asosiy sikl */

  tick() {
    this.watchDisk();
    this.reconcileRecorders();
    this.finalizeDue();
    void this.maybeReport();
  }

  /** Qaysi kamera yozishi kerak: ochiq o'yini (yoki tugaganiga 8 s bo'lmagan) bor stollar */
  reconcileRecorders() {
    const now = this.now();
    const wanted = new Set();
    if (this.running && this.serverEnabled && !this.authFailed && this.tools?.ffmpeg && !this.diskStopped) {
      for (const rec of this.clips.values()) {
        if (rec.finalizedAt != null || !OPEN_STATES.has(rec.state) || !rec.cameraId) continue;
        if (rec.localEnd != null && now > rec.localEnd + this.timing.postRollMs) continue;
        if (now - rec.localStart > MAX_OPEN_MS) continue;
        wanted.add(rec.cameraId);
      }
    }
    for (const camera of this.cameras) {
      if (wanted.has(camera.id)) this.recorderFor(camera).start();
      else {
        const recorder = this.recorders.get(camera.id);
        if (recorder && (recorder.wanted || recorder.child)) void recorder.stop();
      }
    }
  }

  segmentsOf(cameraId) {
    if (!cameraId) return [];
    const recorder = this.recorders.get(cameraId);
    return seg.listSegments(this.cameraDir(cameraId), { activeRunDir: recorder?.activeRunDir() ?? null, now: this.now() });
  }

  /** Tugagan o'yinlar: yozuv qismlarga bo'linadi va serverga ro'yxati beriladi */
  finalizeDue() {
    const now = this.now();
    for (const rec of this.clips.values()) {
      if (rec.finalizedAt != null || !OPEN_STATES.has(rec.state) || rec.localEnd == null) continue;
      if (now < rec.localEnd + this.timing.finalizeAfterMs) continue;
      this.finalize(rec);
    }
  }

  finalize(rec) {
    const camera = (rec.cameraId && this.cameras.find((c) => c.id === rec.cameraId)) || this.cameraForTable(rec.tableId);
    if (!rec.cameraId && camera) rec.cameraId = camera.id;
    const pieces = rec.cameraId ? seg.coverage(this.segmentsOf(rec.cameraId), rec.localStart, rec.localEnd) : [];
    const recorder = rec.cameraId ? this.recorders.get(rec.cameraId) : null;
    rec.finalizedAt = this.now();
    const parts = pieces.length ? seg.planParts(pieces, rec.localStart, this.maxPartBytes) : [];
    if (parts.length === 0) {
      rec.state = 'missing';
      rec.parts = null;
      rec.recordedSeconds = 0;
      rec.sizeBytes = 0;
      if (!camera) rec.error = 'no_camera';
      else if (!this.tools?.ffmpeg) rec.error = 'ffmpeg_missing';
      else if (!this.serverEnabled) rec.error = 'recording_disabled';
      else if (this.diskStopped) rec.error = 'disk_full';
      else rec.error = (recorder?.lastError || 'not_recorded').slice(0, 300);
      this.log('warn', `O'yin videosi yozilmadi (bo'lak #${rec.id}): ${rec.error}`);
    } else {
      const sum = seg.summarize(pieces);
      rec.state = 'recorded';
      rec.parts = parts;
      rec.recordedSeconds = sum.recordedSeconds;
      rec.sizeBytes = sum.sizeBytes;
      rec.error = null;
      rec.codec = recorder?.info?.codec ?? rec.codec ?? null;
      this.log('info', `O'yin videosi tayyor (bo'lak #${rec.id}): ${Math.round(sum.recordedSeconds / 60)} daq, ${parts.length} qism`);
    }
    this.urgent = true;
    this.saveIndexSoon();
  }

  /** Yozilayotgan o'yinlar: necha soniya yozildi (admin panelida va botda «yozilmoqda») */
  updateProgress() {
    const now = this.now();
    const cache = new Map();
    let changed = false;
    for (const rec of this.clips.values()) {
      if (rec.finalizedAt != null || !OPEN_STATES.has(rec.state) || !rec.cameraId) continue;
      if (!cache.has(rec.cameraId)) cache.set(rec.cameraId, this.segmentsOf(rec.cameraId));
      const pieces = seg.coverage(cache.get(rec.cameraId), rec.localStart, Math.min(now, rec.localEnd ?? now));
      if (pieces.length === 0) {
        const lastError = this.diskStopped ? 'disk_full' : this.recorders.get(rec.cameraId)?.lastError ?? null;
        if (lastError !== rec.error) {
          rec.error = lastError;
          changed = true;
        }
        continue;
      }
      const sum = seg.summarize(pieces);
      if (rec.state !== 'recording' || rec.recordedSeconds !== sum.recordedSeconds) {
        rec.state = 'recording';
        rec.recordedSeconds = sum.recordedSeconds;
        rec.sizeBytes = sum.sizeBytes;
        rec.error = null;
        changed = true;
      }
    }
    if (changed) this.saveIndexSoon();
  }

  async maybeReport() {
    if (!this.running || this.reporting || this.authFailed) return;
    const now = this.now();
    const since = now - this.lastReportAt;
    let open = false;
    for (const rec of this.clips.values()) {
      if (rec.finalizedAt == null && OPEN_STATES.has(rec.state)) {
        open = true;
        break;
      }
    }
    const progressDue = open && now - this.lastProgressAt >= this.timing.progressEveryMs;
    if (!(this.urgent && since >= this.timing.reportGapMs) && !progressDue && since < this.timing.heartbeatMs) return;
    await this.report({ progress: progressDue });
  }

  cameraReport() {
    return this.cameras.slice(0, 64).map((camera) => {
      const st = this.recorders.get(camera.id)?.status();
      const reachable = this.reachable.get(camera.id);
      // Sinov kamerasi (lavfi) tarmoqqa bog'liq emas — xato bo'lmasa doim «ulangan»
      const idleOnline = camera.vendor === 'test' ? !st?.lastError : reachable?.ok ?? false;
      const online = st?.recording ? true : st?.online ?? idleOnline;
      const lastError = st?.recording ? null : st?.lastError ?? (reachable && !reachable.ok ? reachable.error : null);
      const host = camera.vendor === 'test' ? 'test' : camera.vendor === 'custom' ? camera.host : `${camera.host}:${camera.port}`;
      const audio = camera.audio === false ? 'off' : st?.audio ?? null;
      return {
        id: camera.id.slice(0, 64),
        name: String(camera.name).slice(0, 100),
        vendor: camera.vendor,
        host: String(host || '').slice(0, 255),
        tableIds: (camera.tableIds ?? []).slice(0, 64),
        online: Boolean(online),
        recording: Boolean(st?.recording),
        ...(lastError ? { lastError: String(lastError).slice(0, 300) } : {}),
        ...(st?.codec ? { codec: String(st.codec).slice(0, 20) } : {}),
        ...(st?.width ? { width: st.width } : {}),
        ...(st?.height ? { height: st.height } : {}),
        ...(audio ? { audio } : {}),
        ...(st?.audioCodec ? { audioCodec: String(st.audioCodec).slice(0, 20) } : {}),
      };
    });
  }

  async report({ progress = false } = {}) {
    if (this.reporting) return;
    this.reporting = true;
    const startedAt = this.now();
    try {
      this.updateProgress();
      const changed = [];
      for (const rec of this.clips.values()) {
        if (rec.state === 'pending') continue;
        // Yozilayotgan bo'lak — faqat navbatdagi «progress» hisobotida (har 15 s)
        if (rec.state === 'recording' && !progress && rec.reported?.startsWith('recording|')) continue;
        const key = reportKey(rec);
        if (key !== rec.reported) changed.push({ rec, key });
        if (changed.length >= 500) break;
      }
      const body = {
        agentVersion: this.agentVersion,
        hostname: this.hostname,
        ffmpeg: this.tools?.ffmpeg
          ? { ok: true, ...(this.ffmpegVersion ? { version: String(this.ffmpegVersion).slice(0, 80) } : {}) }
          : { ok: false, error: 'FFmpeg topilmadi' },
        ...(this.disk ? { disk: this.disk } : {}),
        cameras: this.cameraReport(),
        clips: changed.map(({ rec }) => ({
          id: rec.id,
          state: rec.state === 'lost' ? 'failed' : rec.state,
          recordedSeconds: Math.max(0, Math.round(rec.recordedSeconds || 0)),
          sizeBytes: Math.max(0, Math.round(rec.sizeBytes || 0)),
          ...(rec.state === 'lost' ? { error: 'data_lost' } : rec.error ? { error: String(rec.error).slice(0, 300) } : {}),
          ...(rec.state === 'recorded' && Array.isArray(rec.parts) ? { parts: rec.parts } : {}),
        })),
        inventory: [...this.clips.values()].filter((rec) => rec.state !== 'lost').map((rec) => rec.id).slice(0, 5000),
      };
      // Yuborish paytida yangi o'zgarish bo'lsa (urgent qayta yoqiladi) — u yo'qolmaydi
      this.urgent = false;
      const data = await this.api('POST', 'report', { body });
      for (const { rec, key } of changed) {
        rec.reported = key;
        if (rec.state === 'lost') this.clips.delete(rec.id);
      }
      const drop = Array.isArray(data?.drop) ? data.drop.map(Number).filter(Number.isInteger) : [];
      for (const id of drop) {
        const rec = this.clips.get(id);
        if (rec && rec.finalizedAt == null && OPEN_STATES.has(rec.state)) continue;
        this.clips.delete(id);
      }
      this.lastReportAt = startedAt;
      if (progress) this.lastProgressAt = startedAt;
      this.saveIndexSoon();
      if (drop.length > 0) void this.housekeep();
    } catch (err) {
      if (err.authFailed) this.authFailed = true;
      this.urgent = true;
      this.lastReportAt = startedAt;
      this.log('warn', `Kamera hisobotini yuborib bo'lmadi: ${errText(err)}`);
    } finally {
      this.reporting = false;
    }
  }

  /* ----------------------------------------------------- Qismlarni yuklash */

  async runJobs() {
    if (this.jobActive || !this.running) return;
    while (this.running && this.jobQueue.length > 0) {
      const job = this.jobQueue.shift();
      this.jobActive = job;
      this.emitStatus();
      let retryAfter = this.timing.doneTtlMs;
      try {
        const result = await this.uploadPart(job);
        this.lastUpload = { at: new Date(this.now()).toISOString(), clipId: job.clipId, part: job.part, result };
        if (result === 'busy') retryAfter = this.timing.retryJobMs;
      } catch (err) {
        if (!this.running) break;
        retryAfter = this.timing.retryJobMs;
        this.lastUpload = { at: new Date(this.now()).toISOString(), clipId: job.clipId, part: job.part, result: 'error', error: errText(err).slice(0, 200) };
        this.log('warn', `Video qismini yuklab bo'lmadi (bo'lak #${job.clipId}, ${job.part + 1}-qism): ${errText(err)}`);
      } finally {
        this.jobKeys.delete(job.key);
        this.jobDone.set(job.key, this.now() + retryAfter);
        this.jobActive = null;
        this.emitStatus();
      }
    }
  }

  /** @param {boolean} [evicted]  disk chegarasi sababli o'zimiz o'chirdik (alohida log yoziladi) */
  markLost(clipId, evicted = false) {
    const rec = this.clips.get(clipId);
    const base = rec ?? { id: clipId, tableId: null, tableName: null, cameraId: null, startedAt: null, endedAt: null, localStart: null, localEnd: null, codec: null, finalizedAt: this.now() };
    this.clips.set(clipId, { ...base, state: 'lost', parts: null, recordedSeconds: 0, sizeBytes: 0, error: 'data_lost', reported: null });
    this.urgent = true;
    this.saveIndexSoon();
    if (!evicted) this.log('warn', `Bo'lak #${clipId} yozuvi kompyuterda topilmadi — serverga xabar qilinadi`);
  }

  /**
   * Yozish paytida bo'sh joy kuzatuvi: juda kam qolsa — darhol tozalash; videolarni o'chirish
   * ham yetmasa yangi yozuv to'xtaydi (kompyuter va kassa dasturi ishlashda davom etsin).
   */
  watchDisk() {
    const now = this.now();
    if (this.diskCheckedAt != null && now - this.diskCheckedAt < DISK_WATCH_MS) return;
    this.diskCheckedAt = now;
    const free = this.freeSpace(this.storageDir);
    if (free == null) return;
    if (free < CRITICAL_FREE_BYTES && [...this.clips.values()].some((rec) => rec.state === 'recorded')) void this.housekeep();
    this.setDiskStopped(free);
  }

  /** Yozuvni to'xtatish / qayta yoqish (oraliq bilan — chegarada «sakrab» turmasin) */
  setDiskStopped(free) {
    const stop = this.diskStopped ? free < STOP_FREE_BYTES * 2 : free < STOP_FREE_BYTES;
    if (stop === this.diskStopped) return;
    this.diskStopped = stop;
    this.urgent = true;
    if (this.disk) this.disk = { ...this.disk, stopped: stop };
    this.log(
      stop ? 'error' : 'info',
      stop
        ? `Diskda joy qolmadi (${Math.round(free / MB)} MB) — kamera yozuvi to'xtatildi`
        : "Diskda joy bo'shadi — kamera yozuvi qayta yoqildi",
    );
    this.emitStatus();
  }

  /** Bo'lak fayli: boshlang'ich vaqt belgisi, tasvir boshi, ovoz yo'lagi bormi */
  async segmentInfo(file) {
    const cached = this.segCache.get(file);
    if (cached) return cached;
    const value = await ff.probeSegment(this.tools, file);
    if (this.segCache.size > 5000) this.segCache.clear();
    // Aniqlab bo'lmagan natija (vaqtinchalik xato) keshlanmaydi — keyingi safar qayta so'raladi
    if (typeof value.audio === 'boolean') this.segCache.set(file, value);
    return value;
  }

  /** Bitta qism: yig'ish (MP4) -> kerak bo'lsa kichraytirish -> 4 MB lik bo'laklarda yuklash */
  async uploadPart(job) {
    if (!this.tools?.ffmpeg) throw new Error('FFmpeg topilmadi');
    const rec = this.clips.get(job.clipId);
    const part = rec?.state === 'recorded' && Array.isArray(rec.parts) ? rec.parts[job.part] : null;
    if (!rec || !part) {
      // Server bu qismni kutyapti, lekin kompyuterda yozuvi yo'q (o'chgan yoki dastur qayta o'rnatilgan)
      this.markLost(job.clipId);
      return 'lost';
    }
    const from = rec.localStart + part.startSec * 1000;
    const to = from + part.durationSec * 1000;
    const pieces = seg.coverage(this.segmentsOf(rec.cameraId), from, to);
    if (pieces.length === 0) {
      this.markLost(rec.id);
      return 'lost';
    }
    for (const piece of pieces) {
      const info = await this.segmentInfo(piece.file);
      piece.tsStart = info.start;
      piece.videoStart = info.videoStart;
      piece.audio = info.audio;
    }

    await fsp.mkdir(this.workDir, { recursive: true });
    const created = [];
    try {
      let file = path.join(this.workDir, `clip-${rec.id}-${job.part}-${this.now()}.mp4`);
      created.push(file);
      const built = await ff.buildPart(this.tools, pieces, file, { codec: rec.codec });
      if (!built.ok) throw new Error(`videoni yig'ib bo'lmadi: ${built.error}`);
      let size = built.sizeBytes;
      let info = await ff.probe(this.tools, file);
      if (size > this.maxPartBytes) {
        // Kamera bitreyti juda yuqori — qism chegaraga sig'adigan H.264 ga qayta siqiladi
        const smaller = file.replace(/\.mp4$/, '-h264.mp4');
        created.push(smaller);
        const shrunk = await ff.shrinkPart(this.tools, file, smaller, info?.durationSec ?? part.durationSec, this.maxPartBytes, {
          audio: info?.audio !== false,
        });
        if (!shrunk.ok) throw new Error(`videoni kichraytirib bo'lmadi: ${shrunk.error}`);
        if (shrunk.sizeBytes > this.maxPartBytes) throw new Error('qism Telegram chegarasidan katta');
        file = smaller;
        size = shrunk.sizeBytes;
        info = await ff.probe(this.tools, file);
      }

      let begin;
      try {
        begin = await this.api('POST', 'uploads', {
          body: {
            clipId: rec.id,
            part: job.part,
            sizeBytes: size,
            durationSec: Math.round((info?.durationSec ?? part.durationSec) * 10) / 10,
            ...(info?.width ? { width: info.width } : {}),
            ...(info?.height ? { height: info.height } : {}),
          },
        });
      } catch (err) {
        if (['already_uploaded', 'not_requested', 'bot_disabled', 'unknown_part'].includes(err.code)) return 'skipped';
        if (err.status === 429) return 'busy';
        throw err;
      }

      let chunkBytes = Math.min(clampInt(begin?.chunkBytes, MIN_CHUNK_BYTES, 8 * MB, 4 * MB), this.chunkLimit ?? Infinity);
      const handle = await fsp.open(file, 'r');
      try {
        let offset = 0;
        let attempts = 0;
        while (offset < size) {
          const length = Math.min(chunkBytes, size - offset);
          const buffer = Buffer.alloc(length);
          const { bytesRead } = await handle.read(buffer, 0, length, offset);
          if (bytesRead !== length) throw new Error("faylni o'qib bo'lmadi");
          const form = new FormData();
          form.append('chunk', new Blob([buffer]), 'chunk.bin');
          try {
            const res = await this.api('PUT', `uploads/${encodeURIComponent(begin.uploadId)}?offset=${offset}`, {
              form,
              timeoutMs: CHUNK_TIMEOUT_MS,
            });
            const received = Number(res?.received);
            if (!Number.isInteger(received) || received < 0 || received > size) throw new Error('server javobi kutilmagan');
            offset = received;
            attempts = 0;
          } catch (err) {
            // Server oldidagi proksi bo'lakni katta deb rad etdi (413) — kichraytirib qayta yuboriladi
            if (err.status === 413 && chunkBytes > MIN_CHUNK_BYTES && this.running) {
              chunkBytes = Math.max(MIN_CHUNK_BYTES, Math.floor(chunkBytes / 2));
              this.chunkLimit = chunkBytes;
              this.log('warn', `Server bo'lakni katta deb rad etdi (413) — bo'lak ${Math.round(chunkBytes / 1024)} KB ga kichraytirildi`);
              continue;
            }
            attempts += 1;
            if (err.authFailed || err.status === 404 || attempts >= 4 || !this.running) throw err;
            await this.sleep(2000 * attempts);
          }
        }
      } finally {
        await handle.close();
      }
      await this.api('POST', `uploads/${encodeURIComponent(begin.uploadId)}/complete`, { timeoutMs: 60_000 });
      const sound = info?.audio === true ? 'ovoz bilan' : info?.audio === false ? 'ovozsiz' : null;
      this.log('info', `Video qismi yuklandi (bo'lak #${rec.id}, ${job.part + 1}-qism, ${(size / MB).toFixed(1)} MB${sound ? `, ${sound}` : ''})`);
      return 'uploaded';
    } finally {
      for (const file of created) await fsp.rm(file, { force: true }).catch(() => undefined);
    }
  }

  /* ---------------------------------------------- Tozalash va disk chegarasi */

  /** Saqlanishi kerak bo'lgan vaqt oraliqlari (kamera bo'yicha) */
  keepRanges() {
    const now = this.now();
    const ranges = new Map();
    const add = (cameraId, from, to) => {
      if (!cameraId || !Number.isFinite(from) || !Number.isFinite(to)) return;
      if (!ranges.has(cameraId)) ranges.set(cameraId, []);
      ranges.get(cameraId).push({ from, to });
    };
    for (const rec of this.clips.values()) {
      if (rec.finalizedAt == null && OPEN_STATES.has(rec.state)) {
        add(rec.cameraId, rec.localStart - 5000, (rec.localEnd ?? now) + this.timing.postRollMs + 60_000);
      } else if (rec.state === 'recorded') {
        add(rec.cameraId, rec.localStart, rec.localEnd);
      }
    }
    return ranges;
  }

  async housekeep() {
    if (this.housekeeping) return this.housekeeping;
    this.housekeeping = (async () => {
      const now = this.now();
      const retentionMs = this.retentionDays * DAY_MS;
      let changed = false;
      for (const rec of [...this.clips.values()]) {
        if (rec.finalizedAt == null || rec.state === 'lost') continue;
        const end = rec.localEnd ?? rec.localStart ?? rec.finalizedAt;
        const stale = rec.state === 'recorded' ? end + retentionMs + 60 * 60_000 < now : rec.reported === reportKey(rec) && rec.finalizedAt + KEEP_EMPTY_MS < now;
        if (stale) {
          this.clips.delete(rec.id);
          changed = true;
        }
      }

      const ranges = this.keepRanges();
      let usedBytes = 0;
      const perCamera = new Map();
      let dirs = [];
      try {
        dirs = fs.readdirSync(this.camsDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
      } catch {
        dirs = [];
      }
      for (const name of dirs) {
        const camera = this.cameras.find((c) => path.basename(this.cameraDir(c.id)) === name);
        const cameraId = camera?.id ?? name;
        const recorder = camera ? this.recorders.get(camera.id) : null;
        const dir = path.join(this.camsDir, name);
        const segments = seg.listSegments(dir, { activeRunDir: recorder?.activeRunDir() ?? null, now });
        const remove = new Set(seg.segmentsToDelete(segments, ranges.get(cameraId) ?? [], { now, keepRecentMs: this.timing.keepRecentMs }).map((s) => s.file));
        for (const file of remove) await fsp.rm(file, { force: true }).catch(() => undefined);
        const kept = segments.filter((s) => !remove.has(s.file));
        usedBytes += kept.reduce((n, s) => n + s.size, 0);
        perCamera.set(cameraId, { dir, kept });
        removeEmptyRuns(dir, recorder?.activeRunDir() ?? null);
      }

      /*
       * Disk chegarasi: eng eski tugagan o'yinlar birinchi (yozilayotganlar hech qachon).
       *  - kvota oshsa yoki disk juda to'lsa (CRITICAL_FREE) — eng eskisidan boshlab istalgan video;
       *  - diskda joy kam bo'lsa (MIN_FREE) — faqat FRESH_KEEP dan eski videolar.
       */
      let freeBytes = this.freeSpace(this.storageDir);
      const endOf = (rec) => rec.localEnd ?? rec.finalizedAt ?? 0;
      const mustEvict = (rec) => {
        if (usedBytes > this.quotaBytes) return true;
        if (freeBytes == null || freeBytes >= MIN_FREE_BYTES) return false;
        return freeBytes < CRITICAL_FREE_BYTES || now - endOf(rec) >= FRESH_KEEP_MS;
      };
      const evictable = [...this.clips.values()].filter((rec) => rec.state === 'recorded').sort((a, b) => endOf(a) - endOf(b));
      for (const rec of evictable) {
        if (!mustEvict(rec)) continue;
        const why = usedBytes > this.quotaBytes ? "video uchun ajratilgan joy to'ldi" : 'diskda joy kam';
        this.markLost(rec.id, true);
        changed = true;
        this.log('warn', `Disk chegarasi (${why}): o'yin videosi o'chirildi (bo'lak #${rec.id})`);
        const info = perCamera.get(rec.cameraId);
        if (!info) continue;
        const rangesNow = this.keepRanges().get(rec.cameraId) ?? [];
        const remove = seg.segmentsToDelete(info.kept, rangesNow, { now, keepRecentMs: 0 });
        for (const s of remove) {
          await fsp.rm(s.file, { force: true }).catch(() => undefined);
          usedBytes -= s.size;
          if (freeBytes != null) freeBytes += s.size;
        }
        const removed = new Set(remove.map((s) => s.file));
        info.kept = info.kept.filter((s) => !removed.has(s.file));
      }
      if (freeBytes != null) this.setDiskStopped(freeBytes);
      this.disk = {
        ...(freeBytes != null ? { freeBytes } : {}),
        usedBytes: Math.max(0, usedBytes),
        quotaBytes: this.quotaBytes,
        low: freeBytes != null && freeBytes < MIN_FREE_BYTES,
        stopped: this.diskStopped,
      };
      if (changed) {
        this.urgent = true;
        this.saveIndexSoon();
      }
      this.emitStatus();
    })()
      .catch((err) => this.log('error', `Kamera yozuvlarini tozalashda xato: ${errText(err)}`))
      .finally(() => {
        this.housekeeping = null;
      });
    return this.housekeeping;
  }

  /* ------------------------------------------------- Kamera ulanishini kuzatish */

  /** Yozmayotgan kameralar: RTSP porti ochiqmi (yengil TCP tekshiruv, kadr olinmaydi) */
  async probeIdleCameras() {
    if (!this.running || !this.serverEnabled) return;
    let changed = false;
    for (const camera of this.cameras) {
      if (camera.vendor === 'test') continue;
      if (this.recorders.get(camera.id)?.recording) continue;
      const target = camera.vendor === 'custom' ? splitHost(safeHost(camera.url), 554) : { host: camera.host, port: camera.port || 554 };
      if (!target.host) continue;
      const ok = await tcpReachable(target.host, target.port, 3000);
      const prev = this.reachable.get(camera.id);
      const next = { ok, error: ok ? null : "Kameraga ulanib bo'lmadi (IP manzil, tarmoq yoki kamera o'chiq)", at: this.now() };
      if (!prev || prev.ok !== ok) changed = true;
      this.reachable.set(camera.id, next);
    }
    if (changed) {
      this.urgent = true;
      this.emitStatus();
    }
  }

  /* ----------------------------------------------------------------- Holat */

  status() {
    let recording = 0;
    let waiting = 0;
    let recorded = 0;
    for (const rec of this.clips.values()) {
      if (rec.finalizedAt == null && OPEN_STATES.has(rec.state)) {
        if (rec.state === 'recording') recording += 1;
        else waiting += 1;
      } else if (rec.state === 'recorded') recorded += 1;
    }
    const cameras = this.cameraReport();
    return {
      running: this.running,
      connected: this.connected,
      authFailed: this.authFailed,
      lastError: this.lastError,
      serverEnabled: this.serverEnabled,
      retentionDays: this.retentionDays,
      ffmpeg: { ok: Boolean(this.tools?.ffmpeg), version: this.ffmpegVersion },
      disk: this.disk,
      storageDir: this.storageDir,
      cameras: cameras.map((c) => ({
        id: c.id,
        online: c.online,
        recording: c.recording,
        lastError: c.lastError ?? null,
        codec: c.codec ?? null,
        width: c.width ?? null,
        height: c.height ?? null,
        audio: c.audio ?? null,
        audioCodec: c.audioCodec ?? null,
      })),
      clips: { recording, waiting, recorded },
      uploads: { queued: this.jobQueue.length, active: Boolean(this.jobActive), last: this.lastUpload },
    };
  }

  emitStatus() {
    if (this.statusTimer) return;
    this.statusTimer = setTimeout(() => {
      this.statusTimer = null;
      this.emit('status', this.status());
    }, 250);
    this.statusTimer.unref?.();
  }
}

/** Yozuvchini qayta yaratishni talab qiladigan maydonlar (ovozni yoqish/o'chirish ham) */
function cameraSignature(camera) {
  return [camera.vendor, camera.host, camera.port, camera.channel, camera.stream, camera.username, camera.url, camera.passwordVersion ?? 0, camera.audio !== false];
}

function splitHost(hostPort, defaultPort) {
  const m = /^\[?([^\]]+?)\]?(?::(\d+))?$/.exec(String(hostPort || ''));
  return m ? { host: m[1], port: Number(m[2] || defaultPort) } : { host: '', port: defaultPort };
}

function tcpReachable(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

/**
 * Oldingi ishga tushishdan qolgan ffmpeg jarayonlarini to'xtatadi. PID boshqa dasturga
 * berilgan bo'lishi mumkin — shuning uchun faqat jarayon nomi ffmpeg bo'lsa.
 */
function killStaleFfmpeg(pidFile, log) {
  let pids = [];
  try {
    pids = JSON.parse(fs.readFileSync(pidFile, 'utf8'));
  } catch {
    return;
  }
  for (const pid of Array.isArray(pids) ? pids : []) {
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) continue;
    try {
      process.kill(pid, 0);
    } catch {
      continue; // allaqachon yo'q
    }
    let name = '';
    try {
      name = process.platform === 'win32'
        ? execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 5000 }).toString('utf8')
        : execFileSync('ps', ['-p', String(pid), '-o', 'comm='], { timeout: 5000 }).toString('utf8');
    } catch {
      name = '';
    }
    if (!/ffmpeg/i.test(name)) continue;
    try {
      process.kill(pid, 'SIGKILL');
      log('warn', `Qolib ketgan ffmpeg jarayoni to'xtatildi (PID ${pid})`);
    } catch {
      /* ruxsat yo'q */
    }
  }
  try {
    fs.rmSync(pidFile, { force: true });
  } catch {
    /* muhim emas */
  }
}

function diskFree(dir) {
  try {
    const st = fs.statfsSync(dir);
    return Number(st.bavail) * Number(st.bsize);
  } catch {
    return null;
  }
}

function removeEmptyRuns(cameraDir, activeRunDir) {
  let runs = [];
  try {
    runs = fs.readdirSync(cameraDir, { withFileTypes: true }).filter((e) => e.isDirectory());
  } catch {
    return;
  }
  for (const run of runs) {
    const dir = path.join(cameraDir, run.name);
    if (activeRunDir && path.resolve(activeRunDir) === path.resolve(dir)) continue;
    try {
      if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
    } catch {
      /* band */
    }
  }
}

module.exports = { CameraAgent, DEFAULT_QUOTA_BYTES, MIN_FREE_BYTES, CRITICAL_FREE_BYTES, STOP_FREE_BYTES, FRESH_KEEP_MS, reportKey };
