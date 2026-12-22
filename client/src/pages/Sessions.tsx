import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Alert,
  App,
  Button,
  Card,
  Col,
  Descriptions,
  Divider,
  Drawer,
  Grid,
  Input,
  Row,
  Select,
  Skeleton,
  Space,
  Table,
  Tooltip,
  Typography,
} from 'antd';
import { EditOutlined, HistoryOutlined, SwapOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import dayjs from 'dayjs';
import { useTranslation } from 'react-i18next';
import { errorMessage, sessionsApi } from '../api';
import {
  ElapsedTime,
  EmptyState,
  MoneyText,
  PageHeader,
  PageTransition,
  StatusTag,
} from '../components/ui';
import { useCurrency } from '../context/AppSettingsContext';
import { useAuth } from '../context/AuthContext';
import { useConnection } from '../context/ConnectionContext';
import { TOKENS } from '../theme/tokens';
import type {
  OrderItem,
  PaymentMethod,
  Session,
  SessionReceipt,
  SessionSegment,
  SessionStatus,
} from '../types';
import { formatDuration, formatElapsed, formatNumber } from '../utils/format';
import { PAYMENT_EDIT_WINDOW_HOURS, mergePaymentRows, paymentEditLock } from '../utils/paymentEdit';
import { roundingForDisplay } from '../utils/rounding';
import { clockOffsetMs, round2, sessionElapsedMs } from '../utils/session';
import PaymentMethodModal from './sessions/PaymentMethodModal';
import SessionCards from './sessions/SessionCards';
import SessionVideoPanel from './sessions/SessionVideoPanel';
import VideoBadge from '../components/cameras/VideoBadge';
import { useCameraBeta } from '../hooks/useCameraBeta';
import { useSessionVideos } from '../hooks/useSessionVideos';

const { Text, Title } = Typography;

const STATUS_OPTIONS: SessionStatus[] = ['active', 'paused', 'completed', 'cancelled'];
const DEFAULT_PAGE_SIZE = 10;

interface FetchParams {
  page: number;
  pageSize: number;
  status: SessionStatus | 'all';
  search: string;
}

const isLive = (s: Pick<Session, 'status'>): boolean =>
  s.status === 'active' || s.status === 'paused';

/** Chek jadvalidagi pozitsiya: bekor qilingan buyurtmadan kelganligi belgisi bilan */
interface ReceiptItem extends OrderItem {
  cancelled: boolean;
}

/** Segmentning faol (pauzasiz) davomiyligi, ms */
const segmentActiveMs = (seg: SessionSegment, session: Session): number => {
  const endMs = seg.endedAt
    ? new Date(seg.endedAt).getTime()
    : session.endTime
      ? new Date(session.endTime).getTime()
      : Date.now();
  return Math.max(0, endMs - new Date(seg.startedAt).getTime() - (seg.pausedMs || 0));
};

/**
 * O'yinlar tarixi — o'yin yakunlash Stollar sahifasida. Bu yerda yakunlangan o'yinning
 * to'lov turini tuzatish mumkin (naqd ↔ karta ↔ o'tkazma; admin va kassir).
 */
const Sessions = () => {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const currency = useCurrency();
  const { hasRole } = useAuth();
  const { online } = useConnection();
  // To'lov turini tuzatish: admin va kassir; kassir chegaralari (yopilgan smena,
  // eski o'yin) — paymentEditLock, server ham tekshiradi
  const canEditPayments = hasRole('superadmin', 'admin', 'kassir');
  const isManager = hasRole('superadmin', 'admin');
  // Telefonda keng jadval o'rniga kartalar (gorizontal surish yo'q)
  const isPhone = Grid.useBreakpoint().md === false;
  const [payEditOpen, setPayEditOpen] = useState(false);

  const [sessions, setSessions] = useState<Session[]>([]);
  // O'yin videosi (kameralar sinov rejimi): ko'rinib turgan o'yinlar uchun kod va holat
  const cameraBeta = useCameraBeta();
  const { videos, forget: forgetVideo } = useSessionVideos(
    sessions.map((s) => s.id),
    cameraBeta,
  );
  const hasVideos = Object.keys(videos).length > 0;
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [status, setStatus] = useState<SessionStatus | 'all'>('all');
  const [search, setSearch] = useState('');

  // Tafsilotlar keshi (segmentlar/to'lovlar ro'yxatda kelmaydi — detal so'raladi)
  const [details, setDetails] = useState<Record<number, Session>>({});
  const [drawerId, setDrawerId] = useState<number | null>(null);
  const [detailError, setDetailError] = useState(false);
  const [liveReceipt, setLiveReceipt] = useState<SessionReceipt | null>(null);
  const [receiptLoading, setReceiptLoading] = useState(false);
  const [receiptError, setReceiptError] = useState(false);
  // Server soat siljishi: jonli taymerlar Date.now() + offsetMs bilan yuritiladi
  const [offsetMs, setOffsetMs] = useState(0);

  /**
   * Chek so'rovi navbati tokeni: sekin kelgan ESKI sessiya cheki yangi
   * drawer ustiga yozilib, boshqa o'yinning pulini ko'rsatib qo'ymasin
   * (Reservations.tsx dagi requestIdRef bilan bir xil naqsh).
   */
  const openReceiptRef = useRef<number | null>(null);

  // `t` yuklash callbackining bog'liqligi EMAS: til almashganda ro'yxat
  // standart filtrlar bilan jimgina qayta yuklanib ketmasin
  const tRef = useRef(t);
  tRef.current = t;

  // Filtr qiymatlari to'g'ridan-to'g'ri uzatiladi (eski stale-closure xatosi takrorlanmasin)
  const fetchSessions = useCallback(
    async ({ page: p, pageSize: ps, status: st, search: q }: FetchParams) => {
      setLoading(true);
      try {
        const params: { page: number; limit: number; status?: SessionStatus; search?: string } = {
          page: p,
          limit: ps,
        };
        if (st !== 'all') params.status = st;
        if (q) params.search = q;
        const res = await sessionsApi.list(params);
        setSessions(res.data);
        setTotal(res.pagination?.total ?? 0);
        if (res.serverNow) setOffsetMs(clockOffsetMs(res.serverNow));
      } catch (err) {
        message.error(errorMessage(err, tRef.current('common.error')));
      } finally {
        setLoading(false);
        setLoaded(true);
      }
    },
    [message],
  );

  useEffect(() => {
    void fetchSessions({ page: 1, pageSize: DEFAULT_PAGE_SIZE, status: 'all', search: '' });
  }, [fetchSessions]);

  const handleSearch = (value: string) => {
    const q = value.trim();
    setSearch(q);
    setPage(1);
    void fetchSessions({ page: 1, pageSize, status, search: q });
  };

  const handleStatusChange = (value: SessionStatus | 'all') => {
    setStatus(value);
    setPage(1);
    void fetchSessions({ page: 1, pageSize, status: value, search });
  };

  /** Detalni yuklab keshlaydi (kengaytirish va chek draweri uchun) */
  const ensureDetail = useCallback(
    async (record: Session) => {
      // Kesh faqat holati o'zgarmagan bo'lsa yaroqli — boshqa terminalda
      // yakunlangan sessiya jonli (nol chek bilan) ko'rinib qolmasin
      if (details[record.id] && details[record.id].status === record.status) return;
      setDetailError(false);
      try {
        const res = await sessionsApi.detail(record.id);
        if (res.data.serverNow) setOffsetMs(clockOffsetMs(res.data.serverNow));
        setDetails((prev) => ({ ...prev, [record.id]: res.data }));
      } catch (err) {
        // Xato holati saqlanadi — aks holda drawer abadiy skeletda qotib qolardi
        setDetailError(true);
        message.error(errorMessage(err, t('common.error')));
      }
    },
    [details, message, t],
  );

  /**
   * Jonli chekni serverdan oladi. Javob FAQAT ayni shu sessiya draweri
   * hali ochiq bo'lsa yoziladi (eskirgan javob tashlab yuboriladi).
   */
  const loadLiveReceipt = (sessionId: number) => {
    openReceiptRef.current = sessionId;
    setReceiptLoading(true);
    setReceiptError(false);
    setLiveReceipt(null);
    sessionsApi
      .receipt(sessionId)
      .then((res) => {
        if (openReceiptRef.current !== sessionId) return;
        setOffsetMs(clockOffsetMs(res.data.serverNow));
        setLiveReceipt(res.data);
      })
      .catch((err) => {
        if (openReceiptRef.current !== sessionId) return;
        // Xato bo'lsa "0 so'm" emas, aniq xato paneli ko'rsatiladi
        setReceiptError(true);
        message.error(errorMessage(err, t('common.error')));
      })
      .finally(() => {
        if (openReceiptRef.current === sessionId) setReceiptLoading(false);
      });
  };

  const openDrawer = (record: Session) => {
    setDrawerId(record.id);
    setDetailError(false);
    void ensureDetail(record);
    // Jonli sessiya uchun serverdan sekundlik chek olamiz
    if (isLive(record)) {
      loadLiveReceipt(record.id);
    } else {
      openReceiptRef.current = record.id;
      setLiveReceipt(null);
      setReceiptError(false);
      setReceiptLoading(false);
    }
  };

  const closeDrawer = () => {
    // Ochiq chek tokeni bekor qilinadi — yopilgandan keyin kelgan javob yozilmasin
    openReceiptRef.current = null;
    setDrawerId(null);
    setDetailError(false);
    setPayEditOpen(false);
  };

  /** Detalni qayta yuklash — drawerdagi xato panelidan */
  const retryDetail = () => {
    const record = sessions.find((s) => s.id === drawerId);
    if (record) void ensureDetail(record);
  };

  /** Yakunlangan sessiya davomiyligi — sekundlik aniqlikda */
  const completedDuration = (s: Session): string => {
    if (s.durationSeconds != null) return formatElapsed(s.durationSeconds * 1000);
    if (s.durationMinutes != null)
      return formatDuration(s.durationMinutes, t('common.hours'), t('common.minutes'));
    return '—';
  };

  // Jadval ustunlari va telefon kartalari bir xil ko'rinishdagi qismlardan foydalanadi
  const renderDuration = (s: Session) =>
    isLive(s) ? (
      // Jonli sekundlik taymer — faqat shu katak har soniyada qayta render bo'ladi
      <ElapsedTime
        from={s.startTime}
        computeMs={(now) => sessionElapsedMs(s, now + offsetMs)}
        paused={s.status === 'paused'}
        style={{
          fontSize: 13,
          color:
            s.status === 'paused'
              ? TOKENS.color.semantic.warning
              : TOKENS.color.neonGreen,
        }}
      />
    ) : (
      <span className="timer-display" style={{ fontSize: 13 }}>
        {completedDuration(s)}
      </span>
    );
  const renderStatusTag = (s: Session) => (
    <StatusTag status={s.status} label={t(`status.${s.status}`)} />
  );
  const renderPayTag = (s: Session) => {
    if (s.status !== 'completed') return '—';
    return s.isPaid ? (
      <StatusTag status="paid" label={t('status.paid')} />
    ) : (
      <StatusTag status="debt" label={t('status.debt')} />
    );
  };

  const columns: ColumnsType<Session> = [
    {
      title: t('common.table'),
      key: 'table',
      render: (_, s) => {
        const segCount = details[s.id]?.segments?.length ?? 0;
        return (
          <Space size={8}>
            <Space direction="vertical" size={0}>
              <Text strong>{s.table?.name ?? '—'}</Text>
              {s.table && (
                <Text type="secondary" style={{ fontSize: 12 }}>
                  №{s.table.number}
                </Text>
              )}
            </Space>
            {segCount > 1 && (
              <Tooltip title={t('sessions.transferredTimes', { count: segCount - 1 })}>
                <SwapOutlined style={{ color: TOKENS.color.gold.base }} />
              </Tooltip>
            )}
          </Space>
        );
      },
    },
    {
      title: t('common.customer'),
      key: 'customer',
      render: (_, s) => (
        <Space direction="vertical" size={0}>
          {s.customerName ? (
            <Text>{s.customerName}</Text>
          ) : (
            <Text type="secondary">{t('sessions.anonymous')}</Text>
          )}
          {s.customerPhone && (
            <Text type="secondary" style={{ fontSize: 12 }}>
              {s.customerPhone}
            </Text>
          )}
        </Space>
      ),
    },
    {
      title: t('sessions.startTime'),
      dataIndex: 'startTime',
      width: 150,
      render: (v: string) => dayjs(v).format('DD.MM.YYYY HH:mm'),
    },
    {
      title: t('common.duration'),
      key: 'duration',
      width: 140,
      render: (_, s) => renderDuration(s),
    },
    {
      title: t('sessions.amount'),
      key: 'amount',
      width: 200,
      render: (_, s) => (
        <Space direction="vertical" size={0}>
          <MoneyText amount={s.totalAmount} currency={currency} />
          <Text type="secondary" style={{ fontSize: 12 }}>
            {t('common.table')}: {formatNumber(s.tableAmount)} · {t('common.bar')}:{' '}
            {formatNumber(s.barAmount)}
          </Text>
        </Space>
      ),
    },
    {
      title: t('sessions.status'),
      dataIndex: 'status',
      width: 140,
      render: (_: SessionStatus, s) => renderStatusTag(s),
    },
    {
      title: t('sessions.payState'),
      key: 'payState',
      width: 130,
      render: (_, s) => renderPayTag(s),
    },
    ...(hasVideos
      ? [
          {
            title: t('cameras.video'),
            key: 'video',
            width: 140,
            render: (_: unknown, s: Session) => <VideoBadge video={videos[s.id]} />,
          },
        ]
      : []),
  ];

  // ---------- Segmentlar (stol ko'chirish tarixi) ----------
  const segmentColumns = (session: Session): ColumnsType<SessionSegment> => [
    {
      title: t('sessions.segmentTable'),
      key: 'table',
      render: (_, seg) => <Text strong>{seg.table?.name ?? `#${seg.tableId}`}</Text>,
    },
    {
      title: t('sessions.segmentPrice'),
      dataIndex: 'pricePerHour',
      width: 150,
      align: 'right',
      render: (v: number) => <MoneyText amount={v} currency={currency} size="sm" />,
    },
    {
      title: t('sessions.segmentPeriod'),
      key: 'period',
      width: 180,
      render: (_, seg) => (
        <Text type="secondary" style={{ fontSize: 12.5 }} className="tabular-nums">
          {dayjs(seg.startedAt).format('HH:mm')} —{' '}
          {seg.endedAt
            ? dayjs(seg.endedAt).format('HH:mm')
            : session.endTime
              ? dayjs(session.endTime).format('HH:mm')
              : '…'}
        </Text>
      ),
    },
    {
      title: t('sessions.segmentDuration'),
      key: 'duration',
      width: 120,
      render: (_, seg) => (
        <span className="timer-display" style={{ fontSize: 12.5 }}>
          {formatElapsed(segmentActiveMs(seg, session))}
        </span>
      ),
    },
  ];

  const renderSegments = (record: Session) => {
    const detail = details[record.id];
    if (!detail) {
      return <Skeleton active title={false} paragraph={{ rows: 2 }} style={{ maxWidth: 480 }} />;
    }
    const segments = detail.segments ?? [];
    if (segments.length === 0) {
      return <Text type="secondary">{t('sessions.noTransfers')}</Text>;
    }
    return (
      <Space direction="vertical" size={10} style={{ width: '100%' }}>
        <Space size={10} wrap>
          <StatusTag
            status={segments.length > 1 ? 'busy' : 'default'}
            label={t('sessions.segmentsCount', { count: segments.length })}
          />
          {segments.length > 1 ? (
            <Text type="secondary" style={{ fontSize: 12.5 }}>
              <SwapOutlined style={{ color: TOKENS.color.gold.base }} />{' '}
              {t('sessions.transferredTimes', { count: segments.length - 1 })}
            </Text>
          ) : (
            <Text type="secondary" style={{ fontSize: 12.5 }}>
              {t('sessions.noTransfers')}
            </Text>
          )}
        </Space>
        <Table
          rowKey="id"
          size="small"
          columns={segmentColumns(detail)}
          dataSource={segments}
          pagination={false}
          scroll={{ x: 560 }}
        />
      </Space>
    );
  };

  // ---------- Chek draweri ----------
  const drawerDetail = drawerId != null ? (details[drawerId] ?? null) : null;
  const drawerLive = !!drawerDetail && isLive(drawerDetail);

  // Bekor qilingan buyurtma pozitsiyalari bar summasiga KIRMAYDI (ombor ham
  // qaytarilgan) — ular ro'yxatda ustidan chizilgan holda, alohida belgi bilan
  // ko'rsatiladi, shunda chekdagi "Bar summasi" bilan ziddiyat qolmaydi
  const orderItems: ReceiptItem[] = (drawerDetail?.orders ?? []).flatMap((o) =>
    (o.items ?? []).map((item) => ({ ...item, cancelled: o.status === 'cancelled' })),
  );

  /** Bekor qilingan pozitsiya uchun ustidan chizilgan, so'ngan uslub */
  const cancelledStyle = (cancelled: boolean) =>
    cancelled ? { textDecoration: 'line-through', opacity: 0.55 } : undefined;

  const itemColumns: ColumnsType<ReceiptItem> = [
    {
      title: t('common.name'),
      key: 'product',
      render: (_, item) => (
        <Space size={6} wrap>
          <span style={cancelledStyle(item.cancelled)}>{item.product?.name ?? '—'}</span>
          {item.cancelled && <StatusTag status="cancelled" label={t('status.cancelled')} />}
        </Space>
      ),
    },
    {
      title: t('common.quantity'),
      dataIndex: 'quantity',
      width: 70,
      align: 'right',
      render: (v: number, item) => <span style={cancelledStyle(item.cancelled)}>{v}</span>,
    },
    {
      title: t('common.price'),
      dataIndex: 'price',
      width: 100,
      align: 'right',
      render: (v: number, item) => (
        <span className="tabular-nums" style={cancelledStyle(item.cancelled)}>
          {formatNumber(v)}
        </span>
      ),
    },
    {
      title: t('common.total'),
      dataIndex: 'subtotal',
      width: 110,
      align: 'right',
      render: (v: number, item) => (
        <span className="tabular-nums" style={cancelledStyle(item.cancelled)}>
          {formatNumber(v)}
        </span>
      ),
    },
  ];

  /** Chekdagi bitta qator: chapda yorliq, o'ngda qiymat */
  const receiptRow = (label: ReactNode, value: ReactNode, key?: string) => (
    <div
      key={key}
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'baseline',
        gap: 12,
        padding: '3px 0',
      }}
    >
      <Text type="secondary" style={{ fontSize: 13 }}>
        {label}
      </Text>
      {value}
    </div>
  );

  /**
   * "To'lov turini o'zgartirish" tugmasi. Kassir uchun qulf sababi (yopilgan smena,
   * eski o'yin) va internet yo'qligi tugma ostida matn bilan ko'rsatiladi — sensorli
   * ekranda tooltip ko'rinmaydi.
   */
  const renderPaymentEdit = (detail: Session) => {
    const lock = paymentEditLock(detail, isManager, Date.now() + offsetMs);
    const hint = !online
      ? t('sessions.editPaymentsOffline')
      : lock === 'shiftClosed'
        ? t('sessions.editPaymentsShiftLocked')
        : lock === 'expired'
          ? t('sessions.editPaymentsExpired', { hours: PAYMENT_EDIT_WINDOW_HOURS })
          : null;
    return (
      <div className="session-receipt__edit">
        <Button size="small" icon={<EditOutlined />} disabled={!!hint} onClick={() => setPayEditOpen(true)}>
          {t('sessions.editPayments')}
        </Button>
        {hint && <Text type="secondary">{hint}</Text>}
      </div>
    );
  };

  const renderReceipt = (detail: Session) => {
    const sale = detail.sale;
    const payments = detail.payments ?? [];
    const fallbackPayments: Array<{ method: PaymentMethod; amount: number }> =
      payments.length === 0 && detail.paymentMethod
        ? [{ method: detail.paymentMethod, amount: sale?.totalAmount ?? detail.totalAmount }]
        : [];
    const paidNow = sale?.totalAmount ?? payments.reduce((sum, p) => sum + p.amount, 0);
    const debtAmount =
      detail.status === 'completed' && !detail.isPaid
        ? Math.max(0, detail.totalAmount - paidNow)
        : 0;

    const liveTable = liveReceipt?.tableAmount;
    const liveBar = liveReceipt?.barAmount ?? detail.barAmount;
    // Yaxlitlash: qo'llangan qadam, farq va aniq sekundlik summa (bo'lsa).
    // Ko'rsatish butun so'mda — "aniq 46 913" + "+87" = 47 000 (utils/rounding.ts)
    const roundingStep = (drawerLive ? liveReceipt?.roundingStep : detail.roundingStep) ?? 0;
    const tableRounding = (drawerLive ? liveReceipt?.tableRounding : detail.tableRounding) ?? 0;
    const chargedTable = drawerLive ? (liveTable ?? 0) : detail.tableAmount;
    const roundingShown = roundingForDisplay(
      chargedTable,
      drawerLive
        ? liveReceipt?.tableAmountExact ?? round2(chargedTable - tableRounding)
        : round2(detail.tableAmount - tableRounding),
    );

    return (
      <div
        style={{
          background: TOKENS.color.bg.bg2,
          border: `1px dashed ${TOKENS.color.gold.line}`,
          borderRadius: TOKENS.radius.md,
          padding: '14px 16px',
        }}
      >
        {drawerLive && receiptLoading ? (
          <Skeleton active title={false} paragraph={{ rows: 3 }} />
        ) : drawerLive && receiptError ? (
          // Jonli chek kelmadi — noto'g'ri "0 so'm" ko'rsatmaymiz
          <Alert
            type="error"
            showIcon
            message={t('sessions.receiptError')}
            action={
              <Button size="small" onClick={() => loadLiveReceipt(detail.id)}>
                {t('btn.refresh')}
              </Button>
            }
          />
        ) : (
          <>
            {receiptRow(
              t('sessions.tableAmount'),
              <MoneyText
                amount={drawerLive ? (liveTable ?? 0) : detail.tableAmount}
                currency={currency}
              />,
            )}
            {roundingStep > 0 && tableRounding !== 0 &&
              receiptRow(
                t('sessions.roundingRow', {
                  step: formatNumber(roundingStep),
                  amount: formatNumber(roundingShown.exact),
                }),
                <Text type="secondary" className="tabular-nums" style={{ fontSize: 13 }}>
                  {roundingShown.delta > 0 ? '+' : ''}
                  {formatNumber(roundingShown.delta)} {currency}
                </Text>,
              )}
            {receiptRow(
              t('sessions.barAmount'),
              <MoneyText
                amount={drawerLive ? liveBar : detail.barAmount}
                currency={currency}
              />,
            )}
            {!drawerLive && (sale?.discount ?? 0) > 0 &&
              receiptRow(
                t('common.discount'),
                <MoneyText amount={-(sale?.discount ?? 0)} currency={currency} signed />,
              )}
            {!drawerLive && detail.adjustmentAmount !== 0 && (
              <>
                {receiptRow(
                  t('sessions.adjustment'),
                  <MoneyText amount={detail.adjustmentAmount} currency={currency} signed />,
                )}
                {detail.adjustmentReason && (
                  <Text type="secondary" style={{ fontSize: 12, display: 'block' }}>
                    {t('sessions.adjustmentReason')}: {detail.adjustmentReason}
                  </Text>
                )}
              </>
            )}

            <Divider style={{ margin: '10px 0' }} />

            {receiptRow(
              drawerLive ? t('sessions.grossAmount') : t('sessions.totalAmount'),
              <MoneyText
                amount={drawerLive ? (liveReceipt?.grossAmount ?? 0) : detail.totalAmount}
                currency={currency}
                size="lg"
                color={TOKENS.color.gold.base}
              />,
            )}

            {/* Bo'lib to'lash taqsimoti — faqat yakunlangan sessiyada */}
            {!drawerLive && (payments.length > 0 || fallbackPayments.length > 0) && (
              <>
                <Divider style={{ margin: '10px 0' }} />
                <Text
                  type="secondary"
                  style={{ fontSize: 12, display: 'block', marginBottom: 4 }}
                >
                  {t('sessions.paymentsBreakdown')}
                </Text>
                {(payments.length > 0 ? mergePaymentRows(payments) : fallbackPayments).map((p, idx) =>
                  receiptRow(
                    t(`payment.${p.method}`),
                    <MoneyText amount={p.amount} currency={currency} size="sm" />,
                    `pay-${idx}`,
                  ),
                )}
                {receiptRow(
                  t('sessions.paidNow'),
                  <MoneyText
                    amount={paidNow}
                    currency={currency}
                    color={TOKENS.color.semantic.success}
                  />,
                )}
                {debtAmount > 0 &&
                  receiptRow(
                    t('sessions.debtAmount'),
                    <MoneyText
                      amount={debtAmount}
                      currency={currency}
                      color={TOKENS.color.semantic.error}
                    />,
                  )}
                {canEditPayments && detail.status === 'completed' && paidNow > 0 && renderPaymentEdit(detail)}
              </>
            )}
          </>
        )}
      </div>
    );
  };

  return (
    <PageTransition>
      <PageHeader
        icon={<HistoryOutlined />}
        title={t('sessions.title')}
        subtitle={t('sessions.subtitle')}
      />

      <Card style={{ marginBottom: 16 }}>
        <Row gutter={[12, 12]} align="middle">
          <Col flex="auto">
            <Input.Search
              placeholder={t('sessions.searchPlaceholder')}
              allowClear
              onSearch={handleSearch}
              style={{ maxWidth: 360 }}
            />
          </Col>
          <Col>
            <Select<SessionStatus | 'all'>
              value={status}
              onChange={handleStatusChange}
              style={{ width: 180 }}
              options={[
                { value: 'all', label: t('common.all') },
                ...STATUS_OPTIONS.map((s) => ({ value: s, label: t(`status.${s}`) })),
              ]}
            />
          </Col>
        </Row>
      </Card>

      {!loaded ? (
        <Card>
          <Skeleton active paragraph={{ rows: 6 }} />
        </Card>
      ) : isPhone ? (
        <Card styles={{ body: { padding: 10 } }}>
          <SessionCards
            sessions={sessions}
            loading={loading}
            currency={currency}
            page={page}
            pageSize={pageSize}
            total={total}
            onPage={(p, ps) => {
              const nextPage = ps !== pageSize ? 1 : p;
              setPage(nextPage);
              setPageSize(ps);
              void fetchSessions({ page: nextPage, pageSize: ps, status, search });
            }}
            onOpen={openDrawer}
            renderDuration={renderDuration}
            renderStatus={renderStatusTag}
            renderPay={renderPayTag}
            transferredCount={(s) => details[s.id]?.segments?.length ?? 0}
            renderExtra={hasVideos ? (s) => (videos[s.id] ? <VideoBadge video={videos[s.id]} /> : null) : undefined}
            empty={
              <EmptyState
                icon={<HistoryOutlined />}
                title={t('sessions.emptyTitle')}
                hint={t('sessions.emptyHint')}
              />
            }
          />
        </Card>
      ) : (
        <Card>
          <Table
            rowKey="id"
            size="middle"
            sticky
            columns={columns}
            dataSource={sessions}
            loading={loading}
            onRow={(record) => ({
              onClick: () => openDrawer(record),
              style: { cursor: 'pointer' },
            })}
            expandable={{
              // Kengaytirilganda detal yuklanadi — segmentlar (transfer tarixi)
              onExpand: (expanded, record) => {
                if (expanded) void ensureDetail(record);
              },
              expandedRowRender: renderSegments,
            }}
            locale={{
              emptyText: (
                <EmptyState
                  icon={<HistoryOutlined />}
                  title={t('sessions.emptyTitle')}
                  hint={t('sessions.emptyHint')}
                />
              ),
            }}
            pagination={{
              current: page,
              pageSize,
              total,
              showSizeChanger: true,
              position: ['bottomRight'],
              onChange: (p, ps) => {
                // pageSize o'zgarsa 1-sahifaga qaytamiz (boshqa sahifalar bilan bir xil)
                const nextPage = ps !== pageSize ? 1 : p;
                setPage(nextPage);
                setPageSize(ps);
                void fetchSessions({ page: nextPage, pageSize: ps, status, search });
              },
            }}
            // «Video» ustuni (140) eng kichik kenglikka qo'shiladi — aks holda 1366 px ekranda
            // kengligi berilmagan «Stol» va «Mijoz» ustunlari ~30 px gacha siqilib qolardi
            scroll={{ x: hasVideos ? 1140 : 1000 }}
          />
        </Card>
      )}

      {/* Chek draweri */}
      <Drawer
        title={
          drawerDetail ? (
            <Space>
              <span>
                {t('sessions.receipt')} — #{drawerDetail.id}
              </span>
              <StatusTag
                status={drawerDetail.status}
                label={t(`status.${drawerDetail.status}`)}
              />
            </Space>
          ) : (
            t('sessions.detailTitle')
          )
        }
        open={drawerId != null}
        onClose={closeDrawer}
        width="min(480px, 100vw)"
        loading={drawerId != null && !drawerDetail && !detailError}
      >
        {/* Detal kelmadi — skeletda qotib qolmaslik uchun xato + qayta urinish */}
        {drawerId != null && !drawerDetail && detailError && (
          <Alert
            type="error"
            showIcon
            message={t('sessions.detailError')}
            action={
              <Button size="small" onClick={retryDetail}>
                {t('btn.refresh')}
              </Button>
            }
          />
        )}

        {drawerDetail && (
          <Space direction="vertical" size={16} style={{ width: '100%' }}>
            {drawerLive && <Alert type="info" showIcon message={t('sessions.liveNote')} />}

            <Descriptions column={1} bordered size="small">
              <Descriptions.Item label={t('common.table')}>
                {drawerDetail.table
                  ? `${drawerDetail.table.name} · №${drawerDetail.table.number}`
                  : '—'}
              </Descriptions.Item>
              <Descriptions.Item label={t('common.customer')}>
                {drawerDetail.customerName || t('sessions.anonymous')}
              </Descriptions.Item>
              {drawerDetail.customerPhone && (
                <Descriptions.Item label={t('common.phone')}>
                  {drawerDetail.customerPhone}
                </Descriptions.Item>
              )}
              <Descriptions.Item label={t('sessions.startTime')}>
                {dayjs(drawerDetail.startTime).format('DD.MM.YYYY HH:mm')}
              </Descriptions.Item>
              <Descriptions.Item label={t('sessions.endTime')}>
                {drawerDetail.endTime ? (
                  dayjs(drawerDetail.endTime).format('DD.MM.YYYY HH:mm')
                ) : (
                  <StatusTag
                    status={drawerDetail.status}
                    label={t(`status.${drawerDetail.status}`)}
                  />
                )}
              </Descriptions.Item>
              <Descriptions.Item label={t('common.duration')}>
                {drawerLive ? (
                  <ElapsedTime
                    from={drawerDetail.startTime}
                    computeMs={(now) => sessionElapsedMs(drawerDetail, now + offsetMs)}
                    paused={drawerDetail.status === 'paused'}
                    style={{ fontSize: 13, color: TOKENS.color.neonGreen }}
                  />
                ) : (
                  <span className="timer-display" style={{ fontSize: 13 }}>
                    {completedDuration(drawerDetail)}
                  </span>
                )}
              </Descriptions.Item>
              {drawerDetail.status === 'completed' && (
                <Descriptions.Item label={t('sessions.payState')}>
                  {drawerDetail.isPaid ? (
                    <StatusTag status="paid" label={t('status.paid')} />
                  ) : (
                    <StatusTag status="debt" label={t('status.debt')} />
                  )}
                </Descriptions.Item>
              )}
              {drawerDetail.notes && (
                <Descriptions.Item label={t('common.notes')}>
                  {drawerDetail.notes}
                </Descriptions.Item>
              )}
            </Descriptions>

            {/* O'yin videosi: kod + QR — mijoz Telegram botdan videoni oladi */}
            {videos[drawerDetail.id] && (
              <SessionVideoPanel
                video={videos[drawerDetail.id]}
                canDelete={hasRole('admin')}
                onDeleted={() => forgetVideo(drawerDetail.id)}
              />
            )}

            {/* Stol segmentlari — ko'chirishlar bo'lgandagina ko'rsatiladi */}
            {(drawerDetail.segments?.length ?? 0) > 1 && (
              <div>
                <Title level={5}>{t('sessions.segments')}</Title>
                {renderSegments(drawerDetail)}
              </div>
            )}

            {/* To'lov cheki */}
            {renderReceipt(drawerDetail)}

            <div>
              <Title level={5}>{t('sessions.barOrders')}</Title>
              {orderItems.length > 0 ? (
                <Table
                  rowKey="id"
                  columns={itemColumns}
                  dataSource={orderItems}
                  size="small"
                  pagination={false}
                  scroll={{ x: 'max-content' }}
                />
              ) : (
                <Text type="secondary">{t('sessions.noBarOrders')}</Text>
              )}
            </div>
          </Space>
        )}
      </Drawer>

      {/* To'lov turini tuzatish — yakunlangan o'yin */}
      <PaymentMethodModal
        session={payEditOpen ? drawerDetail : null}
        open={payEditOpen && !!drawerDetail}
        onClose={() => setPayEditOpen(false)}
        onSaved={(updated) => {
          setDetails((prev) => ({ ...prev, [updated.id]: updated }));
          setSessions((prev) =>
            prev.map((s) => (s.id === updated.id ? { ...s, paymentMethod: updated.paymentMethod } : s)),
          );
          setPayEditOpen(false);
        }}
      />
    </PageTransition>
  );
};

export default Sessions;
