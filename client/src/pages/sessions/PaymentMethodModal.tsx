import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Button, Input, InputNumber, Modal, Segmented, Typography } from 'antd';
import {
  CheckCircleFilled,
  CreditCardOutlined,
  ExclamationCircleFilled,
  PartitionOutlined,
  SwapOutlined,
  WalletOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';
import { useTranslation } from 'react-i18next';
import { errorMessage, sessionsApi } from '../../api';
import { MoneyText } from '../../components/ui';
import { PAYMENT_METHODS } from '../../constants';
import { useCurrency } from '../../context/AppSettingsContext';
import { newActionKey } from '../../offline/pos';
import type { PaymentMethod, Session } from '../../types';
import { formatMoney, formatNumber, moneyFormatter, moneyParser } from '../../utils/format';
import {
  assignedAmount,
  balanceCard,
  collectedPayments,
  editedPayments,
  initialPaymentEdit,
  samePaymentRows,
  sumPayments,
  type MethodAmounts,
  type PaymentEditMode,
} from '../../utils/paymentEdit';
import '../../styles/payment-edit.css';

const { Text } = Typography;

const METHOD_ICONS: Record<PaymentMethod, JSX.Element> = {
  cash: <WalletOutlined />,
  card: <CreditCardOutlined />,
  transfer: <SwapOutlined />,
};

const EMPTY_AMOUNTS: MethodAmounts = { cash: null, card: null, transfer: null };

interface PaymentMethodModalProps {
  /** Yakunlangan o'yin detali (to'lov satrlari bilan); null — oyna yopiq */
  session: Session | null;
  open: boolean;
  onClose: () => void;
  /** Server qaytargan yangilangan detal */
  onSaved: (session: Session) => void;
}

/**
 * O'yinlar tarixi: yakunlangan o'yinda olingan pulning TO'LOV TURINI tuzatish —
 * naqd ↔ karta ↔ o'tkazma yoki ular orasida bo'lish. Summa o'zgarmaydi; kassir
 * chegaralari va jurnal serverda (sessions.service.ts: updatePayments).
 */
const PaymentMethodModal = ({ session, open, onClose, onSaved }: PaymentMethodModalProps) => {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const currency = useCurrency();

  const current = useMemo(() => (session ? collectedPayments(session) : []), [session]);
  const total = sumPayments(current);

  const [mode, setMode] = useState<PaymentEditMode>('cash');
  const [amounts, setAmounts] = useState<MethodAmounts>(EMPTY_AMOUNTS);
  // Aralashda karta qoldiqni oladi — kassir kartani qo'lda o'zgartirmaguncha
  const [cardTouched, setCardTouched] = useState(false);
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Har ochilishda joriy taqsimotdan boshlanadi (ochiq turganda kiritilgan qiymat o'chmaydi)
  const initializedFor = useRef<number | null>(null);
  useEffect(() => {
    if (!open || !session) {
      initializedFor.current = null;
      return;
    }
    if (initializedFor.current === session.id) return;
    initializedFor.current = session.id;
    const initial = initialPaymentEdit(current);
    setMode(initial.mode);
    setAmounts(initial.amounts);
    setCardTouched(initial.mode === 'mixed');
    setReason('');
  }, [open, session, current]);

  const changeMode = (next: PaymentEditMode) => {
    setMode(next);
    if (next !== 'mixed') return;
    if (current.length > 1) {
      // Avvalgi aralash taqsimot — kassir kiritgan summalar
      setAmounts(initialPaymentEdit(current).amounts);
      setCardTouched(true);
    } else {
      // Bitta usuldan aralashga: hammasi kartada, naqd/o'tkazma kiritilgach qoldiq kartada qoladi
      setAmounts({ cash: null, card: total, transfer: null });
      setCardTouched(false);
    }
  };

  const setAmount = (method: PaymentMethod, value: number | null) => {
    const next = { ...amounts, [method]: value };
    if (method === 'card') {
      setCardTouched(true);
      setAmounts(next);
      return;
    }
    setAmounts(cardTouched ? next : balanceCard(total, next));
  };

  const payments = editedPayments(mode, total, amounts);
  const unchanged = payments !== null && samePaymentRows(payments, current);
  const assigned = assignedAmount(amounts);
  const left = Math.round((total - assigned) * 100) / 100;
  const status = Math.abs(left) < 0.005 ? 'ok' : left > 0 ? 'left' : 'over';

  const submit = async () => {
    if (!session || !payments || unchanged) return;
    setSubmitting(true);
    try {
      const trimmed = reason.trim();
      const res = await sessionsApi.updatePayments(
        session.id,
        { payments, ...(trimmed ? { reason: trimmed } : {}) },
        newActionKey(),
      );
      if (res.message) message.success(res.message);
      onSaved(res.data.session);
    } catch (err) {
      message.error(errorMessage(err, t('common.error')));
    } finally {
      setSubmitting(false);
    }
  };

  const methodLabel = (method: PaymentMethod) => t(`payment.${method}`);

  return (
    <Modal
      open={open && !!session}
      title={
        session && (
          <span className="payment-edit-modal__title">
            <CreditCardOutlined aria-hidden />
            {t('sessions.editPaymentsTitle', { id: session.id })}
          </span>
        )
      }
      onCancel={() => {
        if (!submitting) onClose();
      }}
      maskClosable={!submitting}
      closable={!submitting}
      keyboard={!submitting}
      destroyOnHidden
      width="min(520px, calc(100vw - 24px))"
      footer={[
        <Button key="cancel" onClick={onClose} disabled={submitting}>
          {t('btn.cancel')}
        </Button>,
        <Button key="save" type="primary" loading={submitting} disabled={!payments || unchanged} onClick={submit}>
          {t('btn.save')}
        </Button>,
      ]}
    >
      {session && (
        <div className="payment-edit">
          <dl className="payment-edit__summary">
            <div>
              <dt>{t('common.table')}</dt>
              <dd>{session.table ? `${session.table.name} · №${session.table.number}` : '—'}</dd>
            </div>
            <div>
              <dt>{t('sessions.endTime')}</dt>
              <dd className="tabular-nums">
                {session.endTime ? dayjs(session.endTime).format('DD.MM.YYYY HH:mm') : '—'}
              </dd>
            </div>
            <div>
              <dt>{t('sessions.editPaymentsCurrent')}</dt>
              <dd className="tabular-nums">
                {current.map((p) => `${methodLabel(p.method)} ${formatMoney(p.amount, currency)}`).join(' + ')}
              </dd>
            </div>
            <div className="is-total">
              <dt>{t('sessions.editPaymentsCollected')}</dt>
              <dd>
                <MoneyText amount={total} currency={currency} />
              </dd>
            </div>
          </dl>

          {session.closedShiftId ? (
            <Alert type="warning" showIcon message={t('sessions.editPaymentsClosedShift', { id: session.closedShiftId })} />
          ) : null}

          <div className="payment-edit__field">
            <span className="payment-edit__label">{t('sessions.editPaymentsNew')}</span>
            <Segmented<PaymentEditMode>
              block
              value={mode}
              onChange={changeMode}
              aria-label={t('sessions.editPaymentsNew')}
              disabled={submitting}
              options={[
                ...PAYMENT_METHODS.map((method) => ({
                  value: method as PaymentEditMode,
                  label: (
                    <span className="payment-edit__option">
                      {METHOD_ICONS[method]}
                      {methodLabel(method)}
                    </span>
                  ),
                })),
                {
                  value: 'mixed' as PaymentEditMode,
                  label: (
                    <span className="payment-edit__option">
                      <PartitionOutlined />
                      {t('orders.payMixed')}
                    </span>
                  ),
                },
              ]}
            />
          </div>

          {mode === 'mixed' && (
            <div className="payment-edit__mixed">
              <Text type="secondary" className="payment-edit__hint">
                {t('sessions.editPaymentsMixedHint')}
              </Text>
              {PAYMENT_METHODS.map((method) => (
                <div key={method} className="payment-edit__row">
                  <span className="payment-edit__row-label">
                    {METHOD_ICONS[method]}
                    {methodLabel(method)}
                  </span>
                  <InputNumber<number>
                    min={0}
                    max={total}
                    value={amounts[method]}
                    onChange={(value) => setAmount(method, value ?? null)}
                    formatter={moneyFormatter}
                    parser={moneyParser as (value?: string) => number}
                    suffix={currency}
                    placeholder="0"
                    aria-label={methodLabel(method)}
                    disabled={submitting}
                  />
                </div>
              ))}
              <div className={`payment-edit__status is-${status}`} role="status" aria-live="polite">
                <span className="payment-edit__status-main">
                  {status === 'ok' ? <CheckCircleFilled aria-hidden /> : <ExclamationCircleFilled aria-hidden />}
                  {status === 'ok'
                    ? t('sessions.editPaymentsBalanced')
                    : status === 'left'
                      ? t('sessions.editPaymentsLeft', { amount: formatMoney(left, currency) })
                      : t('sessions.editPaymentsOver', { amount: formatMoney(-left, currency) })}
                </span>
                <span className="payment-edit__status-sum tabular-nums">
                  {t('sessions.editPaymentsAssigned', { assigned: formatNumber(assigned), total: formatNumber(total) })}
                </span>
              </div>
            </div>
          )}

          <div className="payment-edit__field">
            <label htmlFor="payment-edit-reason" className="payment-edit__label">
              {t('sessions.editPaymentsReason')}
            </label>
            <Input
              id="payment-edit-reason"
              value={reason}
              maxLength={255}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t('sessions.editPaymentsReasonPlaceholder')}
              disabled={submitting}
            />
          </div>

          <Text type="secondary" className="payment-edit__note">
            {t('sessions.editPaymentsNote')}
          </Text>
        </div>
      )}
    </Modal>
  );
};

export default PaymentMethodModal;
