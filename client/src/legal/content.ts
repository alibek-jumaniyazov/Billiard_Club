import { ACCOUNT_DELETION_PATH, CONTACT, PRIVACY_PATH, SITE_ORIGIN } from '../seo/site';

/**
 * HUQUQIY SAHIFALAR MATNI — yagona manba:
 *  - brauzerda: pages/Legal.tsx (/privacy/ va /account-deletion/);
 *  - build paytida: vite-plugin-seo.ts — JavaScript ishlatmaydigan botlar va
 *    Google Play tekshiruvi uchun to'liq statik HTML (ikkala tilda).
 *
 * Matn xizmatning HAQIQIY ishlashiga mos (server: entities, club-purge.service,
 * trial-verification, telegram). Ma'lumot yig'ish yoki saqlash tartibi o'zgarsa —
 * shu matnni ham yangilang va LEGAL_UPDATED sanasini o'zgartiring.
 *
 * Oddiy belgilash: **qalin** va [havola](manzil); `/` bilan boshlangan manzil —
 * ilova ichidagi sahifa.
 */

export type LegalLang = 'uz' | 'ru';
export type LegalDocKey = 'privacy' | 'deletion';

export interface LegalSection {
  id: string;
  title: string;
  paragraphs?: string[];
  /** Belgili ro'yxat */
  items?: string[];
  /** Raqamlangan qadamlar */
  steps?: string[];
  /** Ro'yxatdan keyingi xatboshilar */
  after?: string[];
}

export interface LegalDoc {
  title: string;
  description: string;
  intro: string[];
  sections: LegalSection[];
}

/** Oxirgi tahrir sanasi (YYYY-MM-DD) */
export const LEGAL_UPDATED = '2026-12-09';

export const LEGAL_PATH: Record<LegalDocKey, string> = {
  privacy: PRIVACY_PATH,
  deletion: ACCOUNT_DELETION_PATH,
};

const MONTHS: Record<LegalLang, string[]> = {
  uz: ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentabr', 'oktabr', 'noyabr', 'dekabr'],
  ru: ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'],
};

/** "2026-12-09" → "2026-yil 9-dekabr" / "9 декабря 2026 г." */
export const legalDateLabel = (lang: LegalLang, iso: string = LEGAL_UPDATED): string => {
  const [year, month, day] = iso.split('-').map(Number);
  const name = MONTHS[lang][month - 1];
  return lang === 'ru' ? `${day} ${name} ${year} г.` : `${year}-yil ${day}-${name}`;
};

/* ------------------------------------------------------------ Belgilash */

export type InlinePart =
  | { kind: 'text'; text: string }
  | { kind: 'bold'; text: string }
  | { kind: 'link'; text: string; href: string };

const INLINE = /\*\*(.+?)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g;

/** "**qalin** va [havola](manzil)" → bo'laklar (React va statik HTML bir xil chizadi) */
export const parseInline = (source: string): InlinePart[] => {
  const parts: InlinePart[] = [];
  let last = 0;
  for (const match of source.matchAll(INLINE)) {
    const index = match.index ?? 0;
    if (index > last) parts.push({ kind: 'text', text: source.slice(last, index) });
    if (match[1] !== undefined) parts.push({ kind: 'bold', text: match[1] });
    else parts.push({ kind: 'link', text: match[2], href: match[3] });
    last = index + match[0].length;
  }
  if (last < source.length) parts.push({ kind: 'text', text: source.slice(last) });
  return parts;
};

/* -------------------------------------------------------------- Aloqa */

const PHONE_LABEL = CONTACT.phone.replace(/^\+998(\d{2})(\d{3})(\d{2})(\d{2})$/, '+998 $1 $2 $3 $4');
const TELEGRAM_HANDLE = CONTACT.telegram.replace(/^https?:\/\/t\.me\//, '@');

const EMAIL = `[${CONTACT.email}](mailto:${CONTACT.email})`;
const TELEGRAM = `[${TELEGRAM_HANDLE}](${CONTACT.telegram})`;
const PHONE = `[${PHONE_LABEL}](tel:${CONTACT.phone})`;
const SITE = `[${SITE_ORIGIN.replace(/^https?:\/\//, '')}](${SITE_ORIGIN}/)`;

const contactItems = (lang: LegalLang): string[] =>
  lang === 'ru'
    ? [`Email: ${EMAIL}`, `Telegram: ${TELEGRAM}`, `Телефон: ${PHONE}`, `Сайт: ${SITE}`]
    : [`Email: ${EMAIL}`, `Telegram: ${TELEGRAM}`, `Telefon: ${PHONE}`, `Sayt: ${SITE}`];

/* --------------------------------------------------- Maxfiylik siyosati */

const privacyUz: LegalDoc = {
  title: 'Maxfiylik siyosati',
  description:
    "Billiard Club qanday ma'lumotlarni yig'adi, nima uchun ishlatadi, kimga uzatadi va qanday himoya qiladi.",
  intro: [
    "Billiard Club — bilyard klublarini boshqarish xizmati: billiardclub.uz veb-ilovasi, Windows dasturi va Android ilovasi (keyingi o'rinlarda — «xizmat», «biz»). Ushbu siyosat xizmatdan foydalanganda qanday ma'lumotlar yig'ilishi, nima uchun ishlatilishi, kimga uzatilishi va qanday himoyalanishini tushuntiradi.",
    "Xizmatdan foydalanish orqali siz ushbu siyosatga rozilik bildirasiz. Savollar bo'lsa, «Aloqa» bo'limidagi manzillarga yozing.",
  ],
  sections: [
    {
      id: 'collect',
      title: "Qanday ma'lumotlarni yig'amiz",
      items: [
        "**Klub egasining ro'yxatdan o'tishi:** klub nomi, egasining ismi, klub manzili, login va parol. Telefon raqami Telegram bot orqali tasdiqlanadi: siz botga o'z kontaktingizni yuborasiz va biz telefon raqami hamda Telegram foydalanuvchi identifikatorini olamiz.",
        "**Xodimlar hisoblari:** ism, login, parol va rol (egasi, kassir, operator). Ularni klub egasi yaratadi; telefon yoki email so'ralmaydi.",
        "**Klub ish ma'lumotlari:** klub sozlamalari (nom, telefon, manzil, logotip), stollar, o'yin seanslari, buyurtmalar va mahsulotlar, to'lovlar (usul va summa), qarzlar, xarajatlar, kassa smenalari, bronlar. Klub mijozlar ro'yxatini yuritsa — mijozning ismi, telefon raqami va izohlar. Bu ma'lumotlarni klubning o'zi kiritadi va ular klubga tegishli.",
        "**Xavfsizlik ma'lumotlari:** tizimga kirish, chiqish, parolni o'zgartirish va boshqa muhim amallarda — IP manzil, brauzer yoki qurilma turi (user-agent) va vaqt; faol kirish seanslari. Stol chiroqlarini boshqarish ko'prigi ulangan bo'lsa — uning mahalliy tarmoqdagi manzili.",
        "**Murojaatlar:** saytdagi ariza shakli orqali yuborilgan ism, telefon, klub nomi va xabar (IP manzil va user-agent bilan), ilova ichidagi fikr-mulohazalar va ularga biriktirilgan rasmlar.",
        "**Obuna to'lovlari:** tarif, summa, chegirma, sana va to'lov usulining nomi. To'lov xizmatdan tashqarida amalga oshiriladi va qo'lda tasdiqlanadi — bank karta ma'lumotlarini yig'maymiz va saqlamaymiz.",
      ],
      after: [
        "Joylashuv, qurilmadagi kontaktlar, fotosuratlar (o'zingiz biriktirgan rasmlardan tashqari) va reklama identifikatorini yig'maymiz. Xizmatda reklama, analitika yoki kuzatuv (tracking) vositalari yo'q.",
      ],
    },
    {
      id: 'use',
      title: "Ma'lumotlardan nima uchun foydalanamiz",
      items: [
        "Xizmatni ko'rsatish: stollar vaqti va hisob-kitob, buyurtmalar, qarzlar, hisobotlar, internetsiz (oflayn) ishlash.",
        "Hisobga kirish va xavfsizlik: ruxsatsiz kirish va suiiste'molni aniqlash, kirish seanslarini boshqarish.",
        "Bepul sinov muddatini har bir klub va telefon raqamiga faqat bir marta berish.",
        "Obuna va to'lovlarni hisobga olish.",
        "Bildirishnomalar: klub egasi ulagan Telegram bot orqali hisobotlar va ogohlantirishlar.",
        "Murojaatlarga javob berish va qo'llab-quvvatlash.",
      ],
      after: ["Ma'lumotlarni sotmaymiz, ijaraga bermaymiz va reklama uchun ishlatmaymiz."],
    },
    {
      id: 'share',
      title: "Ma'lumotlarni kimga uzatamiz",
      items: [
        "**Telegram:** telefon raqamini tasdiqlash uchun; klub egasi ulagan bot orqali egaga hisobotlar va bildirishnomalar (ularda tushum, stollar holati, xodim va mijoz ismlari bo'lishi mumkin); xizmat ma'muriyatiga — yangi ro'yxatdan o'tish (klub nomi, egasining ismi, telefon, manzil, login), arizalar va obuna so'rovlari haqida xabarlar. Telegram bu ma'lumotlarni o'z maxfiylik siyosatiga muvofiq qayta ishlaydi.",
        "**Tuya (stol chiroqlari):** chiroq boshqaruvi sozlansa, klub kompyuteridagi ko'prik klubning o'z Tuya kalitlari bilan qurilmalarga ulanadi; bunda shaxsiy ma'lumot uzatilmaydi.",
        "**Qonun talabi bilan:** qonunchilikda belgilangan hollarda vakolatli davlat organlariga.",
      ],
      after: ["Boshqa uchinchi tomonlarga ma'lumot bermaymiz."],
    },
    {
      id: 'security',
      title: 'Saqlash va himoya',
      items: [
        "Ma'lumotlar xizmat serverida saqlanadi; qurilma va server o'rtasidagi aloqa HTTPS bilan shifrlanadi.",
        "Parollar va kirish tokenlari asl holida saqlanmaydi — faqat bir tomonlama xesh ko'rinishida.",
        "Har bir foydalanuvchi faqat o'z klubi ma'lumotlarini, roliga ruxsat berilgan doirada ko'radi.",
        "Qurilmada kirish tokeni, til va mavzu sozlamalari hamda oflayn ishlash uchun ma'lumotlar nusxasi saqlanadi. Hisobdan chiqilganda nusxa o'chiriladi; internetsiz bajarilgan va hali yuborilmagan amallar esa yuborilguncha qurilmada qoladi.",
        "Cookie: faqat kirishni yangilash uchun bitta himoyalangan (httpOnly) cookie ishlatiladi; reklama yoki kuzatuv cookie'lari yo'q.",
        "Android ilova ma'lumotlari Google zaxira nusxasiga va yangi telefonga ko'chirishga tushmaydi.",
      ],
    },
    {
      id: 'retention',
      title: 'Qancha muddat saqlaymiz',
      items: [
        "Hisob va klub ma'lumotlari — hisob faol ekan yoki o'chirish so'ralguncha.",
        "Kirish seanslari — muddati tugagach 7 kun ichida o'chiriladi.",
        "Xavfsizlik jurnali — xavfsizlik va nizolarni hal qilish uchun saqlanadi; klubga tegishli yozuvlar klub hisobi bilan birga o'chiriladi.",
        "Bepul sinov tarixi (telefon raqami va Telegram identifikatori) — bepul sinov qayta berilmasligi uchun klub o'chirilgandan keyin ham saqlanadi.",
        "To'langan obuna fakturalari va shartnomalar (klub nomi, tarif, summa, sana) — moliyaviy hisob uchun klub o'chirilgandan keyin ham saqlanadi.",
        "Saytdagi arizalar — so'rovingizga ko'ra o'chiriladi; ilovadagi fikr-mulohazalar klub hisobi bilan birga o'chiriladi.",
      ],
    },
    {
      id: 'deletion',
      title: "Hisobni o'chirish",
      paragraphs: [
        `Klub egasi klub hisobini va unga tegishli ma'lumotlarni o'chirishni so'rashi mumkin. Tartibi, nimalar o'chirilishi va nimalar saqlanishi — [Hisobni o'chirish](${ACCOUNT_DELETION_PATH}) sahifasida. Ilova ichida: **Profil → «Hisobni o'chirish»**.`,
      ],
    },
    {
      id: 'rights',
      title: 'Huquqlaringiz',
      paragraphs: [
        "Qanday ma'lumotlaringiz saqlanayotganini bilish, noto'g'ri ma'lumotni tuzatish va o'chirishni so'rash huquqiga egasiz. Ko'p ma'lumotni ilovaning o'zida tuzatish mumkin (profil, klub sozlamalari, mijozlar). Boshqa so'rovlar uchun bizga yozing — 30 kun ichida javob beramiz.",
      ],
    },
    {
      id: 'customers',
      title: "Klub mijozlarining ma'lumotlari",
      paragraphs: [
        "Klub o'z mijozlarining ismi va telefon raqamini kiritsa, bu ma'lumotlar uchun klub javobgar: u mijozning roziligini olishi yoki boshqa qonuniy asosga ega bo'lishi kerak. Mijoz o'z ma'lumotlarini o'chirish uchun avvalo klubga murojaat qiladi — klub uni mijozlar ro'yxatidan o'chira oladi.",
      ],
    },
    {
      id: 'children',
      title: 'Bolalar',
      paragraphs: [
        "Xizmat bilyard klublari egalari va xodimlari uchun mo'ljallangan, bolalarga mo'ljallanmagan. Bolalardan ataylab ma'lumot yig'maymiz.",
      ],
    },
    {
      id: 'changes',
      title: "Siyosatdagi o'zgarishlar",
      paragraphs: [
        "Siyosat o'zgarsa, yangi tahriri shu sahifada e'lon qilinadi va «Oxirgi yangilanish» sanasi o'zgaradi.",
      ],
    },
    { id: 'contact', title: 'Aloqa', items: contactItems('uz') },
  ],
};

const privacyRu: LegalDoc = {
  title: 'Политика конфиденциальности',
  description: 'Какие данные собирает Billiard Club, зачем использует, кому передаёт и как защищает.',
  intro: [
    'Billiard Club — сервис для управления бильярдными клубами: веб-приложение billiardclub.uz, программа для Windows и приложение для Android (далее — «сервис», «мы»). Эта политика объясняет, какие данные собираются при использовании сервиса, зачем они используются, кому передаются и как защищаются.',
    'Пользуясь сервисом, вы соглашаетесь с этой политикой. Если у вас есть вопросы, напишите нам по адресам из раздела «Контакты».',
  ],
  sections: [
    {
      id: 'collect',
      title: 'Какие данные мы собираем',
      items: [
        '**Регистрация владельца клуба:** название клуба, имя владельца, адрес клуба, логин и пароль. Номер телефона подтверждается через Telegram-бот: вы отправляете боту свой контакт, и мы получаем номер телефона и идентификатор пользователя Telegram.',
        '**Учётные записи сотрудников:** имя, логин, пароль и роль (владелец, кассир, оператор). Их создаёт владелец клуба; телефон и email не запрашиваются.',
        '**Рабочие данные клуба:** настройки клуба (название, телефон, адрес, логотип), столы, игровые сеансы, заказы и товары, платежи (способ и сумма), долги, расходы, кассовые смены, брони. Если клуб ведёт список клиентов — имя клиента, номер телефона и заметки. Эти данные вводит сам клуб, и они принадлежат клубу.',
        '**Данные безопасности:** при входе, выходе, смене пароля и других важных действиях — IP-адрес, тип браузера или устройства (user-agent) и время; активные сеансы входа. Если подключён мост управления светом столов — его адрес в локальной сети.',
        '**Обращения:** имя, телефон, название клуба и сообщение из формы заявки на сайте (вместе с IP-адресом и user-agent), отзывы в приложении и приложенные к ним изображения.',
        '**Оплата подписки:** тариф, сумма, скидка, дата и название способа оплаты. Оплата проходит вне сервиса и подтверждается вручную — данные банковских карт мы не собираем и не храним.',
      ],
      after: [
        'Мы не собираем геолокацию, контакты с устройства, фотографии (кроме изображений, которые вы прикладываете сами) и рекламный идентификатор. В сервисе нет рекламы, аналитики и инструментов отслеживания.',
      ],
    },
    {
      id: 'use',
      title: 'Зачем мы используем данные',
      items: [
        'Работа сервиса: учёт времени столов и расчёты, заказы, долги, отчёты, работа без интернета (офлайн).',
        'Вход и безопасность: выявление несанкционированного доступа и злоупотреблений, управление сеансами входа.',
        'Предоставление бесплатного пробного периода только один раз на клуб и номер телефона.',
        'Учёт подписки и платежей.',
        'Уведомления: отчёты и предупреждения через Telegram-бот, который подключил владелец клуба.',
        'Ответы на обращения и поддержка.',
      ],
      after: ['Мы не продаём данные, не сдаём их в аренду и не используем для рекламы.'],
    },
    {
      id: 'share',
      title: 'Кому мы передаём данные',
      items: [
        '**Telegram:** для подтверждения номера телефона; отчёты и уведомления владельцу через подключённый им бот (могут содержать выручку, состояние столов, имена сотрудников и клиентов); администрации сервиса — уведомления о новых регистрациях (название клуба, имя владельца, телефон, адрес, логин), заявках и запросах на подписку. Telegram обрабатывает эти данные по своей политике конфиденциальности.',
        '**Tuya (свет столов):** если настроено управление светом, мост на компьютере клуба подключается к устройствам с собственными ключами Tuya клуба; персональные данные при этом не передаются.',
        '**По требованию закона:** уполномоченным государственным органам в случаях, предусмотренных законодательством.',
      ],
      after: ['Другим третьим лицам мы данные не передаём.'],
    },
    {
      id: 'security',
      title: 'Хранение и защита',
      items: [
        'Данные хранятся на сервере сервиса; связь между устройством и сервером шифруется (HTTPS).',
        'Пароли и токены входа не хранятся в исходном виде — только в виде одностороннего хеша.',
        'Каждый пользователь видит только данные своего клуба в пределах, разрешённых его роли.',
        'На устройстве хранятся токен входа, настройки языка и темы и копия данных для работы офлайн. При выходе из аккаунта копия удаляется; действия, выполненные без интернета и ещё не отправленные, остаются на устройстве до отправки.',
        'Cookie: используется только один защищённый (httpOnly) cookie для продления входа; рекламных и отслеживающих cookie нет.',
        'Данные Android-приложения не попадают в резервные копии Google и не переносятся на новый телефон.',
      ],
    },
    {
      id: 'retention',
      title: 'Сроки хранения',
      items: [
        'Данные аккаунта и клуба — пока аккаунт активен или до запроса на удаление.',
        'Сеансы входа — удаляются в течение 7 дней после истечения.',
        'Журнал безопасности — хранится для безопасности и разрешения споров; записи клуба удаляются вместе с аккаунтом клуба.',
        'История пробного периода (номер телефона и идентификатор Telegram) — хранится и после удаления клуба, чтобы бесплатный период не предоставлялся повторно.',
        'Оплаченные счета и договоры подписки (название клуба, тариф, сумма, дата) — хранятся и после удаления клуба для финансового учёта.',
        'Заявки с сайта — удаляются по вашему запросу; отзывы в приложении — вместе с аккаунтом клуба.',
      ],
    },
    {
      id: 'deletion',
      title: 'Удаление аккаунта',
      paragraphs: [
        `Владелец клуба может запросить удаление аккаунта клуба и связанных с ним данных. Порядок, что удаляется и что сохраняется — на странице [Удаление аккаунта](${ACCOUNT_DELETION_PATH}). В приложении: **Профиль → «Удаление аккаунта»**.`,
      ],
    },
    {
      id: 'rights',
      title: 'Ваши права',
      paragraphs: [
        'Вы вправе узнать, какие ваши данные хранятся, исправить неверные данные и запросить их удаление. Многое можно исправить в самом приложении (профиль, настройки клуба, клиенты). По остальным вопросам напишите нам — мы ответим в течение 30 дней.',
      ],
    },
    {
      id: 'customers',
      title: 'Данные клиентов клуба',
      paragraphs: [
        'Если клуб вносит имена и номера телефонов своих клиентов, за эти данные отвечает клуб: он должен получить согласие клиента или иметь другое законное основание. Чтобы удалить свои данные, клиент сначала обращается в клуб — клуб может удалить его из списка клиентов.',
      ],
    },
    {
      id: 'children',
      title: 'Дети',
      paragraphs: [
        'Сервис предназначен для владельцев и сотрудников бильярдных клубов и не предназначен для детей. Мы намеренно не собираем данные детей.',
      ],
    },
    {
      id: 'changes',
      title: 'Изменения политики',
      paragraphs: [
        'При изменении политики новая редакция публикуется на этой странице, а дата «Последнее обновление» меняется.',
      ],
    },
    { id: 'contact', title: 'Контакты', items: contactItems('ru') },
  ],
};

/* ------------------------------------------------------ Hisobni o'chirish */

const deletionUz: LegalDoc = {
  title: "Hisobni va ma'lumotlarni o'chirish",
  description:
    "Billiard Club hisobini va unga tegishli ma'lumotlarni o'chirish tartibi: nimalar o'chiriladi va nimalar saqlanadi.",
  intro: [
    "Bu sahifa Billiard Club xizmati (billiardclub.uz veb-ilovasi, Windows dasturi va Android'dagi «Billiard Club» ilovasi) hisobini va unga tegishli ma'lumotlarni o'chirishni qanday so'rash mumkinligini tushuntiradi.",
  ],
  sections: [
    {
      id: 'how',
      title: "So'rovni qanday yuborish kerak",
      steps: [
        `Bizga email (${EMAIL}) yoki Telegram (${TELEGRAM}) orqali «Hisobni o'chirish» deb yozing. Pastdagi tugmalar tayyor xabar shablonini ochadi.`,
        "Xabarda klub nomi, login (foydalanuvchi nomi) va ro'yxatdan o'tishda tasdiqlangan telefon raqamini ko'rsating.",
        "So'rov hisob egasidan kelganini tekshiramiz: kerak bo'lsa, ro'yxatdagi telefon raqami yoki Telegram orqali tasdiqlashni so'raymiz.",
        "Tasdiqlangandan keyin 30 kun ichida hisob o'chiriladi va bu haqda sizga xabar beramiz. O'chirishni qaytarib bo'lmaydi.",
      ],
      after: ["Ilova ichida: **Profil → «Hisobni o'chirish»** — shu sahifa ochiladi."],
    },
    {
      id: 'who',
      title: "Kim so'rashi mumkin",
      items: [
        "**Klub egasi (admin)** — butun klub hisobini va uning barcha ma'lumotlarini o'chirishni.",
        "**Xodim** — o'z hisobini o'chirish uchun klub egasiga murojaat qiladi: egasi uni «Xodimlar» bo'limida darhol faolsizlantiradi, to'liq o'chirishni esa bizdan so'raydi.",
      ],
    },
    {
      id: 'deleted',
      title: "Nimalar o'chiriladi",
      items: [
        'klub profili va sozlamalari (nom, telefon, manzil, logotip);',
        "barcha foydalanuvchi hisoblari (egasi va xodimlar) va ularning kirish seanslari;",
        "stollar, o'yin seanslari, buyurtmalar, mahsulotlar, to'lovlar, qarzlar, xarajatlar, kassa smenalari va bronlar;",
        "mijozlar ro'yxati (ism, telefon raqami, izohlar);",
        'fikr-mulohazalar va ularga biriktirilgan rasmlar, bildirishnomalar;',
        "Telegram bot ulanishlari va chiroq boshqaruvi (ko'prik) ma'lumotlari;",
        'klubga tegishli xavfsizlik jurnali yozuvlari.',
      ],
    },
    {
      id: 'kept',
      title: 'Nimalar saqlanadi va qancha muddat',
      items: [
        "**To'langan obuna fakturalari va shartnomalar** — moliyaviy hisob uchun muddatsiz saqlanadi; ularda klub nomi, tarif, summa va sana qoladi. To'lanmagan so'rovlar o'chiriladi.",
        '**Bepul sinov tarixi** — tasdiqlangan telefon raqami va Telegram identifikatori: bepul sinov muddati qayta berilmasligi uchun muddatsiz saqlanadi.',
        "**Klubga bog'lanmagan xavfsizlik yozuvlari** (masalan, noto'g'ri kirish urinishlari: IP manzil, user-agent, kiritilgan login) — xavfsizlik maqsadida saqlanadi.",
        "**Saytdagi ariza shakli orqali yuborilgan ariza** alohida saqlanadi — uni ham o'chirishni xohlasangiz, so'rovda ko'rsating.",
      ],
    },
    {
      id: 'partial',
      title: "Hisobni o'chirmasdan ayrim ma'lumotlarni o'chirish",
      items: [
        "Klub egasi ilovaning o'zida mijozni ro'yxatdan o'chirishi (ochiq qarzi bo'lmasa) va xodim hisobini faolsizlantirishi mumkin.",
        "Boshqa ma'lumotlarni o'chirish uchun yuqoridagi tartibda so'rov yuboring.",
      ],
    },
    { id: 'contact', title: 'Aloqa', items: contactItems('uz') },
  ],
};

const deletionRu: LegalDoc = {
  title: 'Удаление аккаунта и данных',
  description: 'Как удалить аккаунт Billiard Club и связанные с ним данные: что удаляется и что сохраняется.',
  intro: [
    'Эта страница объясняет, как запросить удаление аккаунта сервиса Billiard Club (веб-приложение billiardclub.uz, программа для Windows и Android-приложение «Billiard Club») и связанных с ним данных.',
  ],
  sections: [
    {
      id: 'how',
      title: 'Как отправить запрос',
      steps: [
        `Напишите нам на email (${EMAIL}) или в Telegram (${TELEGRAM}) с темой «Удаление аккаунта». Кнопки ниже открывают готовый шаблон сообщения.`,
        'Укажите название клуба, логин (имя пользователя) и номер телефона, подтверждённый при регистрации.',
        'Мы проверим, что запрос отправил владелец аккаунта: при необходимости попросим подтверждение через номер телефона или Telegram из регистрации.',
        'После подтверждения аккаунт будет удалён в течение 30 дней, и мы сообщим вам об этом. Удаление необратимо.',
      ],
      after: ['В приложении: **Профиль → «Удаление аккаунта»** — откроется эта страница.'],
    },
    {
      id: 'who',
      title: 'Кто может отправить запрос',
      items: [
        '**Владелец клуба (админ)** — на удаление всего аккаунта клуба и всех его данных.',
        '**Сотрудник** — для удаления своей учётной записи обращается к владельцу клуба: владелец сразу отключает её в разделе «Сотрудники», а полное удаление запрашивает у нас.',
      ],
    },
    {
      id: 'deleted',
      title: 'Что удаляется',
      items: [
        'профиль и настройки клуба (название, телефон, адрес, логотип);',
        'все учётные записи (владелец и сотрудники) и их сеансы входа;',
        'столы, игровые сеансы, заказы, товары, платежи, долги, расходы, кассовые смены и брони;',
        'список клиентов (имя, номер телефона, заметки);',
        'отзывы и приложенные к ним изображения, уведомления;',
        'подключения Telegram-бота и данные управления светом (мост);',
        'записи журнала безопасности, относящиеся к клубу.',
      ],
    },
    {
      id: 'kept',
      title: 'Что сохраняется и как долго',
      items: [
        '**Оплаченные счета и договоры подписки** — бессрочно, для финансового учёта; в них остаются название клуба, тариф, сумма и дата. Неоплаченные запросы удаляются.',
        '**История пробного периода** — подтверждённый номер телефона и идентификатор Telegram: хранится бессрочно, чтобы бесплатный период не предоставлялся повторно.',
        '**Записи безопасности, не привязанные к клубу** (например, неудачные попытки входа: IP-адрес, user-agent, введённый логин), — хранятся в целях безопасности.',
        '**Заявка из формы на сайте** хранится отдельно — если хотите удалить и её, укажите это в запросе.',
      ],
    },
    {
      id: 'partial',
      title: 'Удаление части данных без удаления аккаунта',
      items: [
        'Владелец клуба может сам в приложении удалить клиента из списка (если у него нет открытого долга) и отключить учётную запись сотрудника.',
        'Чтобы удалить другие данные, отправьте запрос в порядке, описанном выше.',
      ],
    },
    { id: 'contact', title: 'Контакты', items: contactItems('ru') },
  ],
};

export const LEGAL_DOCS: Record<LegalDocKey, Record<LegalLang, LegalDoc>> = {
  privacy: { uz: privacyUz, ru: privacyRu },
  deletion: { uz: deletionUz, ru: deletionRu },
};
