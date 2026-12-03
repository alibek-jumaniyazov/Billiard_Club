import { describe, expect, it } from 'vitest';
import type { Session } from '../types';
import {
  PAYMENT_EDIT_WINDOW_HOURS,
  assignedAmount,
  balanceCard,
  collectedPayments,
  editedPayments,
  initialPaymentEdit,
  mergePaymentRows,
  paymentEditLock,
  samePaymentRows,
} from './paymentEdit';

const session = (overrides: Partial<Session>): Session => ({ id: 1, ...overrides }) as Session;

describe("to'lov turini tuzatish", () => {
  it("satrlar usul bo'yicha jamlanadi, nol satr tashlanadi, tartib: naqd, karta, o'tkazma", () => {
    expect(
      mergePaymentRows([
        { method: 'card', amount: 20000 },
        { method: 'cash', amount: 10000 },
        { method: 'cash', amount: 5000.5 },
        { method: 'transfer', amount: 0 },
      ]),
    ).toEqual([
      { method: 'cash', amount: 15000.5 },
      { method: 'card', amount: 20000 },
    ]);
  });

  it("olingan pul: to'lov satrlari, eski yozuvda — sotuvdagi usul, to'liq qarzda — bo'sh", () => {
    expect(
      collectedPayments(session({ payments: [{ method: 'card', amount: 40000 }] as Session['payments'] })),
    ).toEqual([{ method: 'card', amount: 40000 }]);
    expect(
      collectedPayments(session({ payments: [], sale: { totalAmount: 25000, paymentMethod: 'transfer' } as Session['sale'] })),
    ).toEqual([{ method: 'transfer', amount: 25000 }]);
    expect(collectedPayments(session({ payments: [], sale: { totalAmount: 0, paymentMethod: 'cash' } as Session['sale'] }))).toEqual([]);
  });

  it('boshlang‘ich holat: bitta usul — o‘sha usul, bir nechta — aralash summalar bilan', () => {
    expect(initialPaymentEdit([{ method: 'cash', amount: 50000 }])).toEqual({
      mode: 'cash',
      amounts: { cash: 50000, card: null, transfer: null },
    });
    expect(initialPaymentEdit([{ method: 'cash', amount: 30000 }, { method: 'card', amount: 20000 }]).mode).toBe('mixed');
  });

  it("aralashda karta qoldiqni oladi; taqsimot olingan pulga teng bo'lmasa yuborilmaydi", () => {
    const amounts = balanceCard(50000, { cash: 30000, card: null, transfer: 5000 });
    expect(amounts.card).toBe(15000);
    expect(assignedAmount(amounts)).toBe(50000);
    expect(editedPayments('mixed', 50000, amounts)).toEqual([
      { method: 'cash', amount: 30000 },
      { method: 'card', amount: 15000 },
      { method: 'transfer', amount: 5000 },
    ]);
    expect(balanceCard(50000, { cash: 70000, card: 1, transfer: null }).card).toBe(0);
    expect(editedPayments('mixed', 50000, { cash: 30000, card: 10000, transfer: null })).toBeNull();
    expect(editedPayments('mixed', 50000, { cash: null, card: null, transfer: null })).toBeNull();
    expect(editedPayments('card', 50000, { cash: 30000, card: null, transfer: null })).toEqual([{ method: 'card', amount: 50000 }]);
    expect(editedPayments('card', 0, { cash: null, card: null, transfer: null })).toBeNull();
  });

  it("o'zgarish yo'qligi aniqlanadi", () => {
    expect(samePaymentRows([{ method: 'cash', amount: 50000 }], [{ method: 'cash', amount: 50000 }])).toBe(true);
    expect(samePaymentRows([{ method: 'cash', amount: 50000 }], [{ method: 'card', amount: 50000 }])).toBe(false);
  });

  it('kassir: yopilgan smena va eski o‘yin qulflangan; admin uchun qulf yo‘q', () => {
    const now = Date.parse('2026-12-04T12:00:00.000Z');
    const recent = { closedShiftId: null, endTime: '2026-12-04T10:00:00.000Z' };
    const old = { closedShiftId: null, endTime: new Date(now - (PAYMENT_EDIT_WINDOW_HOURS + 1) * 3_600_000).toISOString() };
    expect(paymentEditLock(recent, false, now)).toBeNull();
    expect(paymentEditLock({ ...recent, closedShiftId: 7 }, false, now)).toBe('shiftClosed');
    expect(paymentEditLock(old, false, now)).toBe('expired');
    expect(paymentEditLock({ ...old, closedShiftId: 7 }, true, now)).toBeNull();
  });
});
