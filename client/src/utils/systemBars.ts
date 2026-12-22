/**
 * Android ilova (Capacitor 8, SystemBars): status-bar va pastki chiziq belgilarining rangi.
 *
 * Qobiq ikki holatda ishlaydi (mobile/capacitor.config.ts → plugins.SystemBars):
 *  - Chetidan chetigacha (yangi WebView, sayt `viewport-fit=cover`): sahifa status-bar OSTIGACHA
 *    chiziladi. Belgilar sahifa rejimiga mos bo'lishi kerak — qorong'i rejimda oq, och rejimda
 *    qora. Qobiq o'zi telefonning tizim rejimiga qaraydi (telefon och, ilova qorong'i bo'lsa
 *    belgilar ko'rinmay qolardi), shuning uchun rejimni veb-ilova aytadi.
 *  - Eski WebView: qobiq sahifani status-bar ostidan suradi, u yerda ilova foni (to'q) ko'rinadi —
 *    belgilar doim oq.
 * Qaysi holat ekanini xavfsiz hudud aytadi: sahifa status-bar ostida bo'lsa yuqori zaxira > 0
 * (env() yoki qobiq yozadigan --safe-area-inset-top). Buyruq Capacitor sahifaga qo'shadigan
 * ko'prik (native-bridge.js → `Capacitor.nativePromise`) orqali ketadi. Brauzer, iPhone va
 * Windows dasturida ko'prik yo'q — hech narsa qilinmaydi.
 */

type ThemeMode = 'light' | 'dark';
type BarsStyle = 'DARK' | 'LIGHT';

interface NativeBridge {
  nativePromise?: (plugin: string, method: string, options?: unknown) => Promise<unknown>;
}

/** DARK — to'q fon uchun (oq belgilar), LIGHT — och fon uchun (qora belgilar) */
export const systemBarsStyle = (mode: ThemeMode, underStatusBar: boolean): BarsStyle =>
  mode === 'light' && underStatusBar ? 'LIGHT' : 'DARK';

const PROBE_CSS =
  'position:fixed;top:0;left:0;width:0;height:0;visibility:hidden;pointer-events:none;' +
  'padding-top:max(env(safe-area-inset-top, 0px), var(--safe-area-inset-top, 0px))';

/** Sahifa status-bar ostidami (chetidan chetigacha) — yuqori xavfsiz hudud o'lchanadi */
const isUnderStatusBar = (): boolean => {
  const probe = document.createElement('div');
  probe.style.cssText = PROBE_CSS;
  document.documentElement.appendChild(probe);
  const top = parseFloat(getComputedStyle(probe).paddingTop) || 0;
  probe.remove();
  return top > 0;
};

const bridgeOf = (): NativeBridge | undefined =>
  (window as Window & { Capacitor?: NativeBridge }).Capacitor;

let mode: ThemeMode | null = null;
let applied: BarsStyle | null = null;
let watching = false;

const push = (): void => {
  const bridge = bridgeOf();
  if (!mode || typeof bridge?.nativePromise !== 'function') return;
  const style = systemBarsStyle(mode, isUnderStatusBar());
  if (applied === style) return;
  applied = style;
  bridge.nativePromise('SystemBars', 'setStyle', { style }).catch(() => {
    // Eski qobiqda SystemBars yo'q — keyingi o'zgarishda yana urinib ko'riladi
    applied = null;
  });
};

export const syncSystemBars = (next: ThemeMode): void => {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (typeof bridgeOf()?.nativePromise !== 'function') return;
  mode = next;
  push();
  if (watching) return;
  watching = true;
  // Qobiq --safe-area-inset-* ni sahifa ochilgandan keyin yozadi (va burilganda yangilaydi)
  new MutationObserver(push).observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
  window.addEventListener('resize', push);
};
