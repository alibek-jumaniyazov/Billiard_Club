import { useEffect, useRef } from 'react';

/**
 * Yengil qor yog'ishi — bitta <canvas>, sahifa ustida, bosishlarga xalaqit bermaydi
 * (pointer-events: none). Unumdorlik (o'lchab sozlangan):
 *  - parchalar har kadrda arc()+fill() bilan EMAS, oldindan chizilgan kichik rasmlardan
 *    (sprite) drawImage bilan chiziladi; har kadrda yangi rang satri yaratilmaydi;
 *  - 30 kadr/s (yengil rejimda 20) — sekin tushayotgan qor uchun ko'zga silliq,
 *    GPU/CPU ishi esa ikki-uch baravar kam;
 *  - piksel zichligi 1 (yumshoq parchalarga retina aniqligi kerak emas) — to'liq
 *    ekranli canvas xotirasi va kompozitsiyasi 4 baravar arzon;
 *  - parchalar soni ekran maydoniga qarab (telefonda ~30, katta ekranda ≤ 90;
 *    yengil rejimda 40%); oyna yashirin bo'lsa animatsiya to'xtaydi;
 *  - "harakatni kamaytirish" yoqilgan qurilmada umuman chizilmaydi.
 * Och rejimda oq qor fil suyagi fonda ko'rinmaydi — u yerda sovuq kulrang-ko'k tus.
 */
interface Flake {
  x: number;
  y: number;
  speed: number;
  sway: number;
  phase: number;
  /** Sprite indeksi (o'lcham × shaffoflik pog'onasi) */
  sprite: number;
  size: number;
}

const SPRITE_STEPS = 6;

/** Har bir pog'ona uchun yumshoq doira rasmi (bir marta, rang rejimi o'zgarganda qayta) */
const buildSprites = (dark: boolean): HTMLCanvasElement[] => {
  const rgb = dark ? '255, 255, 255' : '128, 156, 190';
  return Array.from({ length: SPRITE_STEPS }, (_, i) => {
    const depth = (i + 0.5) / SPRITE_STEPS;
    const r = 0.8 + depth * depth * 2.6;
    const alpha = (0.35 + depth * 0.5) * (dark ? 1 : 0.75);
    const size = Math.ceil(r * 2 + 2);
    const sprite = document.createElement('canvas');
    sprite.width = size;
    sprite.height = size;
    const g = sprite.getContext('2d');
    if (g) {
      g.fillStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`;
      g.beginPath();
      g.arc(size / 2, size / 2, r, 0, Math.PI * 2);
      g.fill();
    }
    return sprite;
  });
};

const Snowfall = ({ lite = false }: { lite?: boolean }) => {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return undefined;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return undefined;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;

    const frameGap = 1000 / (lite ? 20 : 30);
    let width = 0;
    let height = 0;
    let flakes: Flake[] = [];
    let raf = 0;
    let last = performance.now();
    let lastDraw = 0;
    let dark = document.documentElement.dataset.theme === 'dark';
    let sprites = buildSprites(dark);

    const makeFlake = (anywhere: boolean): Flake => {
      // Kichik parchalar ko'p, kattalari kam — chuqurlik hissi
      const depth = Math.random();
      const sprite = Math.min(SPRITE_STEPS - 1, Math.floor(depth * depth * SPRITE_STEPS));
      const r = 0.8 + depth * depth * 2.6;
      return {
        x: Math.random() * width,
        y: anywhere ? Math.random() * height : -r * 2 - Math.random() * 40,
        speed: 18 + r * 14 + Math.random() * 10, // px/soniya
        sway: 6 + Math.random() * 18,
        phase: Math.random() * Math.PI * 2,
        sprite,
        size: sprites[sprite].width,
      };
    };

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = width;
      canvas.height = height;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      const max = lite ? 36 : 90;
      const target = Math.max(lite ? 12 : 30, Math.min(max, Math.round((width * height) / (lite ? 40000 : 16000))));
      if (flakes.length > target) flakes = flakes.slice(0, target);
      while (flakes.length < target) flakes.push(makeFlake(true));
    };

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      if (now - lastDraw < frameGap - 1) return;
      lastDraw = now;
      // Uzoq tanaffusdan keyin (yashirin oyna) sakrash bo'lmasin
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const nextDark = document.documentElement.dataset.theme === 'dark';
      if (nextDark !== dark) {
        dark = nextDark;
        sprites = buildSprites(dark);
      }
      ctx.clearRect(0, 0, width, height);
      for (const f of flakes) {
        f.y += f.speed * dt;
        f.phase += dt * 0.9;
        if (f.y - f.size > height) Object.assign(f, makeFlake(false));
        const x = f.x + Math.sin(f.phase) * f.sway;
        ctx.drawImage(sprites[f.sprite], x - f.size / 2, f.y - f.size / 2);
      }
    };

    const onVisibility = () => {
      cancelAnimationFrame(raf);
      if (!document.hidden) {
        last = performance.now();
        raf = requestAnimationFrame(frame);
      }
    };

    resize();
    raf = requestAnimationFrame(frame);
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [lite]);

  return <canvas ref={ref} className="nyear-snow" aria-hidden="true" />;
};

export default Snowfall;
