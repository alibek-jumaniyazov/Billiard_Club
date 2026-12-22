import { useState } from 'react';
import { App, Button, Popconfirm, QRCode, Tag, Typography } from 'antd';
import { DeleteOutlined, SendOutlined, VideoCameraOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { camerasApi, errorMessage } from '../../api';
import GameVideoPlayer from '../../components/cameras/GameVideoPlayer';
import type { SessionVideo } from '../../types';
import { botUsernameOf, CLIP_PROBLEM_STATES, clipErrorKey, videoStateColor, videoStateKey } from '../../utils/cameras';
import { formatClock, formatDateTime, formatSeconds } from '../../utils/format';
import '../../styles/cameras.css';

const { Text } = Typography;

interface SessionVideoPanelProps {
  video: SessionVideo;
  /** Faqat admin o'chira (va pleyerdan yuklab ola) oladi */
  canDelete: boolean;
  onDeleted: () => void;
}

/**
 * Chek draweridagi «O'yin videosi» bloki: pleyer (videoni shu yerda ko'rish), kod
 * (nusxalash), bot havolasi QR, stol(lar) bo'yicha yozuv holati, saqlanish muddati.
 * Mijoz QR ni skanerlasa bot kodni o'zi oladi.
 */
const SessionVideoPanel = ({ video, canDelete, onDeleted }: SessionVideoPanelProps) => {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const [deleting, setDeleting] = useState(false);
  const bot = botUsernameOf(video.botLink);
  const usable = video.state !== 'expired' && video.state !== 'unavailable';

  const remove = async () => {
    setDeleting(true);
    try {
      const res = await camerasApi.deleteVideo(video.sessionId);
      message.success(res.message ?? t('cameras.deleted'));
      onDeleted();
    } catch (err) {
      message.error(errorMessage(err, t('common.error')));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <section className="session-video" aria-label={t('cameras.videoTitle')}>
      <div className="session-video__head">
        <span className="session-video__title">
          <VideoCameraOutlined /> {t('cameras.videoTitle')}
        </span>
        <Tag color={videoStateColor(video.state)} style={{ marginInlineEnd: 0 }}>
          {t(videoStateKey(video))}
        </Tag>
      </div>

      {/* Boshqa o'yin ochilsa pleyer holati (tanlangan qism, yuklash) yangidan boshlanadi */}
      <GameVideoPlayer key={video.sessionId} video={video} canDownload={canDelete} />

      {usable && (
        <div className="session-video__body">
          {video.botLink && (
            <div className="session-video__qr">
              <QRCode value={video.botLink} size={116} bordered={false} color="#000" bgColor="#fff" errorLevel="M" />
            </div>
          )}
          <div className="session-video__info">
            <Text type="secondary" className="session-video__label">
              {t('cameras.code')}
            </Text>
            <Text className="session-video__code" copyable={{ text: video.displayCode }}>
              {video.displayCode}
            </Text>
            <Text type="secondary" className="session-video__hint">
              {bot ? t('cameras.codeHint', { bot }) : t('cameras.codeHintNoBot')}
            </Text>
            {video.botLink && (
              <Button size="small" icon={<SendOutlined />} href={video.botLink} target="_blank" rel="noopener noreferrer">
                {t('cameras.openBot')}
              </Button>
            )}
          </div>
        </div>
      )}

      {video.clips.length > 0 && (
        <ul className="session-video__clips">
          {video.clips.map((clip) => {
            const errorKey = clipErrorKey(clip.error);
            const problem = CLIP_PROBLEM_STATES.has(clip.state);
            return (
              <li key={clip.id} className={problem ? 'is-problem' : undefined}>
                <span className="session-video__clip-table">{clip.tableName ?? '—'}</span>
                <span className="session-video__clip-time">
                  {formatClock(clip.startedAt)}–{clip.endedAt ? formatClock(clip.endedAt) : '…'}
                </span>
                <span className="session-video__clip-state">
                  {clip.state === 'recorded'
                    ? `${formatSeconds(clip.recordedSeconds)} · ${t('cameras.clipParts', { n: clip.parts })}`
                    : clip.state === 'recording'
                      ? `${t('cameras.clipState_recording')} · ${formatSeconds(clip.recordedSeconds)}`
                      : t(`cameras.clipState_${clip.state}`)}
                </span>
                {problem && clip.error && (
                  <Text type="secondary" className="session-video__clip-error">
                    {errorKey ? t(errorKey) : clip.error}
                  </Text>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <div className="session-video__foot">
        <span className="session-video__meta">
          {video.expiresAt && video.state !== 'expired' && (
            <Text type="secondary">{t('cameras.keepsUntil', { date: formatDateTime(video.expiresAt) })}</Text>
          )}
          {video.requestCount > 0 && <Text type="secondary">{t('cameras.requested', { n: video.requestCount })}</Text>}
        </span>
        {canDelete && video.state !== 'expired' && (
          <Popconfirm
            title={t('cameras.deleteVideo')}
            description={t('cameras.deleteVideoConfirm')}
            okText={t('cameras.remove')}
            okButtonProps={{ danger: true }}
            cancelText={t('btn.cancel')}
            onConfirm={() => void remove()}
          >
            <Button danger size="small" icon={<DeleteOutlined />} loading={deleting}>
              {t('cameras.deleteVideo')}
            </Button>
          </Popconfirm>
        )}
      </div>
    </section>
  );
};

export default SessionVideoPanel;
