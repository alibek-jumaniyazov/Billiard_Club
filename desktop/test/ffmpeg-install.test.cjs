const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { spawnSync } = require('node:child_process');
const { SCRIPT_NAME, isSupported, scriptDir, formatExitCode, launchSpec, runInstaller } = require('../ffmpeg-install');

/**
 * FFMPEG NI AVTOMATIK O'RNATISH — terminal buyrug'i va tools/install-ffmpeg.ps1.
 * Skript haqiqiy winget o'rniga soxta winget.cmd bilan sinaladi (internetga chiqilmaydi,
 * yangi oyna ochilmaydi).
 */

const SCRIPT = path.join(__dirname, '..', 'tools', SCRIPT_NAME);
const WINGET_ARGS = 'install -e --id Gyan.FFmpeg.Essentials --source winget --accept-source-agreements --accept-package-agreements';
const ALREADY_INSTALLED = -1978335189; // 0x8A15002B — yangilanish yo'q (paket bor)
const isWindows = process.platform === 'win32';
const POWERSHELL = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

test('terminal buyrug‘i qat’iy: tizim yo‘llari, papka faqat cwd orqali, til ro‘yxatdan', () => {
  const dir = 'C:\\Users\\A&B ^%x%\\Billiard Club\\resources\\tools';
  const spec = launchSpec({ lang: 'ru', dir, env: { SystemRoot: 'C:\\Windows' } });
  assert.equal(spec.file, 'C:\\Windows\\System32\\cmd.exe');
  assert.deepEqual(spec.args, [
    '/d',
    '/s',
    '/c',
    '"start "Billiard Club - FFmpeg" /wait "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File install-ffmpeg.ps1 -Lang ru"',
  ]);
  assert.deepEqual(spec.options, { cwd: dir, windowsHide: true, windowsVerbatimArguments: true, stdio: 'ignore' });
  assert.ok(!spec.args.join(' ').includes('A&B'), 'papka nomidagi & buyruq qatoriga tushmaydi');

  const odd = launchSpec({ lang: 'ru & calc', dir, env: { SystemRoot: 'C:\\Win"dows & calc' } });
  assert.match(odd.args[3], / -Lang uz"$/, 'noma’lum til — uz');
  assert.equal(odd.file, 'C:\\Windows\\System32\\cmd.exe', 'g‘alati SystemRoot ishlatilmaydi');
  assert.equal(launchSpec({ dir, env: { SystemRoot: 'D:\\WINDOWS' } }).file, 'D:\\WINDOWS\\System32\\cmd.exe');
});

test('skript papkasi, chiqish kodi va platforma', () => {
  assert.equal(scriptDir({ packaged: true, resourcesPath: path.join('C:', 'App', 'resources'), appDir: 'x' }), path.join('C:', 'App', 'resources', 'tools'));
  assert.equal(scriptDir({ packaged: false, resourcesPath: 'y', appDir: path.join('C:', 'repo', 'desktop') }), path.join('C:', 'repo', 'desktop', 'tools'));
  assert.equal(formatExitCode(0), '0x00000000');
  assert.equal(formatExitCode(2316632107), '0x8A15002B');
  assert.equal(formatExitCode(ALREADY_INSTALLED), '0x8A15002B');
  assert.equal(formatExitCode(null), '—');
  assert.equal(isSupported('win32'), true);
  assert.equal(isSupported('darwin'), false);
});

test('runInstaller: oyna yopilishini kutadi; xatoda ham va’da bajariladi', async () => {
  const calls = [];
  const exitWith = (code) => (file, args, options) => {
    calls.push({ file, args, options });
    const child = new EventEmitter();
    setImmediate(() => child.emit('exit', code));
    return child;
  };
  const env = { SystemRoot: 'C:\\Windows' };
  assert.deepEqual(await runInstaller({ lang: 'uz', dir: 'C:\\tools', env, spawnImpl: exitWith(0), exists: () => true }), { code: 0, error: null });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.cwd, 'C:\\tools');

  const missing = await runInstaller({ lang: 'uz', dir: 'C:\\tools', env, spawnImpl: exitWith(0), exists: () => false });
  assert.match(missing.error, /install-ffmpeg\.ps1/);
  assert.equal(calls.length, 1, 'skript bo‘lmasa terminal ochilmaydi');

  const failing = (file) => {
    const child = new EventEmitter();
    setImmediate(() => child.emit('error', new Error(`spawn ${file} ENOENT`)));
    return child;
  };
  assert.match((await runInstaller({ dir: 'C:\\tools', env, spawnImpl: failing, exists: () => true })).error, /ENOENT/);
  const throwing = () => {
    throw new Error('EPERM');
  };
  assert.deepEqual(await runInstaller({ dir: 'C:\\tools', env, spawnImpl: throwing, exists: () => true }), { code: null, error: 'EPERM' });
});

test('o‘rnatish skripti: UTF-8 BOM, sintaksis xatosiz, buyruq sahifadagi bilan bir xil', { skip: !isWindows }, () => {
  const raw = fs.readFileSync(SCRIPT);
  assert.deepEqual([...raw.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'BOM siz PowerShell 5.1 o‘zbekcha/ruscha matnni buzadi');
  const parse = spawnSync(POWERSHELL, [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    '$e = $null; [void][System.Management.Automation.Language.Parser]::ParseFile($env:SCRIPT_PATH, [ref]$null, [ref]$e); $e.Count',
  ], { env: { ...process.env, SCRIPT_PATH: SCRIPT }, encoding: 'utf8', timeout: 60_000 });
  assert.equal(parse.stdout.trim(), '0', parse.stderr);

  const page = path.join(__dirname, '..', '..', 'client', 'src', 'pages', 'Cameras.tsx');
  if (fs.existsSync(page)) {
    assert.ok(fs.readFileSync(page, 'utf8').includes(`'winget ${WINGET_ARGS}'`), 'Kameralar sahifasidagi buyruq skriptdagi bilan bir xil bo‘lsin');
  }
});

/** PATH ni almashtirib (Windows'da kalit nomi har xil yozilishi mumkin) muhit tuzadi */
const envWithPath = (value, extra = {}) => {
  const env = { ...process.env, ...extra };
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key];
  env.Path = value;
  return env;
};

/** Skriptni shu jarayonda ishga tushiradi: chiqish UTF-8 da qaytadi, Enter — stdin dan */
const runScript = ({ lang, pathValue, code = 0, input = '' }) =>
  spawnSync(POWERSHELL, [
    '-NoLogo',
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-Command',
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8; & $env:SCRIPT_PATH -Lang $env:SCRIPT_LANG; exit $LASTEXITCODE',
  ], {
    env: envWithPath(pathValue, { SCRIPT_PATH: SCRIPT, SCRIPT_LANG: lang, FAKE_WINGET_CODE: String(code) }),
    input,
    encoding: 'utf8',
    timeout: 60_000,
  });

test('o‘rnatish skripti soxta winget bilan: muvaffaqiyat, allaqachon bor, xato, winget yo‘q', { skip: !isWindows }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ffinst-'));
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'ffinst-empty-'));
  try {
    fs.writeFileSync(path.join(dir, 'winget.cmd'), '@echo off\r\n>"%~dp0args.txt" echo %*\r\nexit /b %FAKE_WINGET_CODE%\r\n');
    const argsFile = path.join(dir, 'args.txt');

    const ok = runScript({ lang: 'uz', pathValue: dir, code: 0 });
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(fs.readFileSync(argsFile, 'utf8').trim(), WINGET_ARGS, 'winget aynan shu parametrlar bilan chaqiriladi');
    assert.match(ok.stdout, /> winget install -e --id Gyan\.FFmpeg\.Essentials --source winget/);
    assert.match(ok.stdout, /FFmpeg o'rnatildi/);

    const already = runScript({ lang: 'ru', pathValue: dir, code: ALREADY_INSTALLED });
    assert.equal(already.status | 0, ALREADY_INSTALLED, already.stderr);
    assert.match(already.stdout, /уже установлен/);

    const failed = runScript({ lang: 'uz', pathValue: dir, code: 5, input: '\r\n' });
    assert.equal(failed.status, 5, failed.stderr);
    assert.match(failed.stdout, /kod 0x00000005/);
    assert.match(failed.stdout, /ffmpeg\.exe ni tanlash/);

    const noWinget = runScript({ lang: 'ru', pathValue: empty, input: '\r\n' });
    assert.equal(noWinget.status, 9009, noWinget.stderr);
    assert.match(noWinget.stdout, /нет winget/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(empty, { recursive: true, force: true });
  }
});
