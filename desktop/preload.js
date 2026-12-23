/**
 * PRELOAD — renderer (veb-ilova) va Electron asosiy jarayoni orasidagi
 * YAGONA va JUDA TOR ko'prik.
 *
 * Qoida: veb-ilovaga Node yoki Electron API si BERILMAYDI. Faqat quyidagilar
 * ochiladi:
 *   1. `isDesktop` / `version` — ilova desktop qobiqda ishlayotganini va qaysi
 *      versiya ekanini bilishi uchun (masalan "Yuklab olish" tugmasini
 *      yashirish, /download sahifasida versiyani ko'rsatish);
 *   2. `reportPending(count)` — yuborilmagan oflayn amallar soni. Asosiy
 *      jarayon shu son asosida dastur yopilayotganda ogohlantiradi;
 *   3. Yangilanish: tekshirish, holatga obuna bo'lish, o'rnatish.
 *
 * Boshqa hech narsa. Shu sababli veb-ilovadagi har qanday XSS ham
 * kompyuterga chiqa olmaydi: bu yerdagi funksiyalar argument qabul qilmaydi
 * yoki qabul qilganini qat'iy tozalaydi.
 */

const { contextBridge, ipcRenderer } = require('electron');

/**
 * Ilova versiyasi asosiy jarayondan argument orqali keladi.
 *
 * `sandbox: true` bo'lgani uchun bu yerda `app.getVersion()` chaqirib
 * bo'lmaydi, `process.argv` esa mavjud. Ilgari bu yerda
 * `process.versions.electron` berilardi — u Electron ning o'z versiyasi
 * bo'lib, foydalanuvchi uchun umuman boshqa (va chalg'ituvchi) son edi.
 */
const APP_VERSION = (() => {
  const prefix = '--billiardclub-version=';
  const found = process.argv.find((arg) => arg.startsWith(prefix));
  return found ? found.slice(prefix.length) : '0.0.0';
})();

/** Kamera maydonlari — faqat ma'lum, oddiy turdagi qiymatlar o'tadi */
const cleanCamera = (camera) => {
  const c = camera && typeof camera === 'object' ? camera : {};
  const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');
  return {
    id: text(c.id, 40) || null,
    name: text(c.name, 60),
    vendor: text(c.vendor, 20),
    host: text(c.host, 253),
    port: Number(c.port) || null,
    channel: Number(c.channel) || 1,
    stream: c.stream === 'main' ? 'main' : 'sub',
    username: text(c.username, 64),
    url: text(c.url, 500),
    tableIds: Array.isArray(c.tableIds) ? c.tableIds.slice(0, 32).map(Number).filter(Number.isInteger) : [],
    // Ovoz yozish: faqat aniq true/false (yo'q bo'lsa — saqlangan tanlov o'zgarmaydi)
    ...(typeof c.audio === 'boolean' ? { audio: c.audio } : {}),
  };
};

contextBridge.exposeInMainWorld('billiardclubDesktop', {
  isDesktop: true,
  version: APP_VERSION,
  electron: process.versions.electron,

  /**
   * Yuborilmagan amallar sonini asosiy jarayonga uzatadi.
   * Faqat manfiy bo'lmagan butun son qabul qilinadi.
   */
  reportPending: (count) => {
    const n = Number(count);
    ipcRenderer.send('billiardclub:pending', Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);
  },

  /** Yangilanishni qo'lda tekshirish */
  checkForUpdates: () => ipcRenderer.send('billiardclub:check-updates'),

  /** Tayyor yangilanishni darhol o'rnatib, dasturni qayta ishga tushirish */
  quitAndInstall: () => ipcRenderer.send('billiardclub:quit-and-install'),

  /**
   * Yangilanish holatiga obuna. Qaytaradi: obunani bekor qiluvchi funksiya.
   *
   * Obuna bo'lish bilan JORIY holat ham darhol so'raladi: React komponenti
   * sahifa yuklangandan bir necha soniya keyin ulanadi va shu oraliqda
   * kelgan "yangilanish tayyor" hodisasini butunlay o'tkazib yuborardi.
   */
  onUpdateStatus: (callback) => {
    if (typeof callback !== 'function') return () => {};

    const handler = (_event, status) => callback(status);
    ipcRenderer.on('billiardclub:update-status', handler);

    void ipcRenderer
      .invoke('billiardclub:update-status')
      .then((status) => {
        if (status) callback(status);
      })
      .catch(() => {
        /* asosiy jarayon hali tayyor emas — hodisalar baribir keladi */
      });

    return () => ipcRenderer.removeListener('billiardclub:update-status', handler);
  },

  /**
   * CHIROQ MARKAZI — shu kompyuterning o'zi relelarni boshqaradi (internetsiz ham).
   * Token faqat BIR yo'nalishda o'tadi (sahifa -> asosiy jarayon) va hech qachon
   * qaytarilmaydi. Sinov faqat serverda saqlangan stol sozlamasi bilan ishlaydi.
   */
  lights: {
    status: () => ipcRenderer.invoke('billiardclub:lights:status'),
    enable: (token) => ipcRenderer.invoke('billiardclub:lights:enable', { token: String(token ?? '') }),
    disable: () => ipcRenderer.invoke('billiardclub:lights:disable'),
    /**
     * Kassa ekranidagi stollar holati (har o'zgarishda). "30 daqiqaga" o'yin uchun
     * `planEndsAt` (tugash payti) va `timeUpAt` (vaqti tugab to'xtagan payt) ham o'tadi.
     */
    pushView: (view) => {
      if (!view || typeof view !== 'object') return;
      ipcRenderer.send('billiardclub:lights:view', {
        fetchedAt: view.fetchedAt ?? null,
        serverNow: view.serverNow ?? null,
        tables: Array.isArray(view.tables) ? view.tables.slice(0, 500).map((item) => ({
          tableId: Number(item?.tableId),
          session: item?.session ?? null,
          since: item?.since ?? null,
          pending: item?.pending === true,
          endedAt: item?.endedAt ?? null,
          planEndsAt: item?.planEndsAt ?? null,
          timeUpAt: item?.timeUpAt ?? null,
        })) : [],
      });
    },
    /** Qo'lda boshqaruv: tableIds null — hammasi; on null — avtomatikaga qaytarish */
    override: ({ tableIds = null, on = null, minutes = 30, hold = false } = {}) => ipcRenderer.invoke('billiardclub:lights:override', {
      tableIds: Array.isArray(tableIds) ? tableIds.map(Number) : null,
      on: typeof on === 'boolean' ? on : null,
      minutes: Number(minutes) || 30,
      hold: hold === true,
    }),
    test: (tableId, on) => ipcRenderer.invoke('billiardclub:lights:test', { tableId: Number(tableId), on: on === true }),
    discover: (subnet) => ipcRenderer.invoke('billiardclub:lights:discover', { subnet: typeof subnet === 'string' ? subnet : '' }),
    tuyaCloud: ({ accessId, accessSecret, region, userId } = {}) => ipcRenderer.invoke('billiardclub:lights:tuya-cloud', {
      accessId: String(accessId ?? ''),
      accessSecret: String(accessSecret ?? ''),
      region: String(region ?? ''),
      userId: String(userId ?? ''),
    }),
    /** Holat o'zgarishlariga obuna — obunani bekor qiluvchi funksiya qaytadi */
    onStatus: (callback) => {
      if (typeof callback !== 'function') return () => {};
      const handler = (_event, status) => callback(status);
      ipcRenderer.on('billiardclub:lights:status', handler);
      return () => ipcRenderer.removeListener('billiardclub:lights:status', handler);
    },
  },

  /**
   * KAMERALAR (sinov rejimi) — o'yin videolarini shu kompyuter yozadi.
   * Token va kamera parollari faqat BIR yo'nalishda o'tadi (sahifa -> asosiy jarayon),
   * sahifa faqat «parol saqlangan» belgisini ko'radi. FFmpeg yo'li faqat tizim oynasida tanlanadi.
   */
  cameras: {
    status: () => ipcRenderer.invoke('billiardclub:cameras:status'),
    enable: (token) => ipcRenderer.invoke('billiardclub:cameras:enable', { token: String(token ?? '') }),
    disable: () => ipcRenderer.invoke('billiardclub:cameras:disable'),
    save: (camera, password) => ipcRenderer.invoke('billiardclub:cameras:save', {
      camera: cleanCamera(camera),
      password: typeof password === 'string' ? password : null,
    }),
    remove: (id) => ipcRenderer.invoke('billiardclub:cameras:remove', { id: String(id ?? '') }),
    test: (camera, password) => ipcRenderer.invoke('billiardclub:cameras:test', {
      camera: cleanCamera(camera),
      password: typeof password === 'string' ? password : null,
    }),
    chooseFfmpeg: () => ipcRenderer.invoke('billiardclub:cameras:choose-ffmpeg'),
    detectFfmpeg: () => ipcRenderer.invoke('billiardclub:cameras:detect-ffmpeg'),
    /** FFmpeg ni avtomatik o'rnatish (Windows): terminal oynasi ochiladi, sahifadan faqat til o'tadi */
    installFfmpeg: (lang) => ipcRenderer.invoke('billiardclub:cameras:install-ffmpeg', { lang: lang === 'ru' ? 'ru' : 'uz' }),
    setQuota: (gb) => ipcRenderer.invoke('billiardclub:cameras:set-quota', { gb: Number(gb) }),
    openFolder: () => ipcRenderer.invoke('billiardclub:cameras:open-folder'),
    /** Avtomatik ulash (1.5.0 dan): tarmoqdagi NVR/DVR va kameralarni topish (parolsiz) */
    scan: () => ipcRenderer.invoke('billiardclub:cameras:scan'),
    /** Qurilma(lar)ga ulanish: parol faqat asosiy jarayonga o'tadi, javobda — sessiya raqami */
    inspect: ({ targets, username, password } = {}) => ipcRenderer.invoke('billiardclub:cameras:inspect', {
      targets: Array.isArray(targets)
        ? targets.slice(0, 16).map((t) => ({ host: String(t?.host ?? ''), httpPort: Number(t?.httpPort) || 80 }))
        : [],
      username: String(username ?? ''),
      password: typeof password === 'string' ? password : '',
    }),
    preview: (session, channel) => ipcRenderer.invoke('billiardclub:cameras:preview', {
      session: String(session ?? ''),
      channel: Number(channel),
    }),
    verifyRtsp: (session, channel, stream) => ipcRenderer.invoke('billiardclub:cameras:verify-rtsp', {
      session: String(session ?? ''),
      channel: Number(channel),
      stream: stream === 'main' ? 'main' : 'sub',
    }),
    addMany: (items) => ipcRenderer.invoke('billiardclub:cameras:add-many', {
      items: Array.isArray(items)
        ? items.slice(0, 64).map((item) => ({
          session: String(item?.session ?? ''),
          channel: Number(item?.channel),
          name: String(item?.name ?? '').slice(0, 60),
          stream: item?.stream === 'main' ? 'main' : 'sub',
          tableIds: Array.isArray(item?.tableIds) ? item.tableIds.slice(0, 32).map(Number) : [],
        }))
        : [],
    }),
    onStatus: (callback) => {
      if (typeof callback !== 'function') return () => {};
      const handler = (_event, status) => callback(status);
      ipcRenderer.on('billiardclub:cameras:status', handler);
      return () => ipcRenderer.removeListener('billiardclub:cameras:status', handler);
    },
  },
});
