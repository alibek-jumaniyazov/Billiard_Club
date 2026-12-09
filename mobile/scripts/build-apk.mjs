/**
 * Android ilovani yig'ish — bitta buyruq:
 *   npm run build:apk          # imzolangan release APK (sayt orqali tarqatish uchun)
 *   npm run build:apk:debug    # debug APK (sinov uchun)
 *   npm run build:aab          # imzolangan AAB — Google Play'ga yuklash uchun
 *
 * Nima qiladi:
 *  1. JDK 21 va Android SDK ni topadi: muhit o'zgaruvchilari (JAVA_HOME,
 *     ANDROID_HOME) yoki loyiha ichidagi runtime.local/android-toolchain/.
 *  2. Release/AAB uchun imzo kaliti bo'lmasa — bir marta yaratadi
 *     (android/keystore/*.jks + android/keystore.properties, git'ga kirmaydi).
 *  3. `cap sync android` — www va capacitor.config.ts ni nativ loyihaga ko'chiradi.
 *  4. Gradle bilan yig'adi va APK/AAB ni mobile/dist/ ga nom+versiya bilan qo'yadi.
 *
 * Tarqatish kanali user-agent'ga yoziladi (capacitor.config.ts): AAB da
 * `BilliardClubStore/play` belgisi bor — veb-ilova Google Play versiyasida
 * saytdan APK yangilash taklifini va obuna xaridini ko'rsatmaydi (Play
 * qoidalari). Belgi faqat rejimga bog'liq: APK yig'ishda muhitda qolib ketgan
 * BILLIARDCLUB_STORE ham hisobga olinmaydi.
 *
 * Boshqa server uchun: BILLIARDCLUB_URL=https://mening-serverim.uz npm run build:apk
 */
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const MOBILE = resolve(HERE, '..');
const ANDROID = join(MOBILE, 'android');
const TOOLCHAIN = resolve(MOBILE, '..', 'runtime.local', 'android-toolchain');
const isWin = process.platform === 'win32';
/** release — sayt uchun APK; debug — sinov APK; bundle — Google Play uchun AAB */
const mode = ['debug', 'bundle'].includes(process.argv[2]) ? process.argv[2] : 'release';
/** Imzolanadigan yig'ish (release APK va Play AAB) */
const signed = mode !== 'debug';

const log = (msg) => console.log(`› ${msg}`);

/* ---------------------------------------------------------------- Muhit */

const javaHome = process.env.JAVA_HOME && existsSync(join(process.env.JAVA_HOME, 'bin'))
  ? process.env.JAVA_HOME
  : join(TOOLCHAIN, 'jdk');
const androidHome = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || join(TOOLCHAIN, 'sdk');
if (!existsSync(join(javaHome, 'bin'))) {
  throw new Error(`JDK 21 topilmadi: ${javaHome}. JAVA_HOME ni o'rnating (mobile/README.md).`);
}
if (!existsSync(androidHome)) {
  throw new Error(`Android SDK topilmadi: ${androidHome}. ANDROID_HOME ni o'rnating (mobile/README.md).`);
}
const env = {
  ...process.env,
  JAVA_HOME: javaHome,
  ANDROID_HOME: androidHome,
  ANDROID_SDK_ROOT: androidHome,
  PATH: `${join(javaHome, 'bin')}${isWin ? ';' : ':'}${process.env.PATH}`,
};
// Tarqatish kanali FAQAT rejimdan olinadi (capacitor.config.ts o'qiydi):
// AAB — Google Play, APK — sayt (/download)
if (mode === 'bundle') env.BILLIARDCLUB_STORE = 'play';
else delete env.BILLIARDCLUB_STORE;
// Gradle SDK yo'lini local.properties dan o'qiydi (fayl git'ga kirmaydi)
writeFileSync(join(ANDROID, 'local.properties'), `sdk.dir=${androidHome.replace(/\\/g, '/')}\n`);

/* --------------------------------------------------------------- Versiya */

const pkg = JSON.parse(readFileSync(join(MOBILE, 'package.json'), 'utf8'));
const version = pkg.version;
const [major, minor, patch] = version.split('.').map((n) => parseInt(n, 10) || 0);
const versionCode = major * 10000 + minor * 100 + patch;

/* ------------------------------------------------------ Release imzo kaliti */

const keystoreProps = join(ANDROID, 'keystore.properties');
if (signed && !existsSync(keystoreProps)) {
  log("Imzo kaliti yo'q — yangisi yaratilmoqda (bir marta)...");
  mkdirSync(join(ANDROID, 'keystore'), { recursive: true });
  const password = randomBytes(24).toString('base64url');
  execFileSync(join(javaHome, 'bin', isWin ? 'keytool.exe' : 'keytool'), [
    '-genkeypair', '-v',
    '-keystore', join(ANDROID, 'keystore', 'billiard-release.jks'),
    '-storetype', 'PKCS12',
    '-alias', 'billiardclub',
    '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000',
    '-dname', 'CN=Billiard Club, O=billiardclub.uz, C=UZ',
    '-storepass', password, '-keypass', password,
  ], { stdio: 'ignore', env });
  writeFileSync(keystoreProps, [
    '# Billiard Club release imzosi — GIT\'GA QO\'SHMANG, zaxira nusxasini saqlang.',
    '# Kalit yo\'qolsa, o\'rnatilgan ilovalarni yangilab bo\'lmaydi.',
    'storeFile=keystore/billiard-release.jks',
    `storePassword=${password}`,
    'keyAlias=billiardclub',
    `keyPassword=${password}`,
    '',
  ].join('\n'));
  log('Kalit yaratildi: android/keystore/billiard-release.jks (parol: android/keystore.properties)');
}

/* ------------------------------------------------------------- Yig'ish */

const npx = isWin ? 'npx.cmd' : 'npx';
log('cap sync android...');
execFileSync(npx, ['cap', 'sync', 'android'], { cwd: MOBILE, stdio: 'inherit', env, shell: isWin });

const task = { release: 'assembleRelease', debug: 'assembleDebug', bundle: 'bundleRelease' }[mode];
log(`gradle ${task} (versiya ${version}, kod ${versionCode})...`);
// To'liq yo'l: Windows cmd joriy papkadagi .bat ni nomi bilan topmaydi
execFileSync(isWin ? `"${join(ANDROID, 'gradlew.bat')}"` : './gradlew', [
  task,
  `-PappVersionName=${version}`,
  `-PappVersionCode=${versionCode}`,
  '--no-daemon',
], { cwd: ANDROID, stdio: 'inherit', env, shell: isWin });

const kind = mode === 'bundle' ? 'AAB' : 'APK';
const built = mode === 'bundle'
  ? join(ANDROID, 'app', 'build', 'outputs', 'bundle', 'release', 'app-release.aab')
  : join(ANDROID, 'app', 'build', 'outputs', 'apk', mode, `app-${mode}.apk`);
if (!existsSync(built)) throw new Error(`${kind} topilmadi: ${built}`);

// Google Play imzosiz AAB ni qabul qilmaydi — yuklashdan oldin shu yerda
// tekshiriladi (javob matni inglizcha bo'lsin: JDK tarjimalari bor)
if (mode === 'bundle') {
  const verify = execFileSync(
    join(javaHome, 'bin', isWin ? 'jarsigner.exe' : 'jarsigner'),
    ['-J-Duser.language=en', '-verify', built],
    { env, encoding: 'utf8' },
  );
  if (!/jar verified/i.test(verify)) {
    throw new Error(`AAB imzolanmagan: ${built} — android/keystore.properties ni tekshiring.`);
  }
}

mkdirSync(join(MOBILE, 'dist'), { recursive: true });
const fileName = mode === 'bundle'
  ? `BilliardClub-${version}.aab`
  : `BilliardClub-${version}${mode === 'debug' ? '-debug' : ''}.apk`;
const target = join(MOBILE, 'dist', fileName);
copyFileSync(built, target);
const sha256 = createHash('sha256').update(readFileSync(target)).digest('hex');
log(`Tayyor: ${target}`);
log(`Hajmi: ${(statSync(target).size / 1024 / 1024).toFixed(1)} MB · SHA-256: ${sha256}`);
if (mode === 'bundle') {
  log(`Google Play Console → reliz yaratish → shu AAB ni yuklang (versiya kodi ${versionCode}).`);
  log("Keyingi yuklashda mobile/package.json versiyasini oshiring — Play bir xil kodni qabul qilmaydi.");
}
