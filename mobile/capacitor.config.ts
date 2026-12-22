import type { CapacitorConfig } from '@capacitor/cli';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Android ilova = desktop qobig'i bilan bir xil yondashuv: ilova veb-ilovaning
 * NUSXASINI saqlamaydi, ishlayotgan serverni ochadi. Shuning uchun:
 *  - kassa, hisobot va boshqa hamma narsa serverdagi bilan bir xil versiyada;
 *  - yangi imkoniyatlar APK ni qayta o'rnatmasdan darhol keladi;
 *  - oflayn rejimni veb-ilovaning service worker'i ta'minlaydi.
 *
 * Boshqa server uchun yig'ish:  BILLIARDCLUB_URL=https://mening-serverim.uz npm run build:apk
 */
const APP_URL = (process.env.BILLIARDCLUB_URL || 'https://billiardclub.uz').replace(/\/+$/, '');

/**
 * APK versiyasi brauzer user-agent'iga yoziladi: `BilliardClubAndroid/1.1.0`.
 * Veb-ilova shundan qobiq eskirganini biladi va /download dagi yangi APK ni
 * taklif qiladi (client: NativeUpdateBanner). Veb qismi baribir serverdan
 * keladi — yangilanish faqat ikonka/splash kabi nativ qism uchun kerak.
 */
const { version: APP_VERSION } = JSON.parse(readFileSync(join(__dirname, 'package.json'), 'utf8')) as {
  version: string;
};

/**
 * Tarqatish kanali. Google Play uchun yig'ilgan AAB (`npm run build:aab`,
 * scripts/build-apk.mjs `BILLIARDCLUB_STORE=play` beradi) user-agent'ga
 * `BilliardClubStore/play` qo'shadi. Veb-ilova (client/src/utils/appShell.ts)
 * shu belgidan Play qoidalariga moslashadi:
 *  - ilova Google Play orqali yangilanadi — saytdan APK yangilash taklifi yo'q;
 *  - obuna (raqamli xizmat) ilova ichida sotilmaydi — tarif/to'lov oynalari yo'q.
 * Saytdan tarqatiladigan APK da belgi yo'q — u avvalgidek ishlaydi.
 */
const STORE_TAG = process.env.BILLIARDCLUB_STORE === 'play' ? ' BilliardClubStore/play' : '';

const config: CapacitorConfig = {
  appId: 'uz.billiardclub.app',
  appName: 'Billiard Club',
  webDir: 'www',
  backgroundColor: '#090c0b',
  server: {
    url: APP_URL,
    // Faqat HTTPS — kassa ma'lumotlari ochiq tarmoqda yurmasin
    cleartext: APP_URL.startsWith('http://'),
    androidScheme: 'https',
    // Dastur, sayt emas: to'g'ridan-to'g'ri kirish ekranidan ochiladi (kirgan
    // bo'lsa veb-ilova o'zi ish joyiga o'tkazadi; reklama sahifasi ko'rinmaydi)
    appStartPath: '/login',
    // Server ochilmasa (internet yo'q, birinchi ishga tushirish) — mahalliy sahifa
    errorPath: 'offline.html',
  },
  android: {
    backgroundColor: '#090c0b',
    allowMixedContent: false,
    appendUserAgent: `BilliardClubAndroid/${APP_VERSION}${STORE_TAG}`,
  },
  plugins: {
    /**
     * Ekran chetidan chetigacha (Android 15+ majburiy): sahifa status-bar va pastki
     * chiziq ostigacha chiziladi, xavfsiz hududni veb-ilova o'zi hisobga oladi
     * (client/src/index.css: --safe-*; eski WebView uchun qobiq --safe-area-inset-* beradi).
     *  - initialViewportFitValueHint: sayt doim `viewport-fit=cover` — birinchi chizishdan
     *    to'g'ri joylashadi (sahifa yuklangach "sakrab" o'zgarmaydi);
     *  - style: DARK — splash va qorong'i fon uchun oq belgilar; sahifa ochilgach veb-ilova
     *    o'z rejimiga moslaydi (client/src/utils/systemBars.ts).
     */
    SystemBars: {
      insetsHandling: 'css',
      initialViewportFitValueHint: 'cover',
      style: 'DARK',
    },
  },
};

export default config;
