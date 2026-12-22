import { describe, expect, it, vi } from 'vitest';
import type { BilliardTable } from '../types';
import type { DesktopCamerasBridge, DesktopDiscoveredDevice, DesktopInspectResult } from '../offline/desktop';
import {
  assignInOrder,
  buildRows,
  defaultSelection,
  duplicateTables,
  inspectErrorKey,
  isConnectable,
  isIPv4,
  manualDevice,
  setupHubOf,
  streamLabel,
  suggestIp,
  suggestTable,
  toAddItems,
} from './cameraSetup';

const table = (id: number, number: number, name: string, isActive = true): BilliardTable =>
  ({ id, number, name, isActive, clubId: 1, pricePerHour: 0, status: 'free', description: null, createdAt: '', updatedAt: '' }) as BilliardTable;

const TABLES = [table(11, 1, 'Stol 1'), table(12, 2, 'Stol 2'), table(13, 3, 'Stol 3'), table(20, 10, 'VIP 1'), table(21, 11, 'Pul stoli', false)];

const device = (over: Partial<DesktopDiscoveredDevice>): DesktopDiscoveredDevice => ({ ...manualDevice('192.168.1.64'), ...over });

const stream = { codec: 'h264', width: 640, height: 360, fps: 25 };
const channel = (n: number, over: Partial<DesktopInspectResult['channels'][number]> = {}) => ({
  channel: n,
  name: `Kanal ${n}`,
  online: true,
  sourceIp: `192.168.254.${n + 1}`,
  model: null,
  main: stream,
  sub: stream,
  saved: null,
  ...over,
});
const result = (host: string, kind: 'nvr' | 'dvr' | 'camera', channels: ReturnType<typeof channel>[], session = `s-${host}`): DesktopInspectResult => ({
  host,
  ok: true,
  error: null,
  session,
  device: { host, httpPort: 80, rtspPort: 554, kind, model: kind === 'nvr' ? 'DS-7608NI-K2' : 'DS-2CD1043G0-I', name: null, serial: null, mac: null, firmware: null, loginChecked: true },
  channels,
});

describe('qurilmalarni tanlash', () => {
  it('NVR topilsa — faqat u tanlanadi (bitta parol bilan hammasi); bo‘lmasa — ulanadigan kameralar', () => {
    const nvr = device({ ip: '192.168.1.64', kind: 'nvr', vendor: 'hikvision' });
    const cam = device({ ip: '192.168.1.100', kind: 'camera', vendor: 'hikvision' });
    const fresh = device({ ip: '192.168.1.101', kind: 'camera', vendor: 'hikvision', activated: false });
    const far = device({ ip: '192.168.0.64', kind: 'camera', vendor: 'hikvision', reachable: false });
    const clash = device({ ip: '192.168.1.120', kind: 'camera', vendor: 'hikvision', ipConflict: true });
    const dahua = device({ ip: '192.168.1.80', kind: 'camera', vendor: 'dahua' });
    const unknown = device({ ip: '192.168.1.150', kind: null, vendor: null });
    expect(defaultSelection([cam, nvr, fresh, far, clash, dahua, unknown])).toEqual(['192.168.1.64']);
    expect(defaultSelection([cam, fresh, far, clash, dahua, unknown])).toEqual(['192.168.1.100', '192.168.1.150']);
    expect([fresh, far, clash, dahua].map(isConnectable)).toEqual([false, false, false, false]);
    expect(defaultSelection([])).toEqual([]);
  });

  it('IP manzil va taklif qilinadigan IP', () => {
    expect(isIPv4(' 192.168.1.64 ')).toBe(true);
    expect(isIPv4('192.168.1.256')).toBe(false);
    expect(isIPv4('192.168.1')).toBe(false);
    expect(suggestIp('192.168.1.3')).toBe('192.168.1.64');
    expect(suggestIp('10.0.0.64')).toBe('10.0.0.65');
    expect(suggestIp('192.168.1.3', ['192.168.1.64', '192.168.1.65', '192.168.0.64'])).toBe('192.168.1.66');
    expect(suggestIp(null)).toBeNull();
    expect(manualDevice(' 10.0.0.9 ')).toMatchObject({ ip: '10.0.0.9', reachable: true, httpPort: 80, vendor: null });
  });
});

describe('stolni taxmin qilish', () => {
  it('kanal nomidan: «Stol 3», «3-stol», «Table 2», «Стол 1», to‘liq nom', () => {
    expect(suggestTable('Stol 3', TABLES)).toBe(13);
    expect(suggestTable('3-stol', TABLES)).toBe(13);
    expect(suggestTable('stol№2', TABLES)).toBe(12);
    expect(suggestTable('Table 2', TABLES)).toBe(12);
    expect(suggestTable('Стол 1', TABLES)).toBe(11);
    expect(suggestTable('vip 1', TABLES)).toBe(20);
    expect(suggestTable('Kamera VIP 1 burchak', TABLES)).toBe(20);
  });

  it('ishonchsiz bo‘lsa — null (admin suratga qarab tanlaydi)', () => {
    expect(suggestTable('IPCamera 01', TABLES)).toBeNull();
    expect(suggestTable('Kassa', TABLES)).toBeNull();
    expect(suggestTable('Stol 12', TABLES)).toBeNull();
    expect(suggestTable('Stol 1234', TABLES)).toBeNull();
    expect(suggestTable('', TABLES)).toBeNull();
  });
});

describe('kanal qatorlari', () => {
  it('NVR kanallari: oflayn tanlanmaydi, stol taklif qilinadi, NVR orqali bor kamera — takror', () => {
    const rows = buildRows(
      [
        result('192.168.1.64', 'nvr', [channel(1, { name: 'Stol 1' }), channel(2, { name: 'IPCamera 02' }), channel(3, { name: 'Stol 3', online: false }), channel(4, { name: 'Stol 1', sourceIp: '192.168.1.100' })]),
        result('192.168.1.100', 'camera', [channel(1, { name: 'Stol 2', sourceIp: '192.168.1.100' })]),
        { host: '192.168.1.65', ok: false, error: { code: 'auth', message: 'x', retryLoginTime: 2, unlockSeconds: null }, session: null, device: null, channels: [] },
      ],
      TABLES,
    );
    expect(rows.map((r) => [r.key, r.selected, r.duplicate, r.tableIds])).toEqual([
      ['s-192.168.1.64:1', true, false, [11]],
      ['s-192.168.1.64:2', true, false, []],
      ['s-192.168.1.64:3', false, false, [13]],
      // «Stol 1» ikkinchi marta — birinchi (tanlangan) qatorda qoladi
      ['s-192.168.1.64:4', true, false, []],
      ['s-192.168.1.100:1', false, true, [12]],
    ]);
    expect(rows[0]).toMatchObject({ deviceKind: 'nvr', deviceLabel: 'DS-7608NI-K2', name: 'Stol 1', nameTouched: false, savedId: null });
  });

  it('avval qo‘shilgan kanal: saqlangan nom va stollar', () => {
    const [row] = buildRows(
      [result('192.168.1.64', 'nvr', [channel(5, { name: 'IPCamera 05', saved: { id: 'cam_abcdefghij', name: 'Burchak', stream: 'main', tableIds: [20] } })])],
      TABLES,
    );
    expect(row).toMatchObject({ savedId: 'cam_abcdefghij', name: 'Burchak', nameTouched: true, tableIds: [20], selected: true });
  });

  it('«Tartib bo‘yicha»: tanlangan kanallar faol stollarga (raqam bo‘yicha); dublikat stollar', () => {
    const rows = buildRows([result('192.168.1.64', 'nvr', [channel(3), channel(1), channel(2, { online: false }), channel(4)])], TABLES);
    const map = assignInOrder(rows, TABLES);
    expect([...map.entries()]).toEqual([
      ['s-192.168.1.64:1', [11]],
      ['s-192.168.1.64:3', [12]],
      ['s-192.168.1.64:4', [13]],
    ]);
    const many = buildRows([result('10.0.0.2', 'nvr', Array.from({ length: 6 }, (_, i) => channel(i + 1)))], TABLES);
    expect([...assignInOrder(many, TABLES).values()]).toEqual([[11], [12], [13], [20], [], []]);

    rows[0].tableIds = [11];
    rows[1].tableIds = [11, 12];
    rows[2].tableIds = [12];
    expect([...duplicateTables(rows)]).toEqual([11]);
    rows[2].selected = true;
    expect([...duplicateTables(rows)].sort()).toEqual([11, 12]);
  });

  it('qo‘shish elementlari: faqat tanlanganlar, bo‘sh nom — kanal nomi, oqim', () => {
    const rows = buildRows([result('192.168.1.64', 'nvr', [channel(2), channel(1, { online: false })])], TABLES);
    rows[0].name = '  ';
    rows[1].selected = true;
    rows[1].tableIds = [13];
    expect(toAddItems(rows, 'main')).toEqual([
      { session: 's-192.168.1.64', channel: 1, name: 'Kanal 1', stream: 'main', tableIds: [13] },
      { session: 's-192.168.1.64', channel: 2, name: 'Kanal 2', stream: 'main', tableIds: [] },
    ]);
  });
});

describe('ko‘rinish yordamchilari', () => {
  it('oqim tavsifi va xato kalitlari', () => {
    expect(streamLabel({ codec: 'hevc', width: 2560, height: 1440, fps: 25 })).toBe('2560×1440 · H.265 · 25 fps');
    expect(streamLabel({ codec: 'h264', width: null, height: null, fps: null })).toBe('H.264');
    expect(streamLabel({ codec: 'mjpeg', width: 640, height: 480, fps: null })).toBe('640×480 · MJPEG');
    expect(streamLabel(null)).toBe('');
    expect(inspectErrorKey('auth')).toBe('cameras.wiz_err_auth');
    expect(inspectErrorKey('not_activated')).toBe('cameras.wiz_err_not_activated');
    expect(inspectErrorKey('bad_response')).toBe('cameras.wiz_err_other');
    expect(inspectErrorKey(null)).toBe('cameras.wiz_err_other');
  });

  it('desktop dasturi avtomatik ulashni qo‘llaydimi (eski versiya — null)', async () => {
    const base = { status: vi.fn() } as unknown as DesktopCamerasBridge;
    expect(setupHubOf(undefined)).toBeNull();
    expect(setupHubOf(base)).toBeNull();
    const scan = vi.fn().mockResolvedValue({ devices: [] });
    const hub = setupHubOf({ ...base, scan, inspect: vi.fn(), preview: vi.fn(), verifyRtsp: vi.fn(), addMany: vi.fn() } as DesktopCamerasBridge);
    expect(hub).not.toBeNull();
    await hub!.scan();
    expect(scan).toHaveBeenCalledTimes(1);
  });
});
