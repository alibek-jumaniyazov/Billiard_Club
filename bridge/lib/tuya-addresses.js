'use strict';

/**
 * TUYA MANZILLAR KITOBI — rele IP manzili o'zgarsa uni QURILMA ID si bo'yicha qayta topish.
 *
 * Nega kerak: Wi‑Fi/router o'chib-yoqilganda DHCP relelarga boshqa IP berishi mumkin, hatto
 * IP lar relelar orasida ALMASHIB ketadi. Stol sozlamasidagi eski IP endi yo bo'sh (javob
 * yo'q), yo BOSHQA relega tegishli (kalit mos kelmaydi) — chiroq na yonadi, na o'chadi.
 *
 * Tuya qurilmalari tarmoqqa o'zi haqida UDP e'lon yuboradi (lib/tuya-discover.js). Kitob shu
 * e'lonlardan `deviceId -> hozirgi IP` xaritasini yuritadi:
 *   - qidiruv bir vaqtda BITTA: bir necha stol birdan so'rasa ham bitta qidiruv ishlaydi;
 *   - so'ralgan rele e'loni kelishi bilan javob qaytadi (butun qidiruv kutilmaydi);
 *   - qidiruvlar orasida kamida `minRescanMs` — rele butunlay o'chiq bo'lsa ham tarmoq
 *     UDP so'rovlarga to'lib ketmaydi (orada keshdagi yozuv ishlatiladi).
 *
 * Tashqi bog'liqlik YO'Q. Kalitlar (local key) bu yerda saqlanmaydi — faqat IP manzil.
 */

const { discoverTuya } = require('./tuya-discover');

/** Bitta qidiruv muddati: qurilmalar ~5 s da bir e'lon qiladi, 3.5 lar so'rovga darhol javob beradi */
const SCAN_TIMEOUT_MS = 6000;

/**
 * Ketma-ket qidiruvlar orasidagi eng qisqa oraliq: Wi‑Fi qaytgach rele ~15–30 s ichida
 * topiladi, rele uzoq o'chiq tursa esa tarmoq UDP so'rovlarga to'lib ketmaydi.
 */
const MIN_RESCAN_MS = 15_000;

class TuyaAddressBook {
  /**
   * @param {object} [options]
   * @param {Function} [options.discover]     qidiruvchi (standart: discoverTuya) — testlar uchun
   * @param {() => number} [options.now]      soat
   * @param {number} [options.scanTimeoutMs]
   * @param {number} [options.minRescanMs]
   */
  constructor(options = {}) {
    this.discover = typeof options.discover === 'function' ? options.discover : discoverTuya;
    this.now = typeof options.now === 'function' ? options.now : () => Date.now();
    this.scanTimeoutMs = Number.isFinite(options.scanTimeoutMs) ? options.scanTimeoutMs : SCAN_TIMEOUT_MS;
    this.minRescanMs = Number.isFinite(options.minRescanMs) ? options.minRescanMs : MIN_RESCAN_MS;
    /** deviceId -> { host, version, seenAt } */
    this.entries = new Map();
    /** Ishlayotgan qidiruv (bo'lmasa null) */
    this.scanning = null;
    this.scanStartedAt = 0;
    this.lastScanAt = Number.NEGATIVE_INFINITY;
    /** Oxirgi qidiruv xatosiz tugadimi (xato bo'lsa "topilmadi" deb aytib bo'lmaydi) */
    this.lastScanOk = false;
    this.scans = 0;
    /** deviceId -> Set<resolve> — qidiruv paytida shu qurilmani kutayotganlar */
    this.waiters = new Map();
  }

  /** Oxirgi ma'lum manzil (bo'lmasa null) */
  get(deviceId) {
    return this.entries.get(deviceId) || null;
  }

  /** Qurilma shu manzilda ishlagani ma'lum bo'ldi (muvaffaqiyatli almashuv yoki e'lon) */
  remember(deviceId, host, version) {
    if (!deviceId || !host) return;
    const previous = this.entries.get(deviceId);
    this.entries.set(deviceId, { host, version: version || (previous && previous.version), seenAt: this.now() });
  }

  /**
   * Qurilmaning HOZIRGI manzilini topadi. Qidiruv yaqinda bo'lgan bo'lsa (`minRescanMs`
   * ichida) yangisi boshlanmaydi — o'sha qidiruv natijasi qaytadi.
   * @returns {Promise<{ entry: {host, version, seenAt}|null, scanned: boolean }>}
   *   `scanned` — javob xatosiz tugagan qidiruvga asoslangan: `entry: null` bo'lsa rele
   *   tarmoqda HAQIQATAN topilmadi (false — qidiruv xato bilan tugagan, keshdagi yozuv)
   */
  locate(deviceId, { log, signal, subnet } = {}) {
    if (!deviceId) return Promise.resolve({ entry: null, scanned: false });
    const cached = this.get(deviceId);
    if (this.scanning) {
      // Shu qidiruvda allaqachon ko'rilgan — kutish shart emas
      if (cached && cached.seenAt >= this.scanStartedAt) return Promise.resolve({ entry: cached, scanned: true });
    } else if (this.now() - this.lastScanAt < this.minRescanMs) {
      return Promise.resolve(this.recentResult(deviceId));
    }
    const result = new Promise((resolve) => {
      let set = this.waiters.get(deviceId);
      if (!set) {
        set = new Set();
        this.waiters.set(deviceId, set);
      }
      set.add(resolve);
    });
    if (!this.scanning) this.startScan({ log, signal, subnet });
    return result;
  }

  /**
   * Oxirgi qidiruv natijasi: qidiruv boshlangandan beri ko'rilgan (e'lon yoki muvaffaqiyatli
   * almashuv) yozuv — topildi; ko'rilmagan — topilmadi. Qidiruv xato bilan tugagan bo'lsa
   * hech narsa aytib bo'lmaydi — keshdagi yozuv qaytadi.
   * @private
   */
  recentResult(deviceId) {
    const entry = this.get(deviceId);
    if (!this.lastScanOk) return { entry, scanned: false };
    return { entry: entry && entry.seenAt >= this.scanStartedAt ? entry : null, scanned: true };
  }

  /** @private */
  startScan({ log, signal, subnet }) {
    const say = typeof log === 'function' ? log : () => {};
    // Qidiruvchining "Tuya topildi" qatorlari — faqat debug: rele uzoq o'chiq tursa ham
    // har qidiruvda butun tarmoq ro'yxati jurnalni to'ldirmasin
    const quiet = (level, message) => say(level === 'info' ? 'debug' : level, message);
    this.scans += 1;
    this.lastScanAt = this.now();
    this.scanStartedAt = this.lastScanAt;
    const seen = (device) => {
      if (!device || typeof device.id !== 'string' || typeof device.host !== 'string' || !device.host) return;
      this.remember(device.id, device.host, device.version);
      this.settle(device.id, { entry: this.get(device.id), scanned: true });
    };
    say('debug', "Tuya: relelar tarmoqda qidirilmoqda (IP manzil o'zgargan bo'lishi mumkin)");
    this.scanning = Promise.resolve()
      .then(() => this.discover({ timeoutMs: this.scanTimeoutMs, log: quiet, signal, subnet, onDevice: seen }))
      .then((devices) => {
        // `onDevice` ni bilmaydigan qidiruvchi — natija oxirida keladi
        for (const device of Array.isArray(devices) ? devices : []) seen(device);
        this.lastScanOk = true;
      })
      .catch((err) => {
        this.lastScanOk = false;
        say('debug', `Tuya manzil qidiruvi xatosi: ${err instanceof Error ? err.message : String(err)}`);
      })
      .finally(() => {
        this.scanning = null;
        // Qolgan kutuvchilar: bu qidiruvda ko'rinmagan qurilmalar — hozir tarmoqda topilmadi
        for (const deviceId of Array.from(this.waiters.keys())) this.settle(deviceId, this.recentResult(deviceId));
      });
  }

  /** @private */
  settle(deviceId, value) {
    const set = this.waiters.get(deviceId);
    if (!set) return;
    this.waiters.delete(deviceId);
    for (const resolve of set) resolve(value);
  }
}

module.exports = { TuyaAddressBook, SCAN_TIMEOUT_MS, MIN_RESCAN_MS };
