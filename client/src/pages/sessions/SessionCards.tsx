import type { KeyboardEvent, ReactNode } from 'react';
import { Pagination, Spin } from 'antd';
import { SwapOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { useTranslation } from 'react-i18next';
import { MoneyText } from '../../components/ui';
import type { Session } from '../../types';

interface SessionCardsProps {
  sessions: Session[];
  loading: boolean;
  currency: string;
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number, pageSize: number) => void;
  onOpen: (session: Session) => void;
  /** Davomiylik: jonli o'yinda sekundlik taymer, tugaganida yakuniy vaqt */
  renderDuration: (session: Session) => ReactNode;
  renderStatus: (session: Session) => ReactNode;
  /** To'lov holati (tugagan o'yinlarda) */
  renderPay: (session: Session) => ReactNode;
  /** Qo'shimcha belgi — masalan o'yin videosi kodi */
  renderExtra?: (session: Session) => ReactNode;
  /** Stol ko'chirilgan bo'lsa (segmentlar soni) */
  transferredCount?: (session: Session) => number;
  empty: ReactNode;
}

/**
 * O'yinlar tarixi — TELEFON ko'rinishi. Keng jadval o'rniga har o'yin bitta karta:
 * yuqorida stol va holat, o'rtada mijoz va vaqt, pastda davomiylik va summa.
 * Bosilganda (yoki Enter) — o'sha chek draweri ochiladi (kompyuterdagi qator kabi).
 */
const SessionCards = ({
  sessions,
  loading,
  currency,
  page,
  pageSize,
  total,
  onPage,
  onOpen,
  renderDuration,
  renderStatus,
  renderPay,
  renderExtra,
  transferredCount,
  empty,
}: SessionCardsProps) => {
  const { t } = useTranslation();

  if (!loading && sessions.length === 0) return <>{empty}</>;

  const onKey = (event: KeyboardEvent, session: Session) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onOpen(session);
    }
  };

  return (
    <Spin spinning={loading}>
      <ul className="session-mcards" aria-label={t('sessions.title')}>
        {sessions.map((s) => {
          const start = dayjs(s.startTime);
          const end = s.endTime ? dayjs(s.endTime) : null;
          const moves = (transferredCount?.(s) ?? 0) - 1;
          const extra = renderExtra?.(s);
          return (
            <li key={s.id}>
              <div
                className="session-mcard"
                role="button"
                tabIndex={0}
                onClick={() => onOpen(s)}
                onKeyDown={(e) => onKey(e, s)}
              >
                <div className="session-mcard__top">
                  <span className="session-mcard__table">
                    {s.table?.name ?? '—'}
                    {moves > 0 && (
                      <SwapOutlined
                        className="session-mcard__moved"
                        aria-label={t('sessions.transferredTimes', { count: moves })}
                      />
                    )}
                  </span>
                  {renderStatus(s)}
                </div>
                <div className="session-mcard__meta">
                  <span>{s.customerName || t('sessions.anonymous')}</span>
                  <span aria-hidden>·</span>
                  <span className="tabular-nums">
                    {start.format('DD.MM HH:mm')}
                    {end ? ` – ${end.format(end.isSame(start, 'day') ? 'HH:mm' : 'DD.MM HH:mm')}` : ''}
                  </span>
                </div>
                <div className="session-mcard__bottom">
                  <span className="session-mcard__duration">{renderDuration(s)}</span>
                  <MoneyText amount={s.totalAmount} currency={currency} />
                </div>
                {(s.status === 'completed' || extra) && (
                  <div className="session-mcard__tags">
                    {s.status === 'completed' && renderPay(s)}
                    {extra}
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {total > pageSize && (
        <Pagination
          className="session-mcards__pager"
          simple
          current={page}
          pageSize={pageSize}
          total={total}
          onChange={onPage}
        />
      )}
    </Spin>
  );
};

export default SessionCards;
