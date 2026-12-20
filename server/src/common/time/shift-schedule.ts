import { localDateParts, tzOffsetMs } from './club-day';

/**
 * AVTOMATIK SMENA JADVALI — sof funksiyalar (DB va vaqtga bog'liq emas, testlanadi).
 *
 * Klub har kuni `open` (HH:MM) da smena ochadi va `close` (HH:MM) da yopadi —
 * ikkalasi ham KLUB vaqt mintaqasida. Ish oynasi (window):
 *  - close > open  -> shu kunning o'zida yopiladi (10:00–22:00);
 *  - close < open  -> ertasiga yopiladi (10:00–02:00, tundan o'tadi);
 *  - close = open  -> 24 soatlik smena: yopilish bilan darhol keyingisi ochiladi.
 */

export const SHIFT_TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

export interface ShiftWindow {
  /** Smena ochiladigan payt (UTC) */
  start: Date;
  /** Smena yopiladigan payt (UTC) */
  end: Date;
}

export interface ShiftScheduleState {
  /** Hozir ichida turgan oyna (ish vaqti) — yo'q bo'lsa null */
  current: ShiftWindow | null;
  /** Hozirgacha o'tgan eng oxirgi yopilish payti */
  lastEnd: Date;
  /** Keyingi ochilish payti (hozirdan keyin) */
  nextStart: Date;
  /** Keyingi yopilish payti (hozirdan keyin) */
  nextEnd: Date;
}

/** 'HH:MM' -> daqiqa (0..1439); noto'g'ri qiymat — null */
export const parseShiftTime = (value: string | null | undefined): number | null => {
  const match = SHIFT_TIME_PATTERN.exec(String(value ?? '').trim());
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
};

/**
 * Klub mintaqasidagi devor soati (yil, oy 1-12, kun, daqiqa) -> UTC on.
 * Date.UTC kun oshib ketishini o'zi normallaydi; ikki iteratsiya DST o'tish
 * kunlarida ham to'g'ri ofset beradi (club-day.ts zonedMidnight bilan bir xil usul).
 */
export const zonedWallTime = (tz: string, year: number, month: number, day: number, minutes: number): Date => {
  const wallClock = Date.UTC(year, month - 1, day, 0, minutes);
  let ts = wallClock;
  for (let i = 0; i < 2; i++) {
    ts = wallClock - tzOffsetMs(tz, new Date(ts));
  }
  return new Date(ts);
};

/** Berilgan mahalliy kunda boshlanadigan oyna */
export const windowForDay = (
  tz: string,
  openMin: number,
  closeMin: number,
  day: { year: number; month: number; day: number },
): ShiftWindow => {
  const start = zonedWallTime(tz, day.year, day.month, day.day, openMin);
  const endDay = closeMin > openMin ? day.day : day.day + 1;
  const end = zonedWallTime(tz, day.year, day.month, endDay, closeMin);
  return { start, end };
};

/**
 * Hozirgi holat: ichida turgan oyna, oxirgi yopilish va keyingi ochilish/yopilish.
 * Kecha-bugun-ertaga oynalari ko'riladi — tundan o'tadigan smena ham, server bir
 * necha soat o'chib qolgandan keyingi holat ham to'g'ri aniqlanadi.
 */
export const shiftScheduleState = (
  tz: string,
  open: string,
  close: string,
  now: Date,
): ShiftScheduleState | null => {
  const openMin = parseShiftTime(open);
  const closeMin = parseShiftTime(close);
  if (openMin === null || closeMin === null) return null;

  const today = localDateParts(tz, now);
  const windows: ShiftWindow[] = [];
  for (let offset = -2; offset <= 2; offset++) {
    windows.push(windowForDay(tz, openMin, closeMin, { ...today, day: today.day + offset }));
  }
  const t = now.getTime();
  const current = windows.filter((w) => w.start.getTime() <= t && t < w.end.getTime()).pop() ?? null;
  const ends = windows.map((w) => w.end.getTime());
  const starts = windows.map((w) => w.start.getTime());
  const lastEnd = Math.max(...ends.filter((e) => e <= t));
  const nextStart = Math.min(...starts.filter((s) => s > t));
  const nextEnd = Math.min(...ends.filter((e) => e > t));
  return { current, lastEnd: new Date(lastEnd), nextStart: new Date(nextStart), nextEnd: new Date(nextEnd) };
};

export type ShiftAutoAction =
  | { type: 'none' }
  | { type: 'open'; window: ShiftWindow }
  | { type: 'close'; reason: 'scheduled' | 'forced' }
  | { type: 'defer'; dueAt: Date };

/**
 * Bitta tekshiruvda nima qilish kerak (avval yopish, keyin ochish):
 *
 * YOPISH: ochiq smena oxirgi yopilish vaqtidan OLDIN ochilgan bo'lsa (ya'ni yopilish
 * payti uning ustidan o'tgan). Muddatidan oldin qo'lda ochilgan smena (09:50, ochilish
 * 10:00) yopilmaydi — undan keyin hali yopilish vaqti kelmagan.
 *  - O'yinlar davom etayotgan bo'lsa yopish KECHIKTIRILADI (`defer`): o'yin smena
 *    yopilgach tugasa, uning puli hech qaysi smenaga tushmay qolardi. O'yinlar tugashi
 *    bilan yopiladi; ular baribir tugamasa — keyingi ochilish vaqtida majburan yopiladi
 *    (`forced`) va yangi smena darhol ochiladi (o'yin puli yangi smenaga tushadi).
 *  - 24 soatlik rejimda (ochilish = yopilish) kutilmaydi: yangi smena shu zahoti ochiladi.
 *
 * OCHISH: hozir ish vaqti, ochiq smena yo'q va shu oyna boshlangandan beri hali birorta
 * smena ochilmagan (qo'lda ham). Shunda kassir ish vaqti o'rtasida smenani qo'lda
 * yopsa, avtomatika uni qayta ochmaydi.
 */
export const decideShiftAction = (input: {
  state: ShiftScheduleState;
  now: Date;
  /** Ochiq smena (bo'lmasa null) */
  openShift: { openedAt: Date } | null;
  /** Joriy oyna boshlangandan beri smena ochilganmi (ochiq yoki yopilgan) */
  openedSinceWindowStart: boolean;
  /** Davom etayotgan (faol/pauzadagi) o'yinlar soni */
  activeSessions: number;
}): ShiftAutoAction => {
  const { state, openShift } = input;
  if (openShift) {
    if (openShift.openedAt.getTime() < state.lastEnd.getTime()) {
      // Yopilish vaqtidan keyin yangi oyna boshlangan (24 soatlik rejim yoki kechikkan yopish)
      const newWindowStarted = state.current !== null && state.current.start.getTime() >= state.lastEnd.getTime();
      if (input.activeSessions > 0 && !newWindowStarted) return { type: 'defer', dueAt: state.lastEnd };
      return { type: 'close', reason: input.activeSessions > 0 ? 'forced' : 'scheduled' };
    }
    return { type: 'none' };
  }
  if (state.current && !input.openedSinceWindowStart) return { type: 'open', window: state.current };
  return { type: 'none' };
};
