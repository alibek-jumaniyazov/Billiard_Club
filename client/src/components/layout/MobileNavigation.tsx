import { useState, type CSSProperties } from 'react';
import { CalendarOutlined, CoffeeOutlined, DashboardOutlined, MoreOutlined, ShopOutlined, TableOutlined } from '@ant-design/icons';
import { NavLink, matchPath, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../context/AuthContext';
import { viewingClub } from '../../api/client';
import { useEntitlements } from '../../hooks/useEntitlements';

/**
 * Telefon/planshet pastki menyusi — iOS uslubidagi suzuvchi shisha kapsula.
 * Faol band ostida shisha "linza" turadi va bo'limlar almashganda prujina bilan
 * siljiydi; band bosib turilganda linza biroz kattalashadi (styles/ios-glass.css).
 */
export default function MobileNavigation({ onOpenMenu, menuOpen }: { onOpenMenu: () => void; menuOpen: boolean }) {
  const { t } = useTranslation();
  const { hasRole } = useAuth();
  const { can } = useEntitlements();
  const { pathname } = useLocation();
  const [pressed, setPressed] = useState(false);
  const platform = hasRole('superadmin') && !viewingClub.get();
  const items = platform
    ? [
        { to: '/admin', label: 'menu.adminDashboard', icon: <DashboardOutlined /> },
        { to: '/admin/clubs', label: 'menu.clubs', icon: <ShopOutlined /> },
      ]
    : [
        ...(hasRole('admin', 'kassir', 'superadmin')
          ? [{ to: '/dashboard', label: 'workspace.overview', icon: <DashboardOutlined /> }]
          : []),
        { to: '/tables', label: 'menu.tables', icon: <TableOutlined /> },
        // Tarifda yo'q bo'lim pastki panelda joy egallamaydi ("Yana" menyusida qulf bilan bor)
        ...(can('orders') ? [{ to: '/orders', label: 'menu.orders', icon: <CoffeeOutlined /> }] : []),
        ...(can('reservations') ? [{ to: '/reservations', label: 'menu.reservations', icon: <CalendarOutlined /> }] : []),
      ];

  const routeIndex = items.findIndex(({ to }) => matchPath({ path: to, end: true }, pathname));
  // "Yana" menyusi ochiq bo'lsa linza unga o'tadi; boshqa bo'limda (masalan /shifts) — ham "Yana"
  const activeIndex = menuOpen ? items.length : routeIndex >= 0 ? routeIndex : items.length;
  const lensStyle = { '--tab-count': items.length + 1, '--tab-index': activeIndex } as CSSProperties;

  const pressHandlers = {
    onPointerDown: () => setPressed(true),
    onPointerUp: () => setPressed(false),
    onPointerCancel: () => setPressed(false),
    onPointerLeave: () => setPressed(false),
  };

  return (
    <nav className="mobile-navigation" aria-label={t('workspace.navigation')}>
      <div className="mobile-navigation__track" style={lensStyle}>
        <span className={`mobile-navigation__lens${pressed ? ' is-pressed' : ''}`} aria-hidden />
        {items.map(({ to, label, icon }, index) => (
          <NavLink
            key={to}
            to={to}
            end
            className={index === activeIndex ? 'mobile-navigation__item is-active' : 'mobile-navigation__item'}
            {...(index === activeIndex ? pressHandlers : {})}
          >
            {icon}<span>{t(label)}</span>
          </NavLink>
        ))}
        <button
          type="button"
          className={activeIndex === items.length ? 'mobile-navigation__item is-active' : 'mobile-navigation__item'}
          onClick={onOpenMenu}
          aria-expanded={menuOpen}
          {...(activeIndex === items.length ? pressHandlers : {})}
        >
          <MoreOutlined /><span>{t('workspace.more')}</span>
        </button>
      </div>
    </nav>
  );
}
