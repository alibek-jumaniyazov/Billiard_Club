import { describe, expect, it } from 'vitest';
import type { DesktopUpdateStatus } from '../offline/desktop';
import { desktopUpdateAction, desktopUpdatePhase, type DesktopUpdateInputs } from './desktopUpdate';

const base = (status: DesktopUpdateStatus, extra: Partial<DesktopUpdateInputs> = {}): DesktopUpdateInputs => ({
  status,
  wanted: false,
  installing: false,
  failed: null,
  readyVersion: null,
  ...extra,
});

describe('Windows dasturi yangilanishi — ekranda nima ko‘rinadi', () => {
  it('fon tekshiruvi va «eng so‘nggi versiya» ko‘rinmaydi', () => {
    expect(desktopUpdatePhase(base({ state: 'idle' }))).toBe('hidden');
    expect(desktopUpdatePhase(base({ state: 'checking' }))).toBe('hidden');
    expect(desktopUpdatePhase(base({ state: 'uptodate' }))).toBe('hidden');
    expect(desktopUpdatePhase(base({ state: 'error', message: 'net' }))).toBe('hidden');
  });

  it('yangi versiya yuklanayotgani hammaga ko‘rinadi', () => {
    expect(desktopUpdatePhase(base({ state: 'available', version: '1.5.2' }))).toBe('downloading');
    expect(desktopUpdatePhase(base({ state: 'downloading', percent: 40 }))).toBe('downloading');
  });

  it('tayyor yangilanish: tugma; yuklanish paytida so‘ralgan bo‘lsa — o‘zi o‘rnatiladi', () => {
    expect(desktopUpdatePhase(base({ state: 'ready', version: '1.5.2' }))).toBe('ready');
    expect(desktopUpdatePhase(base({ state: 'ready', version: '1.5.2' }, { wanted: true }))).toBe('countdown');
  });

  it('so‘ralgan, lekin hali tekshirilmoqda — «tayyorlanmoqda» ko‘rinadi', () => {
    expect(desktopUpdatePhase(base({ state: 'checking' }, { wanted: true }))).toBe('downloading');
    expect(desktopUpdatePhase(base({ state: 'idle' }, { wanted: true }))).toBe('downloading');
  });

  it('o‘rnatish boshlangani (qobiq yoki shu oyna) hammasidan ustun', () => {
    expect(desktopUpdatePhase(base({ state: 'installing', version: '1.5.2' }))).toBe('installing');
    expect(desktopUpdatePhase(base({ state: 'ready', version: '1.5.2' }, { installing: true, failed: 'x' }))).toBe('installing');
  });

  it('so‘ralgan yangilanish xatosi — «Qayta urinish»; bosilgach qobiq javobigacha xabar yo‘qolmaydi', () => {
    expect(desktopUpdatePhase(base({ state: 'error', message: 'net' }, { failed: 'net' }))).toBe('failed');
    expect(desktopUpdatePhase(base({ state: 'error', message: 'net' }, { wanted: true }))).toBe('downloading');
    expect(desktopUpdatePhase(base({ state: 'uptodate' }, { wanted: true }))).toBe('downloading');
  });

  it('eski dastur: tayyor yangilanishdan keyingi tekshiruv/xato tugmani yashirmaydi', () => {
    expect(desktopUpdatePhase(base({ state: 'checking' }, { readyVersion: '1.5.2' }))).toBe('ready');
    expect(desktopUpdatePhase(base({ state: 'error', message: 'net' }, { readyVersion: '1.5.2' }))).toBe('ready');
    expect(desktopUpdatePhase(base({ state: 'uptodate' }, { readyVersion: '1.5.2' }))).toBe('hidden');
  });
});

describe('«Yangilash» bosilganda', () => {
  it('tayyor bo‘lsa — darhol o‘rnatiladi', () => {
    expect(desktopUpdateAction('ready')).toBe('install');
  });
  it('tekshiruv ketmayotgan bo‘lsa — boshlanadi; ketayotgan bo‘lsa — kutiladi', () => {
    expect(desktopUpdateAction('idle')).toBe('check');
    expect(desktopUpdateAction('uptodate')).toBe('check');
    expect(desktopUpdateAction('error')).toBe('check');
    expect(desktopUpdateAction('checking')).toBe('wait');
    expect(desktopUpdateAction('available')).toBe('wait');
    expect(desktopUpdateAction('downloading')).toBe('wait');
    expect(desktopUpdateAction('installing')).toBe('wait');
  });
});
