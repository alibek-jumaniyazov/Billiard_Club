import { memo, useEffect, useId, useMemo, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { App, Button, Dropdown, Tooltip } from 'antd';
import {
  BellOutlined, BulbFilled, BulbOutlined, CalendarOutlined, CaretRightOutlined, ClockCircleOutlined, CloseCircleOutlined,
  CloudSyncOutlined, CoffeeOutlined, DollarOutlined, EllipsisOutlined, FieldTimeOutlined,
  HistoryOutlined, HourglassOutlined, PauseCircleOutlined, PlayCircleOutlined, StopOutlined, SwapOutlined,
  SyncOutlined, UserOutlined, WalletOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { ElapsedTime, MoneyText, StatusTag, useNow } from '../../components/ui';
import { useCurrency } from '../../context/AppSettingsContext';
import { TOKENS } from '../../theme/tokens';
import type { BilliardTable, Session, SessionPlanPayload } from '../../types';
import { formatClock, formatElapsed, formatNumber } from '../../utils/format';
import '../../styles/pool-table.css';
import {
  round2, sessionChargeAmount, sessionElapsedMs, sessionLimitLeftMs, timingAt, type SegmentLike,
} from '../../utils/session';

// Only these leaf components tick; card order and page state stay stable.
// Stol summasi yaxlitlash yoqilgan bo'lsa yaxlit (kassaga tushadigan) qiymatda
const LiveAmount = memo(({ session, fallbackPrice, segments, offsetMs, currency, size = 'lg' }: {
  session: Session; fallbackPrice: number; segments: SegmentLike[] | null; offsetMs: number; currency: string;
  size?: 'md' | 'lg';
}) => {
  const now = useNow();
  const amount = sessionChargeAmount(session, fallbackPrice, now + offsetMs, segments) + (session.barAmount || 0);
  return <MoneyText amount={amount} currency={currency} size={size} color={TOKENS.color.text.primary} />;
});
LiveAmount.displayName = 'LiveAmount';

/**
 * "Vaqt tugadi" ovozli signali — WebAudio bilan (fayl yuklanmaydi). Har bir
 * CHEKLOV uchun sahifa umrida BIR MARTA chalinadi; brauzer ovozni bloklasa
 * jim qoladi — qizil belgi baribir ko'rinib turadi.
 *
 * Kalitda cheklovning o'zi ham bor (tugash payti, eski o'yinda — vaqt yoki summa):
 * mijoz "yana 20 mingga" yoki "+30 daqiqa" deb uzaytirsa, YANGI chegara tugaganda
 * signal qayta chalinadi. Faqat sessiya ID si bo'lganida ikkinchi marta jim qolardi.
 */
const notifiedPlans = new Set<string>();
/** Sahifa ochilganda shundan oldin tugagan stollar uchun signal chalinmaydi */
const TIME_UP_SOUND_WINDOW_MS = 2 * 60_000;

/** ISO vaqt -> ms (yo'q yoki buzuq bo'lsa null) */
const parseMs = (value: string | null | undefined): number | null => {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
};

/**
 * Berilgan paytga (server soati bo'yicha) yetilganmi. Karta har soniyada qayta
 * chizilmaydi — faqat AYNAN shu paytda bitta taymer uni qayta chizadi (o'yin
 * cheklovi tugashi: stol shu soniyada "vaqt tugadi" holatiga o'tadi).
 */
const useReachedAt = (targetMs: number | null, offsetMs: number): boolean => {
  const [tick, setTick] = useState(0);
  const reached = targetMs !== null && Date.now() + offsetMs >= targetMs;
  useEffect(() => {
    if (targetMs === null || reached) return undefined;
    const delay = Math.min(Math.max(0, targetMs - (Date.now() + offsetMs)) + 20, 2_147_000_000);
    const timer = window.setTimeout(() => setTick((n) => n + 1), delay);
    return () => window.clearTimeout(timer);
  }, [targetMs, offsetMs, reached, tick]);
  return reached;
};
const playTimeUpSound = () => {
  try {
    const Ctx = window.AudioContext
      ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const tone = (freq: number, start: number, duration: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, ctx.currentTime + start);
      gain.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + start + duration);
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + start);
      osc.stop(ctx.currentTime + start + duration + 0.05);
    };
    tone(880, 0, 0.18);
    tone(880, 0.25, 0.18);
    tone(1175, 0.5, 0.32);
    window.setTimeout(() => void ctx.close().catch(() => undefined), 1500);
  } catch {
    /* ovoz bloklangan yoki qo'llab-quvvatlanmaydi */
  }
};

/**
 * O'yin vaqti cheklovi nishoni: "Qoldi 00:12:30" yoki "Vaqt tugadi 21:30 · to'lanmagan"
 * (har soniyada faqat shu barg qayta chiziladi).
 *
 * Ikki xil cheklov bitta ko'rinishda:
 *  - belgilangan vaqt (plannedMinutes) — o'tgan faol vaqt bilan solishtiriladi;
 *  - summa limiti (limitAmount) — qolgan pul JORIY narx bo'yicha vaqtga
 *    aylanadi (utils/session.ts: sessionLimitLeftMs), shuning uchun transferdan
 *    keyin ham to'g'ri. Narx 0 bo'lsa limitga yetilmaydi — nishon ko'rinmaydi.
 * Cheklov tugaganda o'yin avtomatik to'xtaydi (`timeUpMs`). Yangi qoida joriy
 * qilinishidan oldin boshlangan o'yin (`planEndsAt` yo'q) esa avvalgidek davom etadi —
 * unda "Vaqt tugadi +00:02:15" va signal.
 */
const PlannedBadge = memo(({ session, segments, fallbackPrice, offsetMs, timeUpMs = null }: {
  session: Session; segments: SegmentLike[] | null; fallbackPrice: number; offsetMs: number;
  /** O'yin cheklov tugagani uchun to'xtagan payt — nishon "Vaqt tugadi 21:30" bo'ladi */
  timeUpMs?: number | null;
}) => {
  const { t } = useTranslation();
  const now = useNow();
  const isLimit = session.limitAmount != null;
  const leftMs = isLimit
    ? sessionLimitLeftMs(session, fallbackPrice, now + offsetMs, segments)
    : (session.plannedMinutes ?? 0) * 60_000 - sessionElapsedMs(session, now + offsetMs);
  const expired = leftMs !== null && leftMs <= 0;
  // Avtomatik to'xtamaydigan (eski) o'yin — signal shu yerda; yangisi kartada (timeUpMs)
  const legacy = session.status === 'active' && !session.planEndsAt;
  const planKey = `${session.id}|${session.plannedMinutes ?? ''}|${session.limitAmount ?? ''}`;
  useEffect(() => {
    if (!expired || !legacy || notifiedPlans.has(planKey)) return;
    notifiedPlans.add(planKey);
    playTimeUpSound();
  }, [expired, legacy, planKey]);
  if (timeUpMs !== null) {
    return (
      <span className="table-plan-badge is-time-up" role="status">
        <BellOutlined />{t('tables.timeUpBadge', { time: formatClock(timeUpMs) })}
      </span>
    );
  }
  if (leftMs === null) return null;
  return (
    <span className={`table-plan-badge${expired ? ' is-expired' : leftMs <= 5 * 60_000 ? ' is-soon' : ''}`} role="status">
      {expired ? <BellOutlined /> : <HourglassOutlined />}
      {expired
        ? t(isLimit ? 'tables.limitExpired' : 'tables.planExpired', { time: formatElapsed(-leftMs) })
        : t('tables.planLeft', { time: formatElapsed(leftMs) })}
    </span>
  );
});
PlannedBadge.displayName = 'PlannedBadge';

export interface TableCardProps {
  /**
   * 'card' — keng karta (standart); 'row' — ixcham qator: telefonda va ko'p
   * stolli klublarda butun zal bitta ekranga sig'adi. Mantiq bir xil, faqat
   * joylashuv boshqacha.
   */
  variant?: 'card' | 'row';
  table: BilliardTable;
  focused?: boolean;
  session: Session | null;
  segments: SegmentLike[] | null;
  offsetMs: number;
  online: boolean;
  /**
   * Chiroq shu kompyuterdagi markaz orqali boshqariladi (desktop dastur) —
   * internetsiz ham chiroq tugmasi ishlaydi
   */
  lightLocal?: boolean;
  pending: boolean;
  lightPending?: boolean;
  /** Hisob-kitob tugmasi (admin, kassir, operator) */
  canCheckout: boolean;
  /**
   * O'yinni bekor qilish menyusi — admin va kassir (operatorga server ham ruxsat bermaydi).
   * Berilmasa `canCheckout` ga teng.
   */
  canCancelGames?: boolean;
  canManage: boolean;
  /** Eng yaqin bron yorlig'i ("Bron 21:00 · Aziza") — bo'lsa kartada ko'rinadi */
  reservation?: string;
  onStart: (table: BilliardTable) => void;
  /** Bar (tarif imkoniyati) — berilmasa buyurtma tugmasi ko'rinmaydi */
  onOrder?: (table: BilliardTable) => void;
  onTransfer: (table: BilliardTable) => void;
  onCheckout: (table: BilliardTable) => void;
  onPauseResume: (session: Session, table: BilliardTable) => void;
  onCancel: (session: Session, table: BilliardTable) => void;
  onLightToggle?: (table: BilliardTable, on: boolean) => void;
  onLightAuto?: (table: BilliardTable) => void;
  /**
   * Chiroq holati FAQAT ko'rsatiladi (operator): qo'lda boshqaruv tugmasi yo'q, stol
   * ustida yoniq/o'chiq belgisi chiqadi — chiroq o'yin bilan avtomatik boshqariladi
   */
  lightReadOnly?: boolean;
  /**
   * O'yin vaqti cheklovini o'zgartirish: "+30 daqiqa", summa limitini oshirish
   * yoki `{ plannedMinutes: null }` — cheklovni olib tashlash
   */
  onPlanChange?: (session: Session, plan: SessionPlanPayload) => void;
  /** Summa limitini qo'yish/o'zgartirish oynasini ochish */
  onLimitEdit?: (table: BilliardTable) => void;
}

/*
 * STOL CHIZMASI (styles/pool-table.css). Faqat bezak — ekran o'quvchilardan yashirin.
 *  PoolFrame    — 4 ta yog'och bort (burchakda 45° ulangan), sadaf nishonlar,
 *                 6 ta luza (latun quyma + chuqurlik)
 *  PoolCushions — mato chetidagi rezina bortlar, luzalar oldida qiya "jag'lar"
 *  PoolRack     — bo'sh stolda terilgan piramida (rus billiardi): 15 ta shar
 */
const PoolFrame = memo(() => (
  <span className="pool-card__frame" aria-hidden>
    <i className="pool-rail is-top" />
    <i className="pool-rail is-bottom" />
    <i className="pool-rail is-left" />
    <i className="pool-rail is-right" />
    <i className="pool-sights is-long" />
    <i className="pool-sights is-short" />
    <i className="pool-pocket is-tl" />
    <i className="pool-pocket is-tm" />
    <i className="pool-pocket is-tr" />
    <i className="pool-pocket is-bl" />
    <i className="pool-pocket is-bm" />
    <i className="pool-pocket is-br" />
  </span>
));
PoolFrame.displayName = 'PoolFrame';

const PoolCushions = memo(() => (
  <span className="pool-card__cushions" aria-hidden>
    <i className="is-t1" />
    <i className="is-t2" />
    <i className="is-b1" />
    <i className="is-b2" />
    <i className="is-l" />
    <i className="is-r" />
  </span>
));
PoolCushions.displayName = 'PoolCushions';

/** Piramida: uchi bosh tomonga qaragan, belgida (spot) turadi; yonida biton */
const RACK_R = 3.7;
const RACK_STEP = RACK_R * 2 + 0.35;
const RACK_BALLS = Array.from({ length: 5 }, (_, col) =>
  Array.from({ length: col + 1 }, (_, i) => ({
    x: RACK_R + col * RACK_STEP * 0.866,
    y: 20 + (i - col / 2) * RACK_STEP,
  }))).flat();
const PoolRack = memo(() => {
  // Har bir kartada o'z gradient id si (bir sahifada o'nlab stol bo'ladi)
  const gradientId = `pool-ball-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return (
    <>
      <span className="pool-card__cue" aria-hidden />
      <svg className="pool-card__rack" viewBox="0 0 36 40" width="36" height="40" aria-hidden focusable="false">
        <defs>
          <radialGradient id={gradientId} cx="38%" cy="32%" r="70%">
            <stop offset="0" stopColor="#fffdf6" />
            <stop offset=".38" stopColor="#f2e9d4" />
            <stop offset=".78" stopColor="#cbbd9c" />
            <stop offset="1" stopColor="#8c7c5e" />
          </radialGradient>
        </defs>
        {RACK_BALLS.map((b, i) => (
          <g key={i}>
            <circle cx={b.x + 0.7} cy={b.y + 1.1} r={RACK_R + 0.2} fill="rgba(0,0,0,.38)" />
            <circle cx={b.x} cy={b.y} r={RACK_R} fill={`url(#${gradientId})`} />
            <circle cx={b.x - 1.2} cy={b.y - 1.3} r={0.85} fill="#fff" opacity={0.9} />
          </g>
        ))}
      </svg>
    </>
  );
});
PoolRack.displayName = 'PoolRack';

const TableCard = memo(({
  variant = 'card', table, focused, session, segments, offsetMs, online, lightLocal, pending, lightPending, canCheckout,
  canCancelGames = canCheckout, canManage, reservation,
  onStart, onOrder, onTransfer, onCheckout, onPauseResume, onCancel, onLightToggle, onLightAuto, onPlanChange, onLimitEdit,
  lightReadOnly,
}: TableCardProps) => {
  const { t, i18n } = useTranslation();
  const ru = i18n.language.startsWith('ru');
  const { modal } = App.useApp();
  const currency = useCurrency();
  const isBusy = table.status === 'busy';
  /*
   * O'YIN CHEKLOVI TUGADI ("30 daqiqaga", "50 000 so'mga"): o'yin avtomatik to'xtagan —
   * stol chirog'i o'chgan, taymer va summa tugash soniyasida muzlagan, stol TO'LANMAGAN
   * holda hisob-kitobni kutadi (miltillaydi). Server to'xtatgan (`expiredAt`) yoki
   * tugash payti hozirgina o'tgan (server holati keyingi yangilanishda keladi) — karta
   * AYNAN shu soniyada qayta chiziladi. Davom ettirish faqat uzaytirish bilan.
   */
  const planEndsAtMs = session?.status === 'active' ? parseMs(session.planEndsAt) : null;
  const planReached = useReachedAt(planEndsAtMs, offsetMs);
  const timeUpMs = !session ? null
    : session.status === 'paused' && session.expiredAt ? parseMs(session.expiredAt)
      : planReached ? planEndsAtMs : null;
  const isTimeUp = isBusy && timeUpMs !== null;
  // HISOB KO'RINISHI: vaqti tugagan o'yin tugash paytida muzlagan (timingAt). Sekundlik
  // taymer keyingi "tik"ini kutmaydi — karta almashgan soniyadanoq 30:00 va to'liq summa
  // (aks holda bir soniyagacha "Vaqt tugadi" yonida 29:59 / kamroq summa turardi)
  const billedSession = useMemo(
    () => (session && timeUpMs !== null ? timingAt(session, timeUpMs) : session),
    [session, timeUpMs],
  );
  const timeUpSessionId = isTimeUp ? session?.id ?? null : null;
  useEffect(() => {
    if (timeUpMs === null || timeUpSessionId === null) return;
    const key = `${timeUpSessionId}|${timeUpMs}`;
    if (notifiedPlans.has(key)) return;
    notifiedPlans.add(key);
    // Sahifa ochilganda ancha oldin tugagan stollar uchun chalinmaydi — faqat hozirgisi
    if (Date.now() + offsetMs - timeUpMs <= TIME_UP_SOUND_WINDOW_MS) playTimeUpSound();
  }, [timeUpMs, timeUpSessionId, offsetMs]);
  const isPaused = session?.status === 'paused';
  const isOfflineSession = !!session?.offlineLocalId;
  // Serverga hali yetmagan o'zgarish bor: oflayn boshlangan yoki oflayn ko'chirilgan o'yin
  const isQueuedSession = isOfflineSession || !!session?.offlineTransfers?.length;
  // O'yin vaqti cheklovi bormi: belgilangan vaqt yoki summa limiti
  const hasPlan = !!session && (!!session.plannedMinutes || session.limitAmount != null);
  // Internet yo'q yoki sessiya hali serverda yo'q — hisob-kitob oynasida eslatma uchun
  const offlineBlocked = !online || isOfflineSession;
  // Hisob-kitob, ko'chirish, bekor qilish va vaqt/limit oflayn ham ishlaydi
  // (offline/pos.ts) — tugmalar bloklanmaydi. Kassir chegarasi (barsiz va
  // 10 daqiqagacha) bosilgan payt bo'yicha; server o'sha payt bo'yicha qayta tekshiradi.
  const canCancel = canManage || (!!session &&
    (session.barAmount ?? 0) <= 0 && sessionElapsedMs(session, Date.now() + offsetMs) <= 600_000);
  const hasLight = !!onLightToggle && table.lightControl === true;
  const lightFresh = table.lightFreshUntil && Date.parse(table.lightFreshUntil) > Date.now() + offsetMs;
  // Chiroqni boshqarish mumkinmi: internet bor yoki markaz shu kompyuterda
  const lightOnline = online || lightLocal === true;
  const lightState = lightOnline && lightFresh && !table.lightError ? table.lightState ?? null : null;
  const lightError = table.lightError ?? null;
  const lightOverride = !!table.lightOverrideUntil && new Date(table.lightOverrideUntil).getTime() > Date.now() + offsetMs;
  const lightTarget = (lightOverride ? (table.lightOverrideOn ?? null) : null) ?? lightState ?? false;
  const lightLabel = lightError ? `${t('tables.lightsStateError')}: ${lightError}`
    : lightState === true ? t('tables.lightsStateOn')
      : lightState === false ? t('tables.lightsStateOff') : t('tables.lightsStateUnknown');
  const lightHint = lightState === null && !lightError
    ? t(lightTarget ? 'tables.lightsStateUnknownOffHint' : 'tables.lightsStateUnknownOnHint')
    : t(lightTarget ? 'tables.lightsToggleOff' : 'tables.lightsToggleOn');
  // Faqat ko'rsatkich (operator): bosilmaydi, chiroq o'yin bilan avtomatik boshqariladi
  const showLamp = lightReadOnly === true && !hasLight && table.lightControl === true;
  const lampState: 'on' | 'off' | 'unknown' | 'error' = lightError && lightOnline ? 'error'
    : lightState === true ? 'on' : lightState === false ? 'off' : 'unknown';
  const lampTitle = `${t(`tables.lamp_${lampState}`)} · ${t('tables.lampAuto')}`;

  const confirmCancel = () => {
    if (!session || !canCancelGames || !canCancel || pending) return;
    modal.confirm({
      title: t('tables.cancelConfirmTitle'),
      content: online ? t('tables.cancelConfirmDesc') : `${t('tables.cancelConfirmDesc')} ${t('offline.cancelOfflineNote')}`,
      okText: t('common.yes'), cancelText: t('common.no'), okButtonProps: { danger: true },
      onOk: () => onCancel(session, table),
    });
  };
  const toggleLight = () => {
    if (!lightOnline || lightPending) return;
    if (isBusy && lightTarget) {
      modal.confirm({
        title: ru ? 'Выключить свет на занятом столе?' : 'O‘yin ketayotgan stolda chiroq o‘chirilsinmi?',
        content: ru ? 'Игра и расчёт времени продолжатся. Чтобы вернуть управление по игре, выберите «Авто».'
          : 'O‘yin va vaqt hisobi davom etadi. O‘yinga mos boshqaruvni qaytarish uchun «Avto» ni tanlang.',
        okText: t('common.yes'), cancelText: t('common.no'),
        onOk: () => onLightToggle?.(table, false),
      });
    } else onLightToggle?.(table, !lightTarget);
  };
  // O'yin vaqti cheklovi: belgilangan vaqt yoki summa limiti (bittasi). Vaqti tugab
  // to'xtagan o'yin ham shu bilan davom ettiriladi ("Uzaytirish")
  const planItems = isBusy && session && onPlanChange ? (() => {
      const limit = session.limitAmount ?? null;
      // JORIY narx: ochiq segment (transferdan keyin yangi stol), bo'lmasa muhrlangan narx
      const price = segments?.find((seg) => !seg.endedAt)?.pricePerHour
        ?? session.pricePerHour ?? table.pricePerHour;
      // Asos bosilgan PAYTDA hisoblanadi (karta har soniyada qayta chizilmaydi)
      const extend = (minutes: number) => {
        // Limitli o'yin PULDA o'lchanadi: qo'shilgan daqiqalar joriy narxda pulga
        // aylanib limitga qo'shiladi — limit vaqtga almashib qolmaydi
        if (limit !== null) {
          onPlanChange(session, { limitAmount: round2(limit + (price * minutes) / 60) });
          return;
        }
        // Cheklangan o'yinga plan ustiga, cheklanmaganga hozirgi vaqtdan qo'shiladi
        const base = session.plannedMinutes
          ?? Math.ceil(sessionElapsedMs(session, Date.now() + offsetMs) / 60_000);
        onPlanChange(session, { plannedMinutes: Math.min(1440, base + minutes) });
      };
      // Bepul stolga ko'chirilgan limitli o'yin: daqiqani pulga aylantirib bo'lmaydi
      const extendBlocked = pending || (limit !== null && !(price > 0));
      return [
        { key: 'plan-30', icon: <FieldTimeOutlined />, label: t('tables.planAdd30'),
          disabled: extendBlocked, onClick: () => extend(30) },
        { key: 'plan-60', icon: <FieldTimeOutlined />, label: t('tables.planAdd60'),
          disabled: extendBlocked, onClick: () => extend(60) },
        ...(onLimitEdit ? [{ key: 'limit', icon: <WalletOutlined />, label: t('tables.limitEdit'),
          disabled: pending || !(price > 0), onClick: () => onLimitEdit(table) }] : []),
        ...(session.plannedMinutes || limit !== null ? [{ key: 'plan-off', icon: <StopOutlined />,
          label: t(limit !== null ? 'tables.limitRemove' : 'tables.planRemove'),
          disabled: pending, onClick: () => onPlanChange(session, { plannedMinutes: null }) }] : []),
      ];
    })() : [];
  const moreItems = [
    ...(isBusy && session ? [{ key: 'transfer', icon: <SwapOutlined />,
      label: <Tooltip title={isTimeUp ? t('tables.timeUpTransferHint') : isPaused ? t('tables.transferPausedHint') : undefined}>
        <span>{t('tables.transfer')}</span></Tooltip>,
      disabled: isPaused || isTimeUp || pending, onClick: () => onTransfer(table) }] : []),
    ...(hasLight && lightOverride && onLightAuto ? [{ key: 'light-auto', icon: <SyncOutlined />,
      label: t('tables.lightsOverrideAuto'), disabled: !lightOnline || lightPending, onClick: () => onLightAuto(table) }] : []),
    ...planItems,
    ...(isBusy && session && canCancelGames ? [{ key: 'cancel', icon: <CloseCircleOutlined />, danger: true,
      label: <Tooltip title={!canCancel ? t('tables.cancelNeedsAdmin') : undefined}><span>{t('tables.cancelTooltip')}</span></Tooltip>,
      disabled: !canCancel || pending, onClick: confirmCancel }] : []),
  ];

  const stateClass = isBusy ? isTimeUp ? 'is-time-up' : isPaused ? 'is-paused' : 'is-busy' : 'is-free';
  const displayName = table.name || `${t('common.table')} ${table.number}`;
  /*
   * Pauza/davom ettirish tugmasi o'rnida: vaqti tugagan o'yinda — "Uzaytirish" menyusi
   * (+30 daqiqa, +1 soat, limit, cheklovni olib tashlash). Oddiy davom ettirish
   * cheklovi tugagan o'yinni qaytarmaydi (server ham rad etadi).
   */
  const pauseControl = !session ? null : isTimeUp ? (planItems.length > 0 && (
    <Dropdown menu={{ items: planItems }} trigger={['click']} placement="bottomLeft">
      <Tooltip title={t('tables.timeUpExtendHint')}>
        <Button className="table-extend-btn" icon={<FieldTimeOutlined />} loading={pending}
          aria-label={t('tables.timeUpExtend')} />
      </Tooltip>
    </Dropdown>
  )) : (
    <Tooltip title={t(isPaused ? 'tables.resume' : 'tables.pause')}>
      <Button icon={isPaused ? <CaretRightOutlined /> : <PauseCircleOutlined />} loading={pending}
        aria-label={t(isPaused ? 'tables.resume' : 'tables.pause')} onClick={() => onPauseResume(session, table)} />
    </Tooltip>
  );
  const timeUpClock = timeUpMs !== null ? formatClock(timeUpMs) : '';
  const rowLamp = showLamp && (lampState === 'on' || lampState === 'error') && <Tooltip title={lampTitle}>
    <em className={`table-lamp is-${lampState}`} role="img" aria-label={lampTitle}>
      {lampState === 'on' ? <BulbFilled /> : <BulbOutlined />}{t(`tables.lamp_${lampState}`)}
    </em>
  </Tooltip>;
  const lightButton = hasLight && <Tooltip title={`${lightLabel} · ${lightHint}`}><Button type="text" icon={<BulbOutlined />}
    loading={lightPending} disabled={!lightOnline}
    className={lightError ? 'has-light-error' : lightState ? 'is-light-on' : ''}
    aria-label={`${lightLabel} · ${lightHint}`} onClick={toggleLight} /></Tooltip>;

  if (variant === 'row') {
    return (
      <div id={`workspace-table-${table.id}`} tabIndex={focused ? -1 : undefined}
        className={`table-row ${stateClass}${focused ? ' is-focused' : ''}`}>
        <span className="pool-ball is-sm table-row__num" aria-label={`${t('common.table')} ${table.number}`}>{table.number}</span>
        <div className="table-row__info">
          <strong title={displayName}>{displayName}</strong>
          {isBusy && session ? <span>
            <UserOutlined />{session.customerName || t('tables.guest')}
            <em><ClockCircleOutlined />{formatClock(session.startTime)}</em>
            {session.barAmount > 0 && <em><CoffeeOutlined />{formatNumber(session.barAmount)}</em>}
            {isQueuedSession && <em className="is-warning"><CloudSyncOutlined />{t('offline.queuePending')}</em>}
            {session.limitAmount != null && <em className="is-limit"><WalletOutlined />{t('tables.limitBadge', { amount: formatNumber(session.limitAmount) })}</em>}
            {hasPlan || isTimeUp ? <PlannedBadge session={session} segments={segments} fallbackPrice={table.pricePerHour}
              offsetMs={offsetMs} timeUpMs={isTimeUp ? timeUpMs : null} /> : null}
            {reservation && <em className="is-reservation"><CalendarOutlined />{reservation}</em>}
            {rowLamp}
          </span> : <span>
            {formatNumber(table.pricePerHour)} {currency} / {t('tables.perHour')}
            {reservation && <em className="is-reservation"><CalendarOutlined />{reservation}</em>}
            {rowLamp}
          </span>}
        </div>
        <div className="table-row__live">
          {isBusy && session ? <>
            <ElapsedTime from={session.startTime} computeMs={(now) => sessionElapsedMs(billedSession ?? session, now + offsetMs)}
              paused={isPaused || isTimeUp}
              style={{ fontSize: 17, fontWeight: 650, color: isTimeUp ? TOKENS.color.semantic.error
                : isPaused ? TOKENS.color.semantic.warning : TOKENS.color.text.primary }} />
            <LiveAmount session={billedSession ?? session} fallbackPrice={table.pricePerHour} segments={segments}
              offsetMs={offsetMs} currency={currency} size="md" />
          </> : isBusy ? <span className="table-row__muted">{t('tables.sessionUnavailable')}</span>
            : <StatusTag status="free" label={t('status.free')} />}
        </div>
        <div className="table-row__actions">
          {isBusy && session ? <>
            {pauseControl}
            {onOrder && <Tooltip title={t('tables.addOrder')}>
              <Button icon={<CoffeeOutlined />} aria-label={t('tables.addOrder')} onClick={() => onOrder(table)} />
            </Tooltip>}
            {lightButton}
            {moreItems.length > 0 && <Dropdown menu={{ items: moreItems }} trigger={['click']} placement="bottomRight">
              <Button icon={<EllipsisOutlined />} aria-label={t('tables.moreActions')} />
            </Dropdown>}
            {canCheckout && <Tooltip title={offlineBlocked ? t('offline.checkoutOfflineTitle')
              : isTimeUp ? t('tables.timeUpUnpaid') : undefined}>
              <Button className={`table-row__primary${isTimeUp ? ' is-due' : ''}`} type="primary" icon={<DollarOutlined />}
                disabled={pending} onClick={() => onCheckout(table)}>{t('tables.end')}</Button>
            </Tooltip>}
          </> : isBusy ? null : <>
            {lightButton}
            <Button className="table-row__primary" type="primary" ghost icon={<PlayCircleOutlined />} onClick={() => onStart(table)}>{t('tables.start')}</Button>
          </>}
        </div>
        {hasLight && lightError && <p className="table-row__warning" title={lightError}><BulbOutlined />{t('tables.lightAttention')}</p>}
      </div>
    );
  }

  /*
   * KARTA = HAQIQIY BILLIARD STOLI (yuqoridan ko'rinish): yong'oq yog'och bortlar,
   * sadaf nishonlar, latun quymali 6 ta luza, rezina bortlar va mato. Mato yorug'ligi
   * chiroq holatini takrorlaydi: band — tepadagi chiroqlar yoniq (iliq nur), bo'sh —
   * o'chiq (xira, ustida piramida terilgan). Stol raqami billiard shari: bo'sh — oq,
   * o'yinda — sariq, pauza — to'q sariq.
   */
  return (
    <div id={`workspace-table-${table.id}`} tabIndex={focused ? -1 : undefined}
      className={`pool-card ${stateClass}${focused ? ' is-focused' : ''}`}>
      <div className="pool-card__table">
        <PoolFrame />
        {/* Bo'sh stol matosi bosiladi — "stolga bosing, o'yin boshlanadi" */}
        <div className="pool-card__felt"
          {...(!isBusy ? {
            role: 'button', tabIndex: 0, 'aria-label': `${t('tables.start')} — ${displayName}`,
            onClick: () => onStart(table),
            onKeyDown: (e: ReactKeyboardEvent) => {
              if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onStart(table); }
            },
          } : {})}>
          <PoolCushions />
          {!isBusy && <PoolRack />}
          <div className="pool-card__top">
            <span className="pool-ball" aria-label={`${t('common.table')} ${table.number}`}>{table.number}</span>
            <div className="pool-card__title">
              <h2 title={displayName}>{displayName}</h2>
              <span>{formatNumber(table.pricePerHour)} {currency} / {t('tables.perHour')}</span>
            </div>
            {showLamp && <Tooltip title={lampTitle}>
              <span className={`pool-lamp is-${lampState}`} role="img" aria-label={lampTitle}>
                {lampState === 'on' ? <BulbFilled /> : <BulbOutlined />}
                {lampState === 'on' && <b>{t('tables.lightsStateOn')}</b>}
              </span>
            </Tooltip>}
            <span className="pool-chip">{t(isBusy ? isTimeUp ? 'tables.timeUpChip' : isPaused ? 'status.paused' : 'status.active' : 'status.free')}</span>
          </div>

          {isBusy && session ? <>
            <div className="pool-card__live">
              <ElapsedTime from={session.startTime} computeMs={(now) => sessionElapsedMs(billedSession ?? session, now + offsetMs)}
                paused={isPaused || isTimeUp} className="pool-card__timer" />
              <LiveAmount session={billedSession ?? session} fallbackPrice={table.pricePerHour} segments={segments}
                offsetMs={offsetMs} currency={currency} />
            </div>
            {isTimeUp && <div className="pool-card__timeup" role="alert">
              <BellOutlined aria-hidden />
              <span>
                <b>{t('tables.timeUpTitle', { time: timeUpClock })}</b>
                <em>{t('tables.timeUpUnpaid')}</em>
              </span>
            </div>}
            <div className="pool-card__meta">
              <span title={session.customerName || t('tables.guest')}><UserOutlined />{session.customerName || t('tables.guest')}</span>
              <span><ClockCircleOutlined />{formatClock(session.startTime)}</span>
              {session.barAmount > 0 && <span><CoffeeOutlined />{formatNumber(session.barAmount)}</span>}
              {isQueuedSession && <span className="is-warning"><CloudSyncOutlined />{t('offline.queuePending')}</span>}
              {session.limitAmount != null && <span className="is-limit"><WalletOutlined />{t('tables.limitBadge', { amount: formatNumber(session.limitAmount) })}</span>}
              {/* Vaqti tugagan stolda nishon o'rnini yuqoridagi "Vaqt tugadi" bloki egallaydi */}
              {hasPlan && !isTimeUp ? <PlannedBadge session={session} segments={segments} fallbackPrice={table.pricePerHour} offsetMs={offsetMs} /> : null}
              {reservation && <span className="pool-reservation"><CalendarOutlined />{reservation}</span>}
            </div>
          </> : isBusy ? <p className="pool-card__idle"><span>{t('tables.sessionUnavailable')}</span></p> : (
            <div className="pool-card__idle">
              {reservation && <span className="pool-reservation"><CalendarOutlined />{reservation}</span>}
              <strong>{t('tables.freeToStart')}</strong>
              <span><HistoryOutlined /> {t('tables.todayCompleted', { n: table.todayCompletedSessions ?? 0 })}</span>
            </div>
          )}
        </div>
      </div>

      <div className="pool-card__actions">
        {isBusy && session ? <>
          {pauseControl}
          {onOrder && <Tooltip title={t('tables.addOrder')}>
            <Button icon={<CoffeeOutlined />} aria-label={t('tables.addOrder')} onClick={() => onOrder(table)} />
          </Tooltip>}
          {lightButton}
          {moreItems.length > 0 && <Dropdown menu={{ items: moreItems }} trigger={['click']} placement="bottomRight">
            <Button icon={<EllipsisOutlined />} aria-label={t('tables.moreActions')} />
          </Dropdown>}
          {canCheckout && <Tooltip title={offlineBlocked ? t('offline.checkoutOfflineTitle')
            : isTimeUp ? t('tables.timeUpUnpaid') : undefined}>
            <Button className={`pool-card__primary${isTimeUp ? ' is-due' : ''}`} type="primary" icon={<DollarOutlined />}
              disabled={pending} onClick={() => onCheckout(table)}>{t('tables.end')}</Button>
          </Tooltip>}
        </> : isBusy ? null : <>
          {lightButton}
          {moreItems.length > 0 && <Dropdown menu={{ items: moreItems }} trigger={['click']} placement="bottomRight">
            <Button icon={<EllipsisOutlined />} aria-label={t('tables.moreActions')} />
          </Dropdown>}
          <Button className="pool-card__primary is-start" icon={<PlayCircleOutlined />} onClick={() => onStart(table)}>{t('tables.start')}</Button>
        </>}
      </div>
      {hasLight && lightError && <p className="pool-card__warning" title={lightError}><BulbOutlined />{t('tables.lightAttention')}</p>}
    </div>
  );
});
TableCard.displayName = 'TableCard';
export default TableCard;
