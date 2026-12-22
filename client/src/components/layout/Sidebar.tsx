import { useMemo } from 'react';
import { Layout, Menu, theme, Typography } from 'antd';
import {
  AppstoreOutlined,
  AuditOutlined,
  BarChartOutlined,
  BellOutlined,
  CalendarOutlined,
  CoffeeOutlined,
  CommentOutlined,
  ContactsOutlined,
  CreditCardOutlined,
  CrownOutlined,
  DashboardOutlined,
  DollarOutlined,
  CloudUploadOutlined,
  FileSearchOutlined,
  HistoryOutlined,
  NotificationOutlined,
  PieChartOutlined,
  PlayCircleOutlined,
  SendOutlined,
  VideoCameraOutlined,
  SettingOutlined,
  ShopOutlined,
  SolutionOutlined,
  TableOutlined,
  TeamOutlined,
  WalletOutlined,
  LockOutlined,
} from '@ant-design/icons';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { viewingClub } from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import { ROLE_COLORS } from '../../constants';
import { TOKENS } from '../../theme/tokens';
import { BrandLogo } from '../ui';
import { useEntitlements, useTiersConfig } from '../../hooks/useEntitlements';
import { useCameraBeta } from '../../hooks/useCameraBeta';
import type { FeatureKey } from '../../types';
import { minTierFor, tierName } from '../../utils/tiers';

/** Menyu bandi → tarif imkoniyati (App.tsx dagi Protected feature bilan bir xil) */
const FEATURE_BY_PATH: Record<string, FeatureKey> = {
  '/orders': 'orders',
  '/products': 'bar',
  '/debts': 'debts',
  '/reports': 'reports',
  '/customers': 'customers',
  '/reservations': 'reservations',
  '/expenses': 'expenses',
  '/shifts': 'shifts',
};

const { Sider } = Layout;
const { Text } = Typography;

interface SidebarProps {
  collapsed: boolean;
  /** true — mobil Drawer ichida (sticky/height o'chiriladi) */
  inDrawer?: boolean;
  /** Menyu bandi bosilganda chaqiriladi (mobil Drawerni yopish uchun) */
  onNavigate?: () => void;
}

const Sidebar = ({ collapsed, inDrawer = false, onNavigate }: SidebarProps) => {
  const { t, i18n } = useTranslation();
  const { user, hasRole } = useAuth();
  const { can } = useEntitlements();
  const tiersConfig = useTiersConfig();
  const cameraBeta = useCameraBeta();
  const navigate = useNavigate();
  const location = useLocation();
  const { token } = theme.useToken();

  const viewing = viewingClub.get();
  const isSuperadmin = hasRole('superadmin');

  const items = useMemo(() => {
    // Superadmin: klub ichini ko'rmayotganda — platforma menyusi (2 bo'lim)
    if (isSuperadmin && !viewing) {
      return [
        {
          key: 'g-platform',
          type: 'group' as const,
          label: collapsed ? null : t('menu.groupPlatform'),
          children: [
            { key: '/admin', icon: <PieChartOutlined />, label: t('menu.adminDashboard') },
            { key: '/admin/clubs', icon: <ShopOutlined />, label: t('menu.clubs') },
            { key: '/admin/billing', icon: <DollarOutlined />, label: t('menu.adminBilling') },
            { key: '/admin/tariffs', icon: <CrownOutlined />, label: t('menu.adminTariffs') },
            { key: '/admin/leads', icon: <SolutionOutlined />, label: t('menu.adminLeads') },
          ],
        },
        {
          key: 'g-platform-manage',
          type: 'group' as const,
          label: collapsed ? null : t('menu.groupManagement'),
          children: [
            { key: '/admin/feedback', icon: <CommentOutlined />, label: t('menu.adminFeedback') },
            {
              key: '/admin/notifications',
              icon: <NotificationOutlined />,
              label: t('menu.adminNotifications'),
            },
            {
              key: '/admin/releases',
              icon: <CloudUploadOutlined />,
              label: t('menu.adminReleases'),
            },
            { key: '/admin/logs', icon: <FileSearchOutlined />, label: t('menu.adminLogs') },
            { key: '/admin/settings', icon: <SettingOutlined />, label: t('menu.adminSettings') },
          ],
        },
      ];
    }

    // Klub paneli — rollar
    const isAdmin = hasRole('admin') || (isSuperadmin && !!viewing);
    const isAdminKassir = hasRole('admin', 'kassir') || (isSuperadmin && !!viewing);
    const svBlocked = isSuperadmin && !!viewing; // ko'rish rejimida serverda 403 bo'ladiganlar

    const groups = [
      // Superadmin ko'rish rejimida — panelga qaytish bandi eng tepada
      ...(isSuperadmin
        ? [
            {
              key: 'g-back',
              type: 'group' as const,
              label: null,
              children: [{ key: '/admin', icon: <ShopOutlined />, label: t('menu.clubs') }],
            },
          ]
        : []),
      // Asosiy — Bosh sahifa + Hisobotlar. Operator moliyaviy bosh sahifani
      // ko'rmaydi (server /dashboard/stats ni operatorga bermaydi), shuning uchun
      // bu guruh butunlay admin/kassirga (va superadmin ko'rish rejimiga) ko'rinadi.
      ...(isAdminKassir
        ? [
            {
              key: 'g-main',
              type: 'group' as const,
              label: collapsed ? null : t('menu.groupMain'),
              children: [
                { key: '/dashboard', icon: <DashboardOutlined />, label: t('menu.dashboard') },
              ],
            },
          ]
        : []),
      {
        key: 'g-billiard',
        type: 'group' as const,
        label: collapsed ? null : t('workspace.operations'),
        children: [
          { key: '/tables', icon: <TableOutlined />, label: t('menu.tables') },
          { key: '/orders', icon: <CoffeeOutlined />, label: t('menu.orders') },
          { key: '/reservations', icon: <CalendarOutlined />, label: t('menu.reservations') },
          { key: '/sessions', icon: <HistoryOutlined />, label: t('menu.sessions') },
        ],
      },
      {
        key: 'g-crm',
        type: 'group' as const,
        label: collapsed ? null : t('menu.groupCrm'),
        children: [
          { key: '/customers', icon: <ContactsOutlined />, label: t('menu.customers') },
          // Fikr-mulohaza: adminda pastdagi "Boshqaruv"ga (sozlamalar yoniga) ko'chirilgan.
          // Kassir/operator uchun shu yerda qoladi; superadmin ko'rishida 403 — yashiriladi.
          ...(!isAdmin && !svBlocked
            ? [{ key: '/feedback', icon: <CommentOutlined />, label: t('menu.feedback') }]
            : []),
        ],
      },
      {
        key: 'g-bar',
        type: 'group' as const,
        label: collapsed ? null : t('menu.groupBar'),
        children: [
          { key: '/products', icon: <AppstoreOutlined />, label: t('menu.products') },
        ],
      },
    ];

    if (isAdminKassir) {
      groups.push({
        key: 'g-finance',
        type: 'group' as const,
        label: collapsed ? null : t('menu.groupFinance'),
        children: [
          { key: '/shifts', icon: <AuditOutlined />, label: t('menu.shifts') },
          { key: '/reports', icon: <BarChartOutlined />, label: t('menu.reports') },
          { key: '/debts', icon: <CreditCardOutlined />, label: t('menu.debts') },
          { key: '/expenses', icon: <WalletOutlined />, label: t('menu.expenses') },
        ],
      });
    }

    if (isAdmin) {
      groups.push({
        key: 'g-management',
        type: 'group' as const,
        label: collapsed ? null : t('menu.groupManagement'),
        children: [
          { key: '/staff', icon: <TeamOutlined />, label: t('menu.staff') },
          // /notifications, /subscription, /feedback superadmin ko'rishida serverda 403
          ...(svBlocked
            ? []
            : [
                { key: '/notifications', icon: <BellOutlined />, label: t('menu.notifications') },
                { key: '/subscription', icon: <CrownOutlined />, label: t('menu.subscription') },
                { key: '/feedback', icon: <CommentOutlined />, label: t('menu.feedback') },
                // Klub egasining Telegram hisobotlari — superadmin ko'rishida ochilmaydi
                { key: '/telegram', icon: <SendOutlined />, label: t('menu.telegram') },
                // Kameralar — sinov rejimi (platformada yoqilganda)
                ...(cameraBeta ? [{ key: '/cameras', icon: <VideoCameraOutlined />, label: t('menu.cameras') }] : []),
              ]),
          { key: '/settings', icon: <SettingOutlined />, label: t('menu.settings') },
        ],
      });
    }

    groups.push({
      key: 'g-extra', type: 'group' as const,
      label: collapsed ? null : t('workspace.more'),
      children: [{ key: '/game', icon: <PlayCircleOutlined />, label: t('menu.game') }],
    });

    // Tarifda yo'q bo'limlar ko'rinib turadi (yangi imkoniyatni bilib qo'yish uchun),
    // lekin qulf belgisi va kerakli tarif nomi bilan; bosilsa "tarifni oshirish" kartasi
    return groups.map((group) =>
      'children' in group && Array.isArray(group.children)
        ? {
            ...group,
            children: group.children.map((item) => {
              const feature = FEATURE_BY_PATH[String(item.key)];
              if (!feature || can(feature)) return item;
              const needed = tiersConfig ? minTierFor(tiersConfig, feature) : null;
              const neededName = tiersConfig && needed ? tierName(tiersConfig[needed], i18n.language) : '';
              return {
                ...item,
                title: neededName ? t('tiers.lockedMenu', { tier: neededName }) : undefined,
                label: (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, opacity: 0.62 }}>
                    {item.label}
                    <LockOutlined aria-label={neededName ? t('tiers.lockedMenu', { tier: neededName }) : undefined} style={{ fontSize: 11 }} />
                  </span>
                ),
              };
            }),
          }
        : group,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collapsed, hasRole, t, isSuperadmin, viewing?.id, can, tiersConfig, i18n.language, cameraBeta]);

  // /admin/* sahifalarida to'liq yo'l tanlanadi; klub sahifalarida birinchi segment
  const selectedKey = location.pathname.startsWith('/admin')
    ? location.pathname.replace(/\/+$/, '') || '/admin'
    : location.pathname === '/'
      ? '/dashboard'
      : `/${location.pathname.split('/')[1]}`;

  return (
    <Sider
      className="app-sider"
      width={inDrawer ? '100%' : 240}
      collapsed={inDrawer ? false : collapsed}
      collapsedWidth={72}
      breakpoint={inDrawer ? undefined : 'lg'}
      style={{
        ...(inDrawer
          ? { height: '100%' }
          : { position: 'sticky', top: 0, height: '100vh' }),
        borderRight: inDrawer ? 'none' : `1px solid ${token.colorBorderSecondary}`,
      }}
    >
      <div
        data-brand-target=""
        style={{
          flexShrink: 0,
          display: 'flex',
          alignItems: 'center',
          minHeight: 64,
          padding: collapsed && !inDrawer ? '16px 0' : '16px 18px',
          justifyContent: collapsed && !inDrawer ? 'center' : 'flex-start',
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        <BrandLogo size={collapsed && !inDrawer ? 34 : 38} withWordmark={!collapsed || inDrawer} />
      </div>

      <div style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', paddingTop: 10, paddingBottom: 12 }}>
        <Menu
          mode="inline"
          selectedKeys={[selectedKey]}
          items={items}
          onClick={({ key }) => {
            // Superadmin platforma paneliga qaytsa — ko'rish rejimi tugaydi
            if (String(key).startsWith('/admin')) viewingClub.clear();
            navigate(String(key));
            onNavigate?.();
          }}
          style={{ borderInlineEnd: 'none', background: 'transparent' }}
        />
      </div>

      {(!collapsed || inDrawer) && user && (
        <div
          style={{
            flexShrink: 0,
            padding: '10px 16px',
            borderTop: `1px solid ${token.colorBorderSecondary}`,
            background: token.colorBgContainer,
            display: 'flex',
            alignItems: 'center',
            gap: 10,
          }}
        >
          <div
            style={{
              width: 34,
              height: 34,
              borderRadius: '50%',
              flexShrink: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 14,
              background: ROLE_COLORS[user.role],
              color: TOKENS.color.gold.contrast,
              fontWeight: 700,
              boxShadow: `0 0 0 2px ${token.colorBgContainer}, 0 0 0 3px ${ROLE_COLORS[user.role]}44`,
            }}
          >
            {user.name.charAt(0).toUpperCase()}
          </div>
          <div style={{ minWidth: 0, lineHeight: 1.3 }}>
            <Text strong ellipsis style={{ display: 'block', fontSize: 12.5 }}>
              {user.name}
            </Text>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <span
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  background: ROLE_COLORS[user.role],
                  flexShrink: 0,
                }}
              />
              <Text type="secondary" style={{ fontSize: 11 }}>
                {t(`role.${user.role}`)}
              </Text>
            </span>
          </div>
        </div>
      )}
    </Sider>
  );
};

export default Sidebar;
