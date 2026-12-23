import { useCallback, useEffect, useState } from 'react';
import { Alert, Button } from 'antd';
import { AndroidOutlined, CloudDownloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { publicApi } from '../../api';
import type { AppReleaseInfo } from '../../types';
import { isPlayStoreBuild } from '../../utils/appShell';
import { androidShellVersion, isNewerVersion } from '../../utils/version';

/** Banner yopilgan versiya — shu versiya uchun qayta chiqmaydi */
const DISMISS_KEY = 'nativeUpdateDismissed';

export interface NativeUpdateView {
  visible: boolean;
  /** O'rnatilgan APK versiyasi */
  current: string | null;
  latest: AppReleaseInfo | null;
  dismiss: () => void;
}

/**
 * ANDROID ILOVA (APK) YANGILANISHI — holat.
 *
 * Ilovaning veb qismi har doim serverdan keladi — yangi imkoniyatlar darhol
 * ishlaydi. Faqat nativ qobiq (ikonka, splash, fayl yuklash va h.k.) yangi
 * APK bilan yangilanadi. Qobiq versiyasi /download dagi nashr etilganidan
 * eski bo'lsa, ilova ichida bir martalik taklif chiqadi — tizimga kim kirganidan
 * qat'i nazar, kirish sahifasida ham (AppUpdates). "Yangilash" APK ni tizim
 * brauzerida yuklaydi (MainActivity: DownloadListener).
 *
 * Oddiy brauzer va desktop dasturida HECH NARSA ko'rinmaydi (desktopning
 * o'z avto-yangilanishi bor). Google Play'dan o'rnatilgan ilovada ham
 * ko'rinmaydi: uni faqat Google Play yangilaydi (Play qoidasi — ilova o'zini
 * boshqa manbadan yuklangan APK bilan yangilamaydi).
 */
export const useNativeUpdate = (): NativeUpdateView => {
  const [current] = useState(() => (isPlayStoreBuild() ? null : androidShellVersion()));
  const [latest, setLatest] = useState<AppReleaseInfo | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(() => {
    try {
      return localStorage.getItem(DISMISS_KEY);
    } catch {
      return null;
    }
  });

  useEffect(() => {
    if (!current) return undefined;
    let alive = true;
    publicApi
      .releases()
      .then((res) => {
        const android = res.data.find((r) => r.platform === 'android');
        if (alive && android && isNewerVersion(android.version, current)) setLatest(android);
      })
      .catch(() => undefined); // oflayn — keyingi ochilishda tekshiriladi
    return () => {
      alive = false;
    };
  }, [current]);

  const dismiss = useCallback(() => {
    if (!latest) return;
    setDismissed(latest.version);
    try {
      localStorage.setItem(DISMISS_KEY, latest.version);
    } catch {
      // saqlab bo'lmasa — keyingi ochilishda yana ko'rinadi, xolos
    }
  }, [latest]);

  return { visible: Boolean(current && latest && dismissed !== latest.version), current, latest, dismiss };
};

/** Ko'rinishi: `inline` — ish joyidagi banner, aks holda suzib turuvchi karta */
export const NativeUpdateBanner = ({ update, inline }: { update: NativeUpdateView; inline: boolean }) => {
  const { t } = useTranslation();
  if (!update.visible || !update.latest) return null;
  return (
    <Alert
      banner={inline}
      showIcon
      type="info"
      className="app-update"
      icon={<AndroidOutlined />}
      closable
      onClose={update.dismiss}
      message={t('download.androidUpdateTitle', { version: update.latest.version })}
      description={t('download.androidUpdateDesc', { current: update.current })}
      action={
        <Button type="primary" size="small" icon={<CloudDownloadOutlined />} href={update.latest.url}>
          {t('download.androidUpdateAction')}
        </Button>
      }
    />
  );
};
