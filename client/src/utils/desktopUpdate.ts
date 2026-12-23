import type { DesktopUpdateStatus } from '../offline/desktop';

/**
 * Windows dasturi yangilanishi — ekranda NIMA ko'rinishini hal qiluvchi sof mantiq
 * (components/ui/DesktopUpdateNotice.tsx shu funksiya bo'yicha chizadi).
 *
 *  - downloading — yangi versiya yuklanmoqda (yoki «Yangilash» bosilgan, tayyorlanmoqda);
 *  - ready       — tayyor: «Yangilash» bosilsa dastur yopilib, o'zi yangilanib, qayta ochiladi;
 *  - countdown   — yuklanish paytida «Yuklangach yangilash» bosilgan edi: bir necha
 *                  soniyadan keyin o'zi o'rnatiladi (bekor qilish mumkin);
 *  - installing  — o'rnatilmoqda, dastur hozir yopiladi;
 *  - failed      — foydalanuvchi so'ragan yangilanish xato berdi («Qayta urinish»).
 *
 * TAYYOR HOLAT YOPISHQOQ: eski dastur (1.5.0 va undan oldingi) tayyor yangilanishdan
 * keyingi fon tekshiruvida ('checking') yoki uning internet xatosida ('error') tugmani
 * yashirib qo'yardi. Yangilanish yuklab olingan ekan (`readyVersion`), tugma turadi:
 * bosilsa tekshiruv qayta ishga tushadi va yangilanish tayyor bo'lishi bilan o'rnatiladi.
 */
export type DesktopUpdatePhase = 'hidden' | 'downloading' | 'ready' | 'countdown' | 'installing' | 'failed';

export interface DesktopUpdateInputs {
  status: DesktopUpdateStatus;
  /** Foydalanuvchi yangilashni so'ragan (tayyor bo'lishi bilan o'rnatiladi) */
  wanted: boolean;
  /** O'rnatish buyrug'i yuborilgan (qobiq hali yopilmagan) */
  installing: boolean;
  /** So'ralgan yangilanish xatosi (bo'lmasa null) */
  failed: string | null;
  /** Shu oynada ko'rilgan oxirgi tayyor versiya; 'uptodate' kelganda tozalanadi */
  readyVersion: string | null;
}

export const desktopUpdatePhase = ({ status, wanted, installing, failed, readyVersion }: DesktopUpdateInputs): DesktopUpdatePhase => {
  if (installing || status.state === 'installing') return 'installing';
  if (failed !== null) return 'failed';
  switch (status.state) {
    case 'ready':
      return wanted ? 'countdown' : 'ready';
    case 'available':
    case 'downloading':
      return 'downloading';
    case 'idle':
    case 'checking':
      if (wanted) return 'downloading';
      return readyVersion !== null ? 'ready' : 'hidden';
    case 'error':
      // So'ralgan bo'lsa — «Qayta urinish» bosildi, qobiq javobi kutilmoqda (xabar yo'qolmasin)
      if (wanted) return 'downloading';
      return readyVersion !== null ? 'ready' : 'hidden';
    case 'uptodate':
      return wanted ? 'downloading' : 'hidden';
    default:
      return 'hidden';
  }
};

/**
 * «Yangilash» bosilganda nima qilinadi: tayyor bo'lsa — darhol o'rnatish; aks holda
 * so'rovni eslab qolish va (tekshiruv ketmayotgan bo'lsa) tekshiruvni boshlash.
 */
export const desktopUpdateAction = (state: DesktopUpdateStatus['state']): 'install' | 'wait' | 'check' => {
  if (state === 'ready') return 'install';
  if (state === 'idle' || state === 'uptodate' || state === 'error') return 'check';
  return 'wait';
};
