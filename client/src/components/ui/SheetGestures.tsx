import { useEffect } from 'react';

/** Shu kenglikdan tor ekranda modallar pastki "sheet" bo'ladi (styles/ios-glass.css) */
const SHEET_QUERY = '(max-width: 767px)';
/** Tortish shu masofadan (px) yoki tezlikdan (px/ms) oshsa sheet yopiladi */
const CLOSE_DISTANCE = 110;
const CLOSE_VELOCITY = 0.55;
/** Sheet yuqorisidagi tortish zonasi (tutqich + sarlavha), px */
const HANDLE_ZONE = 64;

interface Drag {
  pointerId: number;
  el: HTMLElement;
  closeButton: HTMLElement | null;
  startY: number;
  lastY: number;
  lastT: number;
  velocity: number;
  moved: boolean;
}

const setDrag = (el: HTMLElement, px: number) => el.style.setProperty('--sheet-drag', `${px}px`);

/** Prujina bilan joyiga qaytarish (yoki yopilish animatsiyasidan keyin tozalash) */
const settle = (el: HTMLElement) => {
  el.classList.add('lg-sheet-settling');
  setDrag(el, 0);
  window.setTimeout(() => {
    el.classList.remove('lg-sheet-settling');
    el.style.removeProperty('--sheet-drag');
  }, 480);
};

/**
 * iOS sheet IMO-ISHORASI: telefonda pastdan chiqqan modal/drawer'ni tutqich yoki
 * sarlavhasidan pastga tortib yopish. Global tinglovchi — har bir modalga alohida
 * kod yozilmaydi. Faqat yopish tugmasi bor oynalar yopiladi (majburiy tasdiq
 * oynalari tortilsa joyiga qaytadi). Yopish antd ning o'z tugmasi orqali — onCancel
 * va forma holati avvalgidek ishlaydi.
 */
export default function SheetGestures() {
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const media = window.matchMedia(SHEET_QUERY);
    let drag: Drag | null = null;

    const onDown = (e: PointerEvent) => {
      if (!media.matches || e.button !== 0 || drag) return;
      const target = e.target as HTMLElement | null;
      if (!target || target.closest('input, textarea, select, button, a, [role="button"], .ant-select, .ant-picker')) return;

      const modal = target.closest<HTMLElement>('.ant-modal');
      const drawerContent = modal ? null : target.closest<HTMLElement>('.ant-drawer-bottom .ant-drawer-content');
      const el = modal ?? drawerContent;
      if (!el) return;

      const surface = modal ? modal.querySelector<HTMLElement>('.ant-modal-content') : drawerContent;
      if (!surface) return;
      const top = surface.getBoundingClientRect().top;
      if (e.clientY - top > HANDLE_ZONE) return;

      const closeButton = modal
        ? modal.querySelector<HTMLElement>('.ant-modal-close')
        : el.querySelector<HTMLElement>('.ant-drawer-close');
      drag = { pointerId: e.pointerId, el, closeButton, startY: e.clientY, lastY: e.clientY, lastT: e.timeStamp, velocity: 0, moved: false };
    };

    const onMove = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.pointerId) return;
      const dy = e.clientY - drag.startY;
      if (!drag.moved && Math.abs(dy) < 6) return;
      drag.moved = true;
      const dt = Math.max(1, e.timeStamp - drag.lastT);
      drag.velocity = (e.clientY - drag.lastY) / dt;
      drag.lastY = e.clientY;
      drag.lastT = e.timeStamp;
      drag.el.classList.remove('lg-sheet-settling');
      // Yuqoriga — "rezina" qarshilik; pastga — barmoqqa ergashadi
      setDrag(drag.el, dy > 0 ? dy : -Math.sqrt(-dy) * 2);
    };

    const onUp = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.pointerId) return;
      const { el, closeButton, moved, velocity } = drag;
      const dy = e.clientY - drag.startY;
      drag = null;
      if (!moved) return;
      const shouldClose = closeButton && (dy > CLOSE_DISTANCE || (dy > 30 && velocity > CLOSE_VELOCITY));
      if (shouldClose) {
        // Yopilish animatsiyasi joriy tortilgan joydan boshlanadi (--sheet-drag)
        closeButton.click();
        window.setTimeout(() => el.style.removeProperty('--sheet-drag'), 520);
      } else {
        settle(el);
      }
    };

    const onCancel = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.pointerId) return;
      const { el } = drag;
      drag = null;
      settle(el);
    };

    document.addEventListener('pointerdown', onDown, { passive: true });
    document.addEventListener('pointermove', onMove, { passive: true });
    document.addEventListener('pointerup', onUp, { passive: true });
    document.addEventListener('pointercancel', onCancel, { passive: true });
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', onCancel);
    };
  }, []);

  return null;
}
