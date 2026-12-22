'use strict';

/**
 * HIKVISION ISAPI — videoregistrator (NVR/DVR) va IP kameradan ma'lumot olish.
 *
 * Kameralarni «avtomatik ulash» uchun: admin faqat login/parolni yozadi, qolganini dastur
 * qurilmaning o'zidan oladi — model, turi, RTSP port, kanallar ro'yxati (nomi, onlayn/oflayn,
 * kamera IP si), har oqimning kodeki va o'lchami, kanal suratlari (stolni tanib olish uchun).
 *
 * XAVFSIZLIK VA QURILMANI ASRASH:
 *  - Faqat O'QISH: qurilma sozlamalari o'zgartirilmaydi (faqat GET so'rovlar).
 *  - Parol tarmoqqa ochiq yuborilmaydi: Digest (MD5/SHA-256). Basic — faqat qurilmaning
 *    o'zi faqat Basic so'rasa (eski proshivka, lokal tarmoq).
 *  - Hikvision bir necha noto'g'ri paroldan keyin IP ni 30 daqiqaga BLOKLAYDI. Shuning uchun
 *    parol bitta so'rov bilan tekshiriladi (/ISAPI/Security/userCheck), xato bo'lsa boshqa
 *    so'rov yuborilmaydi va qurilma aytgan «qolgan urinishlar» / «blok vaqti» qaytariladi.
 *  - Avval faollashtirish holati paroldan OLDIN tekshiriladi (/SDK/activateStatus).
 *  - Javob hajmi va kutish vaqti cheklangan; manzil yo'llari qat'iy (sahifadan kelmaydi).
 * npm bog'liqligi YO'Q.
 */

const http = require('node:http');
const crypto = require('node:crypto');
const xml = require('./xml');

const DEFAULT_TIMEOUT_MS = 6000;
const MAX_XML_BYTES = 1024 * 1024;
const MAX_JPEG_BYTES = 6 * 1024 * 1024;
const DEFAULT_RTSP_PORT = 554;
const MAX_CHANNEL = 64;

class IsapiError extends Error {
  /**
   * @param {'unreachable'|'refused'|'timeout'|'auth'|'locked'|'forbidden'|'not_activated'|'not_hikvision'|'bad_response'|'too_large'} code
   * @param {string} message
   * @param {object} [extra] retryLoginTime (qolgan urinishlar), unlockSeconds (blok tugashigacha)
   */
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'IsapiError';
    this.code = code;
    Object.assign(this, extra);
  }
}

const NET_CODES = {
  ECONNREFUSED: ['refused', 'Qurilma ulanishni rad etdi (veb-port yopiq)'],
  EHOSTUNREACH: ['unreachable', 'Qurilmaga yetib bo‘lmadi (boshqa tarmoq yoki o‘chiq)'],
  ENETUNREACH: ['unreachable', 'Qurilmaga yetib bo‘lmadi (boshqa tarmoq yoki o‘chiq)'],
  EHOSTDOWN: ['unreachable', 'Qurilma o‘chiq'],
  ETIMEDOUT: ['timeout', 'Qurilma javob bermadi'],
  ECONNRESET: ['unreachable', 'Qurilma ulanishni uzdi'],
  EPIPE: ['unreachable', 'Qurilma ulanishni uzdi'],
};

function networkError(err) {
  if (err instanceof IsapiError) return err;
  const [code, message] = NET_CODES[err?.code] ?? ['unreachable', 'Qurilmaga ulanib bo‘lmadi'];
  return new IsapiError(code, message);
}

/**
 * Bitta HTTP so'rov: javob tanasi `maxBytes` bilan, umumiy kutish `timeoutMs` bilan cheklangan.
 * @returns {Promise<{ status: number, headers: object, rawHeaders: string[], body: Buffer }>}
 */
function request({ host, port = 80, path, method = 'GET', headers = {}, timeoutMs = DEFAULT_TIMEOUT_MS, maxBytes = MAX_XML_BYTES }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const req = http.request(
      {
        host,
        port,
        path,
        method,
        agent: false,
        headers: { Accept: '*/*', Connection: 'close', 'User-Agent': 'BilliardClub-Cameras', ...headers },
      },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > maxBytes) {
            finish(reject, new IsapiError('too_large', 'Qurilma javobi juda katta'));
            req.destroy();
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => finish(resolve, { status: res.statusCode ?? 0, headers: res.headers, rawHeaders: res.rawHeaders, body: Buffer.concat(chunks) }));
        res.on('error', (err) => finish(reject, networkError(err)));
      },
    );
    const timer = setTimeout(() => {
      finish(reject, new IsapiError('timeout', 'Qurilma javob bermadi'));
      req.destroy();
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    req.on('error', (err) => finish(reject, networkError(err)));
    req.end();
  });
}

/* ------------------------------------------------------------------ Digest */

/** `realm="x", qop="auth", nonce=abc` -> { realm, qop, nonce } */
function parseAuthParams(textValue) {
  const params = {};
  const re = /([a-z0-9_-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,]*))/gi;
  let m;
  while ((m = re.exec(String(textValue ?? ''))) !== null) {
    params[m[1].toLowerCase()] = m[2] !== undefined ? m[2].replace(/\\(.)/g, '$1') : m[3];
  }
  return params;
}

/** WWW-Authenticate sarlavhalari (har biri alohida — rawHeaders dan) */
function challengesOf(rawHeaders) {
  const list = [];
  const raw = Array.isArray(rawHeaders) ? rawHeaders : [];
  for (let i = 0; i + 1 < raw.length; i += 2) {
    if (String(raw[i]).toLowerCase() !== 'www-authenticate') continue;
    const m = /^\s*([A-Za-z-]+)\s*([\s\S]*)$/.exec(String(raw[i + 1] ?? ''));
    if (m) list.push({ scheme: m[1].toLowerCase(), params: parseAuthParams(m[2]) });
  }
  return list;
}

const quoteValue = (value) => String(value ?? '').replace(/["\\]/g, '\\$&');

/** RFC 7616 Digest javobi (qop=auth; MD5, MD5-sess, SHA-256, SHA-256-sess) */
function digestAuthorization({ username, password, method, uri, challenge, cnonce = crypto.randomBytes(8).toString('hex'), nc = 1 }) {
  const p = challenge?.params ?? {};
  const algorithm = String(p.algorithm || 'MD5');
  const algo = /^SHA-256/i.test(algorithm) ? 'sha256' : 'md5';
  const sess = /-sess$/i.test(algorithm);
  const hash = (value) => crypto.createHash(algo).update(value, 'utf8').digest('hex');
  const qops = String(p.qop ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const qop = qops.includes('auth') ? 'auth' : null;
  const ncHex = Number(nc).toString(16).padStart(8, '0');
  let ha1 = hash(`${username}:${p.realm ?? ''}:${password}`);
  if (sess) ha1 = hash(`${ha1}:${p.nonce ?? ''}:${cnonce}`);
  const ha2 = hash(`${method}:${uri}`);
  const response = qop ? hash(`${ha1}:${p.nonce ?? ''}:${ncHex}:${cnonce}:${qop}:${ha2}`) : hash(`${ha1}:${p.nonce ?? ''}:${ha2}`);
  const parts = [
    `username="${quoteValue(username)}"`,
    `realm="${quoteValue(p.realm)}"`,
    `nonce="${quoteValue(p.nonce)}"`,
    `uri="${quoteValue(uri)}"`,
    `algorithm=${algorithm}`,
    `response="${response}"`,
  ];
  if (p.opaque !== undefined) parts.push(`opaque="${quoteValue(p.opaque)}"`);
  if (qop) parts.push(`qop=${qop}`, `nc=${ncHex}`, `cnonce="${cnonce}"`);
  return `Digest ${parts.join(', ')}`;
}

/**
 * ISAPI so'rovi. Avval parolsiz (qurilma yangi nonce beradi — bu noto'g'ri urinish
 * hisoblanmaydi), 401 bo'lsa — Digest bilan bitta marta qayta.
 * @param {{ host: string, httpPort?: number, username?: string, password?: string, request?: Function, timeoutMs?: number }} conn
 */
async function call(conn, path, { maxBytes = MAX_XML_BYTES, timeoutMs } = {}) {
  const send = conn.request || request;
  const base = { host: conn.host, port: conn.httpPort || 80, path, method: 'GET', timeoutMs: timeoutMs ?? conn.timeoutMs ?? DEFAULT_TIMEOUT_MS, maxBytes };
  const first = await send(base);
  if (first.status !== 401 || !conn.username) return first;
  const challenges = challengesOf(first.rawHeaders);
  const digest = challenges.find((c) => c.scheme === 'digest');
  const basic = challenges.find((c) => c.scheme === 'basic');
  let authorization = null;
  if (digest) {
    authorization = digestAuthorization({ username: conn.username, password: conn.password ?? '', method: 'GET', uri: path, challenge: digest });
  } else if (basic) {
    authorization = `Basic ${Buffer.from(`${conn.username}:${conn.password ?? ''}`, 'utf8').toString('base64')}`;
  }
  if (!authorization) return first;
  return send({ ...base, headers: { Authorization: authorization } });
}

const bodyText = (res) => res.body.toString('utf8');

/* --------------------------------------------------------------- Tahlilchilar */

/** /ISAPI/System/deviceInfo */
function parseDeviceInfo(text) {
  return {
    name: xml.text(text, 'deviceName'),
    model: xml.text(text, 'model'),
    serial: xml.text(text, 'serialNumber'),
    mac: normalizeMac(xml.text(text, 'macAddress')),
    firmware: [xml.text(text, 'firmwareVersion'), xml.text(text, 'firmwareReleasedDate')].filter(Boolean).join(' ') || null,
    deviceType: xml.text(text, 'deviceType'),
  };
}

/** /ISAPI/Security/userCheck (muvaffaqiyat yoki 401 tanasi) */
function parseUserCheck(text) {
  const status = xml.int(text, 'statusValue');
  const lockStatus = xml.text(text, 'lockStatus');
  return {
    status,
    locked: /^lock$/i.test(lockStatus ?? ''),
    unlockSeconds: xml.int(text, 'unlockTime'),
    retryLoginTime: xml.int(text, 'retryLoginTime'),
    activated: xml.bool(text, 'isActivated'),
  };
}

/** /ISAPI/ContentMgmt/InputProxy/channels — NVR dagi IP kanallar */
function parseInputProxyChannels(text) {
  return xml.blocks(text, 'InputProxyChannel').map((block) => {
    const source = xml.blocks(block, 'sourceInputPortDescriptor')[0] ?? '';
    return {
      id: xml.int(block, 'id'),
      name: xml.text(block, 'name'),
      ip: xml.text(source, 'ipAddress'),
      protocol: xml.text(source, 'adminProtocol') ?? xml.text(source, 'proxyProtocol'),
    };
  }).filter((c) => Number.isInteger(c.id));
}

/** /ISAPI/ContentMgmt/InputProxy/channels/status — onlayn / oflayn */
function parseInputProxyStatus(text) {
  const map = new Map();
  for (const block of xml.blocks(text, 'InputProxyChannelStatus')) {
    const id = xml.int(block, 'id');
    if (!Number.isInteger(id)) continue;
    const source = xml.blocks(block, 'sourceInputPortDescriptor')[0] ?? '';
    map.set(id, {
      online: xml.bool(block, 'online'),
      detail: xml.text(block, 'chanDetectResult'),
      ip: xml.text(source, 'ipAddress'),
      model: xml.text(source, 'model') ?? xml.text(block, 'model'),
    });
  }
  return map;
}

const normalizeCodec = (value) => {
  const v = String(value ?? '').toLowerCase().replace(/\s+/g, '');
  if (!v) return null;
  if (/265|hevc/.test(v)) return 'hevc';
  if (/264|avc/.test(v)) return 'h264';
  if (/mjpeg|jpeg/.test(v)) return 'mjpeg';
  return v.slice(0, 16);
};

/** StreamingChannelList (/ISAPI/Streaming/channels yoki .../StreamingProxy/channels) */
function parseStreamingChannels(text) {
  return xml.blocks(text, 'StreamingChannel').map((block) => {
    const video = xml.blocks(block, 'Video')[0] ?? '';
    const id = xml.int(block, 'id');
    const fpsRaw = xml.int(video, 'maxFrameRate');
    return {
      id,
      channel: Number.isInteger(id) ? Math.floor(id / 100) : null,
      stream: Number.isInteger(id) ? (id % 100 === 1 ? 'main' : id % 100 === 2 ? 'sub' : 'extra') : null,
      name: xml.text(block, 'channelName'),
      enabled: xml.bool(block, 'enabled'),
      inputId: xml.int(video, 'videoInputChannelID'),
      codec: normalizeCodec(xml.text(video, 'videoCodecType')),
      width: xml.int(video, 'videoResolutionWidth'),
      height: xml.int(video, 'videoResolutionHeight'),
      fps: fpsRaw === null ? null : fpsRaw >= 100 ? Math.round(fpsRaw / 100) : fpsRaw,
    };
  }).filter((s) => Number.isInteger(s.id) && s.channel >= 1 && s.channel <= MAX_CHANNEL);
}

/** /ISAPI/System/Video/inputs/channels — kanal nomlari (kamera, DVR analog kanallari) */
function parseVideoInputs(text) {
  return xml.blocks(text, 'VideoInputChannel').map((block) => ({
    id: xml.int(block, 'id'),
    name: xml.text(block, 'name'),
    enabled: xml.bool(block, 'videoInputEnabled'),
  })).filter((c) => Number.isInteger(c.id));
}

/** /ISAPI/Security/adminAccesses — RTSP porti */
function parseRtspPort(text) {
  for (const block of xml.blocks(text, 'AdminAccessProtocol')) {
    if (!/^rtsp$/i.test(xml.text(block, 'protocol') ?? '')) continue;
    if (xml.bool(block, 'enabled') === false) return null;
    const port = xml.int(block, 'portNo');
    return Number.isInteger(port) && port > 0 && port < 65536 ? port : null;
  }
  return null;
}

/** 'C0-56-E3-AA-BB-CC' / 'c056e3aabbcc' -> 'c0:56:e3:aa:bb:cc' */
function normalizeMac(value) {
  const hex = String(value ?? '').toLowerCase().replace(/[^0-9a-f]/g, '');
  return hex.length === 12 ? hex.match(/../g).join(':') : null;
}

/**
 * Qurilma turi: NVR (IP kameralar registratori), DVR (analog/gibrid) yoki kamera.
 * Manbalar: ISAPI deviceType, model nomi, SADP dagi analog/raqamli kanal soni.
 */
function classifyDevice({ deviceType = null, model = null, analog = null, digital = null } = {}) {
  const type = String(deviceType ?? '');
  if (/nvr/i.test(type)) return 'nvr';
  if (/dvr|dvs/i.test(type)) return 'dvr';
  if (/ipc|camera|dome|zoom|ptz/i.test(type)) return 'camera';
  const m = String(model ?? '').toUpperCase();
  if (/^(DS-2C|DS-2D|DS-2X|DS-2T|DS-2S|DS-2F|DS-2PT|IPC-|HWI-|HWP-|CS-)/.test(m)) return 'camera';
  if (/^(DS-[6-9]\d{3}N|DS-[6-9]\d{3}[A-Z]*NI|DS-[6-9]\d{3}[A-Z]*NX|IDS-[6-9]\d{3}N|NVR|HWN-|ERI-)/.test(m)) return 'nvr';
  if (/^(DS-[6-9]\d{3}[A-Z]*H|IDS-[6-9]\d{3}[A-Z]*H|DVR|HWD-)/.test(m)) return 'dvr';
  if (Number(analog) > 1) return 'dvr';
  if (Number(digital) > 0) return 'nvr';
  if (Number(analog) === 1) return 'camera';
  return null;
}

/* ------------------------------------------------------------- Qurilma bilan */

const isOk = (res) => res.status >= 200 && res.status < 300;

/** Faollashtirilganmi (parolsiz so'rov). null — aniqlab bo'lmadi */
async function activationStatus(conn) {
  try {
    const res = await call({ ...conn, username: '' }, '/SDK/activateStatus', { timeoutMs: 4000 });
    if (!isOk(res)) return null;
    return xml.bool(bodyText(res), 'Activated');
  } catch (err) {
    if (err instanceof IsapiError && (err.code === 'unreachable' || err.code === 'refused' || err.code === 'timeout')) throw err;
    return null;
  }
}

function authError(check) {
  if (check.locked || check.unlockSeconds > 0) {
    const minutes = Math.max(1, Math.ceil((check.unlockSeconds || 1800) / 60));
    return new IsapiError('locked', `Qurilma noto‘g‘ri parol tufayli bloklangan — ${minutes} daqiqadan keyin urinib ko‘ring`, {
      unlockSeconds: check.unlockSeconds || null,
      retryLoginTime: 0,
    });
  }
  const left = Number.isInteger(check.retryLoginTime) ? check.retryLoginTime : null;
  return new IsapiError('auth', left !== null ? `Login yoki parol noto‘g‘ri (yana ${left} ta urinish)` : 'Login yoki parol noto‘g‘ri', {
    retryLoginTime: left,
  });
}

/** Parolni BITTA so'rov bilan tekshiradi. true — to'g'ri; null — qurilma bu tekshiruvni bilmaydi */
async function checkLogin(conn) {
  const res = await call(conn, '/ISAPI/Security/userCheck', { timeoutMs: 6000 });
  const check = parseUserCheck(bodyText(res));
  if (res.status === 401 || check.status === 401) throw authError(check);
  if (res.status === 403) throw new IsapiError('forbidden', 'Bu foydalanuvchida ruxsat yo‘q — admin yoki «Operator» bilan kiring');
  if (isOk(res)) return true;
  return null;
}

async function getXml(conn, path, { optional = false } = {}) {
  const res = await call(conn, path);
  if (isOk(res)) return bodyText(res);
  if (res.status === 401) throw authError(parseUserCheck(bodyText(res)));
  if (optional) return null;
  if (res.status === 404 || res.status === 400 || res.status === 403) {
    throw new IsapiError('not_hikvision', 'Qurilma Hikvision ISAPI ni qo‘llamaydi — kamerani qo‘lda qo‘shing');
  }
  throw new IsapiError('bad_response', `Qurilma xatosi (HTTP ${res.status})`);
}

const optionalXml = (conn, path) => getXml(conn, path, { optional: true }).catch((err) => {
  if (err instanceof IsapiError && (err.code === 'auth' || err.code === 'locked')) throw err;
  return null;
});

const streamInfo = (s) => (s ? { codec: s.codec, width: s.width, height: s.height, fps: s.fps } : null);

/** Zavod nomlari («IP CAMERA», «Network Video Recorder») — kanal nomi sifatida foydasiz */
const DEFAULT_DEVICE_NAMES = /^(ip ?camera|ip ?dome|ipc|network video recorder|embedded net (dvr|nvr)|nvr|dvr|hikvision)$/i;
const meaningfulName = (name) => Boolean(name && name.trim() && !DEFAULT_DEVICE_NAMES.test(name.trim()));

/**
 * Kanallar ro'yxati: NVR/DVR — IP (va analog) kanallar, kamera — o'z kanali.
 * channel — RTSP dagi raqam (/Streaming/Channels/{channel}01 va {channel}02).
 */
async function listChannels(conn, kind, info) {
  const channels = new Map();
  const ensure = (channel) => {
    if (!channels.has(channel)) {
      channels.set(channel, { channel, name: null, online: null, sourceIp: null, model: null, main: null, sub: null });
    }
    return channels.get(channel);
  };
  const addStreams = (streams) => {
    for (const s of streams) {
      const entry = ensure(s.channel);
      if (s.stream === 'main') entry.main = streamInfo(s);
      if (s.stream === 'sub') entry.sub = streamInfo(s);
      if (!entry.name && s.name) entry.name = s.name;
    }
  };

  if (kind === 'nvr' || kind === 'dvr') {
    const [proxyXml, statusXml, proxyStreamsXml] = await Promise.all([
      optionalXml(conn, '/ISAPI/ContentMgmt/InputProxy/channels'),
      optionalXml(conn, '/ISAPI/ContentMgmt/InputProxy/channels/status'),
      optionalXml(conn, '/ISAPI/ContentMgmt/StreamingProxy/channels'),
    ]);
    const proxies = new Map(parseInputProxyChannels(proxyXml ?? '').map((p) => [p.id, p]));
    const statuses = parseInputProxyStatus(statusXml ?? '');
    const proxyStreams = parseStreamingChannels(proxyStreamsXml ?? '');
    // Oqim -> kirish kanali: videoInputChannelID bo'lsa o'sha, bo'lmasa 101 -> 1
    const inputOf = new Map();
    for (const s of proxyStreams) {
      if (!inputOf.has(s.channel)) inputOf.set(s.channel, Number.isInteger(s.inputId) && s.inputId > 0 ? s.inputId : s.channel);
    }
    addStreams(proxyStreams);
    // Oqimlar ro'yxati bo'lmasa — IP kanal raqami RTSP kanaliga teng (NVR da 1 -> 101)
    if (!proxyStreams.length) {
      for (const id of proxies.keys()) {
        if (id >= 1 && id <= MAX_CHANNEL) {
          ensure(id);
          inputOf.set(id, id);
        }
      }
    }
    for (const [channel, inputId] of inputOf) {
      const entry = channels.get(channel);
      if (!entry) continue;
      const proxy = proxies.get(inputId);
      const status = statuses.get(inputId);
      if (proxy?.name) entry.name = proxy.name;
      entry.sourceIp = proxy?.ip ?? status?.ip ?? null;
      entry.model = status?.model ?? null;
      entry.online = status ? status.online : null;
      // Kamera ulanmagan bo'sh kanal (IP yo'q, holat yo'q) — ro'yxatga kirmaydi
      if (!proxy && !status && proxies.size > 0) channels.delete(channel);
    }
    // DVR (gibrid): analog kanallar o'z oqimlarida (/ISAPI/Streaming/channels: 101, 201, ...)
    if (kind === 'dvr') {
      const [inputsXml, streamsXml] = await Promise.all([
        optionalXml(conn, '/ISAPI/System/Video/inputs/channels'),
        optionalXml(conn, '/ISAPI/Streaming/channels'),
      ]);
      const inputs = new Map(parseVideoInputs(inputsXml ?? '').map((c) => [c.id, c]));
      const analog = parseStreamingChannels(streamsXml ?? '').filter((s) => !channels.has(s.channel));
      addStreams(analog);
      for (const s of analog) {
        const entry = channels.get(s.channel);
        const input = inputs.get(s.channel);
        if (!entry || !input) continue;
        if (input.name) entry.name = input.name;
        if (input.enabled === false) channels.delete(s.channel);
      }
    }
  } else {
    const [streamsXml, inputsXml] = await Promise.all([
      optionalXml(conn, '/ISAPI/Streaming/channels'),
      optionalXml(conn, '/ISAPI/System/Video/inputs/channels'),
    ]);
    addStreams(parseStreamingChannels(streamsXml ?? ''));
    if (!channels.size) ensure(1);
    const inputs = new Map(parseVideoInputs(inputsXml ?? '').map((c) => [c.id, c]));
    for (const entry of channels.values()) {
      entry.online = true;
      entry.sourceIp = conn.host;
      entry.model = info.model;
      const inputName = inputs.get(entry.channel)?.name;
      // Bitta kanalli kamera: qurilma nomi o'zgartirilgan bo'lsa (masalan «Stol 3») — o'sha
      entry.name = channels.size === 1 && meaningfulName(info.name) ? info.name : inputName || entry.name || info.model;
    }
  }

  return [...channels.values()]
    .filter((c) => c.channel >= 1 && c.channel <= MAX_CHANNEL)
    .sort((a, b) => a.channel - b.channel)
    .map((c) => ({ ...c, name: (c.name || `Kanal ${c.channel}`).slice(0, 60) }));
}

/**
 * Qurilmani to'liq o'rganadi: faollashtirish -> parol (1 so'rov) -> model -> RTSP port -> kanallar.
 * @param {{ host: string, httpPort?: number, username: string, password: string, request?: Function }} options
 */
async function inspectDevice({ host, httpPort = 80, username, password, request: send = request }) {
  const conn = { host, httpPort, username, password, request: send };
  const activated = await activationStatus(conn);
  if (activated === false) {
    throw new IsapiError('not_activated', 'Qurilma faollashtirilmagan (unga hali parol qo‘yilmagan)');
  }
  const login = await checkLogin(conn);
  const infoXml = await getXml(conn, '/ISAPI/System/deviceInfo');
  if (!/<(?:\w+:)?DeviceInfo[\s>]/.test(infoXml)) {
    throw new IsapiError('not_hikvision', 'Qurilma Hikvision ISAPI ni qo‘llamaydi — kamerani qo‘lda qo‘shing');
  }
  const info = parseDeviceInfo(infoXml);
  const accessXml = await optionalXml(conn, '/ISAPI/Security/adminAccesses');
  const rtspPort = parseRtspPort(accessXml ?? '') ?? DEFAULT_RTSP_PORT;
  const kind = classifyDevice({ deviceType: info.deviceType, model: info.model }) ?? 'camera';
  const channels = await listChannels(conn, kind, info);
  return {
    device: {
      host,
      httpPort,
      rtspPort,
      kind,
      model: info.model,
      name: info.name,
      serial: info.serial,
      mac: info.mac,
      firmware: info.firmware,
      loginChecked: login === true,
    },
    channels,
  };
}

const isJpeg = (buf) => Buffer.isBuffer(buf) && buf.length > 100 && buf[0] === 0xff && buf[1] === 0xd8;

/**
 * Kanal surati (JPEG). Avval qo'shimcha oqimdan (kichik), keyin asosiydan; NVR da —
 * StreamingProxy ham. Topilmasa null (chaqiruvchi RTSP orqali urinishi mumkin).
 */
async function fetchPicture({ host, httpPort = 80, username, password, request: send = request }, channel, kind = 'camera') {
  const ch = Number(channel);
  if (!Number.isInteger(ch) || ch < 1 || ch > MAX_CHANNEL) throw new IsapiError('bad_response', 'Kanal raqami noto‘g‘ri');
  const conn = { host, httpPort, username, password, request: send };
  const paths = [`/ISAPI/Streaming/channels/${ch}02/picture`, `/ISAPI/Streaming/channels/${ch}01/picture`];
  if (kind === 'nvr' || kind === 'dvr') paths.push(`/ISAPI/ContentMgmt/StreamingProxy/channels/${ch}01/picture`);
  for (const path of paths) {
    const res = await call(conn, path, { maxBytes: MAX_JPEG_BYTES, timeoutMs: 8000 });
    if (res.status === 401) throw authError(parseUserCheck(bodyText(res)));
    if (isOk(res) && isJpeg(res.body)) return res.body;
  }
  return null;
}

module.exports = {
  IsapiError,
  DEFAULT_RTSP_PORT,
  MAX_CHANNEL,
  request,
  call,
  challengesOf,
  parseAuthParams,
  digestAuthorization,
  parseDeviceInfo,
  parseUserCheck,
  parseInputProxyChannels,
  parseInputProxyStatus,
  parseStreamingChannels,
  parseVideoInputs,
  parseRtspPort,
  normalizeCodec,
  normalizeMac,
  classifyDevice,
  activationStatus,
  checkLogin,
  listChannels,
  inspectDevice,
  fetchPicture,
  isJpeg,
};
