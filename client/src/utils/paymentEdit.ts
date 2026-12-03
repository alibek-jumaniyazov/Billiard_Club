import { PAYMENT_METHODS } from '../constants';
import type { PaymentMethod, Session } from '../types';

/**
 * TO'LOV TURINI TUZATISH (o'yinlar tarixi) — sof funksiyalar.
 *
 * Yakunlangan o'yinda olingan pulning faqat USULI o'zgaradi (naqd ↔ karta ↔ o'tkazma
 * yoki ular orasida bo'lish), summasi emas. Server (sessions.service.ts: updatePayments)
 * aynan shu qoidalarni tekshiradi; bu yerda ular kassir ekranida oldindan ko'rinadi.
 */

export interface PaymentRow {
  method: PaymentMethod;
  amount: number;
}

/** Bitta usul yoki aralash (bir nechta usul orasida bo'lish) */
export type PaymentEditMode = PaymentMethod | 'mixed';

/** Aralash rejimdagi maydonlar: usul -> summa (bo'sh maydon — null) */
export type MethodAmounts = Record<PaymentMethod, number | null>;

/** Kassir faqat shu muddat ichida yakunlangan o'yinni tuzata oladi (server bilan bir xil) */
export const PAYMENT_EDIT_WINDOW_HOURS = 24;

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Satrlarni usul bo'yicha jamlaydi; nol satrlar tashlanadi; tartib: naqd, karta, o'tkazma */
export const mergePaymentRows = (rows: ReadonlyArray<PaymentRow>): PaymentRow[] => {
  const sums = new Map<PaymentMethod, number>();
  for (const row of rows) sums.set(row.method, round2((sums.get(row.method) ?? 0) + (Number(row.amount) || 0)));
  return PAYMENT_METHODS.filter((method) => (sums.get(method) ?? 0) > 0).map((method) => ({
    method,
    amount: sums.get(method) as number,
  }));
};

/**
 * O'yinda OLINGAN pul taqsimoti: to'lov satrlari, ular bo'lmasa (eski yozuv) — sotuvdagi
 * usul va summa. Pul olinmagan (to'liq qarz) o'yinda bo'sh ro'yxat.
 */
export const collectedPayments = (
  session: Pick<Session, 'payments' | 'sale' | 'paymentMethod'>,
): PaymentRow[] => {
  const rows = mergePaymentRows(session.payments ?? []);
  if (rows.length > 0) return rows;
  const amount = round2(Number(session.sale?.totalAmount) || 0);
  const method = session.sale?.paymentMethod ?? session.paymentMethod;
  return amount > 0 && method ? [{ method, amount }] : [];
};

export const sumPayments = (rows: ReadonlyArray<PaymentRow>): number =>
  round2(rows.reduce((sum, row) => sum + row.amount, 0));

/** Oyna ochilgandagi holat: bitta usul — o'sha usul; bir nechta — aralash, summalar bilan */
export const initialPaymentEdit = (rows: ReadonlyArray<PaymentRow>): { mode: PaymentEditMode; amounts: MethodAmounts } => {
  const amounts: MethodAmounts = { cash: null, card: null, transfer: null };
  for (const row of rows) amounts[row.method] = row.amount;
  return { mode: rows.length === 1 ? rows[0].method : 'mixed', amounts };
};

/** Aralash maydonlarda taqsimlangan summa */
export const assignedAmount = (amounts: MethodAmounts): number =>
  round2(PAYMENT_METHODS.reduce((sum, method) => sum + (Number(amounts[method]) || 0), 0));

/**
 * Aralashda karta QOLDIQNI oladi: kassir naqd (va o'tkazma) summasini kiritadi,
 * qolgani kartaga tushadi — kassir kartani qo'lda o'zgartirmaguncha.
 */
export const balanceCard = (total: number, amounts: MethodAmounts): MethodAmounts => ({
  ...amounts,
  card: Math.max(0, round2(total - (Number(amounts.cash) || 0) - (Number(amounts.transfer) || 0))),
});

/**
 * Serverga yuboriladigan taqsimot. Aralashda yig'indi olingan pulga teng bo'lmasa — null
 * (Saqlash tugmasi o'chiq turadi).
 */
export const editedPayments = (
  mode: PaymentEditMode,
  total: number,
  amounts: MethodAmounts,
): PaymentRow[] | null => {
  if (total <= 0) return null;
  if (mode !== 'mixed') return [{ method: mode, amount: round2(total) }];
  const rows = mergePaymentRows(PAYMENT_METHODS.map((method) => ({ method, amount: Number(amounts[method]) || 0 })));
  return rows.length > 0 && Math.abs(sumPayments(rows) - total) < 0.005 ? rows : null;
};

export const samePaymentRows = (a: ReadonlyArray<PaymentRow>, b: ReadonlyArray<PaymentRow>): boolean =>
  a.length === b.length && a.every((row, i) => row.method === b[i].method && Math.abs(row.amount - b[i].amount) < 0.005);

/**
 * Kassir uchun qulf sababi (admin/superadmin uchun har doim null): o'yin yopilgan
 * smenada yoki {PAYMENT_EDIT_WINDOW_HOURS} soatdan oldin yakunlangan. Server ham tekshiradi.
 */
export const paymentEditLock = (
  session: Pick<Session, 'closedShiftId' | 'endTime'>,
  isManager: boolean,
  nowMs: number,
): 'shiftClosed' | 'expired' | null => {
  if (isManager) return null;
  if (session.closedShiftId) return 'shiftClosed';
  const endMs = session.endTime ? Date.parse(session.endTime) : NaN;
  if (Number.isFinite(endMs) && nowMs - endMs > PAYMENT_EDIT_WINDOW_HOURS * 3_600_000) return 'expired';
  return null;
};
