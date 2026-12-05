import type { Session, SessionReceipt, SessionStatus } from '../types';
import { normalizeRoundingStep, roundToStep } from './rounding';

/**
 * SESSIYA HISOBI — server (sessions.service.ts) formulasining AYNAN nusxasi.
 *
 * SEKUNDLIK HISOB MODELI (server v2 bilan lockstep):
 *  - activeMs = (now - startTime) - totalPausedMs - joriy tugallanmagan pauza
 *  - billedSeconds = floor(activeMs / 1000)
 *  - amount = round2(pricePerHour * billedSeconds / 3600)
 *  - Segmentli sessiyalar (transfer tarixi): har segment alohida hisoblanadi
 *    va yig'indisi round2 qilinadi — serverdagi billSegments bilan bir xil.
 *  - Segmentlarsiz (legacy) sessiyalar: muhrlangan session.pricePerHour
 *    bo'yicha sekundlik hisob.
 *
 * DRIFT YO'Q: barcha funksiyalar nowMs qabul qiladi — chaqiruvchi
 * clockOffsetMs(serverNow) bilan siljitilgan vaqtni uzatadi, shunda kassa
 * kompyuterining soati noto'g'ri bo'lsa ham ko'rsatilgan summa server
 * hisobiga teng bo'ladi.
 */

/** Serverdagi round2 bilan bir xil: 2 kasr xonagacha yaxlitlash */
export const round2 = (n: number): number => Math.round(n * 100) / 100;

/** Hisob uchun zarur minimal sessiya ko'rinishi (to'liq Session ham mos) */
export interface SessionTiming {
  startTime: string;
  status: SessionStatus;
  pausedAt?: string | null;
  totalPausedMs: number;
  /** Sessiya boshlanganida muhrlangan narx (legacy hisob uchun) */
  pricePerHour?: number | null;
  /**
   * FAOL o'yin cheklovi ("30 daqiqaga", "50 000 so'mga") AYNAN tugaydigan payt.
   * Shu paytdan keyin hisob MUZLAYDI — o'yin avtomatik to'xtagan (timingAt).
   */
  planEndsAt?: string | null;
}

/** Segment hisobi uchun zarur maydonlar (entity yoki receipt bandi mos) */
export interface SegmentLike {
  tableId: number;
  pricePerHour: number;
  startedAt: string;
  endedAt: string | null;
  pausedMs: number;
}

/** Hisoblangan segment bandi — chekda ko'rsatish uchun */
export interface SegmentBillingLine extends SegmentLike {
  billedSeconds: number;
  amount: number;
}

/** serverNow (ISO) dan soat siljishi: shiftedNow = Date.now() + offset */
export const clockOffsetMs = (serverNow: string | null | undefined): number => {
  if (!serverNow) return 0;
  const ms = Date.parse(serverNow);
  return Number.isNaN(ms) ? 0 : ms - Date.now();
};

/**
 * O'YIN CHEKLOVI TUGASHI — hisob uchun ko'rinish.
 *
 * Cheklovi ("30 daqiqaga", "50 000 so'mga") tugagan FAOL o'yin AYNAN tugash
 * paytida to'xtagan hisoblanadi: pauza kabi (`pausedAt = planEndsAt`), ya'ni
 * taymer va summa shu millisekundda muzlaydi. Server ham aynan shunday hisoblaydi
 * (sessions.service.ts: settleTimeUp, receipt) — fon tekshiruvi holatni bazaga
 * 2 soniyagacha kechikib yozsa yoki kassa internetsiz bo'lsa ham kartadagi summa,
 * chek va server yakuni bir so'mga ham farq qilmaydi.
 *
 * Barcha hisob funksiyalari shu ko'rinish bilan ishlaydi — chaqiruvchi alohida
 * hech narsa qilmaydi. Cheklov tugamagan bo'lsa sessiyaning o'zi qaytadi.
 */
export const timingAt = <T extends SessionTiming>(session: T, now: number): T => {
  if (session.status !== 'active' || !session.planEndsAt) return session;
  const endMs = Date.parse(session.planEndsAt);
  if (Number.isNaN(endMs) || endMs > now) return session;
  return { ...session, status: 'paused', pausedAt: session.planEndsAt };
};

/** Vaqti tugagan o'yin holatini aniqlash uchun sessiya ko'rinishi */
export interface TimeUpTiming extends SessionTiming {
  /** O'yin cheklovi tugagani uchun to'xtagan payt (server yozgan) */
  expiredAt?: string | null;
}

/**
 * O'yin cheklovi tugagani uchun TO'XTAGAN payt (ms) yoki null.
 *  - server to'xtatgan: status 'paused' + `expiredAt`;
 *  - tugash payti o'tgan, lekin holat hali yangilanmagan faol o'yin
 *    (fon tekshiruvi kechikishi yoki internetsiz kassa) — `planEndsAt`.
 * Bunday stol "to'lanmagan — hisob-kitob qiling" holatida turadi.
 */
export const sessionTimeUpMs = (session: TimeUpTiming, now: number): number | null => {
  if (session.status === 'paused' && session.expiredAt) {
    const ms = Date.parse(session.expiredAt);
    return Number.isNaN(ms) ? null : ms;
  }
  if (session.status === 'active' && session.planEndsAt) {
    const ms = Date.parse(session.planEndsAt);
    if (!Number.isNaN(ms) && ms <= now) return ms;
  }
  return null;
};

/** Joriy tugallanmagan pauza davomiyligi (ms) — serverdagi currentPauseMs */
const currentPauseMs = (session: SessionTiming, now: number): number =>
  session.status === 'paused' && session.pausedAt
    ? Math.max(0, now - new Date(session.pausedAt).getTime())
    : 0;

/**
 * HISOB PAYTI. Pauzadagi (shu jumladan vaqti tugab to'xtagan) o'yinning hisobi
 * `pausedAt` da muzlagan va undan OLDINGI payt uchun hisoblanmaydi. Server ham
 * aynan shunday: uning soati doim pausedAt dan keyin, oflayn yakun esa pausedAt
 * dan oldinga qo'yilmaydi (sessions.service.ts: end/cancel — floorMs).
 *
 * Kassa server soatini tarmoq kechikishi tufayli biroz ORQADA baholaydi
 * (offsetMs = serverNow - javob qabul qilingan payt). Bu qoidasiz server hozirgina
 * to'xtatgan o'yinda `now` pausedAt dan oldin qolib, muzlagan taymer va summa bir
 * necha soniya kam ko'rinardi ("30 daqiqaga" o'yin: avval 29:59 / 7 496 so'm,
 * keyin 30:00 / 7 500 so'm).
 */
const billingAt = (timing: SessionTiming, now: number): number => {
  if (timing.status !== 'paused' || !timing.pausedAt) return now;
  const pausedMs = new Date(timing.pausedAt).getTime();
  return Number.isNaN(pausedMs) ? now : Math.max(now, pausedMs);
};

/**
 * Sessiyaning o'tgan FAOL vaqti (ms) — pauzalar ayirilgan.
 * Har tikda startTime dan qayta hisoblanadi (yig'ilish drifti yo'q).
 * O'yin cheklovi tugagan bo'lsa — tugash paytida muzlaydi (timingAt);
 * pauzada — pausedAt dagi qiymatda turadi (billingAt).
 */
export const sessionElapsedMs = (session: SessionTiming, now: number = Date.now()): number => {
  const timing = timingAt(session, now);
  const at = billingAt(timing, now);
  const start = new Date(timing.startTime).getTime();
  const elapsed = at - start - (timing.totalPausedMs || 0) - currentPauseMs(timing, at);
  return Math.max(0, elapsed);
};

/** Faol soniyalar — serverdagi durationSeconds bilan bir xil (floor) */
export const sessionDurationSeconds = (session: SessionTiming, now?: number): number =>
  Math.floor(sessionElapsedMs(session, now) / 1000);

/** Sekundlik narx formulasi: round2(pricePerHour * soniyalar / 3600) */
export const secondsAmount = (pricePerHour: number, seconds: number): number =>
  round2((pricePerHour * Math.max(0, seconds)) / 3600);

/**
 * Kesh yaroqliligi: ochiq segment mavjud va sessiyaning joriy stoliga mos
 * bo'lsa — segmentlar yangilangan (transfer bo'lmagan) hisoblanadi.
 */
export const segmentsMatchSession = (
  session: { tableId: number },
  segments: SegmentLike[],
): boolean => {
  const open = segments.find((s) => !s.endedAt);
  return !!open && open.tableId === session.tableId;
};

/**
 * Har segmentning pauzasi va FAOL vaqti (ms) — segment hisobining umumiy qismi
 * (sessionSegmentBilling va sessionLimitLeftMs aynan bir xil qiymatdan chiqadi).
 */
const segmentActiveParts = (
  session: SessionTiming,
  segments: SegmentLike[],
  now: number,
): Array<{ pausedMs: number; activeMs: number }> => {
  // O'yin cheklovi tugagan bo'lsa — hisob tugash paytida muzlaydi; pauzada —
  // pausedAt dagi qiymatda turadi (billingAt). Pauzadagi o'yin pauza boshlanishidan
  // oldin ko'chirilmaydi (server: transferWhilePaused), shu sabab yopiq segmentlar
  // doim `at` dan oldin tugagan
  const timing = timingAt(session, now);
  const at = billingAt(timing, now);
  const closedPausedMs = segments.reduce(
    (sum, seg) => (seg.endedAt ? sum + (seg.pausedMs || 0) : sum),
    0,
  );
  const openPausedMs =
    Math.max(0, (timing.totalPausedMs || 0) - closedPausedMs) + currentPauseMs(timing, at);

  return segments.map((seg) => {
    const endMs = seg.endedAt ? Math.min(new Date(seg.endedAt).getTime(), at) : at;
    const pausedMs = seg.endedAt ? seg.pausedMs || 0 : openPausedMs;
    return { pausedMs, activeMs: Math.max(0, endMs - new Date(seg.startedAt).getTime() - pausedMs) };
  });
};

/**
 * Segmentlar bo'yicha sekundlik hisob — serverdagi billSegments nusxasi.
 *
 * Ochiq segmentning pausedMs qiymati sessiyaning YANGI totalPausedMsidan
 * qayta hisoblanadi (totalPausedMs - yopiq segmentlar yig'indisi): server
 * invarianti bo'yicha pauza segment chegarasidan oshmaydi va resume ikkala
 * qiymatni birga oshiradi, shu tufayli eskirgan segment keshida ham hisob
 * aniq qoladi. Joriy tugallanmagan pauza ham ochiq segmentga qo'shiladi.
 *
 * KUMULYATIV YAXLITLASH (server billSegments bilan lockstep): soniyalar
 * yig'indi millisekunddan chiqariladi, aks holda har transferda bir soniyagacha
 * yo'qolar va chekdagi segment satrlari umumiy davomiylikka teng bo'lmasdi.
 */
export const sessionSegmentBilling = (
  session: SessionTiming,
  segments: SegmentLike[],
  now: number = Date.now(),
): { items: SegmentBillingLine[]; tableAmount: number } => {
  const parts = segmentActiveParts(session, segments, now);

  let cumulativeMs = 0;
  let previousSeconds = 0;
  const items: SegmentBillingLine[] = segments.map((seg, index) => {
    const { pausedMs, activeMs } = parts[index];
    cumulativeMs += activeMs;
    const cumulativeSeconds = Math.floor(cumulativeMs / 1000);
    const billedSeconds = Math.max(0, cumulativeSeconds - previousSeconds);
    previousSeconds = cumulativeSeconds;
    return {
      ...seg,
      pausedMs,
      billedSeconds,
      amount: secondsAmount(seg.pricePerHour, billedSeconds),
    };
  });

  const tableAmount = round2(items.reduce((sum, i) => sum + i.amount, 0));
  return { items, tableAmount };
};

/**
 * Joriy stol summasi — server yakuni bilan BIR XIL:
 *  - segmentlar berilsa: segmentlar bo'yicha (transferlar hisobga olinadi)
 *  - berilmasa: legacy yo'l — muhrlangan session.pricePerHour (yo'q bo'lsa
 *    fallbackPricePerHour) bo'yicha sekundlik hisob
 */
export const sessionTableAmount = (
  session: SessionTiming,
  fallbackPricePerHour: number,
  now: number = Date.now(),
  segments?: SegmentLike[] | null,
): number => {
  if (segments && segments.length > 0) {
    return sessionSegmentBilling(session, segments, now).tableAmount;
  }
  const price = session.pricePerHour ?? fallbackPricePerHour;
  return secondsAmount(price, sessionDurationSeconds(session, now));
};

/**
 * KO'RSATILADIGAN va KASSAGA TUSHADIGAN stol summasi: aniq sekundlik summa
 * o'yinga muhrlangan qadam bilan yaxlitlanadi (Sozlamalar → "Stolda yig'ilgan
 * pulni yaxlitlash"). Qadam 0 bo'lsa — aniq summa, ya'ni avvalgi xatti-harakat.
 * Server end() ham aynan shu formula bilan yozadi.
 *
 * Summa limiti (sessionLimitLeftMs) esa ANIQ summa bo'yicha qoladi: mijoz
 * kelishgan pulning to'liq vaqtini o'ynaydi, yaxlitlash uni qisqartirmaydi.
 */
export const sessionChargeAmount = (
  session: SessionTiming & { roundingStep?: number | null },
  fallbackPricePerHour: number,
  now: number = Date.now(),
  segments?: SegmentLike[] | null,
): number =>
  roundToStep(
    sessionTableAmount(session, fallbackPricePerHour, now, segments),
    normalizeRoundingStep(session.roundingStep),
  );

/** Limit hisobi uchun sessiya ko'rinishi: vaqt maydonlari + summa limiti */
export interface LimitTiming extends SessionTiming {
  limitAmount?: number | null;
}

/**
 * SUMMA LIMITI — limitga yetguncha qolgan FAOL o'yin vaqti (ms).
 *
 *   > 0  — shuncha vaqt qoldi;
 *   <= 0 — limit tugagan; mutlaq qiymati limitdan qancha vaqt o'tganini bildiradi;
 *   null — limit yo'q yoki joriy narx 0 (bepul stolda limitga hech qachon yetilmaydi).
 *
 * Limit PUL bo'yicha: stol summasi (bar kirmaydi) limitga yetgan payt "tugadi".
 * Avvalgi stollarda (yopiq segmentlar) yig'ilgan summa limitdan ayiriladi,
 * qolgan pul esa JORIY narx bo'yicha vaqtga aylanadi — shu sababli boshqa
 * stolga ko'chirilganda qolgan vaqt yangi narxda o'zi qayta hisoblanadi.
 * Pauzada qiymat o'zgarmaydi (faol vaqt to'xtagan).
 *
 * Yopiq segmentlar summasi chekdagi bilan AYNAN bir xil (sessionSegmentBilling);
 * ulardan qolgan to'liqmas soniya (carry) ochiq segmentga o'tadi — hisob ham
 * shunday yuritiladi, shuning uchun "tugadi" payti chekdagi summa limitga
 * yetgan soniyaga to'g'ri keladi.
 */
export const sessionLimitLeftMs = (
  session: LimitTiming,
  fallbackPricePerHour: number,
  now: number = Date.now(),
  segments?: SegmentLike[] | null,
): number | null => {
  const limit = session.limitAmount;
  if (limit == null || !(limit > 0)) return null;

  const openIndex = segments ? segments.findIndex((seg) => !seg.endedAt) : -1;
  if (segments && openIndex >= 0) {
    const price = segments[openIndex].pricePerHour;
    if (!(price > 0)) return null;
    const parts = segmentActiveParts(session, segments, now);
    const { items } = sessionSegmentBilling(session, segments, now);
    let closedAmount = 0;
    let closedMs = 0;
    segments.forEach((_, index) => {
      if (index === openIndex) return;
      closedAmount += items[index].amount;
      closedMs += parts[index].activeMs;
    });
    const neededMs = ((limit - closedAmount) * 3_600_000) / price;
    return neededMs - (closedMs % 1000) - parts[openIndex].activeMs;
  }

  // Segmentlar hali yuklanmagan yoki eski (segmentlarsiz) sessiya — bitta narx
  const price = session.pricePerHour ?? fallbackPricePerHour;
  if (!(price > 0)) return null;
  return (limit * 3_600_000) / price - sessionElapsedMs(session, now);
};

/** O'yin cheklovi tugash paytini hisoblash uchun sessiya ko'rinishi */
export interface PlanTiming {
  startTime: string;
  totalPausedMs: number;
  pricePerHour?: number | null;
  plannedMinutes?: number | null;
  limitAmount?: number | null;
}

/**
 * FAOL o'yin cheklovi AYNAN tugaydigan payt (epoch ms, butun son) yoki null
 * (cheklov yo'q yoki bepul stoldagi summa limiti — unga hech qachon yetilmaydi).
 *
 * LOCKSTEP: serverdagi computePlanEndMs ning AYNAN nusxasi
 * (server/src/modules/sessions/session-plan.ts). Server tugash paytini o'zi
 * hisoblab sessiyaga yozadi (`planEndsAt`) — kassa shu qiymatni ishlatadi.
 * Bu nusxa faqat internetsiz bajarilgan amallardan keyin kerak (offline/overlay.ts):
 * oflayn boshlangan, davom ettirilgan, uzaytirilgan yoki ko'chirilgan o'yin.
 *
 *  - Belgilangan vaqt: boshlanish + jami pauza + daqiqalar.
 *  - Summa limiti: oldingi stollar (yopiq segmentlar) summasi limitdan ayiriladi,
 *    qolgan pul JORIY stol narxida vaqtga aylanadi; yopiq segmentlardan qolgan
 *    to'liqmas soniya ochiq segmentga o'tadi (kumulyativ yaxlitlash — chek bilan
 *    bir xil). Millisekund pastga yaxlitlanadi: chekdagi summa limitdan oshmaydi.
 */
export const computePlanEndMs = (
  session: PlanTiming,
  segments: readonly SegmentLike[] | null = null,
  fallbackPricePerHour = 0,
): number | null => {
  const startMs = Date.parse(session.startTime);
  const totalPausedMs = Number(session.totalPausedMs) || 0;
  if (session.plannedMinutes != null && session.plannedMinutes > 0) {
    return startMs + totalPausedMs + session.plannedMinutes * 60_000;
  }

  const limit = session.limitAmount;
  if (limit == null || !(limit > 0)) return null;

  const list = segments ?? [];
  const openIndex = list.findIndex((seg) => !seg.endedAt);
  if (openIndex < 0) {
    // Segmentlarsiz (eski yoki hali yuklanmagan) — bitta muhrlangan narx
    const price = session.pricePerHour ?? fallbackPricePerHour;
    if (!(price > 0)) return null;
    return startMs + totalPausedMs + Math.floor((limit * 3_600_000) / price);
  }

  const open = list[openIndex];
  const price = Number(open.pricePerHour);
  if (!(price > 0)) return null;

  let cumulativeMs = 0;
  let previousSeconds = 0;
  let closedAmount = 0;
  let closedPausedMs = 0;
  for (let index = 0; index < list.length; index += 1) {
    if (index === openIndex) continue;
    const seg = list[index];
    const segPausedMs = Number(seg.pausedMs) || 0;
    const activeMs = Math.max(
      0,
      Date.parse(seg.endedAt as string) - Date.parse(seg.startedAt) - segPausedMs,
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
  return Date.parse(open.startedAt) + openPausedMs - carryMs + Math.floor(neededMs);
};

/**
 * Chekdan (GET /sessions/:id/receipt, live) hisob ko'rinishini tiklaydi.
 * Receipt.totalPausedMs joriy pauzani ham o'z ichiga oladi — bu yerda u
 * ajratib olinadi, chunki hisob funksiyalari joriy pauzani pausedAt dan
 * o'zi qo'shadi (jonli yangilanish uchun).
 */
export const timingFromReceipt = (receipt: SessionReceipt): SessionTiming => {
  const serverNowMs = Date.parse(receipt.serverNow);
  const pauseSoFar =
    receipt.status === 'paused' && receipt.pausedAt
      ? Math.max(0, serverNowMs - Date.parse(receipt.pausedAt))
      : 0;
  return {
    startTime: receipt.startTime,
    status: receipt.status,
    pausedAt: receipt.pausedAt ?? null,
    totalPausedMs: Math.max(0, (receipt.totalPausedMs || 0) - pauseSoFar),
    pricePerHour: receipt.pricePerHour ?? null,
    // Oyna ochiq turganda cheklov tugasa — summa aynan shu paytda muzlaydi
    planEndsAt: receipt.status === 'active' ? receipt.planEndsAt ?? null : null,
  };
};

/** Sessiya obyektidan sintetik bitta ochiq segment (start javobi uchun) */
export const initialSegmentOf = (session: Session): SegmentLike[] | null =>
  session.pricePerHour == null
    ? null
    : [
        {
          tableId: session.tableId,
          pricePerHour: session.pricePerHour,
          startedAt: session.startTime,
          endedAt: null,
          pausedMs: 0,
        },
      ];
