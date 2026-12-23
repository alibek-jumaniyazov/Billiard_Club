'use strict';

/**
 * KAMERA MANZILI — ishlab chiqaruvchi bo'yicha RTSP shablonlari.
 *
 * Ko'pchilik IP kamera va NVR (videoregistrator) RTSP beradi; farqi faqat yo'lda.
 * Admin ishlab chiqaruvchini, IP manzil, login/parolni tanlaydi — yo'lni dastur o'zi
 * quradi. «Boshqa» (custom) — to'liq RTSP manzil qo'lda. «Sinov kamerasi» (test) —
 * haqiqiy kamerasiz tekshirish uchun ffmpeg o'zi chizadigan tasvir.
 *
 * Oqim: «sub» (qo'shimcha oqim, ~640x360, kichik hajm — TAVSIYA: Telegram uchun qulay)
 * yoki «main» (asosiy oqim, to'liq sifat, katta hajm).
 */

const VENDORS = {
  hikvision: {
    label: 'Hikvision / HiWatch / EZVIZ',
    port: 554,
    // Kanal 1, asosiy = 101, qo'shimcha = 102; NVR da 3-kanal = 301 / 302
    path: ({ channel, stream }) => `/Streaming/Channels/${channel * 100 + (stream === 'main' ? 1 : 2)}`,
  },
  dahua: {
    label: 'Dahua / IMOU / Amcrest',
    port: 554,
    path: ({ channel, stream }) => `/cam/realmonitor?channel=${channel}&subtype=${stream === 'main' ? 0 : 1}`,
  },
  uniview: {
    label: 'Uniview (UNV)',
    port: 554,
    path: ({ channel, stream }) => `/unicast/c${channel}/s${stream === 'main' ? 0 : 1}/live`,
  },
  reolink: {
    label: 'Reolink',
    port: 554,
    path: ({ channel, stream }) => `/h264Preview_${String(channel).padStart(2, '0')}_${stream === 'main' ? 'main' : 'sub'}`,
  },
  tplink: {
    label: 'TP-Link Tapo / VIGI',
    port: 554,
    path: ({ stream }) => `/${stream === 'main' ? 'stream1' : 'stream2'}`,
  },
  custom: { label: 'Boshqa (RTSP manzil)', port: 554, path: null },
  test: { label: 'Sinov kamerasi (kamerasiz tekshirish)', port: 0, path: null },
};

const VENDOR_IDS = Object.keys(VENDORS);
const HOST_RE = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(?:\.(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?))*$|^\[[0-9A-Fa-f:.]+\]$/;

/** Sinov kamerasi tasviri (foydalanuvchi matni kirmaydi — faqat bizning grafik) */
const TEST_SOURCE = 'testsrc2=size=640x360:rate=15';
/**
 * Sinov kamerasi «mikrofoni»: har soniya boshida qisqa past «chiq» (8 kHz — kamera
 * mikrofoniday). Tasvir va ovoz bir vaqtda chiqadi — sinxronni ko'z bilan tekshirsa bo'ladi.
 */
const TEST_AUDIO = "aevalsrc='0.12*sin(2*PI*880*t)*lt(mod(t,1),0.08)':s=8000:c=mono";

/**
 * Admin kiritgan kamerani tekshiradi va tozalaydi. Xato bo'lsa `error` (o'zbekcha).
 * Parol bu yerda o'zgarmaydi (saqlashda shifrlanadi).
 */
function normalizeCamera(input) {
  const raw = input && typeof input === 'object' ? input : {};
  const vendor = VENDOR_IDS.includes(raw.vendor) ? raw.vendor : 'hikvision';
  const name = String(raw.name ?? '').trim().slice(0, 60);
  const host = String(raw.host ?? '').trim();
  const port = Number(raw.port ?? VENDORS[vendor].port);
  const channel = Number(raw.channel ?? 1);
  const stream = raw.stream === 'main' ? 'main' : 'sub';
  const username = String(raw.username ?? '').slice(0, 64);
  const url = String(raw.url ?? '').trim();
  // Ovoz: kamerada mikrofon bo'lsa yoziladi (sukut bo'yicha yoqilgan, faqat aniq «false» o'chiradi)
  const audio = raw.audio !== false;
  const tableIds = Array.isArray(raw.tableIds)
    ? [...new Set(raw.tableIds.map(Number).filter((id) => Number.isInteger(id) && id > 0))].slice(0, 32)
    : [];
  const id = typeof raw.id === 'string' && /^[A-Za-z0-9_-]{4,40}$/.test(raw.id) ? raw.id : null;

  if (!name) return { error: 'Kamera nomini kiriting' };
  if (vendor === 'custom') {
    if (!/^rtsps?:\/\//i.test(url) || url.length > 500) return { error: 'RTSP manzil rtsp:// bilan boshlanishi kerak' };
    try {
      const parsed = new URL(url);
      if (parsed.username || parsed.password) return { error: "Login va parolni manzilga emas, alohida maydonlarga yozing" };
    } catch {
      return { error: "RTSP manzil noto'g'ri" };
    }
  } else if (vendor !== 'test') {
    if (!host || host.length > 253 || !HOST_RE.test(host)) return { error: "Kamera IP manzili noto'g'ri (masalan 192.168.1.64)" };
    if (!Number.isInteger(port) || port < 1 || port > 65535) return { error: "Port noto'g'ri" };
    if (!Number.isInteger(channel) || channel < 1 || channel > 64) return { error: "Kanal raqami noto'g'ri (1–64)" };
  }
  return {
    camera: {
      id,
      name,
      vendor,
      host: vendor === 'custom' ? safeHost(url) : vendor === 'test' ? 'test' : host,
      port: vendor === 'test' ? 0 : port,
      channel,
      stream,
      username,
      url: vendor === 'custom' ? url : '',
      tableIds,
      audio,
    },
  };
}

/** Manzildan faqat xost:port (log va server hisoboti uchun) */
function safeHost(url) {
  try {
    const parsed = new URL(url);
    return parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
  } catch {
    return '';
  }
}

/**
 * ffmpeg kirish argumentlari. Parol URL ichida (RTSP Digest/Basic shuni talab qiladi),
 * shuning uchun bu natija HECH QACHON logga yozilmaydi — logda `redactUrl`.
 */
function inputArgs(camera, password, { ffmpegMajor = 7 } = {}) {
  if (camera.vendor === 'test') {
    // Ikki chiqishli lavfi: [out0] — tasvir, [out1] — ovoz (haqiqiy kameradek)
    return ['-re', '-f', 'lavfi', '-i', `${TEST_SOURCE}[out0];${TEST_AUDIO}[out1]`];
  }
  const url = rtspUrl(camera, password);
  return [
    // Faqat tarmoq protokollari: sahifadan kelgan manzil bilan diskdagi fayl o'qib bo'lmaydi
    '-protocol_whitelist', 'rtsp,rtsps,rtp,srtp,udp,tcp,tls',
    '-rtsp_transport', 'tcp',
    // Soket kutish chegarasi (mikrosekund): kamera javob bermasa ffmpeg osilib qolmaydi.
    // FFmpeg 4.x da bu «-stimeout» (u yerda «-timeout» kutish rejimini yoqib yuboradi)
    ffmpegMajor > 0 && ffmpegMajor < 5 ? '-stimeout' : '-timeout', '10000000',
    '-i', url,
  ];
}

/** «ffmpeg version 9.0.2-essentials...» / «n7.1» / «4.4.2-0ubuntu» -> 9 / 7 / 4; git yig'ma -> 99 */
function ffmpegMajorOf(version) {
  const m = /^n?(\d+)\./.exec(String(version ?? ''));
  if (m) return Number(m[1]);
  return /^N-|^git/i.test(String(version ?? '')) ? 99 : 7;
}

function rtspUrl(camera, password) {
  const user = camera.username ? encodeURIComponent(camera.username) : '';
  const pass = user && password ? `:${encodeURIComponent(password)}` : '';
  const auth = user ? `${user}${pass}@` : '';
  if (camera.vendor === 'custom') {
    const parsed = new URL(camera.url);
    return `${parsed.protocol}//${auth}${parsed.host}${parsed.pathname}${parsed.search}`;
  }
  const vendor = VENDORS[camera.vendor] ?? VENDORS.hikvision;
  const host = camera.host.includes(':') && !camera.host.startsWith('[') ? `[${camera.host}]` : camera.host;
  return `rtsp://${auth}${host}:${camera.port || vendor.port}${vendor.path({ channel: camera.channel || 1, stream: camera.stream })}`;
}

/** Log uchun: rtsp://admin:***@192.168.1.64:554/... */
function redactUrl(text) {
  return String(text ?? '').replace(/(rtsps?:\/\/)([^:@/\s]+)(?::[^@/\s]*)?@/gi, '$1$2:***@');
}

/** ffmpeg xato matnidan parol va keraksiz qismlarni olib tashlaydi */
function cleanError(text) {
  return redactUrl(String(text ?? ''))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(-300);
}

/** Admin tushunadigan xato matni (ffmpeg xabari asosida) */
function explainError(text) {
  const t = String(text ?? '');
  if (/401|Unauthorized|authorization failed/i.test(t)) return "Login yoki parol noto'g'ri";
  if (/404|Not Found|method DESCRIBE failed/i.test(t)) return "Kamera manzili (kanal yoki oqim) noto'g'ri";
  if (/Connection refused/i.test(t)) return 'Kamera ulanishni rad etdi (RTSP port yoki RTSP o‘chiq)';
  if (/timed out|Connection timed out|No route to host|Network is unreachable|Operation timed out/i.test(t)) {
    return "Kameraga ulanib bo'lmadi (IP manzil, tarmoq yoki kamera o'chiq)";
  }
  if (/Invalid data found|could not find codec/i.test(t)) return "Kameradan kelgan oqimni o'qib bo'lmadi";
  return cleanError(t) || "Kameraga ulanib bo'lmadi";
}

module.exports = {
  VENDORS,
  VENDOR_IDS,
  TEST_SOURCE,
  TEST_AUDIO,
  normalizeCamera,
  inputArgs,
  ffmpegMajorOf,
  rtspUrl,
  redactUrl,
  cleanError,
  explainError,
  safeHost,
};
