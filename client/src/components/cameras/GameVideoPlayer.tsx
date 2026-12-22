import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Spin, Tooltip } from 'antd';
import {
  CaretRightFilled,
  DisconnectOutlined,
  DownloadOutlined,
  LeftOutlined,
  LoadingOutlined,
  ReloadOutlined,
  RightOutlined,
  StopOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { camerasApi, errorMessage } from '../../api';
import { API_BASE_URL } from '../../api/client';
import type { SessionVideo, VideoPlayback, VideoPlaybackUnavailableReason } from '../../types';
import { isAndroidShell } from '../../utils/appShell';
import {
  adjacentPart,
  formatBytes,
  partTimeRange,
  type PlayablePart,
  uploadPercent,
  videoFileName,
  videoParts,
} from '../../utils/cameras';

/** Tayyorlanayotganda holat so'rovi oralig'i */
const POLL_MS = 1500;
/** Ketma-ket tarmoq xatolari — shundan keyin «yuklab bo'lmadi» (bir martalik uzilish kechiriladi) */
const MAX_POLL_FAILURES = 3;
/** Shundan uzoq tayyorlansa — «sekin internet» izohi */
const SLOW_MS = 90_000;

type Preparing = Extract<VideoPlayback, { state: 'preparing' }>;

type Phase =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'preparing'; status: Preparing; since: number }
  | { kind: 'ready'; src: string }
  | { kind: 'unavailable'; reason: VideoPlaybackUnavailableReason }
  | { kind: 'error'; message: string }
  | { kind: 'playError'; src: string };

interface GameVideoPlayerProps {
  video: SessionVideo;
  /** «Yuklab olish» tugmasi (faqat admin) */
  canDownload: boolean;
}

const partRange = (p: PlayablePart) => partTimeRange(p.from, p.to);
const spinner = <Spin indicator={<LoadingOutlined className="game-video__spin" spin />} />;

/**
 * O'yin tarixidagi PLEYER. Video klub kompyuterida turadi: «Ko'rish» bosilganda qism
 * so'raladi, kompyuter uni serverga yuklaydi (foiz ko'rinadi), keyin oddiy `<video>` da
 * oldinga-orqaga o'tkazib ko'riladi (server Range bilan beradi). Ko'rilayotgan qism
 * tugashidan oldin keyingisi tayyorlanadi va o'zi davom etadi. Havola eskirsa — o'sha
 * joydan yangisi bilan davom etadi.
 */
const GameVideoPlayer = ({ video, canDownload }: GameVideoPlayerProps) => {
  const { t } = useTranslation();
  const parts = useMemo(() => videoParts(video), [video]);
  const multiTable = useMemo(() => new Set(parts.map((p) => p.tableName)).size > 1, [parts]);
  const [currentKey, setCurrentKey] = useState<string | null>(null);
  const [active, setActive] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const mediaRef = useRef<HTMLVideoElement>(null);
  const resumeAt = useRef(0);
  const retried = useRef(false);
  const prefetched = useRef(new Set<string>());

  // Birinchi ko'rsa bo'ladigan qism (yozilayotgan video tayyor bo'lsa ro'yxat keyin keladi)
  useEffect(() => {
    if (currentKey && parts.some((p) => p.key === currentKey)) return;
    setCurrentKey(parts.find((p) => p.available)?.key ?? parts[0]?.key ?? null);
  }, [parts, currentKey]);

  const current = parts.find((p) => p.key === currentKey) ?? null;
  const next = adjacentPart(parts, currentKey, 1);
  const prev = adjacentPart(parts, currentKey, -1);
  const { sessionId } = video;
  const clipId = current?.clipId;
  const partIndex = current?.part;
  const playable = current?.available ?? false;

  // Holat so'rovi: tayyor bo'lguncha takrorlanadi; qism almashsa yoki oyna yopilsa — to'xtaydi
  useEffect(() => {
    if (!active || clipId == null || partIndex == null || !playable) return undefined;
    let cancelled = false;
    let timer: number | undefined;
    let failures = 0;
    const since = Date.now();
    const tick = async () => {
      try {
        const { data: status } = await camerasApi.play(sessionId, clipId, partIndex);
        if (cancelled) return;
        failures = 0;
        if (status.state === 'ready') {
          setPhase({ kind: 'ready', src: `${API_BASE_URL}${status.url}` });
        } else if (status.state === 'unavailable') {
          setPhase({ kind: 'unavailable', reason: status.reason });
        } else {
          setPhase({ kind: 'preparing', status, since });
          timer = window.setTimeout(() => void tick(), POLL_MS);
        }
      } catch (err) {
        if (cancelled) return;
        failures += 1;
        if (failures < MAX_POLL_FAILURES) timer = window.setTimeout(() => void tick(), POLL_MS * 2 * failures);
        else setPhase({ kind: 'error', message: errorMessage(err, t('cameras.player_error')) });
      }
    };
    setPhase({ kind: 'loading' });
    void tick();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [active, sessionId, clipId, partIndex, playable, attempt, t]);

  const choose = (key: string) => {
    if (key !== currentKey) {
      resumeAt.current = 0;
      retried.current = false;
      setCurrentKey(key);
      // Shu renderning o'zida: eski qism videosi yangi qism nomi bilan bir lahza ham ochilmasin
      setPhase({ kind: 'loading' });
    }
    setActive(true);
  };

  const retry = () => {
    retried.current = false;
    setAttempt((n) => n + 1);
  };

  const onLoadedMetadata = () => {
    const el = mediaRef.current;
    if (el && resumeAt.current > 0) {
      el.currentTime = Math.min(resumeAt.current, Math.max(0, (el.duration || resumeAt.current) - 1));
      resumeAt.current = 0;
    }
  };

  const onPlaying = () => {
    retried.current = false;
    // Keyingi qism oldindan tayyorlanadi — tugagach kutmasdan davom etadi
    if (next && !prefetched.current.has(next.key)) {
      prefetched.current.add(next.key);
      void camerasApi.play(sessionId, next.clipId, next.part).catch(() => undefined);
    }
  };

  const onEnded = () => {
    if (next) choose(next.key);
  };

  const onError = () => {
    if (phase.kind !== 'ready') return;
    const el = mediaRef.current;
    resumeAt.current = el && Number.isFinite(el.currentTime) ? el.currentTime : 0;
    if (!retried.current) {
      // Havola eskirgan yoki serverdagi nusxa almashgan bo'lishi mumkin — yangisi olinadi
      retried.current = true;
      setAttempt((n) => n + 1);
      return;
    }
    setPhase({ kind: 'playError', src: phase.src });
  };

  if (parts.length === 0) {
    if (video.state !== 'recording' && video.state !== 'processing') return null;
    const recording = video.state === 'recording';
    return (
      <div className="game-video">
        <div className="game-video__stage game-video__stage--note">
          <div className="game-video__center" role="status">
            {recording ? <span className="game-video__rec" aria-hidden /> : spinner}
            <div className="game-video__msg">{t(recording ? 'cameras.player_recording' : 'cameras.player_processing')}</div>
          </div>
        </div>
      </div>
    );
  }

  const src = phase.kind === 'ready' || phase.kind === 'playError' ? phase.src : null;
  const downloadable = canDownload && src != null && current != null && !isAndroidShell();

  const renderStage = () => {
    if (!current) return null;
    if (!current.available) {
      return (
        <div className="game-video__center">
          <StopOutlined className="game-video__icon" />
          <div className="game-video__msg">{t('cameras.player_unavailable_lost')}</div>
        </div>
      );
    }
    switch (phase.kind) {
      case 'idle':
        return (
          <button type="button" className="game-video__poster" onClick={() => choose(current.key)}>
            <span className="game-video__play" aria-hidden>
              <CaretRightFilled />
            </span>
            <span className="game-video__msg">{t('cameras.player_watch')}</span>
            <span className="game-video__sub">
              {[current.tableName, partRange(current), formatBytes(current.sizeBytes)].filter(Boolean).join(' · ')}
            </span>
            <span className="game-video__sub">{t('cameras.player_fromPc')}</span>
          </button>
        );
      case 'loading':
        return <div className="game-video__center">{spinner}</div>;
      case 'preparing': {
        const s = phase.status;
        const percent = uploadPercent(s.received, s.size);
        const slow = s.recorderOnline && Date.now() - phase.since > SLOW_MS;
        const title = !s.recorderOnline
          ? 'player_offline'
          : s.queued
            ? 'player_queued'
            : percent != null
              ? 'player_uploading'
              : 'player_preparing';
        return (
          <div className="game-video__center" role="status" aria-live="polite">
            {s.recorderOnline ? spinner : <DisconnectOutlined className="game-video__icon" />}
            <div className="game-video__msg">{t(`cameras.${title}`)}</div>
            {percent != null && (
              <div className="game-video__progress" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
                <span style={{ width: `${percent}%` }} />
              </div>
            )}
            <div className="game-video__sub">
              {!s.recorderOnline
                ? t('cameras.player_offlineHint')
                : percent != null
                  ? `${percent}% · ${formatBytes(s.received)} / ${formatBytes(s.size)}`
                  : `≈ ${formatBytes(current.sizeBytes)}`}
            </div>
            {slow && <div className="game-video__sub">{t('cameras.player_slow')}</div>}
          </div>
        );
      }
      case 'ready':
        return (
          <video
            key={`${current.key}:${attempt}`}
            ref={mediaRef}
            className="game-video__media"
            src={phase.src}
            controls
            autoPlay
            muted
            playsInline
            preload="auto"
            controlsList="nodownload noremoteplayback"
            // Yuklab olish faqat adminga: boshqalarda brauzerning «Videoni saqlash» menyusi ham yopiq
            onContextMenu={canDownload ? undefined : (e) => e.preventDefault()}
            onLoadedMetadata={onLoadedMetadata}
            onPlaying={onPlaying}
            onEnded={onEnded}
            onError={onError}
          />
        );
      case 'unavailable':
        return (
          <div className="game-video__center">
            <StopOutlined className="game-video__icon" />
            <div className="game-video__msg">{t(`cameras.player_unavailable_${phase.reason}`)}</div>
          </div>
        );
      case 'error':
        return (
          <div className="game-video__center">
            <WarningOutlined className="game-video__icon" />
            <div className="game-video__msg">{t('cameras.player_error')}</div>
            {phase.message !== t('cameras.player_error') && <div className="game-video__sub">{phase.message}</div>}
            <Button size="small" icon={<ReloadOutlined />} onClick={retry}>
              {t('cameras.player_retry')}
            </Button>
          </div>
        );
      case 'playError':
        return (
          <div className="game-video__center">
            <WarningOutlined className="game-video__icon" />
            <div className="game-video__msg">{t('cameras.player_playError')}</div>
            <div className="game-video__sub">{t('cameras.player_playErrorHint')}</div>
            <Button size="small" icon={<ReloadOutlined />} onClick={retry}>
              {t('cameras.player_retry')}
            </Button>
          </div>
        );
      default:
        return null;
    }
  };

  const total = parts.length;
  // Ikki qatorli sarlavha (tor ekranda ham qisqarmaydi): «3/4-qism» / «Stol 1 · 21:37–21:48»
  const captionTitle = current && (total > 1 ? t('cameras.player_partOf', { n: current.index, total }) : current.tableName);
  const captionMeta = current ? [total > 1 ? current.tableName : null, partRange(current)].filter(Boolean).join(' · ') : '';

  return (
    <div className="game-video">
      <div className={`game-video__stage${phase.kind === 'ready' ? ' is-playing' : ''}`}>{renderStage()}</div>

      {current && (
        <div className="game-video__bar">
          {total > 1 && (
            <Tooltip title={t('cameras.player_prev')}>
              <Button
                size="small"
                type="text"
                icon={<LeftOutlined />}
                disabled={!prev}
                aria-label={t('cameras.player_prev')}
                onClick={() => prev && choose(prev.key)}
              />
            </Tooltip>
          )}
          <span className="game-video__caption">
            {captionTitle && <span className="game-video__caption-title">{captionTitle}</span>}
            <span className="game-video__caption-meta">{captionMeta}</span>
          </span>
          {total > 1 && (
            <Tooltip title={t('cameras.player_next')}>
              <Button
                size="small"
                type="text"
                icon={<RightOutlined />}
                disabled={!next}
                aria-label={t('cameras.player_next')}
                onClick={() => next && choose(next.key)}
              />
            </Tooltip>
          )}
          {downloadable && (
            <Button
              size="small"
              icon={<DownloadOutlined />}
              href={`${src}?download=1`}
              download={videoFileName(video.displayCode, current.index)}
              aria-label={t('cameras.player_download')}
            >
              <span className="game-video__download-label">{t('cameras.player_download')}</span>
            </Button>
          )}
        </div>
      )}

      {total > 1 && (
        <div className="game-video__parts" role="group" aria-label={t('cameras.player_parts')}>
          {parts.map((p) => (
            <button
              key={p.key}
              type="button"
              className={`game-video__part${p.key === currentKey ? ' is-active' : ''}`}
              disabled={!p.available}
              title={p.available ? undefined : t('cameras.player_notSaved')}
              aria-pressed={p.key === currentKey}
              onClick={() => choose(p.key)}
            >
              <span className="game-video__part-name">
                {multiTable && p.tableName ? `${p.tableName} · ` : ''}
                {t('cameras.player_part', { n: p.index })}
              </span>
              <span className="game-video__part-time">{partRange(p)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

export default GameVideoPlayer;
