const assert = require('node:assert/strict');
const { before, after, test } = require('node:test');
const { createDataSource } = require('./postgres-helper.cjs');
const { PromoService } = require('../src/modules/subscription/promo.service');
const { WHEEL_SEGMENTS } = require('../src/modules/subscription/promo-wheel');
const { ClubsService } = require('../src/modules/clubs/clubs.service');
const { Club } = require('../src/entities/club.entity');
const { User } = require('../src/entities/user.entity');
const { RefreshSession } = require('../src/entities/refresh-session.entity');
const { Contract, ContractType } = require('../src/entities/contract.entity');
const { PromoSpin } = require('../src/entities/promo-spin.entity');
const { ClubStatus } = require('../src/entities/enums');

/**
 * YANGI YIL AKSIYASI (haqiqiy Postgres): charxpalak faqat to'lov qilgan klubga,
 * mavsumda bir marta (parallel bosishda ham), yutuq kunlari obunaga avtomatik
 * qo'shiladi va obuna tarixida "aksiya sovg'asi" bo'lib ko'rinadi. Aksiya
 * o'chiq bo'lsa aylantirib bo'lmaydi, javobda ehtimollar yo'q.
 */

const DAY = 24 * 60 * 60 * 1000;
let database;
let n = 0;
before(async () => {
  database = await createDataSource().initialize();
  await database.runMigrations();
});
after(async () => { if (database?.isInitialized) await database.destroy(); });

function services(promoOn = true) {
  const config = { get: async () => ({ trialDays: 7, expiryReminderDays: [], trialTier: 'vip', newYearDecor: true, newYearPromo: promoOn }) };
  const notes = [];
  const telegram = { notify: (...args) => { notes.push(args); } };
  const clubs = new ClubsService(
    database, telegram, config,
    database.getRepository(Club), database.getRepository(User), database.getRepository(RefreshSession),
  );
  return { promo: new PromoService(database, config, clubs, telegram), clubs, notes };
}

async function paidClub(fields = {}) {
  const k = ++n;
  return database.getRepository(Club).save({
    name: `Aksiya klubi ${k}`,
    status: ClubStatus.ACTIVE,
    trialEndsAt: new Date(Date.now() - 20 * DAY),
    subscriptionEndsAt: new Date(Date.now() + 10 * DAY),
    ...fields,
  });
}

test("to'lov qilgan klub bir marta aylantiradi, kunlar obunaga qo'shiladi", { timeout: 20000 }, async () => {
  const { promo, notes } = services();
  const club = await paidClub();
  const before = club.subscriptionEndsAt.getTime();

  const status = await promo.status(club.id);
  assert.equal(status.active, true);
  assert.equal(status.eligible, true);
  assert.equal(status.spin, null);
  assert.equal(status.segments.length, WHEEL_SEGMENTS.length);
  assert.ok(status.segments.some((s) => s.vip), "VIP sektori charxpalakda ko'rinadi");
  assert.ok(!JSON.stringify(status).includes('weight'), "javobda ehtimollar yo'q");

  const won = await promo.spin(club.id, null);
  assert.ok(won.days >= 1 && won.days <= 7, `yutuq ${won.days} kun`);
  assert.notEqual(WHEEL_SEGMENTS[won.segmentIndex].vip, true);
  assert.equal(WHEEL_SEGMENTS[won.segmentIndex].days, won.days);

  const after = await database.getRepository(Club).findOneBy({ id: club.id });
  assert.equal(after.subscriptionEndsAt.getTime(), before + won.days * DAY, "kunlar joriy muddat ustiga qo'shildi");
  assert.equal(after.status, ClubStatus.ACTIVE);

  const contracts = await database.getRepository(Contract).find({ where: { clubId: club.id } });
  assert.equal(contracts.length, 1);
  assert.equal(contracts[0].amount, 0, "sovg'a daromadga qo'shilmaydi");
  assert.equal(contracts[0].type, ContractType.CUSTOM);

  await assert.rejects(promo.spin(club.id, null), (err) => err.response?.key === 'promo.alreadySpun');
  const again = await promo.status(club.id);
  assert.equal(again.spin.days, won.days, 'natija saqlanadi va qayta ko‘rsatiladi');
  assert.equal(notes.length, 1, 'superadminga bitta xabar');
});

test("bir vaqtda ikki marta bosilsa ham faqat bitta yutuq yoziladi", { timeout: 20000 }, async () => {
  const { promo } = services();
  const club = await paidClub();
  const results = await Promise.allSettled([promo.spin(club.id, null), promo.spin(club.id, null), promo.spin(club.id, null)]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  for (const r of results.filter((x) => x.status === 'rejected')) {
    assert.equal(r.reason.response?.key, 'promo.alreadySpun');
  }
  assert.equal(await database.getRepository(PromoSpin).count({ where: { clubId: club.id } }), 1);
  assert.equal(await database.getRepository(Contract).count({ where: { clubId: club.id } }), 1);
});

test("sinovdagi va bloklangan klub aylantira olmaydi; aksiya o'chiq bo'lsa ham yo'q", { timeout: 20000 }, async () => {
  const { promo } = services();
  const trial = await paidClub({ status: ClubStatus.TRIAL, subscriptionEndsAt: null, trialEndsAt: new Date(Date.now() + 5 * DAY) });
  const st = await promo.status(trial.id);
  assert.equal(st.eligible, false);
  assert.equal(st.reason, 'trial');
  await assert.rejects(promo.spin(trial.id, null), (err) => err.response?.key === 'promo.notEligibleTrial');

  const blocked = await paidClub({ status: ClubStatus.BLOCKED });
  await assert.rejects(promo.spin(blocked.id, null), (err) => err.response?.key === 'promo.notEligibleBlocked');
  assert.equal(await database.getRepository(PromoSpin).count({ where: [{ clubId: trial.id }, { clubId: blocked.id }] }), 0);

  const off = services(false).promo;
  const club = await paidClub();
  assert.deepEqual(await off.status(club.id), { active: false });
  await assert.rejects(off.spin(club.id, null), (err) => err.response?.key === 'promo.inactive');
});

test("obunasi tugagan, ilgari to'lagan klub ham qatnashadi — sovg'a bugundan hisoblanadi", { timeout: 20000 }, async () => {
  const { promo } = services();
  const club = await paidClub({ status: ClubStatus.EXPIRED, subscriptionEndsAt: new Date(Date.now() - 3 * DAY) });
  const t0 = Date.now();
  const won = await promo.spin(club.id, null);
  const after = await database.getRepository(Club).findOneBy({ id: club.id });
  assert.equal(after.status, ClubStatus.ACTIVE);
  const end = after.subscriptionEndsAt.getTime();
  assert.ok(end >= t0 + won.days * DAY && end <= Date.now() + won.days * DAY);
});

test("obuna tarixi: tarif, aksiya sovg'asi, administrator shartnomasi va sinov", { timeout: 20000 }, async () => {
  const { promo, clubs } = services();
  // Sinov yozuvi klub yaratilgandan sinov tugashigacha — bu yerda klub hozir yaratiladi
  const club = await paidClub({ trialEndsAt: new Date(Date.now() + 7 * DAY) });
  const plan = (await database.query(
    `INSERT INTO plans (code, "nameUz", "nameRu", "durationDays", price, tier) VALUES ($1, 'Oylik Pro', 'Месячный Pro', 30, 299000, 'pro') RETURNING id`,
    [`promo-test-${club.id}`],
  ))[0];
  const paid = await database.transaction((m) => clubs.applyContractInTransaction(m, club.id, {
    type: ContractType.MONTHLY, amount: 299000, durationDays: 30, notes: 'Hisob-faktura', tier: 'pro',
  }));
  await database.query(
    `INSERT INTO invoices ("clubId", "planId", "contractId", number, amount, status, "paidAt", "paymentMethod", "durationDays")
     VALUES ($1, $2, $3, $4, 299000, 'paid', now(), 'click', 30)`,
    [club.id, plan.id, paid.id, `INV-PROMO-${club.id}`],
  );
  await database.transaction((m) => clubs.applyContractInTransaction(m, club.id, {
    type: ContractType.CUSTOM, amount: 50000, durationDays: 10, notes: "qo'lda",
  }));
  const won = await promo.spin(club.id, null);

  const { entries, totals } = await promo.history(club.id);
  assert.deepEqual(entries.map((e) => e.kind), ['promo', 'manual', 'plan', 'trial'], 'eng yangisi birinchi');
  const [gift, manual, bought, trial] = entries;
  assert.equal(gift.days, won.days);
  assert.equal(gift.amount, 0);
  assert.equal(gift.prizeCode, `days-${won.days}`);
  assert.equal(manual.days, 10);
  assert.equal(manual.amount, 50000);
  assert.equal(bought.planNameUz, 'Oylik Pro');
  assert.equal(bought.invoiceNumber, `INV-PROMO-${club.id}`);
  assert.equal(bought.paymentMethod, 'click');
  assert.equal(bought.days, 30);
  assert.equal(trial.amount, 0);
  assert.equal(totals.paidDays, 40);
  assert.equal(totals.amount, 349000);
  assert.equal(totals.bonusDays, won.days + trial.days);
  // Davrlar ketma-ket: har biri oldingisi tugagan joydan boshlanadi
  assert.equal(manual.startDate.getTime(), bought.endDate.getTime());
  assert.equal(gift.startDate.getTime(), manual.endDate.getTime());
});
