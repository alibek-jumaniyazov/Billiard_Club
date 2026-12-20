import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PromoSegment } from '../../types';

/**
 * Charxpalak — faqat KO'RINISH. Natijani server tanlaydi; bu komponent
 * `targetIndex` berilganda g'ildirakni aynan o'sha sektorda (ko'rsatkich
 * tepada) sekinlashib to'xtatadi va `onSettled` ni chaqiradi.
 */
const SIZE = 320;
const C = SIZE / 2;
const R = 146;
const SPIN_MS = 6200;

/** Sektor ranglari: zumrad · fil suyagi · bordo, VIP — oltin */
const FILL = ['#155c3e', '#f4ecdc', '#7d1f2b'];
const VIP_FILL = 'url(#nyear-vip)';
const textOn = (fill: string) => (fill === '#f4ecdc' ? '#4a3420' : '#fbf3e2');

const polar = (deg: number, r: number) => {
  const rad = ((deg - 90) * Math.PI) / 180;
  return { x: C + r * Math.cos(rad), y: C + r * Math.sin(rad) };
};

const slicePath = (from: number, to: number) => {
  const a = polar(from, R);
  const b = polar(to, R);
  const large = to - from > 180 ? 1 : 0;
  return `M ${C} ${C} L ${a.x} ${a.y} A ${R} ${R} 0 ${large} 1 ${b.x} ${b.y} Z`;
};

interface Props {
  segments: PromoSegment[];
  /** Server tanlagan sektor; null — hali aylantirilmagan */
  targetIndex: number | null;
  /** true — animatsiyasiz darhol shu sektorda turadi (avval yutilgan holat) */
  instant?: boolean;
  onSettled?: () => void;
}

const FortuneWheel = ({ segments, targetIndex, instant = false, onSettled }: Props) => {
  const { t } = useTranslation();
  const [rotation, setRotation] = useState(0);
  const [animate, setAnimate] = useState(false);
  const settledRef = useRef(onSettled);
  settledRef.current = onSettled;
  const step = 360 / Math.max(1, segments.length);

  useEffect(() => {
    if (targetIndex == null || targetIndex < 0) return;
    // Sektor markazi tepaga kelsin; ±30% ichida tasodifiy siljish — har safar
    // "chiziq ustida" emas, tabiiy to'xtash
    const jitter = (Math.random() - 0.5) * step * 0.6;
    const land = 360 - (targetIndex * step + step / 2) + jitter;
    if (instant) {
      setAnimate(false);
      setRotation(land);
      return;
    }
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    setAnimate(!reduced);
    setRotation((prev) => prev - (prev % 360) + 360 * 7 + land);
    const timer = window.setTimeout(() => settledRef.current?.(), reduced ? 50 : SPIN_MS + 150);
    return () => window.clearTimeout(timer);
  }, [targetIndex, instant, step]);

  const bulbs = Array.from({ length: 24 }, (_, i) => polar(i * 15 + 7.5, R + 7));

  return (
    <div className={`nyear-wheel${animate ? ' is-spinning' : ''}`}>
      <svg className="nyear-wheel__pointer" viewBox="0 0 40 48" aria-hidden="true">
        <defs>
          <linearGradient id="nyear-pin" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#f6dc9b" />
            <stop offset="1" stopColor="#b8873a" />
          </linearGradient>
        </defs>
        <path d="M20 46 L6 14 A16 16 0 1 1 34 14 Z" fill="url(#nyear-pin)" stroke="#7a5420" strokeWidth="1.5" />
        <circle cx="20" cy="15" r="5.5" fill="#fff7e4" />
      </svg>

      <svg className="nyear-wheel__svg" viewBox={`0 0 ${SIZE} ${SIZE}`} role="img" aria-label={t('newYear.wheelTitle')}>
        <defs>
          <linearGradient id="nyear-rim" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#f3d68e" />
            <stop offset="0.5" stopColor="#b98b3e" />
            <stop offset="1" stopColor="#e8c57a" />
          </linearGradient>
          <linearGradient id="nyear-vip" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#f1d590" />
            <stop offset="1" stopColor="#b6873c" />
          </linearGradient>
          <radialGradient id="nyear-shade" cx="0.5" cy="0.5" r="0.5">
            <stop offset="0.6" stopColor="#000" stopOpacity="0" />
            <stop offset="1" stopColor="#000" stopOpacity="0.28" />
          </radialGradient>
          <radialGradient id="nyear-hub" cx="0.35" cy="0.3" r="0.8">
            <stop offset="0" stopColor="#fff3d2" />
            <stop offset="0.55" stopColor="#d9b263" />
            <stop offset="1" stopColor="#8f6526" />
          </radialGradient>
        </defs>

        {/* Oltin hoshiya va chiroqchalar */}
        <circle cx={C} cy={C} r={R + 13} fill="url(#nyear-rim)" />
        <circle cx={C} cy={C} r={R + 1.5} fill="#5b3d1b" />
        <g className="nyear-wheel__bulbs">
          {bulbs.map((p, i) => (
            <circle key={i} cx={p.x} cy={p.y} r={3.1} className={i % 2 ? 'is-b' : 'is-a'} />
          ))}
        </g>

        <g
          className="nyear-wheel__disc"
          style={{
            transform: `rotate(${rotation}deg)`,
            transformOrigin: `${C}px ${C}px`,
            transition: animate ? `transform ${SPIN_MS}ms cubic-bezier(0.12, 0.74, 0.12, 1)` : 'none',
          }}
        >
          {segments.map((s, i) => {
            const fill = s.vip ? VIP_FILL : FILL[i % FILL.length];
            const color = s.vip ? '#4a3018' : textOn(fill);
            const mid = i * step + step / 2;
            const at = polar(mid, R * 0.64);
            return (
              <g key={s.code}>
                <path d={slicePath(i * step, (i + 1) * step)} fill={fill} stroke="rgba(60,40,15,0.35)" strokeWidth="1" />
                <g transform={`translate(${at.x} ${at.y}) rotate(${mid})`} fill={color} textAnchor="middle">
                  {s.vip ? (
                    <>
                      <text y="-2" fontSize="21" fontWeight="800" fontFamily="var(--font-display)">{t('newYear.vipLabel')}</text>
                      <text y="16" fontSize="11.5" fontWeight="700" opacity="0.85">{t('newYear.vipSub')}</text>
                    </>
                  ) : (
                    <>
                      <text y="0" fontSize="27" fontWeight="800" fontFamily="var(--font-display)">{s.days}</text>
                      <text y="16" fontSize="11.5" fontWeight="700" opacity="0.85">
                        {t('newYear.daysShort', { n: s.days }).replace(String(s.days), '').trim()}
                      </text>
                    </>
                  )}
                </g>
              </g>
            );
          })}
          <circle cx={C} cy={C} r={R} fill="url(#nyear-shade)" pointerEvents="none" />
        </g>

        {/* Markaz: oltin tugma, qor parchasi */}
        <circle cx={C} cy={C} r={27} fill="url(#nyear-hub)" stroke="#7a5420" strokeWidth="1.5" />
        <g stroke="#fff8e6" strokeWidth="2" strokeLinecap="round" opacity="0.95">
          <path d={`M${C} ${C - 12}V${C + 12}M${C - 10.4} ${C - 6}L${C + 10.4} ${C + 6}M${C - 10.4} ${C + 6}L${C + 10.4} ${C - 6}`} />
        </g>
      </svg>
    </div>
  );
};

export default FortuneWheel;
