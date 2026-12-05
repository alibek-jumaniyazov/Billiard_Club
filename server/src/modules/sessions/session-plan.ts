/**
 * O'YIN VAQTI CHEKLOVI TUGASHI — "30 daqiqaga" (belgilangan vaqt) yoki "50 000 so'mga"
 * (summa limiti) boshlangan o'yin AYNAN qachon avtomatik to'xtaydi.
 *
 * Cheklov tugagan ONDA o'yin to'xtaydi:
 *  - stol hisobi shu millisekundda muzlaydi — keyingi vaqt hisoblanmaydi;
 *  - stol chirog'i o'chadi;
 *  - stol kassada "to'lanmagan — hisob-kitob qiling" holatida turadi (sessiya pauzaga
 *    o'xshab to'xtaydi: pausedAt = expiredAt).
 * Kassir uzaytirsa (+30 daqiqa, limitni oshirsa yoki cheklovni olib tashlasa) o'yin
 * o'sha paytdan davom etadi — oradagi kutish hisoblanmaydi.
 *
 * Bu fayl SOF funksiyalar (Nest/TypeORM bog'liqligi yo'q): servis, fon tekshiruvi va
 * testlar bitta formulani ishlatadi.
 *
 * LOCKSTEP: klientdagi nusxa — client/src/utils/session.ts: computePlanEndMs.
 * Birini o'zgartirsangiz ikkinchisini ham o'zgartiring.
 */

/** Hisob uchun zarur segment ko'rinishi (SessionSegment entity ham mos) */
export interface PlanSegmentLike {
  pricePerHour: number;
  startedAt: Date | string;
  endedAt: Date | string | null;
  pausedMs: number;
}

/** Hisob uchun zarur sessiya ko'rinishi (Session entity ham mos) */
export interface PlanSessionLike {
  startTime: Date | string;
  totalPausedMs: number;
  pricePerHour: number | null;
  plannedMinutes: number | null;
  limitAmount: number | null;
}

const toMs = (value: Date | string): number =>
  value instanceof Date ? value.getTime() : Date.parse(value);

/** Serverdagi round2 bilan bir xil (sessions.service.ts) */
const round2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * FAOL o'yinning cheklovi tugaydigan payt (epoch ms, butun son). null — cheklov yo'q
 * yoki unga hech qachon yetilmaydi (narxi 0 bo'lgan stoldagi summa limiti).
 *
 * Faqat FAOL o'yin uchun ma'noli: pauzada tugash payti har lahzada siljiydi —
 * davom ettirilganda qayta hisoblanadi.
 *
 *  - Belgilangan vaqt: boshlanish + jami pauza + daqiqalar.
 *  - Summa limiti: oldingi stollarda (yopiq segmentlar) yig'ilgan summa limitdan
 *    ayiriladi, qolgan pul JORIY stol (ochiq segment) narxida vaqtga aylanadi.
 *    Yopiq segmentlardan qolgan to'liqmas soniya ochiq segment hisobiga o'tadi
 *    (kumulyativ yaxlitlash — billSegments bilan bir xil), shuning uchun to'xtash
 *    payti chekdagi summa limitga yetgan soniyaga to'g'ri keladi. Millisekund PASTGA
 *    yaxlitlanadi — chekdagi stol summasi limitdan oshmaydi.
 *
 * @param segments  sessiya segmentlari (startedAt, id bo'yicha tartiblangan) — faqat
 *                  summa limitida kerak; bo'sh — eski (segmentlarsiz) sessiya
 * @param fallbackPricePerHour  segment ham, muhrlangan narx ham bo'lmaganda stol narxi
 */
export const computePlanEndMs = (
  session: PlanSessionLike,
  segments: readonly PlanSegmentLike[] = [],
  fallbackPricePerHour = 0,
): number | null => {
  const startMs = toMs(session.startTime);
  const totalPausedMs = Number(session.totalPausedMs) || 0;
  if (session.plannedMinutes != null && session.plannedMinutes > 0) {
    return startMs + totalPausedMs + session.plannedMinutes * 60_000;
  }

  const limit = session.limitAmount;
  if (limit == null || !(limit > 0)) return null;

  const openIndex = segments.findIndex((seg) => !seg.endedAt);
  if (openIndex < 0) {
    // Segmentlarsiz (eski) sessiya — bitta muhrlangan narx
    const price = session.pricePerHour ?? fallbackPricePerHour;
    if (!(price > 0)) return null;
    return startMs + totalPausedMs + Math.floor((limit * 3_600_000) / price);
  }

  const open = segments[openIndex];
  const price = Number(open.pricePerHour);
  // Bepul stolda summa limitiga hech qachon yetilmaydi
  if (!(price > 0)) return null;

  // Yopiq segmentlar summasi — chekdagi bilan AYNAN bir xil (kumulyativ soniyalar)
  let cumulativeMs = 0;
  let previousSeconds = 0;
  let closedAmount = 0;
  let closedPausedMs = 0;
  for (let index = 0; index < segments.length; index += 1) {
    if (index === openIndex) continue;
    const seg = segments[index];
    const segPausedMs = Number(seg.pausedMs) || 0;
    const activeMs = Math.max(
      0,
      toMs(seg.endedAt as Date | string) - toMs(seg.startedAt) - segPausedMs,
    );
    cumulativeMs += activeMs;
    const cumulativeSeconds = Math.floor(cumulativeMs / 1000);
    const billedSeconds = Math.max(0, cumulativeSeconds - previousSeconds);
    previousSeconds = cumulativeSeconds;
    closedAmount += round2((Number(seg.pricePerHour) * billedSeconds) / 3600);
    closedPausedMs += segPausedMs;
  }

  // Ochiq segment pauzasi — server invarianti: jami pauza − yopiq segmentlar pauzasi
  const openPausedMs = Math.max(0, totalPausedMs - closedPausedMs);
  const carryMs = cumulativeMs % 1000;
  const neededMs = ((limit - closedAmount) * 3_600_000) / price;
  return toMs(open.startedAt) + openPausedMs - carryMs + Math.floor(neededMs);
};
