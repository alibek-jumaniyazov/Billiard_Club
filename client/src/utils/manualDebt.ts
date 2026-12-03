import dayjs, { type Dayjs } from 'dayjs';
import type { CreateManualDebtPayload, Debt } from '../types';

/**
 * QO'LDA QARZ KIRITISH (eski daftardan) — sof funksiyalar. Server qoidalari:
 * server/src/modules/debts/debts.service.ts (createManual).
 */

/** Daftardagi sananing quyi chegarasi (server bilan bir xil) */
export const MANUAL_DEBT_MIN_DATE = '2000-01-01';

/** Telefon maydoni: raqamlar, bo'sh joy, +, -, qavslar (server kanonik ko'rinishga keltiradi) */
export const DEBT_PHONE_PATTERN = /^[+\d\s()-]{5,20}$/;

export interface ManualDebtFormValues {
  customerName?: string;
  customerPhone?: string;
  amount: number;
  incurredOn: Dayjs;
  description?: string;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Serverga yuboriladigan tana. Ro'yxatdagi mijoz tanlangan bo'lsa — faqat uning ID si:
 * ism va telefon serverda yozuvdan olinadi (eng ishonchli manba).
 */
export const buildManualDebtPayload = (
  values: ManualDebtFormValues,
  customerId: number | null,
): CreateManualDebtPayload => {
  const phone = values.customerPhone?.trim();
  const note = values.description?.trim();
  return {
    ...(customerId !== null
      ? { customerId }
      : { customerName: (values.customerName ?? '').trim(), ...(phone ? { customerPhone: phone } : {}) }),
    amount: round2(values.amount),
    incurredOn: values.incurredOn.format('YYYY-MM-DD'),
    ...(note ? { description: note } : {}),
  };
};

/** Server "ehtimol takror" (409 DEBT_DUPLICATE) qaytardimi */
export const isDebtDuplicate = (err: unknown): boolean => {
  const response = (err as { response?: { status?: number; data?: { code?: string } } } | null)?.response;
  return response?.status === 409 && response.data?.code === 'DEBT_DUPLICATE';
};

/** Qarzlar ro'yxatidagi sana: daftardan kiritilganda — daftardagi kun, aks holda yozilgan vaqt */
export const debtDateLabel = (debt: Pick<Debt, 'incurredOn' | 'createdAt'>): string =>
  debt.incurredOn ? dayjs(debt.incurredOn).format('DD.MM.YYYY') : dayjs(debt.createdAt).format('DD.MM.YYYY HH:mm');

/** Sana tanlagich: bugundan keyingi va juda eski sanalar tanlanmaydi */
export const isDisabledDebtDate = (date: Dayjs, now: Dayjs = dayjs()): boolean =>
  date.isAfter(now, 'day') || date.isBefore(dayjs(MANUAL_DEBT_MIN_DATE), 'day');
