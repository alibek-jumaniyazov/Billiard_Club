import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { DesktopUpdateBanner, useDesktopUpdate } from './DesktopUpdateNotice';
import { NativeUpdateBanner, useNativeUpdate } from './NativeUpdateBanner';
import { useUpdateSlot } from './updateSlot';
import '../../styles/app-updates.css';

/**
 * DASTUR YANGILANISHI (Windows va Android) — ilova ildizida, BIR MARTA.
 *
 * Avval xabar faqat tizimga kirgandan keyingi ish joyida (AppLayout) chizilardi:
 * kirish sahifasida, obuna bloki sahifasida yangilanish ko'rinmasdi. Endi u
 * tizimga kim kirganidan — yoki umuman kirmaganidan — qat'i nazar ko'rinadi:
 *  - ish joyida — sarlavha ostidagi joyda (updateSlot), avvalgidek banner;
 *  - boshqa sahifalarda — ekran burchagida suzib turuvchi karta.
 * Holat sahifa almashganda yo'qolmaydi (komponent qayta yaratilmaydi).
 */
const AppUpdates = () => {
  const { t } = useTranslation();
  const slot = useUpdateSlot();
  const desktop = useDesktopUpdate();
  const native = useNativeUpdate();

  const showDesktop = desktop.phase !== 'hidden';
  if (!showDesktop && !native.visible) return null;

  if (slot) {
    return createPortal(
      <>
        {showDesktop && <DesktopUpdateBanner view={desktop} inline />}
        {native.visible && <NativeUpdateBanner update={native} inline />}
      </>,
      slot,
    );
  }
  // Suzuvchi karta: ogohlantirish rangi shaffof — ostidagi sahifa ko'rinmasin, to'liq fon ustida
  return (
    <div className="app-update-float" role="region" aria-label={t('download.updateRegion')}>
      {showDesktop && (
        <div className="app-update-float__card">
          <DesktopUpdateBanner view={desktop} inline={false} />
        </div>
      )}
      {native.visible && (
        <div className="app-update-float__card">
          <NativeUpdateBanner update={native} inline={false} />
        </div>
      )}
    </div>
  );
};

export default AppUpdates;
