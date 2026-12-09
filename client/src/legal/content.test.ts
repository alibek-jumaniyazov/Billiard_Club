import { describe, expect, it } from 'vitest';
import { CONTACT } from '../seo/site';
import { LEGAL_DOCS, LEGAL_PATH, legalDateLabel, parseInline, type LegalDocKey } from './content';

const KEYS: LegalDocKey[] = ['privacy', 'deletion'];

/** Hujjatning barcha matnlari — tekshiruvlar uchun */
const allText = (key: LegalDocKey, lang: 'uz' | 'ru'): string[] => {
  const doc = LEGAL_DOCS[key][lang];
  return [
    doc.title,
    doc.description,
    ...doc.intro,
    ...doc.sections.flatMap((s) => [s.title, ...(s.paragraphs ?? []), ...(s.items ?? []), ...(s.steps ?? []), ...(s.after ?? [])]),
  ];
};

describe('huquqiy sahifalar matni', () => {
  it("o'zbekcha va ruscha tahrirlarda bo'limlar bir xil va bo'sh emas", () => {
    for (const key of KEYS) {
      const uz = LEGAL_DOCS[key].uz.sections;
      const ru = LEGAL_DOCS[key].ru.sections;
      expect(uz.map((s) => s.id)).toEqual(ru.map((s) => s.id));
      for (const section of [...uz, ...ru]) {
        const lines = [...(section.paragraphs ?? []), ...(section.items ?? []), ...(section.steps ?? [])];
        expect(lines.length, `${key}/${section.id}`).toBeGreaterThan(0);
      }
    }
  });

  it('aloqa manzillari va ichki havolalar to‘g‘ri', () => {
    const known = new Set(Object.values(LEGAL_PATH));
    for (const key of KEYS) {
      for (const lang of ['uz', 'ru'] as const) {
        const text = allText(key, lang).join('\n');
        expect(text).toContain(CONTACT.email);
        expect(text).toContain(CONTACT.telegram);
        const links = allText(key, lang).flatMap((line) => parseInline(line)).filter((p) => p.kind === 'link');
        for (const link of links) {
          if (link.kind !== 'link') continue;
          if (link.href.startsWith('/')) expect(known.has(link.href), link.href).toBe(true);
          else expect(link.href).toMatch(/^(https:\/\/|mailto:|tel:\+)/);
        }
      }
    }
    // Maxfiylik siyosati hisobni o'chirish sahifasiga yo'naltiradi (Google Play talabi)
    expect(allText('privacy', 'uz').join('\n')).toContain(`](${LEGAL_PATH.deletion})`);
  });

  it("o'chirish sahifasi nimalar o'chishi va saqlanishini aytadi", () => {
    for (const lang of ['uz', 'ru'] as const) {
      const ids = LEGAL_DOCS.deletion[lang].sections.map((s) => s.id);
      expect(ids).toEqual(expect.arrayContaining(['how', 'deleted', 'kept']));
      expect(LEGAL_DOCS.deletion[lang].sections.find((s) => s.id === 'how')?.steps?.length).toBe(4);
    }
  });
});

describe('parseInline', () => {
  it('qalin matn va havolalarni ajratadi', () => {
    expect(parseInline('**Telegram:** [@bot](https://t.me/bot) orqali.')).toEqual([
      { kind: 'bold', text: 'Telegram:' },
      { kind: 'text', text: ' ' },
      { kind: 'link', text: '@bot', href: 'https://t.me/bot' },
      { kind: 'text', text: ' orqali.' },
    ]);
    expect(parseInline('oddiy matn')).toEqual([{ kind: 'text', text: 'oddiy matn' }]);
  });
});

describe('legalDateLabel', () => {
  it('sanani tilga mos yozadi', () => {
    expect(legalDateLabel('uz', '2026-12-09')).toBe('2026-yil 9-dekabr');
    expect(legalDateLabel('ru', '2026-12-09')).toBe('9 декабря 2026 г.');
    expect(legalDateLabel('ru', '2027-03-01')).toBe('1 марта 2027 г.');
  });
});
