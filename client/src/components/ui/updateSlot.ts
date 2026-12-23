import { useSyncExternalStore } from 'react';

/**
 * DASTUR YANGILANISHI XABARI QAYERDA CHIZILADI.
 *
 * Xabarning o'zi (AppUpdates) ilova ILDIZIDA yashaydi — kirish sahifasida ham,
 * obuna bloki sahifasida ham, istalgan rolda ham bir xil ishlaydi. Ish joyi
 * (AppLayout) sarlavha ostida joy ajratib, uni shu yerda ro'yxatdan o'tkazadi:
 * joy bor bo'lsa xabar o'sha yerga (portal) chiziladi, bo'lmasa ekran burchagida
 * suzib turadi. Holat (yuklanish, «Yangilash» so'rovi, sanoq) sahifa almashganda
 * yo'qolmaydi — komponent qayta yaratilmaydi.
 */
let slot: HTMLElement | null = null;
const listeners = new Set<() => void>();

/** AppLayout: `<div ref={registerUpdateSlot} />` — chiqib ketganda React null beradi */
export const registerUpdateSlot = (element: HTMLElement | null) => {
  if (slot === element) return;
  slot = element;
  listeners.forEach((listener) => listener());
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Ish joyidagi joy (bo'lmasa null — xabar suzib turadi) */
export const useUpdateSlot = () => useSyncExternalStore(subscribe, () => slot, () => null);
