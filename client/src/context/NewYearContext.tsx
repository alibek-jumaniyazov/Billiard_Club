import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { publicApi } from '../api';

/**
 * YANGI YIL BEZAGI (qor) — ikki darajali ruxsat:
 *  1. superadmin platforma sozlamasida yoqadi (`newYearDecor`, GET /public/config);
 *  2. har bir foydalanuvchi o'z qurilmasida qorni yoqib-o'chiradi (sarlavhadagi ❄
 *     tugmasi, localStorage). Standart — yoqilgan: bezak yoqilgach hamma qishni ko'radi,
 *     xohlamagan o'chirib qo'yadi.
 */
const SNOW_KEY = 'bc.snow';

interface NewYearValue {
  /** Superadmin bezakka ruxsat berganmi */
  decorAllowed: boolean;
  /** Shu qurilmada qor ko'rinadimi (ruxsat + foydalanuvchi tanlovi) */
  snowOn: boolean;
  toggleSnow: () => void;
  /** Superadmin sozlamani o'zgartirganda darhol qo'llash (qayta yuklamasdan) */
  setDecorAllowed: (allowed: boolean) => void;
}

const NewYearContext = createContext<NewYearValue | null>(null);

const readPref = (): boolean => {
  try {
    return localStorage.getItem(SNOW_KEY) !== 'off';
  } catch {
    return true;
  }
};

export const NewYearProvider = ({ children }: { children: ReactNode }) => {
  const [decorAllowed, setDecorAllowed] = useState(false);
  const [pref, setPref] = useState<boolean>(readPref);

  useEffect(() => {
    let alive = true;
    const load = () =>
      publicApi
        .config()
        .then((res) => {
          if (alive) setDecorAllowed(res.data?.newYearDecor === true);
        })
        // Tarmoq yo'q (oflayn) — bezaksiz ishlayveradi, xato ko'rsatilmaydi
        .catch(() => undefined);
    void load();
    // Superadmin bayramdan keyin o'chirsa, uzoq ochiq turgan oynada ham o'chsin
    const timer = window.setInterval(load, 15 * 60 * 1000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  const toggleSnow = useCallback(() => {
    setPref((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(SNOW_KEY, next ? 'on' : 'off');
      } catch {
        /* xususiy rejim — faqat shu seans uchun */
      }
      return next;
    });
  }, []);

  // CSS uchun belgi: qor yoqilganda stol bortlari ustida qor qatlami ko'rinadi
  // (styles/new-year.css → html[data-snow="on"])
  const snowOn = decorAllowed && pref;
  useEffect(() => {
    const root = document.documentElement;
    if (snowOn) root.dataset.snow = 'on';
    else delete root.dataset.snow;
    return () => {
      delete root.dataset.snow;
    };
  }, [snowOn]);

  const value = useMemo<NewYearValue>(
    () => ({ decorAllowed, snowOn, toggleSnow, setDecorAllowed }),
    [decorAllowed, snowOn, toggleSnow],
  );
  return <NewYearContext.Provider value={value}>{children}</NewYearContext.Provider>;
};

/** Provayderdan tashqarida (masalan, login sahifasi) — bezaksiz, xatosiz */
const FALLBACK: NewYearValue = {
  decorAllowed: false,
  snowOn: false,
  toggleSnow: () => undefined,
  setDecorAllowed: () => undefined,
};

export const useNewYear = (): NewYearValue => useContext(NewYearContext) ?? FALLBACK;
