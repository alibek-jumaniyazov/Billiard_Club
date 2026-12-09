# Billiard Club — Google Play'ga chiqarish

Bu hujjat Android ilovani (paket `uz.billiardclub.app`) Google Play'ga birinchi
marta chiqarish va keyingi yangilanishlar uchun qadamlarni jamlaydi.

## 1. Repozitoriyda tayyor narsalar

| Nima | Qayerda |
|---|---|
| Play uchun imzolangan AAB | `cd mobile && npm run build:aab` → `mobile/dist/BilliardClub-<versiya>.aab` |
| Maxfiylik siyosati | https://billiardclub.uz/privacy/ (uz + ru, kirishsiz ochiladi) |
| Hisobni o'chirish sahifasi | https://billiardclub.uz/account-deletion/ |
| Ilova ichidan o'chirish yo'li | Profil → «Maxfiylik va hisob» → «Hisobni o'chirish» |
| Kirish sahifasida siyosat havolasi | `/login` pastida |

**Play versiyasining farqi.** AAB user-agent'ga `BilliardClubStore/play` belgisini
yozadi (`mobile/capacitor.config.ts`). Saytdan o'rnatiladigan APK'da bu belgi yo'q,
u avvalgidek ishlaydi. Veb-ilova bu belgini ko'rsa (`client/src/utils/appShell.ts`):

- **«Yangilash» banneri chiqmaydi.** Bu banner APK'ni saytdan yuklardi. Play'dagi
  ilovani faqat Google Play yangilashi mumkin (Device and Network Abuse siyosati).
- **Obuna sotilmaydi.** Tariflar, narxlar, to'lov va kupon oynalari hamda «Tarifni
  oshirish» tugmalari yo'q. Faqat obuna holati ko'rinadi: tarif, muddat va cheklovlar.
  Buning sababi Payments siyosati: raqamli xizmatni Play ichida faqat Google Play
  Billing orqali sotish mumkin va boshqa to'lov usuliga yo'naltirish taqiqlangan.

> ⚠️ Play ilovasi veb-qismni serverdan oladi. Shuning uchun bu o'zgarishlar
> **avval production serverga deploy qilinishi kerak.** Faqat shundan keyin AAB
> yuklang va maxfiylik manzillarini Play Console'ga yozing.

## 2. Deploydan keyin tekshirish

```bash
curl -sI https://billiardclub.uz/privacy/ | head -1            # HTTP/2 200
curl -sI https://billiardclub.uz/account-deletion/ | head -1   # HTTP/2 200
curl -s https://billiardclub.uz/sitemap.xml | grep -c privacy  # 1
```

Brauzerda ikkala sahifani kirmasdan oching, o'zbekcha va ruscha matnni tekshiring.

## 3. «Create app» shakli

| Maydon | Qiymat |
|---|---|
| App name | `Billiard Club` |
| Default language | `Русский – ru-RU`. Ro'yxatda o'zbek tili bo'lsa, uni keyin qo'shimcha til qilib qo'shing |
| App or game | App |
| Free or paid | Free (keyin pullik qilib bo'lmaydi; obuna Play'da sotilmaydi) |
| Declarations | Uchala belgini qo'ying: Developer Program Policies, US export laws, Play App Signing shartlari |

## 4. Store listing

Qoidalar (marketing): **narxlar yozilmaydi**, **soxta sharhlar yo'q**, «№1»
kabi tasdiqlanmagan da'volar yo'q. Matnlar saytdagi haqiqiy imkoniyatlardan olingan.

- **Category:** Business
- **Contact:** email `alibekjumaniyazov007@gmail.com`, sayt `https://billiardclub.uz`,
  telefon (ixtiyoriy) `+998 88 600 32 30`
- **App icon:** 512×512 PNG — `client/public/icon-512.png`
- **Feature graphic:** 1024×500 PNG — hali yo'q, uni tayyorlash kerak (brend fon + logotip, narxlarsiz)
- **Telefon skrinshotlari:** 2–8 ta, 9:16 — Stollar, Sessiyalar, Bar, Hisobotlar, Qarzlar.
  Faqat **demo klub** ma'lumotlari: haqiqiy mijoz ismi yoki telefoni bo'lmasin.

### Qisqa tavsif (80 belgigacha)

- ru: `Учёт бильярдного клуба: таймеры столов, бар, долги, отчёты и смены`
- uz: `Bilyard klubi hisobi: stol taymerlari, bar, qarzlar, hisobotlar va smenalar`

### To'liq tavsif — ru

```text
Billiard Club — система управления бильярдным клубом для владельцев, кассиров и операторов. Столы, бар, долги и отчёты — в одном месте, на кассе и в телефоне.

Для работы нужен аккаунт клуба в системе Billiard Club.

Возможности:
• Живые таймеры столов: время считается автоматически, пауза и продолжение в одно касание, сумма выводится сама.
• Игра на заданное время: когда время выходит, игра останавливается сама, а стол ждёт расчёта.
• Бар и склад: напитки и закуски продаются в пару касаний, заказ привязывается к столу, остатки списываются автоматически.
• Журнал долгов: клиент, сумма и история оплат, частичные оплаты.
• Отчёты: выручка за день, неделю и месяц, разбивка по способам оплаты.
• Кассовые смены и Z-отчёт.
• Брони столов и база клиентов.
• Сотрудники и роли: администратор, кассир и оператор видят только своё.
• Работа без интернета: действия сохраняются и отправляются автоматически, когда связь вернётся.
• Отчёты и уведомления в Telegram.
• Свет над столом включается и выключается вместе с игрой (нужны совместимые выключатели и программа Billiard Club для Windows на кассовом компьютере).
• Узбекский и русский языки, светлая и тёмная тема.

Данные передаются по шифрованному соединению. Политика конфиденциальности: https://billiardclub.uz/privacy/
```

### To'liq tavsif — uz (o'zbek tili qo'shilsa)

```text
Billiard Club — bilyard klubini boshqarish tizimi: klub egasi, kassir va operatorlar uchun. Stollar, bar, qarzlar va hisobotlar bir joyda — kassada ham, telefonda ham.

Ishlash uchun Billiard Club tizimidagi klub hisobi kerak.

Imkoniyatlar:
• Jonli stol taymerlari: vaqt avtomatik hisoblanadi, pauza va davom ettirish bir bosishda, summa o'zi chiqadi.
• Belgilangan vaqtga o'yin: vaqt tugashi bilan o'yin o'zi to'xtaydi, stol hisob-kitobni kutib turadi.
• Bar va ombor: ichimlik va gazaklar bir necha bosishda sotiladi, buyurtma stolga bog'lanadi, qoldiq avtomatik kamayadi.
• Qarzlar daftari: mijoz, summa va to'lovlar tarixi, qisman to'lovlar.
• Hisobotlar: kunlik, haftalik va oylik tushum, to'lov usullari kesimi.
• Kassa smenalari va Z-hisobot.
• Stol bronlari va mijozlar bazasi.
• Xodimlar va rollar: admin, kassir va operator faqat o'z vazifasini ko'radi.
• Internetsiz ishlash: amallar saqlanadi va aloqa tiklanishi bilan avtomatik yuboriladi.
• Telegram orqali hisobotlar va bildirishnomalar.
• Stol chirog'i o'yin bilan birga yonadi va o'chadi (mos uzgichlar va kassa kompyuterida Billiard Club Windows dasturi kerak).
• O'zbek va rus tillari, yorug' va qorong'i mavzu.

Ma'lumotlar shifrlangan aloqa orqali uzatiladi. Maxfiylik siyosati: https://billiardclub.uz/privacy/
```

## 5. App content (Policy → App content)

| Bo'lim | Javob |
|---|---|
| Privacy policy | `https://billiardclub.uz/privacy/` |
| App access | «All or some functionality is restricted» → reviewer uchun demo hisob (pastda) |
| Ads | No |
| Content rating | Kategoriya: Utility/Productivity. Zo'ravonlik, qimor, foydalanuvchilar o'rtasida muloqot, joylashuv ulashish va raqamli xaridlar yo'q. Ichida pul tikilmaydigan oddiy bilyard mini-o'yini bor |
| Target audience | Faqat 18+ (biznes ilova, bolalar uchun emas) |
| News app | No |
| Government app | No |
| Financial features | «My app doesn't provide any financial features» |
| Health | No |
| Advertising ID | No (ilova reklama identifikatoridan foydalanmaydi) |
| Data safety | Pastdagi jadval |

### Reviewer uchun demo hisob (App access)

1. Superadmin panelida **alohida demo klub** yarating. Repozitoriydagi seed yoki demo
   parollardan foydalanmang.
2. Demo klubga **uzoq muddatli faol obuna** bering (masalan, 1 yil). Aks holda
   reviewer «Obuna muddati tugagan» ekraniga tushib qoladi.
3. Bir nechta stol, mahsulot va to'qima (haqiqiy bo'lmagan) mijoz qo'shing.
4. App access maydoniga inglizcha yozing:

```text
Billiard Club is a management tool for billiard clubs; every feature requires a club account.
Use this demo club account (it has an active subscription and sample data):
Username: <demo login>
Password: <demo password>
No payment is required or possible inside the app.
```

### Data safety

Umumiy savollar:

- **Collects or shares required data types:** Yes
- **Encrypted in transit:** Yes (HTTPS)
- **Users can request deletion:** Yes → `https://billiardclub.uz/account-deletion/`
- **Account creation:** Username and password. Klub egasi ilova ichida xodim
  hisoblarini yaratadi. Delete account URL: yuqoridagi manzil.
- **Shared with third parties:** No.
  - Telegram faqat xabar yetkazuvchi kanal: klub egasining o'zi ulagan bot va
    platforma ma'muriyati xabarlari uchun.
  - Tuya'ga shaxsiy ma'lumot uzatilmaydi.

Yig'iladigan ma'lumotlar (barchasi **Collected**, ephemeral emas, sotilmaydi):

| Data type | Nima | Majburiy? | Maqsad |
|---|---|---|---|
| Personal info → Name | egasi, xodimlar, klub mijozlari ismi | Required | App functionality, Account management |
| Personal info → Phone number | egasining tasdiqlangan telefoni, mijozlar telefoni | Required | App functionality, Account management, Fraud prevention |
| Personal info → Address | klub manzili | Required | App functionality |
| Personal info → User IDs | login, Telegram foydalanuvchi ID | Required | Account management, Fraud prevention, security |
| Financial info → Purchase history | obuna fakturalari | Required | Account management |
| Financial info → Other financial info | klub to'lovlari, qarzlar, xarajatlar | Required | App functionality |
| Photos and videos → Photos | fikr-mulohazaga biriktirilgan rasm | Optional | Developer communications |
| Messages → Other in-app messages | fikr-mulohaza matni | Optional | Developer communications |
| App activity → Other actions | kirish/chiqish hodisalari (xavfsizlik jurnali) | Required | Fraud prevention, security |

**Yig'ilmaydi:** location, contacts, email, device ID, crash/diagnostics, web history,
audio, files, calendar, health.

> Ma'lumot yig'ish o'zgarsa (yangi SDK, analitika va h.k.), Data safety va
> `client/src/legal/content.ts` dagi matnni birga yangilang.

## 6. Imzo kaliti (Play App Signing)

Google Play ilovani o'zining **app signing key** bilan imzolaydi. Biz yuklagan AAB esa
**upload key** bilan imzolanadi (`npm run build:aab` — `mobile/android/keystore/`).

**Tavsiya — mavjud kalitni Google'ga berish.** Shunda saytdan APK o'rnatganlar ham
Play bilan bir xil imzoda qoladi va o'chirib qayta o'rnatish talab qilinmaydi:

1. Birinchi relizda: *App integrity → Change app signing key → Export and upload a
   key from Java keystore*.
2. Console bergan `pepk.jar` va `encryption_public_key.pem` ni yuklab oling.
3. Console ko'rsatgan buyruqni ishlating (taxminan shunday):

   ```bash
   java -jar pepk.jar --keystore=mobile/android/keystore/billiard-release.jks \
     --alias=billiardclub --output=billiard-signing-key.zip \
     --include-cert --rsa-aes-encryption --encryption-key-path=encryption_public_key.pem
   ```

   Parolni `mobile/android/keystore.properties` dan kiritasiz. Parolni hech kimga
   yubormang va chatga yozmang.
4. `billiard-signing-key.zip` ni Console'ga yuklang, keyin faylni o'chiring.

Muqobil yo'l — Google yangi kalit yaratadi. Bunda Play versiyasi va saytdagi APK
bir-birini yangilay olmaydi: foydalanuvchi sayt versiyasini o'chirib, Play'dan qayta
o'rnatadi.

`billiard-release.jks` va `keystore.properties` zaxirasini xavfsiz joyda saqlang.

## 7. Sinov: 12 tester × 14 kun

**Shaxsiy (personal)** developer hisoblari (13.11.2023 dan keyin ochilgan) production'ga
chiqishdan oldin **yopiq sinov** o'tkazishi shart. Kamida **12 tester** ketma-ket
**14 kun** ilovani o'rnatib turishi kerak. Tashkilot (organization) hisobiga bu talab
qo'yilmaydi.

1. *Testing → Internal testing* — darhol sinash uchun (100 kishigacha). AAB yuklang,
   o'z telefoningizga o'rnating.
2. *Testing → Closed testing* — trek yarating, testerlar email ro'yxatini yoki Google
   Group'ni qo'shing va AAB yuklang. Testerlar havola orqali qo'shiladi va Play'dan
   o'rnatadi.
3. 14 kundan keyin: *Dashboard → Apply for production*.

## 8. Telefonda tekshirish ro'yxati (internal testing)

- [ ] Ilova `/login` dan ochiladi, pastda «Maxfiylik siyosati» havolasi bor
- [ ] Hech qayerda «Yangilash» (APK yuklash) banneri chiqmaydi
- [ ] Obuna sahifasida faqat holat va «Bu ilovada obuna sotib olinmaydi…» izohi bor; tariflar ham, narxlar ham yo'q
- [ ] Tarifda yo'q bo'lim ochilganda «Tarifni oshirish» tugmasi yo'q
- [ ] Muddati tugagan demo klub (alohida sinov hisobi): blok ekranida tariflar yo'q
- [ ] Profil → «Maxfiylik va hisob» → ikkala sahifa ochiladi, «Orqaga» ishlaydi
- [ ] «Email orqali yozish» pochta ilovasini, «Telegram orqali yozish» Telegram'ni ochadi
- [ ] Android 15/16 telefonda ekran yuqorisi va pasti tizim panellari ostida qolib ketmaydi
- [ ] Internet o'chirilsa — oflayn sahifa, yoqilsa — ilova qaytadi

## 9. Keyingi yangilanishlar

1. `mobile/package.json` dagi `version` ni oshiring. `versionCode` o'zi hisoblanadi:
   `1.2.8` → `10208`. Play bir xil kodni qayta qabul qilmaydi.
2. `cd mobile && npm run build:aab`.
3. Play Console → kerakli trek → *Create new release* → AAB → reliz izohi (ru/uz).

Faqat veb-qism o'zgarsa (yangi sahifa, tuzatish), AAB kerak emas: ilova
yangiliklarni serverdan darhol oladi. AAB faqat nativ qobiq o'zgarganda (ikonka,
splash, Android sozlamalari, Capacitor yangilanishi) qayta yuklanadi.

GitHub Actions (`.github/workflows/android.yml`) kalit sirlari bo'lsa AAB'ni ham
yig'adi (`billiard-club-aab` artefakti).
