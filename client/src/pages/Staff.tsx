import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  App,
  Button,
  Card,
  Col,
  Form,
  Input,
  Modal,
  Popconfirm,
  Row,
  Select,
  Skeleton,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
  Tooltip,
} from 'antd';
import {
  CrownOutlined,
  DollarOutlined,
  EditOutlined,
  PlusOutlined,
  ReloadOutlined,
  TeamOutlined,
  UserDeleteOutlined,
  UserOutlined,
} from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import dayjs from 'dayjs';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { apiErrorMessage, errorMessage, staffApi, subscriptionApi } from '../api';
import {
  EmptyState,
  PageHeader,
  PageTransition,
  StatCard,
  StatusTag,
} from '../components/ui';
import { ROLE_COLORS, ROLE_TAG_COLORS } from '../constants';
import { useAuth } from '../context/AuthContext';
import { TOKENS } from '../theme/tokens';
import type { User, UserRole } from '../types';
import { canPurchaseInApp } from '../utils/appShell';
import { isFormValidationError } from '../utils/formErrors';
import { useEntitlements, useTiersConfig } from '../hooks/useEntitlements';
import { minTierFor, tierName } from '../utils/tiers';

const { Text } = Typography;

/** Klub ichida tayinlanadigan rollar (superadmin bunga kirmaydi) */
const STAFF_ROLES: UserRole[] = ['admin', 'kassir', 'operator'];

interface CreateFormValues {
  name: string;
  username: string;
  password: string;
  role: UserRole;
}

interface EditFormValues {
  name: string;
  role: UserRole;
  isActive: boolean;
  password?: string;
}

const emptyCounts = (): Record<UserRole, number> => ({
  superadmin: 0,
  admin: 0,
  kassir: 0,
  operator: 0,
});

const Staff = () => {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  // Google Play ilovasida obuna sotilmaydi — "tarifni oshirish" undovi yo'q
  const purchasesInApp = canPurchaseInApp();
  const { message } = App.useApp();
  const { user: currentUser } = useAuth();

  const [staff, setStaff] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<UserRole | undefined>(undefined);

  const [roleCounts, setRoleCounts] = useState<Record<UserRole, number>>(emptyCounts);
  const [staffTotal, setStaffTotal] = useState(0);
  // Tarif: xodim qo'shish imkoniyati va faol hisoblar soni EGASI BILAN (server ham tekshiradi)
  const { can, limit } = useEntitlements();
  const canAddStaff = can('staff');
  const staffLimit = limit('staff');
  const tiersConfig = useTiersConfig();
  const staffTier = tiersConfig ? minTierFor(tiersConfig, 'staff') : null;
  const staffTierName = tiersConfig && staffTier ? tierName(tiersConfig[staffTier], i18n.language) : 'VIP';
  const [activeAccounts, setActiveAccounts] = useState<number | null>(null);
  useEffect(() => {
    if (staffLimit === null) return;
    subscriptionApi
      .status()
      .then((res) => setActiveAccounts(res.data?.usage?.staff ?? null))
      .catch(() => setActiveAccounts(null));
  }, [staffLimit, staffTotal]);
  const atStaffLimit = staffLimit !== null && activeAccounts !== null && activeAccounts >= staffLimit;
  const addBlocked = !canAddStaff || atStaffLimit;
  const [statsLoading, setStatsLoading] = useState(true);

  const [createOpen, setCreateOpen] = useState(false);
  const [createForm] = Form.useForm<CreateFormValues>();
  const [creating, setCreating] = useState(false);

  const [editingStaff, setEditingStaff] = useState<User | null>(null);
  const [editForm] = Form.useForm<EditFormValues>();
  const [saving, setSaving] = useState(false);

  // `t` yuklash callbacklarining bog'liqligi EMAS: til almashganda ro'yxat
  // qayta so'ralib ketmasin (xabar chaqirilgan paytda ref orqali o'qiladi)
  const tRef = useRef(t);
  tRef.current = t;

  const fetchStaff = useCallback(async () => {
    setLoading(true);
    try {
      const res = await staffApi.list({
        page,
        limit: pageSize,
        search: search || undefined,
        role: roleFilter,
      });
      setStaff(res.data);
      setTotal(res.pagination?.total ?? res.data.length);
    } catch (err) {
      message.error(errorMessage(err, tRef.current('common.error')));
    } finally {
      setLoading(false);
      setLoaded(true);
    }
  }, [page, pageSize, search, roleFilter, message]);

  /**
   * Rol bo'yicha to'liq sonlar. Server limitni 100 ga qisqartiradi, shuning
   * uchun sanoq sahifa kesimidan emas — har bir rol uchun alohida
   * pagination.total dan olinadi (limit=1, ya'ni faqat metama'lumot).
   */
  const fetchStats = useCallback(async () => {
    setStatsLoading(true);
    try {
      const [all, ...perRole] = await Promise.all([
        staffApi.list({ page: 1, limit: 1 }),
        ...STAFF_ROLES.map((role) => staffApi.list({ page: 1, limit: 1, role })),
      ]);
      const counts = emptyCounts();
      STAFF_ROLES.forEach((role, index) => {
        counts[role] = perRole[index].pagination?.total ?? 0;
      });
      setRoleCounts(counts);
      setStaffTotal(all.pagination?.total ?? all.data.length);
    } catch {
      // Ikkilamchi vidjet — asosiy jadval xatosi allaqachon ko'rsatiladi
    } finally {
      setStatsLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchStaff();
  }, [fetchStaff]);

  useEffect(() => {
    void fetchStats();
  }, [fetchStats]);

  const refetchAll = () => {
    void fetchStaff();
    void fetchStats();
  };

  // ---------- Yaratish ----------
  const handleCreate = async () => {
    try {
      // Validatsiya try ICHIDA — rad javob "unhandled rejection" bo'lib qolmasin
      const values = await createForm.validateFields();
      setCreating(true);
      const res = await staffApi.create(values);
      message.success(res.message);
      setCreateOpen(false);
      createForm.resetFields();
      refetchAll();
    } catch (err) {
      // Forma xatolari maydon ostida ko'rinadi — toast shart emas
      if (!isFormValidationError(err)) message.error(apiErrorMessage(err, t));
    } finally {
      setCreating(false);
    }
  };

  // ---------- Tahrirlash ----------
  const openEdit = (record: User) => {
    editForm.setFieldsValue({
      name: record.name,
      role: record.role,
      isActive: record.isActive,
      password: '',
    });
    setEditingStaff(record);
  };

  const handleEdit = async () => {
    if (!editingStaff) return;
    try {
      const values = await editForm.validateFields();
      const body: { name: string; role: UserRole; isActive: boolean; password?: string } = {
        name: values.name,
        role: values.role,
        isActive: values.isActive,
      };
      if (values.password) body.password = values.password;
      setSaving(true);
      const res = await staffApi.update(editingStaff.id, body);
      message.success(res.message);
      setEditingStaff(null);
      refetchAll();
    } catch (err) {
      if (!isFormValidationError(err)) message.error(apiErrorMessage(err, t));
    } finally {
      setSaving(false);
    }
  };

  // ---------- Faolsizlantirish (soft-delete) ----------
  const handleDeactivate = async (record: User) => {
    try {
      const res = await staffApi.remove(record.id);
      message.success(res.message);
      refetchAll();
    } catch (err) {
      message.error(apiErrorMessage(err, t));
    }
  };

  const roleSelectOptions = [
    { value: 'admin', label: t('staff.roleAdmin') },
    { value: 'kassir', label: t('staff.roleKassir') },
    { value: 'operator', label: t('staff.roleOperator') },
  ];

  const isSelf = !!editingStaff && editingStaff.id === currentUser?.id;

  const columns: ColumnsType<User> = [
    {
      title: t('staff.fullName'),
      dataIndex: 'name',
      width: 220,
      render: (name: string, record) => (
        <Space size={8}>
          <Text strong>{name}</Text>
          {record.id === currentUser?.id && (
            <StatusTag status="success" label={t('staff.you')} />
          )}
        </Space>
      ),
    },
    {
      title: t('staff.username'),
      dataIndex: 'username',
      width: 160,
      render: (username: string) => <Text code>{username}</Text>,
    },
    {
      title: t('staff.role'),
      dataIndex: 'role',
      width: 130,
      render: (role: UserRole) => (
        <Tag color={ROLE_TAG_COLORS[role]}>{t(`role.${role}`)}</Tag>
      ),
    },
    {
      title: t('staff.status'),
      dataIndex: 'isActive',
      width: 120,
      render: (isActive: boolean) =>
        isActive ? (
          <StatusTag status="success" label={t('status.active')} />
        ) : (
          <StatusTag status="cancelled" label={t('staff.inactive')} />
        ),
    },
    {
      title: t('staff.lastLogin'),
      dataIndex: 'lastLogin',
      width: 160,
      render: (lastLogin: string | null) =>
        lastLogin ? dayjs(lastLogin).format('DD.MM.YYYY HH:mm') : '—',
    },
    {
      title: t('staff.createdAt'),
      dataIndex: 'createdAt',
      width: 160,
      render: (createdAt: string) => dayjs(createdAt).format('DD.MM.YYYY HH:mm'),
    },
    {
      title: t('common.actions'),
      key: 'actions',
      width: 260,
      render: (_, record) => (
        <Space wrap size={4}>
          <Button size="small" icon={<EditOutlined />} onClick={() => openEdit(record)}>
            {t('btn.edit')}
          </Button>
          {record.isActive && record.id !== currentUser?.id && (
            <Popconfirm
              title={t('staff.deactivateConfirm')}
              description={t('staff.deactivateDesc')}
              okText={t('common.yes')}
              cancelText={t('common.no')}
              okButtonProps={{ danger: true }}
              onConfirm={() => void handleDeactivate(record)}
            >
              <Button size="small" danger icon={<UserDeleteOutlined />}>
                {t('staff.deactivate')}
              </Button>
            </Popconfirm>
          )}
        </Space>
      ),
    },
  ];

  return (
    <PageTransition>
      <PageHeader
        icon={<TeamOutlined />}
        title={t('staff.title')}
        subtitle={t('staff.subtitle')}
        extra={
          <>
            <Button icon={<ReloadOutlined />} onClick={refetchAll} />
            <Tooltip
              title={
                !canAddStaff
                  ? t('tiers.staffLocked', { tier: staffTierName })
                  : staffLimit !== null && activeAccounts !== null
                    ? `${t('tiers.limitReachedTitle', { label: t('tiers.limit_staff'), used: activeAccounts, max: staffLimit })}${atStaffLimit ? ` · ${t(purchasesInApp ? 'tiers.limitReachedHint' : 'tiers.limitReachedHintStore')}` : ''}`
                    : undefined
              }
            >
              <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreateOpen(true)} disabled={addBlocked}>
                {t('staff.addStaff')}
              </Button>
            </Tooltip>
          </>
        }
        stats={
          <Row gutter={[16, 16]}>
            <Col xs={12} md={6}>
              <StatCard
                label={t('staff.totalStaff')}
                value={staffTotal}
                icon={<TeamOutlined />}
                accent={TOKENS.color.emerald.bright}
                loading={statsLoading}
              />
            </Col>
            <Col xs={12} md={6}>
              <StatCard
                label={t('staff.admins')}
                value={roleCounts.admin}
                icon={<CrownOutlined />}
                accent={ROLE_COLORS.admin}
                loading={statsLoading}
              />
            </Col>
            <Col xs={12} md={6}>
              <StatCard
                label={t('staff.kassirs')}
                value={roleCounts.kassir}
                icon={<DollarOutlined />}
                accent={ROLE_COLORS.kassir}
                loading={statsLoading}
              />
            </Col>
            <Col xs={12} md={6}>
              <StatCard
                label={t('staff.operators')}
                value={roleCounts.operator}
                icon={<UserOutlined />}
                accent={ROLE_COLORS.operator}
                loading={statsLoading}
              />
            </Col>
          </Row>
        }
      />

      {/* Tarifda xodim qo'shish yo'q — sababi va yo'li (borlarini boshqarish ochiq) */}
      {!canAddStaff && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: TOKENS.spacing.md }}
          message={t('tiers.staffLocked', { tier: staffTierName })}
          description={t('tiers.staffLockedHint')}
          action={
            purchasesInApp ? (
              <Button size="small" type="primary" onClick={() => navigate('/subscription')}>
                {t('tiers.lockedCta')}
              </Button>
            ) : undefined
          }
        />
      )}

      {!loaded ? (
        <Card>
          <Skeleton active paragraph={{ rows: 6 }} />
        </Card>
      ) : (
        <Card>
          <Space wrap style={{ marginBottom: 16 }}>
            <Input.Search
              allowClear
              placeholder={t('staff.searchPlaceholder')}
              style={{ width: 260 }}
              onSearch={(value) => {
                setSearch(value.trim());
                setPage(1);
              }}
            />
            <Select<UserRole>
              allowClear
              placeholder={t('staff.filterRole')}
              style={{ width: 180 }}
              value={roleFilter}
              onChange={(value) => {
                setRoleFilter(value);
                setPage(1);
              }}
              options={STAFF_ROLES.map((role) => ({ value: role, label: t(`role.${role}`) }))}
            />
          </Space>
          <Table
            rowKey="id"
            size="middle"
            sticky
            columns={columns}
            dataSource={staff}
            loading={loading}
            scroll={{ x: 1240 }}
            locale={{
              emptyText: (
                <EmptyState
                  icon={<TeamOutlined />}
                  title={t('staff.emptyTitle')}
                  hint={t('staff.emptyHint')}
                  action={
                    <Button
                      type="primary"
                      icon={<PlusOutlined />}
                      onClick={() => setCreateOpen(true)}
                      disabled={addBlocked}
                    >
                      {t('staff.addStaff')}
                    </Button>
                  }
                />
              ),
            }}
            pagination={{
              current: page,
              pageSize,
              total,
              showSizeChanger: true,
              position: ['bottomRight'],
              onChange: (p, ps) => {
                setPage(ps !== pageSize ? 1 : p);
                setPageSize(ps);
              },
            }}
          />
        </Card>
      )}

      {/* Yangi xodim */}
      <Modal
        title={t('staff.createTitle')}
        open={createOpen}
        onCancel={() => setCreateOpen(false)}
        onOk={() => void handleCreate()}
        confirmLoading={creating}
        okText={t('btn.add')}
        cancelText={t('btn.cancel')}
        destroyOnHidden
      >
        <Form form={createForm} layout="vertical">
          <Form.Item
            name="name"
            label={t('staff.fullName')}
            rules={[{ required: true, message: t('staff.nameRequired') }]}
          >
            <Input maxLength={100} />
          </Form.Item>
          <Form.Item
            name="username"
            label={t('staff.username')}
            rules={[
              { required: true, min: 3, message: t('staff.usernameRequired') },
              { pattern: /^[a-zA-Z0-9_.-]+$/, message: t('staff.usernamePattern') },
            ]}
          >
            <Input maxLength={50} autoComplete="off" />
          </Form.Item>
          <Form.Item
            name="password"
            label={t('staff.password')}
            rules={[{ required: true, min: 8, message: t('staff.passwordRequired') }]}
          >
            <Input.Password maxLength={100} autoComplete="new-password" />
          </Form.Item>
          <Form.Item
            name="role"
            label={t('staff.role')}
            rules={[{ required: true, message: t('staff.roleRequired') }]}
          >
            <Select options={roleSelectOptions} />
          </Form.Item>
        </Form>
      </Modal>

      {/* Tahrirlash */}
      <Modal
        title={`${t('staff.editTitle')} — ${editingStaff?.name ?? ''}`}
        open={!!editingStaff}
        onCancel={() => setEditingStaff(null)}
        onOk={() => void handleEdit()}
        confirmLoading={saving}
        okText={t('btn.save')}
        cancelText={t('btn.cancel')}
      >
        {isSelf && (
          <Alert
            type="info"
            showIcon
            message={t('staff.selfEditHint')}
            style={{ marginBottom: 12 }}
          />
        )}
        <Form form={editForm} layout="vertical">
          <Form.Item
            name="name"
            label={t('staff.fullName')}
            rules={[{ required: true, message: t('staff.nameRequired') }]}
          >
            <Input maxLength={100} />
          </Form.Item>
          <Form.Item
            name="role"
            label={t('staff.role')}
            rules={[{ required: true, message: t('staff.roleRequired') }]}
          >
            <Select options={roleSelectOptions} disabled={isSelf} />
          </Form.Item>
          <Form.Item name="isActive" label={t('staff.status')} valuePropName="checked">
            <Switch
              disabled={isSelf}
              checkedChildren={t('status.active')}
              unCheckedChildren={t('staff.inactive')}
            />
          </Form.Item>
          <Form.Item
            name="password"
            label={t('staff.newPassword')}
            extra={t('staff.passwordHint')}
            rules={[{ min: 8, message: t('staff.passwordMin') }]}
          >
            <Input.Password maxLength={100} autoComplete="new-password" />
          </Form.Item>
        </Form>
      </Modal>
    </PageTransition>
  );
};

export default Staff;
