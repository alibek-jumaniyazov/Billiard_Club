# Billiard Club — Desktop (Windows / macOS / Linux)

Kassa kompyuterida brauzer varag'i emas, **o'z ikonkasi va o'z oynasi bilan dastur**
sifatida ishlaydigan qobiq. Ichida — aynan o'sha ilova (yangi nusxa emas).

## Nima uchun qobiq ilovaning nusxasini saqlamaydi

Qobiq `https://billiardclub.uz` ni ochadi va shu holicha ko'rsatadi. Sabablari:

| Qaror | Sabab |
|---|---|
| **Yagona manba** | Brauzerda ham, desktopda ham AYNAN bir xil ilova. Ikki alohida build vaqt o'tib bir-biridan uzoqlashardi va "brauzerda ishlaydi, dasturda ishlamaydi" xatolari paydo bo'lardi. |
| **Oflayn baribir ishlaydi** | Ilovaning service worker'i (`client/sw/service-worker.js`) qobiqni keshlaydi, ma'lumot esa IndexedDB da (`client/src/offline/`). Internet uzilganda Chromium navigatsiyani service worker'ga uzatadi — dastur ochilaveradi. |
| **Cookie va CORS** | Manzil haqiqiy HTTPS domen bo'lgani uchun `httpOnly` refresh cookie, CORS va CSP veb-versiyadagidek ishlaydi. `file://` dan yuklashda bularning hammasini buzib qayta yozishga to'g'ri kelardi. |
| **Yangilanish** | Ilovaning O'ZI server yangilanishi bilan darhol yangilanadi. Qobiqning o'zi (Electron, oyna mantig'i) esa auto-updater orqali yangilanadi — pastga qarang. |

## Qobiq nima qo'shadi

- **O'z oynasi va ikonkasi** — Boshlash menyusi va ish stolida yorliq, tab/URL paneli yo'q
- **Oyna holati eslab qolinadi** — o'lcham, joylashuv, yoyilgan holat
- **Bitta nusxa** — ikkinchi marta ochilsa mavjud oyna faollashadi (ikki xil holat ko'rsatilmaydi)
- **Yopishdan oldin ogohlantirish** — yuborilmagan oflayn amallar bo'lsa aytadi
- **Tashqi havolalar tizim brauzerida** ochiladi, qobiq ichida emas
- **Qat'iy xavfsizlik**: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`;
  veb-sahifaga faqat ikkita funksiya ochiladi (`preload.js`)
- **Zaxira ekran** — birinchi ochilishda internet bo'lmasa tushunarli xabar (`offline.js`)
- **Faqat kirish joyi** — dastur `/login` dan ochiladi; reklama sahifasi (landing),
  ro'yxatdan o'tish va yuklab olish sahifalari faqat saytda. Dastur ichida ular kirish
  yoki ish ekraniga buriladi (`client/src/utils/appShell.ts`)
- **Fayl orqali buzib bo'lmaydi** — server manzili o'rnatilgan dasturda qulflangan
  (`config.json` va muhit o'zgaruvchisi e'tiborga olinmaydi); yorliqqa
  `--remote-debugging-port`, `--inspect`, `--proxy-server`, `--disable-web-security`,
  `--user-data-dir`, `--load-extension` kabi parametr qo'shib ochilsa dastur xabar
  berib yopiladi (`security.js` → `DANGEROUS_SWITCHES`); `app.asar` o'zgartirilsa
  Electron uni ochmaydi (ASAR integrity fuse)
- **Yangilanish dastur ichida, istalgan hisobda** — yangi versiya yuklanayotgani va
  tayyorligi har qanday rolda, hatto tizimga kirmasdan (kirish sahifasida) ham ko'rinadi;
  «Yangilash» bosilsa dastur yopiladi, oynasiz o'rnatiladi va o'zi qayta ochiladi;
  menyudan tekshirilganda natija xabari chiqadi (pastga qarang)
- **Chiroq markazi** (`lights.js`) — kassa kompyuteri relelarni o'zi boshqaradi, internet
  bo'lmasa ham (pastga qarang)

## Chiroq markazi (internetsiz chiroq boshqaruvi)

`lights.js` bridge agentining dvigatelini (`bridge/lib` → build paytida `bridge-lib/`,
`scripts/sync-bridge.cjs`) asosiy jarayonda ishga tushiradi:

- **Yoqish** veb-ilovadan: Chiroq boshqaruvi → Ulash → «Chiroq markazini yoqish». Ilova yangi
  bridge token oladi va uni IPC orqali beradi; token **faqat** `safeStorage` (Windows DPAPI)
  bilan shifrlanib `userData/lights/hub.json` ga yoziladi, sahifaga qaytmaydi. Shifrlash
  mavjud bo'lmasa markaz yoqilmaydi.
- **Holat fayli** `userData/lights/state.json` — oxirgi stollar holati, qoidalar va rele
  sozlamalari; parollar ham DPAPI bilan muhrlanadi. Jurnal: `userData/lights/hub.log` (1 MB aylanadi).
- **Fon rejimi** — markaz yoqiq bo'lsa oyna yopilganda dastur tizim tepsisida (soat yonida) qoladi
  va Windows ga kirganda `--hidden` bilan o'zi ishga tushadi. To'liq chiqish — tepsi menyusidagi «Chiqish».
- **IPC xavfsizligi** — barcha `billiardclub:lights:*` kanallari faqat ishonchli sahifadan
  (`trustedSender`) qabul qilinadi; sinov buyrug'i faqat serverda saqlangan stol sozlamasiga
  yuboriladi (ixtiyoriy IP ga so'rov yuborib bo'lmaydi), qidiruv orasida kamida 8 s.
- **Ixtiyoriy native paketlar** — `serialport` (COM, RS485, CH340) va `node-hid` (USB HID)
  `optionalDependencies` da; N-API prebuild ishlatiladi (`npmRebuild: false`). Yuklanmasa faqat
  shu turdagi relelar ishlamaydi, qolganlari ishlayveradi.

## Ishga tushirish (dasturchi uchun)

```bash
cd desktop
npm install

# Ishlab turgan xizmat bilan
npm start

# Lokal dev serverga ulanib
npm run dev            # BILLIARDCLUB_URL=http://localhost:5173
```

## Windows uchun o'rnatgich yasash

```bash
cd desktop
npm install
npm run dist:win
```

Natija: `desktop/release/Billiard Club Setup <versiya>.exe` — NSIS o'rnatgichi
(o'rnatish papkasini tanlash mumkin, ish stoli va Boshlash menyusi yorliqlari bilan).

> **Kod imzolash**: ishlab chiqarishga tarqatishda `.exe` ni imzolash tavsiya etiladi,
> aks holda Windows SmartScreen "noma'lum nashriyot" ogohlantirishini ko'rsatadi.
> Sertifikat olingach, `electron-builder` ga `win.certificateFile`/`certificatePassword`
> (yoki `CSC_LINK`/`CSC_KEY_PASSWORD` muhit o'zgaruvchilari) bering.

macOS: `npm run dist` → `.dmg`. Linux: `npm run dist` → `.AppImage`.

## Avtomatik yangilanish (o'z serveringizdan — GitHub ishlatilmaydi)

Qobiq `electron-updater` bilan **o'z serveringizdan** yangilanadi. Reliz
fayllari ham, yangilanish "feed" i ham platformaning o'zida turadi:

```
<server>/api/public/updates/latest.yml        <- Windows kanal fayli
<server>/api/public/updates/latest-mac.yml    <- macOS
<server>/api/public/updates/latest-linux.yml  <- Linux
<server>/api/public/updates/<fayl>            <- o'rnatgichning o'zi
```

Manzil **ishga tushganda** aniqlanadi (`updater.js` → `setFeedURL`), ya'ni klub
o'z serverida ishlasa yangilanishni ham o'sha serverdan oladi.
`package.json` dagi `publish` bloki faqat `app-update.yml` yaratish uchun.

**Oqim:** ishga tushgandan 20 soniya keyin va har 4 soatda tekshiriladi →
yangi versiya bo'lsa fonda yuklab olinadi → `sha512` tekshiriladi →
ilovada «Yangi versiya … tayyor» xabari chiqadi → **«Yangilash» bosilsa** dastur
yopiladi, o'rnatgich oynasiz (`/S`) ishlaydi va dastur **o'zi qayta ochiladi**
(bir necha soniya). Bosilmasa — dastur yopilganda o'rnatiladi.

Xabar **istalgan hisobda** (admin, kassir, operator) va **tizimga kirmasdan ham**
ko'rinadi: ish joyida sarlavha ostida, kirish/obuna sahifalarida esa ekran burchagida
(`client/src/components/ui/AppUpdates.tsx`). Yangilanishning o'zi hisobga bog'liq emas —
feed ochiq (`/api/public/updates`), rol tekshiruvi yo'q.

- Yuklanish paytida **«Yuklangach yangilash»** bosilsa — tayyor bo'lishi bilan o'zi
  o'rnatiladi. Yuklanish uzoq davom etgan bo'lsa (yoki oyna qayta yuklangan bo'lsa)
  avval 10 soniyalik sanoq chiqadi — «Bekor qilish» mumkin, kassir ish o'rtasida
  bo'lishi mumkin.
- Smena o'rtasida dastur o'zini **so'ramasdan** qayta ishga tushirmaydi — bu ataylab.
  Yuborilmagan oflayn amallar bo'lsa, «Yangilash» bosilganda avval so'raladi.
- Menyudagi *Dastur → Yangilanishni tekshirish* — natija xabari bilan; yangilanish
  tayyor bo'lsa tugma darhol chiqadi.
- O'rnatgich xato bersa — «Yangilab bo'lmadi» va «Qayta urinish» tugmasi.

### Windows hisoblari va administrator ruxsati

O'rnatgich dasturni **joriy Windows foydalanuvchisi uchun** o'rnatadi
(`%LOCALAPPDATA%\Programs\Billiard Club`) — o'rnatish ham, yangilash ham administrator
parolisiz, oddiy (cheklangan) Windows hisobida ham ishlaydi. «Kim uchun o'rnatish»
sahifasi chiqmaydi (`build/installer.nsh` → `customInstallMode`).

- Kompyuterda dastur avval **«barcha foydalanuvchilar uchun»** (Program Files)
  o'rnatilgan bo'lsa, yangilanish o'sha o'rnatmani yangilaydi va Windows administrator
  ruxsatini so'raydi — ilova buni xabarda oldindan aytadi (`needsAdmin`). Bunday
  kompyuterda dasturni bir marta o'chirib, yangi o'rnatgich bilan qayta o'rnatsangiz
  (yuborilmagan amallar yo'q paytda), keyingi yangilanishlar ruxsat so'ramaydi.
- Yangilanishda papka va «Kim uchun» sahifalari o'tkazib yuboriladi, yakuniy sahifa
  ham ko'rsatilmaydi — dastur `--updated` bilan o'zi ochiladi (`customFinishPage`).
  Shu sababli **1.5.0 va undan eski** dasturlardan birinchi yangilanish ham (ular
  o'rnatgichni oynali ishga tushiradi) hech narsa bosmasdan tugaydi va dastur o'zi
  qayta ochiladi. 1.5.1 dan keyingilari umuman oynasiz.

Yangilanish **dev rejimida ishlamaydi** (`app.isPackaged === false`) — bu
kutilgan holat, tekshirganda sabab ekranda ko'rsatiladi.

### Yangi versiya chiqarish

```bash
# 1. desktop/package.json dagi "version" ni oshiring (masalan 1.0.1)
cd desktop && npm run dist:win

# 2. Hosil bo'lgan release/Billiard Club Setup 1.0.1.exe ni
#    superadmin panelidan yuklang va "Nashr etish" ni bosing.
```

Nashr etilmagan reliz `/download` da ham, auto-update feed'ida ham
**ko'rinmaydi** — avval o'zingiz sinab ko'rishingiz mumkin.

> **Kod imzolash muhim.** Imzolanmagan `.exe` da Windows SmartScreen
> ogohlantiradi va `electron-updater` ham imzoni tekshira olmaydi.

## Boshqa serverga ulash (o'z serveringizda yuritsangiz)

O'rnatilgan dasturda server manzili **qulflangan**: uni fayl yoki muhit o'zgaruvchisi
bilan boshqa serverga burib bo'lmaydi. Aks holda kimdir `config.json` ni almashtirib,
kassirni soxta "kirish" sahifasiga olib borishi mumkin edi. *Dastur → Server manzili…*
menyusi faqat ichki manzilni ko'rsatadi.

O'z serveringiz uchun manzilni yig'ish paytida bering:

1. `desktop/package.json` ga qo'shing:

   ```json
   "billiardclubServer": "https://mening-serverim.uz"
   ```

2. `npm run dist:win` bilan qayta yig'ing va o'z serveringizga nashr qiling.

Ishlab chiqishda (`npm start`, `npm run dev`) eski yo'llar ishlaydi:
`BILLIARDCLUB_URL=https://...` yoki `%APPDATA%\Billiard Club\config.json`
(`{ "url": "https://..." }`).

## Ikonkalar

`build/icon.ico` va `build/icon.png` **qo'lda generatsiya qilinadi** — muhitda
ImageMagick/sharp yo'q, shuning uchun belgi `build/make-icons.mjs` da Node ning
o'zi bilan chiziladi va PNG/ICO ga kodlanadi (geometriya va ranglar
`client/public/favicon.svg` hamda `client/src/theme/tokens.ts` bilan bir xil).

Belgini o'zgartirsangiz qayta yuriting:

```bash
node desktop/build/make-icons.mjs
```

Bu buyruq veb tomondagi PWA ikonkalarini ham (`client/public/icon-*.png`,
`apple-touch-icon.png`) yangilaydi.

## 1.1 xavfsizlik va mobil ilova

Desktop HTTPS/IPC/navigatsiya cheklovlari va Electron fuses bilan paketlanadi. Telefon uchun Android/iPhone PWA ham `/download` sahifasidan o‘rnatiladi. Oflayn ishlash 24 soatlik, foydalanuvchiga bog‘langan litsenziya bilan cheklangan; obuna oldin tugasa ruxsat ham tugaydi. Batafsil: [Desktop va mobile xavfsizligi](../docs/DESKTOP-MOBILE-SECURITY.md).
