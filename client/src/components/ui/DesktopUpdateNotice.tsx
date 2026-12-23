import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, App, Button, Progress, Space } from 'antd';
import { CloudDownloadOutlined, LoadingOutlined, ReloadOutlined, WarningOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { desktopBridge, type DesktopUpdateStatus } from '../../offline/desktop';
import { desktopUpdateAction, desktopUpdatePhase, type DesktopUpdatePhase } from '../../utils/desktopUpdate';

/** Bir xil toast qayta-qayta yig'ilmasin — holatlar bitta xabarni almashtiradi */
const TOAST_KEY = 'desktop-update';
/** Yuklanish paytida «Yuklangach yangilash» bosilgan: tayyor bo'lgach shuncha soniyada o'zi o'rnatiladi */
export const AUTO_INSTALL_SECONDS = 10;
/** Bosilgandan keyin yangilanish shuncha vaqtda tayyor bo'lsa — sanoqsiz, darhol o'rnatiladi */
const QUICK_READY_MS = 15_000;
/** Dastur shuncha vaqtda yopilmasa (eski dasturda so'rov bekor qilindi va h.k.) — tugma qaytadi */
const INSTALL_FALLBACK_MS = 40_000;
/** «Yangilash» so'rovi oyna qayta yuklansa ham saqlanadi (faqat shu oyna seansi) */
const WANTED_KEY = 'bc.updateWanted';

const readWanted = () => {
  try {
    return sessionStorage.getItem(WANTED_KEY) === '1';
  } catch {
    return false;
  }
};

const saveWanted = (on: boolean) => {
  try {
    if (on) sessionStorage.setItem(WANTED_KEY, '1');
    else sessionStorage.removeItem(WANTED_KEY);
  } catch {
    // saqlab bo'lmasa — so'rov faqat shu sahifa ochiq turganda eslab qolinadi
  }
};

export interface DesktopUpdateView {
  phase: DesktopUpdatePhase;
  version?: string;
  /** Yuklanish foizi; tekshiruv paytida (hali yuklanmayapti) — undefined */
  percent?: number;
  /** 'countdown' — o'rnatilishigacha qolgan soniya */
  seconds: number;
  /** 'failed' — xato matni */
  error?: string;
  /** Windows administrator ruxsatini so'raydi (Program Files ga o'rnatilgan) */
  needsAdmin: boolean;
  /** Foydalanuvchi yangilashni so'ragan — tayyor bo'lishi bilan o'zi o'rnatiladi */
  wanted: boolean;
  /** «Yangilash» / «Yuklangach yangilash» / «Qayta urinish» */
  request: () => void;
  /** Sanoqni kutmasdan darhol o'rnatish */
  installNow: () => void;
  /** So'rovni (va sanoqni) bekor qilish */
  cancel: () => void;
}

/**
 * WINDOWS DASTURI YANGILANISHI — holat va amallar (desktop/updater.js bilan).
 *
 * Ilova ildizida BIR MARTA ishlatiladi (AppUpdates): tizimga kim kirganidan
 * qat'i nazar, kirish sahifasida ham. Fon tekshiruvlari jim o'tadi, yangi versiya
 * topilgach esa hammaga ko'rinadi. «Yangilash» bosilgandan keyin hammasi o'zi:
 * yuklanayotgan bo'lsa — tayyor bo'lishi bilan, tayyor bo'lsa — darhol; dastur
 * yopiladi, yangilanadi va o'zi qayta ochiladi.
 *
 * Menyudan "Yangilanishni tekshirish" bosilganda (manual) — natija xabari ham chiqadi.
 * Brauzer va Android ilovada hech narsa qilmaydi.
 */
export const useDesktopUpdate = (): DesktopUpdateView => {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const [status, setStatus] = useState<DesktopUpdateStatus>({ state: 'idle' });
  const [wanted, setWantedState] = useState(readWanted);
  const [installing, setInstalling] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [readyVersion, setReadyVersion] = useState<string | null>(null);
  const [lastVersion, setLastVersion] = useState<string | undefined>(undefined);
  const [seconds, setSeconds] = useState(AUTO_INSTALL_SECONDS);
  /** O'rnatish buyrug'i yuborilgan — obuna ichida joriy qiymat o'qilishi uchun */
  const installingRef = useRef(false);
  /** So'rov holati obuna ichida (eski qiymat emas, joriysi) o'qilishi uchun */
  const wantedRef = useRef(wanted);
  /** «Yangilash» qachon bosilgan (oyna qayta yuklangach tiklangan so'rovda 0) */
  const wantedAt = useRef(0);

  const setWanted = useCallback((on: boolean) => {
    wantedRef.current = on;
    setWantedState(on);
    saveWanted(on);
  }, []);

  const markInstalling = useCallback((on: boolean) => {
    installingRef.current = on;
    setInstalling(on);
  }, []);

  /* 1) Qobiq holatiga obuna */
  useEffect(() => {
    const bridge = desktopBridge();
    if (!bridge?.onUpdateStatus) return undefined;
    return bridge.onUpdateStatus((next) => {
      setStatus(next);
      if (next.version) setLastVersion(next.version);
      if (next.state === 'ready') setReadyVersion(next.version ?? '');
      else if (next.state === 'uptodate') setReadyVersion(null);
      if (next.state !== 'error') setFailed(null);
      // O'rnatish buyrug'idan keyin 'ready' — boshlanmadi (yuborilmagan amallar so'rovida
      // «Bekor qilish» bosildi va h.k.), 'error' — o'rnatgich ishga tushmadi: tugma qaytadi
      if (installingRef.current && (next.state === 'ready' || next.state === 'error')) {
        markInstalling(false);
        if (next.state === 'error') setFailed(next.message || t('common.error'));
      }
      // So'ralgan yangilanish natijasi — faqat YANGI kelgan holatga qarab (bosish paytidagi
      // eski 'error' so'rovni darhol bekor qilib yubormasin): xato — «Qayta urinish»,
      // yangilanish yo'q — so'rov tugadi
      if (wantedRef.current && next.state === 'error') {
        setWanted(false);
        setFailed(next.message || t('common.error'));
      } else if (wantedRef.current && next.state === 'uptodate') {
        setWanted(false);
      }
      if (!next.manual) return;
      switch (next.state) {
        case 'checking':
          void message.loading({ key: TOAST_KEY, content: t('download.updateChecking'), duration: 0 });
          break;
        case 'available':
          void message.info({ key: TOAST_KEY, content: t('download.updateAvailable', { version: next.version ?? '' }) });
          break;
        case 'uptodate':
          void message.success({ key: TOAST_KEY, content: t('download.upToDate') });
          break;
        case 'error':
          void message.error({ key: TOAST_KEY, content: next.message || t('common.error') });
          break;
        case 'ready':
        case 'downloading':
          message.destroy(TOAST_KEY);
          break;
        default:
          break;
      }
    });
  }, [message, t, setWanted, markInstalling]);

  const install = useCallback(() => {
    setWanted(false);
    setFailed(null);
    markInstalling(true);
    desktopBridge()?.quitAndInstall?.();
  }, [setWanted, markInstalling]);

  /* 2) So'ralgan edi — tayyor bo'lishi bilan o'rnatiladi. Uzoq kutilgan bo'lsa (yuklanish
        bir necha daqiqa davom etgan) — avval sanoq: kassir ish o'rtasida bo'lishi mumkin */
  useEffect(() => {
    if (status.state !== 'ready' || !wanted || installing) return undefined;
    if (wantedAt.current > 0 && Date.now() - wantedAt.current < QUICK_READY_MS) {
      install();
      return undefined;
    }
    const deadline = Date.now() + AUTO_INSTALL_SECONDS * 1000;
    setSeconds(AUTO_INSTALL_SECONDS);
    const id = window.setInterval(() => {
      const left = Math.ceil((deadline - Date.now()) / 1000);
      if (left > 0) {
        setSeconds(left);
        return;
      }
      window.clearInterval(id);
      install();
    }, 250);
    return () => window.clearInterval(id);
  }, [status.state, wanted, installing, install]);

  /* 3) Dastur yopilmay qoldi (eski dasturda so'rov bekor qilindi va h.k.) — tugma qaytadi */
  useEffect(() => {
    if (!installing) return undefined;
    const id = window.setTimeout(() => markInstalling(false), INSTALL_FALLBACK_MS);
    return () => window.clearTimeout(id);
  }, [installing, markInstalling]);

  const request = useCallback(() => {
    const bridge = desktopBridge();
    if (!bridge) return;
    setFailed(null);
    const action = desktopUpdateAction(status.state);
    if (action === 'install') {
      install();
      return;
    }
    wantedAt.current = Date.now();
    setWanted(true);
    if (action === 'check') bridge.checkForUpdates?.();
  }, [status.state, install, setWanted]);

  const cancel = useCallback(() => setWanted(false), [setWanted]);

  return {
    phase: desktopUpdatePhase({ status, wanted, installing, failed, readyVersion }),
    version: status.version || readyVersion || lastVersion || undefined,
    // 'available' — yuklash endi boshlandi (0 %); tekshiruv paytida — «tayyorlanmoqda»
    percent:
      status.state === 'downloading' ? (status.percent ?? 0) : status.state === 'available' ? 0 : undefined,
    seconds,
    error: failed ?? undefined,
    needsAdmin: status.needsAdmin === true,
    wanted,
    request,
    installNow: install,
    cancel,
  };
};

/**
 * Ko'rinishi. `inline` — ish joyida sarlavha ostidagi to'liq kenglikdagi banner;
 * aks holda ekran burchagida suzib turuvchi karta (kirish sahifasi va h.k.).
 */
export const DesktopUpdateBanner = ({ view, inline }: { view: DesktopUpdateView; inline: boolean }) => {
  const { t } = useTranslation();
  const adminHint = view.needsAdmin ? <div className="app-update__hint">{t('download.updateNeedsAdmin')}</div> : null;
  const common = { banner: inline, showIcon: true, className: 'app-update' } as const;

  switch (view.phase) {
    case 'downloading': {
      const title =
        view.percent === undefined
          ? t('download.updateBarPreparing')
          : view.version
            ? t('download.updateBarDownloading', { version: view.version, percent: Math.round(view.percent) })
            : t('download.updateBarDownloadingNoVersion', { percent: Math.round(view.percent) });
      return (
        <Alert
          {...common}
          type="info"
          icon={<CloudDownloadOutlined />}
          message={title}
          description={
            <>
              {view.percent !== undefined && (
                <Progress className="app-update__progress" percent={Math.round(view.percent)} showInfo={false} size="small" />
              )}
              <div>{view.wanted ? t('download.updateAutoNote') : t('download.updateDownloadNote')}</div>
              {adminHint}
            </>
          }
          action={
            view.wanted ? (
              <Button size="small" type="text" onClick={view.cancel}>
                {t('btn.cancel')}
              </Button>
            ) : (
              <Button size="small" onClick={view.request}>
                {t('download.updateWhenReady')}
              </Button>
            )
          }
        />
      );
    }
    case 'ready':
      return (
        <Alert
          {...common}
          type="success"
          message={view.version ? t('download.updateBarReady', { version: view.version }) : t('download.updateBarReadyNoVersion')}
          description={
            <>
              <div>{t('download.updateBarReadyHint')}</div>
              {adminHint}
            </>
          }
          action={
            <Button size="small" type="primary" icon={<ReloadOutlined />} onClick={view.request}>
              {t('download.updateNow')}
            </Button>
          }
        />
      );
    case 'countdown':
      return (
        <Alert
          {...common}
          type="success"
          message={view.version ? t('download.updateBarReady', { version: view.version }) : t('download.updateBarReadyNoVersion')}
          description={
            <>
              <div className="app-update__countdown" aria-live="polite">
                {t('download.updateCountdown', { seconds: view.seconds })}
              </div>
              {adminHint}
            </>
          }
          action={
            <Space size={4} wrap>
              <Button size="small" type="primary" icon={<ReloadOutlined />} onClick={view.installNow}>
                {t('download.updateInstallNow')}
              </Button>
              <Button size="small" type="text" onClick={view.cancel}>
                {t('btn.cancel')}
              </Button>
            </Space>
          }
        />
      );
    case 'installing':
      return (
        <Alert
          {...common}
          type="info"
          icon={<LoadingOutlined />}
          message={t('download.updateInstalling')}
          description={
            <>
              <div>{t('download.updateInstallingHint')}</div>
              {adminHint}
            </>
          }
        />
      );
    case 'failed':
      return (
        <Alert
          {...common}
          type="warning"
          icon={<WarningOutlined />}
          message={t('download.updateFailed')}
          description={view.error}
          action={
            <Button size="small" onClick={view.request}>
              {t('download.updateRetry')}
            </Button>
          }
        />
      );
    default:
      return null;
  }
};
