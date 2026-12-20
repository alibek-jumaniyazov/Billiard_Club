import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  decideShiftAction,
  parseShiftTime,
  shiftScheduleState,
  zonedWallTime,
} from '../src/common/time/shift-schedule';
import {
  AlertContext,
  renderShiftCloseDeferredAlert,
  renderShiftClosedAlert,
  renderShiftOpenAlert,
} from '../src/modules/owner-telegram/owner-report.render';

/**
 * AVTOMATIK SMENA JADVALI — klub vaqti (Asia/Tashkent, UTC+5) bo'yicha ochilish va
 * yopilish, tundan o'tadigan smena, 24 soatlik smena va o'yinlar davom etayotganda
 * yopishni kechiktirish qoidalari.
 */

const TZ = 'Asia/Tashkent';
/** Toshkent devor soati -> UTC on */
const tk = (iso: string): Date => new Date(`${iso}+05:00`);

test("vaqt formati: faqat HH:MM (00:00–23:59)", () => {
  assert.equal(parseShiftTime('10:00'), 600);
  assert.equal(parseShiftTime('02:30'), 150);
  assert.equal(parseShiftTime('23:59'), 1439);
  for (const bad of ['24:00', '9:00', '10:60', '', null, undefined, '10:00:00']) {
    assert.equal(parseShiftTime(bad as string), null, String(bad));
  }
});

test('devor soati klub mintaqasida UTC ga aylanadi (kun oshib ketishi ham)', () => {
  assert.equal(zonedWallTime(TZ, 2026, 12, 20, 600).toISOString(), '2026-12-20T05:00:00.000Z');
  // 32-dekabr -> 1-yanvar (Date.UTC normallaydi)
  assert.equal(zonedWallTime(TZ, 2026, 12, 32, 120).toISOString(), '2026-12-31T21:00:00.000Z');
});

test("tundan o'tadigan smena 10:00–02:00: ish vaqti, oxirgi yopilish va keyingi ochilish", () => {
  const evening = shiftScheduleState(TZ, '10:00', '02:00', tk('2026-12-20T23:30:00'))!;
  assert.deepEqual(evening.current, { start: tk('2026-12-20T10:00:00'), end: tk('2026-12-21T02:00:00') });
  assert.equal(evening.lastEnd.getTime(), tk('2026-12-20T02:00:00').getTime());
  assert.equal(evening.nextEnd.getTime(), tk('2026-12-21T02:00:00').getTime());

  // Yarim tundan keyin ham kechagi smena davom etadi
  const night = shiftScheduleState(TZ, '10:00', '02:00', tk('2026-12-21T01:15:00'))!;
  assert.equal(night.current?.start.getTime(), tk('2026-12-20T10:00:00').getTime());

  // 02:00–10:00 — ish vaqti emas
  const closed = shiftScheduleState(TZ, '10:00', '02:00', tk('2026-12-21T05:00:00'))!;
  assert.equal(closed.current, null);
  assert.equal(closed.lastEnd.getTime(), tk('2026-12-21T02:00:00').getTime());
  assert.equal(closed.nextStart.getTime(), tk('2026-12-21T10:00:00').getTime());
});

test("bir kunlik smena 09:00–21:00 va 24 soatlik smena 08:00–08:00", () => {
  const day = shiftScheduleState(TZ, '09:00', '21:00', tk('2026-12-20T12:00:00'))!;
  assert.deepEqual(day.current, { start: tk('2026-12-20T09:00:00'), end: tk('2026-12-20T21:00:00') });
  assert.equal(shiftScheduleState(TZ, '09:00', '21:00', tk('2026-12-20T22:00:00'))!.current, null);

  const allDay = shiftScheduleState(TZ, '08:00', '08:00', tk('2026-12-20T07:59:00'))!;
  assert.deepEqual(allDay.current, { start: tk('2026-12-19T08:00:00'), end: tk('2026-12-20T08:00:00') });
  assert.equal(shiftScheduleState(TZ, '08:00', '25:00', new Date()), null, "noto'g'ri vaqt — jadval yo'q");
});

const decide = (now: Date, extra: Partial<Parameters<typeof decideShiftAction>[0]> = {}, hours = ['10:00', '02:00']) =>
  decideShiftAction({
    state: shiftScheduleState(TZ, hours[0], hours[1], now)!,
    now,
    openShift: null,
    openedSinceWindowStart: false,
    activeSessions: 0,
    ...extra,
  });

test('ochish: ish vaqti boshlanganda, shu oynada hali smena ochilmagan bo‘lsa', () => {
  assert.equal(decide(tk('2026-12-20T10:00:15')).type, 'open');
  // Server o'chib qolgan bo'lsa ham ish vaqti ichida qaytgach ochiladi
  assert.equal(decide(tk('2026-12-20T15:40:00')).type, 'open');
  // Ish vaqtidan tashqarida — ochilmaydi
  assert.equal(decide(tk('2026-12-20T09:59:00')).type, 'none');
  // Kassir shu oynada smenani qo'lda yopgan — qayta ochilmaydi
  assert.equal(decide(tk('2026-12-20T18:00:00'), { openedSinceWindowStart: true }).type, 'none');
});

test("yopish: yopilish vaqti ochiq smena ustidan o'tganda; muddatidan oldin ochilgan smena tegilmaydi", () => {
  const shift = { openedAt: tk('2026-12-20T10:00:20') };
  assert.equal(decide(tk('2026-12-21T01:59:00'), { openShift: shift }).type, 'none');
  assert.deepEqual(decide(tk('2026-12-21T02:00:15'), { openShift: shift }), { type: 'close', reason: 'scheduled' });
  // 09:50 da qo'lda ochilgan smena (ochilish 10:00) — yopilmaydi
  assert.equal(decide(tk('2026-12-21T10:05:00'), { openShift: { openedAt: tk('2026-12-21T09:50:00') } }).type, 'none');
});

test("o'yinlar davom etsa yopish kechiktiriladi, keyingi ochilishda esa majburan yopiladi", () => {
  const shift = { openedAt: tk('2026-12-20T10:00:20') };
  assert.deepEqual(decide(tk('2026-12-21T02:00:15'), { openShift: shift, activeSessions: 2 }), {
    type: 'defer',
    dueAt: tk('2026-12-21T02:00:00'),
  });
  // O'yinlar tugadi — yopiladi
  assert.deepEqual(decide(tk('2026-12-21T03:10:00'), { openShift: shift, activeSessions: 0 }), {
    type: 'close',
    reason: 'scheduled',
  });
  // Keyingi ish kuni boshlandi, o'yin hali "ochiq" — majburan yopiladi (yangi smena ochiladi)
  assert.deepEqual(decide(tk('2026-12-21T10:00:15'), { openShift: shift, activeSessions: 1 }), {
    type: 'close',
    reason: 'forced',
  });
});

test("24 soatlik smena: o'yin bo'lsa ham kutilmaydi — yopiladi va yangisi ochiladi", () => {
  const hours = ['08:00', '08:00'];
  const shift = { openedAt: tk('2026-12-19T08:00:20') };
  assert.deepEqual(decide(tk('2026-12-20T08:00:15'), { openShift: shift, activeSessions: 3 }, hours), {
    type: 'close',
    reason: 'forced',
  });
  // Yopilgandan keyingi qayta tekshiruv: oyna yangi, smena ochilmagan — ochiladi
  assert.equal(decide(tk('2026-12-20T08:00:16'), {}, hours).type, 'open');
});

const ctx: AlertContext = {
  club: 'Demo klub',
  currency: "so'm",
  actor: null,
  actorRole: 'system',
  table: null,
  time: '10:00',
  autoSchedule: '10:00–02:00',
};

test('Telegram: avtomatik ochilish va yopilish xodim emas, jadval nomidan', () => {
  const opened = renderShiftOpenAlert(ctx, { openingCash: 50000 }, 'uz');
  assert.match(opened, /Smena ochildi/);
  assert.match(opened, /Avtomatik — smena jadvali bo'yicha \(10:00–02:00\)/);
  assert.doesNotMatch(opened, /Xodim/);

  const closed = renderShiftClosedAlert(
    ctx,
    {
      auto: true,
      activeSessions: 1,
      openedAt: tk('2026-12-20T10:00:00').toISOString(),
      closedAt: tk('2026-12-21T02:00:00').toISOString(),
      openingCash: 50000,
      expectedCash: 350000,
      countedCash: null,
      difference: null,
      cashOut: 0,
      sessionsCount: 12,
      collected: 900000,
      byMethod: { cash: 300000, card: 600000, transfer: 0 },
      debtsCreated: 0,
      expenses: 0,
      discounts: 0,
      note: null,
    },
    'ru',
    TZ,
  );
  assert.match(closed, /Смена закрыта/);
  assert.match(closed, /10:00–02:00/);
  assert.match(closed, /Касса не пересчитана/);
  assert.match(closed, /Идёт игр: 1/);
  assert.match(closed, /Автоматически — по графику смен/);

  const deferred = renderShiftCloseDeferredAlert(ctx, { dueTime: '02:00', activeSessions: 2 }, 'uz');
  assert.match(deferred, /Smena yopilishi kechiktirildi/);
  assert.match(deferred, /<b>2<\/b> ta o'yin davom etmoqda/);
});

test("Telegram: qo'lda smena avvalgidek xodim nomi bilan", () => {
  const manual = renderShiftOpenAlert({ ...ctx, actor: 'Ali', actorRole: 'kassir', autoSchedule: null }, { openingCash: 0 }, 'uz');
  assert.match(manual, /👤 Xodim: Ali \(kassir\)/);
});
