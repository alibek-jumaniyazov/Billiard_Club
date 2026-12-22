/**
 * GRAFIKA REJIMI — qurilma sozlamasi (localStorage), klub sozlamasi emas.
 *
 *  full — iOS "suyuq shisha" (backdrop-filter), to'liq qor, bezak animatsiyalari;
 *  lite — shisha o'rniga to'q yuzalar, yengil qor, bezak harakatlari yo'q: arzon
 *         Android planshet, eski ofis kompyuteri, "shaffoflikni kamaytirish" yoqilgan
 *         qurilma. Ma'lumot, ogohlantirish va stol ko'rinishi o'sha-o'sha.
 *
 * Foydalanuvchi tanlovi (profil menyusi → Grafika): 'auto' (standart) | 'full' | 'lite'.
 * 'auto' qanday qaror qiladi:
 *  1) qurilma belgilari — xotira ≤ 2 GB, ≤ 2 yadro, Save-Data, reduced-transparency → lite;
 *  2) aks holda full, LEKIN skroll paytidagi haqiqiy kadr tezligi o'lchanadi
 *     (startScrollJankMonitor). Ketma-ket ikki o'lchov sekin chiqsa → lite, va bu qaror
 *     shu qurilmada eslab qolinadi (PERF_AUTO_KEY). Foydalanuvchi "Avto" ni qayta
 *     tanlasa — qaror tozalanadi va yana o'lchanadi.
 *
 * public/theme-init.js birinchi chizishdan OLDIN aynan shu qoidalar bilan
 * <html data-perf> qo'yadi — sahifa avval og'ir rejimda chizilib, keyin almashmaydi.
 * Kalitlar va chegaralar o'zgarsa, o'sha faylni ham yangilang (perfMode.test.ts tekshiradi).
 */
export type PerfPref = 'auto' | 'full' | 'lite';
export type PerfMode = 'full' | 'lite';

/** Foydalanuvchi tanlovi: 'full' | 'lite'; yo'q bo'lsa — avto */
export const PERF_KEY = 'bc.perf';
/** Avto rejim o'lchab chiqargan qaror: 'lite' (sekin qurilma) */
export const PERF_AUTO_KEY = 'bc.perf.auto';

export interface DeviceHints {
  /** navigator.deviceMemory, GB (faqat Chromium) */
  deviceMemory?: number;
  /** navigator.hardwareConcurrency */
  cores?: number;
  /** Trafikni tejash rejimi */
  saveData?: boolean;
  /** Tizimda "shaffoflikni kamaytirish" yoqilgan */
  reducedTransparency?: boolean;
}

const read = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

const write = (key: string, value: string | null) => {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* maxfiy rejim — tanlov faqat shu oynada amal qiladi */
  }
};

export const getPerfPref = (): PerfPref => {
  const value = read(PERF_KEY);
  return value === 'full' || value === 'lite' ? value : 'auto';
};

export const readDeviceHints = (): DeviceHints => {
  if (typeof navigator === 'undefined') return {};
  const nav = navigator as Navigator & {
    deviceMemory?: number;
    connection?: { saveData?: boolean };
  };
  return {
    deviceMemory: typeof nav.deviceMemory === 'number' ? nav.deviceMemory : undefined,
    cores:
      typeof nav.hardwareConcurrency === 'number' && nav.hardwareConcurrency > 0
        ? nav.hardwareConcurrency
        : undefined,
    saveData: nav.connection?.saveData === true,
    reducedTransparency:
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-transparency: reduce)').matches === true,
  };
};

export const isLowEndDevice = (hints: DeviceHints): boolean =>
  hints.reducedTransparency === true ||
  hints.saveData === true ||
  (hints.deviceMemory !== undefined && hints.deviceMemory <= 2) ||
  (hints.cores !== undefined && hints.cores <= 2);

export const resolvePerfMode = (
  pref: PerfPref,
  hints: DeviceHints,
  autoVerdict: string | null,
): PerfMode => {
  if (pref !== 'auto') return pref;
  return autoVerdict === 'lite' || isLowEndDevice(hints) ? 'lite' : 'full';
};

/* ------------------------------------------------------------------ Holat (store) */
export interface PerfState {
  /** Foydalanuvchi tanlovi */
  pref: PerfPref;
  /** Amaldagi rejim */
  mode: PerfMode;
}

let state: PerfState = { pref: 'auto', mode: 'full' };
const listeners = new Set<() => void>();

const apply = () => {
  const pref = getPerfPref();
  const mode = resolvePerfMode(pref, readDeviceHints(), read(PERF_AUTO_KEY));
  // Yangi obyekt faqat o'zgarganda — useSyncExternalStore ortiqcha render qilmasin
  if (pref !== state.pref || mode !== state.mode) state = { pref, mode };
  if (typeof document !== 'undefined') document.documentElement.dataset.perf = mode;
  listeners.forEach((listener) => listener());
};

apply();

if (typeof window !== 'undefined') {
  // Boshqa oynada almashtirilsa — bu oyna ham ergashadi
  window.addEventListener('storage', (event) => {
    if (event.key === PERF_KEY || event.key === PERF_AUTO_KEY) apply();
  });
}

/** Tanlov + amaldagi rejim (o'zgarmas obyekt) */
export const getPerfState = (): PerfState => state;

/** Hozirgi amaldagi rejim */
export const getPerfMode = (): PerfMode => state.mode;

export const subscribePerfMode = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Foydalanuvchi tanlovi. "Avto" qayta tanlansa — avvalgi avto qaror unutiladi */
export const setPerfPref = (pref: PerfPref) => {
  write(PERF_KEY, pref === 'auto' ? null : pref);
  if (pref === 'auto') write(PERF_AUTO_KEY, null);
  apply();
};

/** Avto rejim sekin skrollni aniqladi — shu qurilmada yengil rejim eslab qolinadi */
export const markAutoLite = () => {
  write(PERF_AUTO_KEY, 'lite');
  apply();
};

/* ---------------------------------------------------------- Skroll silliqligi o'lchovi */

/** Bir o'lchov oynasidagi kadrlar soni (~1.5 soniya skroll) */
export const JANK_WINDOW_FRAMES = 90;
/**
 * Median kadr oralig'i shundan katta bo'lsa — sekin (≈ 33 kadr/s dan past).
 * 60 Hz ekranda har ikkinchi kadr tashlab ketilsa median ≈ 33 ms bo'ladi.
 */
export const JANK_SLOW_MEDIAN_MS = 30;

export interface FrameStats {
  count: number;
  median: number;
  p90: number;
}

export const frameStats = (intervals: readonly number[]): FrameStats => {
  if (intervals.length === 0) return { count: 0, median: 0, p90: 0 };
  const sorted = [...intervals].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
  return { count: sorted.length, median: at(0.5), p90: at(0.9) };
};

export const isSlowWindow = (stats: FrameStats): boolean =>
  stats.count >= JANK_WINDOW_FRAMES && stats.median >= JANK_SLOW_MEDIAN_MS;

export interface ScrollJankMonitorOptions {
  /** Sekinlik tasdiqlandi (ketma-ket `slowWindowsToTrip` oyna) */
  onSlow: () => void;
  /** Ketma-ket nechta sekin oyna qarorga yetadi (standart 2) */
  slowWindowsToTrip?: number;
  /** Ketma-ket nechta tez oynadan keyin o'lchov to'xtaydi (standart 3) */
  goodWindowsToStop?: number;
  /** Testlar uchun */
  win?: Pick<Window, 'addEventListener' | 'removeEventListener' | 'requestAnimationFrame' | 'cancelAnimationFrame'>;
  doc?: Pick<Document, 'hidden'>;
}

/**
 * Faqat foydalanuvchi SKROLL qilayotganda requestAnimationFrame oraliqlarini yig'adi
 * (tinch turganda hech narsa ishlamaydi). Har bir skroll "portlashi"ning birinchi
 * oralig'i tashlanadi (oldingi tinchlik vaqti kadr emas). Qaror chiqqach yoki qurilma
 * tez ekani tasdiqlangach o'z-o'zidan to'xtaydi. Qaytaradi: to'xtatish funksiyasi.
 */
export const startScrollJankMonitor = (options: ScrollJankMonitorOptions): (() => void) => {
  const win = options.win ?? window;
  const doc = options.doc ?? document;
  const slowToTrip = options.slowWindowsToTrip ?? 2;
  const goodToStop = options.goodWindowsToStop ?? 3;

  let samples: number[] = [];
  let slowRun = 0;
  let goodRun = 0;
  let last = 0;
  let raf = 0;
  let sampling = false;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    sampling = false;
    if (raf) win.cancelAnimationFrame(raf);
    if (idleTimer) clearTimeout(idleTimer);
    win.removeEventListener('scroll', onScroll, true);
  };

  const evaluate = () => {
    const stats = frameStats(samples);
    samples = [];
    if (isSlowWindow(stats)) {
      slowRun += 1;
      goodRun = 0;
      if (slowRun >= slowToTrip) {
        stop();
        options.onSlow();
      }
    } else {
      slowRun = 0;
      goodRun += 1;
      if (goodRun >= goodToStop) stop();
    }
  };

  const tick = (time: number) => {
    if (!sampling || stopped) return;
    if (last > 0) samples.push(time - last);
    last = time;
    if (samples.length >= JANK_WINDOW_FRAMES) evaluate();
    if (!stopped) raf = win.requestAnimationFrame(tick);
  };

  function onScroll() {
    if (stopped || doc.hidden) return;
    if (!sampling) {
      sampling = true;
      last = 0;
      raf = win.requestAnimationFrame(tick);
    }
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      sampling = false;
      if (raf) win.cancelAnimationFrame(raf);
      raf = 0;
    }, 250);
  }

  win.addEventListener('scroll', onScroll, true);
  return stop;
};
