import type { Plugin } from 'vite';
import { cspViolations } from './src/seo/csp';
import landingText from './src/i18n/pages/landing';
import downloadText from './src/i18n/pages/download';
import tiersText from './src/i18n/pages/tiers';
import legalText from './src/i18n/pages/legal';
import { LEGAL_DOCS, LEGAL_PATH, LEGAL_UPDATED, legalDateLabel, parseInline, type LegalDocKey } from './src/legal/content';
import {
  ACCOUNT_DELETION_PATH,
  CONTACT,
  DEFAULT_TRIAL_DAYS,
  DOWNLOAD_PATH,
  LANDING_PATH,
  OG_IMAGE,
  PRIVACY_PATH,
  SITE_ALT_NAMES,
  SEARCH_VERIFICATION,
  SITE_NAME,
  SITE_ORIGIN,
  absoluteUrl,
  type SeoLang,
} from './src/seo/site';
import {
  CARD_FEATURES,
  DEFAULT_TIERS_CONFIG,
  DEFAULT_TIER_PRICES,
  DURATION_MONTHS,
  LIMIT_ORDER,
  TIER_ORDER,
  limitValue,
  tierName,
  tierTagline,
} from './src/utils/tiers';

/**
 * SEO PLAGINI — har ommaviy sahifa uchun alohida, qidiruv tizimlariga tayyor HTML.
 *
 * Ilova SPA: matn JavaScript bilan chiziladi. Google uni baribir o'qiydi, lekin
 * Yandex'ning bir qismi, Telegram/Facebook havola ko'rinishi va AI qidiruv
 * botlari JavaScript ishlatmaydi — ular faqat birinchi HTML ni ko'radi. Shuning
 * uchun build paytida:
 *
 *   dist/index.html            — o'zbekcha landing (barcha ilova sahifalari ham shu qobiqdan ochiladi)
 *   dist/ru/index.html         — ruscha landing (/ru/)
 *   dist/download/index.html   — dasturni yuklab olish sahifasi
 *   dist/privacy/index.html    — maxfiylik siyosati (uz + ru, Google Play shu manzilni tekshiradi)
 *   dist/account-deletion/index.html — hisobni o'chirish tartibi (uz + ru)
 *   dist/sitemap.xml           — hreflang bilan
 *
 * Har birida: <title>, description, canonical, hreflang, Open Graph/Twitter,
 * JSON-LD (Organization, WebSite, SoftwareApplication, FAQPage) va
 * `#seo-static` — sahifaning to'liq matni. Bu matn JavaScript ishlaydigan
 * brauzerda ko'rinmaydi (index.html: html.js), React o'z sahifasini chizganda
 * esa butunlay olib tashlanadi — foydalanuvchi uni ko'rmaydi, bot esa o'qiydi.
 *
 * Matnlar landing tarjimalaridan olinadi: sahifa matni o'zgarsa, SEO ham o'zi
 * yangilanadi. nginx `try_files $uri $uri/ /index.html` bilan /ru/ va
 * /download o'z fayllarini oladi — sozlamani o'zgartirish shart emas.
 */

type Dict = Record<string, string>;
const LANDING = landingText as unknown as Record<SeoLang, Dict>;
const DOWNLOAD = downloadText as unknown as Record<SeoLang, Dict>;
const TIERS = tiersText as unknown as Record<SeoLang, Dict>;
const LEGAL = legalText as unknown as Record<SeoLang, Dict>;

const HEAD_START = '<!--seo:head-->';
const HEAD_END = '<!--/seo:head-->';
const BODY_START = '<!--seo:body-->';
const BODY_END = '<!--/seo:body-->';
/** Tasdiqlash teglari — <head> boshida (Bing kabi tekshiruvchilar sahifaning faqat boshini o'qiydi) */
const VERIFY_START = '<!--seo:verify-->';
const VERIFY_END = '<!--/seo:verify-->';
/** JSON-LD — <body> da, #root dan tashqarida (React uni o'chirmaydi, <head> yengil qoladi) */
const DATA_START = '<!--seo:data-->';
const DATA_END = '<!--/seo:data-->';

const FEATURES = 8;
/** Landing.tsx dagi FAQ_COUNT bilan bir xil */
const FAQ = 14;
/** Yangi imkoniyatlar (kameralar, egaga bot) — featureList oxirida */
const EXTRA_FEATURES = ['featureReplay', 'featureOwnerBot'] as const;

/** {{days}} — standart sinov muddati; boshqa o'rin egallovchilar olib tashlanadi */
const fill = (value: string | undefined): string =>
  (value ?? '')
    .replace(/\{\{\s*days\s*\}\}/g, String(DEFAULT_TRIAL_DAYS))
    .replace(/\{\{[^}]*\}\}/g, '')
    .replace(/\s+/g, ' ')
    .trim();

const esc = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

/** {{name}} o'rinlarini to'ldirib, keyin fill() — tarif matnlari uchun */
const tr = (value: string | undefined, vars: Record<string, string | number>): string =>
  fill((value ?? '').replace(/\{\{\s*(\w+)\s*\}\}/g, (all, key: string) => (key in vars ? String(vars[key]) : all)));

const money = (price: number, lang: SeoLang) =>
  `${price.toLocaleString('ru-RU').replace(/\u00a0/g, ' ')} ${lang === 'ru' ? 'сум' : "so'm"}`;

interface Page {
  file: string;
  lang: SeoLang;
  path: string;
  title: string;
  description: string;
  keywords: string;
  image: string;
  imageAlt: string;
  /** Landing: uz/ru/x-default muqobil manzillari */
  alternates: boolean;
  /** Havola ulashilganda (og:/twitter:) — yo'q bo'lsa title/description */
  ogTitle?: string;
  ogDescription?: string;
  jsonLd: Record<string, unknown>[];
  body: string;
}

/* ------------------------------------------------------------ JSON-LD */

const ORG_ID = `${SITE_ORIGIN}/#organization`;

const organization = () => ({
  '@type': 'Organization',
  '@id': ORG_ID,
  name: SITE_NAME,
  alternateName: [...SITE_ALT_NAMES],
  url: `${SITE_ORIGIN}/`,
  logo: { '@type': 'ImageObject', url: absoluteUrl('/icon-512.png'), width: 512, height: 512 },
  email: CONTACT.email,
  telephone: CONTACT.phone,
  areaServed: 'UZ',
  sameAs: [CONTACT.telegram, CONTACT.instagram],
  contactPoint: {
    '@type': 'ContactPoint',
    contactType: 'customer support',
    telephone: CONTACT.phone,
    email: CONTACT.email,
    availableLanguage: ['uz', 'ru'],
    areaServed: 'UZ',
  },
});

const website = () => ({
  '@type': 'WebSite',
  '@id': `${SITE_ORIGIN}/#website`,
  url: `${SITE_ORIGIN}/`,
  name: SITE_NAME,
  alternateName: [...SITE_ALT_NAMES],
  inLanguage: ['uz', 'ru'],
  publisher: { '@id': ORG_ID },
});

/** Tariflar (server standarti): Standart / Pro / VIP × 1 / 3 / 6 / 12 oy */
const tierOffers = (lang: SeoLang) =>
  TIER_ORDER.flatMap((code) =>
    DURATION_MONTHS.map((months) => ({
      tier: tierName(DEFAULT_TIERS_CONFIG[code], lang),
      duration: fill(TIERS[lang][`duration_${months}`]),
      months,
      price: DEFAULT_TIER_PRICES[code][months],
      monthly: DEFAULT_TIER_PRICES[code][1],
    })),
  );

const software = (lang: SeoLang, url: string, description: string) => ({
  '@type': 'SoftwareApplication',
  '@id': `${url}#software`,
  name: SITE_NAME,
  description,
  url,
  inLanguage: lang,
  applicationCategory: 'BusinessApplication',
  operatingSystem: 'Windows, Android, Web',
  image: absoluteUrl(OG_IMAGE[lang]),
  screenshot: absoluteUrl(OG_IMAGE[lang]),
  downloadUrl: absoluteUrl(DOWNLOAD_PATH),
  featureList: [
    ...range(FEATURES).map((i) => fill(LANDING[lang][`feature${i}Title`])),
    ...EXTRA_FEATURES.map((key) => fill(LANDING[lang][key])),
  ].filter(Boolean),
  offers: tierOffers(lang).map((offer) => ({
    '@type': 'Offer',
    name: `${offer.tier} · ${offer.duration}`,
    price: String(offer.price),
    priceCurrency: 'UZS',
    category: 'subscription',
    url: `${absoluteUrl(LANDING_PATH[lang])}#pricing`,
  })),
  publisher: { '@id': ORG_ID },
});

const faqPage = (lang: SeoLang) => ({
  '@type': 'FAQPage',
  '@id': `${absoluteUrl(LANDING_PATH[lang])}#faq`,
  inLanguage: lang,
  mainEntity: range(FAQ)
    .map((i) => ({ q: fill(LANDING[lang][`faq${i}Q`]), a: fill(LANDING[lang][`faq${i}A`]) }))
    .filter(({ q, a }) => q && a)
    .map(({ q, a }) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })),
});

/* ------------------------------------------------- Botlar uchun matn */

const list = (items: string[]) =>
  items.length ? `<ul>${items.map((item) => `<li>${esc(item)}</li>`).join('')}</ul>` : '';

const pick = (lang: SeoLang, keys: string[]) => keys.map((k) => fill(LANDING[lang][k])).filter(Boolean);

const contactBlock = (lang: SeoLang) => {
  const t = LANDING[lang];
  const telegram = CONTACT.telegram.replace(/^https?:\/\/t\.me\//, '@');
  const instagram = CONTACT.instagram.replace(/^https?:\/\/(www\.)?instagram\.com\//, '@').replace(/\/$/, '');
  const phone = '+998 88 600 32 30';
  return `<section id="contact"><h2>${esc(fill(t.contactTitle))}</h2><p>${esc(fill(t.contactSubtitle))}</p><ul>
<li>Telegram: <a href="${CONTACT.telegram}">${esc(telegram)}</a></li>
<li>${esc(fill(t.contactPhoneTitle))}: <a href="tel:${CONTACT.phone}">${phone}</a></li>
<li>Email: <a href="mailto:${CONTACT.email}">${CONTACT.email}</a></li>
<li>Instagram: <a href="${CONTACT.instagram}">${esc(instagram)}</a></li>
</ul></section>`;
};

const landingBody = (lang: SeoLang) => {
  const t = LANDING[lang];
  const other: SeoLang = lang === 'uz' ? 'ru' : 'uz';
  const f = (key: string) => esc(fill(t[key]));
  const features = range(FEATURES)
    .map((i) => ({ title: fill(t[`feature${i}Title`]), desc: fill(t[`feature${i}Desc`]) }))
    .filter((x) => x.title);
  const steps = range(3)
    .map((i) => ({ title: fill(t[`step${i}Title`]), desc: fill(t[`step${i}Desc`]) }))
    .filter((x) => x.title);
  const replaySteps = range(4)
    .map((i) => ({ title: fill(t[`replayStep${i}Title`]), desc: fill(t[`replayStep${i}Desc`]) }))
    .filter((x) => x.title);
  const replayCards = range(3)
    .map((i) => ({ title: fill(t[`replayCard${i}Title`]), desc: fill(t[`replayCard${i}Desc`]) }))
    .filter((x) => x.title);
  const faq = range(FAQ)
    .map((i) => ({ q: fill(t[`faq${i}Q`]), a: fill(t[`faq${i}A`]) }))
    .filter((x) => x.q && x.a);
  const tt = TIERS[lang];
  const tierBlocks = TIER_ORDER.map((code) => {
    const def = DEFAULT_TIERS_CONFIG[code];
    const prices = tierOffers(lang)
      .filter((offer) => offer.tier === tierName(def, lang))
      .map((offer) => {
        const extra =
          offer.months > 1
            ? ` (${tr(offer.price % offer.months === 0 ? tt.perMonth : tt.perMonthApprox, {
                price: money(Math.round(offer.price / offer.months), lang),
              })}, ${tr(tt.save, {
                amount: money(offer.monthly * offer.months - offer.price, lang),
              })})`
            : '';
        return `${offer.duration} — ${money(offer.price, lang)}${extra}`;
      });
    const limits = LIMIT_ORDER.map((key) => {
      const value = limitValue(def, key);
      const shown =
        value === 'owner' ? fill(tt.ownerOnly) : value === null ? fill(tt.unlimited) : tr(tt.upTo, { count: value });
      return `${fill(tt[`limit_${key}`])}: ${shown}`;
    });
    const features = CARD_FEATURES.filter((key) => def.features[key]).map((key) => fill(tt[`feature_${key}`]));
    return `<h3>${esc(tierName(def, lang))}</h3><p>${esc(tierTagline(def, lang))}</p>${list(prices)}${list([...limits, ...features])}`;
  }).join('\n');

  return `<div id="seo-static" lang="${lang}">
<header><p><a href="${LANDING_PATH[lang]}">${SITE_NAME}</a></p>
<nav><a href="#features">${f('navFeatures')}</a> · <a href="#pricing">${f('navPricing')}</a> · <a href="#faq">${f('navFaq')}</a> · <a href="${DOWNLOAD_PATH}">${f('navDownload')}</a> · <a href="/register">${f('navCta')}</a> · <a href="/login">${f('navLogin')}</a> · <a href="${LANDING_PATH[other]}" hreflang="${other}" lang="${other}">${other === 'ru' ? 'Русский' : "O'zbekcha"}</a></nav></header>
<main>
<h1>${f('heroBadge')}</h1>
<p><strong>${f('heroTitle')}</strong></p>
<p>${f('heroSubtitle')}</p>
<p><a href="/register">${f('heroCta')}</a></p>
<section id="features"><h2>${f('featuresTitle')}</h2><p>${f('featuresSubtitle')}</p>
${features.map((x) => `<h3>${esc(x.title)}</h3><p>${esc(x.desc)}</p>`).join('\n')}</section>
<section id="cameras"><h2>${f('replayTitle')}</h2><p>${f('replaySubtitle')}</p>
<ol>${replaySteps.map((x) => `<li><strong>${esc(x.title)}</strong> — ${esc(x.desc)}</li>`).join('')}</ol>
${replayCards.map((x) => `<h3>${esc(x.title)}</h3><p>${esc(x.desc)}</p>`).join('\n')}
<p>${f('replayNote')}</p></section>
<section id="owner-bot"><h2>${f('ownerBotTitle')}</h2><p>${f('ownerBotDesc')}</p>${list(pick(lang, ['ownerBotB1', 'ownerBotB2', 'ownerBotB3', 'ownerBotB4']))}</section>
<section id="lights"><h2>${f('lightsTitle')}</h2><p>${f('lightsDesc')}</p>${list(pick(lang, ['lightsB1', 'lightsB2', 'lightsB3', 'lightsB4']))}</section>
<section id="offline"><h2>${f('offlineTitle')}</h2><p>${f('offlineDesc')}</p>${list(pick(lang, ['offlineB1', 'offlineB2', 'offlineB3']))}</section>
<section id="devices"><h2>${f('devicesTitle')}</h2><p>${f('devicesDesc')}</p>${list(pick(lang, ['devicesB1', 'devicesB2', 'devicesB3']))}<p><a href="${DOWNLOAD_PATH}">${f('devicesCta')}</a></p></section>
<section id="how"><h2>${f('howTitle')}</h2><ol>${steps.map((x) => `<li><strong>${esc(x.title)}</strong> — ${esc(x.desc)}</li>`).join('')}</ol></section>
<section id="pricing"><h2>${f('pricingTitle')}</h2><p>${f('pricingSubtitle')}</p>
${tierBlocks}
<p>${f('planBaseTitle')}:</p>${list(pick(lang, ['planFeat1', 'planFeat2', 'planFeat3', 'planFeat4']))}</section>
<section id="faq"><h2>${f('faqTitle')}</h2>
${faq.map((x) => `<h3>${esc(x.q)}</h3><p>${esc(x.a)}</p>`).join('\n')}</section>
${contactBlock(lang)}
</main>
<footer><p>${f('footerTagline')}</p><p><a href="${PRIVACY_PATH}">${esc(fill(LEGAL[lang].privacyLink))}</a> · <a href="${ACCOUNT_DELETION_PATH}">${esc(fill(LEGAL[lang].deletionLink))}</a></p></footer>
</div>`;
};

/** **qalin** va [havola](manzil) → HTML (huquqiy matn: src/legal/content.ts) */
const inlineHtml = (source: string): string =>
  parseInline(source)
    .map((part) =>
      part.kind === 'bold'
        ? `<strong>${esc(part.text)}</strong>`
        : part.kind === 'link'
          ? `<a href="${esc(part.href)}">${esc(part.text)}</a>`
          : esc(part.text),
    )
    .join('');

/** Bitta tildagi hujjat; ruscha bo'lim id lari `ru-` bilan (bir sahifada ikkala til) */
const legalDocHtml = (key: LegalDocKey, lang: SeoLang): string => {
  const doc = LEGAL_DOCS[key][lang];
  const paras = (lines?: string[]) => (lines ?? []).map((line) => `<p>${inlineHtml(line)}</p>`).join('');
  const block = (tag: 'ul' | 'ol', lines?: string[]) =>
    lines?.length ? `<${tag}>${lines.map((line) => `<li>${inlineHtml(line)}</li>`).join('')}</${tag}>` : '';
  const sections = doc.sections
    .map(
      (s) =>
        `<section id="${lang === 'uz' ? s.id : `ru-${s.id}`}"><h2>${esc(s.title)}</h2>${paras(s.paragraphs)}${block('ul', s.items)}${block('ol', s.steps)}${paras(s.after)}</section>`,
    )
    .join('\n');
  return `<article lang="${lang}"><h1>${esc(doc.title)}</h1>
<p>${esc(tr(LEGAL[lang].updated, { date: legalDateLabel(lang) }))}</p>
${paras(doc.intro)}
${sections}
</article>`;
};

const legalBody = (key: LegalDocKey): string => {
  const other: LegalDocKey = key === 'privacy' ? 'deletion' : 'privacy';
  const label = (lang: SeoLang) => esc(fill(LEGAL[lang][other === 'privacy' ? 'privacyLink' : 'deletionLink']));
  return `<div id="seo-static" lang="uz">
<header><p><a href="${LANDING_PATH.uz}">${SITE_NAME}</a></p></header>
<main>
${legalDocHtml(key, 'uz')}
${legalDocHtml(key, 'ru')}
<p><a href="${LEGAL_PATH[other]}">${label('uz')}</a> · <a href="${LEGAL_PATH[other]}" lang="ru">${label('ru')}</a></p>
</main>
</div>`;
};

const downloadBody = (lang: SeoLang) => {
  const d = DOWNLOAD[lang];
  const t = LANDING[lang];
  return `<div id="seo-static" lang="${lang}">
<header><p><a href="${LANDING_PATH[lang]}">${SITE_NAME}</a></p></header>
<main>
<h1>${esc(fill(d.metaTitle))}</h1>
<p>${esc(fill(d.metaDesc))}</p>
<h2>${esc(fill(d.title))}</h2>
<p>${esc(fill(d.subtitle))}</p>
<section><h2>${esc(fill(t.devicesTitle))}</h2><p>${esc(fill(t.devicesDesc))}</p>${list(pick(lang, ['devicesB1', 'devicesB2', 'devicesB3']))}</section>
<p><a href="/register">${esc(fill(t.heroCta))}</a> · <a href="${LANDING_PATH[lang]}">${SITE_NAME}</a></p>
${contactBlock(lang)}
</main>
</div>`;
};

/* ---------------------------------------------------------- Sahifalar */

const landingPage = (lang: SeoLang): Page => {
  const t = LANDING[lang];
  const url = absoluteUrl(LANDING_PATH[lang]);
  const description = fill(t.metaDescription);
  return {
    file: lang === 'uz' ? 'index.html' : 'ru/index.html',
    lang,
    path: LANDING_PATH[lang],
    title: fill(t.metaTitle),
    description,
    keywords: fill(t.metaKeywords),
    image: OG_IMAGE[lang],
    imageAlt: fill(t.ogImageAlt),
    ogTitle: fill(t.ogTitle),
    ogDescription: fill(t.ogDescription),
    alternates: true,
    jsonLd: [organization(), website(), software(lang, url, description), faqPage(lang)],
    body: landingBody(lang),
  };
};

const downloadPage = (): Page => {
  const d = DOWNLOAD.uz;
  const description = fill(d.metaDesc);
  return {
    file: 'download/index.html',
    lang: 'uz',
    path: DOWNLOAD_PATH,
    title: fill(d.metaTitle),
    description,
    keywords: fill(LANDING.uz.metaKeywords),
    image: OG_IMAGE.uz,
    imageAlt: fill(LANDING.uz.ogImageAlt),
    alternates: false,
    jsonLd: [organization(), software('uz', absoluteUrl(DOWNLOAD_PATH), description)],
    body: downloadBody('uz'),
  };
};

/** Maxfiylik siyosati / hisobni o'chirish — bitta manzil, ikkala til (o'zbekcha birinchi) */
const legalPage = (key: LegalDocKey): Page => {
  const path = LEGAL_PATH[key];
  const url = absoluteUrl(path);
  const title = fill(LEGAL.uz[key === 'privacy' ? 'privacyMetaTitle' : 'deletionMetaTitle']);
  const description = fill(LEGAL_DOCS[key].uz.description);
  return {
    file: `${path.replace(/^\/+|\/+$/g, '')}/index.html`,
    lang: 'uz',
    path,
    title,
    description,
    keywords: [SITE_NAME, LEGAL_DOCS[key].uz.title, LEGAL_DOCS[key].ru.title].join(', '),
    image: OG_IMAGE.uz,
    imageAlt: fill(LANDING.uz.ogImageAlt),
    alternates: false,
    jsonLd: [
      organization(),
      {
        '@type': 'WebPage',
        '@id': url,
        url,
        name: title,
        description,
        inLanguage: ['uz', 'ru'],
        dateModified: LEGAL_UPDATED,
        isPartOf: { '@id': `${SITE_ORIGIN}/#website` },
        publisher: { '@id': ORG_ID },
      },
    ],
    body: legalBody(key),
  };
};

export const SEO_PAGES = (): Page[] => [
  landingPage('uz'),
  landingPage('ru'),
  downloadPage(),
  legalPage('privacy'),
  legalPage('deletion'),
];

/* ----------------------------------------------------------- HTML */

interface Verification {
  google?: string;
  yandex?: string;
  bing?: string;
}

const headFor = (page: Page): string => {
  const url = absoluteUrl(page.path);
  const image = absoluteUrl(page.image);
  const other: SeoLang = page.lang === 'uz' ? 'ru' : 'uz';
  const locale = (lang: SeoLang) => (lang === 'ru' ? 'ru_RU' : 'uz_UZ');
  const ogTitle = page.ogTitle || page.title;
  const ogDescription = page.ogDescription || page.description;
  const tags = [
    `<title>${esc(page.title)}</title>`,
    `<meta name="description" content="${esc(page.description)}" />`,
    `<meta name="keywords" content="${esc(page.keywords)}" />`,
    '<meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1" />',
    `<link rel="canonical" href="${url}" />`,
    ...(page.alternates
      ? [
          `<link rel="alternate" hreflang="uz" href="${absoluteUrl(LANDING_PATH.uz)}" />`,
          `<link rel="alternate" hreflang="ru" href="${absoluteUrl(LANDING_PATH.ru)}" />`,
          `<link rel="alternate" hreflang="x-default" href="${absoluteUrl(LANDING_PATH.uz)}" />`,
        ]
      : []),
    '<meta property="og:type" content="website" />',
    `<meta property="og:site_name" content="${SITE_NAME}" />`,
    `<meta property="og:title" content="${esc(ogTitle)}" />`,
    `<meta property="og:description" content="${esc(ogDescription)}" />`,
    `<meta property="og:url" content="${url}" />`,
    `<meta property="og:image" content="${image}" />`,
    '<meta property="og:image:type" content="image/png" />',
    '<meta property="og:image:width" content="1200" />',
    '<meta property="og:image:height" content="630" />',
    `<meta property="og:image:alt" content="${esc(page.imageAlt)}" />`,
    `<meta property="og:locale" content="${locale(page.lang)}" />`,
    `<meta property="og:locale:alternate" content="${locale(other)}" />`,
    '<meta name="twitter:card" content="summary_large_image" />',
    `<meta name="twitter:title" content="${esc(ogTitle)}" />`,
    `<meta name="twitter:description" content="${esc(ogDescription)}" />`,
    `<meta name="twitter:image" content="${image}" />`,
    `<meta name="twitter:image:alt" content="${esc(page.imageAlt)}" />`,
  ];
  return tags.join('\n    ');
};

const verifyFor = (verify: Verification): string =>
  [
    ...(verify.google ? [`<meta name="google-site-verification" content="${esc(verify.google)}" />`] : []),
    ...(verify.yandex ? [`<meta name="yandex-verification" content="${esc(verify.yandex)}" />`] : []),
    ...(verify.bing ? [`<meta name="msvalidate.01" content="${esc(verify.bing)}" />`] : []),
  ].join('\n    ');

const dataFor = (page: Page): string =>
  `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@graph': page.jsonLd }).replace(/</g, '\\u003c')}</script>`;

const between = (html: string, start: string, end: string, content: string) => {
  const a = html.indexOf(start);
  const b = html.indexOf(end);
  if (a < 0 || b < a) throw new Error(`SEO: index.html da ${start} … ${end} belgilari topilmadi`);
  return `${html.slice(0, a + start.length)}\n    ${content}\n    ${html.slice(b)}`;
};

export const renderPage = (html: string, page: Page, verify: Verification = {}): string => {
  let out = between(html, VERIFY_START, VERIFY_END, verifyFor(verify));
  out = between(out, HEAD_START, HEAD_END, headFor(page));
  out = between(out, BODY_START, BODY_END, page.body);
  out = between(out, DATA_START, DATA_END, dataFor(page));
  return out.replace(/<html lang="[^"]*"/, `<html lang="${page.lang}"`);
};

const sitemap = (date: string): string => {
  const alternates = [
    `<xhtml:link rel="alternate" hreflang="uz" href="${absoluteUrl(LANDING_PATH.uz)}"/>`,
    `<xhtml:link rel="alternate" hreflang="ru" href="${absoluteUrl(LANDING_PATH.ru)}"/>`,
    `<xhtml:link rel="alternate" hreflang="x-default" href="${absoluteUrl(LANDING_PATH.uz)}"/>`,
  ].join('\n    ');
  const url = (path: string, priority: string, extra = '') => `  <url>
    <loc>${absoluteUrl(path)}</loc>
    <lastmod>${date}</lastmod>
    <priority>${priority}</priority>${extra ? `\n    ${extra}` : ''}
  </url>`;
  const image = (src: string) => `<image:image><image:loc>${absoluteUrl(src)}</image:loc></image:image>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${[
  url(LANDING_PATH.uz, '1.0', `${alternates}\n    ${image(OG_IMAGE.uz)}`),
  url(LANDING_PATH.ru, '1.0', `${alternates}\n    ${image(OG_IMAGE.ru)}`),
  url(DOWNLOAD_PATH, '0.8'),
  url('/register', '0.7'),
  url('/login', '0.3'),
  url(PRIVACY_PATH, '0.3'),
  url(ACCOUNT_DELETION_PATH, '0.3'),
].join('\n')}
</urlset>
`;
};

export const seoPlugin = (): Plugin => {
  let verify: Verification = {};
  return {
    name: 'billiardclub-seo',
    enforce: 'post',

    configResolved(config) {
      // Search Console / Yandex.Webmaster / Bing tasdiqlash kodlari: src/seo/site.ts, .env ustun
      verify = {
        google: config.env.VITE_GOOGLE_SITE_VERIFICATION || SEARCH_VERIFICATION.google,
        yandex: config.env.VITE_YANDEX_VERIFICATION || SEARCH_VERIFICATION.yandex,
        bing: config.env.VITE_BING_VERIFICATION || SEARCH_VERIFICATION.bing,
      };
    },

    // Dev'da ham, build'da ham asosiy fayl — o'zbekcha landing
    transformIndexHtml: {
      order: 'post',
      handler: (html) => renderPage(html, landingPage('uz'), verify),
    },

    generateBundle(_options, bundle) {
      const index = bundle['index.html'];
      if (!index || index.type !== 'asset') return;
      const html = String(index.source);
      const guard = (file: string, source: string) => {
        const bad = cspViolations(source);
        if (bad.length) {
          this.error(
            `CSP: ${file} da production'da bloklanadigan kod bor (script-src 'self'):\n  - ${bad.join('\n  - ')}\n` +
              `Skriptni public/ ga alohida fayl qilib chiqaring (namuna: public/theme-init.js).`,
          );
        }
      };
      guard('index.html', html);
      for (const page of SEO_PAGES()) {
        if (page.file === 'index.html') continue;
        const source = renderPage(html, page, verify);
        guard(page.file, source);
        this.emitFile({ type: 'asset', fileName: page.file, source });
      }
      this.emitFile({ type: 'asset', fileName: 'sitemap.xml', source: sitemap(new Date().toISOString().slice(0, 10)) });
    },
  };
};
