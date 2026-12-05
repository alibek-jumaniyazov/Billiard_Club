/**
 * OFLAYN QOPLAMA (overlay) — navbatdagi amallarni EKRANDA ko'rsatish.
 *
 * Muammo: internet yo'q paytda kassir "O'yin boshlash" ni bosadi. So'rov
 * navbatga tushadi, lekin stollar ro'yxati keshdan kelgani uchun stol hamon
 * "bo'sh" bo'lib turadi. Kassir amal ishlamadi deb o'ylab, ikkinchi marta
 * bosadi — natijada ikkita sessiya navbatga tushadi.
 *
 * Yechim: ro'yxat ekranga chiqarilishidan oldin navbatdagi amallar ustiga
 * QOPLANADI. Kassir o'z amalining natijasini darhol ko'radi.
 *
 * YAGONA MANBA: qoplama alohida "soya holat" saqlamaydi — u har safar
 * NAVBATNING O'ZIDAN hisoblanadi. Amal serverga yuborilishi bilan navbatdan
 * chiqadi va qoplama ham o'z-o'zidan yo'qoladi, o'rniga serverdan kelgan
 * haqiqiy ma'lumot qoladi. Shu sababli ikki holat bir-biridan ayrila olmaydi.
 */

import type { BilliardTable, Session } from '../types';
import { computePlanEndMs, type SegmentLike } from '../utils/session';
import type { QueueEntry } from './queue';

/** Navbatdagi amal turi — `meta.kind` da saqlanadi */
export type OfflineOpKind =
  | 'session.start'
  | 'session.pause'
  | 'session.resume'
  | 'order.create'
  | 'session.end'
  | 'session.cancel'
  | 'session.transfer'
  | 'session.plan';

/** `meta` ning qoplama uchun ishlatiladigan maydonlari */
interface OpMeta {
  kind?: OfflineOpKind;
  tableId?: number;
  /** session.transfer uchun — maqsad stol */
  toTableId?: number;
  /** Navbat bog'liqlik kalitlari (queue.ts: `table:<id>`, `session:<ref>` ...) */
  deps?: unknown;
  /** Sessiyaga havola: server ID si (son) yoki `$local:<localId>` */
  sessionRef?: string;
  startTime?: string;
  pricePerHour?: number;
  customerName?: string | null;
  customerPhone?: string | null;
  notes?: string | null;
  plannedMinutes?: number | null;
  /** session.start / session.plan uchun — summa limiti (plannedMinutes bilan birga bo'lmaydi) */
  limitAmount?: number | null;
  /** session.start uchun — klub sozlamasidagi yaxlitlash qadami (0 — aniq summa) */
  roundingStep?: number;
  /** order.create uchun — buyurtma summasi */
  amount?: number;
  at?: string;
}

/**
 * Oflayn sessiyaning sintetik `id` si.
 *
 * MANFIY bo'lishi SHART: React kaliti sifatida noyob bo'lsin va serverdagi
 * haqiqiy ID bilan hech qachon to'qnashmasin. `seq` — IndexedDB ning
 * autoIncrement kaliti, ya'ni barqaror (qayta render da o'zgarmaydi).
 */
const syntheticId = (seq: number | undefined, localId: string): number =>
  seq !== undefined ? -seq : -(Math.abs(hash(localId)) % 1_000_000) - 1_000_000;

/** Barqaror kichik xesh — `seq` hali yozilmagan noyob holat uchun zaxira */
const hash = (value: string): number => {
  let h = 0;
  for (let i = 0; i < value.length; i += 1) h = (h * 31 + value.charCodeAt(i)) | 0;
  return h;
};

/** Sessiyaga havola satri: oflayn sessiya uchun `$local:...`, aks holda ID */
export const sessionRefOf = (session: Pick<Session, 'id' | 'offlineLocalId'>): string =>
  session.offlineLocalId ? `$local:${session.offlineLocalId}` : String(session.id);

/** Havola shu sessiyaga tegishlimi */
const refMatches = (ref: string | undefined, session: Session): boolean => {
  if (!ref) return false;
  if (ref.startsWith('$local:')) return session.offlineLocalId === ref.slice(7);
  return String(session.id) === ref;
};

/** ISO vaqt -> ms (buzuq yoki yo'q bo'lsa null) */
const parseMs = (value: string | null | undefined): number | null => {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
};

/**
 * O'YIN CHEKLOVI ("30 daqiqaga", "50 000 so'mga") — serverdagi qoidaning nusxasi
 * (server/src/modules/sessions/sessions.service.ts: isTimeUp, settleTimeUp,
 * refreshPlanEnd). Internetsiz amallardan keyin ham kassa server navbatni qabul
 * qilganda yozadigan holatni AYNAN ko'rsatsin: qachon to'xtagani, qancha hisoblangani.
 */

/** Cheklov tugagani uchun to'xtagan (to'lanmagan, hisob-kitob kutilmoqda) */
const isTimeUp = (session: Session): boolean => session.status === 'paused' && !!session.expiredAt;

/**
 * Cheklov holatini AMAL paytiga moslaydi (amaldan OLDIN):
 *  - to'xtagan o'yin, amal esa undan OLDIN bosilgan — to'xtash qaytariladi;
 *  - faol o'yin cheklovi amal paytigacha tugagan — AYNAN tugash paytida to'xtaydi.
 */
const settleTimeUp = (session: Session, atMs: number): void => {
  const expiredMs = isTimeUp(session) ? parseMs(session.expiredAt) : null;
  if (expiredMs !== null && atMs < expiredMs) {
    session.status = 'active';
    session.pausedAt = null;
    session.planEndsAt = session.expiredAt;
    session.expiredAt = null;
  }
  const endMs = session.status === 'active' ? parseMs(session.planEndsAt) : null;
  if (endMs !== null && endMs <= atMs) {
    const stoppedAt = session.planEndsAt as string;
    session.status = 'paused';
    session.pausedAt = stoppedAt;
    session.expiredAt = stoppedAt;
    session.planEndsAt = null;
  }
};

/** Sessiya segmentlari (server keshi) — summa limiti tugash paytini hisoblash uchun */
export type SegmentsOf = (session: Session) => SegmentLike[] | null;

/**
 * Cheklov tugaydigan paytni qayta hisoblaydi — o'yin vaqti yoki cheklovi o'zgargan
 * har amaldan keyin (boshlash, davom ettirish, uzaytirish, ko'chirish).
 * `floorMs` — amal payti: hisoblangan payt undan oldin chiqsa o'yin AMAL PAYTIDA
 * to'xtaydi (o'ynalgan vaqt hisobdan chiqmaydi). Pauzada va cheklovsiz — null.
 */
const refreshPlanEnd = (
  session: Session,
  floorMs: number,
  segmentsOf: SegmentsOf | undefined,
  fallbackPrice: number,
): void => {
  let planEndsAt: string | null = null;
  if (session.status === 'active' && (session.plannedMinutes != null || session.limitAmount != null)) {
    // Segmentlar faqat summa limitida kerak (oldingi stollar summasi, joriy narx)
    const segments = session.limitAmount != null
      ? withOfflineTransfers(session, segmentsOf?.(session) ?? null)
      : null;
    const endMs = computePlanEndMs(session, segments, fallbackPrice);
    if (endMs !== null) planEndsAt = new Date(Math.max(endMs, floorMs)).toISOString();
  }
  session.planEndsAt = planEndsAt;
};

/** Bo'sh (yangi boshlangan) sessiyaning to'liq shakli */
const makeSession = (
  table: BilliardTable,
  entry: QueueEntry,
  meta: OpMeta,
  nowIso: string,
): Session => ({
  id: syntheticId(entry.seq, entry.localId),
  clubId: table.clubId,
  tableId: table.id,
  userId: null,
  customerName: meta.customerName ?? null,
  customerPhone: meta.customerPhone ?? null,
  customerId: null,
  startTime: meta.startTime ?? nowIso,
  endTime: null,
  pausedAt: null,
  totalPausedMs: 0,
  plannedMinutes: meta.plannedMinutes ?? null,
  limitAmount: meta.limitAmount ?? null,
  pricePerHour: meta.pricePerHour ?? table.pricePerHour,
  durationMinutes: null,
  durationSeconds: null,
  tableAmount: 0,
  // Jonli summa shu qadam bilan yaxlitlanadi (utils/session.ts: sessionChargeAmount)
  roundingStep: meta.roundingStep ?? 0,
  tableRounding: 0,
  barAmount: 0,
  totalAmount: 0,
  status: 'active',
  paymentMethod: null,
  isPaid: false,
  adjustmentAmount: 0,
  adjustmentReason: null,
  notes: meta.notes ?? null,
  createdAt: meta.startTime ?? nowIso,
  updatedAt: nowIso,
  // Cheklov tugash payti boshlangandan keyin hisoblanadi (refreshPlanEnd)
  planEndsAt: null,
  expiredAt: null,
  // Bu belgi bo'yicha shu sessiyadagi barcha amallar navbat orqali
  // (`$local:` havolasi bilan) yuboriladi: serverda hali ID si yo'q
  offlineLocalId: entry.localId,
});

/**
 * Navbatdagi amallarni stollar ro'yxati ustiga qoplaydi.
 * Kirish massivlari O'ZGARTIRILMAYDI (yangi nusxa qaytadi).
 *
 * @param segmentsOf sessiyaning server segmentlari (kesh) — summa limitli o'yinning
 *                   oflayn amaldan keyingi tugash paytini aniq hisoblash uchun
 */
export const applyQueueToTables = (
  tables: BilliardTable[],
  entries: QueueEntry[],
  now: number = Date.now(),
  segmentsOf?: SegmentsOf,
): BilliardTable[] => {
  if (entries.length === 0) return tables;

  const nowIso = new Date(now).toISOString();
  // Amallar navbatga yozilgan TARTIBDA qo'llanadi (start -> pause -> resume)
  const ordered = [...entries].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));

  // Har bir stolning sessiyasini alohida nusxada olib boramiz
  const next: BilliardTable[] = tables.map((tbl) => ({
    ...tbl,
    sessions: tbl.sessions ? tbl.sessions.map((s) => ({ ...s })) : tbl.sessions,
  }));

  const tableById = new Map(next.map((tbl) => [tbl.id, tbl]));

  /** Havola bo'yicha faol sessiyani topish */
  const findSession = (ref: string | undefined): Session | null => {
    if (!ref) return null;
    for (const tbl of next) {
      const s = tbl.sessions?.[0];
      if (s && refMatches(ref, s)) return s;
    }
    return null;
  };

  /** Sessiya turgan stol narxi — segment va muhrlangan narx bo'lmagandagi zaxira */
  const tablePriceOf = (session: Session): number =>
    tableById.get(session.tableId)?.pricePerHour ?? 0;

  for (const entry of ordered) {
    /**
     * FAQAT kutayotgan (pending) amallar qoplanadi.
     *
     * XATO bo'lgan yozuv serverda bajarilMAGAN va qayta urinilmaguncha
     * bajarilMAYDI ham — uni ekranda "bajarilgan" qilib ko'rsatish kassirni
     * chalg'itardi (masalan xato bilan to'xtagan buyurtma bar summasiga
     * qo'shilib turardi). Bunday yozuvlar yuqoridagi qizil chiziq va
     * "Yuborilmagan amallar" oynasida ko'rinadi.
     */
    if (entry.status !== 'pending') continue;

    const meta = (entry.meta ?? {}) as OpMeta;

    switch (meta.kind) {
      case 'session.start': {
        const table = meta.tableId !== undefined ? tableById.get(meta.tableId) : undefined;
        // Stol allaqachon band bo'lsa qoplama qo'llanmaydi: server javobi
        // kelgan (yoki boshqa terminal boshlagan) — haqiqat ustun turadi
        if (!table || (table.sessions && table.sessions.length > 0)) break;
        const started = makeSession(table, entry, meta, nowIso);
        // "30 daqiqaga" boshlangan o'yin — tugash payti (server start() bilan bir xil)
        refreshPlanEnd(started, parseMs(started.startTime) ?? now, segmentsOf, table.pricePerHour);
        table.sessions = [started];
        table.status = 'busy';
        break;
      }

      case 'session.pause': {
        const session = findSession(meta.sessionRef);
        if (!session) break;
        const at = meta.at ?? nowIso;
        settleTimeUp(session, parseMs(at) ?? now);
        // Vaqti tugab to'xtagan o'yinga pauza ta'sir qilmaydi (server ham o'zgartirmaydi)
        if (isTimeUp(session) || session.status !== 'active') break;
        session.status = 'paused';
        session.pausedAt = at;
        // Pauzada tugash payti yo'q — davom ettirilganda qayta hisoblanadi
        session.planEndsAt = null;
        break;
      }

      case 'session.resume': {
        const session = findSession(meta.sessionRef);
        if (!session) break;
        const requestedMs = parseMs(meta.at) ?? now;
        settleTimeUp(session, requestedMs);
        // Vaqti tugagan o'yin oddiy "davom ettirish" bilan qaytmaydi — uzaytirish kerak
        if (isTimeUp(session) || session.status !== 'paused') break;
        // Pauza davomiyligi yig'indiga qo'shiladi — hisob formulasi
        // (utils/session.ts) undan keyin to'g'ri ishlaydi
        const pausedAtMs = parseMs(session.pausedAt);
        const resumedAtMs = pausedAtMs === null ? requestedMs : Math.max(requestedMs, pausedAtMs);
        if (pausedAtMs !== null) session.totalPausedMs += resumedAtMs - pausedAtMs;
        session.status = 'active';
        session.pausedAt = null;
        // Cheklovli o'yin: pauza qancha davom etgan bo'lsa, tugash payti shuncha suriladi
        refreshPlanEnd(session, resumedAtMs, segmentsOf, tablePriceOf(session));
        break;
      }

      case 'order.create': {
        const session = findSession(meta.sessionRef);
        if (!session || !meta.amount) break;
        session.barAmount = Number((session.barAmount + meta.amount).toFixed(2));
        break;
      }
      case 'session.end':
      case 'session.cancel': {
        // Oflayn hisob-kitob yoki bekor qilish: stol shu kassada darhol BO'SH
        // ko'rinadi (keyingi mehmonni oflayn ham joylashtirish mumkin).
        // Sessiya serverda hali ochiq bo'lsa ham qoplama uni yashiradi; navbat
        // yuborilgach serverning o'zi "yakunlangan/bekor" deb qaytaradi.
        const session = findSession(meta.sessionRef);
        if (!session) break;
        const owner = next.find((tbl) => tbl.sessions?.[0] === session);
        if (!owner) break;
        owner.sessions = [];
        owner.status = 'free';
        break;
      }

      case 'session.transfer': {
        // Oflayn ko'chirish: o'yin maqsad stolga darhol o'tadi, manba stol
        // bo'shaydi. Jonli summa uchun bo'linish nuqtasi yoziladi — eski stol
        // narxi shu paytgacha, yangisi shu paytdan (withOfflineTransfers).
        const session = findSession(meta.sessionRef);
        if (!session) break;
        const owner = next.find((tbl) => tbl.sessions?.[0] === session);
        const target = meta.toTableId !== undefined ? tableById.get(meta.toTableId) : undefined;
        // HAQIQAT USTUN: server allaqachon ko'chirgan (o'yin maqsad stolda),
        // o'yin boshqa kassada boshqa stolga ketgan yoki maqsad stol band —
        // qoplama qo'llanmaydi (navbatdagi amal serverda tekshiriladi)
        if (!owner || !target || owner === target || owner.id !== meta.tableId) break;
        if (target.sessions && target.sessions.length > 0) break;
        const at = meta.at ?? nowIso;
        // Vaqti tugab to'xtagan o'yin ko'chirilmaydi — server rad etadi (avval uzaytirish)
        settleTimeUp(session, parseMs(at) ?? now);
        if (isTimeUp(session)) break;
        // Pauzadagi o'yin faqat pauza ko'chirishdan KEYIN boshlangan bo'lsa
        // (server qoidasi bilan bir xil — sessions.service.ts: transfer)
        if (session.status === 'paused'
          && !(session.pausedAt && Date.parse(session.pausedAt) >= Date.parse(at))) break;
        const fromPrice = session.pricePerHour ?? owner.pricePerHour;
        session.offlineTransfers = [
          ...(session.offlineTransfers ?? []),
          {
            at,
            fromTableId: owner.id,
            toTableId: target.id,
            fromPricePerHour: fromPrice,
            // Server ko'chirish paytidagi stol narxini oladi — ekrandagi eng yangi qiymat
            toPricePerHour: target.pricePerHour,
            totalPausedMs: session.totalPausedMs || 0,
          },
        ];
        session.tableId = target.id;
        session.pricePerHour = target.pricePerHour;
        owner.sessions = [];
        owner.status = 'free';
        target.sessions = [session];
        target.status = 'busy';
        // Summa limiti: qolgan pul YANGI stol narxida vaqtga aylanadi
        refreshPlanEnd(session, parseMs(at) ?? now, segmentsOf, target.pricePerHour);
        break;
      }

      case 'session.plan': {
        // O'yin vaqti / summa limiti — server qoidasi: biri qo'yilsa ikkinchisi
        // tozalanadi, { plannedMinutes: null } — ikkalasi ham olib tashlanadi
        const session = findSession(meta.sessionRef);
        if (!session) break;
        const atMs = parseMs(meta.at) ?? now;
        settleTimeUp(session, atMs);
        // VAQTI TUGAGAN o'yin uzaytirildi (yoki cheklov olib tashlandi): o'yin AMAL
        // paytidan davom etadi, tugashdan beri o'tgan kutish hisoblanmaydi
        const stoppedMs = isTimeUp(session) ? parseMs(session.pausedAt) : null;
        if (stoppedMs !== null) {
          const resumedMs = Math.max(atMs, stoppedMs);
          session.totalPausedMs += resumedMs - stoppedMs;
          session.status = 'active';
          session.pausedAt = null;
          session.expiredAt = null;
        }
        const limit = meta.limitAmount ?? null;
        session.limitAmount = limit;
        session.plannedMinutes = limit !== null ? null : (meta.plannedMinutes ?? null);
        // Yangi cheklovning AYNAN tugash payti (pauzadagi o'yinda — davom ettirilganda)
        refreshPlanEnd(session, atMs, segmentsOf, tablePriceOf(session));
        break;
      }

      default:
        break;
    }
  }

  return next;
};

/** Ro'yxatda kamida bitta oflayn (serverda hali yo'q) sessiya bormi */
export const hasOfflineSession = (tables: BilliardTable[]): boolean =>
  tables.some((tbl) => tbl.sessions?.some((s) => !!s.offlineLocalId));

/**
 * Oflayn ko'chirilgan sessiyaning segmentlari — serverdagi transfer() bilan
 * AYNAN bir xil bo'linish (jonli summa, limit va oflayn chek shu bilan hisoblanadi).
 *
 * `base` — serverdan kelgan segmentlar keshi (bo'lmasa yoki bo'sh bo'lsa
 * boshlanishdan bitta ochiq segment olinadi: oflayn boshlangan yoki eski
 * segmentlarsiz sessiya — server ham aynan shunday retrospektiv segment yozadi).
 * Har ko'chirishda ochiq segment o'sha paytda yopiladi; uning pauzasi —
 * ko'chirish paytidagi jami pauzadan yopiq segmentlar pauzasi ayirilgani
 * (server invarianti: pauza segment chegarasidan oshmaydi).
 *
 * Kirish massivlari O'ZGARTIRILMAYDI. Ko'chirish bo'lmasa `base` qaytadi.
 */
export const withOfflineTransfers = (
  session: Pick<Session, 'startTime' | 'offlineTransfers'>,
  base: SegmentLike[] | null,
): SegmentLike[] | null => {
  const moves = session.offlineTransfers;
  if (!moves || moves.length === 0) return base;

  const segments: SegmentLike[] = base && base.length > 0
    ? base.map((seg) => ({ ...seg }))
    : [{
        tableId: moves[0].fromTableId,
        pricePerHour: moves[0].fromPricePerHour,
        startedAt: session.startTime,
        endedAt: null,
        pausedMs: 0,
      }];

  for (const move of moves) {
    const open = segments.find((seg) => !seg.endedAt);
    if (!open) break;
    const closedPausedMs = segments.reduce(
      (sum, seg) => (seg.endedAt ? sum + (seg.pausedMs || 0) : sum),
      0,
    );
    open.endedAt = move.at;
    open.pausedMs = Math.max(0, move.totalPausedMs - closedPausedMs);
    segments.push({
      tableId: move.toTableId,
      pricePerHour: move.toPricePerHour,
      startedAt: move.at,
      endedAt: null,
      pausedMs: 0,
    });
  }
  return segments;
};

/**
 * Shu sessiya yoki stol(lar) bo'yicha navbatda HALI YUBORILMAGAN amal bormi.
 *
 * Bor bo'lsa YANGI amal ham (internet bo'lsa ham) navbat orqali yuboriladi:
 * aks holda u navbatdagi eski amaldan OLDIN serverga yetib, tartib buzilardi —
 * masalan oflayn ko'chirish yoki bar buyurtmasi yuborilmay turib hisob-kitob
 * yopilardi va kechikkan amal "sessiya tugagan" xatosi bilan qolardi.
 *
 * Faqat `pending` yozuvlar hisobga olinadi: XATO bo'lgan yozuvni server
 * allaqachon rad etgan, server holati to'g'ri — onlayn amal uni kutmaydi.
 * Moslik `meta.deps` bo'yicha; u yo'q (eski) yozuvlarda — meta maydonlari.
 */
export const hasPendingOps = (
  entries: QueueEntry[],
  session: Pick<Session, 'id' | 'offlineLocalId'> | null,
  tableIds: number[] = [],
): boolean => {
  const ref = session ? sessionRefOf(session) : null;
  const keys = new Set<string>(tableIds.map((id) => `table:${id}`));
  if (ref) keys.add(`session:${ref}`);
  return entries.some((entry) => {
    if (entry.status !== 'pending') return false;
    const meta = (entry.meta ?? {}) as OpMeta;
    if (Array.isArray(meta.deps)) {
      return meta.deps.some((dep) => typeof dep === 'string' && keys.has(dep));
    }
    return (ref !== null && meta.sessionRef === ref)
      || (meta.tableId !== undefined && tableIds.includes(meta.tableId))
      || (meta.toTableId !== undefined && tableIds.includes(meta.toTableId));
  });
};
