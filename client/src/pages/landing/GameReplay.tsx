import {
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import {
  ArrowRightOutlined,
  CaretRightFilled,
  CheckCircleFilled,
  ClockCircleOutlined,
  DesktopOutlined,
  ExpandOutlined,
  FieldTimeOutlined,
  HistoryOutlined,
  InfoCircleOutlined,
  KeyOutlined,
  LockOutlined,
  MobileOutlined,
  PauseOutlined,
  PlayCircleFilled,
  QrcodeOutlined,
  SafetyCertificateOutlined,
  SendOutlined,
  ShareAltOutlined,
  VideoCameraOutlined,
  WifiOutlined,
} from '@ant-design/icons';
import { AnimatePresence, motion, useInView, useReducedMotion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { fadeUp, formatHms, riseCard, SectionHeading, staggerCards } from './shared';
import './replay.css';

/**
 * KAMERALAR (beta) — "o'yin videosi mijozning Telegramida".
 *
 * Yuqorida to'rt bosqichli jonli hikoya: kamera yozadi → chekda QR → mijoz
 * skanerlaydi → video Telegramda. Bosqichlar o'zi almashadi (progress chizig'i),
 * sichqoncha ustida yoki klaviatura fokusida kutib turadi, «pauza» tugmasi bor.
 * Pastda uch mini-karta: kameralarni avtomatik topish, tarixdan qayta ko'rish va
 * video klubda qolishi.
 *
 * Faktlar docs/CAMERAS.md va server/src/modules/cameras bilan bir xil: kod 8
 * belgili (K7M2-Q9XP), uzun o'yin vaqt bo'yicha qismlarga bo'linadi, yozuvlar
 * klub kompyuterida saqlanadi (standart 7 kun).
 *
 * Harakat faqat ekranda ko'rinib turganda yuradi; prefers-reduced-motion —
 * har sahnaning oxirgi (to'liq) kadri statik, avtomatik almashish yo'q.
 */

const CODE = 'K7M2-Q9XP';
/** Kamera ekranidagi soat: 19:42:05 dan */
const CLOCK_START = 19 * 3600 + 42 * 60 + 5;
/** Statik rejim: sahna "tugagan" payt (barcha bosqichlar ko'rinadi, taymer mantiqiy) */
const STILL_MS = 59_000;
const EASE = [0.22, 1, 0.36, 1] as const;
/** Summalar bo'linmasin: "85 000 so'm" bitta satrda */
const NBSP = ' ';

/** Sahna soati (ms): faqat `running` paytida yuradi; har sahna qayta o'rnatilganda noldan */
const useSceneMs = (running: boolean, still: boolean): number => {
  const [ms, setMs] = useState(0);
  useEffect(() => {
    if (!running || still) return undefined;
    let last = performance.now();
    const id = window.setInterval(() => {
      const now = performance.now();
      // Farq OLDINDAN hisoblanadi: yangilagich kechroq chaqirilsa ham `last` allaqachon yangi bo'ladi
      const delta = now - last;
      last = now;
      setMs((value) => value + delta);
    }, 100);
    return () => window.clearInterval(id);
  }, [running, still]);
  return still ? STILL_MS : ms;
};

/* ------------------------------------------------------------- QR (bezak) */

/**
 * Chekdagi QR ko'rinishi: 25×25 modul — uchta qidiruv belgisi, tekislash
 * belgisi, vaqt chiziqlari va barqaror "tasodifiy" modullar. Bezak: hech
 * qanday manzilni kodlamaydi (skanerlansa ham hech qayerga olib bormaydi).
 */
const QR_N = 25;
const QR_PATH = (() => {
  const on: boolean[][] = Array.from({ length: QR_N }, () => Array<boolean>(QR_N).fill(false));
  const fixed: boolean[][] = Array.from({ length: QR_N }, () => Array<boolean>(QR_N).fill(false));
  const mark = (r: number, c: number, value: boolean) => {
    if (r < 0 || c < 0 || r >= QR_N || c >= QR_N) return;
    fixed[r][c] = true;
    on[r][c] = value;
  };
  const finder = (r0: number, c0: number) => {
    for (let r = -1; r <= 7; r += 1) {
      for (let c = -1; c <= 7; c += 1) {
        const inside = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const ring = r === 0 || r === 6 || c === 0 || c === 6;
        const core = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        mark(r0 + r, c0 + c, inside && (ring || core));
      }
    }
  };
  finder(0, 0);
  finder(0, QR_N - 7);
  finder(QR_N - 7, 0);
  for (let r = -2; r <= 2; r += 1) {
    for (let c = -2; c <= 2; c += 1) mark(18 + r, 18 + c, Math.max(Math.abs(r), Math.abs(c)) !== 1);
  }
  for (let i = 8; i < QR_N - 8; i += 1) {
    mark(6, i, i % 2 === 0);
    mark(i, 6, i % 2 === 0);
  }
  let seed = 0x2545f491;
  const random = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 4294967296;
  };
  let d = '';
  for (let r = 0; r < QR_N; r += 1) {
    for (let c = 0; c < QR_N; c += 1) {
      if (fixed[r][c] ? on[r][c] : random() > 0.5) d += `M${c} ${r}h1v1h-1z`;
    }
  }
  return d;
})();

const FakeQr = () => (
  <svg className="lp-rp-qr" viewBox="-2 -2 29 29" shapeRendering="crispEdges" aria-hidden focusable="false">
    <rect x="-2" y="-2" width="29" height="29" fill="#fff" />
    <path d={QR_PATH} fill="#17140f" />
  </svg>
);

/* ------------------------------------------------- Stol (yuqoridan ko'rinish) */

/** Piramida (oq sharlar) va zarbadan keyingi joylari; qizil — biluvchi shar */
const RACK: ReadonlyArray<readonly [number, number]> = [
  [206, 90], [215, 85], [215, 95], [224, 80], [224, 90], [224, 100], [233, 75], [233, 85], [233, 95], [233, 105],
];
const SCATTER: ReadonlyArray<readonly [number, number]> = [
  [194, 66], [240, 60], [252, 114], [222, 130], [266, 86], [204, 116], [276, 50], [246, 94], [284, 128], [216, 44],
];
const CUE_FROM = [100, 90] as const;
const CUE_TO = [178, 101] as const;
const POCKETS = [[24, 24], [160, 21], [296, 24], [24, 156], [160, 159], [296, 156]] as const;

const Ball = ({ x, y, fill }: { x: number; y: number; fill: string }) => (
  <>
    <circle cx={x} cy={y} r="5.2" fill={fill} />
    <circle cx={x - 1.6} cy={y - 1.7} r="1.5" fill="#fff" opacity="0.55" />
  </>
);

const TableArt = ({ broken, cue = false }: { broken: boolean; cue?: boolean }) => {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const shift = (from: readonly [number, number], to: readonly [number, number]) =>
    broken ? `translate(${to[0] - from[0]}px, ${to[1] - from[1]}px)` : undefined;
  return (
    <svg
      className={`lp-rp-table${broken ? ' is-broken' : ''}`}
      viewBox="0 0 320 180"
      preserveAspectRatio="xMidYMid meet"
      aria-hidden
      focusable="false"
    >
      <defs>
        <radialGradient id={`${id}-felt`} cx="0.5" cy="0.45" r="0.75">
          <stop offset="0" stopColor="#2b8a58" />
          <stop offset="1" stopColor="#11492f" />
        </radialGradient>
        <linearGradient id={`${id}-wood`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#6a4428" />
          <stop offset="1" stopColor="#3b2414" />
        </linearGradient>
        <linearGradient id={`${id}-cue`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#3b2414" />
          <stop offset="0.8" stopColor="#d9c39a" />
          <stop offset="1" stopColor="#f3efe6" />
        </linearGradient>
      </defs>
      <rect x="4" y="4" width="312" height="172" rx="18" fill={`url(#${id}-wood)`} />
      <rect x="22" y="22" width="276" height="136" rx="6" fill={`url(#${id}-felt)`} />
      <g fill="#e9dcc0" opacity="0.55">
        {[78, 132, 188, 242].map((x) => (
          <g key={x}>
            <circle cx={x} cy="13" r="1.6" />
            <circle cx={x} cy="167" r="1.6" />
          </g>
        ))}
        {[66, 114].map((y) => (
          <g key={y}>
            <circle cx="13" cy={y} r="1.6" />
            <circle cx="307" cy={y} r="1.6" />
          </g>
        ))}
      </g>
      <line x1="84" y1="22" x2="84" y2="158" stroke="#fff" strokeOpacity="0.08" />
      {POCKETS.map(([cx, cy]) => (
        <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r="8" fill="#050807" />
      ))}
      {RACK.map((pos, i) => (
        <g key={pos.join('-')} className="lp-rp-ball" style={{ transform: shift(pos, SCATTER[i]), transitionDelay: `${380 + i * 22}ms` }}>
          <Ball x={pos[0]} y={pos[1]} fill="#f2efe6" />
        </g>
      ))}
      <g className="lp-rp-ball is-cue" style={{ transform: shift(CUE_FROM, CUE_TO) }}>
        <Ball x={CUE_FROM[0]} y={CUE_FROM[1]} fill="#d23b30" />
      </g>
      {cue && <line className="lp-rp-cue" x1="12" y1="98" x2="91" y2="91" stroke={`url(#${id}-cue)`} strokeWidth="3.2" strokeLinecap="round" />}
    </svg>
  );
};

/* ----------------------------------------------------------------- Sahnalar */

interface SceneProps {
  /** Soat yursinmi (ekranda, pauza emas) */
  running: boolean;
  /** Harakat cheklangan — oxirgi kadr statik */
  still: boolean;
}

/** 1. Stol ochildi — kamera yozadi */
const CameraScene = ({ running, still }: SceneProps) => {
  const { t } = useTranslation();
  const ms = useSceneMs(running, still);
  const on = ms >= 1000;
  const played = on ? Math.floor((ms - 1000) / 1000) : 0;
  return (
    <div className={`lp-rp-cam${on ? ' is-on' : ''}`}>
      <div className="lp-rp-cam__view">
        <TableArt broken={ms >= 1900} cue />
        <span className="lp-rp-osd is-tl">
          <i className="lp-rp-rec" />
          {on ? 'REC' : 'LIVE'}
        </span>
        <span className="lp-rp-osd is-tr">{formatHms(CLOCK_START + Math.floor(ms / 1000))}</span>
        <span className="lp-rp-osd is-sub">CAM 03</span>
      </div>
      <div className="lp-rp-cam__panel">
        <span className="lp-rp-cam__dot" />
        <span className="lp-rp-cam__name">
          <strong>{t('landing.replayCam')}</strong>
          <small>{on ? t('landing.replayBusy') : t('landing.replayFree')}</small>
        </span>
        <time>{formatHms(played)}</time>
        {on ? (
          <span className="lp-rp-cam__rec">
            <VideoCameraOutlined /> {t('landing.replayRec')}
          </span>
        ) : (
          <span className="lp-rp-cam__start">
            {t('landing.replayStart')}
            {ms >= 450 && <i className="lp-rp-tap" />}
          </span>
        )}
      </div>
    </div>
  );
};

/** 2. O'yin tugadi — chekda QR kod */
const ReceiptScene = ({ running, still }: SceneProps) => {
  const { t } = useTranslation();
  const ms = useSceneMs(running, still);
  return (
    <div className="lp-rp-print">
      <div className="lp-rp-print__head" />
      <div className="lp-rp-print__out">
        <div className={`lp-rp-receipt${ms >= 250 ? '' : ' is-pending'}`}>
          <div className="lp-rp-receipt__title">{t('landing.replayReceiptTitle')}</div>
          <dl>
            <div>
              <dt>{t('landing.replayReceiptTable')}</dt>
              <dd>{t('landing.replayCam')}</dd>
            </div>
            <div>
              <dt>{t('landing.replayReceiptTime')}</dt>
              <dd>19:42–21:07</dd>
            </div>
            <div>
              <dt>{t('landing.replayReceiptDuration')}</dt>
              <dd>01:25:00</dd>
            </div>
            <div className="is-total">
              <dt>{t('landing.replayReceiptTotal')}</dt>
              <dd>{t('landing.replayMoney', { amount: `85${NBSP}000` })}</dd>
            </div>
          </dl>
          <div className={`lp-rp-receipt__video${ms >= 2300 && !still ? ' is-glow' : ''}`}>
            <FakeQr />
            <div>
              <small>{t('landing.replayReceiptVideo')}</small>
              <strong>{CODE}</strong>
              <span>{t('landing.replayReceiptHint')}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

/** 3. Mijoz skanerlaydi */
const ScanScene = ({ running, still }: SceneProps) => {
  const { t } = useTranslation();
  const ms = useSceneMs(running, still);
  const locked = ms >= 1400;
  const tapped = ms >= 3000;
  return (
    <div className="lp-rp-phone">
      <div className="lp-rp-phone__screen lp-rp-scan">
        <div className="lp-rp-scan__feed">
          <div className="lp-rp-scan__paper">
            <FakeQr />
            <strong>{CODE}</strong>
          </div>
        </div>
        <span className={`lp-rp-scan__frame${locked ? ' is-locked' : ''}`}>
          <i />
          <i />
          <i />
          <i />
        </span>
        {!locked && <span className="lp-rp-scan__line" />}
        <AnimatePresence>
          {ms >= 1800 && (
            <motion.div
              className={`lp-rp-scan__banner${tapped ? ' is-tapped' : ''}`}
              initial={{ opacity: 0, y: -36 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ type: 'spring', stiffness: 300, damping: 24 }}
            >
              <span className="lp-rp-scan__app">
                <SendOutlined />
              </span>
              <span className="lp-rp-scan__text">
                <strong>{t('landing.replayScanOpen')}</strong>
                <small>
                  {t('landing.replayReceiptVideo')} · {t('landing.replayBot')}
                </small>
              </span>
              {tapped && !still && <i className="lp-rp-tap" />}
            </motion.div>
          )}
        </AnimatePresence>
        <span className="lp-rp-scan__shutter" />
      </div>
    </div>
  );
};

/** Chat pufakchasi: pastdan chiqadi, qolganlari silliq yuqoriga suriladi */
const BUBBLE = {
  layout: 'position' as const,
  initial: { opacity: 0, y: 14, scale: 0.97 },
  animate: { opacity: 1, y: 0, scale: 1 },
  exit: { opacity: 0, scale: 0.97, transition: { duration: 0.15 } },
  transition: { type: 'spring' as const, stiffness: 320, damping: 30 },
};

/** 4. Video — Telegramda (bot javobi: o'yin kartasi, qism tugmalari, video) */
const ChatScene = ({ running, still }: SceneProps) => {
  const { t } = useTranslation();
  const ms = useSceneMs(running, still);
  const at = (time: number) => ms >= time;
  const part = (n: number, range: string) => `${t('landing.replayChatPart', { n })} · ${range}`;
  return (
    <div className="lp-rp-phone">
      <div className="lp-rp-phone__screen lp-rp-chat">
        <header className="lp-rp-chat__head">
          <span className="lp-rp-chat__avatar">
            <PlayCircleFilled />
          </span>
          <span>
            <strong>{t('landing.replayReceiptVideo')}</strong>
            <small>{t('landing.replayBot')}</small>
          </span>
        </header>
        <div className="lp-rp-chat__feed">
          <AnimatePresence initial={false}>
            {at(300) && (
              <motion.div key="code" {...BUBBLE} className="lp-rp-msg is-out">
                <code>{CODE}</code>
                <time>21:08</time>
              </motion.div>
            )}
            {at(900) && !at(1700) && (
              <motion.div key="typing" {...BUBBLE} className="lp-rp-msg is-in is-typing">
                <i />
                <i />
                <i />
              </motion.div>
            )}
            {at(1700) && (
              <motion.div key="card" {...BUBBLE} className="lp-rp-msg is-in">
                <p>
                  <b>
                    {t('landing.replayChatTable')}: {t('landing.replayCam')}
                  </b>
                </p>
                <p>
                  <ClockCircleOutlined /> 19:42–21:07 · 01:25:00
                </p>
                <p>
                  <KeyOutlined /> {t('landing.replayChatCode')}: <code>{CODE}</code>
                </p>
                <p>
                  <VideoCameraOutlined /> {t('landing.replayChatVideo', { n: 2, time: '01:25:00' })}
                </p>
                <p className="lp-rp-msg__ask">{t('landing.replayChatPick')}</p>
              </motion.div>
            )}
            {at(2300) && (
              <motion.div key="keys" {...BUBBLE} className="lp-rp-keys">
                <span className={at(3400) ? 'is-pressed' : undefined}>
                  <CaretRightFilled /> {part(1, '19:42–20:25')}
                </span>
                <span>
                  <CaretRightFilled /> {part(2, '20:25–21:07')}
                </span>
              </motion.div>
            )}
            {at(4000) && (
              <motion.div key="video" {...BUBBLE} className="lp-rp-msg is-in is-video">
                <div className={`lp-rp-video${at(4600) ? ' is-playing' : ''}`}>
                  <TableArt broken />
                  <span className="lp-rp-video__dur">43:00</span>
                  <PlayCircleFilled className="lp-rp-video__play" />
                  <span className="lp-rp-video__bar">
                    <i />
                  </span>
                </div>
                <p>{t('landing.replayChatPartOf', { n: 1, total: 2 })} · 19:42–20:25</p>
                <span className={`lp-rp-video__share${at(5800) ? ' is-pressed' : ''}`}>
                  <ShareAltOutlined />
                </span>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
        <AnimatePresence>
          {at(6100) && (
            <motion.div
              key="toast"
              className="lp-rp-toast"
              style={{ x: '-50%' }}
              initial={{ opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.35, ease: EASE }}
            >
              <CheckCircleFilled /> {t('landing.replayChatShared')}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
};

const STEPS = [
  { key: 'replayStep1', icon: <VideoCameraOutlined />, ms: 5600, Scene: CameraScene },
  { key: 'replayStep2', icon: <QrcodeOutlined />, ms: 5200, Scene: ReceiptScene },
  { key: 'replayStep3', icon: <MobileOutlined />, ms: 4800, Scene: ScanScene },
  { key: 'replayStep4', icon: <SendOutlined />, ms: 8400, Scene: ChatScene },
] as const;

/** Bosqichlar ro'yxatida klaviatura: o'qlar, Home, End */
const KEY_DELTA: Record<string, number> = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 };

/* -------------------------------------------------------------- Mini-kartalar */

const BLIPS = [
  [30, 30, 0.6],
  [68, 26, 1.3],
  [62, 70, 2],
] as const;

/** Kameralarni dastur o'zi topadi: radar → videoregistrator → 8 kanal stollarga */
const FindVisual = () => {
  const { t } = useTranslation();
  return (
    <div className="lp-rp-find" aria-hidden>
      <div className="lp-rp-find__radar">
        <span className="lp-rp-find__sweep" />
        {BLIPS.map(([x, y, d]) => (
          <i key={d} style={{ '--x': `${x}%`, '--y': `${y}%`, '--d': `${d}s` } as CSSProperties} />
        ))}
        <span className="lp-rp-find__core">
          <VideoCameraOutlined />
        </span>
      </div>
      <div className="lp-rp-find__grid">
        {Array.from({ length: 8 }, (_, i) => (
          <span key={i} style={{ '--i': i } as CSSProperties}>
            <CheckCircleFilled />
          </span>
        ))}
      </div>
      <div className="lp-rp-find__status">
        <span className="is-s1">
          <WifiOutlined /> {t('landing.replayCard1Searching')}
        </span>
        <span className="is-s2">
          <CheckCircleFilled /> {t('landing.replayCard1Found')}
        </span>
        <span className="is-s3">
          <CheckCircleFilled /> {t('landing.replayCard1Linked')}
        </span>
      </div>
    </div>
  );
};

/** O'yinlar tarixi → «Videoni ko'rish»: pleyer, qismlar va avtomatik keyingi qism */
const HistoryVisual = () => {
  const { t } = useTranslation();
  return (
    <div className="lp-rp-hist" aria-hidden>
      <div className="lp-rp-hist__label">{t('landing.replayCard2History')}</div>
      <div className="lp-rp-hist__row">
        <span className="lp-rp-hist__meta">
          <strong>{t('landing.replayCam')}</strong>
          <small>19:42–21:07</small>
        </span>
        <em>
          <PlayCircleFilled /> {t('landing.replayCard2Watch')}
        </em>
      </div>
      <div className="lp-rp-hist__player">
        <div className="lp-rp-hist__screen">
          <TableArt broken />
        </div>
        <div className="lp-rp-hist__controls">
          <CaretRightFilled />
          <span className="lp-rp-hist__track">
            <i />
          </span>
          <ExpandOutlined />
        </div>
        <div className="lp-rp-hist__parts">
          <span className="is-p1">{t('landing.replayChatPart', { n: 1 })}</span>
          <span className="is-p2">{t('landing.replayChatPart', { n: 2 })}</span>
        </div>
      </div>
    </div>
  );
};

/** Video klub kompyuterida qoladi; mijozga faqat kod bilan, so'ralgan qism */
const VaultVisual = () => {
  const { t } = useTranslation();
  return (
    <div className="lp-rp-vault" aria-hidden>
      <div className="lp-rp-vault__node">
        <span className="lp-rp-vault__icon">
          <DesktopOutlined />
        </span>
        <strong>{t('landing.replayCard3Pc')}</strong>
        <small>
          <FieldTimeOutlined /> {t('landing.replayCard3Days')}
        </small>
      </div>
      <div className="lp-rp-vault__link">
        <span className="lp-rp-vault__packet" />
        <span className="lp-rp-vault__lock">
          <LockOutlined />
        </span>
      </div>
      <div className="lp-rp-vault__node">
        <span className="lp-rp-vault__icon">
          <MobileOutlined />
        </span>
        <strong>{t('landing.replayCard3Code')}</strong>
        <small>
          <KeyOutlined /> {CODE}
        </small>
      </div>
    </div>
  );
};

const CARDS = [
  { key: 'replayCard1', icon: <WifiOutlined />, Visual: FindVisual },
  { key: 'replayCard2', icon: <HistoryOutlined />, Visual: HistoryVisual },
  { key: 'replayCard3', icon: <SafetyCertificateOutlined />, Visual: VaultVisual },
] as const;

/* -------------------------------------------------------------------- Bo'lim */

const GameReplay = () => {
  const { t } = useTranslation();
  const reduce = useReducedMotion() ?? false;
  const storyRef = useRef<HTMLDivElement>(null);
  const cardsRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const inView = useInView(storyRef, { amount: 0.3 });
  const cardsInView = useInView(cardsRef, { amount: 0.25 });
  const [active, setActive] = useState(0);
  const [run, setRun] = useState(0);
  const [hover, setHover] = useState(false);
  const [keyFocus, setKeyFocus] = useState(false);
  const [stopped, setStopped] = useState(false);

  const playing = inView && !reduce && !stopped;
  const advancing = playing && !hover && !keyFocus;

  const go = (index: number, focus = false) => {
    const next = (index + STEPS.length) % STEPS.length;
    setActive(next);
    setRun((value) => value + 1);
    if (focus) tabRefs.current[next]?.focus();
  };

  const onTabsKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const delta = KEY_DELTA[event.key];
    if (delta) {
      event.preventDefault();
      go(active + delta, true);
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      go(event.key === 'Home' ? 0 : STEPS.length - 1, true);
    }
  };
  const onPointerEnter = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse') setHover(true);
  };
  /* Klaviatura fokusi bosqichlar ichida bo'lsa — avtomatik almashish kutadi */
  const onFocus = (event: FocusEvent<HTMLDivElement>) => {
    let visible = true;
    try {
      visible = (event.target as Element).matches(':focus-visible');
    } catch {
      /* eski brauzer: :focus-visible yo'q — fokusni klaviaturadan deb hisoblaymiz */
    }
    if (visible) setKeyFocus(true);
  };
  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setKeyFocus(false);
  };

  const current = STEPS[active];
  const Scene = current.Scene;
  const storyClass = ['lp-rp-story', playing && 'is-playing', advancing && 'is-advancing', reduce && 'is-still']
    .filter(Boolean)
    .join(' ');

  return (
    <section id="cameras" className="lp-section lp-rp">
      <div className="lp-container">
        <SectionHeading
          overline={t('landing.replayOverline')}
          title={t('landing.replayTitle')}
          subtitle={t('landing.replaySubtitle')}
        />

        <motion.div
          ref={storyRef}
          className={storyClass}
          variants={fadeUp}
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true, amount: 0.15 }}
          onPointerEnter={onPointerEnter}
          onPointerLeave={() => setHover(false)}
          onFocus={onFocus}
          onBlur={onBlur}
        >
          <div
            className="lp-rp-steps"
            role="tablist"
            aria-label={t('landing.replayStepsAria')}
            aria-orientation="vertical"
            onKeyDown={onTabsKey}
          >
            {STEPS.map((step, i) => {
              const selected = i === active;
              return (
                <button
                  key={step.key}
                  ref={(el) => {
                    tabRefs.current[i] = el;
                  }}
                  type="button"
                  role="tab"
                  id={`lp-rp-tab-${i}`}
                  aria-selected={selected}
                  aria-controls="lp-rp-panel"
                  tabIndex={selected ? 0 : -1}
                  className={`lp-rp-step${selected ? ' is-active' : ''}${i < active ? ' is-done' : ''}`}
                  onClick={() => go(i)}
                >
                  <span className="lp-rp-step__icon" aria-hidden>
                    {step.icon}
                  </span>
                  <span className="lp-rp-step__num" aria-hidden>
                    {String(i + 1).padStart(2, '0')}
                  </span>
                  <span className="lp-rp-step__body">
                    <strong>{t(`landing.${step.key}Title`)}</strong>
                    <span>{t(`landing.${step.key}Desc`)}</span>
                  </span>
                  <span className="lp-rp-step__bar" aria-hidden>
                    {selected && !reduce && (
                      <i key={run} style={{ animationDuration: `${step.ms}ms` }} onAnimationEnd={() => go(active + 1)} />
                    )}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Telefonda: faol bosqich matni sahna ostida (ro'yxatda faqat raqamlar) */}
          <div className="lp-rp-caption" aria-hidden>
            <strong>{t(`landing.${current.key}Title`)}</strong>
            <p>{t(`landing.${current.key}Desc`)}</p>
          </div>

          <div className="lp-rp-stage" id="lp-rp-panel" role="tabpanel" aria-labelledby={`lp-rp-tab-${active}`}>
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={`${active}-${run}`}
                className="lp-rp-scene"
                aria-hidden
                initial={{ opacity: 0, y: 16, scale: 0.985 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -12, scale: 0.985 }}
                transition={{ duration: 0.45, ease: EASE }}
              >
                <Scene running={playing} still={reduce} />
              </motion.div>
            </AnimatePresence>
            {!reduce && (
              <button
                type="button"
                className="lp-rp-toggle"
                aria-pressed={stopped}
                aria-label={stopped ? t('landing.replayPlay') : t('landing.replayPause')}
                title={stopped ? t('landing.replayPlay') : t('landing.replayPause')}
                onClick={() => setStopped((value) => !value)}
              >
                {stopped ? <CaretRightFilled /> : <PauseOutlined />}
              </button>
            )}
          </div>
        </motion.div>

        <motion.div
          ref={cardsRef}
          className={`lp-rp-cards${cardsInView && !reduce ? ' is-live' : ''}`}
          variants={staggerCards}
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true, amount: 0.15 }}
        >
          {CARDS.map(({ key, icon, Visual }) => (
            <motion.article key={key} className="lp-rp-card" variants={riseCard}>
              <div className="lp-rp-card__visual">
                <Visual />
              </div>
              <h3>
                <span className="lp-rp-card__icon" aria-hidden>
                  {icon}
                </span>
                {t(`landing.${key}Title`)}
              </h3>
              <p>{t(`landing.${key}Desc`)}</p>
            </motion.article>
          ))}
        </motion.div>

        <motion.div
          className="lp-rp-foot"
          variants={fadeUp}
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true, amount: 0.6 }}
        >
          <p>
            <InfoCircleOutlined aria-hidden />
            <span>{t('landing.replayNote')}</span>
          </p>
          <a className="lp-text-link" href="#contact">
            {t('landing.replayCta')} <ArrowRightOutlined />
          </a>
        </motion.div>
      </div>
    </section>
  );
};

export default GameReplay;
