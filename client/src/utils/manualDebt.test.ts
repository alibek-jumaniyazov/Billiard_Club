import dayjs from 'dayjs';
import { describe, expect, it } from 'vitest';
import {
  DEBT_PHONE_PATTERN,
  buildManualDebtPayload,
  debtDateLabel,
  isDebtDuplicate,
  isDisabledDebtDate,
} from './manualDebt';

describe("qo'lda qarz kiritish (eski daftardan)", () => {
  it("tana: ism va telefon tozalanadi, bo'sh izoh va telefon yuborilmaydi, sana — kun", () => {
    expect(
      buildManualDebtPayload(
        {
          customerName: '  Aziz  ',
          customerPhone: ' +998 90 123 45 67 ',
          amount: 120000.004,
          incurredOn: dayjs('2026-11-20'),
          description: "  3 ta o'yin  ",
        },
        null,
      ),
    ).toEqual({
      customerName: 'Aziz',
      customerPhone: '+998 90 123 45 67',
      amount: 120000,
      incurredOn: '2026-11-20',
      description: "3 ta o'yin",
    });
    expect(
      buildManualDebtPayload({ customerName: 'Vali', customerPhone: '  ', amount: 5000, incurredOn: dayjs('2026-12-01'), description: ' ' }, null),
    ).toEqual({ customerName: 'Vali', amount: 5000, incurredOn: '2026-12-01' });
  });

  it("ro'yxatdagi mijoz tanlanganda — faqat uning ID si (ism/telefon serverda yozuvdan)", () => {
    expect(
      buildManualDebtPayload({ customerName: 'Aziz', customerPhone: '+998901234567', amount: 1000, incurredOn: dayjs('2026-12-01') }, 7),
    ).toEqual({ customerId: 7, amount: 1000, incurredOn: '2026-12-01' });
  });

  it('takror ogohlantirishi faqat 409 DEBT_DUPLICATE da', () => {
    expect(isDebtDuplicate({ response: { status: 409, data: { code: 'DEBT_DUPLICATE' } } })).toBe(true);
    expect(isDebtDuplicate({ response: { status: 409, data: {} } })).toBe(false);
    expect(isDebtDuplicate({ response: { status: 400, data: { code: 'DEBT_DUPLICATE' } } })).toBe(false);
    expect(isDebtDuplicate(new Error('x'))).toBe(false);
  });

  it("ro'yxat sanasi: daftardan — daftardagi kun, kassadan — yozilgan vaqt", () => {
    expect(debtDateLabel({ incurredOn: '2026-11-20', createdAt: '2026-12-04T10:15:00' })).toBe('20.11.2026');
    expect(debtDateLabel({ incurredOn: null, createdAt: '2026-12-04T10:15:00' })).toBe('04.12.2026 10:15');
  });

  it('sana tanlagich: ertangi va 2000-yildan oldingi kunlar yopiq', () => {
    const now = dayjs('2026-12-04T12:00:00');
    expect(isDisabledDebtDate(dayjs('2026-12-04'), now)).toBe(false);
    expect(isDisabledDebtDate(dayjs('2026-12-05'), now)).toBe(true);
    expect(isDisabledDebtDate(dayjs('2000-01-01'), now)).toBe(false);
    expect(isDisabledDebtDate(dayjs('1999-12-31'), now)).toBe(true);
  });

  it('telefon maydoni: odatiy yozilishlar qabul qilinadi', () => {
    for (const ok of ['+998901234567', '90 123 45 67', '+998 (90) 123-45-67']) expect(DEBT_PHONE_PATTERN.test(ok)).toBe(true);
    for (const bad of ['abc', '123', '+998901234567890123456']) expect(DEBT_PHONE_PATTERN.test(bad)).toBe(false);
  });
});
