import { useCallback, useEffect, useRef, useState } from 'react';
import {
  App,
  Button,
  Card,
  Popconfirm,
  Progress,
  Skeleton,
  Table,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  CalendarOutlined,
  ClockCircleOutlined,
  CrownOutlined,
  ReloadOutlined,
  StopOutlined,
  TrophyOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';
import { useTranslation } from 'react-i18next';
import { errorMessage, subscriptionApi } from '../api';
import SubscriptionPlans from '../components/subscription/SubscriptionPlans';
import SubscriptionHistory from '../components/subscription/SubscriptionHistory';
import NewYearPromoCard from '../components/season/NewYearPromoCard';
import {
  EmptyState,
  GlassCard,
  MoneyText,
  PageHeader,
  PageTransition,
  StatusTag,
} from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { useTiersConfig } from '../hooks/useEntitlements';
import { TOKENS } from '../theme/tokens';
import type { Invoice, InvoiceStatus, LimitKey, Plan, SubscriptionStatus } from '../types';
import { canPurchaseInApp } from '../utils/appShell';
import { formatNumber } from '../utils/format';
import { LIMIT_ORDER, tierLabel, tierName } from '../utils/tiers';

const { Text, Title } = Typography;
const { gold, emerald, semantic, text, bg } = TOKENS.color;

const INVOICES_PAGE_SIZE = 10;

/** Faktura holati -> StatusTag semantik kaliti */
const INVOICE_TAG: Record<InvoiceStatus, string> = {
  pending: 'busy', // oltin, jonli nuqta — "kutilmoqda"
  paid: 'paid',
  cancelled: 'cancelled',
  expired: 'error',
};

/** Sinov davri odatda 7 kun — halqa foizini shu bazadan hisoblaymiz */
const TRIAL_DAYS = 7;

const DAY_MS = 86_400_000;

const Subscription = () => {
  const { t, i18n } = useTranslation();
  const { user, club: authClub, refreshMe } = useAuth();
  const tiersConfig = useTiersConfig();
  const { message } = App.useApp();
  const lang = i18n.language;

  // Fakturalar PLATFORMA hisob-kitobi (Plan.price global, valyuta ustuni yo'q) —
  // klub sozlamasidagi useCurrency() bu yerda ISHLATILMAYDI
  const platformCurrency = t('common.sum');

  const [status, setStatus] = useState<SubscriptionStatus | null>(null);
  /** Obuna tarixini qayta yuklash uchun hisoblagich */
  const [historyKey, setHistoryKey] = useState(0);
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusError, setStatusError] = useState(false);

  const [plans, setPlans] = useState<Plan[] | null>(null);
  const [plansError, setPlansError] = useState(false);

  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [invLoading, setInvLoading] = useState(true);
  const [invError, setInvError] = useState(false);
  const [invPage, setInvPage] = useState(1);
  const [invTotal, setInvTotal] = useState(0);
  const [cancellingId, setCancellingId] = useState<number | null>(null);

  const isAdmin = user?.role === 'admin';
  // Google Play ilovasida obuna sotilmaydi: tariflar va to'lovlar tarixi o'rniga faqat holat
  const purchasesInApp = canPurchaseInApp();

  // Jonli soat — qolgan vaqt (kun/soat/daqiqa) real vaqtda yangilanib turadi
  const [now, setNow] = useState(() => dayjs());
  useEffect(() => {
    const id = setInterval(() => setNow(dayjs()), 30_000);
    return () => clearInterval(id);
  }, []);

  const fetchStatus = useCallback(async () => {
    setStatusLoading(true);
    setStatusError(false);
    try {
      const res = await subscriptionApi.status();
      setStatus(res.data);
    } catch {
      setStatusError(true);
    } finally {
      setStatusLoading(false);
    }
  }, []);

  const fetchPlans = useCallback(async () => {
    setPlansError(false);
    setPlans(null);
    try {
      const res = await subscriptionApi.plans();
      setPlans(res.data);
    } catch {
      setPlansError(true);
    }
  }, []);

  const fetchInvoices = useCallback(async (page: number) => {
    setInvLoading(true);
    setInvError(false);
    try {
      const res = await subscriptionApi.invoices({ page, limit: INVOICES_PAGE_SIZE });
      setInvoices(res.data);
      setInvTotal(res.pagination?.total ?? res.data.length);
      setInvPage(page);
    } catch {
      setInvError(true);
    } finally {
      setInvLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isAdmin) return;
    void fetchStatus();
    if (!purchasesInApp) return;
    void fetchPlans();
    void fetchInvoices(1);
  }, [isAdmin, purchasesInApp, fetchStatus, fetchPlans, fetchInvoices]);

  // Server bergan tarif sessiyadagidan farq qilsa (to'lov tasdiqlandi yoki
  // superadmin imkoniyatlarni o'zgartirdi) — menyu va bo'limlar darhol ochilsin
  const syncedEntitlements = useRef<string | null>(null);
  useEffect(() => {
    if (!status?.entitlements || !authClub) return;
    const fresh = JSON.stringify(status.entitlements);
    if (fresh === JSON.stringify(authClub.entitlements ?? null) || syncedEntitlements.current === fresh) return;
    syncedEntitlements.current = fresh;
    void refreshMe().catch(() => undefined);
  }, [status?.entitlements, authClub, refreshMe]);

  /** Xarid/bekor qilishdan keyin holat va tarix yangilanadi */
  const handleChanged = useCallback(async () => {
    await Promise.all([fetchStatus(), fetchInvoices(1)]);
    setHistoryKey((k) => k + 1);
  }, [fetchStatus, fetchInvoices]);

  // Charxpalakda yutildi: kunlar serverda qo'shilgan — holat, sarlavhadagi
  // obuna belgisi va tarix yangilanadi
  const handleWon = useCallback(() => {
    void fetchStatus();
    void refreshMe().catch(() => undefined);
    setHistoryKey((k) => k + 1);
  }, [fetchStatus, refreshMe]);

  const handleCancelInvoice = async (invoice: Invoice) => {
    setCancellingId(invoice.id);
    try {
      const res = await subscriptionApi.cancelInvoice(invoice.id);
      if (res.message) message.success(res.message);
      await handleChanged();
    } catch (err) {
      message.error(errorMessage(err, t('common.error')));
    } finally {
      setCancellingId(null);
    }
  };

  // Superadmin (klubni ko'rish rejimida) yoki boshqa rollar uchun himoya:
  // server endpointlari @Roles(ADMIN) — sahifa ham shunga mos yopiladi
  if (!isAdmin) {
    return (
      <PageTransition>
        <PageHeader
          icon={<CrownOutlined />}
          title={t('subscription.pageTitle')}
          subtitle={t(purchasesInApp ? 'subscription.pageSubtitle' : 'subscription.pageSubtitleStore')}
        />
        <Card>
          <EmptyState icon={<StopOutlined />} title={t('subscription.adminOnly')} />
        </Card>
      </PageTransition>
    );
  }

  const renderHero = () => {
    if (statusError) {
      return (
        <GlassCard style={{ marginBottom: TOKENS.spacing.lg }}>
          <EmptyState
            icon={<WarningOutlined />}
            title={t('subscription.statusLoadError')}
            action={
              <Button icon={<ReloadOutlined />} onClick={() => void fetchStatus()}>
                {t('subscription.retry')}
              </Button>
            }
            style={{ padding: '24px 16px' }}
          />
        </GlassCard>
      );
    }

    if (statusLoading || !status) {
      return (
        <GlassCard style={{ marginBottom: TOKENS.spacing.lg }}>
          <Skeleton active avatar={{ size: 120, shape: 'circle' }} paragraph={{ rows: 3 }} />
        </GlassCard>
      );
    }

    const { club, activePlan, entitlements, usage } = status;
    const tierTitle = club.tier
      ? tiersConfig
        ? tierName(tiersConfig[club.tier], lang)
        : tierLabel(club.tier, lang)
      : null;
    /**
     * Cheklov holati. Xodim qo'shish tarifda bo'lmasa — "Faqat egasi": to'liq
     * hisoblanmaydi, faqat egasidan tashqari faol hisob qolgan bo'lsa ogohlantiradi.
     */
    const limitState = (key: LimitKey) => {
      const used = usage?.[key] ?? 0;
      const max = entitlements?.limits[key] ?? null;
      const ownerOnly = key === 'staff' && entitlements?.features.staff === false;
      return {
        used,
        max,
        ownerOnly,
        full: ownerOnly ? used > 1 : max !== null && used >= max,
      };
    };
    const anyLimitFull = !!entitlements && !!usage && LIMIT_ORDER.some((key) => limitState(key).full);
    const endMs = club.effectiveEndsAt ? new Date(club.effectiveEndsAt).getTime() : null;

    // Holat SERVER qarori bo'yicha: noto'g'ri qurilma soati "tugagan"/"faol"
    // ko'rinishini buzmasin (server isExpired va daysLeft ni o'zi hisoblaydi)
    const expired = club.isExpired;
    const serverDaysLeft = club.daysLeft;

    // Brauzer soati server qoldig'i bilan mos kelsa — soat/daqiqagacha jonli
    // ko'rsatamiz; mos kelmasa faqat serverning kunlari ishlatiladi
    const browserMsLeft = endMs === null ? null : endMs - now.valueOf();
    const clockTrusted =
      browserMsLeft !== null &&
      serverDaysLeft !== null &&
      Math.abs(browserMsLeft - serverDaysLeft * DAY_MS) <= DAY_MS;
    const msLeft =
      endMs === null
        ? null
        : expired
          ? 0
          : clockTrusted
            ? Math.max(0, browserMsLeft ?? 0)
            : (serverDaysLeft ?? 0) * DAY_MS;

    // Aniq qoldiq — kun + soat + daqiqa
    const totalMin = msLeft !== null && msLeft > 0 ? Math.floor(msLeft / 60_000) : 0;
    const dLeft = Math.floor(totalMin / 1440);
    const hLeft = Math.floor((totalMin % 1440) / 60);
    const mLeft = totalMin % 60;

    const totalDays = activePlan?.durationDays ?? (club.status === 'trial' ? TRIAL_DAYS : 30);
    const percent =
      endMs === null
        ? 100
        : Math.max(0, Math.min(100, (Math.max(0, msLeft ?? 0) / (totalDays * DAY_MS)) * 100));
    const ringColor =
      endMs === null || percent > 50 ? emerald.bright : percent > 20 ? gold.base : semantic.error;
    const planLabel = activePlan
      ? lang === 'ru'
        ? activePlan.nameRu
        : activePlan.nameUz
      : t('subscription.trialPlan');

    // Inson o'qiydigan aniq qoldiq matni (eng katta 2 birlik)
    const remainingText =
      endMs === null
        ? t('subscription.unlimited')
        : expired
          ? t('club.expired')
          : dLeft >= 1
            ? `${dLeft} ${t('common.days')} ${hLeft} ${t('common.hours')}`
            : hLeft >= 1
              ? `${hLeft} ${t('common.hours')} ${mLeft} ${t('common.minutes')}`
              : `${mLeft} ${t('common.minutes')}`;

    return (
      <GlassCard style={{ marginBottom: TOKENS.spacing.lg }}>
        <div
          style={{
            display: 'flex',
            gap: TOKENS.spacing.xl,
            alignItems: 'center',
            flexWrap: 'wrap',
          }}
        >
          <Progress
            type="dashboard"
            size={132}
            percent={percent}
            strokeColor={ringColor}
            trailColor={bg.bg3}
            strokeWidth={9}
            format={() => (
              <div>
                <div
                  className="tabular-nums"
                  style={{ fontSize: 28, fontWeight: 700, color: text.primary, lineHeight: 1.05 }}
                >
                  {endMs === null ? '∞' : expired ? 0 : dLeft}
                </div>
                <div style={{ fontSize: 11.5, color: text.tertiary, marginTop: 2 }}>
                  {endMs === null
                    ? t('subscription.unlimited')
                    : expired
                      ? t('club.expired')
                      : `${t('common.days')} · ${hLeft} ${t('common.hours')}`}
                </div>
              </div>
            )}
          />
          <div style={{ flex: 1, minWidth: 240 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <Title level={4} style={{ margin: 0 }}>
                {club.name}
              </Title>
              <StatusTag status={club.status} label={t(`club.${club.status}`)} />
            </div>

            {/* Aniq qoldiq — jonli, urg'uli qator */}
            {endMs !== null && !expired && (
              <div
                style={{
                  marginTop: 10,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '6px 12px',
                  borderRadius: TOKENS.radius.pill,
                  background: `color-mix(in srgb, ${ringColor} 8%, transparent)`,
                  border: `1px solid color-mix(in srgb, ${ringColor} 30%, transparent)`,
                }}
              >
                <ClockCircleOutlined style={{ color: ringColor }} />
                <Text style={{ fontSize: 13, color: text.secondary }}>
                  {t('subscription.remainingLabel')}:
                </Text>
                <Text strong className="tabular-nums" style={{ fontSize: 13.5, color: text.primary }}>
                  {remainingText}
                </Text>
              </div>
            )}

            <div
              style={{
                marginTop: 14,
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                gap: 12,
              }}
            >
              {tierTitle && (
                <div>
                  <Text type="secondary" style={{ fontSize: 12.5, display: 'block' }}>
                    {t('tiers.clubTier')}
                  </Text>
                  <Text strong style={{ fontSize: 15, color: gold.hover }}>
                    <TrophyOutlined style={{ color: gold.base, marginRight: 6 }} />
                    {tierTitle}
                  </Text>
                </div>
              )}
              <div>
                <Text type="secondary" style={{ fontSize: 12.5, display: 'block' }}>
                  {t('subscription.activePlan')}
                </Text>
                <Text strong style={{ fontSize: 15 }}>
                  <CrownOutlined style={{ color: gold.base, marginRight: 6 }} />
                  {planLabel}
                </Text>
              </div>
              <div>
                <Text type="secondary" style={{ fontSize: 12.5, display: 'block' }}>
                  {t('subscription.endsAt')}
                </Text>
                <Text strong style={{ fontSize: 15 }} className="tabular-nums">
                  <CalendarOutlined style={{ color: emerald.bright, marginRight: 6 }} />
                  {club.effectiveEndsAt
                    ? dayjs(club.effectiveEndsAt).format('DD.MM.YYYY · HH:mm')
                    : t('subscription.unlimited')}
                </Text>
              </div>
              <div>
                <Text type="secondary" style={{ fontSize: 12.5, display: 'block' }}>
                  {t('subscription.timeLeft')}
                </Text>
                <Text
                  strong
                  style={{ fontSize: 15, color: expired ? semantic.error : text.primary }}
                  className="tabular-nums"
                >
                  {remainingText}
                </Text>
              </div>
            </div>
            {/* Tarif cheklovlari: band / ruxsat */}
            {entitlements && usage && (
              <div
                style={{
                  marginTop: 16,
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                  gap: 12,
                }}
              >
                {LIMIT_ORDER.map((key) => {
                  const { used, max, ownerOnly, full } = limitState(key);
                  return (
                    <div key={key}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                        <Text type="secondary" style={{ fontSize: 12.5 }}>
                          {t(`tiers.limit_${key}`)}
                        </Text>
                        <Text
                          strong
                          className="tabular-nums"
                          style={{ fontSize: 13, color: full ? semantic.warning : text.primary }}
                        >
                          {`${used} / ${ownerOnly ? t('tiers.ownerOnly') : max === null ? t('tiers.unlimited') : max}`}
                        </Text>
                      </div>
                      {max !== null && !ownerOnly && (
                        <Progress
                          percent={Math.min(100, (used / Math.max(1, max)) * 100)}
                          showInfo={false}
                          size="small"
                          strokeColor={full ? semantic.warning : emerald.bright}
                          trailColor={bg.bg3}
                          style={{ margin: 0 }}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            {anyLimitFull && (
              <Text type="secondary" style={{ display: 'block', marginTop: 6, fontSize: 12.5 }}>
                {t(purchasesInApp ? 'tiers.limitReachedHint' : 'tiers.limitReachedHintStore')}
              </Text>
            )}
            {club.isExpired && (
              <Text
                style={{ display: 'block', marginTop: 12, color: semantic.warning, fontSize: 13 }}
              >
                <WarningOutlined style={{ marginRight: 6 }} />
                {t(purchasesInApp ? 'subscription.expiredNote' : 'subscription.expiredNoteStore')}
              </Text>
            )}
          </div>
        </div>
      </GlassCard>
    );
  };

  // Google Play ilovasi: obuna holati va qisqa izoh — tariflar, narxlar va to'lovlar yo'q
  if (!purchasesInApp) {
    return (
      <PageTransition>
        <PageHeader
          icon={<CrownOutlined />}
          title={t('subscription.pageTitle')}
          subtitle={t('subscription.pageSubtitleStore')}
        />

        {renderHero()}

        {/* Charxpalak — narx/to'lov emas, bepul kunlar: do'kon ilovasida ham bor */}
        <NewYearPromoCard onWon={handleWon} />

        <Card style={{ marginTop: 'var(--ui-space-6)' }}>
          <Text type="secondary">{t('subscription.storeNote')}</Text>
        </Card>
      </PageTransition>
    );
  }

  const invoiceColumns: ColumnsType<Invoice> = [
    {
      title: t('subscription.colNumber'),
      dataIndex: 'number',
      key: 'number',
      render: (num: string) => (
        <span className="tabular-nums" style={{ fontWeight: 600 }}>
          {num}
        </span>
      ),
    },
    {
      title: t('subscription.colPlan'),
      key: 'plan',
      render: (_, inv) =>
        inv.plan ? (lang === 'ru' ? inv.plan.nameRu : inv.plan.nameUz) : '—',
    },
    {
      title: t('subscription.colAmount'),
      key: 'amount',
      align: 'right',
      render: (_, inv) => (
        <div>
          <MoneyText amount={inv.amount} currency={platformCurrency} />
          {inv.discountAmount > 0 && (
            <div className="tabular-nums" style={{ fontSize: 12, color: semantic.success }}>
              {t('subscription.discountLabel')}: −{formatNumber(inv.discountAmount)}
            </div>
          )}
        </div>
      ),
    },
    {
      title: t('subscription.colStatus'),
      dataIndex: 'status',
      key: 'status',
      render: (s: InvoiceStatus) => (
        <StatusTag status={INVOICE_TAG[s]} label={t(`subscription.status.${s}`)} />
      ),
    },
    {
      title: t('subscription.colCreated'),
      dataIndex: 'createdAt',
      key: 'createdAt',
      render: (d: string) => (
        <span className="tabular-nums">{dayjs(d).format('DD.MM.YYYY HH:mm')}</span>
      ),
    },
    {
      title: t('subscription.colPaid'),
      key: 'paid',
      render: (_, inv) =>
        inv.status === 'paid' && inv.paidAt ? (
          <span className="tabular-nums">
            {dayjs(inv.paidAt).format('DD.MM.YYYY')}
            {inv.paymentMethod ? ` · ${inv.paymentMethod}` : ''}
          </span>
        ) : (
          '—'
        ),
    },
    {
      title: t('common.actions'),
      key: 'actions',
      align: 'right',
      render: (_, inv) =>
        inv.status === 'pending' ? (
          <Popconfirm
            title={t('subscription.cancelConfirm')}
            okText={t('common.yes')}
            cancelText={t('common.no')}
            onConfirm={() => void handleCancelInvoice(inv)}
          >
            <Button size="small" danger loading={cancellingId === inv.id}>
              {t('subscription.cancelRequest')}
            </Button>
          </Popconfirm>
        ) : null,
    },
  ];

  return (
    <PageTransition>
      <PageHeader
        icon={<CrownOutlined />}
        title={t('subscription.pageTitle')}
        subtitle={t('subscription.pageSubtitle')}
      />

      {renderHero()}

      <NewYearPromoCard onWon={handleWon} />

      <SubscriptionPlans
        plans={plans}
        plansError={plansError}
        onRetry={() => void fetchPlans()}
        pendingInvoice={status?.currentInvoice ?? null}
        activePlanCode={status?.activePlan?.code ?? null}
        currentTier={status && !status.club.isExpired ? status.club.tier : null}
        usage={status?.usage ?? null}
        onChanged={handleChanged}
      />

      <Card
        title={t('subscription.invoicesTitle')}
        style={{ marginTop: TOKENS.spacing.lg }}
        styles={{ body: { paddingTop: 8 } }}
      >
        {invError ? (
          <EmptyState
            icon={<WarningOutlined />}
            title={t('subscription.invoicesLoadError')}
            action={
              <Button icon={<ReloadOutlined />} onClick={() => void fetchInvoices(invPage)}>
                {t('subscription.retry')}
              </Button>
            }
          />
        ) : (
          <Table<Invoice>
            rowKey="id"
            columns={invoiceColumns}
            dataSource={invoices}
            loading={invLoading}
            scroll={{ x: 820 }}
            locale={{
              emptyText: (
                <EmptyState
                  title={t('subscription.invoicesEmpty')}
                  hint={t('subscription.invoicesEmptyHint')}
                  style={{ padding: '24px 16px' }}
                />
              ),
            }}
            pagination={{
              current: invPage,
              pageSize: INVOICES_PAGE_SIZE,
              total: invTotal,
              showSizeChanger: false,
              onChange: (page) => void fetchInvoices(page),
            }}
          />
        )}
      </Card>

      <SubscriptionHistory reloadKey={historyKey} />
    </PageTransition>
  );
};

export default Subscription;
