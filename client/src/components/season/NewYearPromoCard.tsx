import { useEffect, useRef, useState } from 'react';
import { App, Button, Modal } from 'antd';
import { GiftOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { useTranslation } from 'react-i18next';
import { errorMessage, subscriptionApi } from '../../api';
import type { PromoSpinResult, PromoStatus } from '../../types';
import FortuneWheel from './FortuneWheel';

/**
 * Obuna sahifasidagi Yangi yil charxpalagi. Faqat aksiya yoqilgan va klub
 * to'lov qilgan (sinovda emas) bo'lsa ko'rinadi; aks holda hech narsa chizmaydi.
 * Aylantirish natijasini server tanlaydi va kunlarni o'zi obunaga qo'shadi.
 */
const NewYearPromoCard = ({ onWon }: { onWon?: () => void }) => {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const [status, setStatus] = useState<PromoStatus | null>(null);
  const [spinning, setSpinning] = useState(false);
  const [result, setResult] = useState<PromoSpinResult | null>(null);
  const [showResult, setShowResult] = useState(false);
  const sectionRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    let alive = true;
    subscriptionApi
      .promo()
      .then((res) => {
        if (alive) setStatus(res.data ?? null);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const visible = !!status && status.active && status.eligible;

  // Bosh sahifadagi taklifdan (/subscription#new-year) kelganda — karta
  // ma'lumot kelgach chiziladi, shuning uchun brauzer o'zi skroll qila olmaydi
  useEffect(() => {
    if (visible && window.location.hash === '#new-year') {
      sectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [visible]);

  if (!visible || !status.active) return null;

  const done = status.spin ?? null;
  const target = result?.segmentIndex ?? done?.segmentIndex ?? null;

  const spin = async () => {
    setSpinning(true);
    try {
      const res = await subscriptionApi.spin();
      setResult(res.data);
    } catch (err) {
      setSpinning(false);
      message.error(errorMessage(err, t('common.error')));
    }
  };

  const settled = () => {
    setSpinning(false);
    setShowResult(true);
    if (result) setStatus({ ...status, spin: result });
    onWon?.();
  };

  return (
    <section id="new-year" ref={sectionRef} className="nyear-promo">
      <div className="nyear-promo__glow" aria-hidden="true" />
      <div className="nyear-promo__text">
        <span className="nyear-promo__eyebrow">
          <GiftOutlined /> {status.campaign.replace('new-year-', '')}
        </span>
        <h2>{t('newYear.wheelTitle')}</h2>
        <p>{t('newYear.wheelSubtitle')}</p>
        {done && !result ? (
          <div className="nyear-promo__won">
            <strong>{t('newYear.alreadyWon', { n: done.days })}</strong>
            <span>{t('newYear.alreadyWonDate', { date: dayjs(done.createdAt).format('DD.MM.YYYY HH:mm') })}</span>
          </div>
        ) : (
          <div className="nyear-promo__cta">
            <Button
              type="primary"
              size="large"
              icon={<GiftOutlined />}
              loading={spinning}
              disabled={!!result}
              onClick={() => void spin()}
            >
              {spinning ? t('newYear.spinning') : t('newYear.spin')}
            </Button>
            <span>{t('newYear.onceHint')}</span>
          </div>
        )}
      </div>

      <FortuneWheel
        segments={status.segments}
        targetIndex={target}
        instant={!!done && !result}
        onSettled={result ? settled : undefined}
      />

      <Modal
        open={showResult}
        onCancel={() => setShowResult(false)}
        footer={
          <Button type="primary" onClick={() => setShowResult(false)}>
            {t('newYear.close')}
          </Button>
        }
        centered
        width={380}
        className="nyear-result"
      >
        {result && (
          <div className="nyear-result__body">
            <div className="nyear-result__badge">+{result.days}</div>
            <h3>{t('newYear.wonTitle')}</h3>
            <p>{t('newYear.wonText', { n: result.days })}</p>
            {result.subscriptionEndsAt && (
              <span>{t('newYear.wonUntil', { date: dayjs(result.subscriptionEndsAt).format('DD.MM.YYYY') })}</span>
            )}
          </div>
        )}
      </Modal>
    </section>
  );
};

export default NewYearPromoCard;
