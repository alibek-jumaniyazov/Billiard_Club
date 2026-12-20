import { useEffect, useState } from 'react';
import { Button } from 'antd';
import { GiftOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { subscriptionApi } from '../../api';
import { useAuth } from '../../context/AuthContext';

/**
 * Bosh sahifadagi taklif: aksiya yoqilgan, klub to'lov qilgan va hali
 * aylantirmagan bo'lsa — klub egasiga (admin) charxpalakka yo'l. Aylantirgach
 * yoki aksiya o'chganda o'z-o'zidan yo'qoladi. Kassir/operatorga ko'rinmaydi.
 */
const NewYearBanner = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { user } = useAuth();
  const [show, setShow] = useState(false);
  const isOwner = user?.role === 'admin';

  useEffect(() => {
    if (!isOwner) return;
    let alive = true;
    subscriptionApi
      .promo()
      .then((res) => {
        const s = res.data;
        if (alive) setShow(!!s && s.active && s.eligible && !s.spin);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [isOwner]);

  if (!show) return null;
  return (
    <div className="nyear-banner">
      <span className="nyear-banner__icon" aria-hidden="true"><GiftOutlined /></span>
      <div className="nyear-banner__text">
        <strong>{t('newYear.bannerTitle')}</strong>
        <span>{t('newYear.bannerText')}</span>
      </div>
      <Button type="primary" onClick={() => navigate('/subscription#new-year')}>
        {t('newYear.bannerCta')}
      </Button>
    </div>
  );
};

export default NewYearBanner;
