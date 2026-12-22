import { useEffect, useSyncExternalStore } from 'react';
import { App } from 'antd';
import { useTranslation } from 'react-i18next';
import {
  getPerfPref,
  getPerfState,
  markAutoLite,
  startScrollJankMonitor,
  subscribePerfMode,
  type PerfMode,
  type PerfState,
} from '../utils/perfMode';

/** Foydalanuvchi tanlovi va amaldagi rejim — o'zgarsa komponent qayta chiziladi */
export const usePerfState = (): PerfState =>
  useSyncExternalStore(subscribePerfMode, getPerfState, getPerfState);

/** Amaldagi grafika rejimi ('full' | 'lite') */
export const usePerfMode = (): PerfMode => usePerfState().mode;

/**
 * Avto rejim: ilova qobig'ida bir marta ishga tushadi. Foydalanuvchi skroll qilganda
 * kadr tezligini o'lchaydi; qurilma shishani tortolmasa — yengil rejimga o'tadi va
 * bir marta qisqa xabar beradi (qaytarish: profil menyusi → Grafika).
 */
export const useAdaptivePerf = () => {
  const { message } = App.useApp();
  const { t } = useTranslation();
  const mode = usePerfMode();

  useEffect(() => {
    if (getPerfPref() !== 'auto' || mode === 'lite') return undefined;
    return startScrollJankMonitor({
      onSlow: () => {
        markAutoLite();
        void message.info({ content: t('perf.autoLite'), duration: 6 });
      },
    });
  }, [mode, message, t]);
};
