'use strict';

/**
 * KAMERALAR (sinov rejimi) — o'yin videolarini shu kompyuter yozadi.
 *
 * Kassa kompyuteri kameralar bilan bir tarmoqda: o'yin boshlanishi bilan stol kamerasi
 * yozishni boshlaydi, tugagach to'xtaydi. Video kompyuterda qoladi va faqat mijoz botda
 * so'raganda serverga (u yerdan Telegramga) yuboriladi. Dvigatel — bridge/lib/cameras
 * (yig'ishda dastur ichiga ko'chiriladi: scripts/sync-bridge.cjs -> bridge-lib/).
 *
 * XAVFSIZLIK:
 *  - Agent tokeni va kamera parollari Windows DPAPI (safeStorage) bilan shifrlanadi va
 *    sahifaga HECH QACHON qaytarilmaydi (sahifa faqat «parol saqlangan» belgisini ko'radi).
 *  - Kamera manzili (IP, port, ishlab chiqaruvchi, kanal) o'zgarsa saqlangan parol
 *    O'CHIRILADI: saytdagi xato (XSS) manzilni o'z serveriga burib parolni o'g'irlay olmaydi.
 *  - FFmpeg yo'li faqat tizim oynasida foydalanuvchi tanlagan fayldan olinadi — sahifa
 *    ixtiyoriy dasturni ishga tushira olmaydi. FFmpeg faqat tarmoq protokollari bilan ishlaydi.
 *  - Barcha IPC faqat dasturning o'z oynasidan (asosiy freym, o'z domeni) qabul qilinadi;
 *    kamera sinovi chastotasi cheklangan.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { app, ipcMain, safeStorage, dialog, shell, powerSaveBlocker } = require('electron');

/** Kamera dvigatelini yuklaydi: o'rnatilgan dasturda ichki nusxa, ishlab chiqishda repo */
function loadEngine() {
  const candidates = [path.join(__dirname, 'bridge-lib', 'cameras')];
  if (!app.isPackaged) candidates.push(path.join(__dirname, '..', 'bridge', 'lib', 'cameras'));
  let lastError = null;
  for (const dir of candidates) {
    try {
      // eslint-disable-next-line global-require, import/no-dynamic-require
      return require(path.join(dir, 'index.js'));
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error('kamera dvigateli topilmadi');
}

const TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;
const CAMERA_ID_RE = /^cam_[A-Za-z0-9]{10,32}$/;
const MAX_CAMERAS = 32;
const TEST_MIN_GAP_MS = 3000;
const GB = 1024 ** 3;
const MIN_QUOTA_GB = 5;
const MAX_QUOTA_GB = 4000;
const DEFAULT_QUOTA_GB = 100;

/** Saqlangan parolni yaroqsiz qiladigan maydonlar (manzil boshqa kameraga burilmasin) */
const TARGET_FIELDS = ['vendor', 'host', 'port', 'channel', 'url', 'username'];
const sameTarget = (a, b) => TARGET_FIELDS.every((key) => String(a?.[key] ?? '') === String(b?.[key] ?? ''));

/** Sahifaga ko'rsatiladigan kamera — parolsiz */
const publicCamera = (camera) => ({
  id: camera.id,
  name: camera.name,
  vendor: camera.vendor,
  host: camera.vendor === 'custom' || camera.vendor === 'test' ? '' : camera.host,
  port: camera.port,
  channel: camera.channel,
  stream: camera.stream,
  username: camera.username,
  url: camera.url,
  tableIds: camera.tableIds,
  hasPassword: typeof camera.passwordSealed === 'string' && camera.passwordSealed.length > 0,
});

/**
 * Kamerani saqlash qoidasi (sof funksiya — testlanadi).
 * @param {object[]} cameras   joriy ro'yxat (shifrlangan parollar bilan)
 * @param {object} normalized  normalizeCamera() natijasi
 * @param {string|null} password  yangi parol (null — o'zgartirmaslik)
 * @param {(text: string) => string} seal
 * @returns {{ cameras: object[], camera: object, passwordCleared: boolean }}
 */
function upsertCamera(cameras, normalized, password, seal, makeId = () => `cam_${crypto.randomBytes(9).toString('hex')}`) {
  const list = cameras.map((c) => ({ ...c }));
  const existing = normalized.id ? list.find((c) => c.id === normalized.id) : null;
  if (normalized.id && !existing) throw new Error('kamera topilmadi');
  if (!existing && list.length >= MAX_CAMERAS) throw new Error(`ko'pi bilan ${MAX_CAMERAS} ta kamera`);
  const camera = { ...normalized, id: existing ? existing.id : makeId() };
  let passwordCleared = false;
  if (typeof password === 'string') {
    camera.passwordSealed = password ? seal(password.slice(0, 128)) : '';
    camera.passwordVersion = (existing?.passwordVersion ?? 0) + 1;
  } else if (existing && sameTarget(existing, camera)) {
    camera.passwordSealed = existing.passwordSealed ?? '';
    camera.passwordVersion = existing.passwordVersion ?? 0;
  } else {
    passwordCleared = Boolean(existing?.passwordSealed);
    camera.passwordSealed = '';
    camera.passwordVersion = (existing?.passwordVersion ?? 0) + 1;
  }
  // Bitta stol — bitta kamera: boshqa kameralardan shu stollar olib tashlanadi
  const taken = new Set(camera.tableIds);
  for (const other of list) {
    if (other.id !== camera.id) other.tableIds = (other.tableIds ?? []).filter((id) => !taken.has(id));
  }
  const index = list.findIndex((c) => c.id === camera.id);
  if (index >= 0) list[index] = camera;
  else list.push(camera);
  return { cameras: list, camera, passwordCleared };
}

/**
 * @param {object} options
 * @param {string} options.appUrl
 * @param {() => Electron.BrowserWindow|null} options.getWindow
 * @param {(event: Electron.IpcMainEvent) => boolean} options.isTrusted
 * @param {(enabled: boolean) => void} [options.onEnabledChange]
 */
function initCameras({ appUrl, getWindow, isTrusted, onEnabledChange }) {
  const dir = path.join(app.getPath('userData'), 'cameras');
  const configFile = path.join(dir, 'cameras.json');
  const logFile = path.join(dir, 'cameras.log');
  const storageDir = path.join(dir, 'recordings');

  let engine = null;
  let engineError = null;
  try {
    engine = loadEngine();
  } catch (err) {
    engineError = err instanceof Error ? err.message : String(err);
  }

  let agent = null;
  let tools = null;
  let ffmpegVersion = null;
  let lastTestAt = 0;
  let blockerId = null;
  let lastAgentStatus = null;

  /* ------------------------------------------------------------ Log fayli */

  const log = (level, message) => {
    if (level === 'debug') return;
    try {
      fs.mkdirSync(dir, { recursive: true });
      try {
        if (fs.statSync(logFile).size > 2 * 1024 * 1024) fs.renameSync(logFile, `${logFile}.1`);
      } catch {
        /* fayl hali yo'q */
      }
      const text = engine ? engine.redactUrl(String(message)) : String(message);
      fs.appendFileSync(logFile, `[${new Date().toISOString()}] [${level.toUpperCase()}] ${text}\n`);
    } catch {
      /* diskka yozib bo'lmasa — jim */
    }
  };

  /* ------------------------------------------------------ Shifrlangan sozlama */

  const canEncrypt = () => {
    try {
      return safeStorage.isEncryptionAvailable();
    } catch {
      return false;
    }
  };
  const seal = (text) => safeStorage.encryptString(String(text)).toString('base64');
  const open = (text) => safeStorage.decryptString(Buffer.from(String(text), 'base64'));

  const readConfig = () => {
    try {
      const data = JSON.parse(fs.readFileSync(configFile, 'utf8'));
      return data && typeof data === 'object' ? data : {};
    } catch {
      return {};
    }
  };

  const writeConfig = (data) => {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${configFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, configFile);
  };

  const cameraList = () => (Array.isArray(readConfig().cameras) ? readConfig().cameras.filter((c) => c && CAMERA_ID_RE.test(c.id)) : []);
  const quotaGb = () => {
    const value = Number(readConfig().quotaGb);
    return Number.isFinite(value) ? Math.min(MAX_QUOTA_GB, Math.max(MIN_QUOTA_GB, Math.round(value))) : DEFAULT_QUOTA_GB;
  };

  const passwordOf = (cameraId) => {
    const camera = cameraList().find((c) => c.id === cameraId);
    if (!camera?.passwordSealed || !canEncrypt()) return '';
    try {
      return open(camera.passwordSealed);
    } catch {
      return '';
    }
  };

  /* ------------------------------------------------------------- FFmpeg */

  const detectTools = async () => {
    if (!engine) return;
    const chosen = readConfig().ffmpegPath;
    const env = { ...process.env };
    if (typeof chosen === 'string' && chosen) env.BILLIARDCLUB_FFMPEG = chosen;
    const found = engine.findFfmpeg({ env, resourcesPath: process.resourcesPath || null });
    const version = found ? await engine.ffmpegVersion(found.ffmpeg) : null;
    tools = found && version ? found : null;
    ffmpegVersion = tools ? version : null;
  };

  /* ------------------------------------------------------- Agentni boshqarish */

  const sendStatus = () => {
    const win = getWindow();
    if (!win || win.isDestroyed()) return;
    try {
      win.webContents.send('billiardclub:cameras:status', publicStatus());
    } catch {
      /* oyna yopilayotgan bo'lishi mumkin */
    }
  };

  /** O'yin yozilayotganda kompyuter uyqu rejimiga o'tmasin (yozuv uzilmasin) */
  const updateSleepBlocker = (status) => {
    const recording = Boolean(status?.cameras?.some((c) => c.recording));
    try {
      if (recording && blockerId === null) blockerId = powerSaveBlocker.start('prevent-app-suspension');
      else if (!recording && blockerId !== null) {
        powerSaveBlocker.stop(blockerId);
        blockerId = null;
      }
    } catch {
      /* tizim ruxsat bermasa — muhim emas */
    }
  };

  const agentCameras = () => cameraList().map((c) => {
    const { passwordSealed, ...rest } = c;
    return rest;
  });

  const startAgent = (token) => {
    if (!engine) throw new Error(engineError || 'kamera dvigateli yuklanmadi');
    if (agent) void agent.stop();
    agent = new engine.CameraAgent({
      serverUrl: appUrl,
      token,
      storageDir,
      tools,
      ffmpegVersion,
      agentVersion: `${app.getVersion()}-desktop`,
      cameras: agentCameras(),
      getPassword: passwordOf,
      quotaBytes: quotaGb() * GB,
      log,
    });
    agent.on('status', (status) => {
      lastAgentStatus = status;
      updateSleepBlocker(status);
      sendStatus();
    });
    agent.start();
    log('info', `Kamera agenti ishga tushdi (v${app.getVersion()}, FFmpeg ${ffmpegVersion ?? 'topilmadi'})`);
  };

  const stopAgent = async () => {
    if (!agent) return;
    const current = agent;
    agent = null;
    await current.stop();
    updateSleepBlocker(null);
  };

  const restartAgent = () => {
    const config = readConfig();
    if (config.enabled !== true || typeof config.tokenSealed !== 'string' || !canEncrypt()) return;
    try {
      startAgent(open(config.tokenSealed));
    } catch (err) {
      log('error', `Kamera agentini ishga tushirib bo'lmadi: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const isEnabled = () => {
    const config = readConfig();
    return config.enabled === true && typeof config.tokenSealed === 'string';
  };

  function publicStatus() {
    const status = agent ? agent.status() : lastAgentStatus;
    const byId = new Map((status?.cameras ?? []).map((c) => [c.id, c]));
    return {
      available: Boolean(engine),
      error: engine ? null : engineError,
      encryption: canEncrypt(),
      enabled: isEnabled(),
      running: Boolean(agent && agent.running),
      ffmpeg: { ok: Boolean(tools), version: ffmpegVersion, path: tools ? tools.ffmpeg : null },
      quotaGb: quotaGb(),
      storageDir,
      agent: agent ? { ...status, cameras: undefined } : null,
      cameras: cameraList().map((c) => ({ ...publicCamera(c), state: byId.get(c.id) ?? null })),
      vendors: engine ? engine.VENDOR_IDS.map((id) => ({ id, label: engine.VENDORS[id].label, port: engine.VENDORS[id].port })) : [],
    };
  }

  const refreshAgentCameras = () => {
    if (agent) agent.setCameras(agentCameras());
    sendStatus();
  };

  /* ------------------------------------------------------------------- IPC */

  const guard = (handler) => async (event, payload) => {
    if (!isTrusted(event)) throw new Error('ruxsat yo‘q');
    return handler(payload ?? {});
  };

  ipcMain.handle('billiardclub:cameras:status', guard(() => publicStatus()));

  /** Yoqish: admin serverdan olgan agent tokeni bilan (token sahifaga qaytmaydi) */
  ipcMain.handle('billiardclub:cameras:enable', guard(async ({ token }) => {
    if (typeof token !== 'string' || !TOKEN_RE.test(token)) throw new Error('token noto‘g‘ri');
    if (!engine) throw new Error(engineError || 'kamera dvigateli yuklanmadi');
    if (!canEncrypt()) throw new Error('Windows shifrlash xizmati mavjud emas — tokenni xavfsiz saqlab bo‘lmaydi');
    await detectTools();
    writeConfig({ ...readConfig(), enabled: true, tokenSealed: seal(token), since: new Date().toISOString() });
    startAgent(token);
    onEnabledChange?.(true);
    sendStatus();
    return publicStatus();
  }));

  /** O'chirish: agent to'xtaydi, token unutiladi, kompyuterdagi yozuvlar o'chiriladi */
  ipcMain.handle('billiardclub:cameras:disable', guard(async () => {
    await stopAgent();
    const { tokenSealed, enabled, since, ...rest } = readConfig();
    writeConfig({ ...rest, enabled: false });
    fs.rmSync(storageDir, { recursive: true, force: true });
    lastAgentStatus = null;
    onEnabledChange?.(false);
    sendStatus();
    return publicStatus();
  }));

  ipcMain.handle('billiardclub:cameras:save', guard(async ({ camera, password }) => {
    if (!engine) throw new Error(engineError || 'kamera dvigateli yuklanmadi');
    const checked = engine.normalizeCamera(camera);
    if (checked.error) throw new Error(checked.error);
    if (typeof password === 'string' && password && !canEncrypt()) {
      throw new Error('Windows shifrlash xizmati mavjud emas — parolni xavfsiz saqlab bo‘lmaydi');
    }
    const config = readConfig();
    const result = upsertCamera(cameraList(), checked.camera, typeof password === 'string' ? password : null, seal);
    writeConfig({ ...config, cameras: result.cameras });
    refreshAgentCameras();
    return { camera: publicCamera(result.camera), passwordCleared: result.passwordCleared, status: publicStatus() };
  }));

  ipcMain.handle('billiardclub:cameras:remove', guard(async ({ id }) => {
    const config = readConfig();
    writeConfig({ ...config, cameras: cameraList().filter((c) => c.id !== String(id)) });
    refreshAgentCameras();
    return publicStatus();
  }));

  /**
   * Kamerani sinash: bitta kadr. Saqlangan kamera — saqlangan parol bilan; qoralama —
   * kiritilgan parol bilan. Qoralama manzili saqlangandan farq qilsa saqlangan parol
   * ISHLATILMAYDI (parol boshqa xostga yuborilmasin).
   */
  ipcMain.handle('billiardclub:cameras:test', guard(async ({ camera, password }) => {
    if (!engine) throw new Error(engineError || 'kamera dvigateli yuklanmadi');
    if (Date.now() - lastTestAt < TEST_MIN_GAP_MS) throw new Error('bir necha soniyadan keyin qayta urining');
    lastTestAt = Date.now();
    if (!tools) await detectTools();
    if (!tools) return { ok: false, error: 'FFmpeg topilmadi' };
    const checked = engine.normalizeCamera({ ...camera, name: camera?.name || 'Sinov' });
    if (checked.error) return { ok: false, error: checked.error };
    let secret = typeof password === 'string' ? password.slice(0, 128) : '';
    if (typeof password !== 'string' && checked.camera.id) {
      const saved = cameraList().find((c) => c.id === checked.camera.id);
      if (saved && sameTarget(saved, checked.camera)) secret = passwordOf(saved.id);
    }
    const result = await engine.snapshot(tools, checked.camera, secret, { ffmpegMajor: engine.ffmpegMajorOf(ffmpegVersion) });
    if (!result.ok) log('warn', `Kamera sinovi (${checked.camera.vendor} ${checked.camera.host}): ${result.error}`);
    return { ok: result.ok, error: result.error ?? null, jpeg: result.jpeg ?? null, codec: result.codec ?? null, width: result.width ?? null, height: result.height ?? null };
  }));

  /** FFmpeg faylini qo'lda tanlash — faqat tizim oynasi orqali */
  ipcMain.handle('billiardclub:cameras:choose-ffmpeg', guard(async () => {
    if (!engine) throw new Error(engineError || 'kamera dvigateli yuklanmadi');
    const win = getWindow();
    const options = {
      title: 'ffmpeg.exe faylini tanlang',
      properties: ['openFile'],
      filters: process.platform === 'win32' ? [{ name: 'FFmpeg', extensions: ['exe'] }] : [],
    };
    const picked = win && !win.isDestroyed() ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    if (picked.canceled || !picked.filePaths?.[0]) return publicStatus();
    const file = picked.filePaths[0];
    if (!/^ffmpeg(\.exe)?$/i.test(path.basename(file))) throw new Error('ffmpeg.exe faylini tanlang');
    const version = await engine.ffmpegVersion(file);
    if (!version) throw new Error('bu fayl FFmpeg emas yoki ishga tushmadi');
    writeConfig({ ...readConfig(), ffmpegPath: file });
    await detectTools();
    restartAgent();
    sendStatus();
    return publicStatus();
  }));

  /** FFmpeg ni qayta qidirish (o'rnatilgandan keyin) */
  ipcMain.handle('billiardclub:cameras:detect-ffmpeg', guard(async () => {
    await detectTools();
    if (agent) restartAgent();
    sendStatus();
    return publicStatus();
  }));

  ipcMain.handle('billiardclub:cameras:set-quota', guard(async ({ gb }) => {
    const value = Math.round(Number(gb));
    if (!Number.isFinite(value) || value < MIN_QUOTA_GB || value > MAX_QUOTA_GB) {
      throw new Error(`disk chegarasi ${MIN_QUOTA_GB}–${MAX_QUOTA_GB} GB`);
    }
    writeConfig({ ...readConfig(), quotaGb: value });
    if (agent) agent.quotaBytes = value * GB;
    sendStatus();
    return publicStatus();
  }));

  ipcMain.handle('billiardclub:cameras:open-folder', guard(async () => {
    fs.mkdirSync(storageDir, { recursive: true });
    await shell.openPath(storageDir);
    return true;
  }));

  /* ---------------------------------------------------------------- Ishga tushish */

  void (async () => {
    await detectTools();
    restartAgent();
    sendStatus();
  })();

  return {
    isEnabled,
    stop: () => stopAgent(),
    /** Dastur yopilmoqda — ffmpeg lar darhol to'xtatiladi (sinxron) */
    killNow: () => {
      if (agent) agent.killNow();
      updateSleepBlocker(null);
    },
  };
}

module.exports = { initCameras, upsertCamera, publicCamera, sameTarget };
