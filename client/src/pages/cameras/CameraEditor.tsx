import { useEffect, useMemo, useState } from 'react';
import { Alert, App, Button, Drawer, Form, Input, InputNumber, Segmented, Select, Space, Switch, Typography } from 'antd';
import { ApiOutlined, MutedOutlined, SaveOutlined, SoundOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type {
  DesktopCamera,
  DesktopCameraInput,
  DesktopCamerasBridge,
  DesktopCamerasStatus,
  DesktopCameraTestResult,
} from '../../offline/desktop';
import type { BilliardTable } from '../../types';
import { audioCodecLabel, isHevc } from '../../utils/cameras';

const { Text } = Typography;

interface CameraEditorProps {
  open: boolean;
  /** null — yangi kamera */
  camera: DesktopCamera | null;
  /** Yangi kamera uchun tayyor qiymatlar (avtomatik qidiruvda topilgan qurilma) */
  preset?: { vendor: string; host: string } | null;
  vendors: DesktopCamerasStatus['vendors'];
  /** Desktop dastur kamera ovozini yoza oladi (1.5.1 dan) */
  audioSupported?: boolean;
  tables: BilliardTable[];
  hub: DesktopCamerasBridge;
  onClose: () => void;
  onSaved: (status: DesktopCamerasStatus) => void;
}

interface FormValues {
  vendor: string;
  name: string;
  host?: string;
  port?: number | null;
  channel?: number;
  stream: 'main' | 'sub';
  username?: string;
  password?: string;
  url?: string;
  tableIds: number[];
  audio: boolean;
}

const RTSP_VENDORS = new Set(['hikvision', 'dahua', 'uniview', 'reolink', 'tplink']);

/**
 * Kamera qo'shish / tahrirlash (faqat desktop dasturda). Parol faqat asosiy jarayonga
 * uzatiladi va u yerda shifrlanadi; sahifa saqlangan parolni hech qachon ko'rmaydi.
 * «Ulanishni sinash» — kameradan bitta kadr: to'g'ri kamera va to'g'ri stol ekanini ko'rish uchun.
 */
const CameraEditor = ({ open, camera, preset = null, vendors, audioSupported = false, tables, hub, onClose, onSaved }: CameraEditorProps) => {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const [form] = Form.useForm<FormValues>();
  const vendor = Form.useWatch('vendor', form) ?? 'hikvision';
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [test, setTest] = useState<DesktopCameraTestResult | null>(null);
  const [passwordCleared, setPasswordCleared] = useState(false);
  const [savedCamera, setSavedCamera] = useState<DesktopCamera | null>(camera);

  // Har ochilishda toza holat (Drawer `destroyOnClose` — forma ham boshlang'ich qiymatdan)
  useEffect(() => {
    if (!open) return;
    setTest(null);
    setPasswordCleared(false);
    setSavedCamera(camera);
  }, [open, camera]);

  const initialValues = useMemo<FormValues>(
    () =>
      camera
        ? {
            vendor: camera.vendor,
            name: camera.name,
            host: camera.host,
            port: camera.port || null,
            channel: camera.channel || 1,
            stream: camera.stream,
            username: camera.username,
            password: '',
            url: camera.url,
            tableIds: camera.tableIds,
            audio: camera.audio !== false,
          }
        : {
            vendor: preset?.vendor ?? 'hikvision',
            name: '',
            host: preset?.host ?? '',
            port: (preset && vendors.find((v) => v.id === preset.vendor)?.port) || 554,
            channel: 1,
            stream: 'sub',
            username: 'admin',
            password: '',
            url: '',
            tableIds: [],
            audio: true,
          },
    [camera, preset, vendors],
  );

  const portOf = (id: string) => vendors.find((v) => v.id === id)?.port ?? 554;

  const onValuesChange = (changed: Partial<FormValues>, all: FormValues) => {
    // Ishlab chiqaruvchi almashsa — standart port ham almashadi (foydalanuvchi o'zgartirmagan bo'lsa)
    if (changed.vendor && changed.vendor !== 'custom' && changed.vendor !== 'test') {
      const prevDefault = vendors.some((v) => v.port === all.port);
      if (!all.port || prevDefault) form.setFieldValue('port', portOf(changed.vendor));
    }
    if (changed.vendor || changed.host || changed.port || changed.channel || changed.url || changed.stream) setTest(null);
  };

  const toInput = (values: FormValues): DesktopCameraInput => ({
    id: savedCamera?.id ?? null,
    name: values.name?.trim() ?? '',
    vendor: values.vendor,
    host: values.host?.trim() ?? '',
    port: values.port ?? null,
    channel: values.channel ?? 1,
    stream: values.stream ?? 'sub',
    username: values.username?.trim() ?? '',
    url: values.url?.trim() ?? '',
    tableIds: values.tableIds ?? [],
    // Eski desktop dastur ovozni bilmaydi — maydon yuborilmaydi
    ...(audioSupported ? { audio: values.audio !== false } : {}),
  });

  /** Bo'sh parol: saqlangan bo'lsa — o'zgartirmaslik (null), bo'lmasa — parolsiz kamera */
  const passwordFor = (values: FormValues): string | null =>
    values.password ? values.password : savedCamera?.hasPassword ? null : '';

  const runTest = async () => {
    let values: FormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    setTesting(true);
    setTest(null);
    try {
      const input = toInput(values);
      // Sinov: yozilgan parol bo'lsa — o'sha; bo'lmasa saqlangani (faqat manzil o'zgarmagan bo'lsa)
      setTest(await hub.test(input, values.password ? values.password : savedCamera?.hasPassword ? null : ''));
    } catch (err) {
      setTest({ ok: false, error: err instanceof Error ? err.message : String(err), jpeg: null, codec: null, width: null, height: null });
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    let values: FormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    setSaving(true);
    try {
      const res = await hub.save(toInput(values), passwordFor(values));
      setSavedCamera(res.camera);
      onSaved(res.status);
      if (res.passwordCleared) {
        setPasswordCleared(true);
        return;
      }
      message.success(t('cameras.saved'));
      onClose();
    } catch (err) {
      message.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const rtsp = RTSP_VENDORS.has(vendor);
  const required = [{ required: true, message: t('cameras.required') }];

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width="min(520px, 100vw)"
      destroyOnClose
      title={camera ? t('cameras.editorEdit') : t('cameras.editorAdd')}
      footer={
        <Space style={{ width: '100%', justifyContent: 'space-between' }} wrap>
          <Button icon={<ApiOutlined />} loading={testing} onClick={() => void runTest()}>
            {t('cameras.testBtn')}
          </Button>
          <Button type="primary" icon={<SaveOutlined />} loading={saving} onClick={() => void save()}>
            {t('cameras.save')}
          </Button>
        </Space>
      }
    >
      <Form
        form={form}
        layout="vertical"
        requiredMark={false}
        initialValues={initialValues}
        onValuesChange={onValuesChange}
        className="cam-editor"
      >
        <Form.Item name="vendor" label={t('cameras.vendor')} rules={required}>
          <Select options={vendors.map((v) => ({ value: v.id, label: v.label }))} />
        </Form.Item>
        {vendor === 'hikvision' && <Alert type="info" showIcon message={t('cameras.hikvisionTip')} className="cam-editor__tip" />}
        {vendor === 'test' && <Alert type="info" showIcon message={t('cameras.testVendorHint')} className="cam-editor__tip" />}

        <Form.Item name="name" label={t('cameras.name')} rules={required}>
          <Input maxLength={60} placeholder={t('cameras.namePlaceholder')} />
        </Form.Item>

        {rtsp && (
          <div className="cam-editor__grid">
            <Form.Item name="host" label={t('cameras.host')} rules={required} className="cam-editor__host">
              <Input maxLength={253} placeholder="192.168.1.64" inputMode="decimal" autoComplete="off" />
            </Form.Item>
            <Form.Item name="port" label={t('cameras.port')}>
              <InputNumber min={1} max={65535} style={{ width: '100%' }} />
            </Form.Item>
          </div>
        )}

        {vendor === 'custom' && (
          <Form.Item name="url" label={t('cameras.url')} rules={required} extra={t('cameras.urlHint')}>
            <Input maxLength={500} placeholder="rtsp://192.168.1.64:554/stream1" autoComplete="off" />
          </Form.Item>
        )}

        {rtsp && (
          <>
            <Form.Item name="channel" label={t('cameras.channel')} extra={t('cameras.channelHint')}>
              <InputNumber min={1} max={64} style={{ width: 120 }} />
            </Form.Item>
            <Form.Item name="stream" label={t('cameras.stream')} extra={t('cameras.streamHint')}>
              <Segmented
                options={[
                  { value: 'sub', label: t('cameras.streamSub') },
                  { value: 'main', label: t('cameras.streamMain') },
                ]}
              />
            </Form.Item>
          </>
        )}

        {vendor !== 'test' && (
          <div className="cam-editor__grid">
            <Form.Item name="username" label={t('cameras.username')}>
              <Input maxLength={64} autoComplete="off" />
            </Form.Item>
            <Form.Item name="password" label={t('cameras.password')}>
              <Input.Password
                maxLength={128}
                autoComplete="new-password"
                placeholder={savedCamera?.hasPassword ? t('cameras.passwordSaved') : undefined}
              />
            </Form.Item>
          </div>
        )}
        {passwordCleared && <Alert type="warning" showIcon message={t('cameras.passwordCleared')} className="cam-editor__tip" />}

        <Form.Item name="tableIds" label={t('cameras.tables')} extra={t('cameras.tablesHint')}>
          <Select
            mode="multiple"
            allowClear
            optionFilterProp="label"
            options={tables.map((table) => ({ value: table.id, label: table.name }))}
          />
        </Form.Item>

        {audioSupported && (
          <Form.Item name="audio" label={t('cameras.audioField')} valuePropName="checked" extra={t('cameras.audioHint')}>
            <Switch checkedChildren={<SoundOutlined />} unCheckedChildren={<MutedOutlined />} aria-label={t('cameras.audioField')} />
          </Form.Item>
        )}
      </Form>

      {test && (
        <div className="cam-test" role="status">
          {test.ok ? (
            <>
              <Alert
                type="success"
                showIcon
                message={t('cameras.testOk')}
                description={
                  [
                    test.width && test.height ? `${test.width}×${test.height}${test.codec ? ` · ${test.codec.toUpperCase()}` : ''}` : null,
                    // Ovoz (1.5.1 dan): kamera oqimida bormi — «Video&Audio» yoqilganini shu yerda ko'rish mumkin
                    test.audio !== undefined
                      ? test.audio
                        ? t('cameras.testAudio', { codec: audioCodecLabel(test.audio) })
                        : t('cameras.testNoAudio')
                      : null,
                  ]
                    .filter(Boolean)
                    .join(' · ') || undefined
                }
              />
              {test.audio === null && audioSupported && <Alert type="info" showIcon message={t('cameras.audio_noneHint')} />}
              {test.jpeg && <img className="cam-test__frame" src={`data:image/jpeg;base64,${test.jpeg}`} alt={t('cameras.testOk')} />}
              {isHevc(test.codec) && <Alert type="warning" showIcon message={t('cameras.hevcWarn')} />}
            </>
          ) : (
            <Alert type="error" showIcon message={t('cameras.testFail')} description={test.error ?? undefined} />
          )}
        </div>
      )}
      {!test && (
        <Text type="secondary" className="cam-editor__hint">
          {t('cameras.securityText')}
        </Text>
      )}
    </Drawer>
  );
};

export default CameraEditor;
