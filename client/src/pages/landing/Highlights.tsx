import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from 'antd';
import {
  ApiOutlined,
  ArrowRightOutlined,
  BarChartOutlined,
  BulbFilled,
  CheckCircleFilled,
  CloseCircleFilled,
  CloudSyncOutlined,
  DesktopOutlined,
  DisconnectOutlined,
  FileDoneOutlined,
  SendOutlined,
  UserOutlined,
  WifiOutlined,
} from '@ant-design/icons';
import { AnimatePresence, motion, useInView, useReducedMotion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { BrandLogo } from '../../components/ui';
import { slideFrom, stagger } from './shared';

/**
 * Klubni ajratib turuvchi imkoniyatlar — har biri jonli mini-illyustratsiya
 * bilan: egaga Telegram bot (hisobot va darhol xabarlar), chiroqni avtomatik
 * boshqarish, oflayn rejim va har qanday qurilmada ishlash.
 */

/** Avtomatik almashuvchi holat — `reduce` rejimida to'xtaydi (statik ko'rinish) */
const useCycle = (periodMs: number, paused: boolean): boolean => {
  const [on, setOn] = useState(true);
  useEffect(() => {
    if (paused) return;
    const id = window.setInterval(() => setOn((v) => !v), periodMs);
    return () => window.clearInterval(id);
  }, [periodMs, paused]);
  return on;
};

const Bullet = ({ children }: { children: ReactNode }) => (
  <li>
    <CheckCircleFilled aria-hidden />
    <span>{children}</span>
  </li>
);

/* ------------------------------------------- Egaga Telegram bot illyustratsiyasi */

/**
 * Bot xabarlari birin-ketin keladi (haqiqiy bot matnlari asosida:
 * server/src/modules/owner-telegram): ertalabki hisobot, bekor qilingan o'yin,
 * smena yopilishi va /hozir buyrug'i. Faqat ekranda ko'rinib turganda yuradi;
 * harakat cheklangan bo'lsa — hammasi statik.
 */
const OWNER_FEED = ['report', 'cancel', 'shift', 'ask', 'now'] as const;
type OwnerMessage = (typeof OWNER_FEED)[number];
/** Xabarlar orasidagi pauza (ms); oxirgisidan keyin tasma tozalanib, qaytadan */
const OWNER_GAP = 1900;
const OWNER_HOLD = 4200;
const NBSP = '\u00a0';

const OwnerBotDemo = () => {
  const { t } = useTranslation();
  const reduce = useReducedMotion();
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { amount: 0.35 });
  const [count, setCount] = useState(1);
  const shown = reduce ? OWNER_FEED.length : count;

  useEffect(() => {
    if (reduce || !inView) return undefined;
    const done = count >= OWNER_FEED.length;
    const delay = done ? OWNER_HOLD : count === 0 ? 450 : OWNER_GAP;
    const id = window.setTimeout(() => setCount(done ? 0 : count + 1), delay);
    return () => window.clearTimeout(id);
  }, [count, inView, reduce]);

  const money = (amount: string) => t('landing.replayMoney', { amount: amount.replace(/ /g, NBSP) });
  const table = (n: number) => `${t('common.table')} ${n}`;

  const render = (id: OwnerMessage): ReactNode => {
    switch (id) {
      case 'report':
        return (
          <div className="lp-ob-msg is-report">
            <div className="lp-ob-msg__head">
              <BarChartOutlined aria-hidden />
              <strong>{t('landing.ownerBotReport')}</strong>
              <time>09:00</time>
            </div>
            <div className="lp-ob-kpi">
              <span>{t('landing.ownerBotRevenue')}</span>
              <strong>{money('4 850 000')}</strong>
            </div>
            <div className="lp-ob-split" aria-hidden>
              <i className="is-c1" style={{ flexGrow: 58 }} />
              <i className="is-c2" style={{ flexGrow: 30 }} />
              <i className="is-c3" style={{ flexGrow: 12 }} />
            </div>
            <ul className="lp-ob-legend">
              <li className="is-c1">{t('landing.ownerBotCash')}</li>
              <li className="is-c2">{t('landing.ownerBotCard')}</li>
              <li className="is-c3">{t('landing.ownerBotTransfer')}</li>
            </ul>
            <div className="lp-ob-row">
              <span>
                {t('landing.ownerBotGames')}: <b>38</b>
              </span>
              <span>
                {t('landing.ownerBotTopTable')}: <b>{table(5)}</b>
              </span>
            </div>
            <div className="lp-ob-ok">
              <CheckCircleFilled aria-hidden /> {t('landing.ownerBotShiftOk')}
            </div>
          </div>
        );
      case 'cancel':
        return (
          <div className="lp-ob-msg is-alert">
            <div className="lp-ob-msg__head">
              <CloseCircleFilled aria-hidden />
              <strong>{t('landing.ownerBotCancelTitle')}</strong>
              <time>14:26</time>
            </div>
            <p>
              {table(3)} · {t('landing.replayMinutes', { n: 42 })}
            </p>
            <p>
              {t('landing.ownerBotCancelSum')}: <b>{money('63 000')}</b>
            </p>
            <p className="lp-ob-msg__who">
              <UserOutlined aria-hidden /> {t('landing.ownerBotCashierName')} · {t('landing.ownerBotCashier')}
            </p>
          </div>
        );
      case 'shift':
        return (
          <div className="lp-ob-msg is-warn">
            <div className="lp-ob-msg__head">
              <FileDoneOutlined aria-hidden />
              <strong>{t('landing.ownerBotShiftTitle')}</strong>
              <time>23:02</time>
            </div>
            <p>
              {t('landing.ownerBotShiftCollected')}: <b>{money('2 340 000')}</b>
            </p>
            <p>
              {t('landing.ownerBotShiftDiff')}: <b className="is-neg">−{money('20 000')}</b>
            </p>
          </div>
        );
      case 'ask':
        return (
          <div className="lp-ob-msg is-out">
            <code>/hozir</code>
          </div>
        );
      default:
        return (
          <div className="lp-ob-msg is-now">
            <div className="lp-ob-tables" aria-hidden>
              {Array.from({ length: 8 }, (_, i) => (
                <i key={i} className={i < 5 ? 'is-busy' : undefined} />
              ))}
            </div>
            <p>{t('landing.ownerBotNow', { busy: 5, free: 3 })}</p>
          </div>
        );
    }
  };

  return (
    <div ref={ref} className={`lp-ownerbot-demo${reduce ? ' is-static' : ''}`}>
      <div className="lp-ownerbot-demo__head">
        <span className="lp-ownerbot-demo__avatar">
          <BrandLogo size={22} />
        </span>
        <span className="lp-ownerbot-demo__title">
          <strong>Billiard Club</strong>
          <small>{t('landing.replayBot')}</small>
        </span>
        <SendOutlined className="lp-ownerbot-demo__tg" aria-hidden />
      </div>
      <div className="lp-ownerbot-demo__feed">
        <AnimatePresence initial={false}>
          {OWNER_FEED.slice(0, shown).map((id) => (
            <motion.div
              key={id}
              className={`lp-ob-item${id === 'ask' ? ' is-out' : ''}`}
              layout="position"
              initial={{ opacity: 0, y: 18, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, transition: { duration: 0.3 } }}
              transition={{ type: 'spring', stiffness: 260, damping: 28 }}
            >
              {render(id)}
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </div>
  );
};

/* --------------------------------------------------- Chiroq illyustratsiyasi */

const LightDemo = () => {
  const { t } = useTranslation();
  const reduce = useReducedMotion();
  const [manual, setManual] = useState<boolean | null>(null);
  const auto = useCycle(3600, !!reduce || manual !== null);
  const on = manual ?? auto;

  return (
    <div className={`lp-light-demo${on ? ' is-on' : ''}`}>
      <div className="lp-light-demo__lamp" aria-hidden>
        <span className="lp-light-demo__cord" />
        <span className="lp-light-demo__shade" />
        <span className="lp-light-demo__beam" />
      </div>
      <div className="lp-light-demo__table" aria-hidden>
        <span className="lp-light-demo__felt">
          <i className="b1" />
          <i className="b2" />
          <i className="b3" />
          <i className="cue" />
        </span>
      </div>
      <div className="lp-light-demo__panel">
        <div className="lp-light-demo__state">
          <BulbFilled aria-hidden />
          <div>
            <strong>{t('common.table')} 3</strong>
            <span>{on ? t('landing.lightsDemoOn') : t('landing.lightsDemoOff')}</span>
          </div>
        </div>
        <button type="button" className="lp-light-demo__btn" onClick={() => setManual(!on)}>
          {on ? t('landing.lightsDemoEnd') : t('landing.lightsDemoStart')}
        </button>
      </div>
      <ul className="lp-light-demo__log" aria-live="polite">
        <li>
          <time>19:42:05</time> {on ? t('landing.lightsLogStart') : t('landing.lightsLogEnd')}
        </li>
        <li>
          <time>19:42:05</time> {on ? t('landing.lightsLogOn') : t('landing.lightsLogOff')}
        </li>
      </ul>
    </div>
  );
};

/* --------------------------------------------------- Oflayn illyustratsiyasi */

const OfflineDemo = () => {
  const { t } = useTranslation();
  const reduce = useReducedMotion();
  const online = useCycle(4200, !!reduce);
  const items = ['offlineQ1', 'offlineQ2', 'offlineQ3'];

  return (
    <div className={`lp-offline-demo${online ? ' is-online' : ''}`}>
      <div className="lp-offline-demo__status">
        {online ? <WifiOutlined aria-hidden /> : <DisconnectOutlined aria-hidden />}
        <strong>{online ? t('landing.offlineOnline') : t('landing.offlineOffline')}</strong>
        <span>{online ? t('landing.offlineSynced') : t('landing.offlineQueued', { n: items.length })}</span>
      </div>
      <ul className="lp-offline-demo__queue">
        {items.map((k, i) => (
          <li key={k} style={{ transitionDelay: `${online ? i * 0.25 : 0}s` }}>
            <span className="lp-offline-demo__dot" aria-hidden />
            <span>{t(`landing.${k}`)}</span>
            <em>{online ? t('landing.offlineSent') : t('landing.offlineWaiting')}</em>
          </li>
        ))}
      </ul>
      <div className="lp-offline-demo__timer">
        <span>{t('landing.offlineTimer')}</span>
        <strong>01:12:05</strong>
      </div>
    </div>
  );
};

/* ------------------------------------------------ Qurilmalar illyustratsiyasi */

const DevicesDemo = () => (
  <div className="lp-devices-demo" aria-hidden>
    <div className="lp-devices-demo__laptop">
      <div className="lp-devices-demo__screen">
        {Array.from({ length: 8 }, (_, i) => (
          <span key={i} className={i % 3 === 2 ? 'is-free' : i === 4 ? 'is-paused' : 'is-busy'} />
        ))}
      </div>
      <div className="lp-devices-demo__base" />
    </div>
    <div className="lp-devices-demo__phone">
      <div className="lp-devices-demo__phone-screen">
        <i />
        <i />
        <i />
        <i />
      </div>
    </div>
  </div>
);

/* ------------------------------------------------------------------ Bo'lim */

const Highlights = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();

  const rows: {
    id: string;
    icon: ReactNode;
    key: string;
    bullets: string[];
    visual: ReactNode;
    extra?: ReactNode;
  }[] = [
    {
      id: 'owner-bot',
      icon: <SendOutlined />,
      key: 'ownerBot',
      bullets: ['ownerBotB1', 'ownerBotB2', 'ownerBotB3', 'ownerBotB4'],
      visual: <OwnerBotDemo />,
    },
    {
      id: 'lights',
      icon: <BulbFilled />,
      key: 'lights',
      bullets: ['lightsB1', 'lightsB2', 'lightsB3', 'lightsB4'],
      visual: <LightDemo />,
    },
    {
      id: 'offline',
      icon: <CloudSyncOutlined />,
      key: 'offline',
      bullets: ['offlineB1', 'offlineB2', 'offlineB3'],
      visual: <OfflineDemo />,
    },
    {
      id: 'devices',
      icon: <DesktopOutlined />,
      key: 'devices',
      bullets: ['devicesB1', 'devicesB2', 'devicesB3'],
      visual: <DevicesDemo />,
      extra: (
        <Button
          className="lp-outline-btn"
          size="large"
          icon={<ApiOutlined />}
          onClick={() => navigate('/download/')}
        >
          {t('landing.devicesCta')} <ArrowRightOutlined />
        </Button>
      ),
    },
  ];

  return (
    <section id="highlights" className="lp-section">
      <div className="lp-container lp-highlights">
        {rows.map((row, index) => (
          <motion.div
            key={row.id}
            id={row.id}
            className={`lp-highlight${index % 2 === 1 ? ' is-reversed' : ''}`}
            variants={stagger}
            initial="hidden"
            whileInView="visible"
            viewport={{ once: true, amount: 0.25 }}
          >
            <motion.div className="lp-highlight__text" variants={slideFrom(index % 2 === 1 ? 'right' : 'left')}>
              <span className="lp-highlight__badge">
                {row.icon} {t(`landing.${row.key}Overline`)}
              </span>
              <h2>{t(`landing.${row.key}Title`)}</h2>
              <p>{t(`landing.${row.key}Desc`)}</p>
              <ul className="lp-check-list">
                {row.bullets.map((b) => (
                  <Bullet key={b}>{t(`landing.${b}`)}</Bullet>
                ))}
              </ul>
              {row.extra}
            </motion.div>
            <motion.div className="lp-highlight__visual" variants={slideFrom(index % 2 === 1 ? 'left' : 'right')}>
              {row.visual}
            </motion.div>
          </motion.div>
        ))}
      </div>
    </section>
  );
};

export default Highlights;
