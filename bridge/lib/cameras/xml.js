'use strict';

/**
 * Kichik XML yordamchilari — Hikvision ISAPI, SADP va ONVIF javoblari uchun.
 *
 * Bu qurilmalar javoblari sodda va oldindan ma'lum tuzilishda (bir xil nomli teglar
 * bir-birining ichida kelmaydi), shuning uchun to'liq XML tahlilchisi kerak emas.
 * Nom maydoni prefikslari (`<d:XAddrs>`, `<tds:Device>`) e'tiborga olinmaydi.
 * npm bog'liqligi YO'Q.
 */

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** &amp; &lt; &#39; &#x27; ... -> belgi */
function decode(text) {
  return String(text ?? '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code) => {
      if (code[0] === '#') {
        const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
        return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : whole;
      }
      return ENTITIES[code.toLowerCase()] ?? whole;
    });
}

const escapeRe = (name) => String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** `<tag ...>ichi</tag>` bloklarining ICHKI qismi (prefiks bilan ham: `<x:tag>`) */
function blocks(xml, tag) {
  const name = escapeRe(tag);
  const re = new RegExp(`<(?:[\\w.-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w.-]+:)?${name}\\s*>`, 'g');
  const out = [];
  const source = String(xml ?? '');
  let m;
  while ((m = re.exec(source)) !== null) out.push(m[1]);
  return out;
}

/** Birinchi `<tag>` matni (tozalangan) yoki null */
function text(xml, tag) {
  const found = blocks(xml, tag)[0];
  if (found === undefined) return null;
  const value = decode(found).trim();
  return value;
}

/** Butun son yoki null */
function int(xml, tag) {
  const value = text(xml, tag);
  if (value === null || !/^-?\d+$/.test(value)) return null;
  return Number(value);
}

/** 'true' / 'false' -> boolean, boshqasi -> null */
function bool(xml, tag) {
  const value = text(xml, tag);
  if (value === null) return null;
  if (/^true$/i.test(value)) return true;
  if (/^false$/i.test(value)) return false;
  return null;
}

/** XML matnga qo'yish uchun ekranlash */
function escape(value) {
  return String(value ?? '').replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]);
}

module.exports = { decode, blocks, text, int, bool, escape };
