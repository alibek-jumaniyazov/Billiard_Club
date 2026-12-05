import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { BridgeReportDto } from '../src/modules/lights/dto/lights.dto';

/**
 * Agent hisobotidagi `host` — Tuya relesi YANGI IP manzilda topildi (router qayta yoqilib
 * DHCP boshqa IP bergan). Format: IPv4 + ixtiyoriy port; maydon ixtiyoriy (eski agentlar
 * yubormaydi). Qolgan shartlar (lokal tarmoq, Tuya, joriy sozlama) servisda tekshiriladi.
 */
async function errorsFor(host: unknown): Promise<number> {
  const item: Record<string, unknown> = { tableId: 1, ok: true, on: true };
  if (host !== undefined) item.host = host;
  const errors = await validate(plainToInstance(BridgeReportDto, { results: [item] }));
  return errors.length;
}

test('BridgeReportDto: `host` ixtiyoriy, faqat IPv4[:port]', async () => {
  for (const ok of [undefined, null, '192.168.1.23', '10.0.0.5:6668']) {
    assert.equal(await errorsFor(ok), 0, String(ok));
  }
  for (const bad of ['relay.local', '192.168.1.23 ', 'http://192.168.1.23', '192.168.1', '192.168.1.23:', '[::1]:6668', 42, `${'1'.repeat(58)}.1.1.1`]) {
    assert.ok(await errorsFor(bad) > 0, String(bad));
  }
});
