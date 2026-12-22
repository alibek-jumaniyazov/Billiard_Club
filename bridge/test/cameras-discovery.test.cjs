const assert = require('node:assert/strict');
const { test } = require('node:test');
const http = require('node:http');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const xml = require('../lib/cameras/xml');
const hik = require('../lib/cameras/hikvision');
const disc = require('../lib/cameras/discovery');
const engine = require('../lib/cameras');

/**
 * KAMERALARNI AVTOMATIK ULASH — tarmoqdan topish (SADP, ONVIF, RTSP porti) va Hikvision ISAPI.
 * ISAPI — haqiqiy HTTP server (Digest) bilan; multicast va TCP — soxta soket bilan.
 */

const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');
const fakeJpeg = (tag) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, tag), Buffer.from([0xff, 0xd9])]);

/* ------------------------------------------------------------------ XML */

test('xml: teglar, prefikslar, entity va CDATA', () => {
  const doc = '<a:Root><a:Item id="1"><name>Stol &amp; 1</name></a:Item><Item><name><![CDATA[VIP <2>]]></name></Item><n>&#x41;&#66;</n></a:Root>';
  assert.deepEqual(xml.blocks(doc, 'Item').map((b) => xml.text(b, 'name')), ['Stol & 1', 'VIP <2>']);
  assert.equal(xml.text(doc, 'n'), 'AB');
  assert.equal(xml.text(doc, 'missing'), null);
  assert.equal(xml.int('<x> 42 </x>', 'x'), 42);
  assert.equal(xml.int('<x>4a</x>', 'x'), null);
  assert.equal(xml.bool('<x>TRUE</x>', 'x'), true);
  assert.equal(xml.bool('<x>no</x>', 'x'), null);
  assert.equal(xml.text('<model>A</model><modelName>B</modelName>', 'modelName'), 'B', 'o‘xshash nomli teg aralashmaydi');
  assert.equal(xml.escape(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&apos;&amp;&apos;&lt;/a&gt;');
});

/* --------------------------------------------------------------- Digest */

test('digest: RFC 2617 va RFC 7616 namunalari, bir nechta WWW-Authenticate', () => {
  const rfc2617 = hik.digestAuthorization({
    username: 'Mufasa',
    password: 'Circle Of Life',
    method: 'GET',
    uri: '/dir/index.html',
    challenge: { params: { realm: 'testrealm@host.com', qop: 'auth,auth-int', nonce: 'dcd98b7102dd2f0e8b11d0f600bfb0c093', opaque: '5ccc069c403ebaf9f0171e9517f40e41' } },
    cnonce: '0a4f113b',
    nc: 1,
  });
  assert.match(rfc2617, /response="6629fae49393a05397450978507c4ef1"/);
  assert.match(rfc2617, /qop=auth, nc=00000001, cnonce="0a4f113b"/);
  assert.match(rfc2617, /opaque="5ccc069c403ebaf9f0171e9517f40e41"/);

  const params7616 = { realm: 'http-auth@example.org', qop: 'auth, auth-int', nonce: '7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v', opaque: 'FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS' };
  const base = { username: 'Mufasa', password: 'Circle of Life', method: 'GET', uri: '/dir/index.html', cnonce: 'f2/wE4q74E6zIJEtWaHKaf5wv/H5QzzpXusqGemxURZJ', nc: 1 };
  assert.match(hik.digestAuthorization({ ...base, challenge: { params: { ...params7616, algorithm: 'MD5' } } }), /response="8ca523f5e9506fed4657c9700eebdbec"/);
  assert.match(
    hik.digestAuthorization({ ...base, challenge: { params: { ...params7616, algorithm: 'SHA-256' } } }),
    /response="753927fa0e85d155564e2e272a28d1802ca10daf4496794697cf8db5856cb6c1"/,
  );

  const list = hik.challengesOf([
    'Content-Type', 'application/xml',
    'WWW-Authenticate', 'Digest qop="auth", realm="IP Camera(C1234)", nonce="abc, def", stale="FALSE"',
    'WWW-Authenticate', 'Basic realm="IP Camera(C1234)"',
  ]);
  assert.deepEqual(list.map((c) => c.scheme), ['digest', 'basic']);
  assert.equal(list[0].params.realm, 'IP Camera(C1234)');
  assert.equal(list[0].params.nonce, 'abc, def', 'qo‘shtirnoq ichidagi vergul');
  assert.equal(list[0].params.stale, 'FALSE');
});

/* ----------------------------------------------------------- Tahlilchilar */

test('ISAPI tahlilchilari: qurilma turi, oqimlar, RTSP port, MAC', () => {
  assert.equal(hik.classifyDevice({ deviceType: 'NVR' }), 'nvr');
  assert.equal(hik.classifyDevice({ deviceType: 'DVR' }), 'dvr');
  assert.equal(hik.classifyDevice({ deviceType: 'IPCamera' }), 'camera');
  assert.equal(hik.classifyDevice({ deviceType: 'IPDome' }), 'camera');
  for (const model of ['DS-7104NI-Q1/M', 'DS-7608NXI-K2', 'DS-7616NI-I2/16P', 'DS-9632NI-I8', 'iDS-7608NXI-M2/X']) {
    assert.equal(hik.classifyDevice({ model }), 'nvr', model);
  }
  for (const model of ['DS-7208HQHI-K1', 'iDS-7204HUHI-M1/S', 'DS-7216HGHI-K2']) assert.equal(hik.classifyDevice({ model }), 'dvr', model);
  for (const model of ['DS-2CD2443G0-IW', 'DS-2CD1043G0-I', 'DS-2DE2A404IW-DE3', 'HWI-B121H']) assert.equal(hik.classifyDevice({ model }), 'camera', model);
  assert.equal(hik.classifyDevice({ digital: 8 }), 'nvr');
  assert.equal(hik.classifyDevice({ analog: 4 }), 'dvr');
  assert.equal(hik.classifyDevice({ analog: 1, digital: 0 }), 'camera');
  assert.equal(hik.classifyDevice({}), null);

  const streams = hik.parseStreamingChannels(`<StreamingChannelList>
    <StreamingChannel><id>101</id><channelName>Stol 1</channelName><enabled>true</enabled>
      <Video><videoInputChannelID>1</videoInputChannelID><videoCodecType>H.265</videoCodecType>
      <videoResolutionWidth>2560</videoResolutionWidth><videoResolutionHeight>1440</videoResolutionHeight><maxFrameRate>2500</maxFrameRate></Video></StreamingChannel>
    <StreamingChannel><id>102</id><channelName>Stol 1</channelName><enabled>true</enabled>
      <Video><videoInputChannelID>1</videoInputChannelID><videoCodecType>H.264</videoCodecType>
      <videoResolutionWidth>640</videoResolutionWidth><videoResolutionHeight>360</videoResolutionHeight><maxFrameRate>15</maxFrameRate></Video></StreamingChannel>
    <StreamingChannel><id>103</id><Video><videoCodecType>MJPEG</videoCodecType></Video></StreamingChannel>
    <StreamingChannel><id>9901</id></StreamingChannel>
  </StreamingChannelList>`);
  assert.deepEqual(
    streams.map((s) => [s.id, s.channel, s.stream, s.codec, s.width, s.fps]),
    [[101, 1, 'main', 'hevc', 2560, 25], [102, 1, 'sub', 'h264', 640, 15], [103, 1, 'extra', 'mjpeg', null, null]],
    '99-kanal (64 dan katta) tashlanadi',
  );

  const access = (enabled, port) =>
    `<AdminAccessProtocolList><AdminAccessProtocol><id>1</id><enabled>true</enabled><protocol>HTTP</protocol><portNo>80</portNo></AdminAccessProtocol>
     <AdminAccessProtocol><id>4</id><enabled>${enabled}</enabled><protocol>RTSP</protocol><portNo>${port}</portNo></AdminAccessProtocol></AdminAccessProtocolList>`;
  assert.equal(hik.parseRtspPort(access(true, 10554)), 10554);
  assert.equal(hik.parseRtspPort(access(false, 554)), null);
  assert.equal(hik.parseRtspPort(access(true, 99999)), null);
  assert.equal(hik.parseRtspPort('<x/>'), null);

  assert.equal(hik.normalizeMac('C0-56-E3-AA-BB-CC'), 'c0:56:e3:aa:bb:cc');
  assert.equal(hik.normalizeMac('c056e3aabbcc'), 'c0:56:e3:aa:bb:cc');
  assert.equal(hik.normalizeMac('xx'), null);

  const check = hik.parseUserCheck('<userCheck><statusValue>401</statusValue><lockStatus>lock</lockStatus><unlockTime>1500</unlockTime><retryLoginTime>0</retryLoginTime></userCheck>');
  assert.deepEqual([check.status, check.locked, check.unlockSeconds, check.retryLoginTime], [401, true, 1500, 0]);
});

/* -------------------------------------------- Soxta Hikvision ISAPI serveri */

const REALM = 'DS-7608NI';
const PASSWORD = 'Sirli-Parol1';

const authParams = (header) =>
  Object.fromEntries([...String(header).replace(/^Digest\s+/i, '').matchAll(/(\w+)=(?:"([^"]*)"|([^\s,]+))/g)].map((m) => [m[1], m[2] ?? m[3]]));

/** Mustaqil (test ichidagi) Digest tekshiruvi — qurilma kabi */
const digestOk = (header, uri) => {
  if (!/^Digest\s/i.test(header ?? '')) return false;
  const p = authParams(header);
  const ha1 = md5(`${p.username}:${REALM}:${PASSWORD}`);
  const ha2 = md5(`GET:${p.uri}`);
  return p.username === 'admin' && p.uri === uri && p.qop === 'auth' && p.response === md5(`${ha1}:${p.nonce}:${p.nc}:${p.cnonce}:auth:${ha2}`);
};

const NVR_INFO = `<?xml version="1.0" encoding="UTF-8"?><DeviceInfo version="2.0" xmlns="http://www.hikvision.com/ver20/XMLSchema">
<deviceName>Network Video Recorder</deviceName><model>DS-7608NI-K2</model><serialNumber>DS-7608NI-K20820190101CCRRC12345WCVU</serialNumber>
<macAddress>c0:56:e3:11:22:33</macAddress><firmwareVersion>V4.30.085</firmwareVersion><firmwareReleasedDate>build 200925</firmwareReleasedDate>
<deviceType>NVR</deviceType></DeviceInfo>`;

const proxyChannel = (id, name, ip) =>
  `<InputProxyChannel><id>${id}</id><name>${name}</name><sourceInputPortDescriptor><proxyProtocol>HIKVISION</proxyProtocol>
   <addressingFormatType>ipaddress</addressingFormatType><ipAddress>${ip}</ipAddress><managePortNo>8000</managePortNo>
   <srcInputPort>1</srcInputPort><userName>admin</userName></sourceInputPortDescriptor></InputProxyChannel>`;
const proxyStatus = (id, online, ip, model) =>
  `<InputProxyChannelStatus><id>${id}</id><sourceInputPortDescriptor><ipAddress>${ip}</ipAddress><model>${model}</model></sourceInputPortDescriptor>
   <online>${online}</online><chanDetectResult>${online ? 'connect' : 'netUnreachable'}</chanDetectResult></InputProxyChannelStatus>`;
const proxyStream = (id, input, codec, w, h) =>
  `<StreamingChannel><id>${id}</id><channelName>x</channelName><enabled>true</enabled><Video><videoInputChannelID>${input}</videoInputChannelID>
   <videoCodecType>${codec}</videoCodecType><videoResolutionWidth>${w}</videoResolutionWidth><videoResolutionHeight>${h}</videoResolutionHeight>
   <maxFrameRate>2500</maxFrameRate></Video></StreamingChannel>`;

const NVR_ROUTES = {
  '/ISAPI/Security/userCheck': '<userCheck><statusValue>200</statusValue><statusString>OK</statusString><isActivated>true</isActivated></userCheck>',
  '/ISAPI/System/deviceInfo': NVR_INFO,
  '/ISAPI/Security/adminAccesses':
    '<AdminAccessProtocolList><AdminAccessProtocol><id>4</id><enabled>true</enabled><protocol>RTSP</protocol><portNo>10554</portNo></AdminAccessProtocol></AdminAccessProtocolList>',
  '/ISAPI/ContentMgmt/InputProxy/channels': `<InputProxyChannelList>${proxyChannel(1, 'Stol 1', '192.168.254.2')}${proxyChannel(2, 'IPCamera 02', '192.168.254.3')}${proxyChannel(3, 'Kassa', '192.168.254.4')}</InputProxyChannelList>`,
  '/ISAPI/ContentMgmt/InputProxy/channels/status': `<InputProxyChannelStatusList>${proxyStatus(1, true, '192.168.254.2', 'DS-2CD2443G0-IW')}${proxyStatus(2, true, '192.168.254.3', 'DS-2CD1043G0-I')}${proxyStatus(3, false, '192.168.254.4', 'DS-2CD1043G0-I')}</InputProxyChannelStatusList>`,
  // 4-kanal: oqim bor, lekin kamera ulanmagan (IP ham, holat ham yo'q) — ro'yxatga kirmaydi
  '/ISAPI/ContentMgmt/StreamingProxy/channels': `<StreamingChannelList>${proxyStream(101, 1, 'H.264', 2560, 1440)}${proxyStream(102, 1, 'H.264', 640, 360)}${proxyStream(201, 2, 'H.264', 1920, 1080)}${proxyStream(202, 2, 'H.265', 640, 480)}${proxyStream(301, 3, 'H.264', 1920, 1080)}${proxyStream(302, 3, 'H.264', 640, 360)}${proxyStream(401, 4, 'H.264', 1920, 1080)}</StreamingChannelList>`,
  '/ISAPI/Streaming/channels/102/picture': fakeJpeg(1),
  '/ISAPI/ContentMgmt/StreamingProxy/channels/201/picture': fakeJpeg(2),
  '/ISAPI/Streaming/channels/202/picture': { status: 403, body: '<ResponseStatus><statusCode>4</statusCode></ResponseStatus>' },
  '/big': 'x'.repeat(5000),
};

/**
 * Hikvision kabi server: /SDK/activateStatus parolsiz, qolgani Digest bilan.
 * mode: 'ok' | 'wrong' (parol mos emas deb javob beradi) | 'locked'
 */
async function isapiServer({ routes = NVR_ROUTES, activated = true, mode = 'ok', retryLeft = 3 } = {}) {
  const log = [];
  const server = http.createServer((req, res) => {
    const auth = req.headers.authorization ?? null;
    log.push({ path: req.url, auth: Boolean(auth) });
    if (req.url === '/hang') return; // javob bermaydigan qurilma
    if (req.url === '/SDK/activateStatus') {
      res.writeHead(200, { 'Content-Type': 'application/xml' });
      res.end(`<?xml version="1.0" encoding="UTF-8"?><ActivateStatus><Activated>${activated}</Activated></ActivateStatus>`);
      return;
    }
    const unauthorized = (body = '<userCheck><statusValue>401</statusValue><statusString>Unauthorized</statusString></userCheck>') => {
      res.setHeader('WWW-Authenticate', [`Digest qop="auth", realm="${REALM}", nonce="${crypto.randomBytes(16).toString('hex')}", stale="FALSE"`, `Basic realm="${REALM}"`]);
      res.writeHead(401, { 'Content-Type': 'application/xml' });
      res.end(body);
    };
    if (!auth) return unauthorized();
    if (mode === 'locked') {
      return unauthorized('<userCheck><statusValue>401</statusValue><lockStatus>lock</lockStatus><unlockTime>1500</unlockTime><retryLoginTime>0</retryLoginTime></userCheck>');
    }
    if (mode === 'wrong' || !digestOk(auth, req.url)) {
      return unauthorized(`<userCheck><statusValue>401</statusValue><lockStatus>unlock</lockStatus><unlockTime>0</unlockTime><retryLoginTime>${retryLeft}</retryLoginTime></userCheck>`);
    }
    const route = routes[req.url];
    if (route === undefined) {
      res.writeHead(404, { 'Content-Type': 'application/xml' });
      res.end('<ResponseStatus><statusCode>4</statusCode><subStatusCode>notSupport</subStatusCode></ResponseStatus>');
      return;
    }
    const { status = 200, body } = typeof route === 'object' && !Buffer.isBuffer(route) ? route : { body: route };
    res.writeHead(status, { 'Content-Type': Buffer.isBuffer(body) ? 'image/jpeg' : 'application/xml' });
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    log,
    authed: () => log.filter((r) => r.auth).length,
    close: () => {
      server.closeAllConnections?.();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

test('inspectDevice: NVR — model, RTSP port, kanallar (onlayn/oflayn, H.265), bo‘sh kanal tashlanadi', async () => {
  const srv = await isapiServer();
  try {
    const res = await hik.inspectDevice({ host: '127.0.0.1', httpPort: srv.port, username: 'admin', password: PASSWORD });
    assert.deepEqual(res.device, {
      host: '127.0.0.1',
      httpPort: srv.port,
      rtspPort: 10554,
      kind: 'nvr',
      model: 'DS-7608NI-K2',
      name: 'Network Video Recorder',
      serial: 'DS-7608NI-K20820190101CCRRC12345WCVU',
      mac: 'c0:56:e3:11:22:33',
      firmware: 'V4.30.085 build 200925',
      loginChecked: true,
    });
    assert.deepEqual(
      res.channels.map((c) => [c.channel, c.name, c.online, c.sourceIp, c.model]),
      [
        [1, 'Stol 1', true, '192.168.254.2', 'DS-2CD2443G0-IW'],
        [2, 'IPCamera 02', true, '192.168.254.3', 'DS-2CD1043G0-I'],
        [3, 'Kassa', false, '192.168.254.4', 'DS-2CD1043G0-I'],
      ],
    );
    assert.deepEqual(res.channels[0].main, { codec: 'h264', width: 2560, height: 1440, fps: 25 });
    assert.deepEqual(res.channels[0].sub, { codec: 'h264', width: 640, height: 360, fps: 25 });
    assert.equal(res.channels[1].sub.codec, 'hevc');
    assert.ok(srv.log.every((r) => !/[?&]|%/.test(r.path)), 'faqat qat‘iy yo‘llar');
    assert.ok(srv.log.some((r) => r.path === '/SDK/activateStatus' && !r.auth), 'faollashtirish parolsiz tekshiriladi');
  } finally {
    await srv.close();
  }
});

test('inspectDevice: noto‘g‘ri parol — BITTA urinish, qolgan urinishlar soni qaytadi', async () => {
  const srv = await isapiServer({ mode: 'wrong', retryLeft: 2 });
  try {
    await assert.rejects(
      hik.inspectDevice({ host: '127.0.0.1', httpPort: srv.port, username: 'admin', password: 'xato' }),
      (err) => err instanceof hik.IsapiError && err.code === 'auth' && err.retryLoginTime === 2 && /2 ta urinish/.test(err.message),
    );
    assert.equal(srv.authed(), 1, 'qurilmani bloklamaslik uchun parol faqat bir marta yuboriladi');
  } finally {
    await srv.close();
  }
});

test('inspectDevice: bloklangan, faollashtirilmagan, yopiq port, javobsiz qurilma', async () => {
  const locked = await isapiServer({ mode: 'locked' });
  try {
    await assert.rejects(
      hik.inspectDevice({ host: '127.0.0.1', httpPort: locked.port, username: 'admin', password: PASSWORD }),
      (err) => err.code === 'locked' && err.unlockSeconds === 1500 && /25 daqiqa/.test(err.message),
    );
    assert.equal(locked.authed(), 1);
  } finally {
    await locked.close();
  }

  const fresh = await isapiServer({ activated: false });
  try {
    await assert.rejects(hik.inspectDevice({ host: '127.0.0.1', httpPort: fresh.port, username: 'admin', password: PASSWORD }), (err) => err.code === 'not_activated');
    assert.equal(fresh.authed(), 0, 'faollashtirilmagan qurilmaga parol yuborilmaydi');
  } finally {
    await fresh.close();
  }

  // Yopiq port: server ochib-yopilgan port
  const tmp = await isapiServer();
  const closedPort = tmp.port;
  await tmp.close();
  await assert.rejects(hik.inspectDevice({ host: '127.0.0.1', httpPort: closedPort, username: 'admin', password: 'x' }), (err) => err.code === 'refused');

  const hang = await isapiServer();
  try {
    await assert.rejects(hik.request({ host: '127.0.0.1', port: hang.port, path: '/hang', timeoutMs: 300 }), (err) => err.code === 'timeout');
    await assert.rejects(
      hik.call({ host: '127.0.0.1', httpPort: hang.port, username: 'admin', password: PASSWORD }, '/big', { maxBytes: 1000 }),
      (err) => err.code === 'too_large',
    );
  } finally {
    await hang.close();
  }
});

test('inspectDevice: bitta kamera — o‘z kanali, qurilma nomi (masalan «Stol 3») kanal nomi bo‘ladi', async () => {
  const srv = await isapiServer({
    routes: {
      '/ISAPI/Security/userCheck': '<userCheck><statusValue>200</statusValue></userCheck>',
      '/ISAPI/System/deviceInfo': '<DeviceInfo><deviceName>Stol 3</deviceName><model>DS-2CD2443G0-IW</model><deviceType>IPCamera</deviceType><macAddress>44-19-b6-00-00-01</macAddress></DeviceInfo>',
      '/ISAPI/Streaming/channels': `<StreamingChannelList>${proxyStream(101, 1, 'H.264', 2688, 1520)}${proxyStream(102, 1, 'H.264', 640, 480)}</StreamingChannelList>`,
    },
  });
  try {
    const res = await hik.inspectDevice({ host: '127.0.0.1', httpPort: srv.port, username: 'admin', password: PASSWORD });
    assert.equal(res.device.kind, 'camera');
    assert.equal(res.device.rtspPort, 554, 'adminAccesses yo‘q — standart port');
    assert.equal(res.device.mac, '44:19:b6:00:00:01');
    assert.deepEqual(res.channels.map((c) => [c.channel, c.name, c.online, c.sourceIp]), [[1, 'Stol 3', true, '127.0.0.1']]);
    assert.deepEqual(res.channels[0].main, { codec: 'h264', width: 2688, height: 1520, fps: 25 });
  } finally {
    await srv.close();
  }
});

test('inspectDevice: DVR — analog kanallar, o‘chirilgan kanal tashlanadi; Hikvision bo‘lmagan qurilma', async () => {
  const srv = await isapiServer({
    routes: {
      '/ISAPI/Security/userCheck': '<userCheck><statusValue>200</statusValue></userCheck>',
      '/ISAPI/System/deviceInfo': '<DeviceInfo><model>DS-7204HQHI-K1</model><deviceType>DVR</deviceType></DeviceInfo>',
      '/ISAPI/Streaming/channels': `<StreamingChannelList>${proxyStream(101, 1, 'H.264', 1920, 1080)}${proxyStream(102, 1, 'H.264', 640, 360)}${proxyStream(201, 2, 'H.264', 1920, 1080)}</StreamingChannelList>`,
      '/ISAPI/System/Video/inputs/channels':
        '<VideoInputChannelList><VideoInputChannel><id>1</id><name>Stol 7</name><videoInputEnabled>true</videoInputEnabled></VideoInputChannel><VideoInputChannel><id>2</id><name>Bo‘sh</name><videoInputEnabled>false</videoInputEnabled></VideoInputChannel></VideoInputChannelList>',
    },
  });
  try {
    const res = await hik.inspectDevice({ host: '127.0.0.1', httpPort: srv.port, username: 'admin', password: PASSWORD });
    assert.equal(res.device.kind, 'dvr');
    assert.deepEqual(res.channels.map((c) => [c.channel, c.name]), [[1, 'Stol 7']]);
  } finally {
    await srv.close();
  }

  const other = await isapiServer({ routes: { '/ISAPI/Security/userCheck': '<userCheck><statusValue>200</statusValue></userCheck>' } });
  try {
    await assert.rejects(hik.inspectDevice({ host: '127.0.0.1', httpPort: other.port, username: 'admin', password: PASSWORD }), (err) => err.code === 'not_hikvision');
  } finally {
    await other.close();
  }
});

test('fetchPicture: qo‘shimcha oqim, NVR proksi surati, topilmasa null, noto‘g‘ri kanal', async () => {
  const srv = await isapiServer();
  const conn = { host: '127.0.0.1', httpPort: srv.port, username: 'admin', password: PASSWORD };
  try {
    assert.deepEqual(await hik.fetchPicture(conn, 1, 'nvr'), fakeJpeg(1));
    assert.deepEqual(await hik.fetchPicture(conn, 2, 'nvr'), fakeJpeg(2), '202 -> 201 -> StreamingProxy');
    assert.equal(await hik.fetchPicture(conn, 3, 'nvr'), null);
    assert.equal(await hik.fetchPicture(conn, 2, 'camera'), null, 'kamerada proksi yo‘li so‘ralmaydi');
    await assert.rejects(hik.fetchPicture(conn, 0, 'nvr'), (err) => err.code === 'bad_response');
    await assert.rejects(hik.fetchPicture({ ...conn, password: 'xato' }, 1, 'nvr'), (err) => err.code === 'auth');
  } finally {
    await srv.close();
  }
});

/* ------------------------------------------------------------- Tarmoqlar */

test('tarmoqlar: Hyper-V «vEthernet (LAN)» asosiy adapter, VPN va Default Switch virtual', () => {
  const ifaces = {
    'Radmin VPN': [{ address: '26.12.1.5', netmask: '255.0.0.0', family: 'IPv4', internal: false }],
    'vEthernet (Default Switch)': [{ address: '172.30.32.1', netmask: '255.255.240.0', family: 'IPv4', internal: false }],
    'vEthernet (LAN)': [
      { address: 'fe80::1', netmask: 'ffff:ffff:ffff:ffff::', family: 'IPv6', internal: false },
      { address: '192.168.1.3', netmask: '255.255.255.0', family: 4, internal: false },
    ],
    Ethernet: [{ address: '169.254.10.7', netmask: '255.255.0.0', family: 'IPv4', internal: false }],
    'Loopback Pseudo-Interface 1': [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', internal: true }],
  };
  const list = disc.localNetworks(ifaces, '192.168.1.3');
  assert.deepEqual(list.map((n) => [n.name, n.prefix, n.primary, n.virtual]), [
    ['vEthernet (LAN)', 24, true, false],
    ['Radmin VPN', 8, false, true],
    ['vEthernet (Default Switch)', 20, false, true],
  ]);
  // Asosiy manzil noma'lum bo'lsa ham «vEthernet (LAN)» (tashqi kommutator) jismoniy
  assert.equal(disc.localNetworks(ifaces, null).find((n) => n.name === 'vEthernet (LAN)').virtual, false);

  const hosts = disc.sweepHosts(list);
  assert.equal(hosts.length, 253, '/24: .1–.254, o‘z manzilisiz');
  assert.ok(hosts.includes('192.168.1.1') && hosts.includes('192.168.1.254') && !hosts.includes('192.168.1.3'));
  assert.ok(!hosts.some((h) => h.startsWith('172.30.') || h.startsWith('26.')), 'virtual tarmoqlar tekshirilmaydi');
  const wide = disc.sweepHosts(disc.localNetworks({ LAN: [{ address: '10.5.7.20', netmask: '255.255.0.0', family: 'IPv4' }] }, '10.5.7.20'));
  assert.equal(wide.length, 253, 'katta tarmoqda — faqat o‘z /24 qismi');
  assert.ok(wide.every((h) => h.startsWith('10.5.7.')));
  assert.deepEqual(disc.sweepHosts(disc.localNetworks({ LAN: [{ address: '192.168.1.3', netmask: '255.255.255.254', family: 'IPv4' }] })), []);

  assert.equal(disc.prefixOf('255.255.252.0'), 22);
  assert.equal(disc.prefixOf('255.0.255.0'), null);
  assert.equal(disc.intToIp(disc.ipToInt('192.168.254.17')), '192.168.254.17');
  assert.equal(disc.isLanTarget('192.168.0.64', list), true);
  assert.equal(disc.isLanTarget('10.1.1.1', list), true);
  assert.equal(disc.isLanTarget('127.0.0.1', list), true);
  assert.equal(disc.isLanTarget('26.12.1.9', list), true, 'kompyuter tarmog‘idagi (VPN) manzil');
  assert.equal(disc.isLanTarget('8.8.8.8', list), false, 'internetdagi manzilga parol yuborilmaydi');
  assert.equal(disc.isLanTarget('192.168.1.300', list), false);
  assert.equal(disc.isLanTarget('example.com', list), false);
});

/* -------------------------------------------------- SADP va ONVIF javoblari */

const sadpReply = ({ ip, mac, model, activated = true, analog = 1, digital = 0, mask = '255.255.255.0' }) =>
  `<?xml version="1.0" encoding="UTF-8"?><ProbeMatch><Uuid>X</Uuid><Types>inquiry</Types><DeviceType>139</DeviceType>
<DeviceDescription>${model}</DeviceDescription><DeviceSN>${model}20200101CCWRE1234567</DeviceSN><CommandPort>8000</CommandPort><HttpPort>80</HttpPort>
<MAC>${mac}</MAC><IPv4Address>${ip}</IPv4Address><IPv4SubnetMask>${mask}</IPv4SubnetMask><IPv4Gateway>192.168.1.1</IPv4Gateway>
<DHCP>false</DHCP><AnalogChannelNum>${analog}</AnalogChannelNum><DigitalChannelNum>${digital}</DigitalChannelNum>
<SoftwareVersion>V5.6.3build 200109</SoftwareVersion><Activated>${activated}</Activated></ProbeMatch>`;

const onvifReply = ({ ip, name, hardware, port = 80 }) =>
  `<?xml version="1.0" encoding="UTF-8"?><env:Envelope xmlns:env="http://www.w3.org/2003/05/soap-envelope" xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" xmlns:dn="http://www.onvif.org/ver10/network/wsdl">
<env:Body><d:ProbeMatches><d:ProbeMatch><wsa:EndpointReference><wsa:Address>urn:uuid:1</wsa:Address></wsa:EndpointReference>
<d:Types>dn:NetworkVideoTransmitter tds:Device</d:Types>
<d:Scopes>onvif://www.onvif.org/type/video_encoder onvif://www.onvif.org/name/${encodeURIComponent(name)} onvif://www.onvif.org/hardware/${hardware} onvif://www.onvif.org/location/</d:Scopes>
<d:XAddrs>http://[fe80::1]/onvif/device_service http://${ip}:${port}/onvif/device_service</d:XAddrs></d:ProbeMatch></d:ProbeMatches></env:Body></env:Envelope>`;

test('SADP va ONVIF javoblarini o‘qish, brendni aniqlash', () => {
  const d = disc.parseSadp(sadpReply({ ip: '192.168.1.64', mac: 'c0-56-e3-11-22-33', model: 'DS-7608NI-K2', analog: 0, digital: 8 }));
  assert.deepEqual(
    [d.ip, d.mac, d.model, d.httpPort, d.sdkPort, d.activated, d.dhcp, d.analog, d.digital, d.gateway],
    ['192.168.1.64', 'c0:56:e3:11:22:33', 'DS-7608NI-K2', 80, 8000, true, false, 0, 8, '192.168.1.1'],
  );
  assert.equal(disc.parseSadp('<Probe><Uuid>1</Uuid><Types>inquiry</Types></Probe>'), null, 'o‘z so‘rovimiz — qurilma emas');
  assert.equal(disc.parseSadp('<ProbeMatch><IPv4Address>999.1.1.1</IPv4Address></ProbeMatch>'), null);
  assert.match(disc.sadpProbeMessage('<x>'), /<Uuid>&lt;x&gt;<\/Uuid><Types>inquiry<\/Types>/);

  const [o] = disc.parseOnvif(onvifReply({ ip: '192.168.1.80', name: 'IPC Kassa', hardware: 'IPC-HFW1230S', port: 8080 }), '192.168.1.80');
  assert.deepEqual([o.ip, o.httpPort, o.name, o.model, o.nvt], ['192.168.1.80', 8080, 'IPC Kassa', 'IPC-HFW1230S', true]);
  assert.equal(disc.parseOnvif('<x/>', '1.2.3.4').length, 0);
  assert.equal(disc.vendorOf('HIKVISION DS-2CD2143G2-I'), 'hikvision');
  assert.equal(disc.vendorOf(null, 'DS-7608NI-K2'), 'hikvision');
  assert.equal(disc.vendorOf('Dahua', 'IPC-HDW1230'), 'dahua');
  assert.equal(disc.vendorOf('UNV IPC'), 'uniview');
  assert.equal(disc.vendorOf('Tapo C200'), 'tplink');
  assert.equal(disc.vendorOf('Generic'), null);
});

/* ------------------------------------------- To'liq qidiruv (soxta tarmoq) */

/** dgram soketiga o'xshash: yuborilgan so'rovga `replies(port)` javoblarini qaytaradi */
function fakeDgram({ replies, bindError = null, created = [] }) {
  return () => {
    const socket = new EventEmitter();
    const state = { bound: null, memberships: [], interfaces: [], sent: [], closed: false };
    created.push(state);
    socket.bind = (port, cb) => {
      setImmediate(() => {
        if (bindError && created.length === 1) {
          socket.emit('error', Object.assign(new Error('busy'), { code: bindError }));
          return;
        }
        state.bound = port;
        cb();
      });
    };
    socket.setMulticastLoopback = () => {};
    socket.addMembership = (group, iface) => state.memberships.push(`${group}@${iface}`);
    socket.setMulticastInterface = (iface) => state.interfaces.push(iface);
    socket.send = (msg, port, host, cb) => {
      state.sent.push({ port, host, text: msg.toString() });
      setImmediate(cb);
      setTimeout(() => {
        if (state.closed) return;
        for (const [text, from] of replies(port, msg.toString())) socket.emit('message', Buffer.from(text), { address: from, port });
      }, 20);
    };
    socket.close = () => {
      state.closed = true;
    };
    return socket;
  };
}

/** net.connect ga o'xshash: `open` dagi "host:port" — ulanadi, qolgani — rad */
const fakeConnect = (open) => ({ host, port }) => {
  const socket = new EventEmitter();
  socket.destroy = () => {};
  setImmediate(() => (open.has(`${host}:${port}`) ? socket.emit('connect') : socket.emit('error', Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }))));
  return socket;
};

test('scanNetwork: SADP + ONVIF + RTSP birlashadi; boshqa tarmoq, IP to‘qnashuvi, faollashtirilmagan', async () => {
  const networks = disc.localNetworks({ 'vEthernet (LAN)': [{ address: '192.168.1.3', netmask: '255.255.255.0', family: 'IPv4' }] }, '192.168.1.3');
  const created = [];
  const replies = (port) => {
    if (port === disc.SADP_PORT) {
      return [
        [sadpReply({ ip: '192.168.1.64', mac: 'c0:56:e3:00:00:01', model: 'DS-7608NI-K2', analog: 0, digital: 8 }), '192.168.1.64'],
        [sadpReply({ ip: '192.168.1.100', mac: 'c0:56:e3:00:00:02', model: 'DS-2CD2443G0-IW', activated: false }), '192.168.1.100'],
        // Zavod IP si bilan ikki yangi kamera — boshqa tarmoqda va bir xil IP da
        [sadpReply({ ip: '192.168.0.64', mac: 'c0:56:e3:00:00:03', model: 'DS-2CD1043G0-I' }), '192.168.0.64'],
        [sadpReply({ ip: '192.168.0.64', mac: 'c0:56:e3:00:00:04', model: 'DS-2CD1043G0-I' }), '192.168.0.64'],
      ];
    }
    if (port === disc.WSD_PORT) {
      return [
        [onvifReply({ ip: '192.168.1.64', name: 'Billiard NVR', hardware: 'DS-7608NI-K2' }), '192.168.1.64'],
        [onvifReply({ ip: '192.168.1.80', name: 'Dahua', hardware: 'IPC-HFW1230S' }), '192.168.1.80'],
      ];
    }
    return [];
  };
  const open = new Set(['192.168.1.64:554', '192.168.1.100:554', '192.168.1.80:554', '192.168.1.150:554', '192.168.1.150:8000']);
  const requested = [];
  const request = async ({ host, path }) => {
    requested.push(`${host}${path}`);
    if (host === '192.168.1.150') return { status: 200, headers: {}, rawHeaders: [], body: Buffer.from('<ActivateStatus><Activated>true</Activated></ActivateStatus>') };
    throw Object.assign(new Error('refused'), { code: 'refused' });
  };
  const res = await disc.scanNetwork({ networks, timeoutMs: 250, createSocket: fakeDgram({ replies, created }), connect: fakeConnect(open), request });

  const summary = res.devices.map((d) => [d.ip, d.mac, d.vendor, d.kind, d.reachable, d.ipConflict, d.activated, d.rtspOpen]);
  assert.deepEqual(summary, [
    ['192.168.1.64', 'c0:56:e3:00:00:01', 'hikvision', 'nvr', true, false, true, true],
    ['192.168.0.64', 'c0:56:e3:00:00:03', 'hikvision', 'camera', false, true, true, null],
    ['192.168.0.64', 'c0:56:e3:00:00:04', 'hikvision', 'camera', false, true, true, null],
    ['192.168.1.80', null, 'dahua', 'camera', true, false, null, true],
    ['192.168.1.100', 'c0:56:e3:00:00:02', 'hikvision', 'camera', true, false, false, true],
    ['192.168.1.150', null, 'hikvision', null, true, false, true, true],
  ]);
  const nvr = res.devices[0];
  assert.deepEqual(nvr.sources, ['sadp', 'onvif', 'sweep']);
  assert.equal(nvr.name, 'Billiard NVR');
  assert.equal(nvr.digitalChannels, 8);
  assert.equal(res.methods.sadp.count, 4);
  assert.equal(res.methods.onvif.count, 2);
  assert.deepEqual([res.methods.sweep.count, res.methods.sweep.checked], [4, 253]);
  assert.deepEqual(res.networks, [{ name: 'vEthernet (LAN)', address: '192.168.1.3', prefix: 24 }]);
  // Faqat RTSP porti bilan topilgan manzil — parolsiz aniqlanadi; SADP/ONVIF dagilar so'ralmaydi
  assert.deepEqual(requested, ['192.168.1.150/SDK/activateStatus']);
  // SADP — 37020 portda, guruhga qo'shilib, har adapterdan; ONVIF — tasodifiy portdan 3702 ga
  const sadpSocket = created.find((s) => s.bound === disc.SADP_PORT);
  assert.ok(sadpSocket, 'SADP soketi 37020 portda');
  assert.deepEqual(sadpSocket.memberships, ['239.255.255.250@192.168.1.3']);
  assert.ok(sadpSocket.sent.every((m) => m.host === disc.MULTICAST_GROUP && m.port === disc.SADP_PORT && /<Types>inquiry<\/Types>/.test(m.text)));
  const onvifSocket = created.find((s) => s.bound === 0);
  assert.ok(onvifSocket.sent.some((m) => m.port === disc.WSD_PORT && /dn:NetworkVideoTransmitter/.test(m.text)));
  assert.ok(created.every((s) => s.closed), 'soketlar yopiladi');
  assert.ok(!JSON.stringify(created).includes('admin'), 'qidiruvda login/parol yo‘q');
});

test('scanNetwork: 37020 band bo‘lsa — boshqa portdan; multicast ishlamasa ham RTSP orqali topiladi', async () => {
  const networks = disc.localNetworks({ LAN: [{ address: '10.0.0.5', netmask: '255.255.255.0', family: 'IPv4' }] }, '10.0.0.5');
  const created = [];
  const busy = await disc.sadpProbe({
    networks,
    timeoutMs: 200,
    createSocket: fakeDgram({ replies: (port) => (port === disc.SADP_PORT ? [[sadpReply({ ip: '10.0.0.64', mac: '00:00:00:00:00:64', model: 'DS-2CD1043G0-I' }), '10.0.0.64']] : []), bindError: 'EADDRINUSE', created }),
  });
  assert.equal(created.length, 2);
  assert.equal(created[1].bound, 0, 'ikkinchi urinish — tasodifiy port');
  assert.deepEqual(busy.devices.map((d) => d.ip), ['10.0.0.64']);
  assert.equal(busy.error, null);

  const silent = await disc.scanNetwork({
    networks,
    timeoutMs: 150,
    createSocket: fakeDgram({ replies: () => [] }),
    connect: fakeConnect(new Set(['10.0.0.70:554'])),
    request: async () => {
      throw Object.assign(new Error('x'), { code: 'refused' });
    },
  });
  assert.deepEqual(silent.devices.map((d) => [d.ip, d.vendor, d.kind, d.sources.join(',')]), [['10.0.0.70', null, null, 'sweep']]);
});

test('sweep: haqiqiy TCP — ochiq port topiladi, parallellik cheklangan', async () => {
  const server = require('node:net').createServer((socket) => socket.destroy());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address();
    assert.equal(await disc.portOpen('127.0.0.1', port, 1000), true);
    const open = await disc.sweep({ hosts: ['127.0.0.1'], port, timeoutMs: 1000 });
    assert.deepEqual(open, ['127.0.0.1']);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  let active = 0;
  let peak = 0;
  const connect = () => {
    const socket = new EventEmitter();
    socket.destroy = () => {};
    active += 1;
    peak = Math.max(peak, active);
    setTimeout(() => {
      active -= 1;
      socket.emit('error', new Error('refused'));
    }, 5);
    return socket;
  };
  const hosts = Array.from({ length: 50 }, (_, i) => `192.168.5.${i + 1}`);
  assert.deepEqual(await disc.sweep({ hosts, concurrency: 8, connect }), []);
  assert.ok(peak <= 8, `bir vaqtda ${peak} ta ulanish`);
});

test('engine: avtomatik ulash funksiyalari eksport qilinadi', () => {
  for (const name of ['scanNetwork', 'isLanTarget', 'localNetworks', 'inspectDevice', 'fetchPicture']) assert.equal(typeof engine[name], 'function', name);
  assert.equal(typeof engine.discovery.parseSadp, 'function');
  assert.equal(typeof engine.hikvision.classifyDevice, 'function');
});
