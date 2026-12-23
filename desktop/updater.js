/**
 * AVTOMATIK YANGILANISH — o'z serverimizdan (GitHub ISHLATILMAYDI).
 *
 * OQIM. electron-updater `<server>/api/public/updates/latest.yml` ni so'raydi,
 * ichidagi versiyani o'zinikiga solishtiradi, yangisi bo'lsa faylni fonda
 * yuklab oladi va `sha512` ni tekshiradi. Mos kelmasa — o'rnatmaydi. Ya'ni
 * yo'lda almashtirilgan fayl hech qachon ishga tushmaydi.
 *
 * FEED MANZILI DINAMIK: klub o'z serverida ishlashi mumkin (config.json dagi
 * `url`), shuning uchun manzil qurilish paytida emas, ISHGA TUSHGANDA
 * o'rnatiladi. package.json dagi `publish` bloki faqat electron-builder
 * `app-update.yml` ni yaratishi uchun kerak — haqiqiy manba shu yerdagi
 * `setFeedURL`.
 *
 * KIMGA KO'RINADI. Tekshiruv va yuklab olish tizimga kim kirganiga bog'liq emas.
 * Holat oynaga yuboriladi, sayt uni HAR QANDAY sahifada ko'rsatadi: kirish
 * sahifasida ham, istalgan rolda ham (client: AppUpdates).
 *
 * O'RNATISH VAQTI. Yangilanish o'zicha darhol o'rnatilmaydi: kassa smenasi o'rtasida
 * dasturni o'zi yopib qo'yish (va shu payt ekrandagi ochiq hisob-kitobni yo'qotish)
 * mumkin emas. «Yangilash» bosilganda esa hammasi O'ZI bo'ladi:
 *  - yuborilmagan oflayn amallar bo'lsa — so'raladi (oyna bloklanmaydi);
 *  - o'rnatgich oynasiz (/S) ishga tushadi, dastur yopiladi va o'rnatish tugashi
 *    bilan O'ZI qayta ochiladi (--force-run) — «Keyingi»/«Tugatish» yo'q;
 *  - bosilmasa — dastur keyingi safar yopilganda jimgina o'rnatiladi.
 *
 * TAYYOR HOLAT YO'QOLMAYDI. Yuklab olingan yangilanish bor ekan, keyingi fon
 * tekshiruvi (yoki uning internet xatosi) «Yangilash» tugmasini ekrandan olib
 * tashlamaydi: qayta tekshirilmaydi, oynaga yana 'ready' yuboriladi.
 *
 * ADMINISTRATOR HUQUQI. Dastur «barcha foydalanuvchilar uchun» (Program Files)
 * o'rnatilgan bo'lsa, oddiy Windows hisobi uning papkasiga yoza olmaydi — Windows
 * yangilashda administrator ruxsatini so'raydi. Bu oldindan aniqlanib, oynaga
 * `needsAdmin` bilan aytiladi. Yangi o'rnatgich (build/installer.nsh) dasturni
 * joriy foydalanuvchiga o'rnatadi — yangi o'rnatishlarda bu holat bo'lmaydi.
 */

const fs = require('fs');
const path = require('path');
const { app, ipcMain } = require('electron');

/** Fon tekshiruvi oralig'i — 4 soat */
const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;

/** Ishga tushgandan keyin birinchi tekshiruvgacha kutish — ilova yuklanib olsin */
const FIRST_CHECK_DELAY_MS = 20 * 1000;

/** «Yangilanmoqda» xabari ekranga chiqib ulgursin — keyin dastur yopiladi */
const INSTALL_DELAY_MS = 900;

/** Shuncha vaqtda dastur yopilmasa, o'rnatish boshlanmagan — tugma qaytariladi */
const INSTALL_STUCK_MS = 30 * 1000;

/** Renderer ga yuboriladigan oxirgi holat (kech ulangan oyna ham ko'rsin) */
let lastStatus = { state: 'idle' };
/** Joriy tekshiruvni foydalanuvchi o'zi boshlaganmi — veb-ilova faqat shunda xabar ko'rsatadi */
let manualRun = false;
/** Yuklab olingan, o'rnatishga tayyor versiya: bor ekan holat doim 'ready' */
let downloadedVersion = null;
/** O'rnatish boshlandi — takroriy bosishlar e'tiborsiz qoladi */
let installing = false;
/** Dastur papkasiga yozib bo'lmaydi: yangilashda Windows administrator ruxsatini so'raydi */
let needsAdmin = false;

let updater = null;
let getWindow = () => null;
let confirmRestart = async () => true;
let timer = null;
let firstTimer = null;
let installTimer = null;
let stuckTimer = null;

const errorText = (err) => String(err && err.message ? err.message : err);

/** Oynaga boradigan ko'rinish: holat + qo'shimcha belgilar */
const payload = (status) => (needsAdmin ? { ...status, needsAdmin: true } : status);

const send = (status) => {
  lastStatus = status;
  const win = getWindow();
  if (win && !win.isDestroyed()) {
    win.webContents.send('billiardclub:update-status', { ...payload(status), manual: manualRun });
  }
  // Yakuniy holatdan keyin keyingi (fon) tekshiruvlar yana jim o'tadi
  if (['uptodate', 'error', 'ready'].includes(status.state)) manualRun = false;
};

const readyStatus = () => ({ state: 'ready', version: downloadedVersion });

/**
 * Dastur papkasiga shu Windows hisobidan yozib bo'ladimi. Program Files ga
 * («barcha foydalanuvchilar uchun») o'rnatilgan bo'lsa — yo'q: yangilashda
 * Windows administrator ruxsatini so'raydi. fs.access Windows'da ACL ni
 * tekshirmaydi, shuning uchun haqiqiy yozib ko'riladi.
 */
const detectNeedsAdmin = () => {
  if (process.platform !== 'win32') return false;
  const probe = path.join(path.dirname(process.execPath), `.update-write-test-${process.pid}`);
  try {
    fs.writeFileSync(probe, '');
    fs.unlinkSync(probe);
    return false;
  } catch (err) {
    return Boolean(err && (err.code === 'EPERM' || err.code === 'EACCES'));
  }
};

/**
 * Tekshiruvni ishga tushirish.
 * @param manual foydalanuvchi o'zi bosdimi (fon tekshiruvida "yangilanish yo'q"
 *   xabarini ko'rsatish shart emas, qo'lda bosganda esa javob KERAK)
 */
const check = (manual) => {
  if (manual) manualRun = true;
  if (!updater) {
    // Paketlanmagan (dev) yoki electron-updater o'rnatilmagan holat.
    // Qo'lda bosilganda jimgina turib qolmaymiz — sabab ko'rsatiladi.
    if (manual) {
      send({
        state: 'error',
        message: app.isPackaged
          ? "Yangilanish moduli mavjud emas"
          : "Yangilanish faqat o'rnatilgan dasturda tekshiriladi",
      });
    }
    return;
  }
  if (installing) return;
  // Yangilanish allaqachon yuklab olingan: qayta tekshirish shart emas (internet
  // xatosi tayyor yangilanishni ekrandan olib tashlamasin) — tayyor holat qaytadi.
  // Undan ham yangi versiya chiqsa, dastur yangilanib ochilgach o'zi topadi.
  if (downloadedVersion) {
    send(readyStatus());
    return;
  }
  // Yuklab olish davom etmoqda — boshidan boshlamaymiz, joriy holat qaytadi
  if (lastStatus.state === 'available' || lastStatus.state === 'downloading') {
    send(lastStatus);
    return;
  }
  send({ state: 'checking' });
  updater.checkForUpdates().catch((err) => {
    if (!downloadedVersion && !installing) send({ state: 'error', message: errorText(err) });
  });
};

const clearInstallTimers = () => {
  if (installTimer) clearTimeout(installTimer);
  if (stuckTimer) clearTimeout(stuckTimer);
  installTimer = null;
  stuckTimer = null;
};

/** Tayyor yangilanishni o'rnatish: dastur yopiladi va o'rnatgich tugagach O'ZI qayta ochiladi */
const install = async () => {
  if (!updater || !downloadedVersion || installing) return;
  installing = true;
  let allowed = false;
  try {
    allowed = await confirmRestart();
  } catch {
    allowed = false;
  }
  if (!allowed) {
    installing = false;
    send(readyStatus());
    return;
  }
  send({ state: 'installing', version: downloadedVersion });
  installTimer = setTimeout(() => {
    installTimer = null;
    try {
      // isSilent=true: o'rnatgich oynasiz ishlaydi («Keyingi»/«Tugatish» so'ralmaydi);
      // isForceRunAfter=true: o'rnatish tugagach dastur O'ZI qayta ochiladi.
      updater.quitAndInstall(true, true);
    } catch (err) {
      installing = false;
      send({ state: 'error', message: errorText(err) });
      return;
    }
    // Dastur yopilmay qoldi (o'rnatgich ishga tushmadi) — tugma qaytadi, qayta bosish mumkin
    stuckTimer = setTimeout(() => {
      stuckTimer = null;
      if (!installing) return;
      installing = false;
      send(downloadedVersion ? readyStatus() : { state: 'idle' });
    }, INSTALL_STUCK_MS);
    stuckTimer.unref?.();
  }, INSTALL_DELAY_MS);
};

/**
 * @param {object} options
 * @param {string} options.feedBase  Server manzili (masalan https://billiardclub.uz)
 * @param {() => Electron.BrowserWindow | null} options.getWindow
 * @param {(event: Electron.IpcMainEvent) => boolean} options.isTrusted
 * @param {() => Promise<boolean>} options.confirmRestart  Hozir qayta ishga tushsa
 *   bo'ladimi (yuborilmagan oflayn amallar bo'lsa main.js foydalanuvchidan so'raydi)
 */
const initUpdater = ({ feedBase, getWindow: resolveWindow, confirmRestart: confirm, isTrusted }) => {
  getWindow = resolveWindow;
  if (typeof confirm === 'function') confirmRestart = confirm;

  /* --- Renderer bilan aloqa: bular HAR DOIM ro'yxatdan o'tadi --- */

  // Holatni so'rash. `handle` (invoke) ishlatiladi — obuna bo'lgan komponent
  // joriy holatni DARHOL oladi va oradagi hodisani o'tkazib yubormaydi.
  ipcMain.handle('billiardclub:update-status', (event) => (isTrusted(event) ? payload(lastStatus) : null));

  ipcMain.on('billiardclub:check-updates', (event) => {
    if (isTrusted(event)) check(true);
  });

  ipcMain.on('billiardclub:quit-and-install', (event) => {
    if (!isTrusted(event)) return;
    // Hali tayyor emas (yoki dev rejimi) — tekshiruv/yuklab olish boshlanadi;
    // tayyor bo'lgach veb-ilova o'rnatishni o'zi qayta so'raydi
    if (!updater || !downloadedVersion) {
      check(true);
      return;
    }
    void install();
  });

  /* --- Dev rejimida bu yerda to'xtaymiz --- */

  // Paketlanmagan ilovada electron-updater ataylab xato beradi ("dev-app-update.yml
  // topilmadi"). Uni chaqirmaymiz: `npm run dev` da konsol xato bilan to'lardi.
  if (!app.isPackaged) return;

  try {
    ({ autoUpdater: updater } = require('electron-updater'));
  } catch {
    // Bog'liqlik o'rnatilmagan — qobiq baribir ishlashi kerak
    updater = null;
    return;
  }

  needsAdmin = detectNeedsAdmin();

  updater.autoDownload = true;
  // «Yangilash» bosilmasa — dastur yopilganda jimgina o'rnatiladi (qayta ochilmaydi)
  updater.autoInstallOnAppQuit = true;
  updater.logger = null;

  updater.setFeedURL({
    provider: 'generic',
    url: `${feedBase.replace(/\/+$/, '')}/api/public/updates`,
    // Kanal fayli nomi platformaga qarab o'zi tanlanadi
    // (latest.yml / latest-mac.yml / latest-linux.yml)
  });

  updater.on('update-available', (info) => {
    if (!downloadedVersion) send({ state: 'available', version: info.version });
  });
  updater.on('update-not-available', () => {
    if (!downloadedVersion) send({ state: 'uptodate' });
  });
  updater.on('download-progress', (p) => {
    if (!downloadedVersion) send({ state: 'downloading', percent: p.percent, version: lastStatus.version });
  });
  updater.on('update-downloaded', (info) => {
    downloadedVersion = info.version;
    if (!installing) send(readyStatus());
  });
  updater.on('error', (err) => {
    // Xato KO'RSATILADI, lekin ilova ishini to'xtatmaydi: internet yo'q
    // bo'lgan klubda bu oddiy holat va u kassaga hech qanday ta'sir qilmaydi.
    if (installing) {
      // O'rnatgichni ishga tushirib bo'lmadi (fayl yo'qolgan va h.k.): keyingi
      // tekshiruv yangilanishni qaytadan yuklab oladi
      clearInstallTimers();
      installing = false;
      downloadedVersion = null;
      send({ state: 'error', message: errorText(err) });
      return;
    }
    // Tayyor yangilanish bor — fon xatosi uni ekrandan olib tashlamaydi
    if (downloadedVersion) {
      send(readyStatus());
      return;
    }
    send({ state: 'error', message: errorText(err) });
  });

  firstTimer = setTimeout(() => check(false), FIRST_CHECK_DELAY_MS);
  timer = setInterval(() => check(false), CHECK_INTERVAL_MS);
};

/** Dastur yopilayotganda taymerlarni to'xtatish */
const stopUpdater = () => {
  if (timer) clearInterval(timer);
  if (firstTimer) clearTimeout(firstTimer);
  timer = null;
  firstTimer = null;
  // O'rnatish boshlangan bo'lsa (installTimer allaqachon ishlagan) — to'xtatilmaydi
  if (stuckTimer) clearTimeout(stuckTimer);
  stuckTimer = null;
};

module.exports = { initUpdater, stopUpdater, checkForUpdates: () => check(true) };
