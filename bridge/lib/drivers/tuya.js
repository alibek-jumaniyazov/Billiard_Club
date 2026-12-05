'use strict';

/**
 * TUYA / SMART LIFE drayveri — lokal tarmoq orqali, BULUTSIZ (lib/tuya-protocol.js).
 * lib/drivers/index.js shartnomasi bo'yicha ro'yxatga olinadi.
 *
 * Stol sozlamasi (server paneli aynan shu shaklni yuboradi):
 *   host             qurilma IP manzili, ixtiyoriy ":port" (standart 6668) — majburiy
 *   auth             Tuya "local key" (16 ta belgi) — majburiy, MAXFIY: logga chiqmaydi
 *   config.deviceId  Tuya qurilma ID (gwId/devId), 10–40 lotin harf/raqam — majburiy
 *   config.version   '3.1' | '3.3' | '3.4' | '3.5' (standart '3.3')
 *   config.dps       ixtiyoriy: har kanal O'RNI uchun aniq DP raqami ([1] yoki [20]);
 *                    berilmagan o'rinda DP = kanal + 1 (switch_1 = DP 1, switch_2 = DP 2, ...)
 *   channel / config.channels — stol kanallari (asosiy kanal doim birinchi, jami ≤ 9)
 *
 * Yozish: stolning BARCHA DP lari BITTA CONTROL xabarida ({"1":true,"2":true}).
 * O'qish: holat so'rovi (DP_QUERY / DP_QUERY_NEW) — har kanal uchun boolean yoki null.
 * Navbat kaliti: `tuya:<ip>:<deviceId>` — bitta qurilma bir vaqtda bitta TCP mijozni oladi.
 *
 * IP O'ZGARSA (Wi‑Fi/router qayta yoqildi, DHCP boshqa IP berdi yoki IP lar relelar orasida
 * almashdi): saqlangan manzilda rele javob bermasa yoki u yerda BOSHQA rele (kalit mos
 * kelmaydi) bo'lsa, rele QURILMA ID si bo'yicha tarmoqdan topiladi (lib/tuya-addresses.js)
 * va buyruq yangi manzil bilan qayta yuboriladi. Ishlagan manzil `ctx.onAddress` orqali
 * chiroq markaziga beriladi — markaz yangi manzilni serverga yozadi (stol sozlamasi yangilanadi).
 */

const { splitHostPort } = require('../common');
const tuya = require('../tuya-protocol');

/**
 * Manzil bilan bog'liq bo'lishi mumkin bo'lgan xatolar: qurilmaga yetib bo'lmadi (ulanish,
 * timeout) yoki manzilda BOSHQA qurilma — kalit tasdiqlanmadi, javob ochilmadi, ulanish uzildi.
 * Sozlama xatosi, rad etilgan buyruq va to'xtatish — manzilga bog'liq emas.
 */
const ADDRESS_REASONS = new Set(['connect', 'timeout', 'key', 'decrypt', 'closed']);

const NOT_FOUND_HINT = "Wi‑Fi ga ulanmagan yoki o'chiq. Smart Life da onlaynligini tekshiring, "
  + "kerak bo'lsa automatni o'chirib-yoqing";

/**
 * Rele saqlangan manzilda ishlamadi va tarmoq qidiruvida ham topilmadi — xato matni
 * (chiroq markazi xatoni 200 belgigacha qisqartiradi: ikkala shakl ham shunga sig'adi).
 *   - manzilga umuman ulanib bo'lmadi: rele o'chiq yoki Wi‑Fi ga qaytmagan;
 *   - manzilda BOSHQA qurilma javob berdi (kalit mos emas): asl xato saqlanadi — kalit
 *     haqiqatan noto'g'ri bo'lishi ham mumkin.
 */
function notFoundMessage(err, address) {
  if (err.tuyaPhase === 'connect') {
    return `Tuya: rele ${address} da javob bermadi va tarmoqda topilmadi — ${NOT_FOUND_HINT}`;
  }
  return `${err.message}. Bu IP da boshqa rele bo'lishi mumkin — kerakli rele tarmoqda topilmadi`;
}

/** Kanal raqamining yuqori chegarasi (DP = kanal + 1 ≤ 255 bo'lishi kerak) */
const MAX_CHANNEL = 255;

/**
 * Bir vaqtda faqat BITTA DP qabul qiladigan qurilmalar (navbat kaliti bo'yicha).
 * Ko'p DP li xabar buyruq bosqichida javobsiz qolsa yoki rad etilsa, keyingi urinishlarda
 * DP lar alohida xabarlarda yuboriladi (tinytuya ham shunday qiladi: max_simultaneous_dps = 1).
 */
const singleDpDevices = new Set();

/**
 * Stol kanallari: asosiy `channel` doim birinchi, keyin takrorlanmagan qo'shimchalar, jami ≤ 9.
 * index.js dagi deviceChannels(device, 255) bilan bir xil — aylanma require bo'lmasligi uchun shu yerda.
 */
function tuyaChannels(device) {
  const base = Number.isInteger(device.channel) ? device.channel : 0;
  const list = [base];
  const extra = device.config && Array.isArray(device.config.channels) ? device.config.channels : [];
  for (const item of extra) {
    if (Number.isInteger(item) && item >= 0 && item <= MAX_CHANNEL && !list.includes(item)) list.push(item);
  }
  return list.slice(0, 9);
}

/** Bitta DP qiymatini butun songa aylantiradi (raqamli matn ham qabul qilinadi) */
function parseDp(raw) {
  if (typeof raw === 'number') return raw;
  if (typeof raw === 'string' && /^\s*\d{1,3}\s*$/.test(raw)) return Number(raw);
  return Number.NaN;
}

/**
 * Har kanal o'rni uchun DP raqami: `config.dps[i]` berilgan bo'lsa o'sha, aks holda kanal + 1.
 * Noto'g'ri DP (1..255 dan tashqari) — sozlash xatosi, jim o'tkazib yuborilmaydi.
 */
function tuyaDps(device) {
  const config = device.config && typeof device.config === 'object' ? device.config : {};
  const raw = config.dps;
  const explicit = Array.isArray(raw) ? raw : raw === undefined || raw === null || raw === '' ? [] : [raw];
  return tuyaChannels(device).map((channel, index) => {
    const given = index < explicit.length ? explicit[index] : undefined;
    const dp = given === undefined || given === null || given === '' ? channel + 1 : parseDp(given);
    if (!Number.isInteger(dp) || dp < 1 || dp > 255) {
      throw new Error(`Tuya: DP raqami noto'g'ri (${String(given ?? dp).slice(0, 20)}) — 1..255 bo'lishi kerak`);
    }
    return dp;
  });
}

/** Stol yozuvidan protokol sozlamalari (tekshiruv tuya-protocol.normalizeOptions da) */
function buildOptions(device, ctx = {}) {
  const config = device.config && typeof device.config === 'object' ? device.config : {};
  return {
    host: typeof device.host === 'string' ? device.host : '',
    deviceId: config.deviceId,
    localKey: device.auth,
    version: config.version,
    timeoutMs: ctx.timeoutMs,
    signal: ctx.signal,
    log: ctx.log,
  };
}

function lockKey(device) {
  const { host } = splitHostPort(device.host, tuya.DEFAULT_PORT);
  const deviceId = typeof device.config?.deviceId === 'string' ? device.config.deviceId.trim() : '';
  return `tuya:${String(host || '').toLowerCase()}:${deviceId}`;
}

function tableLabel(device) {
  return `stol #${device.tableNumber ?? device.tableId}`;
}

/** Xato matni uchun qisqa qiymat */
function shortValue(value) {
  const text = typeof value === 'string' ? JSON.stringify(value) : String(value);
  return text.length > 24 ? `${text.slice(0, 24)}…` : text;
}

function logAt(ctx, level, message) {
  if (ctx && typeof ctx.log === 'function') {
    try {
      ctx.log(level, message);
    } catch {
      /* e'tiborsiz */
    }
  }
}

function logDebug(ctx, message) {
  logAt(ctx, 'debug', message);
}

/**
 * Chaqiruvchining manzillar kitobi (lib/tuya-addresses.js). Chiroq markazi uni doim beradi;
 * kitob berilmasa (drayver alohida ishlatilsa) manzil tiklanmaydi — yashirin tarmoq qidiruvi yo'q.
 */
function addressBook(ctx) {
  const book = ctx && ctx.tuyaAddresses;
  return book && typeof book.locate === 'function' && typeof book.get === 'function'
    && typeof book.remember === 'function' ? book : null;
}

/**
 * Topilgan IP ga sozlamadagi portni qo'shadi: sozlamada port ANIQ yozilgan bo'lsa
 * ("192.168.1.5:6668") o'sha port saqlanadi, aks holda faqat IP (standart port).
 * Topilgan manzilda port allaqachon bo'lsa — o'zgarishsiz.
 */
function withConfiguredPort(found, configured) {
  if (/:\d+$/.test(found)) return found;
  const match = /:(\d+)$/.exec(String(configured || '').trim());
  return match ? `${found}:${match[1]}` : found;
}

function sameAddress(a, b) {
  const left = splitHostPort(a, tuya.DEFAULT_PORT);
  const right = splitHostPort(b, tuya.DEFAULT_PORT);
  return String(left.host).toLowerCase() === String(right.host).toLowerCase() && left.port === right.port;
}

/**
 * Almashuvni bajaradi: avval ma'lum ishlagan (yoki sozlamadagi) manzil; manzilga bog'liq xato
 * bo'lsa — qurilma ID si bo'yicha topilgan yangi manzil bilan BIR marta qayta urinadi.
 */
async function withAddress(device, ctx, op) {
  const book = addressBook(ctx);
  const configured = typeof device.host === 'string' ? device.host.trim() : '';
  if (!book) return op(configured);
  const deviceId = typeof device.config?.deviceId === 'string' ? device.config.deviceId.trim() : '';
  const known = deviceId ? book.get(deviceId) : null;
  const first = known && configured && !sameAddress(withConfiguredPort(known.host, configured), configured)
    ? withConfiguredPort(known.host, configured)
    : configured;

  const succeed = (host, value) => {
    // Aynan ishlagan manzil (port bilan, agar bo'lsa) — keyingi buyruq to'g'ridan-to'g'ri shu yerga
    if (deviceId) book.remember(deviceId, host);
    // Har muvaffaqiyatli almashuvdan keyin: rele QAYSI manzilda ishladi. `moved: false` ham
    // muhim — rele yana sozlamadagi manzilda bo'lsa, eski "yangi manzil" yozuvi bekor bo'ladi
    if (configured && ctx && typeof ctx.onAddress === 'function') {
      try {
        ctx.onAddress({
          tableId: device.tableId,
          tableNumber: device.tableNumber,
          deviceId,
          configured,
          host,
          moved: !sameAddress(host, configured),
        });
      } catch {
        /* xabar xatosi buyruq natijasini buzmasin */
      }
    }
    return value;
  };

  try {
    return succeed(first, await op(first));
  } catch (err) {
    const reason = err && err.tuyaReason;
    if (!deviceId || !configured || !ADDRESS_REASONS.has(reason) || (ctx && ctx.signal && ctx.signal.aborted)) throw err;
    const { entry, scanned } = await book.locate(deviceId, {
      log: ctx && ctx.log, signal: ctx && ctx.signal, subnet: ctx && ctx.subnet,
    });
    if (!entry) {
      if (scanned && err instanceof Error) err.message = notFoundMessage(err, first);
      throw err;
    }
    const next = withConfiguredPort(entry.host, configured);
    if (sameAddress(next, first)) throw err; // Manzil o'sha — muammo boshqa joyda
    logAt(ctx, 'info', `${tableLabel(device)}: Tuya rele manzili o'zgargan (${first} -> ${next}) — yangi manzil bilan urinilmoqda`);
    return succeed(next, await op(next));
  }
}

module.exports = {
  name: 'tuya',
  // Holatni DP so'rovi bilan o'qib tasdiqlash mumkin
  readback: () => true,
  lockKey,

  async write(device, physical, ctx = {}) {
    const dps = {};
    for (const dp of tuyaDps(device)) dps[String(dp)] = physical === true;
    const key = lockKey(device);
    const multi = Object.keys(dps).length > 1;
    const single = multi && singleDpDevices.has(key);
    logDebug(ctx, `${tableLabel(device)}: tuya <- ${JSON.stringify(dps)}${single ? ' (DP lar alohida)' : ''}`);
    try {
      await withAddress(device, ctx, (host) => tuya.setDps(buildOptions({ ...device, host }, ctx), dps, { singleDp: single }));
    } catch (err) {
      // Ko'p DP li xabar javobsiz qolsa / rad etilsa — keyingi urinishda DP lar alohida yuboriladi
      if (multi && !single && err && err.tuyaPhase === 'command'
        && ['timeout', 'rejected', 'closed'].includes(err.tuyaReason)) {
        singleDpDevices.add(key);
        logDebug(ctx, `${tableLabel(device)}: tuya — keyingi urinishda DP lar alohida xabarlarda yuboriladi`);
      }
      throw err;
    }
  },

  async read(device, ctx = {}) {
    const dpList = tuyaDps(device);
    const reported = await withAddress(device, ctx, (host) => tuya.queryDps(buildOptions({ ...device, host }, ctx), dpList));
    const values = dpList.map((dp) => tuya.dpBoolean(reported[String(dp)]));
    if (values.some((value) => value === null)) {
      const known = Object.keys(reported).slice(0, 20).join(',') || '—';
      logDebug(ctx, `${tableLabel(device)}: tuya javobida DP ${dpList.join(',')} to'liq emas (qurilmadagi DP lar: ${known})`);
      // DP bor, lekin mantiqiy emas — bu yoqish kanali emas (masalan, energiya hisoblagichli
      // automatda DP 1 — kVt·soat, yoqish esa DP 16). Qiymatlar shartnomasi o'zgarmaydi (null),
      // aniq sabab esa `reason` da (sanalmaydigan xossa) — markaz uni sinov oynasiga chiqaradi.
      const index = values.findIndex((value, i) => value === null && reported[String(dpList[i])] !== undefined
        && reported[String(dpList[i])] !== null);
      const reason = index >= 0
        ? `Tuya: DP ${dpList[index]} bu qurilmada yoqish-o'chirish kanali emas (qiymati: ${shortValue(reported[String(dpList[index])])}). `
          + "Qurilma sozlamasida «Boshqaruv DP» raqamini to'g'rilang — energiya hisoblagichli Wi‑Fi automatlarda odatda 16"
        : `Tuya: DP ${dpList[values.findIndex((value) => value === null)]} qurilma javobida yo'q (qurilmadagi DP lar: ${known}). `
          + '«Boshqaruv DP» raqamini tekshiring';
      Object.defineProperty(values, 'reason', { value: reason, enumerable: false });
    }
    return values;
  },

  // Testlar va sozlash ustasi uchun
  tuyaChannels,
  tuyaDps,
  buildOptions,
  singleDpDevices,
  withConfiguredPort,
};
