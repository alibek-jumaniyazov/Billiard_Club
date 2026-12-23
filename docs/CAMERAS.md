# Kameralar (beta) — har bir o'yin videoda, mijozga Telegram orqali

> Hujjat **klub egasi**, **administrator** va **serverni yuritadigan dasturchi** uchun.
> 1–5 — nima qiladi va klubda qanday ulanadi; 6 — server (deploy); 7–10 — disk, xavfsizlik,
> cheklovlar va nosozliklar.

---

## 0. Qisqasi

- O'yin boshlanganda stolga biriktirilgan kamera **o'zi yozishni boshlaydi**, o'yin tugaganda to'xtaydi.
- Har bir o'yinga **8 belgili kod** beriladi (masalan `K7M2-Q9XP`): u chekda (QR bilan), o'yin yakunlangan
  oynada va **O'yinlar tarixi**da ko'rinadi.
- Mijoz Telegram botiga kodni yozadi (yoki chekdagi QR ni skanerlaydi) — bot **o'yin ma'lumotlari**
  (klub, stol, vaqt, davomiylik, summa) bilan **videoni o'zi yuboradi**.
- Videoni **saytning o'zida** ham ko'rish mumkin: **O'yinlar tarixi → o'yin → «Videoni ko'rish»** — pleyer
  (oldinga-orqaga o'tkazish, to'liq ekran, qismlar va keyingi qismga o'zi o'tish). Telefon va kompyuterda.
- **Ovoz bilan:** mikrofoni bor kameralarda video **ovoz bilan** yoziladi va mijozga Telegram'da ham, saytda
  ham ovoz bilan boradi (dastur 1.5.1 dan, 3.1-bo'lim).
- Kassirga qo'shimcha ish yo'q: hammasi o'yinni boshlash/yakunlash tugmalariga bog'langan.
- Ulash oson: dastur (1.5.0 dan) tarmoqdagi Hikvision NVR/DVR va kameralarni **o'zi topadi**. Admin faqat
  login/parolni yozadi, kanallarni suratiga qarab stollarga biriktiradi va **hammasini bir yo'la** qo'shadi
  (4.1-bo'lim).
- Funksiya **beta** va **ixtiyoriy**: superadmin yoqmaguncha hech kimga ko'rinmaydi. Kameradagi har qanday
  xato (kamera o'chgan, internet uzilgan, disk to'lgan) **hech qachon** o'yin hisobiga, to'lovga yoki
  kassaga ta'sir qilmaydi.

---

## 1. Qanday ishlaydi

```
 Kassa: o'yin boshlandi / ko'chirildi / yakunlandi
          │ (server: o'yin uchun video va kod yaratadi)
          ▼
 Klub kompyuteri — Billiard Club dasturi («yozuvchi»)
   • kamera oqimini FFmpeg bilan 1 daqiqalik bo'laklarga yozadi (tasvir o'zgartirmasdan, ovoz — AAC)
   • o'yin tugagach yozuvni qismlarga ajratadi (Telegram chegarasi: 45 MB)
   • video KOMPYUTERDA qoladi — faqat mijoz so'raganda yuklanadi
          │
          ▼
 Mijoz → Telegram bot: kod  ──►  server  ──►  yozuvchi qismni MP4 qilib yuklaydi  ──►  bot videoni yuboradi
                                         (keyingi so'rovlarda Telegram'dagi nusxa qayta ishlatiladi)

 Xodim → O'yinlar tarixi → «Videoni ko'rish»  ──►  server  ──►  yozuvchi qismni yuklaydi (foiz ko'rinadi)
          ──►  server nusxani VAQTINCHA saqlaydi (standart 6 soat)  ──►  pleyer imzoli havola bilan o'ynaydi
```

- Saytda ko'rilgan qism keyin botda so'ralsa — kompyuterdan qayta yuklanmaydi (serverdagi nusxadan darhol
  yuboriladi); botga yuborilgan qism saytda ham darhol ochiladi. Klub interneti ikki marta sarflanmaydi.

- O'yin boshqa stolga **ko'chirilsa**, video ham ko'chadi: har stol kamerasi o'z bo'lagini yozadi, bot
  qismlarni vaqt va stol bo'yicha tugmalar bilan beradi.
- Mijoz kodni **o'yin davomida** yuborsa, bot «video tayyor bo'lishi bilan yuboraman» deydi va o'yin
  tugagach videoni o'zi yuboradi.
- Yozuvchi kompyuter oflayn bo'lsa, so'rov navbatda turadi; kompyuter qaytib yoqilganda video yuboriladi.

---

## 2. Nima kerak

| Narsa | Talab |
|---|---|
| Klub kompyuteri | Windows 10/11, Billiard Club kompyuter dasturining **kameralar bo'limi bor yangi versiyasi**. Kassa kompyuterining o'zi bo'lishi mumkin. Ish vaqtida yoqiq turishi kerak. |
| Kameralar | IP kamera yoki NVR/DVR, kompyuter bilan **bitta lokal tarmoqda**, RTSP yoqilgan. |
| FFmpeg | Bepul dastur. Kameralar sahifasidagi **«Avtomatik o'rnatish»** tugmasi o'zi o'rnatadi (dastur 1.4.9 dan). Qo'lda: `winget install -e --id Gyan.FFmpeg.Essentials --source winget --accept-source-agreements --accept-package-agreements` (dastur o'zi topadi). |
| Disk | Kamera boshiga 1 soat yozuv ≈ 0,2–0,5 GB (qo'shimcha oqim, H.264; ovoz soatiga ≈ 22 MB qo'shadi). Videolar uchun ajratiladigan joy sozlanadi (20–2000 GB, standart 100 GB). |
| Internet | Faqat video yuborilganda ishlatiladi (bir qism ≤ 45 MB). |

---

## 3. Qaysi kameralar ishlaydi

Har qanday RTSP kamera. Mashhur brendlar uchun manzil o'zi tuziladi:

| Brend | RTSP yo'li (kanal 1) | Izoh |
|---|---|---|
| **Hikvision / HiWatch / EZVIZ** | `/Streaming/Channels/101` (asosiy), `102` (qo'shimcha) | NVR da 3-kanal: `301` / `302` |
| Dahua / IMOU / Amcrest | `/cam/realmonitor?channel=1&subtype=0` (asosiy), `subtype=1` (qo'shimcha) | |
| Uniview (UNV) | `/unicast/c1/s0/live` (asosiy), `s1` (qo'shimcha) | |
| Reolink | `/h264Preview_01_main`, `/h264Preview_01_sub` | |
| TP-Link Tapo / VIGI | `/stream1`, `/stream2` | Tapo'da ilovada «Camera account» yaratiladi |
| Boshqa | to'liq `rtsp://…` manzil | |
| Sinov kamerasi | — | Kamerasiz tekshirish: kompyuter rangli sinov tasviri va har soniyada qisqa signal ovozini yozadi |

### Hikvision — tavsiya etilgan sozlash (veb-panel yoki iVMS/SADP)

1. **Tarmoq:** kameraga doimiy IP bering (yoki routerda DHCP bog'lash) — IP o'zgarsa yozuv to'xtaydi.
2. **RTSP:** Configuration → Network → Advanced → *Integration protocol*: RTSP yoqiq, port **554**.
   *RTSP Authentication*: **digest/basic** (ikkalasi ham ishlaydi).
3. **Qo'shimcha oqim (Sub Stream)** — tavsiya etiladi: Configuration → Video/Audio → Video →
   *Stream Type: Sub Stream*:
   - Video Encoding: **H.264** (H.265/H.265+ emas — telefonlarda Telegram'da ochilmasligi mumkin);
   - Resolution: 640×360 yoki 704×576; Bitrate: 512–1024 Kbps; Frame Rate: 15–25;
   - *H.264+* va *Smart Codec*ni o'chiring.
4. **Alohida foydalanuvchi:** Users → Add → *Operator* yoki *User* (faqat ko'rish). Admin parolini bermang.
5. Dasturda kamera qo'shib **«Ulanishni sinash»** ni bosing: kadr, o'lcham va kodek ko'rinadi.
   Kodek HEVC (H.265) bo'lsa dastur ogohlantiradi — 3-banddagi kabi H.264 ga o'tkazing.

> Asosiy oqimni (to'liq sifat) ham tanlash mumkin, lekin hajm bir necha baravar katta: disk tezroq to'ladi,
> qismlar ko'payadi va Telegram'ga yuklash uzoqroq davom etadi.

### 3.1. Ovoz (desktop 1.5.1 dan)

Mikrofoni bor kamera ovozni oqim ichida bersa — o'yin videosi **ovoz bilan** yoziladi va mijozga Telegram'da
ham, saytdagi pleyerda ham ovoz bilan boradi. Mikrofonsiz kamera — ovozsiz, ikkalasida ham hech narsa
sozlash shart emas.

- **Qanday yoziladi:** tasvir avvalgidek o'zgartirmasdan saqlanadi, ovoz esa yozish paytida **AAC (48 kHz,
  mono, ~48 kbit/s)** ga o'tkaziladi — kameralarning G.711/G.726 ovozini Telegram, iPhone va barcha
  brauzerlar to'g'ridan-to'g'ri o'ynay olmaydi. Protsessorga yuk sezilmaydi, diskka soatiga ≈ 22 MB qo'shiladi.
- **Kamerada ovozni yoqish** (ko'p kameralarda zavoddan o'chiq bo'ladi):
  - *Hikvision / HiWatch:* Configuration → Video/Audio → **Video** → *Stream Type*: dasturda tanlangan oqim
    (*Sub Stream* yoki *Main Stream*) → *Video Type*: **Video&Audio** → Save. **Audio** yorlig'ida:
    *Audio Encoding* — **G.711ulaw** (yoki G.711alaw / AAC), *Audio Input* — **MicIn** (ichki mikrofon)
    yoki tashqi mikrofon uchun *LineIn*, *Input Volume* — 50–70.
  - *NVR orqali ulangan kamera:* NVR menyusi → Camera → Encoding Parameters → shu kanal va oqim uchun
    *Stream Type*: **Video & Audio** (asosiy va qo'shimcha oqim alohida sozlanadi).
  - *Dahua / IMOU:* Setup → Camera → Audio → shu oqim (Main/Sub) uchun **Enable**, *Encode Mode*:
    G.711A / G.711Mu / AAC.
- **Tekshirish:** kamerani tahrirlash → **«Ulanishni sinash»** — natijada «Ovoz: bor (G.711μ)» yoki
  «Ovoz: kamera ovoz bermayapti» ko'rinadi. Kameralar ro'yxatida har kamera ostida ovoz holati:

  | Holat | Ma'nosi |
  |---|---|
  | Ovoz bilan yoziladi · G.711μ | Hammasi joyida |
  | Kamera ovoz bermayapti — video ovozsiz | Kamerada mikrofon yo'q yoki ovoz o'chiq — yuqoridagi sozlash (ⓘ ichida ham yozilgan) |
  | Ovozni yozib bo'lmadi — video hozircha ovozsiz yoziladi | Kamera ovozni noodatiy kodekda beradi yoki ovoz kelmayapti — kodekni G.711 yoki AAC ga o'zgartiring |
  | Ovoz yozilmaydi (sozlamada o'chirilgan) | Shu kamera uchun «Ovozni yozish» o'chirilgan |

- **Video hech qachon yo'qolmaydi:** kamera «ovoz bor» deb e'lon qilib, ovoz yubormasa yoki ovozi buzuq bo'lsa,
  dastur ~25 soniya ichida shu kamerani **ovozsiz** yozishga o'tadi va ovozni keyinroq o'zi qayta sinaydi
  (30 daqiqa, 2 soat, 8 soat, … ko'pi bilan sutkada bir marta).
- **O'chirish:** kamerani tahrirlash → **«Ovozni yozish»** (masalan, faqat tasvir kerak bo'lsa).
- 1.5.1 dan oldin yozilgan videolar ovozsiz qoladi — o'zgarish yangilanishdan keyingi o'yinlardan boshlab.
- Telegram ovozsiz MP4 ni «GIF» (animatsiya) qilib ko'rsatadi; ovozli video — oddiy video (ovoz tugmasi bilan).

---

## 4. Klubda ulash — qadam-baqadam

1. **Superadmin** → Sozlamalar → **«Kameralar (sinov rejimi)»** ni yoqadi. Shundan keyin klub adminlarida
   menyuda **Kameralar** bo'limi paydo bo'ladi.
2. Klub kompyuteriga Billiard Club dasturining yangi versiyasini o'rnating va admin sifatida kiring.
3. **Kameralar** → **«Shu kompyuterni yozuvchi qilish»**. Ulanish kaliti ekranga chiqmaydi — u faqat
   Windows shifrlash xizmati (DPAPI) bilan shu kompyuterda saqlanadi.
4. FFmpeg topilmasa — **«Avtomatik o'rnatish»** ni bosing: terminal oynasi ochiladi va winget FFmpeg ni
   o'zi o'rnatadi (internet tezligiga qarab 1–10 daqiqa, administrator huquqi kerak emas). Muvaffaqiyatli
   bo'lsa oyna o'zi yopiladi va dastur FFmpeg ni o'zi topadi; xato bo'lsa oynada sababi yoziladi.
   Tugma yo'q bo'lsa (eski dastur) — sahifadagi buyruqni nusxalab PowerShell'da bajaring, keyin
   **«Qayta tekshirish»** (yoki `ffmpeg.exe` ni qo'lda tanlang).
5. Kameralarni ulang — eng osoni **«Avtomatik ulash»** (4.1-bo'lim). Qo'lda: **«Kamera qo'shish»** —
   brend, IP, port, kanal, oqim (*qo'shimcha* tavsiya), login/parol va kamera ko'radigan **stollar**
   (bitta kamera bir nechta stolni ko'rishi mumkin). **«Ulanishni sinash»** → **Saqlash**.
6. Avval **«Sinov kamerasi»** bilan tekshirib ko'rish mumkin: o'yin boshlang → 1–2 daqiqadan keyin yakunlang →
   chekdagi kodni botga yuboring.
7. Sozlamalar: **Video yozish** (o'chirilsa yangi o'yinlar yozilmaydi), **Saqlash muddati** (1–90 kun,
   standart 7), **videolar uchun joy** (shu kompyuterda).

### 4.1. Avtomatik ulash (desktop 1.5.0 dan)

Shu kompyuterda hali kamera bo'lmasa, **Kameralar** sahifasini ochishingiz bilan usta o'zi ochiladi va
tarmoqni tekshiradi. Keyin ham **Kameralar → «Avtomatik ulash»** tugmasi bilan ochish mumkin. Qo'llanma
(ulanish sxemasi, tayyorgarlik, muammolar) ustaning o'zida turadi.

**Odatiy sxema:** kameralar → PoE kommutator → router ← NVR va kassa kompyuteri. Kameralar NVR ning
orqasidagi PoE portlarga ulangan bo'lsa, ular NVR ning ichki tarmog'ida bo'ladi. Bunday holda dastur
ularni **NVR orqali** oladi (`rtsp://NVR:554/Streaming/Channels/101`, `102`, `201` ...), shuning uchun
hamma kamera bitta parol bilan ulanadi.

1. **Qidirish** (3–5 soniya, parolsiz). Uch usul bir vaqtda ishlaydi:
   - Hikvision SADP (UDP 37020): model, MAC, faollashtirilganmi, kanallar soni. Qurilma boshqa IP
     tarmoqda bo'lsa ham topiladi.
   - ONVIF WS-Discovery (UDP 3702): boshqa brendlar ham topiladi.
   - Kompyuter tarmog'idagi (/24) manzillarda RTSP porti (554) tekshiriladi. Bu usul multicast
     yopilgan tarmoqda ham ishlaydi.

   Ro'yxatda videoregistrator (NVR/DVR) birinchi turadi va o'zi tanlanadi. Belgilar:
   - **Faollashtirilmagan** — qurilmaga hali parol qo'yilmagan.
   - **Boshqa tarmoqda** — dastur qurilmaga mos IP taklif qiladi.
   - **IP to'qnashuvi** — bir nechta yangi kamera bir xil zavod IP sida.
   - **Qo'shilgan: N** — shu qurilmadan allaqachon qo'shilgan kameralar soni.

   Hikvision bo'lmagan qurilmada **«Qo'lda qo'shish»** tugmasi turadi: oyna brend va IP bilan to'ldirilgan
   holda ochiladi. Ro'yxatda yo'q qurilmani IP manzili bilan qo'shish mumkin.
2. **Ulanish**: NVR (yoki kamera) ning login/paroli. Parol har qurilmaga **bitta so'rov** bilan
   tekshiriladi (Hikvision ISAPI, Digest). Xato bo'lsa qolgan urinishlar soni ko'rsatiladi. Qurilma
   «bloklandim» desa, blok tugaguncha unga qayta murojaat qilinmaydi. Dastur qurilmadan model, RTSP
   portini va kanallarni o'qiydi: nomi, onlayn/oflayn, kamera IP si, kodek va o'lcham.
3. **Stollar**: har kanalning surati chiqadi. Qaysi stolni ko'rsatishiga qarab stol(lar)ni tanlang.
   - Kanal nomida stol bo'lsa («Stol 3», «3-stol», «Table 3»), stol o'zi taklif qilinadi.
   - **«Tartib bo'yicha biriktirish»**: 1-kanal → 1-stol, 2-kanal → 2-stol va hokazo.
   - Oflayn kanal va NVR orqali allaqachon bor kamera tanlanmaydi.
   - Bitta stol ikki kameraga tanlansa, saqlash to'xtaydi.
   - H.265 oqimlar ogohlantirish bilan belgilanadi.
   - FFmpeg bo'lsa, har qurilmada video oqimi (RTSP) haqiqatan ochilishi tekshiriladi. Yozuv aynan shu
     yo'l bilan ishlaydi.
4. **«N ta kamerani qo'shish»**: hammasi bir yo'la saqlanadi. Avval qo'shilgan kanal yangilanadi,
   takror yaratilmaydi.

**Xavfsizlik.** Usta qurilma sozlamalarini **o'zgartirmaydi**: faqat GET so'rovlar yuboradi, faollashtirmaydi,
IP ni ham, kodekni ham almashtirmaydi. Parol:
- faqat lokal tarmoq manzillariga va faqat qat'iy ISAPI yo'llariga yuboriladi;
- dastur xotirasidagi ulanish sessiyasida turadi va sahifaga qaytmaydi;
- saqlanganda Windows DPAPI bilan shifrlanadi.

---

## 5. Kassada va mijoz uchun

- **Yakunlash oynasi:** o'yin yopilgach video kodi va QR chiqadi; **«Chekni chop etish»** da chek oxirida
  «O'YIN VIDEOSI» bo'limi (QR + kod) bosiladi.
- **O'yinlar tarixi:** jadvalda «Video» ustuni; o'yin oynasida kod, QR, «Telegram'da ochish», qismlar,
  saqlanish muddati va botdan necha marta so'ralgani. Admin mijoz iltimosiga ko'ra videoni o'chira oladi.
- **Bot:** `/start` → menyu (🎬 Videoni olish · ❓ Yordam · 🌐 Til / Язык). Kodni istalgan ko'rinishda
  yozish mumkin: katta-kichik harf, chiziqcha va bo'shliq farq qilmaydi, `O`/`0` va `I`/`L`/`1`
  adashtirilsa ham topiladi. QR skanerlansa kod o'zi yuboriladi.
- Video 45 MB dan katta bo'lsa qismlarga bo'linadi: bot vaqt bo'yicha tugmalar va **«Hammasini yuborish»**
  ni beradi.

### Saytda ko'rish (pleyer)

- **O'yinlar tarixi → o'yin → «O'yin videosi» → ▶ Videoni ko'rish.** Video klub kompyuterida turadi, shuning
  uchun birinchi ochilishda kompyuter qismni serverga yuklaydi — pleyerda holat ko'rinadi:
  «tayyorlayapti» → «yuklanmoqda 42 %» → video. Odatda 10–60 soniya (klub internetiga bog'liq).
- Oldinga-orqaga o'tkazish, to'liq ekran, tezlik — oddiy video kabi (telefon va kompyuterda).
- Video bir necha qism bo'lsa (yoki o'yin stol almashtirgan bo'lsa) — pastda qismlar ro'yxati
  («Stol 2 · 3-qism · 20:58–21:10») va ◀ ▶ tugmalari. Ko'rilayotgan qism tugashidan oldin keyingisi
  tayyorlanadi va o'zi davom etadi.
- Kompyuter oflayn bo'lsa — «Klub kompyuteri hozir oflayn»: oyna ochiq tursa, kompyuter yoqilishi bilan
  video o'zi yuklanadi. Kompyuter boshqa qismni yuklayotgan bo'lsa — «Navbatda».
- Ko'rish huquqi — o'yinlar tarixini ko'ra oladigan xodimlarda (admin, kassir, operator). **Yuklab olish**
  tugmasi — faqat adminda.
- Video **ovoz bilan** boshlanadi. iPhone/Safari ba'zan ovozli avtomatik ijroni to'sadi — shunda video
  ovozsiz boshlanadi va tepada **«Ovozni yoqish»** tugmasi chiqadi: bir marta bosiladi, keyingi qismlar ham
  ovoz bilan davom etadi. Ovozni o'zingiz o'chirsangiz — keyingi safar ham ovozsiz boshlanadi.

---

## 6. Server — deploy (dasturchi uchun)

1. @BotFather'da **alohida** bot yarating (egalar botidan boshqa).
2. Serverdagi `.env` ga qo'shing (qiymatlarni hech qayerga yozmang va chatga yubormang):
   - `REPLAY_TELEGRAM_BOT_TOKEN` — BotFather bergan token;
   - `REPLAY_TELEGRAM_BOT_USERNAME` — bot nomi (`@` siz);
   - `REPLAY_TELEGRAM_WEBHOOK_SECRET` — 32+ belgili tasodifiy satr
     (`node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`);
   - ixtiyoriy: `REPLAY_TELEGRAM_API_BASE` (o'z Bot API serveringiz — 2000 MB gacha fayl),
     `REPLAY_MAX_PART_MB` (qism chegarasi, standart 45), `REPLAY_UPLOAD_DIR` (yuklanayotgan qismlar
     va saytdagi pleyer keshi uchun vaqtinchalik papka, standart — tizimning vaqtinchalik papkasi),
     `REPLAY_WEB_CACHE_HOURS` (pleyer uchun serverga olingan qism necha soatda o'chadi: 1–72, standart 6),
     `REPLAY_WEB_CACHE_MB` (shu keshning umumiy hajmi: 100–102400 MB, standart 1024; to'lsa eng uzoq
     ko'rilmagani o'chadi).
3. Yangilash:

   ```bash
   cd server
   npm ci
   npm run build
   npm run migration:run:prod   # GameReplay migratsiyasi: camera_agents, session_videos,
                                # session_video_clips, replay_requests, replay_chats jadvallari
   # keyin API jarayonini qayta ishga tushiring (pm2/systemd)
   npm run replay:telegram:setup -- https://API_DOMENINGIZ
   ```

   Oxirgi buyruq webhook (`/api/public/replay-telegram/webhook`), buyruqlar menyusi va bot tavsifini
   (uz/ru) o'rnatadi.
4. **nginx:** `location /api/` uchun `client_max_body_size` **kamida 1 MB** bo'lsin (tavsiya: 8 MB).
   Yozuvchi videoni 4 MB lik bo'laklarda yuboradi; proksi 413 qaytarsa bo'lak o'zi kichrayadi
   (64 KB gacha) va shu o'lcham eslab qolinadi.
5. Klub kompyuterlari uchun dasturning yangi relizini chiqaring (`desktop/package.json` dagi versiyani
   oshirib) — avtomatik yangilanish orqali yetib boradi.
6. **Saytdagi pleyer** uchun qo'shimcha sozlash shart emas: video `GET /api/camera-media/<imzoli-havola>`
   orqali HTTP Range (206) bilan beriladi — nginx buni o'zgartirmasdan o'tkazadi, CSP dagi
   `media-src 'self'` yetarli (API sayt bilan bir domenda). Kesh papkasi (`REPLAY_UPLOAD_DIR/web`) uchun
   serverda `REPLAY_WEB_CACHE_MB` dan ko'proq bo'sh joy bo'lsin.

Bot sozlanmagan bo'lsa ham video klub kompyuterida yozilaveradi va **saytdagi pleyerda ko'rinadi** — faqat
Telegram orqali berish o'chiq bo'ladi.

---

## 7. Disk va saqlash muddati

- Video klub kompyuterida turadi; serverda holat va kod saqlanadi. Saytda ko'rilgan yoki botga yuborilgan
  qismning nusxasi serverda **vaqtincha** turadi (standart 6 soat, umumiy hajm 1 GB gacha) va o'zi o'chadi.
- **Saqlash muddati** tugagach (standart 7 kun) video kompyuterdan ham, botdan ham o'chadi.
- **Disk himoyasi** (kompyuter va kassa dasturi doim ishlashi uchun):

| Holat | Nima bo'ladi |
|---|---|
| Videolar ajratilgan joydan oshdi | Eng eski tayyor videolar o'chiriladi (yozilayotgani hech qachon) |
| Diskda bo'sh joy **3 GB dan kam** | Eski videolar o'chiriladi, lekin **so'nggi 12 soatdagilari saqlanadi** (mijozlar odatda o'sha kuni so'raydi) |
| Bo'sh joy **1 GB dan kam** | Eng eskisidan boshlab yangilari ham o'chiriladi |
| Bo'sh joy **512 MB dan kam** (o'chirish ham yetmadi) | Yangi yozuv vaqtincha to'xtaydi; joy 1 GB dan oshganda o'zi qayta yoqiladi |

- Kameralar sahifasida disk holati va ogohlantirishlar ko'rinadi. Telegram'ga bir marta yuklangan qism
  kompyuterdan o'chsa ham bot uni yuboraveradi.
- Video muddatidan oldin kompyuterdan o'chib ketgan bo'lsa (disk to'lgan, dastur qayta o'rnatilgan), tarixda
  **«Saqlanmagan»** yozuvi chiqadi va bot mijozga haqiqiy sababni aytadi («muddati tugagan» demaydi).

---

## 8. Xavfsizlik va maxfiylik

- Kamera parollari **faqat yozuvchi kompyuterda**, Windows DPAPI bilan shifrlangan holda saqlanadi —
  serverga, loglarga va hisobotlarga chiqmaydi (manzildan login/parol olib tashlanadi).
- Video kod bilan beriladi: 8 belgi, 32 harfli alifbo (≈ 10¹² variant). Bitta chatdan 15 daqiqada 6 ta
  noto'g'ri urinish — **30 daqiqa blok**.
- Admin mijoz iltimosiga ko'ra videoni **o'chira oladi** (tarix → o'yin → «Videoni o'chirish»): bot endi
  bermaydi, kompyuter fayllarni o'chiradi, serverdagi vaqtinchalik nusxa ham darhol o'chadi.
- Saytdagi pleyer videoni **imzoli havola** bilan oladi: havola bitta klub, bitta qism va muddat (ko'pi bilan
  3 soat) bilan HMAC orqali bog'langan — boshqa qism yoki klubga o'zgartirib bo'lmaydi, muddati o'tgach
  ishlamaydi (pleyer o'zi yangisini oladi). Havolani faqat tizimga kirgan xodim oladi.
- Klub o'chirilganda uning barcha kamera ma'lumotlari ham o'chiriladi.
- Mikrofonli kameralar **ovozni ham** yozadi: zalda «Videokuzatuv (ovoz bilan)» belgisini qo'yish tavsiya
  etiladi. Ovoz kerak bo'lmasa — kamerada yoki dasturda («Ovozni yozish») o'chiring.
- Yozuvchi kaliti faqat shu klubning o'yinlarini ko'radi; uni Kameralar sahifasidan istalgan payt uzish mumkin.

---

## 9. Beta cheklovlari

- Internet yo'qligida (oflayn rejimda) **boshlangan** o'yinlar yozilmaydi — server o'yin haqida bilmaguncha
  video yaratilmaydi.
- Yozuvchi kompyuter o'yin vaqtida o'chiq bo'lsa, shu vaqt yozilmaydi.
- Haqiqiy Hikvision kamera va haqiqiy Telegram bilan sinov klubda o'tkazilishi kerak: ishlab chiqishda
  sinov kamerasi (FFmpeg sinov tasviri va signal ovozi) va soxta Telegram API bilan to'liq oqim tekshirilgan.
- Rasmiy Telegram API'da bitta fayl 50 MB gacha — shuning uchun video qismlarga bo'linadi
  (`REPLAY_TELEGRAM_API_BASE` bilan o'z Bot API serveringizda bu chegara 2000 MB).
- Kamera bitreyti juda yuqori bo'lsa qism H.264 ga qayta siqiladi (kompyuter protsessori ishlaydi).
- Kompyuter soati to'g'ri bo'lishi kerak (Windows'da «Vaqtni avtomatik sozlash» yoqiq).

---

## 10. Nosozliklar

| Belgi | Sabab va yechim |
|---|---|
| Kamera «Ulanmagan» | IP/port xato, kamera boshqa tarmoqda yoki RTSP o'chiq. Kompyuterdan `ping <IP>` va kamera veb-panelini tekshiring. |
| Avtomatik qidiruv hech narsa topmadi | Kompyuter va NVR bitta routerga ulanganini, kabel va kommutator chiroqlarini tekshiring. Windows «Brandmauer» oynasi chiqsa, «Ruxsat berish» ni bosing, keyin «Qayta qidirish». Bo'lmasa NVR IP sini qo'lda yozing (NVR monitori → Sozlamalar → Tarmoq). |
| «Boshqa tarmoqda» | NVR/kamera IP si kompyuter tarmog'iga mos emas. NVR menyusida (Tarmoq → TCP/IP) usta taklif qilgan IP ni qo'ying yoki DHCP ni yoqing. |
| «Faollashtirilmagan» | Qurilmaga parol qo'yilmagan: NVR monitorida yoki Hikvision SADP dasturida faollashtiring. NVR ning PoE portiga ulangan kamerani NVR o'zi faollashtiradi. |
| «Qurilma bloklangan» | Parol ko'p marta noto'g'ri kiritilgan: 30 daqiqa kuting yoki NVR ni o'chirib-yoqing. Usta blok tugaguncha qayta urinmaydi. |
| Kanal «Oflayn» | Kamera NVR ga ulanmagan yoki kamera paroli NVR dagidan farq qiladi (NVR menyusi → Kamera). |
| «Login yoki parol noto'g'ri» | Kamera foydalanuvchisi/parolini tekshiring; Hikvision'da ko'p xato urinishdan keyin foydalanuvchi vaqtincha bloklanadi. |
| HEVC ogohlantirishi | Kamerada qo'shimcha oqimni H.264 ga o'tkazing (3-bo'lim). |
| Video ovozsiz keldi | Kameralar ro'yxatida shu kameraning ovoz holatiga qarang (3.1-bo'lim): «Kamera ovoz bermayapti» — kamerada shu oqim uchun **Video&Audio** ni yoqing; mikrofon borligini tekshiring. 1.5.1 dan oldingi yozuvlar ovozsiz qoladi. |
| «Ovozni yozib bo'lmadi» | Kamera ovoz kodekini **G.711** (ulaw/alaw) yoki **AAC** ga o'zgartiring. Dastur ovozni o'zi qayta sinaydi; darhol sinash uchun dasturni qayta ishga tushiring. Video bu vaqtda ovozsiz yozilaveradi. |
| Pleyerda «Ovozni yoqish» tugmasi | Brauzer (iPhone/Safari) ovozli avtomatik ijroni to'sdi — tugmani bir marta bosing. |
| «FFmpeg topilmadi» | «Avtomatik o'rnatish» tugmasi, yoki `winget install -e --id Gyan.FFmpeg.Essentials --source winget --accept-source-agreements --accept-package-agreements`, keyin «Qayta tekshirish». |
| Terminalda «msstore … 0x8a150044» | Microsoft Store manbasi shu kompyuterda ishlamaydi — FFmpeg uchun u kerak emas. Buyruqda `--source winget` bo'lsin (dasturdagi buyruqda bor). Paket nomi aynan `Gyan.FFmpeg.Essentials` (nuqtalar bilan, `-e` da katta-kichik harf ham muhim) — qo'lda yozmasdan nusxalang. |
| Terminalda «winget yo'q» | Windows'da «App Installer» yo'q (eski Windows 10). ffmpeg.org → Download → Windows → gyan.dev dan `ffmpeg-release-essentials.zip` ni yuklab oching va dasturda «ffmpeg.exe ni tanlash» orqali `bin\ffmpeg.exe` ni ko'rsating. |
| «Diskda joy kam» / «Diskda joy qolmadi» | Kompyuterdagi keraksiz fayllarni o'chiring; videolar uchun ajratilgan joyni yoki saqlash muddatini kamaytiring. |
| Bot javob bermayapti | `npm run replay:telegram:setup -- https://API_DOMENINGIZ` ni qayta bajaring; `.env` dagi `REPLAY_*` qiymatlarini tekshiring. |
| Bot «tayyorlanmoqda» deb uzoq kutyapti | Yozuvchi kompyuter oflayn yoki internet sekin — kompyuter yoqilishi bilan video yuboriladi. |
| Tarixda «Video yo'q» | O'yin vaqtida kamera ulanmagan/yozuvchi o'chiq bo'lgan; o'yin oynasidagi qism yonida aniq sabab yoziladi. |
| Pleyer: «Klub kompyuteri hozir oflayn» | Yozuvchi kompyuter o'chiq yoki internetsiz. Oynani yopmasangiz, kompyuter yoqilishi bilan video yuklanadi. |
| Pleyer uzoq «yuklanmoqda» | Klub internetining yuklash (upload) tezligi past. Bir marta yuklangan qism keyingi 6 soatda darhol ochiladi. |
| Pleyer: «Videoni ijro etib bo'lmadi» | Kamera H.265 (HEVC) yozmoqda — ko'p brauzerlar uni o'ynamaydi. Qo'shimcha oqimni H.264 ga o'tkazing (3-bo'lim); admin videoni «Yuklab olish» bilan olishi mumkin. |
| Pleyer: «Yozuvchi kompyuter ulanmagan» | Kameralar sahifasida kompyuter uzilgan — qayta ulang («Shu kompyuterni yozuvchi qilish»). |
