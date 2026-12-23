import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert, App, Button, Card, Checkbox, Collapse, Form, Input, Result, Segmented, Select, Space, Spin, Steps, Tag, Tooltip, Typography } from 'antd';
import {
  ApartmentOutlined,
  ArrowLeftOutlined,
  ArrowRightOutlined,
  BookOutlined,
  CheckCircleFilled,
  CheckOutlined,
  CloseCircleFilled,
  CloseOutlined,
  DesktopOutlined,
  EditOutlined,
  HddOutlined,
  LoadingOutlined,
  LockOutlined,
  LoginOutlined,
  OrderedListOutlined,
  PictureOutlined,
  PlusOutlined,
  ReloadOutlined,
  ThunderboltOutlined,
  VideoCameraOutlined,
  WarningFilled,
  WifiOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { BilliardTable } from '../../types';
import type {
  DesktopCamerasStatus,
  DesktopDiscoveredDevice,
  DesktopInspectResult,
  DesktopRtspCheck,
  DesktopScanResult,
} from '../../offline/desktop';
import {
  assignInOrder,
  buildRows,
  defaultSelection,
  duplicateTables,
  inspectErrorKey,
  isConnectable,
  isIPv4,
  isRecorder,
  manualDevice,
  streamLabel,
  suggestIp,
  toAddItems,
  type CameraSetupHub,
  type SetupRow,
} from '../../utils/cameraSetup';
import { audioCodecLabel, isHevc } from '../../utils/cameras';

const { Text, Title, Paragraph } = Typography;

type Phase = 'scan' | 'login' | 'assign' | 'done';
const PHASES: Phase[] = ['scan', 'login', 'assign', 'done'];
/** Bir vaqtda olinadigan suratlar (NVR ni ortiqcha yuklamaslik uchun) */
const PREVIEW_PARALLEL = 2;
const VENDOR_NAMES: Record<string, string> = {
  hikvision: 'Hikvision',
  dahua: 'Dahua',
  uniview: 'Uniview',
  reolink: 'Reolink',
  tplink: 'TP-Link',
};

type PreviewState = { status: 'loading' } | { status: 'ok'; jpeg: string } | { status: 'error'; error: string | null };
type RtspState = { status: 'checking' } | { status: 'done'; result: DesktopRtspCheck };

const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

interface CameraWizardProps {
  hub: CameraSetupHub;
  tables: BilliardTable[];
  ffmpegOk: boolean;
  /** Ochilishi bilan qidirishni boshlash (birinchi kirish) */
  autoStart?: boolean;
  onSaved: (status: DesktopCamerasStatus) => void;
  onClose: () => void;
  /** Hikvision bo'lmagan qurilma — oddiy «Kamera qo'shish» oynasida (brend va IP tayyor) */
  onManualAdd: (preset: { vendor: string; host: string }) => void;
}

/** Ulanish sxemasi: kameralar -> PoE kommutator -> router <- NVR, shu kompyuter */
const Topology = () => {
  const { t } = useTranslation();
  const node = (icon: ReactNode, label: string, accent = false) => (
    <span className={`cam-topology__node${accent ? ' is-accent' : ''}`}>
      <span className="cam-topology__icon" aria-hidden>
        {icon}
      </span>
      <span className="cam-topology__label">{label}</span>
    </span>
  );
  return (
    <div className="cam-topology" role="img" aria-label={t('cameras.wiz_guideSchemeText')}>
      {node(<VideoCameraOutlined />, t('cameras.wiz_node_cameras'))}
      <ArrowRightOutlined className="cam-topology__arrow" aria-hidden />
      {node(<ApartmentOutlined />, t('cameras.wiz_node_switch'))}
      <ArrowRightOutlined className="cam-topology__arrow" aria-hidden />
      {node(<WifiOutlined />, t('cameras.wiz_node_router'), true)}
      <ArrowLeftOutlined className="cam-topology__arrow" aria-hidden />
      <span className="cam-topology__stack">
        {node(<HddOutlined />, t('cameras.wiz_node_nvr'))}
        {node(<DesktopOutlined />, t('cameras.wiz_node_pc'))}
      </span>
    </div>
  );
};

/**
 * Kameralarni avtomatik ulash ustasi (desktop 1.5.0 dan):
 * 1) tarmoqdan topish (NVR/DVR va kameralar) -> 2) login/parol -> 3) kanallarni suratga qarab
 * stollarga biriktirish -> 4) bir yo'la qo'shish. Yonida — shu joyning o'zida qo'llanma.
 */
const CameraWizard = ({ hub, tables, ffmpegOk, autoStart = false, onSaved, onClose, onManualAdd }: CameraWizardProps) => {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const alive = useRef(true);
  const started = useRef(false);

  const [phase, setPhase] = useState<Phase>('scan');
  const [scanning, setScanning] = useState(false);
  const [scan, setScan] = useState<DesktopScanResult | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [manual, setManual] = useState<DesktopDiscoveredDevice[]>([]);
  const [manualIp, setManualIp] = useState('');
  const [manualError, setManualError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [results, setResults] = useState<DesktopInspectResult[]>([]);
  const [rows, setRows] = useState<SetupRow[]>([]);
  const [stream, setStream] = useState<'sub' | 'main'>('sub');
  const [previews, setPreviews] = useState<Record<string, PreviewState>>({});
  const [rtsp, setRtsp] = useState<Record<string, RtspState>>({});
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState<{ added: number; updated: number } | null>(null);
  const [guideOpen, setGuideOpen] = useState<string[]>(autoStart ? ['scheme'] : []);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const tableName = useMemo(() => {
    const map = new Map(tables.map((table) => [table.id, table.name]));
    return (id: number) => map.get(id) ?? `#${id}`;
  }, [tables]);
  const tableOptions = useMemo(
    () => [...tables].sort((a, b) => a.number - b.number).map((table) => ({ value: table.id, label: table.name })),
    [tables],
  );

  const devices = useMemo(() => {
    const list = [...(scan?.devices ?? [])];
    for (const extra of manual) if (!list.some((d) => d.ip === extra.ip)) list.push(extra);
    return list;
  }, [scan, manual]);
  const chosen = devices.filter((d) => selected.includes(d.ip) && isConnectable(d));
  const network = scan?.networks[0] ?? null;

  /* ---------------------------------------------------------------- Qidirish */

  const runScan = useCallback(async () => {
    setScanning(true);
    setScanError(null);
    try {
      const result = await hub.scan();
      if (!alive.current) return;
      setScan(result);
      setSelected((prev) => [...new Set([...defaultSelection(result.devices), ...prev.filter((ip) => manual.some((m) => m.ip === ip))])]);
      if (!result.devices.length) setGuideOpen((open) => [...new Set([...open, 'trouble'])]);
    } catch (err) {
      if (alive.current) setScanError(errText(err));
    } finally {
      if (alive.current) setScanning(false);
    }
  }, [hub, manual]);

  useEffect(() => {
    if (!autoStart || started.current) return;
    started.current = true;
    void runScan();
  }, [autoStart, runScan]);

  const addManual = () => {
    const ip = manualIp.trim();
    if (!isIPv4(ip)) {
      setManualError(t('cameras.wiz_manualIpBad'));
      return;
    }
    if (!devices.some((d) => d.ip === ip)) setManual((prev) => [...prev, manualDevice(ip)]);
    setSelected((prev) => (prev.includes(ip) ? prev : [...prev, ip]));
    setManualIp('');
    setManualError(null);
  };

  const toggleDevice = (ip: string, on: boolean) =>
    setSelected((prev) => (on ? [...new Set([...prev, ip])] : prev.filter((x) => x !== ip)));

  /* ------------------------------------------------------- Suratlar va RTSP */

  const loadPreview = useCallback(
    async (row: SetupRow) => {
      setPreviews((prev) => ({ ...prev, [row.key]: { status: 'loading' } }));
      try {
        const res = await hub.preview(row.session, row.channel);
        if (!alive.current) return;
        setPreviews((prev) => ({
          ...prev,
          [row.key]: res.ok && res.jpeg ? { status: 'ok', jpeg: res.jpeg } : { status: 'error', error: res.error },
        }));
      } catch (err) {
        if (alive.current) setPreviews((prev) => ({ ...prev, [row.key]: { status: 'error', error: errText(err) } }));
      }
    },
    [hub],
  );

  const loadPreviews = useCallback(
    async (list: SetupRow[]) => {
      const queue = list.filter((row) => row.online !== false);
      const worker = async () => {
        while (queue.length && alive.current) {
          const row = queue.shift();
          if (row) await loadPreview(row);
        }
      };
      await Promise.all(Array.from({ length: Math.min(PREVIEW_PARALLEL, queue.length) }, worker));
    },
    [loadPreview],
  );

  /** Har qurilmada bitta onlayn kanal orqali video oqimini (RTSP) tekshiradi — yozuv shu yo'l bilan ishlaydi */
  const verifyStreams = useCallback(
    async (list: SetupRow[], which: 'main' | 'sub') => {
      if (!ffmpegOk) return;
      const firstBySession = new Map<string, SetupRow>();
      // NVR orqali bor kamera (takror) — alohida tekshirilmaydi
      for (const row of list) if (row.online !== false && !row.duplicate && !firstBySession.has(row.session)) firstBySession.set(row.session, row);
      for (const [session, row] of firstBySession) {
        if (!alive.current) return;
        setRtsp((prev) => ({ ...prev, [session]: { status: 'checking' } }));
        try {
          const result = await hub.verifyRtsp(session, row.channel, which);
          if (alive.current) setRtsp((prev) => ({ ...prev, [session]: { status: 'done', result } }));
        } catch (err) {
          if (alive.current) {
            setRtsp((prev) => ({
              ...prev,
              [session]: { status: 'done', result: { ok: false, error: errText(err), code: 'rtsp', codec: null, width: null, height: null } },
            }));
          }
        }
      }
    },
    [hub, ffmpegOk],
  );

  /* ---------------------------------------------------------------- Ulanish */

  const connect = async () => {
    if (!chosen.length || !password) return;
    setConnecting(true);
    try {
      const res = await hub.inspect({
        targets: chosen.map((d) => ({ host: d.ip, httpPort: d.httpPort })),
        username: username.trim() || 'admin',
        password,
      });
      if (!alive.current) return;
      setResults(res.results);
      const nextRows = buildRows(res.results, tables);
      if (nextRows.length) {
        setPassword('');
        setRows(nextRows);
        setPreviews({});
        setRtsp({});
        setPhase('assign');
        void loadPreviews(nextRows);
        void verifyStreams(nextRows, stream);
      } else if (res.results.every((r) => r.ok)) {
        message.warning(t('cameras.wiz_noChannels'));
      }
    } catch (err) {
      message.error(errText(err));
    } finally {
      if (alive.current) setConnecting(false);
    }
  };

  const errorText = (r: DesktopInspectResult): string => {
    const e = r.error;
    if (!e) return '';
    if (e.code === 'auth' && e.retryLoginTime !== null && e.retryLoginTime !== undefined) {
      return t('cameras.wiz_err_authLeft', { n: e.retryLoginTime });
    }
    if (e.code === 'locked') return t('cameras.wiz_err_locked', { min: Math.max(1, Math.ceil((e.unlockSeconds ?? 1800) / 60)) });
    const key = inspectErrorKey(e.code);
    return key === 'cameras.wiz_err_other' ? t(key, { msg: e.message }) : t(key);
  };

  /* ------------------------------------------------------------- Biriktirish */

  const updateRow = (key: string, patch: Partial<SetupRow>) =>
    setRows((list) => list.map((row) => (row.key === key ? { ...row, ...patch } : row)));

  const withTables = (row: SetupRow, ids: number[]): SetupRow => ({
    ...row,
    tableIds: ids,
    name: row.nameTouched ? row.name : ids.length ? t('cameras.wiz_nameForTables', { tables: ids.map(tableName).join(', ') }) : row.channelName,
  });

  const autoAssign = () => {
    const map = assignInOrder(rows, tables);
    setRows((list) => list.map((row) => (map.has(row.key) ? withTables(row, map.get(row.key) ?? []) : row)));
  };

  const selectable = rows.filter((row) => !row.duplicate);
  const allSelected = selectable.length > 0 && selectable.every((row) => row.selected);
  const dup = duplicateTables(rows);
  const items = toAddItems(rows, stream);
  const withoutTables = items.filter((item) => !item.tableIds.length).length;
  const okResults = results.filter((r) => r.ok && r.device && r.session);
  const failedResults = results.filter((r) => !r.ok);
  const multiDevice = okResults.length > 1;

  const changeStream = (value: 'main' | 'sub') => {
    setStream(value);
    setRtsp({});
    void verifyStreams(rows, value);
  };

  const save = async () => {
    if (!items.length || dup.size) return;
    setSaving(true);
    try {
      const res = await hub.addMany(items);
      if (!alive.current) return;
      onSaved(res.status);
      setDone({ added: res.added, updated: res.updated });
      setPhase('done');
    } catch (err) {
      message.error(errText(err));
    } finally {
      if (alive.current) setSaving(false);
    }
  };

  const restart = () => {
    setPhase('scan');
    setResults([]);
    setRows([]);
    setPreviews({});
    setRtsp({});
    setDone(null);
    void runScan();
  };

  /* ----------------------------------------------------------------- Ko'rinish */

  const renderDevice = (d: DesktopDiscoveredDevice) => {
    const connectable = isConnectable(d);
    const checked = connectable && selected.includes(d.ip);
    const kindLabel = d.kind ? t(`cameras.wiz_kind_${d.kind}`) : t('cameras.wiz_kind_unknown');
    const vendorName = d.vendor ? VENDOR_NAMES[d.vendor] ?? d.vendor : null;
    const channelCount = isRecorder(d) ? (d.digitalChannels ?? 0) + (d.kind === 'dvr' ? d.analogChannels ?? 0 : 0) : 0;
    return (
      <li key={`${d.ip}|${d.mac ?? ''}`} className={`cam-device${checked ? ' is-selected' : ''}${connectable ? '' : ' is-disabled'}`}>
        <Checkbox
          checked={checked}
          disabled={!connectable}
          onChange={(e) => toggleDevice(d.ip, e.target.checked)}
          aria-label={`${d.model ?? kindLabel} ${d.ip}`}
        />
        <span className="cam-device__icon" aria-hidden>
          {isRecorder(d) ? <HddOutlined /> : <VideoCameraOutlined />}
        </span>
        <div className="cam-device__main">
          <div className="cam-device__title">
            <Text strong>{d.model || d.name || kindLabel}</Text>
            <Tag bordered={false}>{kindLabel}</Tag>
            {channelCount > 0 && <Tag bordered={false}>{t('cameras.wiz_channels', { n: channelCount })}</Tag>}
            {d.configured > 0 && <Tag color="green">{t('cameras.wiz_configured', { n: d.configured })}</Tag>}
            {d.activated === false && <Tag color="red">{t('cameras.wiz_notActivated')}</Tag>}
            {!d.reachable && <Tag color="orange">{t('cameras.wiz_otherNetwork')}</Tag>}
            {d.ipConflict && <Tag color="red">{t('cameras.wiz_ipConflict')}</Tag>}
          </div>
          <Text type="secondary" className="cam-device__meta">
            {[d.ip, d.mac, vendorName].filter(Boolean).join(' · ')}
          </Text>
          {d.activated === false && (
            <Text type="warning" className="cam-device__hint">
              {t('cameras.wiz_notActivatedHint')}
            </Text>
          )}
          {!d.reachable && (
            <Text type="warning" className="cam-device__hint">
              {t('cameras.wiz_otherNetworkHint', {
                ip: d.ip,
                net: network ? `${network.address}/${network.prefix}` : '—',
                suggest: suggestIp(network?.address, devices.map((x) => x.ip)) ?? '—',
              })}
            </Text>
          )}
          {d.ipConflict && (
            <Text type="warning" className="cam-device__hint">
              {t('cameras.wiz_ipConflictHint', { ip: d.ip })}
            </Text>
          )}
          {d.vendor && d.vendor !== 'hikvision' && (
            <div className="cam-device__other">
              <Text type="secondary">{t('cameras.wiz_otherVendor', { vendor: vendorName })}</Text>
              <Button size="small" icon={<EditOutlined />} onClick={() => onManualAdd({ vendor: d.vendor ?? 'custom', host: d.ip })}>
                {t('cameras.wiz_manualAdd')}
              </Button>
            </div>
          )}
        </div>
      </li>
    );
  };

  const scanView = (
    <div className="cam-wizard__phase">
      {scanning && !scan ? (
        <div className="cam-wizard__scanning" role="status">
          <Spin />
          <div>
            <Text strong>{t('cameras.wiz_scanning')}</Text>
            <Text type="secondary">{t('cameras.wiz_scanningHint')}</Text>
          </div>
        </div>
      ) : (
        <>
          {scanError && <Alert type="error" showIcon message={scanError} />}
          {scan && (
            <div className="cam-wizard__summary">
              <Text strong>{devices.length ? t('cameras.wiz_found', { n: devices.length }) : t('cameras.wiz_foundNone')}</Text>
              {scan.networks.length > 0 && (
                <Text type="secondary">
                  {t('cameras.wiz_networks', { list: scan.networks.map((n) => `${n.address}/${n.prefix}`).join(', ') })}
                </Text>
              )}
            </div>
          )}
          {devices.some((d) => isRecorder(d) && isConnectable(d)) && <Alert type="info" showIcon message={t('cameras.wiz_recommendNvr')} />}
          {scan && !devices.length && <Alert type="warning" showIcon message={t('cameras.wiz_foundNone')} description={t('cameras.wiz_foundNoneHint')} />}
          {devices.length > 0 && <ul className="cam-devices">{devices.map(renderDevice)}</ul>}
          <div className="cam-wizard__manual">
            <Text type="secondary">{t('cameras.wiz_manualIp')}</Text>
            <Space.Compact>
              <Input
                value={manualIp}
                onChange={(e) => {
                  setManualIp(e.target.value);
                  setManualError(null);
                }}
                onPressEnter={addManual}
                placeholder="192.168.1.64"
                inputMode="decimal"
                autoComplete="off"
                status={manualError ? 'error' : undefined}
                style={{ width: 170 }}
                aria-label={t('cameras.wiz_manualIp')}
              />
              <Button icon={<PlusOutlined />} onClick={addManual}>
                {t('cameras.wiz_manualIpAdd')}
              </Button>
            </Space.Compact>
            {manualError && <Text type="danger">{manualError}</Text>}
          </div>
          <div className="cam-wizard__actions">
            <Button icon={<ReloadOutlined />} loading={scanning} onClick={() => void runScan()}>
              {t('cameras.wiz_rescan')}
            </Button>
            <Tooltip title={chosen.length ? undefined : t('cameras.wiz_selectHint')}>
              <Button type="primary" icon={<ArrowRightOutlined />} disabled={!chosen.length} onClick={() => setPhase('login')}>
                {t('cameras.wiz_next')}
              </Button>
            </Tooltip>
          </div>
        </>
      )}
    </div>
  );

  const loginView = (
    <div className="cam-wizard__phase">
      <div className="cam-wizard__summary">
        <Title level={5}>{t('cameras.wiz_loginTitle')}</Title>
        <Text type="secondary">{t('cameras.wiz_loginHint')}</Text>
      </div>
      <div className="cam-wizard__chips">
        {chosen.map((d) => (
          <Tag key={d.ip} icon={isRecorder(d) ? <HddOutlined /> : <VideoCameraOutlined />}>
            {d.model ? `${d.model} · ${d.ip}` : d.ip}
          </Tag>
        ))}
      </div>
      <Form layout="vertical" requiredMark={false} className="cam-wizard__form" onFinish={() => void connect()}>
        <Form.Item label={t('cameras.wiz_username')}>
          <Input value={username} onChange={(e) => setUsername(e.target.value)} maxLength={64} autoComplete="off" />
        </Form.Item>
        <Form.Item label={t('cameras.wiz_password')}>
          <Input.Password value={password} onChange={(e) => setPassword(e.target.value)} maxLength={128} autoComplete="new-password" autoFocus />
        </Form.Item>
        <Form.Item label=" " className="cam-wizard__submit">
          <Button type="primary" htmlType="submit" icon={<LoginOutlined />} loading={connecting} disabled={!password || !chosen.length}>
            {t('cameras.wiz_connect')}
          </Button>
        </Form.Item>
      </Form>
      <Text type="secondary" className="cam-wizard__lock">
        <LockOutlined /> {t('cameras.wiz_lockWarn')}
      </Text>
      {failedResults.map((r) => (
        <Alert
          key={r.host}
          type={r.error?.code === 'locked' ? 'error' : 'warning'}
          showIcon
          message={`${r.host}: ${errorText(r)}`}
          description={r.error?.code === 'auth' && r.error.retryLoginTime === 1 ? t('cameras.wiz_err_lastTry') : undefined}
        />
      ))}
      <div className="cam-wizard__actions">
        <Button icon={<ArrowLeftOutlined />} onClick={() => setPhase('scan')}>
          {t('cameras.wiz_back')}
        </Button>
      </div>
    </div>
  );

  const rtspLine = (session: string | null) => {
    if (!session) return null;
    if (!ffmpegOk) {
      return (
        <Text type="warning" className="cam-wizard__rtsp">
          <WarningFilled /> {t('cameras.wiz_rtspNoFfmpeg')}
        </Text>
      );
    }
    const state = rtsp[session];
    if (!state) return null;
    if (state.status === 'checking') {
      return (
        <Text type="secondary" className="cam-wizard__rtsp">
          <LoadingOutlined /> {t('cameras.wiz_rtspChecking')}
        </Text>
      );
    }
    const { result } = state;
    return result.ok ? (
      <Text type="success" className="cam-wizard__rtsp">
        <CheckCircleFilled />{' '}
        {t('cameras.wiz_rtspOk', {
          info:
            [
              streamLabel({ codec: result.codec, width: result.width, height: result.height, fps: null }) || 'OK',
              // Ovoz (desktop 1.5.1 dan): oqimda bormi — yozuv ham aynan shunday bo'ladi
              result.audio === undefined
                ? null
                : result.audio
                  ? t('cameras.wiz_rtspAudio', { codec: audioCodecLabel(result.audio) })
                  : t('cameras.wiz_rtspNoAudio'),
            ]
              .filter(Boolean)
              .join(' · '),
        })}
      </Text>
    ) : (
      <span className="cam-wizard__rtsp">
        <Text type="danger">
          <CloseCircleFilled /> {t('cameras.wiz_rtspFail', { error: result.error ?? '—' })}
        </Text>{' '}
        <Button size="small" type="link" onClick={() => void verifyStreams(rows.filter((row) => row.session === session), stream)}>
          {t('cameras.wiz_rtspRetry')}
        </Button>
      </span>
    );
  };

  const renderRow = (row: SetupRow) => {
    const info = stream === 'main' ? row.main : row.sub;
    const preview = previews[row.key];
    const conflict = row.selected && row.tableIds.some((id) => dup.has(id));
    return (
      <article key={row.key} className={`cam-channel${row.selected ? ' is-selected' : ''}${row.online === false ? ' is-offline' : ''}`}>
        <div className="cam-channel__preview">
          {preview?.status === 'ok' ? (
            <img src={`data:image/jpeg;base64,${preview.jpeg}`} alt={row.channelName} />
          ) : preview?.status === 'loading' ? (
            <div className="cam-channel__placeholder">
              <Spin size="small" />
              <Text type="secondary">{t('cameras.wiz_previewLoading')}</Text>
            </div>
          ) : (
            <div className="cam-channel__placeholder">
              <PictureOutlined />
              <Text type="secondary">{row.online === false ? t('cameras.wiz_offline') : t('cameras.wiz_previewNone')}</Text>
            </div>
          )}
          {row.online !== false && preview?.status !== 'loading' && (
            <Tooltip title={t('cameras.wiz_previewRetry')}>
              <Button
                size="small"
                shape="circle"
                className="cam-channel__refresh"
                icon={<ReloadOutlined />}
                aria-label={t('cameras.wiz_previewRetry')}
                onClick={() => void loadPreview(row)}
              />
            </Tooltip>
          )}
        </div>
        <div className="cam-channel__body">
          <div className="cam-channel__title">
            <Checkbox checked={row.selected} onChange={(e) => updateRow(row.key, { selected: e.target.checked })}>
              <Text strong>{t('cameras.wiz_channel', { n: row.channel })}</Text>
            </Checkbox>
            {row.online !== null && (
              <Tooltip title={row.online ? undefined : t('cameras.wiz_offlineHint')}>
                <Tag color={row.online ? 'green' : 'orange'} style={{ marginInlineEnd: 0 }}>
                  {row.online ? t('cameras.wiz_online') : t('cameras.wiz_offline')}
                </Tag>
              </Tooltip>
            )}
          </div>
          <Text type="secondary" className="cam-channel__meta" ellipsis={{ tooltip: true }}>
            {[row.channelName, multiDevice ? row.deviceLabel : null, row.sourceIp && row.sourceIp !== row.host ? row.sourceIp : null]
              .filter(Boolean)
              .join(' · ')}
          </Text>
          {info && (
            <Text type={isHevc(info.codec) ? 'warning' : 'secondary'} className="cam-channel__meta">
              {isHevc(info.codec) && (
                <>
                  <Tooltip title={t('cameras.hevcWarn')}>
                    <WarningFilled />
                  </Tooltip>{' '}
                </>
              )}
              {streamLabel(info)}
            </Text>
          )}
          {(row.savedId || row.duplicate) && (
            <div className="cam-channel__tags">
              {row.savedId && <Tag color="blue">{t('cameras.wiz_saved')}</Tag>}
              {row.duplicate && <Tag>{t('cameras.wiz_duplicate')}</Tag>}
            </div>
          )}
          <Input
            size="small"
            value={row.name}
            maxLength={60}
            disabled={!row.selected}
            placeholder={t('cameras.wiz_cameraName')}
            aria-label={t('cameras.wiz_cameraName')}
            onChange={(e) => updateRow(row.key, { name: e.target.value, nameTouched: true })}
          />
          <Select
            mode="multiple"
            size="small"
            allowClear
            value={row.tableIds}
            disabled={!row.selected}
            status={conflict ? 'error' : undefined}
            placeholder={t('cameras.wiz_tablesPlaceholder')}
            aria-label={t('cameras.wiz_tables')}
            optionFilterProp="label"
            options={tableOptions}
            onChange={(ids: number[]) => setRows((list) => list.map((r) => (r.key === row.key ? withTables(r, ids) : r)))}
          />
        </div>
      </article>
    );
  };

  const assignView = (
    <div className="cam-wizard__phase">
      <div className="cam-wizard__summary">
        <Title level={5}>{t('cameras.wiz_assignTitle')}</Title>
        <Text type="secondary">{t('cameras.wiz_assignHint')}</Text>
      </div>
      {okResults.map((r) => (
        <div key={r.host} className="cam-wizard__device">
          <span className="cam-device__icon" aria-hidden>
            {r.device?.kind === 'camera' ? <VideoCameraOutlined /> : <HddOutlined />}
          </span>
          <div>
            <Text strong>{r.device?.model ?? r.host}</Text>{' '}
            <Text type="secondary">
              {r.host} · RTSP {r.device?.rtspPort} · {t('cameras.wiz_channels', { n: r.channels.length })}
            </Text>
            <div>{rtspLine(r.session)}</div>
          </div>
        </div>
      ))}
      {failedResults.map((r) => (
        <Alert key={r.host} type="warning" showIcon message={`${r.host}: ${errorText(r)}`} />
      ))}
      <div className="cam-wizard__toolbar">
        <Segmented
          value={stream}
          onChange={(value) => changeStream(value as 'main' | 'sub')}
          options={[
            { value: 'sub', label: t('cameras.streamSub') },
            { value: 'main', label: t('cameras.streamMain') },
          ]}
        />
        <Tooltip title={t('cameras.wiz_autoAssignHint')}>
          <Button icon={<OrderedListOutlined />} disabled={!tables.length || !rows.some((row) => row.selected)} onClick={autoAssign}>
            {t('cameras.wiz_autoAssign')}
          </Button>
        </Tooltip>
        <Button onClick={() => setRows((list) => list.map((row) => ({ ...row, selected: !allSelected && !row.duplicate })))}>
          {allSelected ? t('cameras.wiz_selectNone') : t('cameras.wiz_selectAll')}
        </Button>
      </div>
      <Text type="secondary" className="cam-wizard__hint">
        {t('cameras.streamHint')}
      </Text>
      <div className="cam-channels">{rows.map(renderRow)}</div>
      {dup.size > 0 && (
        <Alert type="error" showIcon message={t('cameras.wiz_dupTables', { tables: [...dup].map(tableName).join(', ') })} />
      )}
      {dup.size === 0 && withoutTables > 0 && <Alert type="warning" showIcon message={t('cameras.wiz_noTablesWarn', { n: withoutTables })} />}
      <div className="cam-wizard__actions">
        <Button icon={<ArrowLeftOutlined />} onClick={() => setPhase('login')}>
          {t('cameras.wiz_back')}
        </Button>
        <Button type="primary" icon={<CheckOutlined />} loading={saving} disabled={!items.length || dup.size > 0} onClick={() => void save()}>
          {t('cameras.wiz_add', { n: items.length })}
        </Button>
      </div>
    </div>
  );

  const doneView = (
    <div className="cam-wizard__phase">
      <Result
        status="success"
        title={t('cameras.wiz_doneTitle')}
        subTitle={t('cameras.wiz_doneText', { added: done?.added ?? 0, updated: done?.updated ?? 0 })}
        className="cam-wizard__result"
      />
      <ol className="cam-wizard__next">
        <li>{t('cameras.wiz_doneNext1')}</li>
        <li>{t('cameras.wiz_doneNext2')}</li>
      </ol>
      {!ffmpegOk && <Alert type="warning" showIcon message={t('cameras.wiz_doneFfmpeg')} />}
      <div className="cam-wizard__actions">
        <Button icon={<ReloadOutlined />} onClick={restart}>
          {t('cameras.wiz_again')}
        </Button>
        <Button type="primary" onClick={onClose}>
          {t('cameras.wiz_close')}
        </Button>
      </div>
    </div>
  );

  const guide = (
    <div className="cam-guide">
      <Text strong className="cam-guide__title">
        <BookOutlined /> {t('cameras.wiz_guideTitle')}
      </Text>
      <Collapse
        size="small"
        activeKey={guideOpen}
        onChange={(keys) => setGuideOpen(Array.isArray(keys) ? keys.map(String) : [String(keys)])}
        items={[
          {
            key: 'scheme',
            label: t('cameras.wiz_guideScheme'),
            children: (
              <>
                <Topology />
                <Paragraph type="secondary" className="cam-guide__text">
                  {t('cameras.wiz_guideSchemeText')}
                </Paragraph>
              </>
            ),
          },
          {
            key: 'prepare',
            label: t('cameras.wiz_guidePrepare'),
            children: (
              <ol className="cam-guide__list">
                {[1, 2, 3, 4].map((n) => (
                  <li key={n}>{t(`cameras.wiz_prep${n}`)}</li>
                ))}
              </ol>
            ),
          },
          {
            key: 'trouble',
            label: t('cameras.wiz_guideTrouble'),
            children: (
              <ul className="cam-guide__list">
                {[1, 2, 3, 4, 5, 6].map((n) => (
                  <li key={n}>{t(`cameras.wiz_tr${n}`)}</li>
                ))}
              </ul>
            ),
          },
        ]}
      />
    </div>
  );

  return (
    <Card
      size="small"
      className="cam-card cam-wizard"
      title={
        <span className="cam-card__title">
          <ThunderboltOutlined /> {t('cameras.wiz_title')}
        </span>
      }
      extra={<Button type="text" size="small" icon={<CloseOutlined />} aria-label={t('cameras.wiz_close')} onClick={onClose} />}
    >
      <Text type="secondary" className="cam-wizard__subtitle">
        {t('cameras.wiz_subtitle')}
      </Text>
      <div className="cam-wizard__prereq">
        <Tag icon={<CheckCircleFilled />} color="success">
          {t('cameras.wiz_pcOk')}
        </Tag>
        {ffmpegOk ? (
          <Tag icon={<CheckCircleFilled />} color="success">
            {t('cameras.wiz_ffmpegOk')}
          </Tag>
        ) : (
          <Tag icon={<WarningFilled />} color="warning">
            {t('cameras.wiz_ffmpegMissing')}
          </Tag>
        )}
      </div>
      <Steps
        size="small"
        className="cam-wizard__steps"
        current={PHASES.indexOf(phase)}
        status={phase === 'done' ? 'finish' : 'process'}
        items={[
          { title: t('cameras.wiz_stepScan'), icon: phase === 'scan' && scanning ? <LoadingOutlined /> : undefined },
          { title: t('cameras.wiz_stepLogin'), icon: connecting ? <LoadingOutlined /> : undefined },
          { title: t('cameras.wiz_stepAssign') },
          { title: t('cameras.wiz_stepDone') },
        ]}
      />
      {phase === 'scan' && scanView}
      {phase === 'login' && loginView}
      {phase === 'assign' && assignView}
      {phase === 'done' && doneView}
      {guide}
    </Card>
  );
};

export default CameraWizard;
