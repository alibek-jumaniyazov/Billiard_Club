import { Tag, Tooltip } from 'antd';
import { VideoCameraOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { SessionVideo } from '../../types';
import { videoStateColor, videoStateKey } from '../../utils/cameras';

/** O'yin videosi belgisi (tarix jadvali va telefon kartalari): tayyor bo'lsa — kod */
const VideoBadge = ({ video }: { video: SessionVideo | undefined }) => {
  const { t } = useTranslation();
  if (!video) return null;
  const stateLabel = t(videoStateKey(video));
  const label = video.state === 'ready' ? video.displayCode : stateLabel;
  return (
    <Tooltip title={`${t('cameras.videoTitle')} · ${stateLabel}`}>
      <Tag
        color={videoStateColor(video.state)}
        icon={<VideoCameraOutlined />}
        className={`video-badge is-${video.state}`}
        style={{ marginInlineEnd: 0, fontVariantNumeric: 'tabular-nums' }}
      >
        {label}
      </Tag>
    </Tooltip>
  );
};

export default VideoBadge;
