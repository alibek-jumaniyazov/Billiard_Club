import { isDesktop } from '../offline/desktop';
import { androidShellVersion } from './version';

/**
 * O'rnatilgan dastur qobig'i — veb-ilova sayt sifatida emas, DASTUR sifatida
 * ochilganmi:
 *  - Windows: Electron qobig'i preload orqali `billiardclubDesktop` beradi;
 *  - Android: Capacitor qobig'i user-agent'ga `BilliardClubAndroid/<versiya>` yozadi.
 *
 * Dastur ichida reklama sahifasi (landing), "ilovani o'rnating/yuklab oling"
 * takliflari ko'rsatilmaydi — u to'g'ridan-to'g'ri kirish/ish ekranidan ochiladi.
 */
export const isAndroidShell = (userAgent?: string): boolean => androidShellVersion(userAgent) !== null;

export const isAppShell = (): boolean => isDesktop() || isAndroidShell();

/**
 * Google Play'dan o'rnatilgan Android ilova: AAB (`mobile: npm run build:aab`)
 * user-agent'ga `BilliardClubAndroid/<versiya>` bilan birga `BilliardClubStore/play`
 * yozadi (mobile/capacitor.config.ts). Saytdan tarqatiladigan APK da bu belgi yo'q.
 */
export const isPlayStoreBuild = (userAgent: string = navigator.userAgent): boolean =>
  isAndroidShell(userAgent) && /(?:^|\s)BilliardClubStore\/play(?:\s|$)/.test(userAgent);

/**
 * Obunani (raqamli xizmat) ilova ichida sotib olish mumkinmi.
 *
 * Google Play qoidasi: Play'dagi ilova raqamli xizmatni faqat Google Play
 * to'lov tizimi orqali sotadi va boshqa to'lov usuliga yo'naltirmaydi. Shuning
 * uchun Play versiyasida tariflar, narxlar, to'lov/kupon oynalari va "tarifni
 * oshirish" tugmalari ko'rsatilmaydi — faqat obuna HOLATI (tarif, muddat,
 * cheklovlar). Sayt, Windows dasturi va saytdan o'rnatilgan APK — avvalgidek.
 */
export const canPurchaseInApp = (userAgent?: string): boolean => !isPlayStoreBuild(userAgent);
