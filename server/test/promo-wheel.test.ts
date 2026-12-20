import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  newYearCampaign,
  pickPrize,
  prizeWeight,
  WHEEL_SEGMENTS,
} from '../src/modules/subscription/promo-wheel';
import { promoIneligibleReason } from '../src/modules/subscription/promo.service';
import { ClubStatus } from '../src/entities/enums';

/**
 * YANGI YIL CHARXPALAGI — yutuq tanlash qoidalari: "VIP 1 oy" hech qachon
 * tushmaydi, 7 kun eng kam tushadigan kun, natija faqat 1..7 kun.
 */

const total = WHEEL_SEGMENTS.reduce((sum, s) => sum + prizeWeight(s.code), 0);

test("barcha tasodifiy qiymatlar bo'yicha: VIP hech qachon tushmaydi, faqat 1..7 kun", () => {
  const counts = new Map<string, number>();
  for (let r = 0; r < total; r++) {
    const { segment, index } = pickPrize(() => r);
    assert.notEqual(segment.vip, true, `r=${r} VIP berdi`);
    assert.ok(segment.days >= 1 && segment.days <= 7);
    assert.equal(WHEEL_SEGMENTS[index].code, segment.code);
    counts.set(segment.code, (counts.get(segment.code) ?? 0) + 1);
  }
  assert.equal(counts.get('vip-30'), undefined);
  // Har bir kun sektori kamida bir marta tushishi mumkin
  for (const s of WHEEL_SEGMENTS.filter((x) => !x.vip)) assert.ok((counts.get(s.code) ?? 0) > 0, s.code);
});

test("charxpalakda VIP sektori bor (ko'rinadi), lekin ehtimoli 0", () => {
  const vip = WHEEL_SEGMENTS.filter((s) => s.vip);
  assert.equal(vip.length, 1);
  assert.equal(prizeWeight(vip[0].code), 0);
  assert.equal(vip[0].days, 30);
});

test("7 kun — kunlar orasida eng kam tushadigani", () => {
  const seven = prizeWeight('days-7');
  assert.ok(seven > 0);
  for (const s of WHEEL_SEGMENTS) {
    if (s.vip || s.code === 'days-7') continue;
    assert.ok(prizeWeight(s.code) > seven, `${s.code} >= 7 kun`);
  }
  assert.equal(total, 100, "og'irliklar foizda");
});

test("standart tanlov kriptografik va doim yaroqli sektor qaytaradi", () => {
  for (let i = 0; i < 2000; i++) {
    const { segment } = pickPrize();
    assert.notEqual(segment.vip, true);
  }
});

test("mavsum kaliti: dekabr va yanvar — bitta mavsum (Toshkent vaqti)", () => {
  assert.equal(newYearCampaign(new Date('2026-12-20T10:00:00+05:00')), 'new-year-2027');
  assert.equal(newYearCampaign(new Date('2027-01-05T10:00:00+05:00')), 'new-year-2027');
  assert.equal(newYearCampaign(new Date('2027-12-01T10:00:00+05:00')), 'new-year-2028');
  // 30-iyun 23:30 UTC = 1-iyul 04:30 Toshkent — yangi mavsum
  assert.equal(newYearCampaign(new Date('2027-06-30T23:30:00Z')), 'new-year-2028');
});

test("faqat to'lov qilgan klub qatnashadi: sinov va bloklangan klub rad etiladi", () => {
  const paid = new Date('2027-02-01');
  assert.equal(promoIneligibleReason({ status: ClubStatus.ACTIVE, subscriptionEndsAt: paid }), null);
  assert.equal(promoIneligibleReason({ status: ClubStatus.EXPIRED, subscriptionEndsAt: paid }), null);
  assert.equal(promoIneligibleReason({ status: ClubStatus.TRIAL, subscriptionEndsAt: null }), 'trial');
  assert.equal(promoIneligibleReason({ status: ClubStatus.ACTIVE, subscriptionEndsAt: null }), 'trial');
  assert.equal(promoIneligibleReason({ status: ClubStatus.BLOCKED, subscriptionEndsAt: paid }), 'blocked');
});
