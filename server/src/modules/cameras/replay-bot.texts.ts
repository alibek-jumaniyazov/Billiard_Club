import {
  type BotLang,
  esc,
  formatDuration,
  formatLocalTime,
  formatMoney,
} from '../owner-telegram/owner-telegram.format';
import { formatReplayCode } from './replay-code';
import type { VideoSummaryState } from './cameras.service';

/**
 * O'yin videosi botining matnlari — SOF funksiyalar (testlanadi).
 * Telegram HTML rejimi: dinamik matn faqat `esc()` orqali qo'yiladi.
 */

export type { BotLang };

export const REPLAY_TEXTS = {
  uz: {
    welcome:
      "🎱 <b>O'yin videosi</b>\n\n" +
      "O'yiningizni qayta ko'rish uchun chekdagi <b>kodni</b> yuboring.\n" +
      'Masalan: <code>K7M2-Q9XP</code>\n\n' +
      "📷 Chekdagi QR kodni telefon kamerasi bilan skanerlasangiz, kod o'zi yuboriladi.",
    askCode: "Chekdagi 8 belgili kodni yuboring.\nMasalan: <code>K7M2-Q9XP</code>",
    help:
      '❓ <b>Qanday ishlaydi</b>\n\n' +
      "1️⃣ O'yin boshlanganda stol kamerasi yozishni boshlaydi.\n" +
      "2️⃣ O'yin tugagach chekda kod va QR chiqadi.\n" +
      "3️⃣ Kodni shu yerga yuboring — bot o'yin ma'lumotlari va videoni yuboradi.\n\n" +
      "🔒 Video faqat kodni bilganlarga beriladi va cheklangan muddat saqlanadi. Kodni begonalarga bermang.",
    badFormat: "Kod 8 belgidan iborat bo'ladi, masalan: <code>K7M2-Q9XP</code>. Chekdagi kodni tekshirib qayta yuboring.",
    notFound: '❌ Bunday kod topilmadi. Chekdagi kodni tekshirib, qayta yuboring.',
    blocked: (minutes: number) => `⛔ Juda ko'p noto'g'ri urinish. ${minutes} daqiqadan keyin qayta urinib ko'ring.`,
    expired: "⌛ Bu o'yin videosining saqlash muddati tugagan.",
    lost: "📭 Bu o'yin videosi klub kompyuterida saqlanib qolmagan, shuning uchun uni yuborib bo'lmaydi.",
    unavailable: "📭 Bu o'yin uchun video yozib olinmagan (masalan, stol kamerasi ulanmagan yoki o'chiq bo'lgan).",
    live: "⏺ O'yin hali davom etmoqda. Video o'yin tugagach tayyorlanadi — tayyor bo'lishi bilan shu yerga yuboraman.",
    processing: "⏳ Video tayyorlanmoqda. Tayyor bo'lishi bilan shu yerga yuboraman.",
    preparing: (label: string) => `⏳ ${label} tayyorlanmoqda… Odatda 1–3 daqiqa, tayyor bo'lishi bilan yuboraman.`,
    agentOffline: "ℹ️ Klub kompyuteri hozir oflayn — u yoqilishi bilan video yuboriladi.",
    pickPart: '🎬 Qaysi qismni yuboray? Vaqt bo\'yicha tanlang:',
    sendAll: '📥 Hammasini yuborish',
    sendingAll: (count: number) => `📥 ${count} ta qism yuborilmoqda…`,
    failed: "⚠️ Videoni yuborib bo'lmadi. Birozdan keyin kodni qayta yuboring.",
    timedOut: "⌛ Video hozircha tayyor bo'lmadi (klub kompyuteri oflayn). Kodni keyinroq qayta yuboring.",
    tooMany: "⏳ Navbatda so'rovlar ko'p. Avvalgilari yetib kelgach qayta urinib ko'ring.",
    language: 'Tilni tanlang / Выберите язык:',
    languageSet: "✅ Til: O'zbekcha",
    menuGet: '🎬 Videoni olish',
    menuHelp: '❓ Yordam',
    menuLang: '🌐 Til / Язык',
    table: 'Stol',
    part: (n: number) => `${n}-qism`,
    partsCount: (n: number) => `${n} ta qism`,
    partOf: (n: number, total: number) => `${n}/${total}-qism`,
    ready: '✅ <b>Video tayyor!</b>',
    cardTitle: "O'yin",
    cardTable: 'Stol',
    cardTime: 'Vaqt',
    cardDuration: 'Davomiyligi',
    cardAmount: 'Jami',
    cardCode: 'Kod',
    cardVideo: (parts: number, duration: string) => `Video: ${parts} qism · ${duration}`,
    cardLive: "davom etmoqda",
  },
  ru: {
    welcome:
      '🎱 <b>Видео игры</b>\n\n' +
      'Чтобы пересмотреть свою игру, отправьте <b>код</b> с чека.\n' +
      'Например: <code>K7M2-Q9XP</code>\n\n' +
      '📷 Отсканируйте QR-код с чека камерой телефона — код отправится сам.',
    askCode: 'Отправьте 8-значный код с чека.\nНапример: <code>K7M2-Q9XP</code>',
    help:
      '❓ <b>Как это работает</b>\n\n' +
      '1️⃣ Когда игра начинается, камера стола включает запись.\n' +
      '2️⃣ После игры на чеке печатаются код и QR.\n' +
      '3️⃣ Отправьте код сюда — бот пришлёт данные игры и видео.\n\n' +
      '🔒 Видео выдаётся только по коду и хранится ограниченное время. Не передавайте код посторонним.',
    badFormat: 'Код состоит из 8 символов, например: <code>K7M2-Q9XP</code>. Проверьте код на чеке и отправьте снова.',
    notFound: '❌ Такой код не найден. Проверьте код на чеке и отправьте снова.',
    blocked: (minutes: number) => `⛔ Слишком много неверных попыток. Попробуйте через ${minutes} мин.`,
    expired: '⌛ Срок хранения видео этой игры истёк.',
    lost: '📭 Видео этой игры не сохранилось на компьютере клуба, поэтому отправить его нельзя.',
    unavailable: '📭 Для этой игры видео не записано (например, камера стола не была подключена или была выключена).',
    live: '⏺ Игра ещё идёт. Видео подготовится после окончания игры — пришлю сюда, как только будет готово.',
    processing: '⏳ Видео готовится. Пришлю сюда, как только будет готово.',
    preparing: (label: string) => `⏳ ${label} готовится… Обычно 1–3 минуты, пришлю, как только будет готово.`,
    agentOffline: 'ℹ️ Компьютер клуба сейчас офлайн — видео придёт, как только он включится.',
    pickPart: '🎬 Какую часть отправить? Выберите по времени:',
    sendAll: '📥 Отправить всё',
    sendingAll: (count: number) => `📥 Отправляю частей: ${count}…`,
    failed: '⚠️ Не удалось отправить видео. Отправьте код ещё раз чуть позже.',
    timedOut: '⌛ Видео пока не готово (компьютер клуба офлайн). Отправьте код позже.',
    tooMany: '⏳ Слишком много запросов в очереди. Попробуйте, когда придут предыдущие.',
    language: 'Tilni tanlang / Выберите язык:',
    languageSet: '✅ Язык: Русский',
    menuGet: '🎬 Получить видео',
    menuHelp: '❓ Помощь',
    menuLang: '🌐 Til / Язык',
    table: 'Стол',
    part: (n: number) => `Часть ${n}`,
    partsCount: (n: number) => `Частей: ${n}`,
    partOf: (n: number, total: number) => `Часть ${n}/${total}`,
    ready: '✅ <b>Видео готово!</b>',
    cardTitle: 'Игра',
    cardTable: 'Стол',
    cardTime: 'Время',
    cardDuration: 'Длительность',
    cardAmount: 'Итого',
    cardCode: 'Код',
    cardVideo: (parts: number, duration: string) => `Видео: ${parts} ч. · ${duration}`,
    cardLive: 'идёт',
  },
} as const;

export const replayTexts = (lang: BotLang) => REPLAY_TEXTS[lang] ?? REPLAY_TEXTS.uz;

/** Menyu tugmalari (ikkala tilda ham taniladi) */
export function menuAction(text: string): 'get' | 'help' | 'lang' | null {
  for (const lang of ['uz', 'ru'] as const) {
    const t = REPLAY_TEXTS[lang];
    if (text === t.menuGet) return 'get';
    if (text === t.menuHelp) return 'help';
    if (text === t.menuLang) return 'lang';
  }
  return null;
}

export const mainKeyboard = (lang: BotLang) => {
  const t = replayTexts(lang);
  return {
    keyboard: [[{ text: t.menuGet }], [{ text: t.menuHelp }, { text: t.menuLang }]],
    resize_keyboard: true,
    is_persistent: true,
  };
};

/** Mintaqadagi sana: "22.12.2026" */
export const formatLocalDate = (tz: string, at: Date): string => {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('day')}.${get('month')}.${get('year')}`;
};

export interface ReplayCardData {
  clubName: string;
  timezone: string;
  currencySymbol: string;
  code: string;
  tables: string[];
  startedAt: Date;
  endedAt: Date | null;
  /** Hisoblangan o'yin vaqti (pauzalarsiz), sekund */
  durationSeconds: number | null;
  /** Faqat tugagan o'yin uchun */
  totalAmount: number | null;
  state: VideoSummaryState;
  partsTotal: number;
  videoSeconds: number;
}

/** O'yin kartochkasi — kod yuborilganda birinchi xabar */
export function renderCard(lang: BotLang, d: ReplayCardData): string {
  const t = replayTexts(lang);
  const tz = d.timezone || 'Asia/Tashkent';
  const time = `${formatLocalTime(tz, d.startedAt)}–${d.endedAt ? formatLocalTime(tz, d.endedAt) : `… (${t.cardLive})`}`;
  const lines = [
    `🎱 <b>${esc(d.clubName)}</b>`,
    `🎯 ${t.cardTable}: <b>${esc(d.tables.join(' → ') || '—')}</b>`,
    `📅 ${formatLocalDate(tz, d.startedAt)} · ${time}`,
  ];
  if (d.durationSeconds != null && d.endedAt) lines.push(`⏱ ${t.cardDuration}: ${formatDuration(d.durationSeconds, lang)}`);
  if (d.totalAmount != null && d.totalAmount > 0) lines.push(`💳 ${t.cardAmount}: <b>${formatMoney(d.totalAmount, d.currencySymbol)}</b>`);
  lines.push(`🔑 ${t.cardCode}: <code>${esc(formatReplayCode(d.code))}</code>`);
  if (d.state === 'ready' && d.partsTotal > 0) {
    lines.push(`🎬 ${t.cardVideo(d.partsTotal, formatDuration(d.videoSeconds, lang))}`);
  }
  return lines.join('\n');
}

export interface PartRef {
  clipId: number;
  part: number;
  /** Butun video bo'yicha tartib raqami (1 dan) */
  index: number;
  total: number;
  tableName: string | null;
  from: Date;
  to: Date;
}

/** Tugma matni: "▶️ 1-qism · 18:05–18:27" (bir nechta stol bo'lsa stol nomi bilan) */
export function partButton(lang: BotLang, tz: string, ref: PartRef, multiTable: boolean): string {
  const t = replayTexts(lang);
  const range = `${formatLocalTime(tz, ref.from)}–${formatLocalTime(tz, ref.to)}`;
  const prefix = multiTable && ref.tableName ? `${ref.tableName} · ` : '';
  return `▶️ ${prefix}${t.part(ref.index)} · ${range}`.slice(0, 64);
}

/** Video izohi */
export function partCaption(lang: BotLang, clubName: string, tz: string, code: string, ref: PartRef): string {
  const t = replayTexts(lang);
  const range = `${formatLocalTime(tz, ref.from)}–${formatLocalTime(tz, ref.to)}`;
  const table = ref.tableName ? ` · ${esc(ref.tableName)}` : '';
  return [
    `🎱 <b>${esc(clubName)}</b>${table}`,
    `🎬 ${t.partOf(ref.index, ref.total)} · ${range}`,
    `🔑 <code>${esc(formatReplayCode(code))}</code>`,
  ].join('\n');
}

/** Tugma ma'lumoti (64 baytgacha): p:KOD:bo'lak:qism / a:KOD / l:uz */
export const partCallback = (code: string, clipId: number, part: number) => `p:${code}:${clipId}:${part}`;
export const allCallback = (code: string) => `a:${code}`;

export type ParsedCallback =
  | { kind: 'part'; code: string; clipId: number; part: number }
  | { kind: 'all'; code: string }
  | { kind: 'lang'; lang: BotLang }
  | null;

export function parseCallback(data: unknown): ParsedCallback {
  if (typeof data !== 'string' || data.length > 64) return null;
  let m = /^p:([0-9A-HJKMNP-TV-Z]{8}):(\d{1,10}):(\d{1,3})$/.exec(data);
  if (m) return { kind: 'part', code: m[1], clipId: Number(m[2]), part: Number(m[3]) };
  m = /^a:([0-9A-HJKMNP-TV-Z]{8})$/.exec(data);
  if (m) return { kind: 'all', code: m[1] };
  m = /^l:(uz|ru)$/.exec(data);
  if (m) return { kind: 'lang', lang: m[1] as BotLang };
  return null;
}
