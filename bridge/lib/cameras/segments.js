'use strict';

/**
 * YOZUV BO'LAKLARI (segmentlar) — SOF hisob-kitob (testlanadi).
 *
 * Har kamera uchun ffmpeg `cams/<kamera>/<ishga-tushish>/YYYYMMDD-HHMMSS.ts` fayllarini
 * yozadi (har biri ~60 s). Fayl nomi — bo'lak boshlangan payt (kompyuter soati), oxiri —
 * shu ishga tushishdagi keyingi bo'lak boshi (oxirgisida — fayl o'zgargan payt).
 * O'yin videosi = shu bo'laklarning [boshlanish, tugash] oralig'iga tushgan qismi.
 * Bir kamera bir nechta stolni ko'rsa ham yozuv BIR marta saqlanadi.
 */

const fs = require('node:fs');
const path = require('node:path');

const NAME_RE = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.ts$/;

/** Fayl nomidagi mahalliy vaqt -> epoch ms (yaroqsiz bo'lsa null) */
function parseSegmentName(name) {
  const m = NAME_RE.exec(name);
  if (!m) return null;
  const date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
  const ms = date.getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Kamera papkasidagi bo'laklar ro'yxati (vaqt bo'yicha). `activeRunDir` — hozir yozayotgan
 * ishga tushish papkasi: uning oxirgi bo'lagi hali yozilmoqda (oxiri = hozir).
 */
function listSegments(cameraDir, { activeRunDir = null, now = Date.now() } = {}) {
  const out = [];
  let runs = [];
  try {
    runs = fs.readdirSync(cameraDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return out;
  }
  for (const run of runs) {
    const runDir = path.join(cameraDir, run);
    let files = [];
    try {
      files = fs.readdirSync(runDir);
    } catch {
      continue;
    }
    const items = [];
    for (const name of files) {
      const start = parseSegmentName(name);
      if (start == null) continue;
      const file = path.join(runDir, name);
      let stat;
      try {
        stat = fs.statSync(file);
      } catch {
        continue;
      }
      if (stat.size <= 0) continue;
      items.push({ file, run: runDir, start, size: stat.size, mtime: stat.mtimeMs });
    }
    items.sort((a, b) => a.start - b.start);
    const active = activeRunDir && path.resolve(activeRunDir) === path.resolve(runDir);
    items.forEach((item, i) => {
      const next = items[i + 1];
      let end;
      if (next) end = Math.max(item.start + 500, Math.min(next.start, Math.max(item.mtime, item.start + 500)));
      else if (active) end = Math.max(item.start + 500, now);
      else end = Math.max(item.start + 500, item.mtime);
      out.push({ ...item, end, open: Boolean(active && !next) });
    });
  }
  out.sort((a, b) => a.start - b.start);
  return out;
}

/**
 * [fromMs, toMs] oralig'iga tushgan bo'lak qismlari: har biri o'z oralig'i va taxminiy
 * hajmi (bo'lak hajmi x qoplangan ulush).
 */
function coverage(segments, fromMs, toMs) {
  const pieces = [];
  for (const seg of segments) {
    const from = Math.max(fromMs, seg.start);
    const to = Math.min(toMs, seg.end);
    if (to - from < 200) continue;
    const span = Math.max(1, seg.end - seg.start);
    pieces.push({
      file: seg.file,
      segStart: seg.start,
      segEnd: seg.end,
      from,
      to,
      bytes: seg.size * Math.min(1, (to - from) / span),
    });
  }
  return pieces;
}

const round1 = (x) => Math.round(x * 10) / 10;
/** Shundan uzun uzilish bo'lsa qism bo'linadi (tugmadagi vaqt oralig'i to'g'ri bo'lsin) */
const GAP_SPLIT_MS = 30_000;
/**
 * Qismlarga bo'lish (Telegram chegarasi): ketma-ket bo'laklar yig'ilib boradi, chegaraga
 * yetganda yangi qism. Bitta bo'lakning o'zi katta bo'lsa — vaqt bo'yicha teng bo'linadi.
 * Natija bo'lak boshidan (clipStartMs) sekundlarda.
 */
function planParts(pieces, clipStartMs, maxPartBytes, { maxParts = 200 } = {}) {
  const target = Math.max(1024 * 1024, Math.floor(maxPartBytes * 0.9));
  const units = [];
  for (const p of pieces) {
    const k = Math.max(1, Math.ceil(p.bytes / target));
    const step = (p.to - p.from) / k;
    for (let i = 0; i < k; i += 1) {
      units.push({ from: p.from + step * i, to: i === k - 1 ? p.to : p.from + step * (i + 1), bytes: p.bytes / k });
    }
  }
  const parts = [];
  let cur = null;
  for (const u of units) {
    // Chegaraga yetdi yoki yozuvda katta uzilish (kamera o'chib qolgan) — yangi qism
    if (cur && (cur.bytes + u.bytes > target || u.from - cur.to > GAP_SPLIT_MS)) {
      parts.push(cur);
      cur = null;
    }
    if (!cur) cur = { from: u.from, to: u.to, bytes: 0 };
    cur.to = u.to;
    cur.bytes += u.bytes;
  }
  if (cur) parts.push(cur);

  // Juda qisqa (<1 s) qismlar oldingisiga qo'shiladi (server 0.5 s dan qisqasini qabul qilmaydi)
  const merged = [];
  for (const p of parts) {
    const prev = merged[merged.length - 1];
    if (p.to - p.from < 1000 && prev && prev.bytes + p.bytes <= maxPartBytes) {
      prev.to = p.to;
      prev.bytes += p.bytes;
    } else if (p.to - p.from >= 1000) {
      merged.push({ ...p });
    }
  }
  const list = merged.length > maxParts ? merged.slice(-maxParts) : merged;
  return list.map((p) => ({
    startSec: Math.max(0, round1((p.from - clipStartMs) / 1000)),
    durationSec: Math.max(1, round1((p.to - p.from) / 1000)),
    sizeBytes: Math.max(1, Math.min(maxPartBytes, Math.round(p.bytes))),
  }));
}

/** Yozilgan sekundlar va taxminiy hajm */
function summarize(pieces) {
  let ms = 0;
  let bytes = 0;
  for (const p of pieces) {
    ms += p.to - p.from;
    bytes += p.bytes;
  }
  return { recordedSeconds: Math.round(ms / 1000), sizeBytes: Math.round(bytes) };
}

/**
 * Qaysi bo'lak fayllari O'CHIRILADI: hech bir saqlanayotgan o'yin oralig'iga tushmaydigan va
 * `keepRecentMs` dan eski bo'lgan (hozir yozilayotganlari hech qachon).
 */
function segmentsToDelete(segments, keepRanges, { now = Date.now(), keepRecentMs = 10 * 60_000 } = {}) {
  return segments.filter((seg) => {
    if (seg.open) return false;
    if (seg.end > now - keepRecentMs) return false;
    return !keepRanges.some((r) => seg.start < r.to + 5000 && seg.end > r.from - 5000);
  });
}

module.exports = { parseSegmentName, listSegments, coverage, planParts, summarize, segmentsToDelete };
