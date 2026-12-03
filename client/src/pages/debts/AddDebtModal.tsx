import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Button, Col, DatePicker, Form, Input, InputNumber, Modal, Row, Select } from 'antd';
import type { InputRef } from 'antd';
import { BookOutlined, CheckCircleFilled } from '@ant-design/icons';
import dayjs from 'dayjs';
import { useTranslation } from 'react-i18next';
import { apiErrorMessage, debtsApi } from '../../api';
import { useCurrency } from '../../context/AppSettingsContext';
import { useEntitlements } from '../../hooks/useEntitlements';
import { customerLabel, customerMatches, loadCustomerDirectory } from '../../offline/customer-directory';
import { newActionKey } from '../../offline/pos';
import type { Customer, Debt } from '../../types';
import { formatMoney, moneyFormatter, moneyParser } from '../../utils/format';
import { isFormValidationError } from '../../utils/formErrors';
import {
  DEBT_PHONE_PATTERN,
  buildManualDebtPayload,
  isDebtDuplicate,
  isDisabledDebtDate,
  type ManualDebtFormValues,
} from '../../utils/manualDebt';
import '../../styles/debt-add.css';

/** Pul ustunlari numeric(14,2) — server DTO bilan bir xil chegara */
const MAX_MONEY = 999_999_999_999;

type SaveMode = 'close' | 'more';

interface AddDebtModalProps {
  open: boolean;
  onClose: () => void;
  /** Har saqlangan qarzdan keyin (ro'yxat yangilanadi) */
  onCreated: (debt: Debt) => void;
}

/**
 * QARZ QO'SHISH — eski (qog'oz) daftardagi qarzlarni tizimga ko'chirish.
 *
 * Daftarni ko'chirish — ketma-ket ko'p yozuv: "Saqlash va yana qo'shish" (yoki summa
 * maydonida Enter) formani tozalab, sanani saqlab qoladi; oyna nechta qarz kiritilganini
 * ko'rsatib turadi. Bir qator ikki marta kiritilsa, server "ehtimol takror" deydi —
 * xodim tasdiqlasagina yoziladi. Faqat onlayn (Qarzlar sahifasi tugmani o'chirib qo'yadi).
 */
const AddDebtModal = ({ open, onClose, onCreated }: AddDebtModalProps) => {
  const { t } = useTranslation();
  const { message, modal } = App.useApp();
  const currency = useCurrency();
  const { can } = useEntitlements();
  const canCustomers = can('customers');
  const [form] = Form.useForm<ManualDebtFormValues>();
  const nameRef = useRef<InputRef>(null);

  const [customers, setCustomers] = useState<Customer[] | null>(null);
  const [customersLoading, setCustomersLoading] = useState(false);
  /** Ro'yxatdan tanlangan mijoz — ism va telefon uning yozuvidan */
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [saving, setSaving] = useState<SaveMode | null>(null);
  const [added, setAdded] = useState({ count: 0, amount: 0 });

  // Har ochilishda toza forma (sana — bugun) va yangi mijozlar ro'yxati
  useEffect(() => {
    if (!open) return;
    form.resetFields();
    form.setFieldsValue({ incurredOn: dayjs() });
    setCustomer(null);
    setCustomers(null);
    setAdded({ count: 0, amount: 0 });
  }, [open, form]);

  // «Mijozlar» bo'limi tarifda bo'lsa — qarzni mijoz profiliga bog'lash uchun ro'yxat
  useEffect(() => {
    if (!open || !canCustomers || customers !== null) return;
    let alive = true;
    setCustomersLoading(true);
    loadCustomerDirectory()
      .then((directory) => {
        if (alive) setCustomers(directory.customers);
      })
      .catch(() => {
        // Ro'yxat yuklanmadi — ism va telefon bilan kiritish baribir ishlaydi
        if (alive) setCustomers([]);
      })
      .finally(() => {
        if (alive) setCustomersLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [open, canCustomers, customers]);

  const customerById = useMemo(() => new Map((customers ?? []).map((c) => [c.id, c])), [customers]);

  const pickCustomer = (id?: number) => {
    const next = id === undefined ? null : (customerById.get(id) ?? null);
    setCustomer(next);
    form.setFieldsValue({ customerName: next?.name, customerPhone: next?.phone ?? undefined });
    if (next) void form.validateFields(['customerName', 'customerPhone']).catch(() => undefined);
  };

  const save = async (mode: SaveMode, allowDuplicate = false): Promise<void> => {
    let values: ManualDebtFormValues;
    try {
      values = await form.validateFields();
    } catch (err) {
      // Forma xatolari maydon ostida ko'rinadi — toast shart emas
      if (!isFormValidationError(err)) message.error(apiErrorMessage(err, t));
      return;
    }
    setSaving(mode);
    try {
      const payload = buildManualDebtPayload(values, customer?.id ?? null);
      const res = await debtsApi.create(allowDuplicate ? { ...payload, allowDuplicate: true } : payload, newActionKey());
      if (res.message) message.success(res.message);
      setAdded((prev) => ({ count: prev.count + 1, amount: prev.amount + Number(res.data.totalDebt) }));
      onCreated(res.data);
      if (mode === 'close') {
        onClose();
        return;
      }
      // Keyingi yozuv: sana saqlanadi — daftarning bir sahifasi odatda bir kunga tegishli
      const incurredOn = form.getFieldValue('incurredOn');
      form.resetFields();
      form.setFieldsValue({ incurredOn });
      setCustomer(null);
      window.setTimeout(() => nameRef.current?.focus(), 0);
    } catch (err) {
      if (isDebtDuplicate(err) && !allowDuplicate) {
        modal.confirm({
          title: t('debts.addDuplicateTitle'),
          content: `${apiErrorMessage(err, t)}. ${t('debts.addDuplicateHint')}`,
          okText: t('debts.addDuplicateConfirm'),
          cancelText: t('btn.cancel'),
          onOk: () => save(mode, true),
        });
        return;
      }
      message.error(apiErrorMessage(err, t));
    } finally {
      setSaving(null);
    }
  };

  return (
    <Modal
      open={open}
      title={
        <span className="debt-add__title">
          <BookOutlined aria-hidden />
          {t('debts.addTitle')}
        </span>
      }
      onCancel={() => {
        if (!saving) onClose();
      }}
      maskClosable={!saving}
      closable={!saving}
      keyboard={!saving}
      destroyOnHidden
      width="min(600px, calc(100vw - 24px))"
      footer={
        <div className="debt-add__footer">
          {added.count > 0 ? (
            <span className="debt-add__added" role="status">
              <CheckCircleFilled aria-hidden />
              {t('debts.addAddedCount', { count: added.count, amount: formatMoney(added.amount, currency) })}
            </span>
          ) : (
            <span />
          )}
          <div className="debt-add__buttons">
            <Button onClick={onClose} disabled={!!saving}>
              {added.count > 0 ? t('btn.close') : t('btn.cancel')}
            </Button>
            <Button onClick={() => void save('more')} loading={saving === 'more'} disabled={saving === 'close'}>
              {t('debts.addSaveMore')}
            </Button>
            <Button type="primary" onClick={() => void save('close')} loading={saving === 'close'} disabled={saving === 'more'}>
              {t('btn.save')}
            </Button>
          </div>
        </div>
      }
    >
      <Alert type="info" showIcon className="debt-add__intro" message={t('debts.addIntro')} />
      {/* name — maydon id lari (manualDebt_amount ...) sahifadagi to'lov formasi bilan to'qnashmasin */}
      <Form form={form} name="manualDebt" layout="vertical" requiredMark={false} className="debt-add__form">
        {canCustomers && (
          <Form.Item label={t('debts.addCustomerPick')} htmlFor="debt-add-customer">
            <Select<number>
              id="debt-add-customer"
              showSearch
              allowClear
              value={customer?.id}
              loading={customersLoading}
              placeholder={t('debts.addCustomerPickPlaceholder')}
              options={(customers ?? []).map((c) => ({ value: c.id, label: customerLabel(c) }))}
              filterOption={(input, option) => {
                const found = option ? customerById.get(Number(option.value)) : undefined;
                return found ? customerMatches(found, input) : false;
              }}
              onChange={(id?: number) => pickCustomer(id)}
              notFoundContent={customersLoading ? null : t('debts.addCustomerPickEmpty')}
              disabled={!!saving}
            />
          </Form.Item>
        )}
        <Row gutter={12}>
          <Col xs={24} sm={14}>
            <Form.Item
              name="customerName"
              label={t('debts.addCustomerName')}
              rules={[{ required: true, whitespace: true, message: t('debts.addCustomerNameRequired') }]}
            >
              <Input ref={nameRef} maxLength={100} autoComplete="off" disabled={!!customer || !!saving} />
            </Form.Item>
          </Col>
          <Col xs={24} sm={10}>
            <Form.Item
              name="customerPhone"
              label={t('debts.addPhone')}
              rules={[{ pattern: DEBT_PHONE_PATTERN, message: t('debts.addPhoneInvalid') }]}
            >
              <Input
                maxLength={20}
                placeholder="+998"
                inputMode="tel"
                autoComplete="off"
                disabled={!!customer || !!saving}
              />
            </Form.Item>
          </Col>
        </Row>
        <Row gutter={12}>
          <Col xs={24} sm={14}>
            <Form.Item
              name="amount"
              label={t('debts.addAmount')}
              rules={[
                { required: true, message: t('debts.addAmountRequired') },
                { type: 'number', min: 1, max: MAX_MONEY, message: t('debts.addAmountRequired') },
              ]}
            >
              <InputNumber<number>
                min={1}
                max={MAX_MONEY}
                step={1000}
                formatter={moneyFormatter}
                parser={moneyParser as (value?: string) => number}
                suffix={currency}
                disabled={!!saving}
                // Daftarni ketma-ket ko'chirish: Enter — saqlab, keyingi yozuvga
                onPressEnter={() => void save('more')}
              />
            </Form.Item>
          </Col>
          <Col xs={24} sm={10}>
            <Form.Item
              name="incurredOn"
              label={t('debts.addDate')}
              rules={[{ required: true, message: t('debts.addDateRequired') }]}
            >
              <DatePicker
                format="DD.MM.YYYY"
                allowClear={false}
                disabledDate={(date) => isDisabledDebtDate(date)}
                disabled={!!saving}
              />
            </Form.Item>
          </Col>
        </Row>
        <Form.Item name="description" label={t('debts.addNote')}>
          <Input.TextArea
            rows={2}
            maxLength={500}
            showCount
            placeholder={t('debts.addNotePlaceholder')}
            disabled={!!saving}
          />
        </Form.Item>
      </Form>
    </Modal>
  );
};

export default AddDebtModal;
