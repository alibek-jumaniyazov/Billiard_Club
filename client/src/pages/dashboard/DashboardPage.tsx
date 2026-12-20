import { useMemo } from 'react';
import { Alert, Button, Card, Col, Row, Space, Typography } from 'antd';
import {
  CalendarOutlined,
  ArrowRightOutlined,
  CoffeeOutlined,
  CreditCardOutlined,
  DashboardOutlined,
  DisconnectOutlined,
  DollarOutlined,
  PieChartOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  RiseOutlined,
  WalletOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { motion, useReducedMotion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import { EmptyState, PageHeader, PageTransition, StatCard } from '../../components/ui';
import { useCurrency } from '../../context/AppSettingsContext';
import { useAuth } from '../../context/AuthContext';
import { useConnection } from '../../context/ConnectionContext';
import { useEntitlements } from '../../hooks/useEntitlements';
import { TOKENS } from '../../theme/tokens';
import { formatClock, formatMoney } from '../../utils/format';
import ActiveSessionsList from './ActiveSessionsList';
import OnboardingChecklist from './OnboardingChecklist';
import NewYearBanner from '../../components/season/NewYearBanner';
import OperationsPanel from './OperationsPanel';
import PeakHoursChart from './PeakHoursChart';
import RecentPaymentsList from './RecentPaymentsList';
import RevenueChart from './RevenueChart';
import TopCustomersList from './TopCustomersList';
import TopTablesChart from './TopTablesChart';
import { useDashboardStats } from './useDashboardStats';

/** Bo'limlar kaskadi — FAQAT birinchi yuklashda (mount) o'ynaydi */
const containerVariants = {
  hidden: {},
  visible: { transition: { staggerChildren: 0.07 } },
};

const itemVariants = {
  hidden: { opacity: 0, y: 14 },
  visible: {
    opacity: 1,
    y: 0,
    transition: { duration: TOKENS.motion.duration.base, ease: TOKENS.motion.easing.out },
  },
};

/**
 * Bosh sahifa — jonli analitika paneli.
 *
 * Renderlash tartibi: sahifa ildizida useNow YO'Q — sekundlik tik faqat
 * ActiveSessionsList ichidagi barg komponentlarda. Grafiklar memo qilingan,
 * 30 soniyalik jim poll kelgandagina qayta chiziladi.
 */
const DashboardPage = () => {
  const { t } = useTranslation();
  const { club } = useAuth();
  const { can } = useEntitlements();
  const { online } = useConnection();
  const navigate = useNavigate();
  const {
    stats,
    loading,
    error,
    refreshing,
    refreshError,
    lastUpdatedAt,
    clockOffset,
    refresh,
    retry,
  } = useDashboardStats(club?.id);
  const reduceMotion = useReducedMotion();

  // Klub puli — belgi klub sozlamasidan (barcha bolalarga shu qiymat uzatiladi,
  // shunda bitta klubda ikki xil belgi ko'rinmaydi)
  const currency = useCurrency();

  // Bugungi tushum trendi — kechagi kunga nisbatan (last7Days dan)
  const todayTrend = useMemo(() => {
    const days = stats?.last7Days;
    if (!days || days.length < 2) return undefined;
    const today = days[days.length - 1].revenue;
    const yesterday = days[days.length - 2].revenue;
    if (yesterday <= 0) return undefined;
    return Math.round(((today - yesterday) / yesterday) * 1000) / 10;
  }, [stats?.last7Days]);

  // Haftalik trend — oxirgi 7 kun vs oldingi 7 kun (last30Days dan; eski server
  // last30Days bermasa jimgina o'tkazib yuboriladi)
  const weekTrend = useMemo(() => {
    const days = stats?.last30Days;
    if (!days || days.length < 14) return undefined;
    const last7 = days.slice(-7).reduce((s, d) => s + d.revenue, 0);
    const prev7 = days.slice(-14, -7).reduce((s, d) => s + d.revenue, 0);
    if (prev7 <= 0) return undefined;
    return Math.round(((last7 - prev7) / prev7) * 1000) / 10;
  }, [stats?.last30Days]);

  const header = (
    <PageHeader
      icon={<DashboardOutlined />}
      title={t('dashboard.title')}
      subtitle={t('dashboard.subtitle')}
      extra={
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {lastUpdatedAt && (
            <Typography.Text type="secondary" style={{ fontSize: 12.5, whiteSpace: 'nowrap' }}>
              {t('dashboard.updatedAt', { time: formatClock(lastUpdatedAt) })}
            </Typography.Text>
          )}
          <Button
            icon={<ReloadOutlined spin={refreshing} />}
            disabled={loading || refreshing}
            onClick={refresh}
            aria-label={t('btn.refresh')}
          />
        </div>
      }
    />
  );

  // Birinchi yuklash muvaffaqiyatsiz — aniq xato paneli (bo'sh holat EMAS).
  // Internet yo'q bo'lsa sababi ochiq aytiladi: ko'rsatkichlar serverda
  // hisoblanadi va ataylab keshlanmaydi, kassa ishi esa (stollar) davom etadi —
  // admin/kassir ilovani oflayn ochganda AYNAN shu sahifaga tushadi
  if (error && !stats) {
    return (
      <PageTransition>
        {header}
        <Card>
          {online ? (
            <EmptyState
              icon={<WarningOutlined />}
              title={t('dashboard.errorTitle')}
              hint={t('dashboard.errorHint')}
              action={
                <Button type="primary" onClick={retry}>
                  {t('dashboard.retry')}
                </Button>
              }
            />
          ) : (
            <EmptyState
              icon={<DisconnectOutlined />}
              title={t('dashboard.offlineTitle')}
              hint={t('dashboard.offlineHint')}
              action={
                <Space wrap>
                  <Button type="primary" onClick={() => navigate('/tables')}>
                    {t('workspace.openTables')}
                  </Button>
                  <Button onClick={retry}>{t('dashboard.retry')}</Button>
                </Space>
              }
            />
          )}
        </Card>
      </PageTransition>
    );
  }

  return (
    <PageTransition>
      {header}
      <NewYearBanner />
      {/* Qo'lda "Yangilash" xato tugadi — ekrandagi raqamlar ESKI ekani
          aytiladi (aks holda bosish jim ketardi) */}
      {refreshError && stats && (
        <Alert
          type="warning"
          showIcon
          icon={<WarningOutlined />}
          style={{ marginBottom: 16 }}
          message={t('dashboard.refreshFailed')}
          description={
            lastUpdatedAt
              ? t('dashboard.lastUpdated', { time: formatClock(lastUpdatedAt) })
              : undefined
          }
          action={
            <Button size="small" onClick={refresh} loading={refreshing}>
              {t('dashboard.retry')}
            </Button>
          }
        />
      )}

      {/* Ishni boshlash checklist — yangi klub uchun (komponent o'zi qachon
          ko'rinishini hal qiladi: admin, birinchi o'yingacha, yopilmagan) */}
      <OnboardingChecklist stats={stats} />

      <section className="workday-panel" aria-labelledby="workday-title">
        <div className="workday-panel__heading">
          <div>
            <div className="workday-panel__eyebrow">{t('workspace.workday')}</div>
            <h2 id="workday-title">{club?.name || t('appName')}</h2>
            <p>{t('workspace.workdayHint')}</p>
          </div>
          <Link to="/tables?view=busy" className="workday-panel__live">
            <PlayCircleOutlined /> {t('dashboard.activeSessions')}: {loading ? '—' : stats?.activeSessions ?? 0}
          </Link>
        </div>
        <div className="workday-actions">
          <Link className="workday-action workday-action--primary" to="/tables?view=free">
            <PlayCircleOutlined /><span><strong>{t('workspace.startGame')}</strong><small>{t('workspace.startHint')}</small></span>
          </Link>
          {/* Tarifda yo'q bo'lim tezkor amallarda ko'rsatilmaydi */}
          {can('orders') && (
            <Link className="workday-action" to="/orders">
              <CoffeeOutlined /><span><strong>{t('workspace.bar')}</strong><small>{t('workspace.barHint')}</small></span>
            </Link>
          )}
          {can('reservations') && (
            <Link className="workday-action" to="/reservations">
              <CalendarOutlined /><span><strong>{t('menu.reservations')}</strong><small>{t('workspace.reservationHint')}</small></span>
            </Link>
          )}
          {can('debts') && (
            <Link className="workday-action" to="/debts">
              <CreditCardOutlined /><span><strong>{t('menu.debts')}</strong><small>{t('workspace.debtHint')}</small></span>
            </Link>
          )}
        </div>
      </section>

      <Row gutter={[16, 16]} style={{ marginBottom: 24 }}>
        <Col xs={24} sm={12} lg={8}>
          <StatCard loading={loading} label={t('dashboard.todayRevenue')} hint={t('dashboard.hintTodayRevenue')}
            value={formatMoney(stats?.dailyRevenue, currency)} valueTitle={formatMoney(stats?.dailyRevenue, currency)}
            icon={<DollarOutlined />} accent={TOKENS.color.gold.base} trend={todayTrend} trendLabel={t('dashboard.vsYesterday')} />
        </Col>
        <Col xs={24} sm={12} lg={8}>
          <StatCard loading={loading} label={t('dashboard.weekRevenue')} hint={t('dashboard.hintWeekRevenue')}
            sublabel={t('dashboard.rangeLast7')} value={formatMoney(stats?.weekRevenue, currency)} valueTitle={formatMoney(stats?.weekRevenue, currency)}
            icon={<RiseOutlined />} accent={TOKENS.color.emerald.bright} trend={weekTrend} trendLabel={t('dashboard.vsLastWeek')} />
        </Col>
        <Col xs={24} sm={12} lg={8}>
          <StatCard loading={loading} label={t('dashboard.monthRevenue')} hint={t('dashboard.hintMonthRevenue')}
            sublabel={t('dashboard.rangeThisMonth')} value={formatMoney(stats?.monthRevenue, currency)} valueTitle={formatMoney(stats?.monthRevenue, currency)}
            icon={<CalendarOutlined />} accent={TOKENS.color.semantic.info} />
        </Col>
      </Row>

      <OperationsPanel stats={stats} clockOffset={clockOffset} />

      <Row gutter={[16, 16]} style={{ marginBottom: 24 }}>
        <Col xs={24} lg={14}>
          <ActiveSessionsList sessions={stats?.activeSessionsData ?? []} currency={currency} loading={loading} clockOffset={clockOffset} />
        </Col>
        <Col xs={24} lg={10}>
          <RecentPaymentsList payments={stats?.recentPayments ?? []} currency={currency} loading={loading} />
        </Col>
      </Row>

      <div className="workspace-section-heading">
        <div><h2>{t('workspace.performance')}</h2><p>{t('workspace.performanceHint')}</p></div>
        <Link to="/reports">{t('menu.reports')} <ArrowRightOutlined /></Link>
      </div>

      <motion.div
        variants={containerVariants}
        initial={reduceMotion ? false : 'hidden'}
        animate="visible"
      >
        {/* --- Operatsion KPI qatori --- */}
        <motion.div variants={itemVariants}>
          <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
            <Col xs={12} sm={12} lg={6}>
              <StatCard
                loading={loading}
                label={t('dashboard.occupancy')}
                hint={t('dashboard.hintOccupancy')}
                value={`${stats?.occupancyPercent ?? 0}%`}
                meter={stats?.occupancyPercent ?? 0}
                icon={<PieChartOutlined />}
                accent={TOKENS.color.neonGreen}
              />
            </Col>
            <Col xs={12} sm={12} lg={6}>
              <StatCard
                loading={loading}
                label={t('dashboard.activeSessions')}
                hint={t('dashboard.hintActiveSessions')}
                value={stats?.activeSessions ?? 0}
                icon={<PlayCircleOutlined />}
                accent={TOKENS.color.emerald.glow}
              />
            </Col>
            <Col xs={24} sm={12} lg={6}>
              <StatCard
                loading={loading}
                label={t('dashboard.openDebts')}
                hint={t('dashboard.hintOpenDebts')}
                value={
                  stats?.openDebtsTotal === undefined
                    ? '—'
                    : formatMoney(stats.openDebtsTotal, currency)
                }
                icon={<CreditCardOutlined />}
                accent={TOKENS.color.semantic.error}
              />
            </Col>
            <Col xs={24} sm={12} lg={6}>
              <StatCard
                loading={loading}
                label={t('dashboard.todayExpenses')}
                hint={t('dashboard.hintTodayExpenses')}
                value={formatMoney(stats?.expenses.today, currency)}
                icon={<WalletOutlined />}
                accent={TOKENS.color.semantic.warning}
              />
            </Col>
          </Row>
        </motion.div>

        {/* --- Grafiklar --- */}
        <motion.div variants={itemVariants}>
          <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
            <Col xs={24} lg={14} xl={16}>
              <RevenueChart
                days7={stats?.last7Days ?? []}
                days30={stats?.last30Days}
                currency={currency}
                loading={loading}
              />
            </Col>
            <Col xs={24} lg={10} xl={8}>
              <PeakHoursChart peakHours={stats?.peakHours ?? []} loading={loading} />
            </Col>
          </Row>
        </motion.div>

        {/* --- Mijozlar reytingi + to'lovlar lentasi --- */}
        <motion.div variants={itemVariants}>
          <Row gutter={[16, 16]}>
            <Col xs={24} lg={10}>
              <TopCustomersList
                topCustomers={stats?.topCustomers ?? []}
                currency={currency}
                loading={loading}
              />
            </Col>
            <Col xs={24} lg={14}>
              <TopTablesChart
                mostUsedTables={stats?.mostUsedTables ?? []}
                currency={currency}
                loading={loading}
              />
            </Col>
          </Row>
        </motion.div>
      </motion.div>
    </PageTransition>
  );
};

export default DashboardPage;
