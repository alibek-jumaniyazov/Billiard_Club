import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computePlanEndMs } from '../src/modules/sessions/session-plan';

/**
 * O'YIN CHEKLOVI TUGASHI — "30 daqiqaga" / "50 000 so'mga" o'yin AYNAN qachon
 * avtomatik to'xtaydi. Klient (client/src/utils/session.ts: computePlanEndMs) AYNAN
 * shu holatlar bilan tekshiriladi (client/src/utils/session.test.ts — "lockstep"):
 * kassa ekranidagi to'xtash payti server yozadigan paytdan bir millisekundga ham
 * farq qilmasligi kerak.
 */

const at = (iso: string): number => Date.parse(iso);

test('belgilangan vaqt: boshlanish + jami pauza + daqiqalar', () => {
  const session = {
    startTime: '2026-08-04T08:00:00.000Z',
    totalPausedMs: 10 * 60_000,
    pricePerHour: 60_000,
    plannedMinutes: 30,
    limitAmount: null,
  };
  assert.equal(computePlanEndMs(session), at('2026-08-04T08:40:00.000Z'));
});

test('summa limiti segmentlarsiz: pul narx bo‘yicha vaqtga aylanadi, millisekund pastga', () => {
  const base = { startTime: '2026-08-04T08:00:00.000Z', totalPausedMs: 0, plannedMinutes: null };
  // 50 000 so'm 40 000/soat stolda — 1 soat 15 daqiqa
  assert.equal(
    computePlanEndMs({ ...base, pricePerHour: 40_000, limitAmount: 50_000 }),
    at('2026-08-04T09:15:00.000Z'),
  );
  // 10 000 so'm 35 000/soat stolda — 1 028 571.43 ms -> 1 028 571 (summa limitdan oshmaydi)
  assert.equal(
    computePlanEndMs({ ...base, pricePerHour: 35_000, limitAmount: 10_000 }),
    at('2026-08-04T08:17:08.571Z'),
  );
  // Muhrlangan narx bo'lmasa — stol narxi
  assert.equal(
    computePlanEndMs({ ...base, pricePerHour: null, limitAmount: 50_000 }, [], 40_000),
    at('2026-08-04T09:15:00.000Z'),
  );
});

test('summa limiti ko‘chirishdan keyin: oldingi stol summasi va qoldiq soniya hisobga olinadi', () => {
  const session = {
    startTime: '2026-08-04T08:00:00.000Z',
    totalPausedMs: 0,
    pricePerHour: 30_000,
    plannedMinutes: null,
    limitAmount: 30_000,
  };
  // 1-stol 20 daqiqa 0.5 soniya (60 000/soat) = 20 000; qoldiq 0.5 s 2-stolga o'tadi.
  // 2-stolda qolgan 10 000 so'm 30 000/soat narxda = 20 daqiqa
  const segments = [
    { pricePerHour: 60_000, startedAt: '2026-08-04T08:00:00.000Z', endedAt: '2026-08-04T08:20:00.500Z', pausedMs: 0 },
    { pricePerHour: 30_000, startedAt: '2026-08-04T08:20:00.500Z', endedAt: null, pausedMs: 0 },
  ];
  assert.equal(computePlanEndMs(session, segments), at('2026-08-04T08:40:00.000Z'));
});

test('summa limiti pauzalar bilan: yopiq va ochiq segment pauzalari alohida', () => {
  const session = {
    startTime: '2026-08-04T08:00:00.000Z',
    totalPausedMs: 15 * 60_000,
    pricePerHour: 30_000,
    plannedMinutes: null,
    limitAmount: 60_000,
  };
  // 1-stol: 1 soat, 10 daqiqa pauza -> 50 daqiqa = 50 000. Ochiq segment pauzasi 5 daqiqa.
  // Qolgan 10 000 so'm 30 000/soat = 20 daqiqa -> 09:00 + 5 + 20 = 09:25
  const segments = [
    { pricePerHour: 60_000, startedAt: '2026-08-04T08:00:00.000Z', endedAt: '2026-08-04T09:00:00.000Z', pausedMs: 10 * 60_000 },
    { pricePerHour: 30_000, startedAt: '2026-08-04T09:00:00.000Z', endedAt: null, pausedMs: 0 },
  ];
  assert.equal(computePlanEndMs(session, segments), at('2026-08-04T09:25:00.000Z'));
});

test('cheklov yo‘q yoki bepul stol — tugash payti yo‘q', () => {
  const base = { startTime: '2026-08-04T08:00:00.000Z', totalPausedMs: 0, pricePerHour: 0 };
  assert.equal(computePlanEndMs({ ...base, plannedMinutes: null, limitAmount: null }), null);
  assert.equal(computePlanEndMs({ ...base, plannedMinutes: null, limitAmount: 50_000 }), null);
  assert.equal(
    computePlanEndMs({ ...base, plannedMinutes: null, limitAmount: 50_000 }, [
      { pricePerHour: 0, startedAt: '2026-08-04T08:00:00.000Z', endedAt: null, pausedMs: 0 },
    ]),
    null,
  );
});
