/**
 * SEO: sayt haqidagi YAGONA ma'lumot manbai.
 *
 * Ikki joyda ishlatiladi:
 *  - build paytida (vite-plugin-seo.ts): har sahifa uchun statik <head>,
 *    JSON-LD va qidiruv tizimlari uchun matn, sitemap.xml;
 *  - brauzerda (useDocumentHead): sahifa almashganda canonical, og:* va robots.
 *
 * Shu sababli bu fayl brauzer API lariga (window, localStorage) TEGMAYDI.
 */

export const SITE_ORIGIN = 'https://billiardclub.uz';
export const SITE_NAME = 'Billiard Club';

export type SeoLang = 'uz' | 'ru';

/** Landing har tilda alohida manzilda — Google ikkala tildagi qidiruvda ham topadi */
export const LANDING_PATH: Record<SeoLang, string> = { uz: '/', ru: '/ru/' };

/**
 * Ijtimoiy tarmoq va qidiruv uchun muqova (1200×630; tools/brand-video/banners.cjs).
 * Rasm yangilanganda OG_VERSION ni oshiring: Telegram va Facebook rasmni manzili
 * bo'yicha keshlaydi — yangi manzil yangi rasmni darhol ko'rsatadi.
 */
export const OG_VERSION = '2';
export const OG_IMAGE: Record<SeoLang, string> = {
  uz: `/og-cover.png?v=${OG_VERSION}`,
  ru: `/og-cover-ru.png?v=${OG_VERSION}`,
};

/**
 * Brend nomining qidiruvda uchraydigan boshqa yozilishlari (Search Console:
 * "bilyard club", "billiardclub") — JSON-LD alternateName. Google qidiruv
 * natijasida sayt nomini aniqlashda shundan foydalanadi.
 */
export const SITE_ALT_NAMES = ['Bilyard Club', 'BilliardClub', 'billiardclub.uz'] as const;

export const CONTACT = {
  email: 'alibekjumaniyazov007@gmail.com',
  phone: '+998886003230',
  telegram: 'https://t.me/alibek_jumaniyazov',
  instagram: 'https://www.instagram.com/billiardclub.uz',
} as const;

/**
 * Qidiruv tizimlari tasdiqlash kodlari — har sahifa <head> iga meta teg bo'lib
 * tushadi (vite-plugin-seo.ts). Kodlar sir emas: sahifa manbasida baribir ko'rinadi.
 * `.env` dagi VITE_*_VERIFICATION ularni almashtira oladi.
 *  - Bing: shu teg + client/public/BingSiteAuth.xml
 *  - Yandex: fayl orqali — client/public/yandex_32bce71309dcf287.html
 */
export const SEARCH_VERIFICATION: { google?: string; yandex?: string; bing?: string } = {
  bing: '9EC34CCAD6FF10C6EE32A7B442B0461B',
};

/** Server standarti (platform-config: trialDays) — superadmin o'zgartirsa sahifa o'zi yangilanadi */
export const DEFAULT_TRIAL_DAYS = 7;

/**
 * Yuklab olish sahifasi — oldindan yig'ilgan `download/index.html` (katalog), shuning uchun
 * server `/download` ni `/download/` ga 301 qiladi. Canonical, sitemap va havolalar shu
 * oxirgi manzilni ko'rsatadi — Google "pereadresatsiyali sahifa" deb belgilamasin.
 */
export const DOWNLOAD_PATH = '/download/';

/**
 * Huquqiy sahifalar — ular ham oldindan yig'ilgan katalog (`privacy/index.html`),
 * shuning uchun oxirida `/`. Google Play Console'ga aynan shu manzillar yoziladi:
 * maxfiylik siyosati va hisobni o'chirish so'rovi (Data safety → Delete account URL).
 */
export const PRIVACY_PATH = '/privacy/';
export const ACCOUNT_DELETION_PATH = '/account-deletion/';

/** Oxirida `/` bilan beriladigan (oldindan yig'ilgan katalog) sahifalar */
const DIRECTORY_PATHS = [DOWNLOAD_PATH, PRIVACY_PATH, ACCOUNT_DELETION_PATH];

/** Qidiruv tizimlari indekslaydigan sahifalar; qolganlari (ish joyi, admin) — noindex */
const PUBLIC_PATHS = new Set(['/', '/ru', '/download', '/register', '/login', '/privacy', '/account-deletion']);

const normalize = (pathname: string): string => pathname.replace(/\/+$/, '') || '/';

export const isPublicPath = (pathname: string): boolean => PUBLIC_PATHS.has(normalize(pathname));

export const isLandingPath = (pathname: string): boolean => {
  const p = normalize(pathname);
  return p === '/' || p === '/ru';
};

/** Manzil tilni belgilaydimi: /ru/... — rus tili */
export const langFromPath = (pathname: string): SeoLang | null => (/^\/ru(\/|$)/.test(pathname) ? 'ru' : null);

export const absoluteUrl = (path: string): string => `${SITE_ORIGIN}${path.startsWith('/') ? path : `/${path}`}`;

/** Sahifaning asosiy (canonical) manzili: landing — tilga qarab, qolganlari — o'z yo'li */
export const canonicalPath = (pathname: string, lang: SeoLang): string => {
  if (isLandingPath(pathname)) return LANDING_PATH[lang];
  const p = normalize(pathname);
  return DIRECTORY_PATHS.find((dir) => normalize(dir) === p) ?? p;
};
