# Billiard Club — Android ilova

`mobile/` — Android ilova (APK). [Capacitor](https://capacitorjs.com) qobig'i:
desktop dasturi kabi ilova veb-ilovaning **nusxasini saqlamaydi**, ishlayotgan
serverni ochadi (standart: `https://billiardclub.uz`).

Natija:

- kassa, hisobot va boshqa hamma narsa serverdagi bilan **bir xil versiyada**;
- yangi imkoniyatlar APK ni qayta o'rnatmasdan **darhol** keladi;
- internet uzilsa — veb-ilovaning service worker'i ishlaydi (oflayn navbat);
  server umuman ochilmasa — `www/offline.html`: aloqa qaytishi bilan ilova
  o'zi ochiladi (har 5 soniyada tekshiradi), "Qayta urinish" tugmasi ham bor.

**Dastur, sayt emas** (1.2.0 dan):

- veb-ilova qobiqni user-agent'dagi `BilliardClubAndroid/<versiya>` dan taniydi
  (`client/src/utils/appShell.ts`) va **reklama sahifasini (landing) ko'rsatmaydi** —
  ilova to'g'ridan-to'g'ri kirish yoki ish ekranidan ochiladi (Windows dasturi ham shunday);
- ilova `/login` dan ochiladi (`capacitor.config.ts` → `server.appStartPath`), ro'yxatdan
  o'tish va yuklab olish sahifalari ham faqat saytda; oflayn sahifa aloqa tiklanganda
  to'g'ridan-to'g'ri kirish sahifasiga qaytadi (1.2.1);
- "ilovani o'rnating / yuklab oling" takliflari dastur ichida yashirin;
- brend splash ekrani birinchi sahifa yuklanguncha turadi (8 s gacha) — bo'sh qora
  oyna ko'rinmaydi (`MainActivity.java`);
- ikki barmoq bilan kattalashtirish, chetga tortilgandagi yorug'lik, matnni uzoq bosib
  belgilash va bosish chaqnashi o'chirilgan (kiritish maydonlarida belgilash ishlaydi).

**Fayl orqali kirib bo'lmaydi** (1.2.1 dan):

- WebView qurilmadagi `file://` sahifalarni ochmaydi, fayl URL'laridan boshqa
  manbalarga ham kira olmaydi (`MainActivity.java`);
- ilova ma'lumotlari (kirish tokeni, oflayn navbat) Google zaxira nusxasiga ham, yangi
  telefonga ko'chirishga ham tushmaydi: `allowBackup="false"`, `fullBackupContent="false"`
  va `res/xml/data_extraction_rules.xml` (Android 12+);
- APK doim bitta kalit bilan imzolanadi (pastda "Imzo kaliti"): boshqa kalit bilan
  imzolangan o'zgartirilgan APK eski ilova ustiga o'rnatilmaydi.

## APK yig'ish

```bash
cd mobile
npm install
npm run build:apk          # imzolangan release APK → mobile/dist/BilliardClub-<versiya>.apk
npm run build:apk:debug    # debug APK (sinov uchun)
npm run build:aab          # Google Play uchun imzolangan AAB → mobile/dist/BilliardClub-<versiya>.aab
```

Talablar: **JDK 21** va **Android SDK** (platform 36, build-tools 35/36).
Skript ularni avval `JAVA_HOME` / `ANDROID_HOME` dan, bo'lmasa loyiha ichidagi
`runtime.local/android-toolchain/` dan oladi (git'ga kirmaydi).

Boshqa server uchun:

```bash
BILLIARDCLUB_URL=https://mening-serverim.uz npm run build:apk
```

## Imzo kaliti (MUHIM)

Birinchi release yig'ishda skript kalitni o'zi yaratadi:

- `android/keystore/billiard-release.jks`
- `android/keystore.properties` (parol)

Ikkalasi ham **git'ga kirmaydi**. Ularni xavfsiz joyda zaxiralang: kalit
yo'qolsa, o'rnatilgan ilovalarni yangi versiyaga **yangilab bo'lmaydi**
(Android imzosi mos kelmaydigan APK ni rad etadi).

## Tarqatish

1. `npm run build:apk` → `mobile/dist/BilliardClub-<versiya>.apk`
2. Superadmin paneli → **Desktop relizlari** → platforma: **Android (APK)** → yuklash → **Nashr etish**
3. Klublar `/download` sahifasini telefonda ochadi — APK va o'rnatish qadamlari ko'rinadi.

Yangi versiya: `mobile/package.json` dagi `version` ni oshiring (versionCode
avtomatik hisoblanadi: `1.2.3` → `10203`).

Ilova o'z versiyasini user-agent'ga yozadi (`BilliardClubAndroid/<versiya>`,
`capacitor.config.ts`). Veb-ilova shu bo'yicha eski APK ni aniqlab, ilova ichida
bir martalik "Yangilash" bannerini ko'rsatadi (istalgan hisobda, tizimga kirmasdan
ham — kirish sahifasida); APK tizim brauzerida yuklanadi
(`MainActivity.java` — WebView fayllarni o'zi yuklamaydi). Imzo kaliti har doim
bir xil bo'lishi SHART — aks holda yangi APK eski ustiga o'rnatilmaydi.

## Google Play

`npm run build:aab` → `mobile/dist/BilliardClub-<versiya>.aab` (Play Console'ga
shu fayl yuklanadi; imzo yig'ishdan keyin `jarsigner` bilan tekshiriladi).
To'liq qadamlar — `docs/GOOGLE-PLAY.md`.

AAB user-agent'ga `BilliardClubStore/play` belgisini ham yozadi
(`capacitor.config.ts`). Veb-ilova shu belgi bo'yicha Play qoidalariga
moslashadi (`client/src/utils/appShell.ts` → `isPlayStoreBuild`):

- **yangilanish faqat Google Play orqali** — saytdan APK yuklash banneri chiqmaydi
  (Play ilovaning o'zini boshqa manbadan yangilashini taqiqlaydi);
- **obuna ilova ichida sotilmaydi** — tariflar, narxlar, to'lov va kupon oynalari,
  "tarifni oshirish" tugmalari yashirin; obuna holati (tarif, muddat, cheklovlar)
  ko'rinadi.

Saytdan tarqatiladigan APK da belgi yo'q — u avvalgidek ishlaydi.

## Ikonka va splash

`node desktop/build/make-icons.mjs` — desktop, PWA va Android ikonkalari hamda
splash ekranlarni bitta brend belgisidan qayta chizadi (bog'liqliksiz).

## Bulutda yig'ish (GitHub Actions)

`.github/workflows/android.yml` — `mobile-v*` tegi yoki qo'lda ishga tushirilganda
debug APK yig'adi va artefakt sifatida saqlaydi. Release imzosi uchun
repozitoriy sirlariga `ANDROID_KEYSTORE_BASE64` va `ANDROID_KEYSTORE_PASSWORD`
qo'shing — workflow ular bo'lsa imzolangan release APK va Google Play uchun AAB
(`billiard-club-aab` artefakti) yig'adi.
