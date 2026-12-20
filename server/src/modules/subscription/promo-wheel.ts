import { randomInt } from 'node:crypto';

/**
 * YANGI YIL CHARXPALAGI — sektorlar va (MAXFIY) ehtimollar.
 *
 * Sektorlar ro'yxati klientga yuboriladi (charxpalakda nima yozilganini
 * chizish uchun), og'irliklar esa HECH QACHON — natija faqat serverda,
 * `crypto.randomInt` bilan tanlanadi. Klient faqat "qaysi sektorda to'xtash"
 * ni oladi, shuning uchun brauzerda natijani o'zgartirib bo'lmaydi.
 *
 * Tartib — charxpalakdagi joylashuv (soat mili bo'yicha, tepadan). Kichik va
 * katta yutuqlar aralash turadi: g'ildirak ko'rinishda muvozanatli bo'lsin.
 */
export interface WheelSegment {
  code: string;
  /** Obunaga qo'shiladigan kunlar */
  days: number;
  /** "VIP 1 oy" sektori (ko'rinishi boshqacha) */
  vip?: boolean;
}

export const WHEEL_SEGMENTS: readonly WheelSegment[] = [
  { code: 'days-1', days: 1 },
  { code: 'days-5', days: 5 },
  { code: 'days-2', days: 2 },
  { code: 'vip-30', days: 30, vip: true },
  { code: 'days-3', days: 3 },
  { code: 'days-7', days: 7 },
  { code: 'days-4', days: 4 },
  { code: 'days-6', days: 6 },
] as const;

/**
 * Og'irliklar (jami 100 = foiz). Kun qancha ko'p bo'lsa — shuncha kam tushadi;
 * 7 kun eng kam. "VIP 1 oy" — 0: charxpalakda bor, lekin hech qachon tushmaydi.
 * Bu xarita klientga va API javoblariga CHIQMAYDI.
 */
const PRIZE_WEIGHTS: Readonly<Record<string, number>> = {
  'days-1': 18,
  'days-2': 22,
  'days-3': 20,
  'days-4': 15,
  'days-5': 11,
  'days-6': 8,
  'days-7': 6,
  'vip-30': 0,
};

/** Sektor og'irligi (test va tekshiruv uchun; noma'lum kod — 0) */
export const prizeWeight = (code: string): number => Math.max(0, PRIZE_WEIGHTS[code] ?? 0);

/**
 * Yutuqni tanlash. `rand(max)` — [0, max) oralig'idagi butun son (standart:
 * kriptografik). Og'irligi 0 bo'lgan sektor matematik jihatdan tanlanmaydi.
 */
export const pickPrize = (
  rand: (max: number) => number = (max) => randomInt(max),
): { segment: WheelSegment; index: number } => {
  const total = WHEEL_SEGMENTS.reduce((sum, s) => sum + prizeWeight(s.code), 0);
  let r = rand(total);
  for (let index = 0; index < WHEEL_SEGMENTS.length; index++) {
    const segment = WHEEL_SEGMENTS[index];
    const w = prizeWeight(segment.code);
    if (w <= 0) continue;
    if (r < w) return { segment, index };
    r -= w;
  }
  // Bu yerga yetib bo'lmaydi (rand < total); himoya uchun — eng kichik yutuq
  return { segment: WHEEL_SEGMENTS[0], index: 0 };
};

/**
 * Aksiya mavsumi kaliti: iyuldan dekabrgacha — kelayotgan yil, yanvar-iyun —
 * joriy yil. Masalan 2026-12-20 va 2027-01-05 ikkalasi ham 'new-year-2027':
 * bayram oldidan va keyin bir xil mavsum, keyingi qishda esa yana bir imkon.
 * Toshkent vaqti (UTC+5) bo'yicha.
 */
export const newYearCampaign = (now: Date = new Date()): string => {
  const local = new Date(now.getTime() + 5 * 60 * 60 * 1000);
  const year = local.getUTCFullYear() + (local.getUTCMonth() >= 6 ? 1 : 0);
  return `new-year-${year}`;
};
