import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import {
  Alert,
  App,
  Button,
  Col,
  Divider,
  Drawer,
  Form,
  Input,
  InputNumber,
  QRCode,
  Row,
  Segmented,
  Select,
  Skeleton,
  Switch,
  Tag,
  Typography,
} from 'antd';
import {
  BellOutlined,
  CheckCircleOutlined,
  CloudSyncOutlined,
  DeleteOutlined,
  DollarOutlined,
  PauseCircleOutlined,
  PlusOutlined,
  PrinterOutlined,
  VideoCameraOutlined,
} from '@ant-design/icons';
import { motion, useReducedMotion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { camerasApi, errorMessage, isNetworkError, sessionsApi } from '../../api';
import { useCameraBeta } from '../../hooks/useCameraBeta';
import { botUsernameOf } from '../../utils/cameras';
import { MoneyText, useNow } from '../../components/ui';
import { PAYMENT_METHODS } from '../../constants';
import { useAppSettings, useCurrency } from '../../context/AppSettingsContext';
import { useAuth } from '../../context/AuthContext';
import { useConnection } from '../../context/ConnectionContext';
import {
  customerLabel,
  customerMatches,
  loadCustomerDirectory,
  type CustomerDirectory,
} from '../../offline/customer-directory';
import { hasPendingOps } from '../../offline/overlay';
import { newActionKey, queueEndSession } from '../../offline/pos';
import { FONT_FAMILY_MONO, TOKENS } from '../../theme/tokens';
import { printHtml } from '../../utils/print';
import {
  RECEIPT_CSS,
  RECEIPT_FONTS,
  receiptBarLines,
  renderCheckoutReceipt,
  type ReceiptBarLine,
} from '../../utils/receipt';
import { normalizeRoundingStep, roundingForDisplay, roundToStep } from '../../utils/rounding';
import type {
  BilliardTable,
  Customer,
  EndSessionPayload,
  EndSessionResult,
  PaymentMethod,
  Session,
  SessionReceipt,
  SessionReceiptBarItem,
  SessionVideo,
} from '../../types';
import {
  formatClock,
  formatDateTime,
  formatNumber,
  formatSeconds,
  moneyFormatter,
  moneyParser,
} from '../../utils/format';
import {
  clockOffsetMs,
  round2,
  sessionDurationSeconds,
  sessionSegmentBilling,
  sessionTableAmount,
  sessionTimeUpMs,
  timingFromReceipt,
  type SegmentLike,
  type SessionTiming,
} from '../../utils/session';
import { useEntitlements } from '../../hooks/useEntitlements';

const { Text, Title } = Typography;

/** "+87" / "-300" — yaxlitlash farqi neytral rangda (xato emas, ma'lumot) */
const signedNumber = (n: number): string => `${n > 0 ? '+' : ''}${formatNumber(n)}`;

/** Kassa oynasi ochiq turganda chek fonda shu davr bilan yangilanadi (ms) */
const RECEIPT_POLL_MS = 10_000;

/**
 * Chop etishda bar pozitsiyalarini kutish chegarasi (ms): ro'yxat yakunlangandan
 * keyin fonda yuklanadi; tarmoq sekin bo'lsa chek baribir chiqadi — "Bar jami" bilan.
 */
const BAR_LINES_WAIT_MS = 2500;

const withTimeout = <T,>(promise: Promise<T>, ms: number, fallback: T): Promise<T> =>
  Promise.race([promise, new Promise<T>((resolve) => window.setTimeout(() => resolve(fallback), ms))]);

/**
 * Bo'lib to'lashda yo'l qo'yiladigan farq — SERVERDAGI PAYMENT_DRIFT_SECONDS
 * bilan BIR XIL qiymat bo'lishi shart: kassir summani ko'rgan on bilan server
 * yakuni orasida stol taymeri ishlab turadi. Shu oynadagi farqni server eng
 * yirik to'lov satriga singdiradi, shuning uchun "Yakunlash" bloklanmaydi.
 */
const PAYMENT_DRIFT_SECONDS = 900;

/** Server 409 (bar summasi o'zgardi) qaytardimi */
const isConflict = (err: unknown): boolean =>
  typeof err === 'object' &&
  err !== null &&
  (err as { response?: { status?: number } }).response?.status === 409;

const splitTolerance = (
  receipt: SessionReceipt | null,
  segments: SegmentLike[],
  roundingStep = 0,
): number => {
  const price = Math.max(
    receipt?.pricePerHour ?? 0,
    ...segments.map((s) => s.pricePerHour ?? 0),
    0,
  );
  // Yaxlitlash yoqilgan bo'lsa summa vaqt bilan birga BIR QADAMGACHA sakrab
  // o'sadi (46 000 → 47 000) — serverdagi oyna ham shu qadamga kengaytirilgan
  return round2((price * PAYMENT_DRIFT_SECONDS) / 3600 + 0.01 + roundingStep);
};

/* ------------------------------------------------------------------ Hisob */

interface DebtFlags {
  isDebt: boolean;
  isTableDebt: boolean;
  isBarDebt: boolean;
}

interface Totals {
  seconds: number;
  /** Kassaga tushadigan stol summasi (yaxlitlash yoqilgan bo'lsa — yaxlit) */
  tableAmount: number;
  /** Aniq sekundlik stol summasi */
  tableExact: number;
  /** Yaxlitlash farqi: yaxlit − aniq */
  tableRounding: number;
  barAmount: number;
  gross: number;
  discount: number;
  total: number;
  debt: number;
  toPay: number;
}

/**
 * OFLAYN CHEK — server so'ralmasdan, shu kassadagi keshdan (oflayn qoplama
 * qo'llangan sessiya: bar summasi, pauzalar). Shakli server chekiga teng,
 * shuning uchun jonli hisob va yakuniy summalar aynan bir xil yo'l bilan
 * hisoblanadi.
 */
const localReceipt = (
  table: BilliardTable,
  session: Session,
  segments: SegmentLike[] | null,
  offsetMs: number,
): SessionReceipt => {
  const nowMs = Date.now() + offsetMs;
  // VAQTI TUGAGAN O'YIN (server receipt() bilan bir xil): tugash payti o'tgan faol
  // o'yin shu paytda to'xtagan hisoblanadi — hisob tugash soniyasida muzlaydi
  const timeUpMs = sessionTimeUpMs(session, nowMs);
  const stoppedNow = session.status === 'active' && timeUpMs !== null;
  const status: Session['status'] = stoppedNow ? 'paused' : session.status;
  const pausedAt = stoppedNow ? session.planEndsAt ?? null : session.pausedAt ?? null;
  // timingFromReceipt joriy pauzani totalPausedMs dan AYIRADI (server chekida u
  // qo'shilgan bo'ladi); keshdagi sessiyada qo'shilmagan — shu yerda qo'shamiz
  const pauseSoFar =
    status === 'paused' && pausedAt
      ? Math.max(0, nowMs - Date.parse(pausedAt))
      : 0;
  return {
    serverNow: new Date(nowMs).toISOString(),
    sessionId: session.id,
    status,
    live: true,
    startTime: session.startTime,
    pausedAt,
    totalPausedMs: (session.totalPausedMs || 0) + pauseSoFar,
    planEndsAt: status === 'active' ? session.planEndsAt ?? null : null,
    timeUpAt: timeUpMs !== null ? new Date(timeUpMs).toISOString() : null,
    durationSeconds: null,
    durationMinutes: null,
    pricePerHour: session.pricePerHour ?? table.pricePerHour,
    tableAmount: 0,
    // Yaxlitlash qadami — o'yinga muhrlangan (oflayn boshlanganda — sozlamadan)
    roundingStep: normalizeRoundingStep(session.roundingStep),
    barAmount: session.barAmount || 0,
    segments: (segments ?? []) as SessionReceipt['segments'],
  };
};

/**
 * Serverdagi end() bilan bir xil tartibda yakuniy summalarni hisoblaydi.
 * `roundingStep` — o'yinga muhrlangan yaxlitlash qadami (0 — aniq summa):
 * stol summasi yaxlitlanadi, qarz/chegirma/to'lov shu yaxlit summadan.
 */
const computeTotals = (
  timing: SessionTiming,
  segments: SegmentLike[],
  barAmount: number,
  fallbackPrice: number,
  discount: number,
  adjustment: number,
  flags: DebtFlags,
  nowMs: number,
  roundingStep = 0,
): Totals => {
  const tableExact = sessionTableAmount(timing, fallbackPrice, nowMs, segments);
  const tableAmount = roundToStep(tableExact, roundingStep);
  const bar = round2(barAmount);
  const gross = round2(tableAmount + bar);
  const safeDiscount = Math.min(Math.max(discount || 0, 0), gross);
  const total = Math.max(0, round2(gross - safeDiscount + (adjustment || 0)));
  let debt = 0;
  if (flags.isDebt && (flags.isTableDebt || flags.isBarDebt)) {
    const tDebt = flags.isTableDebt ? tableAmount : 0;
    const bDebt = flags.isBarDebt ? bar : 0;
    debt = round2(Math.min(tDebt + bDebt, total));
  }
  return {
    seconds: sessionDurationSeconds(timing, nowMs),
    tableAmount,
    tableExact,
    tableRounding: round2(tableAmount - tableExact),
    barAmount: bar,
    gross,
    discount: safeDiscount,
    total,
    debt,
    toPay: round2(total - debt),
  };
};

/* --------------------------------------------------------- Bar pozitsiyalari */

/**
 * "Bar summasi" ostidagi ro'yxat: mijoz nima olganini kassir ko'rib, aytib bera olsin.
 * Pozitsiyalar yig'indisi bar summasiga teng bo'lmasa (masalan, oflayn kesh yoki
 * buyurtma hozirgina o'zgargan) ro'yxat chiqmaydi — noto'g'ri raqam ko'rsatilmasin.
 */
const BarItemsList = ({
  items,
  barAmount,
}: {
  items: SessionReceiptBarItem[] | null | undefined;
  barAmount: number;
}) => {
  const { t } = useTranslation();
  if (!items || items.length === 0) return null;
  const sum = items.reduce((acc, item) => acc + item.subtotal, 0);
  if (Math.abs(sum - barAmount) > 0.5) return null;
  return (
    <ul className="checkout-bar-items" aria-label={t('tables.barItemsTitle')}>
      {items.map((item) => (
        <li key={item.productId}>
          <span className="checkout-bar-items__name">
            {item.name || t('orders.unknownProduct', { id: item.productId })}
          </span>
          <span className="checkout-bar-items__qty tabular-nums">
            {item.price !== null
              ? `${item.quantity} × ${formatNumber(item.price)}`
              : `× ${item.quantity}`}
          </span>
          <span className="checkout-bar-items__sum tabular-nums">{formatNumber(item.subtotal)}</span>
        </li>
      ))}
    </ul>
  );
};

/* ------------------------------------------------------- O'yin holati eslatmasi */

/**
 * Hisob-kitob oynasi tepasidagi eslatma (har soniyada faqat shu barg yangilanadi):
 *  - o'yin cheklovi ("30 daqiqaga") tugab AVTOMATIK to'xtagan — qizil: qachon
 *    to'xtagani va hisob shu paytgacha ekani. Oyna ochiq turganda tugasa ham AYNAN
 *    o'sha soniyada chiqadi (summa ham o'sha soniyada muzlaydi — timingAt);
 *  - oddiy pauza — avvalgidek sariq eslatma.
 */
const SessionStateNotice = memo(({ timing, timeUpAt, offsetMs, lightOff }: {
  timing: SessionTiming;
  /** Server (yoki oflayn chek) aytgan to'xtash payti */
  timeUpAt: string | null;
  offsetMs: number;
  /** Stolda chiroq boshqaruvi bor — vaqt tugaganda chirog'i o'chirilgan */
  lightOff: boolean;
}) => {
  const { t } = useTranslation();
  const now = useNow();
  const parsed = timeUpAt ? Date.parse(timeUpAt) : NaN;
  const stoppedMs = Number.isNaN(parsed) ? sessionTimeUpMs(timing, now + offsetMs) : parsed;
  if (stoppedMs !== null) {
    return (
      <Alert
        type="error"
        showIcon
        icon={<BellOutlined />}
        message={t('tables.timeUpCheckoutTitle', { time: formatClock(stoppedMs) })}
        description={t(lightOff ? 'tables.timeUpCheckoutDesc' : 'tables.timeUpCheckoutDescNoLight')}
      />
    );
  }
  if (timing.status !== 'paused') return null;
  return <Alert type="warning" showIcon icon={<PauseCircleOutlined />} message={t('tables.pausedBanner')} />;
});
SessionStateNotice.displayName = 'SessionStateNotice';

/* --------------------------------------------------------- Jonli chek paneli */

interface LiveReceiptProps {
  compact?: boolean;
  timing: SessionTiming;
  segments: SegmentLike[];
  barAmount: number;
  /** Bar pozitsiyalari (server chekidan) — "Bar summasi" ostida */
  barItems?: SessionReceiptBarItem[];
  fallbackPrice: number;
  discount: number;
  adjustment: number;
  flags: DebtFlags;
  offsetMs: number;
  /** Klub valyuta belgisi — memo bargida hook ikkinchi marta chaqirilmasin */
  currency: string;
  /**
   * Summa limiti (bo'lsa) — stol summasi yonida ko'rsatiladi: kassir mijoz
   * kelishgan summani va undan qancha oshganini hisob-kitob paytida ko'rsin
   */
  limitAmount?: number | null;
  /** O'yinga muhrlangan yaxlitlash qadami (0 — aniq summa) */
  roundingStep: number;
}

const rowStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'baseline',
  gap: 12,
};

/**
 * Jonli chek — FAQAT shu barg komponent sekundlik tikka obuna bo'ladi.
 * Pauzada formulaning o'zi qiymatlarni muzlatadi (joriy pauza ayiriladi).
 */
const LiveReceipt = memo(
  ({
    compact,
    timing,
    segments,
    barAmount,
    barItems,
    fallbackPrice,
    discount,
    adjustment,
    flags,
    offsetMs,
    currency,
    limitAmount,
    roundingStep,
  }: LiveReceiptProps) => {
    const { t } = useTranslation();
    const now = useNow();
    const shifted = now + offsetMs;

    const totals = computeTotals(
      timing,
      segments,
      barAmount,
      fallbackPrice,
      discount,
      adjustment,
      flags,
      shifted,
      roundingStep,
    );
    const segmentLines =
      segments.length > 1 ? sessionSegmentBilling(timing, segments, shifted).items : null;

    if (compact) return <div className="table-checkout-total">
      <span>{t('tables.toPayNow')}</span>
      <MoneyText amount={totals.toPay} currency={currency} size="lg" color={TOKENS.color.text.primary} />
    </div>;

    return (
      <div
        style={{
          background: TOKENS.color.bg.bg1,
          border: `1px solid ${TOKENS.color.border.subtle}`,
          borderRadius: TOKENS.radius.md,
          padding: 16,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        <div style={rowStyle}>
          <Text type="secondary">{t('common.duration')}</Text>
          <span
            className="timer-display"
            style={{ fontSize: 18, fontWeight: 700, color: TOKENS.color.neonGreen }}
          >
            {formatSeconds(totals.seconds)}
          </span>
        </div>

        {/* Segmentlar (transfer bo'lgan bo'lsa) — har biri o'z narxida */}
        {segmentLines && (
          <div
            style={{
              borderTop: `1px dashed ${TOKENS.color.border.base}`,
              paddingTop: 8,
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
            }}
          >
            <Text type="secondary" style={{ fontSize: 12 }}>
              {t('tables.segmentsTitle')}
            </Text>
            {segmentLines.map((seg, i) => (
              <div key={seg.startedAt + String(i)} style={{ ...rowStyle, fontSize: 12.5 }}>
                <Text type="secondary" className="tabular-nums">
                  {formatNumber(seg.pricePerHour)}/{t('common.hours')} ·{' '}
                  {formatSeconds(seg.billedSeconds)}
                </Text>
                <MoneyText amount={seg.amount} size="sm" color={TOKENS.color.text.secondary} />
              </div>
            ))}
          </div>
        )}

        <div style={rowStyle}>
          <Text type="secondary">{t('tables.tableAmount')}</Text>
          <MoneyText amount={totals.tableAmount} currency={currency} size="md" />
        </div>
        {/* Yaxlitlash (Sozlamalar): aniq sekundlik summa va farq — kassir
            mijozga nega 47 000 ekanini ko'rsata olsin */}
        {roundingStep > 0 && (() => {
          const shown = roundingForDisplay(totals.tableAmount, totals.tableExact);
          return (
            <div style={{ ...rowStyle, fontSize: 12.5 }}>
              <Text type="secondary" className="tabular-nums">
                {t('tables.roundingRow', { step: formatNumber(roundingStep) })}
                {' · '}
                {t('tables.roundingExact', { amount: formatNumber(shown.exact) })}
              </Text>
              <Text type="secondary" className="tabular-nums">{signedNumber(shown.delta)}</Text>
            </div>
          );
        })()}
        {/* Summa limiti — faqat ma'lumot: hisob haqiqiy vaqt bo'yicha qoladi */}
        {limitAmount != null && (
          <div style={{ ...rowStyle, fontSize: 12.5 }}>
            <Text type="secondary">
              {t('tables.limitEditTitle')}
              {totals.tableAmount > limitAmount && (
                <span style={{ color: TOKENS.color.semantic.warning, marginLeft: 8 }}>
                  {t('tables.limitOver', { amount: formatNumber(totals.tableAmount - limitAmount) })}
                </span>
              )}
            </Text>
            <MoneyText amount={limitAmount} size="sm" color={TOKENS.color.text.secondary} />
          </div>
        )}
        <div style={rowStyle}>
          <Text type="secondary">{t('tables.barAmount')}</Text>
          <MoneyText amount={totals.barAmount} currency={currency} size="md" />
        </div>
        <BarItemsList items={barItems} barAmount={totals.barAmount} />
        {(totals.discount > 0 || adjustment !== 0) && (
          <div style={rowStyle}>
            <Text type="secondary">{t('tables.gross')}</Text>
            <MoneyText amount={totals.gross} currency={currency} size="sm" />
          </div>
        )}
        {totals.discount > 0 && (
          <div style={rowStyle}>
            <Text type="secondary">{t('common.discount')}</Text>
            <MoneyText
              amount={-totals.discount}
              currency={currency}
              size="sm"
              color={TOKENS.color.semantic.warning}
            />
          </div>
        )}
        {adjustment !== 0 && (
          <div style={rowStyle}>
            <Text type="secondary">{t('tables.adjustment')}</Text>
            <MoneyText amount={adjustment} currency={currency} size="sm" signed />
          </div>
        )}
        <Divider style={{ margin: '4px 0' }} />
        <div style={rowStyle}>
          <Text strong>{t('common.total')}</Text>
          <MoneyText amount={totals.total} currency={currency} size="lg" />
        </div>
        {totals.debt > 0 && (
          <div style={rowStyle}>
            <Text type="secondary">{t('tables.debtPortion')}</Text>
            <MoneyText
              amount={totals.debt}
              currency={currency}
              size="md"
              color={TOKENS.color.semantic.error}
            />
          </div>
        )}
        <div style={rowStyle}>
          <Text strong style={{ color: TOKENS.color.gold.base }}>
            {t('tables.toPayNow')}
          </Text>
          <MoneyText amount={totals.toPay} currency={currency} size="xl" color={TOKENS.color.gold.base} />
        </div>
      </div>
    );
  },
);
LiveReceipt.displayName = 'LiveReceipt';

/* --------------------------------------------------------------- Drawer */

interface PaymentRow {
  method?: PaymentMethod;
  amount?: number;
}

interface EndFormValues {
  discount?: number;
  adjustmentAmount?: number;
  adjustmentReason?: string;
  split?: boolean;
  payments?: PaymentRow[];
  paymentMethod: PaymentMethod;
  isDebt?: boolean;
  isTableDebt?: boolean;
  isBarDebt?: boolean;
  customerName?: string;
  customerPhone?: string;
  /** Internetsiz qarz: keshdagi ro'yxatdan tanlangan mijoz */
  customerId?: number;
  notes?: string;
}

/** Internetsiz qarz uchun mijozlar katalogi holati */
interface DirectoryState {
  status: 'idle' | 'loading' | 'ready' | 'unavailable';
  data: CustomerDirectory | null;
}

interface CheckoutDrawerProps {
  /** Band stol — null bo'lsa drawer yopiq */
  table: BilliardTable | null;
  /** Qo'lda tuzatish huquqi (faqat admin/superadmin) */
  isAdmin: boolean;
  /** Klub nomi (chop etiladigan chek sarlavhasi) */
  clubName: string;
  onClose: () => void;
  /** Muvaffaqiyatli yakun — sahifa stollarni yangilasin */
  onSettled: () => void;
  /** Oflayn hisob uchun: sahifadagi segmentlar keshi (transfer bo'lgan sessiya) */
  segments?: SegmentLike[] | null;
  /** Oflayn hisob uchun: sahifadagi server soati farqi */
  offsetMs?: number;
}

const CheckoutDrawer = ({
  table,
  isAdmin,
  clubName,
  onClose,
  onSettled,
  segments: localSegments = null,
  offsetMs: pageOffsetMs = 0,
}: CheckoutDrawerProps) => {
  const { t, i18n } = useTranslation();
  const { message } = App.useApp();
  const [form] = Form.useForm<EndFormValues>();
  const { online, entries } = useConnection();
  const { user } = useAuth();
  const { clubAddress } = useAppSettings();

  const session = table?.sessions?.[0] ?? null;
  const sessionId = session?.id ?? null;
  const fallbackPrice = table?.pricePerHour ?? 0;
  const currency = useCurrency();

  /**
   * Shu o'yin/stol bo'yicha navbatda hali yuborilmagan amal bor (masalan
   * oflayn ko'chirish yoki bar buyurtmasi). Hisob-kitob ulardan KEYIN borishi
   * shart: onlayn yuborilsa, server o'yinni ularsiz yopib qo'yardi.
   */
  const pendingOps = hasPendingOps(entries, session, table ? [table.id] : []);

  /**
   * OFLAYN REJIM: internet yo'q, sessiyaning o'zi hali serverda yo'q
   * (oflayn boshlangan, navbatda) YOKI shu stol bo'yicha navbatda amal bor.
   * Chek shu kassadagi ma'lumotdan quriladi, yakunlash esa navbatga yoziladi
   * (offline/pos.ts: queueEndSession).
   * Drawer ochilgan paytdagi qiymat ref da — aloqa o'zgarsa forma qayta
   * tozalanmasin (kassir pul sanab turgan bo'lishi mumkin).
   */
  const offlineMode = !online || Boolean(session?.offlineLocalId) || pendingOps;
  const offlineModeRef = useRef(offlineMode);
  offlineModeRef.current = offlineMode;
  // Sahifa har poll'da yangi qiymat beradi — ochilish effektini qayta ishga
  // tushirmasligi (formani tozalamasligi) uchun ref orqali o'qiladi
  const localSourceRef = useRef({ segments: localSegments, offsetMs: pageOffsetMs });
  localSourceRef.current = { segments: localSegments, offsetMs: pageOffsetMs };
  /** Natija oflayn saqlangan — chekda va ekranda belgi ko'rsatiladi */
  const [savedOffline, setSavedOffline] = useState(false);
  /** O'yin videosi (kameralar sinov rejimi): yakundan keyin kod va QR — ekranda va chekda */
  const cameraBeta = useCameraBeta();
  const [video, setVideo] = useState<SessionVideo | null>(null);
  const videoQrRef = useRef<HTMLDivElement>(null);
  /** Chop etiladigan chek uchun: yakunlash paytidagi mijoz ismi */
  const [printCustomer, setPrintCustomer] = useState<string | null>(null);
  /** Bar pozitsiyalari — yakunlangandan keyin fonda yuklanadi (chop etish kutadi) */
  const barLinesRef = useRef<Promise<ReceiptBarLine[] | null> | null>(null);
  const [printing, setPrinting] = useState(false);

  const [receipt, setReceipt] = useState<SessionReceipt | null>(null);
  const [receiptLoading, setReceiptLoading] = useState(false);
  const [receiptError, setReceiptError] = useState(false);
  const [timing, setTiming] = useState<SessionTiming | null>(null);
  const [segments, setSegments] = useState<SegmentLike[]>([]);
  const [offsetMs, setOffsetMs] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const reduceMotion = useReducedMotion();
  const [result, setResult] = useState<EndSessionResult | null>(null);
  /** Bar summasi drawer ochiq turganda o'zgardi — kassir tasdiqlashi kerak */
  const [barChanged, setBarChanged] = useState<{ from: number; to: number } | null>(null);

  /**
   * Ochiq sessiya "avlodi": eski (sekin) chek javobi yangi ochilgan sessiya
   * ustiga yozilib qolmasligi uchun. Har javob yozishdan oldin tekshiriladi.
   */
  const openSessionRef = useRef<number | null>(null);
  /** Ekranda oxirgi KO'RSATILGAN bar summasi — fon yangilanishi bilan taqqoslash uchun */
  const shownBarRef = useRef<number | null>(null);
  /**
   * Oxirgi QABUL QILINGAN server vaqti (ms).
   *
   * `openSessionRef` sekin javobning BOSHQA sessiyaga tushishini to'xtatadi,
   * lekin AYNI sessiyaning ikki chek so'rovi tartibsiz kelishini emas (poll
   * har 10 soniyada, oldingisini kutmasdan). Eskirgan javob `offsetMs` ni
   * orqaga siljitib, kassa oynasidagi JONLI SUMMANI kamaytirib ko'rsatardi.
   * Shuning uchun javob faqat server vaqti oldinga siljigan bo'lsa qabul qilinadi.
   */
  const lastServerNowRef = useRef(0);

  const discount = Form.useWatch('discount', form) ?? 0;
  const watchedAdjustment = Form.useWatch('adjustmentAmount', form) ?? 0;
  const adjustmentAmount = isAdmin ? watchedAdjustment : 0;
  const split = Form.useWatch('split', form) ?? false;
  const payments = Form.useWatch('payments', form);
  const { can } = useEntitlements();
  const canDebts = can('debts');
  // Internetsiz qarz «Mijozlar» ro'yxatidagi mijozga yoziladi — bo'lim tarifda bo'lishi shart
  const canCustomers = can('customers');
  const isDebt = (Form.useWatch('isDebt', form) ?? false) && canDebts;
  const isTableDebt = Form.useWatch('isTableDebt', form) ?? false;
  const isBarDebt = Form.useWatch('isBarDebt', form) ?? false;

  const flags: DebtFlags = useMemo(
    () => ({ isDebt, isTableDebt, isBarDebt }),
    [isDebt, isTableDebt, isBarDebt],
  );

  /**
   * YAXLITLASH QADAMI — o'yinga muhrlangan qiymat. Onlayn: server chekidan (fon
   * so'rovi bilan yangilanadi — egasi sozlamani shu payt o'zgartirsa ham kassa
   * oynasi serverga ergashadi); oflayn: sahifadagi sessiyadan (localReceipt).
   */
  const roundingStep = normalizeRoundingStep(receipt?.roundingStep ?? session?.roundingStep);

  /**
   * INTERNETSIZ QARZ — faqat kassada saqlangan «Mijozlar» ro'yxatidagi MAVJUD
   * mijozga (offline/customer-directory.ts). Ro'yxat oflayn rejimda ochilganda
   * keshdan o'qiladi; server navbatni qabul qilganda mijozni qayta tekshiradi.
   */
  const [directory, setDirectory] = useState<DirectoryState>({ status: 'idle', data: null });
  const needDirectory = !!table && !result && offlineMode && canDebts && canCustomers;
  useEffect(() => {
    if (!needDirectory) return undefined;
    let alive = true;
    setDirectory({ status: 'loading', data: null });
    loadCustomerDirectory()
      .then((data) => {
        if (alive) setDirectory({ status: 'ready', data });
      })
      .catch(() => {
        if (alive) setDirectory({ status: 'unavailable', data: null });
      });
    return () => {
      alive = false;
    };
  }, [needDirectory]);
  const customerById = useMemo(
    () => new Map<number, Customer>((directory.data?.customers ?? []).map((c) => [c.id, c])),
    [directory.data],
  );
  const customerOptions = useMemo(
    () => (directory.data?.customers ?? []).map((c) => ({ value: c.id, label: customerLabel(c) })),
    [directory.data],
  );
  /** Internetsiz qarz nega mumkin emas (null — mumkin) — aniq sababi bilan */
  const offlineDebtBlock: string | null = !offlineMode
    ? null
    : !canCustomers
      ? t('offline.debtNeedsCustomersFeature')
      : directory.status === 'unavailable'
        ? t('offline.debtNoCustomerCache')
        : null;
  /** Keshdagi ro'yxat qachongi va to'liqmi — kassir bilsin */
  const directoryNote = [
    directory.data?.fromCache && directory.data.cachedAt
      ? t('offline.debtListAsOf', { time: formatDateTime(directory.data.cachedAt) })
      : null,
    directory.data && !directory.data.complete ? t('offline.debtListPartial') : null,
  ].filter(Boolean).join(' · ') || undefined;

  /**
   * Chekni yuklash. `silent` — fon yangilanishi (skeleton ko'rsatilmaydi,
   * xato bo'lsa ekrandagi summa saqlanadi).
   *
   * Javob YOZILISHIDAN OLDIN openSessionRef tekshiriladi: sekin javob boshqa
   * stolning kassa oynasiga tushib qolmasligi kerak (pul ekrani!).
   */
  const loadReceipt = useCallback(
    async (silent = false): Promise<SessionReceipt | null> => {
      if (!sessionId) return null;
      const reqId = sessionId;
      if (!silent) {
        setReceiptLoading(true);
        setReceiptError(false);
      }
      try {
        const res = await sessionsApi.receipt(reqId);
        if (openSessionRef.current !== reqId) return null;
        const r = res.data;
        // Eskirgan javobni tashlaymiz (yuqoridagi lastServerNowRef izohiga qarang)
        const serverMs = Date.parse(r.serverNow);
        if (!Number.isNaN(serverMs)) {
          if (serverMs < lastServerNowRef.current) return null;
          lastServerNowRef.current = serverMs;
        }
        const previousBar = shownBarRef.current;
        if (previousBar !== null && Math.abs(previousBar - r.barAmount) > 0.01) {
          setBarChanged({ from: previousBar, to: r.barAmount });
        }
        shownBarRef.current = r.barAmount;
        setReceipt(r);
        setOffsetMs(clockOffsetMs(r.serverNow));
        setTiming(timingFromReceipt(r));
        setSegments((r.segments ?? []) as SegmentLike[]);
        if (!silent) form.setFieldsValue({ isBarDebt: r.barAmount > 0 });
        return r;
      } catch {
        if (openSessionRef.current === reqId && !silent) setReceiptError(true);
        return null;
      } finally {
        if (openSessionRef.current === reqId && !silent) setReceiptLoading(false);
      }
    },
    [sessionId, form],
  );

  // Ochilganda: holatni tozalash + chekni yuklash
  useEffect(() => {
    if (!table) return;
    openSessionRef.current = sessionId;
    shownBarRef.current = null;
    // Yangi sessiya — vaqt qo'riqchisi ham noldan boshlanadi
    lastServerNowRef.current = 0;
    setReceipt(null);
    setTiming(null);
    setSegments([]);
    setResult(null);
    setBarChanged(null);
    form.resetFields();
    form.setFieldsValue({
      discount: 0,
      adjustmentAmount: 0,
      adjustmentReason: '',
      split: false,
      payments: [],
      paymentMethod: 'cash',
      isDebt: false,
      isTableDebt: true,
      isBarDebt: false,
      customerName: session?.customerName ?? '',
      customerPhone: session?.customerPhone ?? '',
      notes: '',
    });
    setSavedOffline(false);
    setPrintCustomer(null);
    setVideo(null);
    barLinesRef.current = null;
    if (offlineModeRef.current && session) {
      // Oflayn: chek shu kassadagi keshdan quriladi (server so'ralmaydi)
      const { segments: segs, offsetMs: offset } = localSourceRef.current;
      const local = localReceipt(table, session, segs, offset);
      shownBarRef.current = local.barAmount;
      setReceipt(local);
      setOffsetMs(offset);
      setTiming(timingFromReceipt(local));
      setSegments(local.segments as SegmentLike[]);
    } else {
      void loadReceipt();
    }
    return () => {
      openSessionRef.current = null;
    };
    // table sahifadan olingan SNAPSHOT — drawer ochiq payt identligi o'zgarmaydi,
    // shuning uchun bu effekt faqat yangi ochilishda ishlaydi
  }, [table, session, sessionId, form, loadReceipt]);

  /**
   * Chek FON REJIMIDA yangilanib turadi: kassa oynasi ochiq turganda ofitsiant
   * boshqa terminaldan ichimlik qo'shsa, kassir eski summani ko'rib turmasin.
   * Bar summasi o'zgarsa ekranda ogohlantirish chiqadi.
   */
  // Oflayn boshlangan sessiya serverda hali yo'q — so'rash 404 beradi xolos.
  // Navbatda shu stol amallari bo'lsa server cheki ESKI (masalan ko'chirishsiz)
  // bo'ladi — ular yuborilguncha lokal chek qoladi. Oddiy sessiyada esa
  // internet qaytsa poll lokal chekni server chekiga almashtiradi.
  const localOnly = Boolean(session?.offlineLocalId) || pendingOps;
  useEffect(() => {
    if (!sessionId || result || localOnly) return;
    const poll = setInterval(() => void loadReceipt(true), RECEIPT_POLL_MS);
    return () => clearInterval(poll);
  }, [sessionId, result, localOnly, loadReceipt]);

  /** Muzlatilgan (pauzadagi) holatda statik yakuniy summalar */
  const staticTotals = useMemo(() => {
    if (!timing || !receipt) return null;
    return computeTotals(
      timing,
      segments,
      receipt.barAmount,
      fallbackPrice,
      discount,
      adjustmentAmount,
      flags,
      Date.now() + offsetMs,
      roundingStep,
    );
  }, [timing, receipt, segments, fallbackPrice, discount, adjustmentAmount, flags, offsetMs, roundingStep]);

  const paymentsSum = round2(
    (payments ?? []).reduce((acc, r) => acc + (r?.amount || 0), 0),
  );
  /**
   * Bo'lib to'lash NISHONI — kalitni yoqqan ondagi summa MUHRLANADI.
   * Jonli qiymatga bog'lab qo'yilsa, kassir naqd pulni sanab yoki terminal
   * javobini kutib turganda nishon o'sib ketar va "Yakunlash" tugmasi o'zidan
   * o'zi bloklanib qolardi. Chegirma/tuzatish/qarz o'zgarganda qayta muhrlanadi.
   */
  const [splitTargetSnapshot, setSplitTargetSnapshot] = useState<number | null>(null);
  const splitTarget = splitTargetSnapshot ?? staticTotals?.toPay ?? 0;
  const splitRemaining = round2(splitTarget - paymentsSum);
  // Kichik farq (stol taymeri to'lov satrlari to'ldirilgunicha ishlab ketgani)
  // serverda eng yirik satrga singdiriladi — kassirni bir so'm uchun bloklamaymiz.
  // ASIMMETRIK (server bilan bir xil): singdirish FAQAT bir tomonlama — kam
  // to'lovda (splitRemaining > 0, tolerans ichida) qoldiq singadi, ORTIQCHA
  // to'lov (splitRemaining < 0) esa hech qachon qabul qilinmaydi. Avval abs()
  // ishlatilib, ortiqcha summa ham "yashil" ko'rinar, so'ng server 400 qaytarib
  // kassirga chalkash "mos kelmadi" xatosi chiqardi.
  const splitOk =
    splitRemaining >= -0.01 && splitRemaining <= splitTolerance(receipt, segments, roundingStep);

  // Chegirma / qo'lda tuzatish / qarz belgilari YOKI BAR SUMMASI o'zgarsa nishon
  // qayta muhrlanadi. Bar summasi ro'yxatda bo'lishi SHART: aks holda kassa
  // oynasi ochiq turganda ofitsiant qo'shgan ichimlikdan keyin ekranda "qoldiq 0"
  // yozilib turar, server esa farqni eng yirik to'lov satriga singdirib,
  // OLINMAGAN pulni olingan deb yozardi.
  useEffect(() => {
    if (!split) return;
    setSplitTargetSnapshot(staticTotals?.toPay ?? 0);
    // staticTotals har tikda emas, faqat shu kiritmalar o'zgarganda qayta muhrlaymiz
    // (yaxlitlash qadami ham: egasi sozlamani shu payt o'zgartirsa nishon yangilanadi)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [split, discount, adjustmentAmount, isDebt, isTableDebt, isBarDebt, receipt?.barAmount, roundingStep]);

  /**
   * Bo'lib to'lash yoqilganda birinchi qator qoldiq bilan to'ldiriladi.
   *
   * MUHIM: bu yerda sessiya PAUZAGA OLINMAYDI. Avval "summani muzlatish"
   * uchun server tomonda pauza qo'yilardi — agar kassirning brauzeri yopilsa
   * yoki sahifa yangilansa, sessiya ABADIY pauzada qolib, mijoz o'ynayotgan
   * bo'lsa ham hisob to'xtab turardi. Endi server yakuniy summani o'zi
   * hisoblaydi va kichik vaqt farqini eng yirik to'lov satriga singdiradi.
   */
  const handleSplitToggle = (checked: boolean) => {
    if (!checked) {
      setSplitTargetSnapshot(null);
      return;
    }
    const target = staticTotals?.toPay ?? 0;
    setSplitTargetSnapshot(target);
    form.setFieldsValue({ payments: [{ method: 'cash', amount: target }] });
  };

  /** Oxirgi to'lov qatoriga qoldiqni qo'yish */
  const fillRemaining = () => {
    const rows = (form.getFieldValue('payments') as PaymentRow[] | undefined) ?? [];
    if (rows.length === 0) return;
    const idx = rows.length - 1;
    const sumOthers = rows.reduce((acc, r, i) => (i === idx ? acc : acc + (r?.amount || 0)), 0);
    const next = [...rows];
    next[idx] = { ...next[idx], amount: Math.max(0, round2(splitTarget - sumOthers)) };
    form.setFieldsValue({ payments: next });
  };

  const handleEnd = async () => {
    if (!sessionId || !timing || !receipt) return;
    let values: EndFormValues;
    try {
      values = await form.validateFields();
    } catch {
      return; // maydon xatolari formaning o'zida ko'rsatiladi
    }

    if (values.isDebt && !values.isTableDebt && !values.isBarDebt) {
      message.warning(t('tables.debtNeedsComponent'));
      return;
    }

    // Bitta kalit: onlayn urinish ham, aloqa uzilsa navbatdagi takror ham shuni
    // ishlatadi — "server bajardi, javob yo'qoldi" holatida pul ikki marta yozilmaydi
    const actionKey = newActionKey();

    // Internet yo'q, sessiya hali serverda yo'q yoki stol navbatida amal bor —
    // to'g'ridan-to'g'ri navbatga
    if (offlineModeRef.current) {
      const adjustmentInput = isAdmin && values.adjustmentAmount ? round2(values.adjustmentAmount) : 0;
      if (adjustmentInput !== 0) {
        message.warning(t('offline.checkoutOfflineAdjust'));
        return;
      }
      if (values.isDebt && canDebts) {
        // Qarz faqat ro'yxatdagi mijozga — sababi aniq aytiladi
        if (offlineDebtBlock) {
          message.warning(offlineDebtBlock);
          return;
        }
        if (!values.customerId || !customerById.has(values.customerId)) {
          message.warning(t('offline.debtPickCustomer'));
          return;
        }
      }
      await finishOffline(values, actionKey, Date.now() + offsetMs);
      return;
    }

    // Yuborishdan OLDIN chekni oxirgi marta tekshiramiz: bar summasi
    // o'zgargan bo'lsa kassir noto'g'ri pul olib qo'ymasligi uchun to'xtatamiz
    setSubmitting(true);
    const fresh = await loadReceipt(true);
    if (fresh && Math.abs(fresh.barAmount - receipt.barAmount) > 0.01) {
      setSubmitting(false);
      setBarChanged({ from: receipt.barAmount, to: fresh.barAmount });
      message.warning(t('tables.barChangedWarning'));
      return;
    }
    setSubmitting(false);

    const adjustment =
      isAdmin && values.adjustmentAmount ? round2(values.adjustmentAmount) : 0;
    const totals = computeTotals(
      timing,
      segments,
      receipt.barAmount,
      fallbackPrice,
      values.discount ?? 0,
      adjustment,
      {
        isDebt: !!values.isDebt,
        isTableDebt: !!values.isTableDebt,
        isBarDebt: !!values.isBarDebt,
      },
      Date.now() + offsetMs,
      roundingStep,
    );

    const payload: EndSessionPayload = {
      discount: totals.discount,
      // Server o'zi hisoblagan bar summasi bilan solishtiradi (409 himoyasi)
      expectedBarAmount: receipt.barAmount,
      // Yaxlitlash: ekrandagi yaxlit stol summasi — tugma bosilgandan server
      // yozguncha taymer chegaradan o'tsa ham kassaga AYNAN shu summa yoziladi
      ...(roundingStep > 0 ? { expectedTableAmount: totals.tableAmount } : {}),
      notes: values.notes?.trim() || undefined,
      isDebt: values.isDebt || undefined,
      isTableDebt: values.isDebt ? values.isTableDebt : undefined,
      isBarDebt: values.isDebt ? values.isBarDebt : undefined,
      customerName: values.customerName?.trim() || undefined,
      customerPhone: values.customerPhone?.trim() || undefined,
    };
    if (adjustment !== 0) {
      payload.adjustment = { amount: adjustment, reason: (values.adjustmentReason ?? '').trim() };
    }
    if (values.split) {
      const rows = (values.payments ?? [])
        .filter((r): r is { method: PaymentMethod; amount: number } =>
          Boolean(r?.method && (r?.amount ?? 0) > 0),
        )
        .map((r) => ({ method: r.method, amount: round2(r.amount) }));
      const sum = round2(rows.reduce((acc, r) => acc + r.amount, 0));
      // Kichik vaqt farqini server eng yirik satrga singdiradi; kattarog'ini
      // shu yerda ushlaymiz (server ham qayta tekshiradi). ASIMMETRIK: kam
      // to'lov drifti (drift > 0) tolerans ichida singadi, ORTIQCHA to'lov
      // (drift < -0.01) rad etiladi — server end() dagi shart bilan aynan bir xil.
      const drift = round2(totals.toPay - sum);
      if (drift < -0.01 || drift > splitTolerance(receipt, segments, roundingStep)) {
        message.error(t('tables.splitMismatch'));
        return;
      }
      // 100% qarz: qatorlar bo'sh qoladi — payments umuman yuborilmaydi
      if (rows.length > 0) payload.payments = rows;
    } else {
      payload.paymentMethod = values.paymentMethod;
    }

    setSubmitting(true);
    const submittedAt = Date.now() + offsetMs;
    try {
      const res = await sessionsApi.end(sessionId, payload, actionKey);
      message.success(res.message);
      setResult(res.data);
      // Ism maydoni faqat qarz bo'limida chiziladi — bo'sh bo'lsa server o'yindagi
      // ismni saqlaydi, chek ham o'shani ko'rsatadi
      setPrintCustomer(values.customerName?.trim() || session?.customerName?.trim() || null);
      // Chek uchun bar pozitsiyalari: yakunda yopilgan buyurtmalar (xato bo'lsa — faqat jami)
      const ended = res.data;
      barLinesRef.current = sessionsApi
        .detail(ended.sessionId)
        .then((detail) =>
          receiptBarLines(detail.data.orders, ended.barAmount, (id) => t('orders.unknownProduct', { id })),
        )
        .catch(() => null);
      // O'yin videosi bo'lsa — kod va QR (yozuv tugashini kutmaydi: kod o'yin boshida berilgan)
      if (cameraBeta && ended.sessionId > 0) {
        camerasApi
          .sessionVideos([ended.sessionId])
          .then((videos) => {
            const found = videos.data?.find((v) => v.sessionId === ended.sessionId) ?? null;
            if (found && openSessionRef.current === sessionId) setVideo(found);
          })
          .catch(() => undefined);
      }
      onSettled();
    } catch (err) {
      // Aloqa AYNAN shu so'rovda uzildi: hisob-kitob yo'qolmasin — o'sha kalit
      // bilan navbatga o'tadi (server bajargan bo'lsa takror javobni qaytaradi)
      if (isNetworkError(err) && !values.isDebt && adjustment === 0) {
        setSubmitting(false);
        await finishOffline(values, actionKey, submittedAt);
        return;
      }
      // Qarz (erkin yozilgan ism) va qo'lda tuzatish navbatga o'tmaydi —
      // umumiy "xatolik" o'rniga kassir nima qilishini aniq bilsin
      if (isNetworkError(err)) {
        message.warning(t(adjustment !== 0 ? 'offline.checkoutOfflineAdjust' : 'offline.debtConnectionLost'));
        return;
      }
      // 409 = bar summasi o'zgardi: chekni yangilab, kassirdan qayta tasdiq so'raymiz
      if (isConflict(err)) {
        const updated = await loadReceipt(true);
        if (updated) setBarChanged({ from: receipt.barAmount, to: updated.barAmount });
      }
      message.error(errorMessage(err, t('common.error')));
    } finally {
      setSubmitting(false);
    }
  };

  /**
   * Oflayn yakunlash: navbatga yozish + ekranda/chekda lokal natija.
   * `endedAtMs` — summa AYNAN shu payt bo'yicha hisoblanadi va serverga ham
   * shu payt yuboriladi (server o'sha paytga qayta hisoblaydi).
   *
   * QARZ (ixtiyoriy): faqat ro'yxatdan tanlangan mijozga. Qarz ulushi server
   * bilan bir xil formulada (computeTotals); to'lov ro'yxatiga faqat hozir
   * OLINGAN qism tushadi — 100% qarzda ro'yxat bo'sh ("hech narsa olinmadi").
   */
  const finishOffline = async (values: EndFormValues, key: string, endedAtMs: number) => {
    if (!timing || !receipt || !table || !session) return;
    const debtOn = Boolean(values.isDebt) && canDebts;
    const debtor = debtOn && values.customerId ? customerById.get(values.customerId) ?? null : null;
    if (debtOn && !debtor) {
      message.warning(t('offline.debtPickCustomer'));
      return;
    }
    const debtFlags: DebtFlags = {
      isDebt: debtOn,
      isTableDebt: debtOn && Boolean(values.isTableDebt),
      isBarDebt: debtOn && Boolean(values.isBarDebt),
    };
    const totals = computeTotals(
      timing,
      segments,
      receipt.barAmount,
      fallbackPrice,
      values.discount ?? 0,
      0,
      debtFlags,
      endedAtMs,
      roundingStep,
    );
    let rows: Array<{ method: PaymentMethod; amount: number }>;
    if (values.split) {
      rows = (values.payments ?? [])
        .filter((r): r is { method: PaymentMethod; amount: number } =>
          Boolean(r?.method && (r?.amount ?? 0) > 0),
        )
        .map((r) => ({ method: r.method, amount: round2(r.amount) }));
      const drift = round2(totals.toPay - rows.reduce((acc, r) => acc + r.amount, 0));
      if (drift < -0.01 || drift > splitTolerance(receipt, segments, roundingStep)) {
        message.error(t('tables.splitMismatch'));
        return;
      }
    } else {
      rows = totals.toPay > 0 ? [{ method: values.paymentMethod, amount: totals.toPay }] : [];
    }

    setSubmitting(true);
    try {
      await queueEndSession(
        table,
        session,
        {
          // Kassada HAQIQATDA olingan pul — bo'sh ro'yxat ham aniq yuboriladi
          payments: rows,
          discount: totals.discount,
          expectedBarAmount: receipt.barAmount,
          // Yaxlitlash: kassada olingan yaxlit summa (server shu paytga qayta hisoblaydi)
          ...(roundingStep > 0 ? { expectedTableAmount: totals.tableAmount } : {}),
          notes: values.notes?.trim() || undefined,
          // Qarzda ism/telefon ro'yxatdagi yozuvdan (server ham shundan oladi)
          customerName: debtor ? debtor.name : values.customerName?.trim() || undefined,
          customerPhone: debtor ? debtor.phone ?? undefined : values.customerPhone?.trim() || undefined,
          ...(debtor
            ? {
                isDebt: true,
                isTableDebt: debtFlags.isTableDebt,
                isBarDebt: debtFlags.isBarDebt,
                customerId: debtor.id,
              }
            : {}),
        },
        totals.toPay,
        key,
        endedAtMs,
        totals.debt,
      );
    } catch (err) {
      message.error(errorMessage(err, t('common.error')));
      return;
    } finally {
      setSubmitting(false);
    }

    setResult({
      sessionId: session.id,
      durationSeconds: totals.seconds,
      durationMinutes: Math.ceil(totals.seconds / 60),
      tableAmount: totals.tableAmount,
      tableAmountExact: totals.tableExact,
      tableRounding: totals.tableRounding,
      roundingStep,
      barAmount: totals.barAmount,
      discount: totals.discount,
      adjustmentAmount: 0,
      adjustmentReason: null,
      totalAmount: totals.total,
      paidNow: round2(rows.reduce((acc, r) => acc + r.amount, 0)),
      payments: rows,
      // Chekda qarz ulushi ko'rinadi (server aloqa tiklanganda qayta tekshiradi)
      totalDebt: debtor ? totals.debt : 0,
      debtId: null,
      isDebt: Boolean(debtor) && totals.debt > 0,
      segments: null,
      session,
      serverNow: new Date(endedAtMs).toISOString(),
    });
    setSavedOffline(true);
    setPrintCustomer(debtor ? debtor.name : values.customerName?.trim() || session.customerName?.trim() || null);
    message.success(t('offline.checkoutOfflineSaved'));
    onSettled();
  };

  /** Yopish — yuborish davom etayotganda bloklanadi (yarim holat qolmasin) */
  const handleClose = () => {
    if (submitting) return;
    onClose();
  };

  /**
   * Chekni chop etish — brendlangan 80 mm maket (utils/receipt.ts): tepada
   * kichik logo va billiardclub.uz, klub nomi va manzili, o'yin, bar
   * pozitsiyalari, katta JAMI, to'lovlar; eng pastda "by billiardclub.uz".
   */
  const handlePrint = async () => {
    if (!result || printing) return;
    setPrinting(true);
    try {
      const barLines = barLinesRef.current
        ? await withTimeout(barLinesRef.current, BAR_LINES_WAIT_MS, null)
        : null;
      // Internetsiz boshlangan o'yinning ID si sintetik (manfiy) — chekda raqam chiqmaydi
      const number = result.sessionId > 0 ? result.sessionId : null;
      const html = renderCheckoutReceipt(
        {
          club: { name: clubName, address: clubAddress },
          number,
          table: table ? { number: table.number, name: table.name } : null,
          startedAt: session?.startTime ?? null,
          endedAt: result.endTime ?? result.serverNow ?? new Date().toISOString(),
          durationSeconds: result.durationSeconds,
          cashier: user?.name ?? null,
          customer: printCustomer,
          segments: result.segments,
          // Yaxlitlash chekda ko'rsatilmaydi: kassaga yozilgan (yaxlit) stol summasi
          tableAmount: result.tableAmount,
          barLines,
          barAmount: result.barAmount,
          discount: result.discount,
          adjustment:
            result.adjustmentAmount !== 0
              ? { amount: result.adjustmentAmount, reason: result.adjustmentReason }
              : null,
          total: result.totalAmount,
          paidNow: result.paidNow,
          payments: result.payments,
          debt: result.totalDebt,
          offline: savedOffline,
          video: videoUsable
            ? {
                code: video.displayCode,
                bot: botUsernameOf(video.botLink),
                qrSvg: videoQrRef.current?.querySelector('svg')?.outerHTML ?? null,
              }
            : null,
        },
        t,
        currency,
      );
      printHtml(number ? `${t('tables.receipt')} #${number}` : t('tables.receipt'), html, {
        css: RECEIPT_CSS,
        fonts: RECEIPT_FONTS,
        lang: i18n.language,
      });
    } finally {
      setPrinting(false);
    }
  };

  const live = receipt?.live !== false;

  // Klaviatura yorliqlari (POS tezligi): Enter — yakunlash (End tugmasi ruxsat
  // bergandagina, TEXTAREA va ochiladigan ro'yxatdan tashqari), 1/2/3 — naqd/karta/o'tkazma (faqat
  // bo'linmagan to'lov va matn maydonidan tashqarida — summa yozishni buzmaydi).
  // Eng so'nggi holat ref orqali o'qiladi — listener bir marta bog'lanadi.
  const kbdRef = useRef<{ canConfirm: boolean; confirm: () => void; split: boolean }>({
    canConfirm: false,
    confirm: () => undefined,
    split: false,
  });
  kbdRef.current = {
    canConfirm: !result && live && !!timing && !barChanged && !(split && !splitOk) && !submitting,
    confirm: () => void handleEnd(),
    split,
  };
  useEffect(() => {
    if (!table) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName;
      const typing =
        tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!el?.isContentEditable;
      const s = kbdRef.current;
      // Ochiladigan ro'yxat (mijoz, to'lov usuli) ichidagi Enter faqat variantni
      // tanlaydi — hisob-kitobni yakunlab yubormaydi (masalan oflayn qarzda
      // mijozni tanlash bilan birga noto'g'ri mijozga qarz yozilib ketmasin)
      const inSelect = Boolean(el?.closest('.ant-select'));
      if (e.key === 'Enter' && tag !== 'TEXTAREA' && !e.isComposing && !inSelect) {
        if (s.canConfirm) {
          e.preventDefault();
          s.confirm();
        }
        return;
      }
      if (!s.split && !typing && (e.key === '1' || e.key === '2' || e.key === '3')) {
        const idx = Number(e.key) - 1;
        if (idx < PAYMENT_METHODS.length) {
          e.preventDefault();
          form.setFieldValue('paymentMethod', PAYMENT_METHODS[idx]);
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [table, form]);

  /* ------------------------------------------------------------ Render */

  const videoUsable = !!video && video.state !== 'unavailable' && video.state !== 'expired';
  const successView = result && (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ textAlign: 'center', padding: '8px 0' }}>
        {reduceMotion ? (
          <CheckCircleOutlined style={{ fontSize: 42, color: TOKENS.color.semantic.success }} />
        ) : (
          <motion.span
            initial={{ scale: 0.4, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ type: 'spring', stiffness: 400, damping: 16 }}
            style={{ display: 'inline-block' }}
          >
            <CheckCircleOutlined style={{ fontSize: 42, color: TOKENS.color.semantic.success }} />
          </motion.span>
        )}
        <Title level={4} style={{ marginTop: 12, marginBottom: 0 }}>
          {t('tables.endedTitle')}
        </Title>
        {savedOffline && (
          <Tag icon={<CloudSyncOutlined />} color="warning" style={{ marginTop: 8, marginInlineEnd: 0 }}>
            {t('offline.checkoutOfflineReceipt')}
          </Tag>
        )}
      </div>
      <div
        style={{
          background: TOKENS.color.bg.bg1,
          border: `1px solid ${TOKENS.color.border.subtle}`,
          borderRadius: TOKENS.radius.md,
          padding: 16,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        <div style={rowStyle}>
          <Text type="secondary">{t('common.duration')}</Text>
          <span className="timer-display" style={{ fontWeight: 700 }}>
            {formatSeconds(result.durationSeconds)}
          </span>
        </div>
        <div style={rowStyle}>
          <Text type="secondary">{t('tables.tableAmount')}</Text>
          <MoneyText amount={result.tableAmount} currency={currency} size="md" />
        </div>
        {(result.tableRounding ?? 0) !== 0 && (() => {
          const shown = roundingForDisplay(
            result.tableAmount,
            result.tableAmountExact ?? round2(result.tableAmount - (result.tableRounding ?? 0)),
          );
          return (
            <div style={{ ...rowStyle, fontSize: 12.5 }}>
              <Text type="secondary" className="tabular-nums">
                {result.roundingStep
                  ? t('tables.roundingRow', { step: formatNumber(result.roundingStep) })
                  : t('tables.rounding')}
                {' · '}
                {t('tables.roundingExact', { amount: formatNumber(shown.exact) })}
              </Text>
              <Text type="secondary" className="tabular-nums">{signedNumber(shown.delta)}</Text>
            </div>
          );
        })()}
        <div style={rowStyle}>
          <Text type="secondary">{t('tables.barAmount')}</Text>
          <MoneyText amount={result.barAmount} currency={currency} size="md" />
        </div>
        <BarItemsList items={receipt?.barItems} barAmount={result.barAmount} />
        {result.discount > 0 && (
          <div style={rowStyle}>
            <Text type="secondary">{t('common.discount')}</Text>
            <MoneyText
              amount={-result.discount}
              currency={currency}
              size="sm"
              color={TOKENS.color.semantic.warning}
            />
          </div>
        )}
        {result.adjustmentAmount !== 0 && (
          <div style={rowStyle}>
            <Text type="secondary">
              {t('tables.adjustment')}
              {result.adjustmentReason ? ` — ${result.adjustmentReason}` : ''}
            </Text>
            <MoneyText amount={result.adjustmentAmount} currency={currency} size="sm" signed />
          </div>
        )}
        <Divider style={{ margin: '4px 0' }} />
        <div style={rowStyle}>
          <Text strong>{t('common.total')}</Text>
          <MoneyText amount={result.totalAmount} currency={currency} size="lg" />
        </div>
        {result.totalDebt > 0 && (
          <div style={rowStyle}>
            <Text type="secondary">{t('tables.debtAmount')}</Text>
            <MoneyText
              amount={result.totalDebt}
              currency={currency}
              size="md"
              color={TOKENS.color.semantic.error}
            />
          </div>
        )}
        <div style={rowStyle}>
          <Text strong style={{ color: TOKENS.color.gold.base }}>
            {t('tables.paidNow')}
          </Text>
          <MoneyText
            amount={result.paidNow}
            currency={currency}
            size="xl"
            color={TOKENS.color.gold.base}
          />
        </div>
        {result.payments.length > 1 && (
          <div style={{ borderTop: `1px dashed ${TOKENS.color.border.base}`, paddingTop: 8 }}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {t('tables.paymentsTitle')}
            </Text>
            {result.payments.map((p, i) => (
              <div key={i} style={{ ...rowStyle, fontSize: 12.5 }}>
                <Text type="secondary">{t(`payment.${p.method}`)}</Text>
                <MoneyText amount={p.amount} size="sm" color={TOKENS.color.text.secondary} />
              </div>
            ))}
          </div>
        )}
      </div>
      {videoUsable && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 14,
            padding: 12,
            borderRadius: TOKENS.radius.md,
            border: `1px solid ${TOKENS.color.border.subtle}`,
            background: TOKENS.color.bg.bg1,
          }}
        >
          {video.botLink && (
            <div ref={videoQrRef} style={{ flex: 'none', padding: 5, borderRadius: 10, background: '#fff', lineHeight: 0 }}>
              <QRCode
                type="svg"
                value={video.botLink}
                size={96}
                bordered={false}
                color="#000"
                bgColor="#fff"
                errorLevel="M"
                style={{ padding: 0 }}
              />
            </div>
          )}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              <VideoCameraOutlined /> {t('cameras.receiptTitle')}
            </Text>
            <Text
              strong
              copyable={{ text: video.displayCode }}
              style={{ fontFamily: FONT_FAMILY_MONO, fontSize: 20, letterSpacing: 1 }}
            >
              {video.displayCode}
            </Text>
            <Text type="secondary" style={{ fontSize: 12, lineHeight: 1.4 }}>
              {botUsernameOf(video.botLink)
                ? t('cameras.codeHint', { bot: botUsernameOf(video.botLink) })
                : t('cameras.codeHintNoBot')}
            </Text>
          </div>
        </div>
      )}
      <Row gutter={8}>
        <Col span={12}>
          <Button block icon={<PrinterOutlined />} loading={printing} onClick={() => void handlePrint()}>
            {t('tables.printReceipt')}
          </Button>
        </Col>
        <Col span={12}>
          <Button block type="primary" onClick={onClose}>
            {t('btn.close')}
          </Button>
        </Col>
      </Row>
    </div>
  );

  return (
    <Drawer
      rootClassName="table-checkout-drawer"
      title={`${t('tables.checkoutTitle')} — ${t('common.table')} ${table?.number ?? ''}`}
      open={!!table}
      onClose={handleClose}
      width="min(560px, 100vw)"
      destroyOnHidden
      maskClosable={!submitting}
      closable={!submitting}
      keyboard={!submitting}
      footer={
        !result && live && timing ? (
          <div>
          {receipt && <LiveReceipt compact timing={timing} segments={segments} barAmount={receipt.barAmount}
            fallbackPrice={fallbackPrice} discount={discount} adjustment={adjustmentAmount} flags={flags}
            offsetMs={offsetMs} currency={currency} roundingStep={roundingStep} />}
          <Row gutter={8}>
            <Col span={10}>
              <Button block onClick={handleClose} disabled={submitting}>
                {t('btn.cancel')}
              </Button>
            </Col>
            <Col span={14}>
              <Button
                block
                type="primary"
                icon={<DollarOutlined />}
                loading={submitting}
                disabled={!!barChanged || (split && !splitOk)}
                onClick={() => void handleEnd()}
              >
                {isDebt ? t('tables.endDebt') : t('tables.endPay')}
              </Button>
            </Col>
          </Row>
          </div>
        ) : null
      }
    >
      {result ? (
        successView
      ) : receiptLoading && !receipt ? (
        <Skeleton active paragraph={{ rows: 8 }} />
      ) : receiptError ? (
        <Alert
          type="error"
          showIcon
          message={t('tables.receiptError')}
          action={
            <Button size="small" onClick={() => void loadReceipt()}>
              {t('tables.retry')}
            </Button>
          }
        />
      ) : !live ? (
        <Alert type="warning" showIcon message={t('tables.alreadyEnded')} />
      ) : timing && receipt ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Internetsiz (yoki navbat orqali) hisob-kitob — kassir summa qayerdan
              kelganini va nega navbatga ketishini bilsin */}
          {offlineMode && (
            <Alert
              type="info"
              showIcon
              icon={<CloudSyncOutlined />}
              message={t(online && pendingOps ? 'offline.checkoutQueuedTitle' : 'offline.checkoutOfflineTitle')}
              description={t(online && pendingOps ? 'offline.checkoutQueuedDesc' : 'offline.checkoutOfflineDesc')}
            />
          )}

          {/* Bar summasi drawer ochiq turganda o'zgardi — kassir yangi
              summani ko'rib, ATAYLAB qayta tasdiqlashi shart */}
          {barChanged && (
            <Alert
              type="warning"
              showIcon
              message={t('tables.barChangedTitle')}
              description={`${formatNumber(barChanged.from)} → ${formatNumber(barChanged.to)} ${currency}`}
              action={
                <Button size="small" type="primary" onClick={() => setBarChanged(null)}>
                  {t('tables.barChangedAck')}
                </Button>
              }
            />
          )}

          {/* Vaqti tugab to'xtagan (to'lanmagan) yoki pauzadagi o'yin */}
          <SessionStateNotice timing={timing} timeUpAt={receipt.timeUpAt ?? null} offsetMs={offsetMs}
            lightOff={table?.lightControl === true} />

          <LiveReceipt
            timing={timing}
            segments={segments}
            barAmount={receipt.barAmount}
            barItems={receipt.barItems}
            fallbackPrice={fallbackPrice}
            discount={discount}
            adjustment={adjustmentAmount}
            flags={flags}
            offsetMs={offsetMs}
            currency={currency}
            limitAmount={session?.limitAmount ?? null}
            roundingStep={roundingStep}
          />

          <Form form={form} layout="vertical" requiredMark={false}>
            <Row gutter={12}>
              <Col xs={24} sm={12}>
                <Form.Item name="discount" label={t('common.discount')} style={{ marginBottom: 12 }}>
                  <InputNumber
                    min={0}
                    step={1000}
                    style={{ width: '100%' }}
                    formatter={moneyFormatter}
                    parser={moneyParser}
                  />
                </Form.Item>
              </Col>
              {!split && (
                <Col xs={24} sm={12}>
                  <Form.Item
                    name="paymentMethod"
                    label={t('payment.method')}
                    rules={[{ required: true, message: t('tables.paymentRequired') }]}
                    style={{ marginBottom: 12 }}
                  >
                    {/* Planshetda bitta katta teginish (dropdown emas); 1/2/3
                        klavishlari ham shu tartibga mos tushadi */}
                    <Segmented
                      block
                      size="large"
                      options={PAYMENT_METHODS.map((m) => ({ value: m, label: t(`payment.${m}`) }))}
                    />
                  </Form.Item>
                </Col>
              )}
            </Row>

            {/* Qo'lda tuzatish — faqat admin */}
            {/* Oflaynda yashiriladi: tuzatish huquqi va sababi serverda tekshiriladi —
                admin nega maydon yo'qligini bilsin */}
            {isAdmin && offlineMode && (
              <Text type="secondary" style={{ display: 'block', fontSize: 12.5, marginBottom: 12 }}>
                {t('offline.checkoutOfflineAdjust')}
              </Text>
            )}
            {isAdmin && !offlineMode && (
              <Row gutter={12}>
                <Col span={12}>
                  <Form.Item
                    name="adjustmentAmount"
                    label={t('tables.adjustment')}
                    tooltip={t('tables.adjustmentHint')}
                    style={{ marginBottom: 12 }}
                  >
                    <InputNumber
                      step={1000}
                      style={{ width: '100%' }}
                      formatter={moneyFormatter}
                      parser={moneyParser}
                    />
                  </Form.Item>
                </Col>
                <Col span={12}>
                  <Form.Item
                    name="adjustmentReason"
                    label={t('tables.adjustmentReason')}
                    rules={
                      adjustmentAmount !== 0
                        ? [{ required: true, whitespace: true, message: t('tables.reasonRequired') }]
                        : []
                    }
                    style={{ marginBottom: 12 }}
                  >
                    <Input maxLength={200} />
                  </Form.Item>
                </Col>
              </Row>
            )}

            {/* Bo'lib to'lash */}
            <Form.Item
              name="split"
              valuePropName="checked"
              label={t('tables.splitPayment')}
              style={{ marginBottom: split ? 8 : 12 }}
            >
              <Switch onChange={handleSplitToggle} />
            </Form.Item>

            {split && (
              <div
                style={{
                  border: `1px solid ${TOKENS.color.border.base}`,
                  borderRadius: TOKENS.radius.md,
                  padding: 12,
                  marginBottom: 12,
                }}
              >
                <Form.List name="payments">
                  {(fields, { add, remove }) => (
                    <>
                      {fields.map(({ key, name, ...rest }) => (
                        <Row key={key} gutter={8} align="middle" style={{ marginBottom: 8 }}>
                          <Col flex="120px">
                            <Form.Item
                              {...rest}
                              name={[name, 'method']}
                              rules={[{ required: true, message: t('tables.splitMethodRequired') }]}
                              style={{ margin: 0 }}
                            >
                              <Select
                                options={PAYMENT_METHODS.map((m) => ({
                                  value: m,
                                  label: t(`payment.${m}`),
                                }))}
                              />
                            </Form.Item>
                          </Col>
                          <Col flex="auto">
                            <Form.Item
                              {...rest}
                              name={[name, 'amount']}
                              rules={[{ required: true, message: t('tables.splitAmountRequired') }]}
                              style={{ margin: 0 }}
                            >
                              <InputNumber
                                min={0}
                                step={1000}
                                style={{ width: '100%' }}
                                formatter={moneyFormatter}
                                parser={moneyParser}
                              />
                            </Form.Item>
                          </Col>
                          <Col flex="36px">
                            <Button
                              danger
                              type="text"
                              icon={<DeleteOutlined />}
                              onClick={() => remove(name)}
                              aria-label={t('btn.delete')}
                            />
                          </Col>
                        </Row>
                      ))}
                      <Row gutter={8}>
                        <Col span={12}>
                          <Button
                            type="dashed"
                            block
                            icon={<PlusOutlined />}
                            onClick={() => add({ method: 'cash', amount: Math.max(0, splitRemaining) })}
                          >
                            {t('tables.splitAdd')}
                          </Button>
                        </Col>
                        <Col span={12}>
                          <Button block onClick={fillRemaining} disabled={fields.length === 0}>
                            {t('tables.splitFillRemaining')}
                          </Button>
                        </Col>
                      </Row>
                    </>
                  )}
                </Form.List>

                {/* Jonli tekshiruv: yig'indi = hozir to'lanadigan summa */}
                <div style={{ ...rowStyle, marginTop: 10 }}>
                  <Text type="secondary" style={{ fontSize: 12.5 }}>
                    {t('tables.splitSum')}
                  </Text>
                  <MoneyText
                    amount={paymentsSum}
                    currency={currency}
                    size="sm"
                    color={splitOk ? TOKENS.color.semantic.success : TOKENS.color.semantic.error}
                  />
                </div>
                {!splitOk && (
                  <div style={rowStyle}>
                    <Text type="secondary" style={{ fontSize: 12.5 }}>
                      {t('tables.splitRemaining')}
                    </Text>
                    <MoneyText
                      amount={splitRemaining}
                      currency={currency}
                      size="sm"
                      signed
                    />
                  </div>
                )}
                {!splitOk && (
                  <Text type="warning" style={{ fontSize: 12, display: 'block', marginTop: 4 }}>
                    {t('tables.splitMismatch')}
                  </Text>
                )}
              </div>
            )}

            {/* Qarz — "Qarzlar daftari" tarif imkoniyati; yo'q bo'lsa tanlov ko'rinmaydi.
                Internetsiz — faqat ro'yxatdagi mijozga; mumkin bo'lmasa sababi yoziladi */}
            {canDebts && <Form.Item
              name="isDebt"
              valuePropName="checked"
              label={t('tables.debtQuestion')}
              extra={offlineMode ? (offlineDebtBlock ?? t('offline.debtOfflineHint')) : undefined}
              style={{ marginBottom: 12 }}
            >
              {/* Yoqilgan holatda hech qachon qulflanmaydi: kassir uni o'chirib,
                  to'liq to'lovga o'ta olishi shart */}
              <Switch
                disabled={offlineMode && offlineDebtBlock !== null && !isDebt}
                checkedChildren={t('status.debt')}
                unCheckedChildren={t('status.paid')}
              />
            </Form.Item>}

            {isDebt && (
              <>
                <Row gutter={12}>
                  <Col span={12}>
                    <Form.Item
                      name="isTableDebt"
                      valuePropName="checked"
                      label={t('tables.tableDebt')}
                      style={{ marginBottom: 12 }}
                    >
                      <Switch />
                    </Form.Item>
                  </Col>
                  <Col span={12}>
                    <Form.Item
                      name="isBarDebt"
                      valuePropName="checked"
                      label={t('tables.barDebt')}
                      style={{ marginBottom: 12 }}
                    >
                      <Switch />
                    </Form.Item>
                  </Col>
                </Row>
                {offlineMode ? (
                  /* Internetsiz: faqat saqlangan ro'yxatdagi MAVJUD mijoz. Ro'yxatda
                     yo'q (yangi yoki internetsiz qo'shilgan) mijoz tanlanmaydi —
                     qidiruv natijasi bo'sh bo'lsa sababi aniq yoziladi */
                  <Form.Item
                    name="customerId"
                    label={t('offline.debtCustomer')}
                    rules={[{ required: true, message: t('offline.debtPickCustomer') }]}
                    extra={directoryNote}
                    style={{ marginBottom: 12 }}
                  >
                    <Select<number>
                      showSearch
                      allowClear
                      loading={directory.status === 'loading'}
                      placeholder={t('offline.debtCustomerPlaceholder')}
                      options={customerOptions}
                      filterOption={(input, option) => {
                        const customer = option ? customerById.get(Number(option.value)) : undefined;
                        return customer ? customerMatches(customer, input) : false;
                      }}
                      notFoundContent={
                        directory.status === 'loading' ? null : (
                          <Text type="secondary" style={{ whiteSpace: 'normal', fontSize: 12.5 }}>
                            {t('offline.debtCustomerNotListed')}
                          </Text>
                        )
                      }
                      onChange={(id?: number) => {
                        // Ism/telefon ham to'ldiriladi: aloqa tiklanib forma onlayn
                        // rejimga o'tsa, kassir o'sha mijozni ko'rib turadi
                        const customer = id !== undefined ? customerById.get(id) : undefined;
                        form.setFieldsValue({
                          customerName: customer?.name ?? '',
                          customerPhone: customer?.phone ?? '',
                        });
                      }}
                    />
                  </Form.Item>
                ) : (
                  <>
                    <Form.Item
                      name="customerName"
                      label={t('tables.customerName')}
                      rules={[{ required: true, whitespace: true, message: t('tables.nameRequired') }]}
                      style={{ marginBottom: 12 }}
                    >
                      <Input maxLength={100} />
                    </Form.Item>
                    <Form.Item name="customerPhone" label={t('common.phone')} style={{ marginBottom: 12 }}>
                      <Input maxLength={20} placeholder="+998" />
                    </Form.Item>
                  </>
                )}
              </>
            )}

            <Form.Item name="notes" label={t('common.notes')} style={{ marginBottom: 0 }}>
              <Input.TextArea maxLength={2000} rows={2} />
            </Form.Item>
          </Form>
        </div>
      ) : null}
    </Drawer>
  );
};

export default CheckoutDrawer;
