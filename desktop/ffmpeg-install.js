'use strict';

/**
 * FFMPEG NI AVTOMATIK O'RNATISH (Windows) — «Kameralar» sahifasidagi «Avtomatik o'rnatish» tugmasi.
 *
 * Alohida terminal oynasi ochiladi va unda tools/install-ffmpeg.ps1 winget orqali FFmpeg ni
 * o'rnatadi: admin jarayonni (yuklanish, xato matni) ko'rib turadi. Oyna yopilgach dastur
 * FFmpeg ni qayta qidiradi (cameras.js).
 *
 * Qanday ochiladi: yashirin cmd.exe -> `start "<sarlavha>" /wait powershell.exe -File ...`.
 * `start` yangi, KO'RINADIGAN konsol oynasini ochadi (Electron to'g'ridan-to'g'ri ishga
 * tushirgan konsol dasturining chiqishi oynada ko'rinmaydi), `/wait` esa oyna yopilguncha
 * kutadi — shunda o'rnatish tugaganini bilamiz.
 *
 * XAVFSIZLIK:
 *  - Buyruq va skript QAT'IY: sahifadan faqat til keladi va u ro'yxatdan tanlanadi ('uz' | 'ru').
 *  - Skript yo'li buyruq qatoriga yozilmaydi — ishchi papka (cwd) orqali beriladi: papka
 *    nomidagi bo'shliq yoki maxsus belgilar (& ^ % ") buyruqni buzmaydi.
 *  - cmd.exe va powershell.exe tizim papkasidan to'liq yo'l bilan olinadi.
 *  - Administrator huquqi so'ralmaydi (winget FFmpeg ni foydalanuvchi papkasiga o'rnatadi).
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const SCRIPT_NAME = 'install-ffmpeg.ps1';
const WINDOW_TITLE = 'Billiard Club - FFmpeg';
const LANGS = ['uz', 'ru'];
/** Tizim papkasi buyruq qatoriga qo'shtirnoq ichida yoziladi — faqat oddiy belgilar */
const SYSTEM_ROOT_RE = /^[A-Za-z]:\\[A-Za-z0-9 ._\\-]*$/;

const isSupported = (platform = process.platform) => platform === 'win32';

/** Skript papkasi: o'rnatilgan dasturda resources/tools, ishlab chiqishda desktop/tools */
const scriptDir = ({ packaged, resourcesPath, appDir }) =>
  packaged ? path.join(resourcesPath, 'tools') : path.join(appDir, 'tools');

/** Jurnal uchun chiqish kodi: winget xatolari 0x8A15.... ko'rinishida hujjatlangan */
const formatExitCode = (code) =>
  typeof code === 'number' ? `0x${(code >>> 0).toString(16).toUpperCase().padStart(8, '0')}` : '—';

/**
 * Terminal oynasini ochadigan buyruq (sof funksiya — testlanadi).
 * @param {{ lang?: string, dir: string, env?: NodeJS.ProcessEnv }} options
 */
function launchSpec({ lang, dir, env = process.env }) {
  const root = [env.SystemRoot, env.SYSTEMROOT, env.windir]
    .find((value) => typeof value === 'string' && SYSTEM_ROOT_RE.test(value)) || 'C:\\Windows';
  const powershell = path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const safeLang = LANGS.includes(lang) ? lang : 'uz';
  const line = `start "${WINDOW_TITLE}" /wait "${powershell}" -NoLogo -NoProfile -ExecutionPolicy Bypass -File ${SCRIPT_NAME} -Lang ${safeLang}`;
  return {
    file: path.win32.join(root, 'System32', 'cmd.exe'),
    // /s + tashqi qo'shtirnoq: cmd ichki qo'shtirnoqlarni o'zgartirmaydi (Node'ning `shell: true` usuli)
    args: ['/d', '/s', '/c', `"${line}"`],
    options: { cwd: dir, windowsHide: true, windowsVerbatimArguments: true, stdio: 'ignore' },
  };
}

/**
 * Terminalni ochadi va oyna yopilguncha kutadi. Xato tashlamaydi.
 * @returns {Promise<{ code: number|null, error: string|null }>}
 */
function runInstaller({ lang, dir, env = process.env, spawnImpl = spawn, exists = fs.existsSync }) {
  return new Promise((resolve) => {
    if (!exists(path.join(dir, SCRIPT_NAME))) {
      resolve({ code: null, error: `${SCRIPT_NAME} topilmadi` });
      return;
    }
    const spec = launchSpec({ lang, dir, env });
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    let child;
    try {
      child = spawnImpl(spec.file, spec.args, spec.options);
    } catch (err) {
      finish({ code: null, error: err instanceof Error ? err.message : String(err) });
      return;
    }
    child.once('error', (err) => finish({ code: null, error: err instanceof Error ? err.message : String(err) }));
    child.once('exit', (code) => finish({ code: typeof code === 'number' ? code : null, error: null }));
  });
}

module.exports = { SCRIPT_NAME, WINDOW_TITLE, isSupported, scriptDir, formatExitCode, launchSpec, runInstaller };
