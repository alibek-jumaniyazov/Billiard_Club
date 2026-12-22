import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * public/theme-init.js — iPhone «bosh ekran» ilovasi uchun xavfsiz hudud o'lchovi (index.css: --safe-*).
 * Skript sahifadagidek bajariladi; brauzer muhiti (ekran, ko'rinish, env() qiymatlari) taqlid qilinadi.
 * Holatlar WebKit xato hisobotlaridan (bugs.webkit.org 313800, 301994), iPhone 16 Pro: 402×874 pt.
 */
const bootScript = Object.values(
  import.meta.glob('../../public/theme-init.js', { query: '?raw', import: 'default', eager: true }),
)[0] as string;

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36';

interface Scenario {
  ua?: string;
  standalone?: boolean;
  /** ko'rinish (innerWidth × innerHeight) */
  w?: number;
  h?: number;
  /** env(safe-area-inset-top / bottom) */
  envTop?: number;
  envBottom?: number;
}

const boot = (s: Scenario) => {
  const props = new Map<string, string>();
  const attrs = new Map<string, string>();
  const listeners = new Map<string, Array<() => void>>();
  const view = { innerWidth: s.w ?? 402, innerHeight: s.h ?? 874 };
  const env = { top: s.envTop ?? 0, bottom: s.envBottom ?? 0 };
  vi.stubGlobal('window', {
    get innerWidth() {
      return view.innerWidth;
    },
    get innerHeight() {
      return view.innerHeight;
    },
    matchMedia: () => ({ matches: false }),
    addEventListener: (type: string, cb: () => void) => listeners.set(type, [...(listeners.get(type) ?? []), cb]),
  });
  vi.stubGlobal('document', {
    documentElement: {
      classList: { add: () => undefined },
      setAttribute: (name: string, value: string) => attrs.set(name, value),
      style: { setProperty: (name: string, value: string) => props.set(name, value) },
      appendChild: () => undefined,
      removeChild: () => undefined,
    },
    querySelector: () => null,
    createElement: () => ({ style: {} }),
  });
  vi.stubGlobal('navigator', { userAgent: s.ua ?? IPHONE, standalone: s.standalone ?? true });
  vi.stubGlobal('screen', { width: 402, height: 874 });
  vi.stubGlobal('localStorage', { getItem: () => null });
  vi.stubGlobal('getComputedStyle', () => ({ paddingTop: `${env.top}px`, paddingBottom: `${env.bottom}px` }));
  new Function(bootScript)();
  const fire = (type: string) => listeners.get(type)?.forEach((cb) => cb());
  return { props, attrs, view, env, fire };
};

describe('theme-init.js: iPhone «bosh ekran» ilovasi', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('Android, kompyuter va Safari varag‘i — hech narsa o‘zgarmaydi', () => {
    for (const s of [{ ua: ANDROID }, { standalone: false }]) {
      const { props, attrs } = boot(s);
      expect(attrs.has('data-ios-app')).toBe(false);
      expect(props.has('--ios-app-top')).toBe(false);
      expect(props.has('--ios-app-gap')).toBe(false);
    }
  });

  it('xatosiz iOS (ko‘rinish butun ekran, env to‘g‘ri) — tuzatish 0, env o‘zi ishlaydi', () => {
    const { props, attrs } = boot({ h: 874, envTop: 62, envBottom: 34 });
    expect(attrs.has('data-ios-app')).toBe(true);
    expect(props.get('--ios-app-top')).toBe('0px');
    expect(props.get('--ios-app-gap')).toBe('0px');
  });

  it('bug 313800 (foydalanuvchi holati): ko‘rinish 62 pt qisqa, env 0/0 — kontent status-bar ostidan tushadi', () => {
    const { props } = boot({ h: 812, envTop: 0, envBottom: 0 });
    expect(props.get('--ios-app-top')).toBe('62px');
    expect(props.get('--ios-app-gap')).toBe('62px');
  });

  it('bug 313800, env 62/34 — yuqori bir xil (max), pastki zaxira ko‘rinish tashqarisida qolmaydi', () => {
    const { props } = boot({ h: 812, envTop: 62, envBottom: 34 });
    expect(props.get('--ios-app-top')).toBe('62px');
    expect(props.get('--ios-app-gap')).toBe('62px');
  });

  it('bug 301994: status-bar ortida yaxlit to‘rtburchak, sahifa uning ostidan (env 0/34) — tuzatish kerak emas', () => {
    const { props } = boot({ h: 812, envTop: 0, envBottom: 34 });
    expect(props.get('--ios-app-top')).toBe('0px');
    expect(props.get('--ios-app-gap')).toBe('0px');
  });

  it('yotiq holat — status-bar yo‘q, yuqori tuzatish 0', () => {
    const { props } = boot({ w: 874, h: 402, envTop: 0, envBottom: 21 });
    expect(props.get('--ios-app-top')).toBe('0px');
    expect(props.get('--ios-app-gap')).toBe('0px');
  });

  it('farq juda katta (klaviatura va h.k.) — qiymat o‘zgarmaydi; burilganda qayta o‘lchanadi', () => {
    const page = boot({ h: 812 });
    expect(page.props.get('--ios-app-top')).toBe('62px');
    page.view.innerHeight = 500;
    page.fire('resize');
    expect(page.props.get('--ios-app-top')).toBe('62px');
    // Tizim ko'rinishni tikladi (masalan, ilova qayta ochildi) — tuzatish olib tashlanadi
    page.view.innerHeight = 874;
    page.fire('pageshow');
    expect(page.props.get('--ios-app-top')).toBe('0px');
    expect(page.props.get('--ios-app-gap')).toBe('0px');
  });
});
