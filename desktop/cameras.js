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
 *  - FFmpeg ni avtomatik o'rnatish — QAT'IY buyruq (ffmpeg-install.js): sahifadan faqat til keladi.
 *  - Avtomatik ulash (tarmoqdan topish): parol faqat LOKAL tarmoq manzillariga va faqat qat'iy
 *    ISAPI yo'llariga yuboriladi; ulanish (sessiya) asosiy jarayon xotirasida turadi va
 *    xostga bog'langan — sahifa parolni qayta ko'rmaydi va boshqa manzilga bura olmaydi.
 *    Qurilma «bloklandim» desa, blok tugaguncha unga qayta urinilmaydi.
 *  - Barcha IPC faqat dasturning o'z oynasidan (asosiy freym, o'z domeni) qabul qilinadi;
 *    kamera sinovi chastotasi cheklangan.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { app, ipcMain, safeStorage, dialog, shell, powerSaveBlocker } = require('electron');
const ffmpegInstall = require('./ffmpeg-install');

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
/** Avtomatik ulash: qidiruvlar orasidagi eng kam vaqt, ulanish muddati, cheklovlar */
const SCAN_MIN_GAP_MS = 1500;
const SESSION_TTL_MS = 20 * 60_000;
const MAX_SESSIONS = 32;
const MAX_INSPECT_TARGETS = 16;
const MAX_PREVIEWS = 4;
const USERNAME_RE = /^[\x21-\x7e]{1,64}$/;
const SESSION_RE = /^[0-9a-f]{24}$/;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
  // Ovoz yozish (eski sozlamada maydon yo'q — yoqilgan hisoblanadi)
  audio: camera.audio !== false,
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
  /** FFmpeg o'rnatish terminali ochiq bo'lsa — uning yopilishini kutuvchi va'da */
  let installing = null;
  /** Avtomatik ulash: joriy qidiruv, ulangan qurilmalar (parol faqat shu yerda), bloklangan xostlar */
  let scanning = null;
  let lastScanAt = 0;
  let inspecting = false;
  let previews = 0;
  let verifying = false;
  const sessions = new Map();
  const lockouts = new Map();
  const installDir = ffmpegInstall.scriptDir({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, appDir: __dirname });
  const installerAvailable = ffmpegInstall.isSupported() && fs.existsSync(path.join(installDir, ffmpegInstall.SCRIPT_NAME));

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
      ffmpeg: {
        ok: Boolean(tools),
        version: ffmpegVersion,
        path: tools ? tools.ffmpeg : null,
        installable: installerAvailable,
        installing: Boolean(installing),
      },
      quotaGb: quotaGb(),
      storageDir,
      // Kamera ovozini yozadi (1.5.1 dan) — sahifa «Ovozni yozish» sozlamasini shunda ko'rsatadi
      audio: Boolean(engine),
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
    const input = camera && typeof camera === 'object' ? { ...camera } : {};
    // Sahifaning eski nusxasi «audio» yubormaydi — saqlangan tanlov o'zgarmasin
    if (typeof input.audio !== 'boolean') {
      const saved = typeof input.id === 'string' ? cameraList().find((c) => c.id === input.id) : null;
      input.audio = saved ? saved.audio !== false : true;
    }
    const checked = engine.normalizeCamera(input);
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
    return {
      ok: result.ok,
      error: result.error ?? null,
      jpeg: result.jpeg ?? null,
      codec: result.codec ?? null,
      width: result.width ?? null,
      height: result.height ?? null,
      // Kamera oqimidagi ovoz kodeki (masalan pcm_mulaw); null — ovoz yo'q
      audio: result.audio ?? null,
    };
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

  /**
   * FFmpeg ni avtomatik o'rnatish (Windows): terminal oynasida winget (tools/install-ffmpeg.ps1).
   * Sahifadan faqat til keladi. Bir vaqtda bitta oyna — takroriy bosish o'sha oynani kutadi.
   * Oyna yopilgach FFmpeg qayta qidiriladi va yakuniy holat qaytariladi.
   */
  ipcMain.handle('billiardclub:cameras:install-ffmpeg', guard(async ({ lang }) => {
    if (!installerAvailable) throw new Error('FFmpeg ni avtomatik o‘rnatish bu kompyuterda mavjud emas');
    if (!installing) {
      installing = (async () => {
        log('info', 'FFmpeg: o‘rnatish oynasi ochildi (winget)');
        const before = tools ? tools.ffmpeg : null;
        const result = await ffmpegInstall.runInstaller({ lang: lang === 'ru' ? 'ru' : 'uz', dir: installDir });
        await detectTools();
        const outcome = result.error ?? `kod ${ffmpegInstall.formatExitCode(result.code)}`;
        log(tools ? 'info' : 'warn', `FFmpeg: o‘rnatish oynasi yopildi (${outcome}), FFmpeg ${ffmpegVersion ?? 'topilmadi'}`);
        if (agent && tools && tools.ffmpeg !== before) restartAgent();
      })()
        .catch((err) => log('error', `FFmpeg o‘rnatish: ${err instanceof Error ? err.message : String(err)}`))
        .finally(() => {
          installing = null;
          sendStatus();
        });
      // Boshqa oynalar (masalan, qayta ochilgan sahifa) ham «o'rnatilmoqda» holatini ko'rsin
      sendStatus();
    }
    await installing;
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

  /* ------------------------------------------- Avtomatik ulash (tarmoqdan topish) */

  const needEngine = () => {
    if (!engine) throw new Error(engineError || 'kamera dvigateli yuklanmadi');
  };

  const pruneSessions = () => {
    const now = Date.now();
    for (const [id, session] of sessions) if (session.expiresAt < now) sessions.delete(id);
    for (const [host, until] of lockouts) if (until < now) lockouts.delete(host);
  };

  /** Ulanish (sessiya) — muddati har ishlatilganda uzayadi */
  const sessionOf = (id) => {
    pruneSessions();
    const session = typeof id === 'string' && SESSION_RE.test(id) ? sessions.get(id) : null;
    if (!session) throw new Error('Ulanish muddati tugadi — qurilmaga qayta ulaning');
    session.expiresAt = Date.now() + SESSION_TTL_MS;
    return session;
  };

  const channelOf = (session, channel) => {
    const ch = Number(channel);
    if (!Number.isInteger(ch) || !session.channels.has(ch)) throw new Error('kanal topilmadi');
    return ch;
  };

  /** Sessiya kanali uchun RTSP kamera (yozuvchi bilan aynan bir xil yo'l — normalizeCamera orqali) */
  const rtspCamera = (session, channel, stream) => {
    const checked = engine.normalizeCamera({
      name: 'Sinov',
      vendor: 'hikvision',
      host: session.host,
      port: session.rtspPort,
      channel,
      stream: stream === 'main' ? 'main' : 'sub',
      username: session.username,
      url: '',
    });
    if (checked.error) throw new Error(checked.error);
    return checked.camera;
  };

  /** Shu qurilma kanali uchun allaqachon saqlangan kamera */
  const savedFor = (list, host, rtspPort, channel) =>
    list.find((c) => c.vendor === 'hikvision' && c.host === host && Number(c.port) === rtspPort && Number(c.channel) === channel) ?? null;

  /** Tarmoqni tekshirish: NVR/DVR va kameralar (parolsiz, 3–5 soniya) */
  ipcMain.handle('billiardclub:cameras:scan', guard(async () => {
    needEngine();
    if (!scanning) {
      const wait = Math.max(0, SCAN_MIN_GAP_MS - (Date.now() - lastScanAt));
      scanning = (async () => {
        if (wait) await delay(wait);
        const result = await engine.scanNetwork();
        const m = result.methods;
        log('info', `Kameralar qidiruvi: ${result.devices.length} ta qurilma, ${result.durationMs} ms `
          + `(SADP ${m.sadp.count}${m.sadp.error ? ` xato: ${m.sadp.error}` : ''}, ONVIF ${m.onvif.count}, RTSP ${m.sweep.count}/${m.sweep.checked})`);
        return result;
      })().finally(() => {
        scanning = null;
        lastScanAt = Date.now();
      });
    }
    const result = await scanning;
    const list = cameraList();
    return {
      ...result,
      devices: result.devices.map((device) => ({ ...device, configured: list.filter((c) => c.host === device.ip).length })),
    };
  }));

  /**
   * Qurilma(lar)ga ulanish: login/parol tekshiriladi (har qurilmaga BITTA urinish), model,
   * RTSP port va kanallar o'qiladi. Parol sahifaga qaytmaydi — o'rniga sessiya raqami.
   */
  ipcMain.handle('billiardclub:cameras:inspect', guard(async ({ targets, username, password }) => {
    needEngine();
    if (!canEncrypt()) throw new Error('Windows shifrlash xizmati mavjud emas — parolni xavfsiz saqlab bo‘lmaydi');
    const user = String(username ?? '').trim();
    if (!USERNAME_RE.test(user)) throw new Error('Login noto‘g‘ri');
    const pass = typeof password === 'string' ? password.slice(0, 128) : '';
    if (!pass) throw new Error('Parolni kiriting');
    const networks = engine.localNetworks();
    const list = [];
    for (const target of Array.isArray(targets) ? targets : []) {
      const host = String(target?.host ?? '').trim();
      const httpPort = Number(target?.httpPort ?? 80) || 80;
      if (!engine.isLanTarget(host, networks)) throw new Error(`${host || '?'} — lokal tarmoq manzili emas`);
      if (!Number.isInteger(httpPort) || httpPort < 1 || httpPort > 65535) throw new Error('Port noto‘g‘ri');
      if (!list.some((t) => t.host === host)) list.push({ host, httpPort });
    }
    if (!list.length) throw new Error('Qurilma tanlanmagan');
    if (list.length > MAX_INSPECT_TARGETS) throw new Error(`Bir vaqtda ko'pi bilan ${MAX_INSPECT_TARGETS} ta qurilma`);
    if (inspecting) throw new Error('Ulanish davom etmoqda — kuting');
    inspecting = true;
    try {
      pruneSessions();
      const cams = cameraList();
      const results = [];
      const queue = [...list];
      const worker = async () => {
        while (queue.length) {
          const { host, httpPort } = queue.shift();
          const lockedUntil = lockouts.get(host) ?? 0;
          if (lockedUntil > Date.now()) {
            const unlockSeconds = Math.ceil((lockedUntil - Date.now()) / 1000);
            results.push({ host, ok: false, session: null, device: null, channels: [], error: {
              code: 'locked',
              message: `Qurilma bloklangan — ${Math.ceil(unlockSeconds / 60)} daqiqadan keyin urinib ko‘ring`,
              unlockSeconds,
              retryLoginTime: 0,
            } });
            continue;
          }
          try {
            const res = await engine.inspectDevice({ host, httpPort, username: user, password: pass });
            const id = crypto.randomBytes(12).toString('hex');
            while (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
            sessions.set(id, {
              host,
              httpPort,
              rtspPort: res.device.rtspPort,
              username: user,
              password: pass,
              kind: res.device.kind,
              channels: new Set(res.channels.map((c) => c.channel)),
              expiresAt: Date.now() + SESSION_TTL_MS,
            });
            results.push({
              host,
              ok: true,
              error: null,
              session: id,
              device: res.device,
              channels: res.channels.map((c) => {
                const saved = savedFor(cams, host, res.device.rtspPort, c.channel);
                return { ...c, saved: saved ? { id: saved.id, name: saved.name, stream: saved.stream, tableIds: saved.tableIds ?? [] } : null };
              }),
            });
            log('info', `Avtomatik ulash: ${res.device.model ?? 'qurilma'} ${host} — ${res.device.kind}, ${res.channels.length} kanal, RTSP ${res.device.rtspPort}`);
          } catch (err) {
            const code = typeof err?.code === 'string' ? err.code : 'unreachable';
            const message = err instanceof Error ? err.message : String(err);
            if (code === 'locked') lockouts.set(host, Date.now() + (Number(err.unlockSeconds) || 1800) * 1000);
            log('warn', `Avtomatik ulash ${host}: ${message}`);
            results.push({ host, ok: false, session: null, device: null, channels: [], error: {
              code,
              message,
              retryLoginTime: Number.isInteger(err?.retryLoginTime) ? err.retryLoginTime : null,
              unlockSeconds: Number.isInteger(err?.unlockSeconds) ? err.unlockSeconds : null,
            } });
          }
        }
      };
      await Promise.all([worker(), worker()]);
      const order = new Map(list.map((t, i) => [t.host, i]));
      return { results: results.sort((a, b) => order.get(a.host) - order.get(b.host)) };
    } finally {
      inspecting = false;
    }
  }));

  /** Kanal surati (stolni tanib olish uchun): ISAPI, bo'lmasa RTSP (FFmpeg) */
  ipcMain.handle('billiardclub:cameras:preview', guard(async ({ session: sessionId, channel }) => {
    needEngine();
    const session = sessionOf(sessionId);
    const ch = channelOf(session, channel);
    if (previews >= MAX_PREVIEWS) throw new Error('bir necha soniyadan keyin qayta urining');
    previews += 1;
    try {
      const conn = { host: session.host, httpPort: session.httpPort, username: session.username, password: session.password };
      const jpeg = await engine.fetchPicture(conn, ch, session.kind).catch((err) => {
        if (err?.code === 'auth' || err?.code === 'locked') throw err;
        return null;
      });
      if (jpeg) return { ok: true, jpeg: jpeg.toString('base64'), via: 'isapi', error: null };
      if (!tools) await detectTools();
      if (!tools) return { ok: false, jpeg: null, via: null, error: 'Surat olinmadi (FFmpeg topilmadi)' };
      const res = await engine.snapshot(tools, rtspCamera(session, ch, 'sub'), session.password, { ffmpegMajor: engine.ffmpegMajorOf(ffmpegVersion), timeoutMs: 12_000 });
      return { ok: res.ok, jpeg: res.jpeg ?? null, via: 'rtsp', error: res.ok ? null : res.error ?? 'Surat olinmadi' };
    } finally {
      previews -= 1;
    }
  }));

  /** Video oqimini (RTSP) haqiqatan tekshirish — yozuv aynan shu yo'l bilan ishlaydi */
  ipcMain.handle('billiardclub:cameras:verify-rtsp', guard(async ({ session: sessionId, channel, stream }) => {
    needEngine();
    const session = sessionOf(sessionId);
    const ch = channelOf(session, channel);
    if (!tools) await detectTools();
    if (!tools) return { ok: false, error: 'FFmpeg topilmadi', code: 'ffmpeg', codec: null, width: null, height: null, audio: null };
    if (verifying) throw new Error('tekshiruv davom etmoqda — kuting');
    verifying = true;
    try {
      const res = await engine.snapshot(tools, rtspCamera(session, ch, stream), session.password, { ffmpegMajor: engine.ffmpegMajorOf(ffmpegVersion), timeoutMs: 15_000 });
      if (!res.ok) log('warn', `RTSP tekshiruvi ${session.host} kanal ${ch}: ${res.error}`);
      return {
        ok: res.ok,
        error: res.ok ? null : res.error ?? null,
        code: res.ok ? null : 'rtsp',
        codec: res.codec ?? null,
        width: res.width ?? null,
        height: res.height ?? null,
        audio: res.audio ?? null,
      };
    } finally {
      verifying = false;
    }
  }));

  /**
   * Bir nechta kamerani bir yo'la qo'shish va stollarga biriktirish. Shu qurilma kanali
   * avval qo'shilgan bo'lsa — yangilanadi (takror yaratilmaydi). Parol shifrlanib saqlanadi,
   * xotiradagi ulanish unutiladi.
   */
  ipcMain.handle('billiardclub:cameras:add-many', guard(async ({ items }) => {
    needEngine();
    if (!canEncrypt()) throw new Error('Windows shifrlash xizmati mavjud emas — parolni xavfsiz saqlab bo‘lmaydi');
    const list = Array.isArray(items) ? items : [];
    if (!list.length) throw new Error('Kamera tanlanmagan');
    if (list.length > MAX_CAMERAS) throw new Error(`ko'pi bilan ${MAX_CAMERAS} ta kamera`);
    const tablesSeen = new Set();
    const prepared = [];
    for (const item of list) {
      const session = sessionOf(item?.session);
      const ch = channelOf(session, item?.channel);
      const tableIds = Array.isArray(item?.tableIds) ? item.tableIds.map(Number).filter((id) => Number.isInteger(id) && id > 0) : [];
      for (const id of tableIds) {
        if (tablesSeen.has(id)) throw new Error('Bitta stol ikki kameraga biriktirilgan — har stolga bitta kamera');
        tablesSeen.add(id);
      }
      if (prepared.some((p) => p.session === session && p.channel === ch)) throw new Error('Bitta kanal ikki marta tanlangan');
      prepared.push({ session, channel: ch, name: String(item?.name ?? '').trim(), stream: item?.stream === 'main' ? 'main' : 'sub', tableIds });
    }
    let cameras = cameraList();
    let added = 0;
    let updated = 0;
    for (const p of prepared) {
      const existing = savedFor(cameras, p.session.host, p.session.rtspPort, p.channel);
      const checked = engine.normalizeCamera({
        id: existing?.id ?? null,
        name: p.name || `Kanal ${p.channel}`,
        vendor: 'hikvision',
        host: p.session.host,
        port: p.session.rtspPort,
        channel: p.channel,
        stream: p.stream,
        username: p.session.username,
        url: '',
        tableIds: p.tableIds,
        // Qayta qo'shilsa — avvalgi ovoz tanlovi saqlanadi
        audio: existing ? existing.audio !== false : true,
      });
      if (checked.error) throw new Error(`${p.name || `Kanal ${p.channel}`}: ${checked.error}`);
      cameras = upsertCamera(cameras, checked.camera, p.session.password, seal).cameras;
      if (existing) updated += 1;
      else added += 1;
    }
    writeConfig({ ...readConfig(), cameras });
    refreshAgentCameras();
    for (const [id, session] of sessions) if (prepared.some((p) => p.session === session)) sessions.delete(id);
    log('info', `Avtomatik ulash: ${added} ta kamera qo'shildi, ${updated} ta yangilandi`);
    return { added, updated, status: publicStatus() };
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
