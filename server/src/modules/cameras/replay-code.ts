import { randomBytes } from 'node:crypto';

/**
 * O'YIN KODI — mijoz chekda ko'radigan va botga yozadigan kod.
 *
 * Alifbo: Crockford base32 (0-9, A-Z, lekin I, L, O, U yo'q) — qo'lda yozishda
 * adashtirilmaydi: mijoz O yozsa 0, I yoki L yozsa 1 deb o'qiladi. 8 belgi = 40 bit
 * (~1,1 trillion variant) — bot urinishlar cheklovi bilan birga taxmin qilib
 * topishning amaliy imkoni yo'q. Ko'rinishi: K7M2-Q9XP.
 */
export const REPLAY_CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const REPLAY_CODE_LENGTH = 8;

const CODE_RE = /^[0-9A-HJKMNP-TV-Z]{8}$/;

/** Tasodifiy kod: har bayt 32 ga bo'linadi (256 = 8·32 — taqsimot teng) */
export function generateReplayCode(bytes: (size: number) => Buffer = randomBytes): string {
  const buf = bytes(REPLAY_CODE_LENGTH);
  let out = '';
  for (let i = 0; i < REPLAY_CODE_LENGTH; i += 1) out += REPLAY_CODE_ALPHABET[buf[i] & 31];
  return out;
}

/** Foydalanuvchi yozgan kodni kanonik ko'rinishga keltiradi (yaroqsiz bo'lsa null) */
export function normalizeReplayCode(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 40) return null;
  const cleaned = input
    .toUpperCase()
    .replace(/[\s\-_.·–—]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  return CODE_RE.test(cleaned) ? cleaned : null;
}

/**
 * Xabardan kodni ajratadi. ATAYLAB QAT'IY: butun xabar kod bo'lishi (ixtiyoriy
 * «kod:» so'zi bilan) shart — oddiy suhbat matni ("hello world") tasodifan kod deb
 * o'qilib, noto'g'ri urinishlar hisobini oshirmasin.
 */
export function extractReplayCode(text: unknown): string | null {
  if (typeof text !== 'string') return null;
  const m = /^\s*(?:(?:kod|код|code)\s*[:№#]?\s*)?([0-9A-Za-z]{4}[\s\-–—]?[0-9A-Za-z]{4})\s*$/i.exec(text);
  return m ? normalizeReplayCode(m[1]) : null;
}

/** Ko'rsatish uchun: K7M2Q9XP -> K7M2-Q9XP */
export const formatReplayCode = (code: string): string =>
  code.length === REPLAY_CODE_LENGTH ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
