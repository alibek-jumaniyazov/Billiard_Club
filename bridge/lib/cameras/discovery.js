'use strict';

/**
 * KAMERALARNI TARMOQDAN TOPISH — kompyuter turgan lokal tarmoqdagi NVR/DVR va IP kameralar.
 *
 * Uch usul BIR VAQTDA ishlaydi (biri ishlamasa ham qolganlari topadi):
 *  1) Hikvision SADP (UDP 37020, multicast 239.255.255.250) — Hikvision/HiWatch ning o'z
 *     qidiruv protokoli: model, MAC, seriya, faollashtirilganmi, kanallar soni. Qurilma
 *     BOSHQA IP tarmoqda bo'lsa ham topiladi (shunda «boshqa tarmoqda» deb ko'rsatiladi).
 *  2) ONVIF WS-Discovery (UDP 3702) — boshqa brendlar (Dahua, Uniview, ...) ham.
 *  3) RTSP porti (554) bo'yicha tezkor tekshiruv — kompyuter tarmog'idagi (/24) manzillar;
 *     multicast yopilgan tarmoqlarda (ba'zi routerlar, Wi-Fi) ham topadi.
 *
 * Hech qanday parol yuborilmaydi va qurilma sozlamasi o'zgarmaydi. npm bog'liqligi YO'Q.
 */

const os = require('node:os');
const net = require('node:net');
const dgram = require('node:dgram');
const crypto = require('node:crypto');
const xml = require('./xml');
const hik = require('./hikvision');

const MULTICAST_GROUP = '239.255.255.250';
const SADP_PORT = 37020;
const WSD_PORT = 3702;
const RTSP_PORT = 554;
const HIKVISION_SDK_PORT = 8000;
const DAHUA_SDK_PORT = 37777;
const MAX_SWEEP_HOSTS = 1024;
const MAX_DEVICES = 128;

/**
 * Docker / VPN / virtual adapterlar — kameralar ular ortida emas.
 * DIQQAT: Hyper-V «tashqi kommutator» bo'lsa kompyuterning HAQIQIY LAN ulanishi ham
 * «vEthernet (LAN)» deb nomlanadi — shuning uchun faqat «Default Switch»/WSL virtual
 * hisoblanadi, internetga chiqadigan (asosiy) adapter esa nomidan qat'i nazar jismoniy.
 * (Linux «veth1a2b3c» — faqat to'liq nom: «vEthernet» ham «veth» + hex harf bilan boshlanadi.)
 */
const VIRTUAL_IFACE_RE =
  /docker|^veth[0-9a-f]+$|^br-[0-9a-f]+$|virbr|vmnet|vboxnet|vethernet \((default switch|wsl|[^)]*nat)|hyper-v|wsl|tailscale|zerotier|wg\d|tun\d|tap\d|tap-windows|utun|ppp|loopback|bluetooth|vmware|virtualbox|npcap|radmin|hamachi|openvpn|wireguard/i;

const IPV4_RE = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const isIPv4 = (ip) => IPV4_RE.test(String(ip ?? ''));
const ipToInt = (ip) => String(ip).split('.').reduce((acc, octet) => acc * 256 + Number(octet), 0);
const intToIp = (n) => [Math.floor(n / 16777216) % 256, Math.floor(n / 65536) % 256, Math.floor(n / 256) % 256, n % 256].join('.');
const maskOf = (prefix) => (prefix <= 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0);

/** '255.255.255.0' -> 24 (uzluksiz bo'lmasa null) */
function prefixOf(netmask) {
  if (!isIPv4(netmask)) return null;
  const bits = ipToInt(netmask).toString(2).padStart(32, '0');
  if (!/^1*0*$/.test(bits)) return null;
  const firstZero = bits.indexOf('0');
  return firstZero === -1 ? 32 : firstZero;
}

/** Xususiy (lokal) manzil: 10/8, 172.16/12, 192.168/16, 169.254/16 */
function isPrivate(ip) {
  if (!isIPv4(ip)) return false;
  const [a, b] = String(ip).split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

const isLoopback = (ip) => isIPv4(ip) && String(ip).startsWith('127.');

/**
 * Internetga chiqishda ishlatiladigan lokal manzil (asosiy adapter). UDP soketni «connect»
 * qilish hech qanday paket YUBORMAYDI — tizim faqat marshrutni tanlaydi.
 */
function routedAddress(host = '8.8.8.8', timeoutMs = 700, createSocket = (o) => dgram.createSocket(o)) {
  return new Promise((resolve) => {
    let socket = null;
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        socket?.close();
      } catch {
        /* e'tiborsiz */
      }
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    try {
      socket = createSocket({ type: 'udp4' });
      socket.on('error', () => finish(null));
      socket.connect(53, host, () => {
        try {
          const address = socket.address()?.address;
          finish(isIPv4(address) && !/^(0\.|127\.|169\.254\.)/.test(address) ? address : null);
        } catch {
          finish(null);
        }
      });
    } catch {
      finish(null);
    }
  });
}

/**
 * Kompyuterning IPv4 tarmoqlari (jismoniy adapterlar birinchi).
 * @param {object} [ifaces] os.networkInterfaces()
 * @param {string|null} [primaryAddress] asosiy adapter manzili (routedAddress) — u hech qachon virtual emas
 */
function localNetworks(ifaces = os.networkInterfaces(), primaryAddress = null) {
  const list = [];
  for (const [name, addresses] of Object.entries(ifaces ?? {})) {
    for (const a of addresses ?? []) {
      const family = a.family === 4 ? 'IPv4' : a.family;
      if (family !== 'IPv4' || a.internal || !isIPv4(a.address)) continue;
      // 169.254.x.x — DHCP ishlamagan adapter (kabel yo'q / router yo'q)
      if (a.address.startsWith('169.254.')) continue;
      const prefix = prefixOf(a.netmask) ?? 24;
      const mask = maskOf(prefix);
      list.push({
        name,
        address: a.address,
        netmask: a.netmask,
        prefix,
        mask,
        network: (ipToInt(a.address) & mask) >>> 0,
        primary: a.address === primaryAddress,
        virtual: a.address !== primaryAddress && VIRTUAL_IFACE_RE.test(name),
      });
    }
  }
  return list.sort((x, y) => Number(x.virtual) - Number(y.virtual) || Number(y.primary) - Number(x.primary));
}

const inNetwork = (ip, network) => isIPv4(ip) && ((ipToInt(ip) & network.mask) >>> 0) === network.network;

/**
 * Kamera manzili sifatida qabul qilinadimi: lokal tarmoq (xususiy diapazon yoki kompyuter
 * tarmoqlaridan biri) yoki shu kompyuter. Internetdagi manzillarga parol yuborilmaydi.
 */
function isLanTarget(ip, networks = localNetworks()) {
  if (!isIPv4(ip)) return false;
  if (isLoopback(ip) || isPrivate(ip)) return true;
  return networks.some((n) => inNetwork(ip, n));
}

/** Tekshiriladigan manzillar: jismoniy xususiy tarmoqlar (katta tarmoqda — o'z /24 qismi) */
function sweepHosts(networks, { maxHosts = MAX_SWEEP_HOSTS } = {}) {
  const own = new Set(networks.map((n) => n.address));
  const hosts = new Set();
  for (const n of networks) {
    if (n.virtual || !isPrivate(n.address)) continue;
    const prefix = n.prefix < 22 ? 24 : n.prefix;
    if (prefix >= 31) continue;
    const mask = maskOf(prefix);
    const base = (ipToInt(n.address) & mask) >>> 0;
    const size = 2 ** (32 - prefix);
    for (let i = 1; i < size - 1 && hosts.size < maxHosts; i += 1) {
      const ip = intToIp(base + i);
      if (!own.has(ip)) hosts.add(ip);
    }
  }
  return [...hosts];
}

/** TCP port ochiqmi (paket ma'lumotsiz — faqat ulanish) */
function portOpen(host, port, timeoutMs = 700, connect = net.connect) {
  return new Promise((resolve) => {
    let done = false;
    let socket = null;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        socket?.destroy();
      } catch {
        /* e'tiborsiz */
      }
      resolve(value);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    try {
      socket = connect({ host, port });
      socket.once('connect', () => finish(true));
      socket.once('error', () => finish(false));
    } catch {
      finish(false);
    }
  });
}

/** Ko'p manzilni cheklangan parallellikda tekshiradi */
async function sweep({ hosts, port = RTSP_PORT, timeoutMs = 700, concurrency = 128, connect } = {}) {
  const open = [];
  const queue = [...(hosts ?? [])];
  const worker = async () => {
    while (queue.length) {
      const host = queue.shift();
      if (await portOpen(host, port, timeoutMs, connect)) open.push(host);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
  return open.sort((a, b) => ipToInt(a) - ipToInt(b));
}

/* -------------------------------------------------------------------- SADP */

const sadpProbeMessage = (uuid) =>
  `<?xml version="1.0" encoding="utf-8"?><Probe><Uuid>${xml.escape(uuid)}</Uuid><Types>inquiry</Types></Probe>`;

/** SADP javobi (ProbeMatch) -> qurilma yoki null */
function parseSadp(text) {
  const body = String(text ?? '');
  if (!/<ProbeMatch[\s>]/.test(body)) return null;
  const ip = xml.text(body, 'IPv4Address');
  if (!isIPv4(ip)) return null;
  const port = (tag) => {
    const value = xml.int(body, tag);
    return Number.isInteger(value) && value > 0 && value < 65536 ? value : null;
  };
  return {
    ip,
    mac: hik.normalizeMac(xml.text(body, 'MAC')),
    model: xml.text(body, 'DeviceDescription') || null,
    serial: xml.text(body, 'DeviceSN') || null,
    httpPort: port('HttpPort'),
    sdkPort: port('CommandPort'),
    activated: xml.bool(body, 'Activated'),
    dhcp: xml.bool(body, 'DHCP'),
    subnetMask: xml.text(body, 'IPv4SubnetMask') || null,
    gateway: xml.text(body, 'IPv4Gateway') || null,
    analog: xml.int(body, 'AnalogChannelNum'),
    digital: xml.int(body, 'DigitalChannelNum'),
    firmware: xml.text(body, 'SoftwareVersion') || null,
  };
}

/** UDP soketga yuborish (va'da) */
const sendTo = (socket, message, port, host) =>
  new Promise((resolve) => {
    try {
      socket.send(message, port, host, () => resolve());
    } catch {
      resolve();
    }
  });

/**
 * Multicast so'rov yuborib, javoblarni `timeoutMs` davomida yig'adi.
 * Har jismoniy tarmoq adapteridan alohida yuboriladi (kompyuterda Wi-Fi + kabel bo'lishi mumkin).
 */
function multicastProbe({ networks, timeoutMs, bindPort, sendPort, message, parse, createSocket, join }) {
  return new Promise((resolve) => {
    const found = [];
    let socket = null;
    let done = false;
    let timer = null;
    const finish = (error = null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        socket?.close();
      } catch {
        /* e'tiborsiz */
      }
      resolve({ found, error });
    };
    const start = (port, retry) => {
      socket = createSocket({ type: 'udp4', reuseAddr: true });
      socket.on('message', (buf, rinfo) => {
        if (buf.length > 64 * 1024) return;
        for (const item of parse(buf.toString('utf8'), rinfo.address)) found.push(item);
      });
      socket.on('error', (err) => {
        // Port band (masalan, SADP dasturi ochiq) — tasodifiy portdan urinib ko'ramiz
        if (retry && (err.code === 'EADDRINUSE' || err.code === 'EACCES')) {
          try {
            socket.close();
          } catch {
            /* e'tiborsiz */
          }
          start(0, false);
          return;
        }
        finish(err.code || err.message);
      });
      socket.bind(port, async () => {
        try {
          socket.setMulticastLoopback(false);
        } catch {
          /* e'tiborsiz */
        }
        if (join) {
          for (const n of networks) {
            try {
              socket.addMembership(MULTICAST_GROUP, n.address);
            } catch {
              /* adapter multicastni qo'llamasa — o'tkazib yuboramiz */
            }
          }
        }
        // UDP yo'qolishi mumkin — ikki marta yuboriladi
        for (let round = 0; round < 2 && !done; round += 1) {
          for (const n of networks) {
            if (done) break;
            try {
              socket.setMulticastInterface(n.address);
            } catch {
              continue;
            }
            for (const m of message()) await sendTo(socket, m, sendPort, MULTICAST_GROUP);
          }
          if (round === 0) await new Promise((r) => setTimeout(r, Math.min(600, timeoutMs / 3)));
        }
      });
    };
    timer = setTimeout(() => finish(), timeoutMs);
    if (!networks.length) {
      finish();
      return;
    }
    try {
      start(bindPort, bindPort !== 0);
    } catch (err) {
      finish(err?.code || String(err));
    }
  });
}

/** Hikvision SADP qidiruvi */
async function sadpProbe({ networks, timeoutMs = 3000, createSocket = (o) => dgram.createSocket(o) } = {}) {
  const uuid = crypto.randomUUID().toUpperCase();
  const { found, error } = await multicastProbe({
    networks,
    timeoutMs,
    bindPort: SADP_PORT,
    sendPort: SADP_PORT,
    join: true,
    message: () => [Buffer.from(sadpProbeMessage(uuid))],
    parse: (text) => {
      const device = parseSadp(text);
      return device ? [device] : [];
    },
    createSocket,
  });
  const byKey = new Map();
  for (const d of found) byKey.set(d.mac || d.ip, d);
  return { devices: [...byKey.values()], error };
}

/* ------------------------------------------------------------------- ONVIF */

const onvifProbeMessage = (types) =>
  '<?xml version="1.0" encoding="UTF-8"?>' +
  '<e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope" xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing" ' +
  'xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" xmlns:dn="http://www.onvif.org/ver10/network/wsdl" ' +
  'xmlns:tds="http://www.onvif.org/ver10/device/wsdl">' +
  `<e:Header><w:MessageID>uuid:${crypto.randomUUID()}</w:MessageID>` +
  '<w:To e:mustUnderstand="true">urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To>' +
  '<w:Action e:mustUnderstand="true">http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action></e:Header>' +
  `<e:Body><d:Probe><d:Types>${types}</d:Types></d:Probe></e:Body></e:Envelope>`;

/** Brend: ONVIF nomi / modeli bo'yicha */
function vendorOf(...texts) {
  const t = texts.filter(Boolean).join(' ');
  if (/hikvision|hiwatch|hik-?connect|\bDS-\d|\bHWI-|\bHWN-|\bHWD-/i.test(t)) return 'hikvision';
  if (/dahua|imou|amcrest|\bDH-|\bIPC-H[DF]|\bNVR\d{2}/i.test(t)) return 'dahua';
  if (/uniview|\bUNV\b|\bIPC\d{3,}/i.test(t)) return 'uniview';
  if (/reolink/i.test(t)) return 'reolink';
  if (/tp-?link|tapo|vigi/i.test(t)) return 'tplink';
  return null;
}

/** ONVIF ProbeMatches -> qurilmalar */
function parseOnvif(text, fromIp = null) {
  const out = [];
  for (const block of xml.blocks(text, 'ProbeMatch')) {
    const xaddrs = (xml.text(block, 'XAddrs') ?? '').split(/\s+/).filter(Boolean);
    const scopes = (xml.text(block, 'Scopes') ?? '').split(/\s+/).filter(Boolean);
    const types = xml.text(block, 'Types') ?? '';
    let ip = null;
    let httpPort = null;
    for (const address of xaddrs) {
      try {
        const url = new URL(address);
        if (!isIPv4(url.hostname)) continue;
        if (!ip || url.hostname === fromIp) {
          ip = url.hostname;
          httpPort = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
        }
      } catch {
        /* noto'g'ri manzil */
      }
    }
    if (!ip && isIPv4(fromIp)) ip = fromIp;
    if (!ip) continue;
    const scope = (key) => {
      const found = scopes.find((s) => s.toLowerCase().startsWith(`onvif://www.onvif.org/${key}/`));
      if (!found) return null;
      try {
        return decodeURIComponent(found.slice(`onvif://www.onvif.org/${key}/`.length)).replace(/_/g, ' ').trim() || null;
      } catch {
        return null;
      }
    };
    const name = scope('name');
    const hardware = scope('hardware');
    out.push({
      ip,
      httpPort,
      name,
      model: hardware,
      vendor: vendorOf(name, hardware),
      nvt: /NetworkVideoTransmitter/i.test(types) || scopes.some((s) => /type\/(video_encoder|NetworkVideoTransmitter)/i.test(s)),
    });
  }
  return out;
}

async function onvifProbe({ networks, timeoutMs = 3000, createSocket = (o) => dgram.createSocket(o) } = {}) {
  const { found, error } = await multicastProbe({
    networks,
    timeoutMs,
    bindPort: 0,
    sendPort: WSD_PORT,
    join: false,
    message: () => [Buffer.from(onvifProbeMessage('dn:NetworkVideoTransmitter')), Buffer.from(onvifProbeMessage('tds:Device'))],
    parse: (text, from) => parseOnvif(text, from),
    createSocket,
  });
  const byIp = new Map();
  for (const d of found) byIp.set(d.ip, { ...byIp.get(d.ip), ...d, nvt: Boolean(byIp.get(d.ip)?.nvt || d.nvt) });
  return { devices: [...byIp.values()], error };
}

/* ------------------------------------------------------------ Aniqlash */

/**
 * Faqat RTSP porti bo'yicha topilgan manzil: Hikvision/Dahua ekanini parolsiz aniqlash.
 * Hikvision — /SDK/activateStatus (parolsiz) yoki 8000 (SDK) porti; Dahua — 37777.
 */
async function identifyHost(host, { request = hik.request, connect, timeoutMs = 1500 } = {}) {
  const result = { vendor: null, activated: null, httpPort: null };
  try {
    const res = await request({ host, port: 80, path: '/SDK/activateStatus', timeoutMs, maxBytes: 64 * 1024 });
    result.httpPort = 80;
    const body = res.body.toString('utf8');
    if (res.status === 200 && /<(?:\w+:)?Activated[\s>]/.test(body)) {
      result.vendor = 'hikvision';
      result.activated = xml.bool(body, 'Activated');
      return result;
    }
  } catch {
    /* veb-port yopiq yoki javob yo'q */
  }
  const [sdk, dahua] = await Promise.all([
    portOpen(host, HIKVISION_SDK_PORT, 600, connect),
    portOpen(host, DAHUA_SDK_PORT, 600, connect),
  ]);
  if (sdk) result.vendor = 'hikvision';
  else if (dahua) result.vendor = 'dahua';
  return result;
}

/** Ro'yxatda ko'rsatish tartibi: registratorlar, kameralar, noma'lumlar; keyin IP */
const KIND_ORDER = { nvr: 0, dvr: 1, camera: 2 };

/**
 * Tarmoqni to'liq tekshiradi (odatda 3–5 soniya).
 * @returns {Promise<{ devices: object[], networks: object[], methods: object, durationMs: number }>}
 */
async function scanNetwork({
  networks = null,
  timeoutMs = 3000,
  sweepPorts = true,
  createSocket,
  connect,
  request,
} = {}) {
  const started = Date.now();
  const all = networks ?? localNetworks(os.networkInterfaces(), await routedAddress());
  const physical = all.filter((n) => !n.virtual);
  const targets = (physical.length ? physical : all).slice(0, 6);
  const sweepList = sweepPorts ? sweepHosts(targets) : [];

  const safe = (promise) => promise.catch((err) => ({ devices: [], hosts: [], error: err?.code || err?.message || String(err) }));
  const [sadp, onvif, swept] = await Promise.all([
    safe(sadpProbe({ networks: targets, timeoutMs, ...(createSocket ? { createSocket } : {}) })),
    safe(onvifProbe({ networks: targets, timeoutMs, ...(createSocket ? { createSocket } : {}) })),
    safe(sweep({ hosts: sweepList, port: RTSP_PORT, connect }).then((hosts) => ({ hosts, error: null }))),
  ]);

  // Kalit: SADP da MAC (yangi kameralar bir xil zavod IP si bilan kelishi mumkin — ikkalasi ham
  // ko'rinsin), boshqalarida IP
  const entries = new Map();
  const upsert = (ip, patch, source, key = null) => {
    let entryKey = key;
    if (!entryKey) entryKey = [...entries.keys()].find((k) => entries.get(k).ip === ip) ?? `ip:${ip}`;
    const current = entries.get(entryKey) ?? {
      ip,
      mac: null,
      vendor: null,
      kind: null,
      model: null,
      name: null,
      serial: null,
      firmware: null,
      httpPort: null,
      rtspOpen: null,
      activated: null,
      analogChannels: null,
      digitalChannels: null,
      subnetMask: null,
      gateway: null,
      dhcp: null,
      sources: [],
    };
    for (const [field, value] of Object.entries(patch)) {
      if (value !== null && value !== undefined && (current[field] === null || current[field] === undefined)) current[field] = value;
    }
    if (!current.sources.includes(source)) current.sources.push(source);
    entries.set(entryKey, current);
  };

  for (const d of sadp.devices ?? []) {
    upsert(d.ip, {
      mac: d.mac,
      vendor: 'hikvision',
      model: d.model,
      serial: d.serial,
      firmware: d.firmware,
      httpPort: d.httpPort,
      activated: d.activated,
      analogChannels: d.analog,
      digitalChannels: d.digital,
      subnetMask: d.subnetMask,
      gateway: d.gateway,
      dhcp: d.dhcp,
    }, 'sadp', d.mac ? `mac:${d.mac}` : null);
  }
  for (const d of onvif.devices ?? []) {
    upsert(d.ip, { vendor: d.vendor, model: d.model, name: d.name, httpPort: d.httpPort }, 'onvif');
  }
  const sweptSet = new Set(swept.hosts ?? []);
  for (const ip of sweptSet) upsert(ip, { rtspOpen: true }, 'sweep');

  // Tekshirilgan diapazondagi, lekin RTSP porti javob bermagan qurilmalar
  const sweptRange = new Set(sweepList);
  for (const device of entries.values()) {
    if (device.rtspOpen === null && sweptRange.has(device.ip)) device.rtspOpen = sweptSet.has(device.ip);
  }

  // Faqat RTSP porti orqali topilganlar — brendini aniqlash (parolsiz)
  const unknown = [...entries.values()].filter((d) => !d.vendor).slice(0, 48);
  const queue = [...unknown];
  await Promise.all(Array.from({ length: Math.min(12, queue.length) }, async () => {
    while (queue.length) {
      const device = queue.shift();
      const found = await identifyHost(device.ip, { ...(request ? { request } : {}), ...(connect ? { connect } : {}) }).catch(() => null);
      if (!found) continue;
      if (found.vendor) device.vendor = found.vendor;
      if (device.activated === null && found.activated !== null) device.activated = found.activated;
      if (!device.httpPort && found.httpPort) device.httpPort = found.httpPort;
    }
  }));

  const ipCount = new Map();
  for (const d of entries.values()) ipCount.set(d.ip, (ipCount.get(d.ip) ?? 0) + 1);
  const devices = [...entries.values()]
    .map((d) => ({
      ...d,
      httpPort: d.httpPort ?? 80,
      // Modelsiz (faqat RTSP porti) — turi ulangandan keyin aniqlanadi
      kind: hik.classifyDevice({ model: d.model, analog: d.analogChannels, digital: d.digitalChannels }),
      reachable: targets.some((n) => inNetwork(d.ip, n)),
      ipConflict: (ipCount.get(d.ip) ?? 0) > 1,
    }))
    .sort((a, b) => (KIND_ORDER[a.kind] ?? 3) - (KIND_ORDER[b.kind] ?? 3) || ipToInt(a.ip) - ipToInt(b.ip))
    .slice(0, MAX_DEVICES);

  return {
    devices,
    networks: targets.map((n) => ({ name: n.name, address: n.address, prefix: n.prefix })),
    methods: {
      sadp: { count: sadp.devices?.length ?? 0, error: sadp.error ?? null },
      onvif: { count: onvif.devices?.length ?? 0, error: onvif.error ?? null },
      sweep: { count: sweptSet.size, checked: sweepList.length, error: swept.error ?? null },
    },
    durationMs: Date.now() - started,
  };
}

module.exports = {
  MULTICAST_GROUP,
  SADP_PORT,
  WSD_PORT,
  isIPv4,
  isPrivate,
  isLanTarget,
  ipToInt,
  intToIp,
  prefixOf,
  routedAddress,
  localNetworks,
  inNetwork,
  sweepHosts,
  portOpen,
  sweep,
  sadpProbeMessage,
  parseSadp,
  sadpProbe,
  onvifProbeMessage,
  parseOnvif,
  onvifProbe,
  vendorOf,
  identifyHost,
  scanNetwork,
};
