import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  frameStats,
  isLowEndDevice,
  isSlowWindow,
  JANK_SLOW_MEDIAN_MS,
  JANK_WINDOW_FRAMES,
  PERF_AUTO_KEY,
  PERF_KEY,
  resolvePerfMode,
  startScrollJankMonitor,
} from './perfMode';

const bootScript = Object.values(
  import.meta.glob('../../public/theme-init.js', { query: '?raw', import: 'default', eager: true }),
)[0] as string;

describe('grafika rejimi: qaror', () => {
  it("foydalanuvchi tanlovi doim ustun", () => {
    expect(resolvePerfMode('full', { cores: 1, deviceMemory: 1 }, 'lite')).toBe('full');
    expect(resolvePerfMode('lite', { cores: 16, deviceMemory: 8 }, null)).toBe('lite');
  });

  it('avto: kuchli qurilma — full, avto qaror yoki zaif belgilar — lite', () => {
    expect(resolvePerfMode('auto', { cores: 8, deviceMemory: 8 }, null)).toBe('full');
    expect(resolvePerfMode('auto', { cores: 8, deviceMemory: 8 }, 'lite')).toBe('lite');
    expect(resolvePerfMode('auto', { cores: 2 }, null)).toBe('lite');
    expect(resolvePerfMode('auto', { deviceMemory: 2 }, null)).toBe('lite');
    expect(resolvePerfMode('auto', { saveData: true }, null)).toBe('lite');
    expect(resolvePerfMode('auto', { reducedTransparency: true }, null)).toBe('lite');
    // Belgilar noma'lum (Safari/Firefox deviceMemory bermaydi) — full
    expect(resolvePerfMode('auto', {}, null)).toBe('full');
  });

  it('4 yadroli oddiy kompyuter zaif hisoblanmaydi (faqat o\'lchov hal qiladi)', () => {
    expect(isLowEndDevice({ cores: 4, deviceMemory: 4 })).toBe(false);
  });
});

describe('kadr statistikasi', () => {
  it('median va p90', () => {
    const stats = frameStats([10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
    expect(stats.count).toBe(10);
    expect(stats.median).toBe(60);
    expect(stats.p90).toBe(100);
    expect(frameStats([])).toEqual({ count: 0, median: 0, p90: 0 });
  });

  it('sekin oyna: yetarli kadr va median chegaradan katta', () => {
    const slow = Array.from({ length: JANK_WINDOW_FRAMES }, () => JANK_SLOW_MEDIAN_MS + 3);
    const fast = Array.from({ length: JANK_WINDOW_FRAMES }, () => 16.7);
    expect(isSlowWindow(frameStats(slow))).toBe(true);
    expect(isSlowWindow(frameStats(fast))).toBe(false);
    // Kam kadr — qaror chiqarilmaydi
    expect(isSlowWindow(frameStats(slow.slice(0, 10)))).toBe(false);
  });
});

/** Soxta oyna: rAF qo'lda "tiklanadi", scroll hodisasi qo'lda yuboriladi */
const fakeWindow = () => {
  let scrollHandler: (() => void) | null = null;
  let rafCb: ((t: number) => void) | null = null;
  let now = 1000;
  return {
    win: {
      addEventListener: (type: string, handler: () => void) => {
        if (type === 'scroll') scrollHandler = handler;
      },
      removeEventListener: (type: string) => {
        if (type === 'scroll') scrollHandler = null;
      },
      requestAnimationFrame: (cb: (t: number) => void) => {
        rafCb = cb;
        return 1;
      },
      cancelAnimationFrame: () => {
        rafCb = null;
      },
    } as unknown as Window,
    scroll: () => scrollHandler?.(),
    /** n ta kadr, har biri `gap` ms — skroll davom etadi */
    frames: (n: number, gap: number) => {
      for (let i = 0; i < n; i += 1) {
        scrollHandler?.();
        const cb = rafCb;
        rafCb = null;
        now += gap;
        cb?.(now);
      }
    },
    listening: () => scrollHandler !== null,
  };
};

describe("skroll silliqligi o'lchovi", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("ketma-ket ikki sekin oyna — onSlow va o'lchov to'xtaydi", () => {
    const fake = fakeWindow();
    const onSlow = vi.fn();
    startScrollJankMonitor({ onSlow, win: fake.win, doc: { hidden: false } });
    fake.scroll();
    fake.frames(JANK_WINDOW_FRAMES + 1, 40);
    expect(onSlow).not.toHaveBeenCalled();
    fake.frames(JANK_WINDOW_FRAMES, 40);
    expect(onSlow).toHaveBeenCalledTimes(1);
    expect(fake.listening()).toBe(false);
  });

  it("tez qurilma: uch tez oynadan keyin o'lchov o'chadi, onSlow chaqirilmaydi", () => {
    const fake = fakeWindow();
    const onSlow = vi.fn();
    startScrollJankMonitor({ onSlow, win: fake.win, doc: { hidden: false } });
    fake.scroll();
    fake.frames(JANK_WINDOW_FRAMES * 3 + 1, 16.7);
    expect(onSlow).not.toHaveBeenCalled();
    expect(fake.listening()).toBe(false);
  });

  it('bitta tasodifiy sekin oyna qaror chiqarmaydi (tez oyna zanjirni uzadi)', () => {
    const fake = fakeWindow();
    const onSlow = vi.fn();
    startScrollJankMonitor({ onSlow, win: fake.win, doc: { hidden: false }, goodWindowsToStop: 10 });
    fake.scroll();
    fake.frames(JANK_WINDOW_FRAMES + 1, 40);
    fake.frames(JANK_WINDOW_FRAMES, 16.7);
    fake.frames(JANK_WINDOW_FRAMES, 40);
    expect(onSlow).not.toHaveBeenCalled();
  });

  it("yashirin oynada o'lchanmaydi", () => {
    const fake = fakeWindow();
    const onSlow = vi.fn();
    startScrollJankMonitor({ onSlow, win: fake.win, doc: { hidden: true } });
    fake.frames(JANK_WINDOW_FRAMES * 3, 60);
    expect(onSlow).not.toHaveBeenCalled();
  });
});

describe('public/theme-init.js perfMode.ts bilan mos', () => {
  it('kalitlar va chegaralar bir xil', () => {
    expect(bootScript).toContain(`'${PERF_KEY}'`);
    expect(bootScript).toContain(`'${PERF_AUTO_KEY}'`);
    expect(bootScript).toContain('nav.deviceMemory <= 2');
    expect(bootScript).toContain('nav.hardwareConcurrency <= 2');
    expect(bootScript).toContain('saveData === true');
    expect(bootScript).toContain('prefers-reduced-transparency: reduce');
    expect(bootScript).toContain("setAttribute('data-perf', perf)");
  });
});
