import { afterEach, describe, expect, it, vi } from 'vitest';
import { systemBarsStyle } from './systemBars';

/**
 * Testlar node muhitida — Capacitor ko'prigi va sahifa (document, getComputedStyle,
 * MutationObserver) global taqlid bilan beriladi. `top` — o'lchanadigan yuqori xavfsiz hudud.
 */
const page = (opts: { nativePromise?: ReturnType<typeof vi.fn>; top?: number }) => {
  const state = { top: opts.top ?? 0, observers: [] as Array<() => void> };
  vi.stubGlobal('window', {
    ...(opts.nativePromise ? { Capacitor: { nativePromise: opts.nativePromise } } : {}),
    addEventListener: vi.fn(),
  });
  vi.stubGlobal('document', {
    documentElement: { appendChild: vi.fn() },
    createElement: () => ({ style: {}, remove: vi.fn() }),
  });
  vi.stubGlobal('getComputedStyle', () => ({ paddingTop: `${state.top}px` }));
  vi.stubGlobal(
    'MutationObserver',
    class {
      constructor(cb: () => void) {
        state.observers.push(cb);
      }
      observe() {}
    },
  );
  return state;
};

describe('Android ilova: status-bar belgilari', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('uslub: och rejim + sahifa status-bar ostida — qora belgilar, qolgan holatda oq', () => {
    expect(systemBarsStyle('light', true)).toBe('LIGHT');
    expect(systemBarsStyle('dark', true)).toBe('DARK');
    // Eski WebView: status-bar ostida ilovaning to'q foni — och rejimda ham oq belgilar
    expect(systemBarsStyle('light', false)).toBe('DARK');
    expect(systemBarsStyle('dark', false)).toBe('DARK');
  });

  it('chetidan chetigacha: rejim almashganda buyruq ketadi, takror chaqirilmaydi', async () => {
    const nativePromise = vi.fn().mockResolvedValue(undefined);
    page({ nativePromise, top: 24 });
    const { syncSystemBars } = await import('./systemBars');
    syncSystemBars('light');
    syncSystemBars('light');
    syncSystemBars('dark');
    expect(nativePromise.mock.calls).toEqual([
      ['SystemBars', 'setStyle', { style: 'LIGHT' }],
      ['SystemBars', 'setStyle', { style: 'DARK' }],
    ]);
  });

  it('qobiq xavfsiz hududni keyinroq yozsa — belgilar qayta moslanadi', async () => {
    const nativePromise = vi.fn().mockResolvedValue(undefined);
    const state = page({ nativePromise, top: 0 });
    const { syncSystemBars } = await import('./systemBars');
    syncSystemBars('light');
    expect(nativePromise).toHaveBeenLastCalledWith('SystemBars', 'setStyle', { style: 'DARK' });
    state.top = 28; // qobiq <html> ga --safe-area-inset-top yozdi
    state.observers.forEach((cb) => cb());
    expect(nativePromise).toHaveBeenLastCalledWith('SystemBars', 'setStyle', { style: 'LIGHT' });
    expect(nativePromise).toHaveBeenCalledTimes(2);
  });

  it('ko\u2018prik yo\u2018q (brauzer, iPhone, Windows) — hech narsa qilinmaydi', async () => {
    page({});
    const { syncSystemBars } = await import('./systemBars');
    expect(() => syncSystemBars('dark')).not.toThrow();
  });

  it('eski qobiq (SystemBars yo\u2018q) — keyingi safar yana urinadi', async () => {
    const nativePromise = vi.fn().mockRejectedValueOnce(new Error('not implemented')).mockResolvedValue(undefined);
    page({ nativePromise, top: 24 });
    const { syncSystemBars } = await import('./systemBars');
    syncSystemBars('dark');
    await new Promise((resolve) => setTimeout(resolve, 0));
    syncSystemBars('dark');
    expect(nativePromise).toHaveBeenCalledTimes(2);
  });
});
