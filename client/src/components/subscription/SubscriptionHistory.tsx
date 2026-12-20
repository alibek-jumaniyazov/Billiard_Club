import { useCallback, useEffect, useState } from 'react';
import { Button, Card, Skeleton } from 'antd';
import { CrownOutlined, GiftOutlined, ReloadOutlined, ExperimentOutlined, ToolOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { useTranslation } from 'react-i18next';
import { subscriptionApi } from '../../api';
import type { SubscriptionHistory as History, SubscriptionHistoryEntry } from '../../types';
import { formatNumber } from '../../utils/format';
import { tierLabel } from '../../utils/tiers';
import { EmptyState } from '../ui';

const KIND_ICON: Record<SubscriptionHistoryEntry['kind'], JSX.Element> = {
  plan: <CrownOutlined />,
  promo: <GiftOutlined />,
  manual: <ToolOutlined />,
  trial: <ExperimentOutlined />,
};

/**
 * Obuna tarixi — klub olgan barcha davrlar: sotib olingan tarif (faktura,
 * to'lov usuli), Yangi yil sovg'asi, administrator qo'shgan muddat va bepul
 * sinov. Har biri: nima, qachon, qaysi davr, necha kun, qancha summa.
 */
const SubscriptionHistory = ({ reloadKey = 0 }: { reloadKey?: number }) => {
  const { t, i18n } = useTranslation();
  const [data, setData] = useState<History | null>(null);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    setError(false);
    try {
      const res = await subscriptionApi.history();
      setData(res.data);
    } catch {
      setError(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, reloadKey]);

  const ru = i18n.language === 'ru';
  const title = (e: SubscriptionHistoryEntry) => {
    if (e.kind === 'plan') {
      const name = (ru ? e.planNameRu : e.planNameUz) ?? t('newYear.kind_plan');
      return e.tier ? `${name} · ${tierLabel(e.tier, i18n.language)}` : name;
    }
    return t(`newYear.kind_${e.kind}`);
  };

  return (
    <Card title={t('newYear.historyTitle')} className="sub-history" style={{ marginTop: 'var(--ui-space-6)' }}>
      <p className="sub-history__subtitle">{t('newYear.historySubtitle')}</p>
      {error ? (
        <EmptyState
          title={t('subscription.invoicesLoadError')}
          action={
            <Button icon={<ReloadOutlined />} onClick={() => void load()}>
              {t('subscription.retry')}
            </Button>
          }
        />
      ) : !data ? (
        <Skeleton active paragraph={{ rows: 3 }} />
      ) : data.entries.length === 0 ? (
        <EmptyState title={t('newYear.historyEmpty')} />
      ) : (
        <>
          <div className="sub-history__totals">
            <div>
              <span>{t('newYear.totalDays')}</span>
              <strong>{formatNumber(data.totals.days)}</strong>
            </div>
            <div>
              <span>{t('newYear.paidDays')}</span>
              <strong>{formatNumber(data.totals.paidDays)}</strong>
            </div>
            <div>
              <span>{t('newYear.bonusDays')}</span>
              <strong>{formatNumber(data.totals.bonusDays)}</strong>
            </div>
            <div>
              <span>{t('newYear.totalAmount')}</span>
              <strong>{formatNumber(data.totals.amount)} <small>{t('common.sum')}</small></strong>
            </div>
          </div>

          <ol className="sub-history__list">
            {data.entries.map((e) => (
              <li key={e.id} className={`sub-history__item is-${e.kind}`}>
                <span className="sub-history__icon" aria-hidden="true">{KIND_ICON[e.kind]}</span>
                <div className="sub-history__main">
                  <strong>{title(e)}</strong>
                  <span>
                    {dayjs(e.startDate).format('DD.MM.YYYY')} — {dayjs(e.endDate).format('DD.MM.YYYY')}
                  </span>
                  {(e.invoiceNumber || e.paymentMethod) && (
                    <small>
                      {e.invoiceNumber && `${t('newYear.invoice')}: ${e.invoiceNumber}`}
                      {e.invoiceNumber && e.paymentMethod && ' · '}
                      {e.paymentMethod && `${t('newYear.method')}: ${e.paymentMethod}`}
                    </small>
                  )}
                </div>
                <div className="sub-history__side">
                  <strong>+{t('newYear.daysShort', { n: e.days })}</strong>
                  <span>
                    {e.amount > 0 ? `${formatNumber(e.amount)} ${t('common.sum')}` : t('newYear.free')}
                  </span>
                </div>
              </li>
            ))}
          </ol>
        </>
      )}
    </Card>
  );
};

export default SubscriptionHistory;
