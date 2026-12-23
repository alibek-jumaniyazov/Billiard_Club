import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert, App, Button, Card, Popconfirm, Select, Skeleton, Space, Switch, Tag, Tooltip, Typography } from 'antd';
import {
  CameraOutlined,
  CheckCircleFilled,
  DeleteOutlined,
  DesktopOutlined,
  DisconnectOutlined,
  DownloadOutlined,
  EditOutlined,
  InfoCircleOutlined,
  FolderOpenOutlined,
  HddOutlined,
  LinkOutlined,
  MutedOutlined,
  PlusOutlined,
  QrcodeOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SendOutlined,
  SoundOutlined,
  ThunderboltOutlined,
  VideoCameraOutlined,
  WarningFilled,
} from '@ant-design/icons';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { camerasApi, errorMessage, tablesApi } from '../api';
import { PageHeader, PageTransition } from '../components/ui';
import { desktopCameras, isDesktop, type DesktopCamera, type DesktopCamerasStatus } from '../offline/desktop';
import type { BilliardTable, CameraAgentCamera, CameraAudioState, CamerasOverview } from '../types';
import {
  audioCodecLabel,
  cameraAudioState,
  cameraHostLabel,
  cameraLiveState,
  desktopAudioState,
  formatBytes,
  isHevc,
  RETENTION_OPTIONS,
  vendorLabelOf,
  type CameraLiveState,
} from '../utils/cameras';
import { formatDateTime } from '../utils/format';
import { setCameraBetaCache } from '../hooks/useCameraBeta';
import CameraEditor from './cameras/CameraEditor';
import CameraWizard from './cameras/CameraWizard';
import { setupHubOf } from '../utils/cameraSetup';
import '../styles/cameras.css';

const { Title, Text, Paragraph } = Typography;

const OVERVIEW_REFRESH_MS = 15_000;
const QUOTA_OPTIONS = [20, 50, 100, 200, 500, 1000, 2000];
/** Desktop dasturdagi «Avtomatik o'rnatish» ham aynan shu buyruqni bajaradi (desktop/tools/install-ffmpeg.ps1).
 *  `--source winget`: Microsoft Store manbasi ba'zi kompyuterlarda 0x8a150044 xatosini beradi, FFmpeg u yerda yo'q. */
const WINGET_COMMAND =
  'winget install -e --id Gyan.FFmpeg.Essentials --source winget --accept-source-agreements --accept-package-agreements';

const LIVE_TAG: Record<CameraLiveState, { color: string; key: string }> = {
  recording: { color: 'red', key: 'cameras.statusRecording' },
  online: { color: 'green', key: 'cameras.statusOnline' },
  offline: { color: 'orange', key: 'cameras.statusOffline' },
  unknown: { color: 'default', key: 'cameras.statusUnknown' },
};

/** Kamera qatori — desktopdagi (tahrirlanadi) yoki server xabar qilgan (faqat holat) */
interface CameraRowProps {
  name: string;
  vendorLabel: string;
  host: string;
  tableNames: string[];
  live: CameraLiveState;
  codec?: string | null;
  error?: string | null;
  /** Ovoz holati (null — hali ma'lum emas: kamera yozib ko'rilmagan yoki eski dastur) */
  audio?: CameraAudioState | null;
  audioCodec?: string | null;
  actions?: ReactNode;
}

/** Ovoz holati: belgi, matn, rang va (kerak bo'lsa) nima qilish kerakligi */
const AUDIO_LINE: Record<CameraAudioState, { key: string; hint?: string; tone: 'success' | 'secondary' | 'warning' }> = {
  on: { key: 'cameras.audio_on', tone: 'success' },
  none: { key: 'cameras.audio_none', hint: 'cameras.audio_noneHint', tone: 'secondary' },
  off: { key: 'cameras.audio_off', tone: 'secondary' },
  failed: { key: 'cameras.audio_failed', hint: 'cameras.audio_failedHint', tone: 'warning' },
};

const AudioLine = ({ state, codec }: { state: CameraAudioState; codec?: string | null }) => {
  const { t } = useTranslation();
  const line = AUDIO_LINE[state];
  const label = state === 'on' || state === 'failed' ? audioCodecLabel(codec) : '';
  return (
    <div className={`cam-row__audio is-${state}`}>
      <Text type={line.tone}>
        {state === 'on' ? <SoundOutlined aria-hidden /> : state === 'failed' ? <WarningFilled aria-hidden /> : <MutedOutlined aria-hidden />}{' '}
        {t(line.key)}
        {label && <span className="cam-row__audio-codec"> · {label}</span>}
        {/* Mikrofonsiz kameralar ko'p — izoh har qatorda emas, ⓘ ichida (sichqoncha, klaviatura; telefonda tegish — fokus) */}
        {state === 'none' && line.hint && (
          <Tooltip title={t(line.hint)} trigger={['hover', 'focus']}>
            <InfoCircleOutlined className="cam-row__audio-info" tabIndex={0} role="button" aria-label={t(line.hint)} />
          </Tooltip>
        )}
      </Text>
      {/* Xato — nima qilish kerakligi darhol ko'rinadi */}
      {state === 'failed' && line.hint && <Text type="secondary" className="cam-row__audio-hint">{t(line.hint)}</Text>}
    </div>
  );
};

const CameraRow = ({ name, vendorLabel, host, tableNames, live, codec, error, audio, audioCodec, actions }: CameraRowProps) => {
  const { t } = useTranslation();
  const tag = LIVE_TAG[live];
  return (
    <li className={`cam-row is-${live}`}>
      <span className="cam-row__icon" aria-hidden>
        <VideoCameraOutlined />
        {live === 'recording' && <span className="cam-rec-dot" />}
      </span>
      <div className="cam-row__main">
        <div className="cam-row__title">
          <Text strong ellipsis={{ tooltip: name }}>
            {name}
          </Text>
          <Tag color={tag.color} style={{ marginInlineEnd: 0 }}>
            {t(tag.key)}
          </Tag>
        </div>
        <Text type="secondary" className="cam-row__meta">
          {[vendorLabel, host].filter(Boolean).join(' · ')}
        </Text>
        <div className="cam-row__tables">
          {tableNames.length > 0 ? (
            tableNames.map((tableName) => (
              <Tag key={tableName} bordered={false} className="cam-row__table">
                {tableName}
              </Tag>
            ))
          ) : (
            <Text type="warning" className="cam-row__meta">
              {t('cameras.tablesNone')}
            </Text>
          )}
        </div>
        {error && live !== 'recording' && (
          <Text type="danger" className="cam-row__error">
            {error}
          </Text>
        )}
        {audio && <AudioLine state={audio} codec={audioCodec} />}
        {isHevc(codec) && (
          <Text type="warning" className="cam-row__error">
            <WarningFilled /> {t('cameras.hevcWarn')}
          </Text>
        )}
      </div>
      {actions && <div className="cam-row__actions">{actions}</div>}
    </li>
  );
};

/**
 * «Kameralar» (sinov rejimi) — o'yin videosi. Kassa kompyuteridagi Billiard Club dasturi
 * stol kameralarini o'yin davomida yozadi; mijoz chekdagi kod bilan videoni Telegram botdan oladi.
 * Brauzerda — faqat holat va sozlamalar; kamera qo'shish desktop dasturda (parollar shu yerda shifrlanadi).
 */
const Cameras = () => {
  const { t, i18n } = useTranslation();
  const { message, modal } = App.useApp();
  const hub = desktopCameras();
  const oldDesktop = isDesktop() && !hub;
  /** Avtomatik ulash (desktop 1.5.0 dan) */
  const setupHub = useMemo(() => setupHubOf(hub), [hub]);

  const [overview, setOverview] = useState<CamerasOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [desktop, setDesktop] = useState<DesktopCamerasStatus | null>(null);
  const [tables, setTables] = useState<BilliardTable[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [editor, setEditor] = useState<{ open: boolean; camera: DesktopCamera | null; preset?: { vendor: string; host: string } | null }>({
    open: false,
    camera: null,
  });
  const [wizardOpen, setWizardOpen] = useState(false);
  const wizardShown = useRef(false);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const res = await camerasApi.overview();
      setOverview(res.data);
      setCameraBetaCache(res.data.beta);
      setLoadError(null);
    } catch (err) {
      if (!quiet) setLoadError(errorMessage(err, t('common.error')));
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
    tablesApi
      .list()
      .then((res) => setTables([...(res.data ?? [])].sort((a, b) => a.number - b.number)))
      .catch(() => undefined);
  }, [load]);

  // Holat yangilanib turadi (sahifa ko'rinib turganda)
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === 'visible') void load(true);
    };
    const timer = window.setInterval(tick, OVERVIEW_REFRESH_MS);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [load]);

  // Desktop dastur: shu kompyuter holati (jonli)
  useEffect(() => {
    if (!hub) return undefined;
    let alive = true;
    hub
      .status()
      .then((status) => alive && setDesktop(status))
      .catch(() => undefined);
    const off = hub.onStatus((status) => setDesktop(status));
    return () => {
      alive = false;
      off();
    };
  }, [hub]);

  const tableName = useMemo(() => {
    const map = new Map(tables.map((table) => [table.id, table.name]));
    return (ids: number[]) => ids.map((id) => map.get(id) ?? `#${id}`);
  }, [tables]);

  const agent = overview?.agent ?? null;
  const beta = overview?.beta === true;
  const thisPc = !!desktop?.enabled && !desktop.agent?.authFailed;
  const tokenRevoked = !!desktop?.enabled && !!desktop.agent?.authFailed;
  const otherPc = !thisPc && !!agent?.connected;
  const vendorLabel = (id: string) => (id === 'test' ? t('cameras.vendorTest') : vendorLabelOf(id, desktop?.vendors));

  /** Amalni bajarish: tugma band, xato — xabar */
  const run = async <T,>(key: string, action: () => Promise<T>, success?: string): Promise<T | undefined> => {
    setBusy(key);
    try {
      const result = await action();
      if (success) message.success(success);
      return result;
    } catch (err) {
      message.error(errorMessage(err, t('common.error')));
      return undefined;
    } finally {
      setBusy(null);
    }
  };

  const connectThisPc = async () => {
    if (!hub) return;
    const go = async () => {
      const status = await run('connect', async () => {
        const res = await camerasApi.issueToken();
        return hub.enable(res.data.token);
      }, t('cameras.connected'));
      if (status) setDesktop(status);
      void load(true);
    };
    if (agent?.connected && !thisPc) {
      modal.confirm({
        title: t('cameras.replaceConfirmTitle'),
        content: t('cameras.replaceConfirm'),
        okText: t('cameras.makeThisPc'),
        cancelText: t('btn.cancel'),
        onOk: go,
      });
      return;
    }
    await go();
  };

  const disablePc = async () => {
    if (!hub) return;
    const wasRecorder = thisPc;
    const status = await run('disablePc', async () => {
      const next = await hub.disable();
      if (wasRecorder) await camerasApi.disconnect();
      return next;
    });
    if (status) setDesktop(status);
    void load(true);
  };

  const disconnect = async () => {
    await run('disconnect', () => camerasApi.disconnect());
    void load(true);
  };

  const updateSettings = async (body: { enabled?: boolean; retentionDays?: number }) => {
    const res = await run('settings', () => camerasApi.update(body), t('cameras.quotaSaved'));
    if (res) setOverview((prev) => (prev ? { ...prev, agent: res.data } : prev));
  };

  const hubAction = async (key: string, action: () => Promise<DesktopCamerasStatus>, success?: string) => {
    const status = await run(key, action, success);
    if (status) setDesktop(status);
  };

  const removeCamera = (camera: DesktopCamera) =>
    hub && hubAction(`remove:${camera.id}`, () => hub.remove(camera.id));

  /** FFmpeg ni avtomatik o'rnatish: desktop terminal oynasini ochadi, oyna yopilgach yakuniy holat keladi */
  const installFfmpeg = async () => {
    const install = hub?.installFfmpeg;
    if (!install) return;
    const status = await run('installFfmpeg', () => install(i18n.language === 'ru' ? 'ru' : 'uz'));
    if (!status) return;
    setDesktop(status);
    if (status.ffmpeg.ok) message.success(t('cameras.ffmpegInstallDone'));
    else message.warning(t('cameras.ffmpegInstallFailed'), 10);
  };

  /* ------------------------------------------------------------- render */

  const steps = [
    { icon: <VideoCameraOutlined />, title: t('cameras.step1Title'), text: t('cameras.step1') },
    { icon: <QrcodeOutlined />, title: t('cameras.step2Title'), text: t('cameras.step2') },
    { icon: <SendOutlined />, title: t('cameras.step3Title'), text: t('cameras.step3') },
  ];

  const disk = (thisPc ? desktop?.agent?.disk : agent?.status.disk) ?? null;
  const ffmpeg = thisPc
    ? { ok: !!desktop?.ffmpeg.ok, version: desktop?.ffmpeg.version ?? null }
    : agent?.status.ffmpeg
      ? { ok: agent.status.ffmpeg.ok, version: agent.status.ffmpeg.version ?? null }
      : null;
  const canInstallFfmpeg = typeof hub?.installFfmpeg === 'function' && desktop?.ffmpeg.installable === true;
  const ffmpegInstalling = busy === 'installFfmpeg' || desktop?.ffmpeg.installing === true;
  const recorderOnline = thisPc ? !!desktop?.agent?.connected : !!agent?.online;
  const uploads = thisPc ? desktop?.agent?.uploads : null;
  const desktopCams = thisPc ? desktop?.cameras ?? [] : [];
  const canWizard = thisPc && !!setupHub && !!desktop?.encryption;

  // Birinchi kirish: shu kompyuterda kamera yo'q bo'lsa — usta o'zi ochiladi va tarmoqni qidiradi
  useEffect(() => {
    if (wizardShown.current || !canWizard || !desktop || desktop.cameras.length > 0) return;
    wizardShown.current = true;
    setWizardOpen(true);
  }, [canWizard, desktop]);

  const wizardCard = canWizard && wizardOpen && setupHub && (
    <CameraWizard
      hub={setupHub}
      tables={tables}
      ffmpegOk={!!desktop?.ffmpeg.ok}
      autoStart
      onSaved={(status) => {
        setDesktop(status);
        void load(true);
      }}
      onClose={() => setWizardOpen(false)}
      onManualAdd={(preset) => setEditor({ open: true, camera: null, preset })}
    />
  );
  const serverCams: CameraAgentCamera[] = !thisPc ? agent?.status.cameras ?? [] : [];

  const recorderCard = (agent?.connected || thisPc) && (
    <Card
      size="small"
      className="cam-card"
      title={
        <span className="cam-card__title">
          <DesktopOutlined /> {t('cameras.recorderTitle')}
        </span>
      }
      extra={
        <Tag color={recorderOnline ? 'green' : 'orange'} style={{ marginInlineEnd: 0 }}>
          {recorderOnline ? t('cameras.online') : t('cameras.offline')}
        </Tag>
      }
    >
      <div className="cam-recorder">
        <div className="cam-recorder__line">
          <Text strong>{agent?.status.hostname ?? (thisPc ? t('cameras.thisPc') : '—')}</Text>
          {thisPc && <Tag bordered={false}>{t('cameras.thisPc')}</Tag>}
          <Text type="secondary" className="cam-recorder__meta">
            {agent?.lastSeenAt
              ? t('cameras.lastSeen', { time: formatDateTime(agent.lastSeenAt) })
              : t('cameras.neverSeen')}
            {agent?.agentVersion ? ` · v${agent.agentVersion}` : ''}
          </Text>
        </div>

        {ffmpeg && (
          <div className="cam-recorder__line">
            {ffmpeg.ok ? <CheckCircleFilled className="cam-ok" /> : <WarningFilled className="cam-warn" />}
            <Text>{ffmpeg.ok ? t('cameras.ffmpegOk', { version: ffmpeg.version ?? '' }) : t('cameras.ffmpegMissing')}</Text>
          </div>
        )}
        {thisPc && desktop && !desktop.ffmpeg.ok && (
          <Alert
            type="warning"
            showIcon
            message={t('cameras.ffmpegMissing')}
            description={
              <div className="cam-ffmpeg">
                <Text type="secondary">
                  {t(canInstallFfmpeg ? 'cameras.ffmpegMissingTextAuto' : 'cameras.ffmpegMissingText')}
                </Text>
                <div className="cam-ffmpeg__row">
                  <Text code copyable className="cam-ffmpeg__cmd">
                    {WINGET_COMMAND}
                  </Text>
                  {canInstallFfmpeg && (
                    <Button
                      type="primary"
                      size="small"
                      icon={<DownloadOutlined />}
                      loading={ffmpegInstalling}
                      onClick={() => void installFfmpeg()}
                    >
                      {ffmpegInstalling ? t('cameras.ffmpegInstalling') : t('cameras.ffmpegInstall')}
                    </Button>
                  )}
                </div>
                {ffmpegInstalling && <Text type="secondary">{t('cameras.ffmpegInstallHint')}</Text>}
                <div className="cam-actions">
                  <Button
                    size="small"
                    icon={<ReloadOutlined />}
                    loading={busy === 'detect'}
                    onClick={() => hub && void hubAction('detect', () => hub.detectFfmpeg())}
                  >
                    {t('cameras.ffmpegDetect')}
                  </Button>
                  <Button
                    size="small"
                    loading={busy === 'choose'}
                    onClick={() => hub && void hubAction('choose', () => hub.chooseFfmpeg())}
                  >
                    {t('cameras.ffmpegChoose')}
                  </Button>
                </div>
              </div>
            }
          />
        )}

        {disk && (
          <div className="cam-recorder__line">
            <HddOutlined className={disk.low ? 'cam-warn' : 'cam-muted'} />
            <Text>
              {t('cameras.diskUsage', {
                used: formatBytes(disk.usedBytes),
                quota: formatBytes(disk.quotaBytes),
                free: disk.freeBytes != null ? formatBytes(disk.freeBytes) : '—',
              })}
            </Text>
          </div>
        )}
        {disk?.stopped ? (
          <Alert type="error" showIcon message={t('cameras.diskStopped')} />
        ) : (
          disk?.low && <Alert type="warning" showIcon message={t('cameras.diskLow')} />
        )}
        {uploads && (uploads.queued > 0 || uploads.active) && (
          <Text type="secondary">{uploads.active ? t('cameras.uploading') : t('cameras.uploads', { n: uploads.queued })}</Text>
        )}

        {thisPc && desktop && (
          <div className="cam-recorder__quota">
            <div className="cam-setting__text">
              <Text>{t('cameras.quota')}</Text>
              <Text type="secondary">{t('cameras.quotaHint')}</Text>
            </div>
            <Select
              value={desktop.quotaGb}
              style={{ width: 120 }}
              loading={busy === 'quota'}
              aria-label={t('cameras.quota')}
              options={[...new Set([...QUOTA_OPTIONS, desktop.quotaGb])]
                .sort((a, b) => a - b)
                .map((gb) => ({ value: gb, label: `${gb} GB` }))}
              onChange={(gb: number) => hub && void hubAction('quota', () => hub.setQuota(gb), t('cameras.quotaSaved'))}
            />
          </div>
        )}

        <div className="cam-actions">
          {thisPc && hub && (
            <Button size="small" icon={<FolderOpenOutlined />} onClick={() => void hub.openFolder()}>
              {t('cameras.openFolder')}
            </Button>
          )}
          {thisPc ? (
            <Popconfirm
              title={t('cameras.disablePc')}
              description={t('cameras.disablePcConfirm')}
              okText={t('cameras.disablePc')}
              okButtonProps={{ danger: true }}
              cancelText={t('btn.cancel')}
              onConfirm={() => void disablePc()}
            >
              <Button size="small" danger icon={<DisconnectOutlined />} loading={busy === 'disablePc'}>
                {t('cameras.disablePc')}
              </Button>
            </Popconfirm>
          ) : (
            <Popconfirm
              title={t('cameras.disconnect')}
              description={t('cameras.disconnectConfirm')}
              okText={t('cameras.disconnect')}
              okButtonProps={{ danger: true }}
              cancelText={t('btn.cancel')}
              onConfirm={() => void disconnect()}
            >
              <Button size="small" danger icon={<DisconnectOutlined />} loading={busy === 'disconnect'}>
                {t('cameras.disconnect')}
              </Button>
            </Popconfirm>
          )}
        </div>
      </div>
    </Card>
  );

  const camerasCard = (thisPc || serverCams.length > 0 || otherPc) && (
    <Card
      size="small"
      className="cam-card"
      title={
        <span className="cam-card__title">
          <CameraOutlined /> {t('cameras.camerasTitle')}{' '}
          <Text type="secondary">{t('cameras.camerasCount', { n: thisPc ? desktopCams.length : serverCams.length })}</Text>
        </span>
      }
      extra={
        thisPc && hub ? (
          <Space size={8} wrap>
            {setupHub && (
              <Button
                size="small"
                icon={<ThunderboltOutlined />}
                disabled={!desktop?.encryption || wizardOpen}
                onClick={() => {
                  wizardShown.current = true;
                  setWizardOpen(true);
                }}
              >
                {t('cameras.wiz_open')}
              </Button>
            )}
            <Button
              type="primary"
              size="small"
              icon={<PlusOutlined />}
              disabled={!desktop?.encryption}
              onClick={() => setEditor({ open: true, camera: null })}
            >
              {t('cameras.addCamera')}
            </Button>
          </Space>
        ) : null
      }
    >
      {thisPc && desktop && !desktop.encryption && <Alert type="error" showIcon message={t('cameras.encryptionMissing')} />}
      {thisPc && hub && !setupHub && <Alert type="info" showIcon message={t('cameras.wiz_updateDesktop')} />}
      {!thisPc && <Text type="secondary" className="cam-card__hint">{t('cameras.camerasElsewhere')}</Text>}
      {thisPc && desktopCams.length === 0 && (
        <div className="cam-empty">
          <VideoCameraOutlined />
          <Text type="secondary">{t('cameras.noCameras')}</Text>
        </div>
      )}
      <ul className="cam-list">
        {desktopCams.map((camera) => (
          <CameraRow
            key={camera.id}
            name={camera.name}
            vendorLabel={vendorLabel(camera.vendor)}
            host={camera.vendor === 'custom' ? '' : cameraHostLabel(camera.vendor, camera.host)}
            tableNames={tableName(camera.tableIds)}
            live={cameraLiveState(camera.state)}
            codec={camera.state?.codec}
            error={camera.state?.lastError}
            audio={desktopAudioState(camera)}
            audioCodec={camera.state?.audioCodec}
            actions={
              <>
                <Button
                  size="small"
                  icon={<EditOutlined />}
                  aria-label={t('cameras.edit')}
                  onClick={() => setEditor({ open: true, camera })}
                />
                <Popconfirm
                  title={t('cameras.removeConfirm', { name: camera.name })}
                  okText={t('cameras.remove')}
                  okButtonProps={{ danger: true }}
                  cancelText={t('btn.cancel')}
                  onConfirm={() => void removeCamera(camera)}
                >
                  <Button
                    size="small"
                    danger
                    icon={<DeleteOutlined />}
                    aria-label={t('cameras.remove')}
                    loading={busy === `remove:${camera.id}`}
                  />
                </Popconfirm>
              </>
            }
          />
        ))}
        {serverCams.map((camera) => (
          <CameraRow
            key={camera.id}
            name={camera.name}
            vendorLabel={vendorLabel(camera.vendor)}
            host={cameraHostLabel(camera.vendor, camera.host)}
            tableNames={tableName(camera.tableIds)}
            live={agent?.online ? cameraLiveState(camera) : 'unknown'}
            codec={camera.codec}
            error={camera.lastError}
            audio={cameraAudioState(camera.audio)}
            audioCodec={camera.audioCodec}
          />
        ))}
      </ul>
    </Card>
  );

  const connectBlock = hub ? (
    <div className="cam-connect">
      <Button
        type="primary"
        size="large"
        icon={<LinkOutlined />}
        loading={busy === 'connect'}
        disabled={!beta || !desktop?.available}
        onClick={() => void connectThisPc()}
      >
        {otherPc ? t('cameras.makeThisPc') : t('cameras.connectPc')}
      </Button>
      <Text type="secondary">{otherPc ? t('cameras.notThisPc') : t('cameras.connectHint')}</Text>
      {desktop && !desktop.available && desktop.error && <Alert type="error" showIcon message={desktop.error} />}
    </div>
  ) : oldDesktop ? (
    <Alert type="warning" showIcon message={t('cameras.updateDesktop')} />
  ) : (
    <Alert
      type="info"
      showIcon
      message={t('cameras.needDesktop')}
      action={
        <Link to="/download">
          <Button size="small">{t('cameras.downloadApp')}</Button>
        </Link>
      }
    />
  );

  return (
    <PageTransition>
      <PageHeader
        icon={<VideoCameraOutlined />}
        title={
          <span className="cam-title">
            {t('cameras.title')} <Tag color="gold">{t('cameras.beta')}</Tag>
          </span>
        }
        subtitle={t('cameras.subtitle')}
      />

      {loading ? (
        <Skeleton active paragraph={{ rows: 8 }} />
      ) : loadError ? (
        <Alert
          type="error"
          showIcon
          message={loadError}
          action={<Button onClick={() => void load()}>{t('tables.retry')}</Button>}
        />
      ) : (
        <div className="cam-page">
          <div className="cam-main">
            {!beta && <Alert type="info" showIcon message={t('cameras.betaOff')} />}
            {tokenRevoked && <Alert type="warning" showIcon message={t('cameras.tokenRevoked')} />}

            {!thisPc && (
              <Card className="cam-hero">
                <div className="cam-hero__head">
                  <span className="cam-hero__icon" aria-hidden>
                    <VideoCameraOutlined />
                  </span>
                  <div>
                    <Title level={3}>{t('cameras.heroTitle')}</Title>
                    <Paragraph type="secondary">{t('cameras.heroText')}</Paragraph>
                  </div>
                </div>
                <ol className="cam-steps">
                  {steps.map((step, index) => (
                    <li className="cam-step" key={step.title}>
                      <span className="cam-step__num">{index + 1}</span>
                      <span className="cam-step__icon">{step.icon}</span>
                      <Text strong>{step.title}</Text>
                      <Text type="secondary">{step.text}</Text>
                    </li>
                  ))}
                </ol>
                {connectBlock}
              </Card>
            )}

            {recorderCard}
            {wizardCard}
            {camerasCard}
          </div>

          <aside className="cam-side">
            <Card
              size="small"
              title={
                <span className="cam-card__title">
                  <SendOutlined /> {t('cameras.botTitle')}
                </span>
              }
            >
              {overview?.bot.enabled && overview.bot.username ? (
                <div className="cam-bot">
                  <a href={`https://t.me/${overview.bot.username}`} target="_blank" rel="noopener noreferrer" className="cam-bot__name">
                    @{overview.bot.username}
                  </a>
                  <Text type="secondary">{t('cameras.botOn')}</Text>
                </div>
              ) : (
                <Text type="secondary">{t('cameras.botOff')}</Text>
              )}
              {overview && (
                <Text className="cam-stats">
                  {t('cameras.stats', { videos: overview.stats.videos7d, requested: overview.stats.requested7d })}
                </Text>
              )}
            </Card>

            {agent?.connected && (
              <Card size="small" title={t('cameras.settingsTitle')}>
                <div className="cam-setting">
                  <div className="cam-setting__text">
                    <Text>{t('cameras.recording')}</Text>
                    <Text type="secondary">{t('cameras.recordingHint')}</Text>
                  </div>
                  <Switch
                    checked={agent.enabled}
                    loading={busy === 'settings'}
                    aria-label={t('cameras.recording')}
                    onChange={(enabled) => void updateSettings({ enabled })}
                  />
                </div>
                <div className="cam-setting">
                  <div className="cam-setting__text">
                    <Text>{t('cameras.retention')}</Text>
                    <Text type="secondary">{t('cameras.retentionHint')}</Text>
                  </div>
                  <Select
                    value={agent.retentionDays}
                    style={{ width: 110 }}
                    aria-label={t('cameras.retention')}
                    options={[...new Set<number>([...RETENTION_OPTIONS, agent.retentionDays])]
                      .sort((a, b) => a - b)
                      .map((n) => ({ value: n, label: t('cameras.retentionDays', { n }) }))}
                    onChange={(retentionDays: number) => void updateSettings({ retentionDays })}
                  />
                </div>
              </Card>
            )}

            {thisPc && desktopCams.length === 0 && (
              <Card size="small" title="Hikvision">
                <Text type="secondary">{t('cameras.hikvisionTip')}</Text>
              </Card>
            )}

            <Card
              size="small"
              title={
                <span className="cam-card__title">
                  <SafetyCertificateOutlined /> {t('cameras.securityTitle')}
                </span>
              }
            >
              <Text type="secondary">{t('cameras.securityText')}</Text>
            </Card>
          </aside>
        </div>
      )}

      {hub && desktop && (
        <CameraEditor
          open={editor.open}
          camera={editor.camera}
          preset={editor.preset ?? null}
          vendors={desktop.vendors}
          audioSupported={desktop.audio === true}
          tables={tables}
          hub={hub}
          onClose={() => setEditor({ open: false, camera: null })}
          onSaved={(status) => setDesktop(status)}
        />
      )}
    </PageTransition>
  );
};

export default Cameras;
