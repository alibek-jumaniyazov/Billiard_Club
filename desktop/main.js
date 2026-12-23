/**
 * BILLIARD CLUB — DESKTOP QOBIQ (Electron asosiy jarayoni).
 *
 * ARXITEKTURA QARORI (muhim): qobiq ilovaning NUSXASINI o'z ichiga olmaydi —
 * u to'g'ridan-to'g'ri ishlayotgan manzilni (standart: https://billiardclub.uz)
 * ochadi.
 *
 * Nega shunday:
 *  1. YAGONA MANBA. Klub egasi brauzerda ham, desktopda ham AYNAN bir xil
 *    ilovani ko'radi. Ikkita alohida build bo'lganida ular vaqt o'tib bir-biridan
 *    uzoqlashardi va "brauzerda ishlaydi, dasturda ishlamaydi" degan xatolar
 *    paydo bo'lardi.
 *  2. OFLAYN BARIBIR ISHLAYDI. Ilovaning service worker'i (client/sw/) qobiqni
 *    keshlaydi, ma'lumot esa IndexedDB da saqlanadi. Internet uzilganda
 *    Chromium navigatsiyani service worker'ga uzatadi va dastur ochilaveradi —
 *    lokal nusxa saqlashning hojati yo'q.
 *  3. XAVFSIZLIK VA COOKIE. Manzil haqiqiy HTTPS domen bo'lgani uchun
 *    httpOnly refresh cookie, CORS va CSP veb-versiyadagidek ishlaydi.
 *    `file://` dan yuklashda bularning hammasini buzib qayta yozishga
 *    to'g'ri kelardi.
 *  4. YANGILANISH. Server yangilanganda desktop foydalanuvchilari ham darhol
 *    yangi versiyani oladi — alohida imzolangan auto-updater infratuzilmasi
 *    talab qilinmaydi.
 *
 * DASTUR, SAYT EMAS: qobiq to'g'ridan-to'g'ri /login dan ochiladi, veb-ilova
 * esa dastur ichida reklama sahifasi va ro'yxatdan o'tishni ko'rsatmaydi.
 *
 * Server manzili O'RNATILGAN dasturda qulflangan (fayl yoki muhit
 * o'zgaruvchisi bilan boshqa serverga burib bo'lmaydi). O'z serveringiz uchun:
 * desktop/package.json ga "billiardclubServer": "https://mening-serverim.uz"
 * qo'shib qayta yig'ing. Ishlab chiqishda: BILLIARDCLUB_URL yoki config.json.
 */

const { app, BrowserWindow, Menu, Tray, Notification, dialog, shell, ipcMain, nativeTheme } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { offlineFallbackHtml } = require('./offline');
const { initUpdater, stopUpdater } = require('./updater');
const { initLights } = require('./lights');
const { initCameras } = require('./cameras');
const { findDangerousSwitch, resolveAppUrl, sameOrigin, safeExternal, trustedSender } = require('./security');

/** Ichiga yig'ilgan server manzili: package.json "billiardclubServer" yoki ishlab turgan xizmat */
const DEFAULT_URL = (() => {
  try {
    const fromPackage = require('./package.json').billiardclubServer;
    if (typeof fromPackage === 'string' && fromPackage.trim()) return fromPackage.trim();
  } catch {
    /* package.json o'qilmasa — standart manzil */
  }
  return 'https://billiardclub.uz';
})();

/** Ilova foni (oq miltillashning oldini oladi) — client/src/theme/tokens.ts bg0 */
const BACKGROUND = '#0e1513';

const userDataFile = (name) => path.join(app.getPath('userData'), name);

/* ------------------------------------------------------------ Sozlamalar */

const readJson = (file, fallback) => {
  try {
    return { ...fallback, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch {
    return fallback;
  }
};

const writeJson = (file, value) => {
  try {
    fs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
  } catch {
    /* diskka yozib bo'lmasa — sozlama saqlanmaydi, ilova ishlayveradi */
  }
};

/**
 * Server manzili.
 *  - O'RNATILGAN dastur: FAQAT ichiga yig'ilgan manzil. Aks holda kompyuterdagi
 *    bitta faylni (config.json) yoki muhit o'zgaruvchisini o'zgartirib, kassirni
 *    soxta kirish sahifasiga (parol o'g'irlash) yo'naltirish mumkin edi.
 *  - Ishlab chiqish: muhit o'zgaruvchisi > config.json > standart.
 */
const resolveUrl = () => {
  if (app.isPackaged) return DEFAULT_URL.replace(/\/+$/, '');
  const fromEnv = (process.env.BILLIARDCLUB_URL || '').trim();
  if (fromEnv) return fromEnv.replace(/\/+$/, '');
  const cfg = readJson(userDataFile('config.json'), {});
  const fromFile = typeof cfg.url === 'string' ? cfg.url.trim() : '';
  return (fromFile || DEFAULT_URL).replace(/\/+$/, '');
};

const APP_URL = resolveAppUrl(resolveUrl(), app.isPackaged);
/** Dastur shu yerdan ochiladi: kirgan bo'lsa veb-ilova o'zi ish joyiga o'tkazadi */
const START_URL = `${APP_URL}/login`;
const APP_ORIGIN = (() => {
  try {
    return new URL(APP_URL).origin;
  } catch {
    return new URL(DEFAULT_URL).origin;
  }
})();

/* ------------------------------------------------- Oyna holatini saqlash */

const WINDOW_STATE_FILE = () => userDataFile('window-state.json');
const DEFAULT_STATE = { width: 1360, height: 860, x: undefined, y: undefined, maximized: true };

const loadWindowState = () => readJson(WINDOW_STATE_FILE(), DEFAULT_STATE);

const saveWindowState = (win) => {
  if (!win || win.isDestroyed()) return;
  const maximized = win.isMaximized();
  // Yoyilgan oynada getBounds() ekran o'lchamini beradi — tiklanganda
  // oyna butun ekranni egallab qolmasin uchun normal o'lchov saqlanadi
  const bounds = maximized ? win.getNormalBounds() : win.getBounds();
  writeJson(WINDOW_STATE_FILE(), { ...bounds, maximized });
};

/* --------------------------------------------------------- Oyna yaratish */

/** Renderer xabar qilgan yuborilmagan amallar soni (yopishdan oldin ogohlantirish) */
let pendingActions = 0;
/** Foydalanuvchi ogohlantirishni tasdiqlaganmi (takroriy so'ramaslik uchun) */
let closeConfirmed = false;

let mainWindow = null;

/**
 * FON REJIMI (chiroq markazi yoqilgan bo'lsa): oyna yopilganda dastur soat
 * yonidagi belgida ishlashda davom etadi — kassir oynani yopib qo'ysa ham
 * chiroqlar o'yinga ergashadi. Kompyuter yoqilganda dastur o'zi (yashirin)
 * ishga tushadi. Butunlay chiqish — belgining menyusidagi "Chiqish".
 */
let lights = null;
/** Kameralar (sinov rejimi): o'yin videolarini yozadi — u ham fon rejimini talab qiladi */
let cameras = null;
/** Fon rejimi kerakmi: chiroq markazi yoki kamera yozuvchisi yoqilgan */
const backgroundWanted = () => Boolean(lights?.isEnabled() || cameras?.isEnabled());
let tray = null;
let quitting = false;
let backgroundHintShown = false;
/** Avtoyuklashda (Windows ishga tushganda) oyna ko'rsatilmaydi */
const startHidden = process.argv.includes('--hidden');

const createWindow = () => {
  const state = loadWindowState();

  mainWindow = new BrowserWindow({
    width: state.width,
    height: state.height,
    x: state.x,
    y: state.y,
    minWidth: 1024,
    minHeight: 640,
    backgroundColor: BACKGROUND,
    title: 'Billiard Club',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      // Xavfsizlik: veb-sahifa Node API lariga UMUMAN kira olmaydi
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      devTools: !app.isPackaged,
      safeDialogs: true,
      spellcheck: false,
      // Ilova versiyasini preload ga uzatish. `sandbox: true` da preload da
      // `app` yo'q, `process.argv` esa bor — shuning uchun argument orqali.
      // (Ilgari veb-ilovaga Electron versiyasi ko'rsatilardi, u esa
      // foydalanuvchi uchun ma'nosiz son edi.)
      additionalArguments: [`--billiardclub-version=${app.getVersion()}`],
    },
  });

  if (state.maximized) mainWindow.maximize();

  // Oq miltillash bo'lmasin — oyna faqat kontent tayyor bo'lgach ko'rinadi.
  // Windows bilan birga (fon rejimida) ishga tushganda oyna yashirin qoladi:
  // sahifa baribir yuklanadi — kassa navbati yuboriladi, chiroq holati keladi.
  mainWindow.once('ready-to-show', () => {
    if (!(startHidden && backgroundWanted())) mainWindow.show();
  });

  /* --- Navigatsiya cheklovlari: qobiq FAQAT o'z ilovasini ko'rsatadi --- */

  const isAppUrl = (url) => sameOrigin(url, APP_ORIGIN);
  const openExternal = (url) => { if (safeExternal(url)) void shell.openExternal(url); };

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!isAppUrl(url)) {
      event.preventDefault();
      openExternal(url);
    }
  });

  // target="_blank" va window.open — tashqi havolalar tizim brauzerida ochiladi
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isAppUrl(url)) void mainWindow.loadURL(url);
    else openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-redirect', (event, url) => { if (!isAppUrl(url)) event.preventDefault(); });
  mainWindow.webContents.on('will-attach-webview', (event) => event.preventDefault());

  // Ruxsat so'rovlari: kassa dasturiga kamera/mikrofon/joylashuv KERAK EMAS.
  // Faqat bildirishnoma va to'liq ekran ruxsat etiladi.
  mainWindow.webContents.session.setPermissionRequestHandler((wc, permission, callback, details) => {
    callback(wc === mainWindow?.webContents && isAppUrl(details.requestingUrl) && details.isMainFrame &&
      (permission === 'notifications' || permission === 'fullscreen'));
  });
  mainWindow.webContents.session.setPermissionCheckHandler((wc, permission, origin) =>
    wc === mainWindow?.webContents && isAppUrl(origin) && (permission === 'notifications' || permission === 'fullscreen'));

  /* --- Yuklash xatosi: internet yo'q va service worker hali o'rnatilmagan --- */

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, failingUrl, isMainFrame) => {
    // -3 = ABORTED (foydalanuvchi navigatsiyani to'xtatdi) — xato emas
    if (!isMainFrame || errorCode === -3) return;
    void mainWindow.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(
        offlineFallbackHtml({ url: START_URL, reason: errorDescription }),
      )}`,
    );
  });

  void mainWindow.loadURL(START_URL);

  /* --- Oyna holati --- */

  let saveTimer = null;
  const scheduleSave = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveWindowState(mainWindow), 400);
  };
  mainWindow.on('resize', scheduleSave);
  mainWindow.on('move', scheduleSave);
  mainWindow.on('maximize', scheduleSave);
  mainWindow.on('unmaximize', scheduleSave);

  /**
   * YOPISHDAN OLDIN OGOHLANTIRISH — kassa uchun kritik: internet yo'q paytda
   * kiritilgan amallar hali serverga yuborilmagan bo'lishi mumkin. Dastur
   * yopilsa ular YO'QOLMAYDI (IndexedDB da saqlanadi), lekin foydalanuvchi
   * buni bilishi va aloqa tiklanguncha kutishi kerak.
   */
  mainWindow.on('close', (event) => {
    // Chiroq markazi yoki kameralar yoqilgan: dastur yopilmaydi, fonda ishlashda davom etadi
    if (!quitting && backgroundWanted()) {
      event.preventDefault();
      saveWindowState(mainWindow);
      mainWindow.hide();
      if (!backgroundHintShown && Notification.isSupported()) {
        backgroundHintShown = true;
        new Notification({
          title: 'Billiard Club fonda ishlayapti',
          body: `${[lights?.isEnabled() ? 'Chiroqlar boshqarilmoqda' : null, cameras?.isEnabled() ? "o'yinlar videoga yozilmoqda" : null].filter(Boolean).join(', ')}. Ochish yoki chiqish — soat yonidagi belgidan.`,
        }).show();
      }
      return;
    }
    if (closeConfirmed || pendingActions <= 0) {
      saveWindowState(mainWindow);
      return;
    }
    event.preventDefault();
    const response = dialog.showMessageBoxSync(mainWindow, {
      type: 'warning',
      buttons: ['Kutaman', 'Baribir yopish'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      title: 'Yuborilmagan amallar bor',
      message: `${pendingActions} ta amal hali serverga yuborilmagan.`,
      detail:
        "Ular kompyuterda saqlangan va internet tiklanganda o'zi yuboriladi. " +
        'Dasturni hozir yopsangiz, yuborish keyingi ochilishgacha kechikadi.',
    });
    if (response === 1) {
      closeConfirmed = true;
      saveWindowState(mainWindow);
      mainWindow.close();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
};

/* ------------------------------------------------- Fon rejimi (tray) */

const showWindow = () => {
  if (!mainWindow) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
};

const quitFully = () => {
  quitting = true;
  app.quit();
};

/**
 * Chiroq markazi yoqilsa/o'chirilsa: soat yonidagi belgi va Windows bilan birga
 * ishga tushish shunga moslanadi.
 */
const applyBackgroundMode = (enabled) => {
  if (enabled) {
    // Menyu har safar yangilanadi: chiroq markazi va/yoki kameralar
    const lightsOn = Boolean(lights?.isEnabled());
    const camerasOn = Boolean(cameras?.isEnabled());
    const working = [lightsOn ? 'Chiroq markazi ishlamoqda' : null, camerasOn ? "Kameralar o'yinlarni yozmoqda" : null].filter(Boolean);
    const stops = [lightsOn ? 'chiroqlar boshqarilmaydi' : null, camerasOn ? 'video yozilmaydi' : null].filter(Boolean);
    try {
      if (!tray) {
        const icon = path.join(__dirname, 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
        tray = new Tray(icon);
        tray.on('click', showWindow);
      }
      tray.setToolTip(`Billiard Club — ${working.join(', ').toLowerCase() || 'fonda ishlamoqda'}`);
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: 'Billiard Club ni ochish', click: showWindow },
        ...working.map((label) => ({ label, enabled: false })),
        { type: 'separator' },
        { label: `Chiqish (${stops.join(', ') || 'fon ishi to‘xtaydi'})`, click: quitFully },
      ]));
    } catch {
      tray = null; // belgi chiqmasa ham dastur ishlayveradi
    }
  } else if (!enabled && tray) {
    tray.destroy();
    tray = null;
  }
  // Avtoyuklash faqat o'rnatilgan dasturda (ishlab chiqishda tizimga yozilmasin)
  if (app.isPackaged && process.platform !== 'linux') {
    try {
      app.setLoginItemSettings({ openAtLogin: enabled, args: enabled ? ['--hidden'] : [] });
    } catch {
      /* tizim ruxsat bermasa — qo'lda ochiladi */
    }
  }
};

/* ------------------------------------------------------------------ Menyu */

const buildMenu = () => {
  const template = [
    {
      label: 'Dastur',
      submenu: [
        {
          label: 'Yangilash',
          accelerator: 'CmdOrCtrl+R',
          click: () => mainWindow?.webContents.reload(),
        },
        {
          label: 'Bosh sahifa',
          click: () => mainWindow && void mainWindow.loadURL(START_URL),
        },
        { type: 'separator' },
        {
          label: 'Server manzili…',
          click: async () => {
            if (!mainWindow) return;
            // O'rnatilgan dasturda manzil qulflangan — faqat ko'rsatiladi
            if (app.isPackaged) {
              await dialog.showMessageBox(mainWindow, {
                type: 'info',
                title: 'Server manzili',
                message: `Dastur ulangan server:\n${APP_URL}`,
                detail: 'Xavfsizlik uchun o‘rnatilgan dastur faqat shu serverga ulanadi va uni fayl orqali o‘zgartirib bo‘lmaydi.',
                buttons: ['Yopish'],
              });
              return;
            }
            const { response } = await dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: 'Server manzili',
              message: `Hozirgi manzil:\n${APP_URL}`,
              detail:
                'Ishlab chiqish rejimi: boshqa serverga ulanish uchun quyidagi faylni tahrirlang va dasturni qayta ishga tushiring:\n\n' +
                `${userDataFile('config.json')}\n\nNamuna: { "url": "https://mening-serverim.uz" }`,
              buttons: ['Yopish', 'Papkani ochish'],
              defaultId: 0,
            });
            if (response === 1) void shell.openPath(app.getPath('userData'));
          },
        },
        { type: 'separator' },
        {
          label: 'Yangilanishni tekshirish',
          // Menyudan bosilgani ham renderer'dagi tugma bilan BIR XIL yo'lga
          // tushadi: holat /download sahifasida ko'rinadi va ikkita alohida
          // "yangilanish tekshiruvi" mantig'i paydo bo'lmaydi.
          click: () => require('./updater').checkForUpdates(),
        },
        { type: 'separator' },
        { label: 'Chiqish', accelerator: 'CmdOrCtrl+Q', click: quitFully },
      ],
    },
    {
      label: "Ko'rinish",
      submenu: [
        { role: 'resetZoom', label: 'Asl o‘lcham' },
        { role: 'zoomIn', label: 'Kattalashtirish' },
        { role: 'zoomOut', label: 'Kichiklashtirish' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: 'To‘liq ekran' },
      ],
    },
    {
      label: 'Tahrirlash',
      submenu: [
        { role: 'undo', label: 'Bekor qilish' },
        { role: 'redo', label: 'Qaytarish' },
        { type: 'separator' },
        { role: 'cut', label: 'Kesish' },
        { role: 'copy', label: 'Nusxalash' },
        { role: 'paste', label: 'Qo‘yish' },
        { role: 'selectAll', label: 'Hammasini tanlash' },
      ],
    },
    {
      label: 'Yordam',
      submenu: [
        {
          label: 'Telegram orqali bog‘lanish',
          click: () => void shell.openExternal('https://t.me/alibek_jumaniyazov'),
        },
        {
          label: 'Diagnostika oynasi',
          accelerator: 'CmdOrCtrl+Shift+I',
          click: () => mainWindow?.webContents.toggleDevTools(),
        },
        { type: 'separator' },
        {
          label: 'Dastur haqida',
          click: () => {
            if (!mainWindow) return;
            void dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: 'Billiard Club',
              message: `Billiard Club — desktop\nVersiya ${app.getVersion()}`,
              detail: `Server: ${APP_URL}\nElectron ${process.versions.electron} · Chromium ${process.versions.chrome}`,
              buttons: ['Yopish'],
            });
          },
        },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
};

/* -------------------------------------------------------------- Ishga tushish */

// Yorliq (.lnk) yoki buyruq qatori orqali "kirib olish"ga yo'l yo'q: masofadan
// disk raskadka, sertifikat tekshiruvini o'chirish, proksi/DNS bilan burish va
// h.k. kalitlar bilan ishga tushirilgan O'RNATILGAN dastur darhol to'xtaydi —
// oyna, cookie va ma'lumotlar umuman yuklanmaydi.
const dangerousSwitch = app.isPackaged ? findDangerousSwitch((name) => app.commandLine.hasSwitch(name)) : null;

// Bitta nusxa: kassa kompyuterida ikkita oyna ochilib, ikki xil holat
// ko'rsatilishi chalkashlik va xatoga olib keladi
if (dangerousSwitch) {
  dialog.showErrorBox(
    'Billiard Club',
    `Dastur xavfli parametr bilan ishga tushirildi (--${dangerousSwitch}). Xavfsizlik uchun u ochilmaydi.\n\n` +
      'Dasturni Pusk menyusi yoki ish stolidagi asl yorliqdan oching.',
  );
  app.exit(1);
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    // Fonda (yashirin) ishlayotgan bo'lsa ham — oyna ko'rsatiladi
    showWindow();
  });

  app.whenReady().then(() => {
    nativeTheme.themeSource = 'dark';
    buildMenu();
    // Chiroq markazi oynadan OLDIN: yashirin ishga tushishda kerak bo'ladi va
    // u oynaga bog'liq emas (internetsiz, oyna yopiq bo'lsa ham ishlaydi)
    lights = initLights({
      appUrl: APP_URL,
      getWindow: () => mainWindow,
      isTrusted: (event) => trustedSender(event, mainWindow, APP_ORIGIN),
      onEnabledChange: () => applyBackgroundMode(backgroundWanted()),
    });
    // Kameralar ham oynadan oldin: kompyuter yoqilganda o'yinlar yashirin rejimda yoziladi
    cameras = initCameras({
      appUrl: APP_URL,
      getWindow: () => mainWindow,
      isTrusted: (event) => trustedSender(event, mainWindow, APP_ORIGIN),
      onEnabledChange: () => applyBackgroundMode(backgroundWanted()),
    });
    applyBackgroundMode(backgroundWanted());
    createWindow();

    initUpdater({
      feedBase: APP_URL,
      getWindow: () => mainWindow,
      isTrusted: (event) => trustedSender(event, mainWindow, APP_ORIGIN),
      /**
       * «Yangilash» bosildi: dastur yopilib, yangilanib, o'zi qayta ochiladi.
       * Yuborilmagan oflayn amal bo'lsa — avval SO'RALADI. Amallar diskda
       * saqlangan va yo'qolmaydi, lekin dastur qayta ochilib navbatni
       * yuborguncha vaqt ketadi — kassir buni bilib qaror qilsin.
       * Oyna asinxron: javob kutilayotganda kamera va chiroq ishlari to'xtamaydi.
       */
      confirmRestart: async () => {
        if (pendingActions > 0) {
          // Oyna yashirin (fon rejimi) bo'lsa — savol ko'rinsin
          if (mainWindow && !mainWindow.isVisible()) showWindow();
          const options = {
            type: 'warning',
            buttons: ['Bekor qilish', 'Baribir yangilash'],
            defaultId: 0,
            cancelId: 0,
            noLink: true,
            title: 'Yuborilmagan amallar bor',
            message: `${pendingActions} ta amal hali serverga yuborilmagan.`,
            detail:
              "Ular saqlangan va yo'qolmaydi, lekin yangilanish uchun dastur yopiladi va " +
              'yuborish dastur qayta ochilgach davom etadi. Yangilanish dastur oddiy yopilganda ' +
              "ham o'zi o'rnatiladi — shoshilish shart emas.",
          };
          const { response } = mainWindow && !mainWindow.isDestroyed()
            ? await dialog.showMessageBox(mainWindow, options)
            : await dialog.showMessageBox(options);
          if (response !== 1) return false;
        }
        // Yopish oynasi qayta so'ramasin: o'rnatgich ishga tushgach dastur albatta yopilishi kerak
        closeConfirmed = true;
        return true;
      },
    });

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('before-quit', () => {
    quitting = true;
  });

  app.on('window-all-closed', () => {
    // Fon rejimida oyna yopiq bo'lishi normal holat — dastur ishlashda davom etadi
    if (!quitting && backgroundWanted()) return;
    stopUpdater();
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('will-quit', () => {
    // Chiroq holati diskka yoziladi (qayta ochilganda internetsiz ham tiklanadi)
    void lights?.stop();
    // ffmpeg jarayonlari dastur bilan birga to'xtashi SHART (Windows ularni o'zi o'ldirmaydi)
    cameras?.killNow();
  });

  /** Renderer yuborilmagan amallar sonini xabar qiladi (preload orqali) */
  ipcMain.on('billiardclub:pending', (event, count) => {
    if (!trustedSender(event, mainWindow, APP_ORIGIN)) return;
    pendingActions = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  });
}
