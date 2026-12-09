import { useCallback, useEffect, useState } from 'react';
import { App, Button, Space, Spin, Typography } from 'antd';
import {
  LockOutlined,
  PhoneOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SendOutlined,
  StopOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';
import { Link, Navigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { authApi, subscriptionApi } from '../api';
import SubscriptionPlans from '../components/subscription/SubscriptionPlans';
import { AnimatedBackground, BrandLogo, GlassCard, PageTransition } from '../components/ui';
import { SUPPORT_PHONE, SUPPORT_TELEGRAM } from '../constants';
import { useAuth } from '../context/AuthContext';
import { useDocumentHead } from '../hooks/useDocumentHead';
import { useLogout } from '../hooks/useLogout';
import { TOKENS } from '../theme/tokens';
import type { Plan, SubscriptionStatus } from '../types';
import { canPurchaseInApp } from '../utils/appShell';
import { isPaymentResolvable } from '../utils/blockReasons';

const { Text, Title } = Typography;
const { gold, emerald, semantic, bg, text } = TOKENS.color;

/** Blok ekrani foni — auth-page gradienti bilan bir xil, lekin tepadan oqadi
 * (uzun kontent flex-markazlashda kesilib qolmasligi uchun) */
const PAGE_BG = [
  `radial-gradient(ellipse at 20% 15%, color-mix(in srgb, ${emerald.felt} 45%, transparent), transparent 55%)`,
  `radial-gradient(ellipse at 80% 85%, ${gold.subtle}, transparent 50%)`,
].join(', ');

/**
 * Obuna blok ekrani — muddati tugagan yoki bloklangan klub foydalanuvchisi
 * shu yerga tushadi. Ma'lumotlar o'chmagani tushuntiriladi va klub egasi
 * (admin) uchun tariflar + xarid oqimi TO'G'RIDAN-TO'G'RI shu yerda ochiladi
 * (server: /subscription* endpointlari @SkipSubscription). To'lov superadmin
 * tomonidan tasdiqlangach "Tekshirish" tugmasi darhol ochib yuboradi.
 * Google Play ilovasida xarid oqimi yo'q (Play to'lov qoidalari) — holat,
 * xaridga undamaydigan izoh va "Tekshirish" tugmasi qoladi.
 */
const Locked = () => {
  const { t, i18n } = useTranslation();
  const { user, club, loading, refreshMe, subscriptionLocked, offlineLicense, offlineAccess } = useAuth();
  const { message } = App.useApp();
  // Blok ekranida ham navbatda yuborilmagan amallar bo'lishi mumkin — chiqishdan oldin aytiladi
  const logout = useLogout();

  const [checking, setChecking] = useState(false);
  const [subStatus, setSubStatus] = useState<SubscriptionStatus | null>(null);
  const [plans, setPlans] = useState<Plan[] | null>(null);
  const [plansError, setPlansError] = useState(false);

  const isAdmin = user?.role === 'admin';
  const isBlocked = club?.status === 'blocked' || offlineLicense?.reason === 'blocked';
  const isLocked = subscriptionLocked || (user?.role === 'superadmin' && offlineAccess);
  const needsVerification = isLocked && !isBlocked && club?.status !== 'expired' && !club?.isExpired && offlineLicense?.reason !== 'expired';
  // Superadmin tanlagan sabab va izoh (eski server javobida bo'lmaydi — umumiy matn chiqadi)
  const blockReason = isBlocked ? (club?.blockReason ?? null) : null;
  const blockNote = isBlocked ? club?.blockNote?.trim() || null : null;
  // To'lov bilan hal bo'ladigan blok (masalan, bepul tarifdan noto'g'ri foydalanish) — egasiga tariflar ochiladi
  const payToUnblock = isBlocked && isPaymentResolvable(blockReason);
  // Obunani ilova ichida sotib olish mumkinmi (Google Play ilovasida — yo'q)
  const purchasesInApp = canPurchaseInApp();
  // Xarid oqimi faqat admin uchun: muddati tugaganda yoki blokni to'lov bilan hal qilish mumkin bo'lsa
  const needsPayment = isAdmin && !needsVerification && (!isBlocked || payToUnblock);
  const canPurchase = needsPayment && purchasesInApp;

  useDocumentHead('locked.docTitle');

  const fetchStatus = useCallback(async () => {
    try {
      const res = await subscriptionApi.status();
      setSubStatus(res.data);
    } catch {
      // Holat yuklanmasa ham ekran ishlayveradi (banner shunchaki chiqmaydi)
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

  useEffect(() => {
    if (!canPurchase || loading) return;
    void fetchStatus();
    void fetchPlans();
  }, [canPurchase, loading, fetchStatus, fetchPlans]);

  if (loading) {
    return (
      <div className="auth-page">
        <AnimatedBackground variant="aurora" withGrain />
        <Spin size="large" />
      </div>
    );
  }

  if (!user) return <Navigate to="/login" replace />;
  if (!isLocked) {
    return <Navigate to={user.role === 'superadmin' ? '/admin' : '/'} replace />;
  }

  const wasTrial = !club?.subscriptionEndsAt;
  const title = needsVerification
    ? (i18n.language === 'ru' ? 'Подтвердите доступ через интернет' : 'Internet orqali ruxsatni tekshiring')
    : isBlocked
    ? t('locked.blockedTitle')
    : wasTrial
      ? t('locked.trialEnded')
      : t('locked.expiredTitle');
  const desc = needsVerification
    ? (i18n.language === 'ru'
      ? 'Офлайн-разрешение не подтверждено, истекло или изменилось время устройства. Подключитесь к интернету и нажмите «Проверить». Новые операции приостановлены, сохранённая очередь остаётся на устройстве.'
      : 'Oflayn ruxsat tasdiqlanmadi, eskirdi yoki qurilma vaqti o‘zgardi. Internetga ulaning va «Tekshirish»ni bosing. Yangi amallar to‘xtatilgan, saqlangan navbat qurilmada qoladi.')
    : isBlocked
    ? // Play ilovasida "obunani to'lang" deydigan sabab matni o'rniga umumiy matn
      blockReason && (purchasesInApp || !payToUnblock)
      ? t(`locked.reasonDesc.${blockReason}`)
      : t('locked.blockedDesc')
    : wasTrial
      ? t(purchasesInApp ? 'locked.trialEndedDesc' : 'locked.trialEndedDescStore')
      : t(purchasesInApp ? 'locked.expiredDesc' : 'locked.expiredDescStore');

  /** Holatni qayta tekshirish — ochilgan bo'lsa darhol yo'naltiradi */
  const handleRecheck = async () => {
    setChecking(true);
    try {
      const res = await authApi.me();
      const fresh = res.data.club;
      const stillLocked =
        !!fresh && (fresh.status === 'blocked' || fresh.status === 'expired' || fresh.isExpired);
      if (stillLocked) {
        message.info(t('locked.stillLocked'));
      } else {
        message.success(t('locked.nowActive'));
        // Kontekst yangilanadi -> yuqoridagi <Navigate/> ishga tushadi
        await refreshMe();
      }
    } catch {
      message.error(t('common.error'));
    } finally {
      setChecking(false);
    }
  };

  const handleChanged = async () => {
    await fetchStatus();
  };

  return (
    <div
      style={{
        position: 'relative',
        isolation: 'isolate' /* aurora z-index'i sahifadan tashqariga chiqmasin */,
        overflow: 'hidden',
        minHeight: '100vh',
        background: PAGE_BG,
        backgroundColor: bg.bg0,
        padding: '40px 16px 56px',
      }}
    >
      {/* Jonli aurora fon — kontent orqasida suzadi */}
      <AnimatedBackground variant="aurora" withGrain />

      {/* Kontent aurora nurlari USTIDA turadi */}
      <div style={{ position: 'relative', zIndex: 1 }}>
        <PageTransition>
          <div
            style={{
              maxWidth: 1040,
              margin: '0 auto',
              display: 'flex',
              flexDirection: 'column',
              gap: TOKENS.spacing.lg,
            }}
          >
            <div style={{ textAlign: 'center' }}>
              {/* Logo — bosh sahifaga qaytish (ochilgan bo'lsa tizimga olib kiradi) */}
              <Link
                to="/"
                title={t('locked.backHome')}
                style={{ display: 'inline-block', cursor: 'pointer' }}
              >
                <BrandLogo size={48} withWordmark />
              </Link>
            </div>

            {/* Holat gerosi: nima bo'ldi + ma'lumotlar xavfsizligi kafolati */}
            <GlassCard>
              <div
                style={{
                  display: 'flex',
                  gap: TOKENS.spacing.lg,
                  alignItems: 'flex-start',
                  flexWrap: 'wrap',
                }}
              >
                <div
                  style={{
                    width: 56,
                    height: 56,
                    borderRadius: '50%',
                    flexShrink: 0,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 24,
                    color: isBlocked ? semantic.error : gold.base,
                    background: isBlocked
                      ? `color-mix(in srgb, ${semantic.error} 12%, transparent)`
                      : gold.subtle,
                    border: `1px solid ${
                      isBlocked
                        ? `color-mix(in srgb, ${semantic.error} 30%, transparent)`
                        : gold.line
                    }`,
                  }}
                >
                  {isBlocked ? <StopOutlined /> : <LockOutlined />}
                </div>
                <div style={{ flex: 1, minWidth: 240 }}>
                  <Title level={3} style={{ margin: 0 }}>
                    {title}
                  </Title>
                  {club?.name && (
                    <Text type="secondary" style={{ display: 'block', marginTop: 2, fontSize: 14 }}>
                      {club.name}
                    </Text>
                  )}
                  {blockReason && (
                    <div
                      style={{
                        marginTop: 12,
                        display: 'inline-flex',
                        padding: '4px 12px',
                        borderRadius: 999,
                        fontSize: 13,
                        fontWeight: 600,
                        color: semantic.error,
                        background: `color-mix(in srgb, ${semantic.error} 12%, transparent)`,
                        border: `1px solid color-mix(in srgb, ${semantic.error} 30%, transparent)`,
                      }}
                    >
                      {t('locked.reasonLabel')}: {t(`locked.reason.${blockReason}`)}
                    </div>
                  )}
                  <Text type="secondary" style={{ display: 'block', marginTop: 10 }}>
                    {desc}
                  </Text>
                  {blockNote && (
                    <div
                      style={{
                        marginTop: 12,
                        padding: '10px 14px',
                        borderRadius: TOKENS.radius.md,
                        borderLeft: `3px solid ${semantic.error}`,
                        background: `color-mix(in srgb, ${semantic.error} 6%, transparent)`,
                      }}
                    >
                      <Text strong style={{ display: 'block', fontSize: 13 }}>
                        {t('locked.adminNote')}
                      </Text>
                      <Text style={{ whiteSpace: 'pre-wrap' }}>{blockNote}</Text>
                    </div>
                  )}
                  {isBlocked && club?.blockedAt && (
                    <Text type="secondary" style={{ display: 'block', marginTop: 8 }}>
                      {t('locked.blockedAt')}:{' '}
                      <span className="tabular-nums" style={{ color: text.primary }}>
                        {dayjs(club.blockedAt).format('DD.MM.YYYY')}
                      </span>
                    </Text>
                  )}
                  {club?.effectiveEndsAt && !isBlocked && !needsVerification && (
                    <Text type="secondary" style={{ display: 'block', marginTop: 6 }}>
                      {t('locked.endedAt')}:{' '}
                      <span className="tabular-nums" style={{ color: text.primary }}>
                        {dayjs(club.effectiveEndsAt).format('DD.MM.YYYY')}
                      </span>
                    </Text>
                  )}

                  {/* Ma'lumotlar xavfsiz — ishonch bloki */}
                  <div
                    style={{
                      marginTop: 16,
                      padding: '12px 16px',
                      borderRadius: TOKENS.radius.md,
                      background: emerald.deep,
                      border: `1px solid ${emerald.felt}`,
                      display: 'flex',
                      gap: 12,
                      alignItems: 'flex-start',
                    }}
                  >
                    <SafetyCertificateOutlined
                      style={{ color: emerald.glow, fontSize: 18, marginTop: 2 }}
                    />
                    <div>
                      <Text strong style={{ display: 'block', color: emerald.glow, fontSize: 13.5 }}>
                        {t('locked.dataSafeTitle')}
                      </Text>
                      <Text type="secondary" style={{ fontSize: 13 }}>
                        {t('locked.dataSafeDesc')}
                      </Text>
                    </div>
                  </div>
                </div>
              </div>
            </GlassCard>

            {/* Klub egasi: tariflar + xarid oqimi (kutilayotgan faktura banneri bilan) */}
            {canPurchase && (
              <SubscriptionPlans
                plans={plans}
                plansError={plansError}
                onRetry={() => void fetchPlans()}
                pendingInvoice={subStatus?.currentInvoice ?? null}
                activePlanCode={subStatus?.activePlan?.code ?? null}
                currentTier={subStatus && !subStatus.club.isExpired ? subStatus.club.tier : null}
                usage={subStatus?.usage ?? null}
                onChanged={handleChanged}
              />
            )}

            {/* Google Play ilovasi: xarid oqimi o'rniga qisqa izoh */}
            {needsPayment && !purchasesInApp && (
              <GlassCard padding={TOKENS.spacing.md}>
                <Text type="secondary">{t('subscription.storeNote')}</Text>
              </GlassCard>
            )}

            {/* Kassir/operator: obunani faqat admin uzaytiradi (to'lov bilan ochiladigan blokda ham) */}
            {!isAdmin && (!isBlocked || payToUnblock) && (
              <GlassCard padding={TOKENS.spacing.md}>
                <Text type="secondary">{t('locked.staffContactAdmin')}</Text>
              </GlassCard>
            )}

            {/* Ikkilamchi amallar: aloqa, tekshirish, chiqish */}
            <GlassCard padding={TOKENS.spacing.md}>
              <div
                style={{
                  display: 'flex',
                  gap: 12,
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                }}
              >
                <Space size={12} wrap>
                  <Button
                    icon={<SendOutlined />}
                    href={SUPPORT_TELEGRAM}
                    target="_blank"
                    rel="noreferrer noopener"
                  >
                    {t('locked.telegram')}
                  </Button>
                  {SUPPORT_PHONE && (
                    <Text type="secondary">
                      <PhoneOutlined style={{ marginRight: 6 }} />
                      {t('locked.contact')}:{' '}
                      <span className="tabular-nums" style={{ color: text.primary }}>
                        {SUPPORT_PHONE}
                      </span>
                    </Text>
                  )}
                </Space>
                <Space size={12} wrap>
                  <Button
                    type={canPurchase ? 'default' : 'primary'}
                    icon={<ReloadOutlined />}
                    loading={checking}
                    onClick={handleRecheck}
                  >
                    {t('locked.recheck')}
                  </Button>
                  <Button onClick={() => void logout()}>{t('btn.logout')}</Button>
                </Space>
              </div>
            </GlassCard>
          </div>
        </PageTransition>
      </div>
    </div>
  );
};

export default Locked;
