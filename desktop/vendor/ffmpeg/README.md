# FFmpeg (kamera yozuvchisi uchun, ixtiyoriy)

Kameralar (sinov rejimi) o'yin videolarini FFmpeg bilan yozadi. Dastur FFmpeg ni
quyidagi tartibda qidiradi:

1. `BILLIARDCLUB_FFMPEG` muhit o'zgaruvchisi (to'liq yo'l);
2. dastur ichidagi nusxa — **shu papka** (`resources/ffmpeg/`);
3. foydalanuvchi «FFmpeg faylini tanlash» tugmasi bilan ko'rsatgan fayl;
4. `PATH`, WinGet (foydalanuvchi va butun kompyuter uchun o'rnatilgani), `C:\ffmpeg\bin`.

Kameralar sahifasidagi «Avtomatik o'rnatish» tugmasi `tools/install-ffmpeg.ps1` ni
alohida terminal oynasida ishga tushiradi: `winget install -e --id Gyan.FFmpeg.Essentials
--source winget --accept-source-agreements --accept-package-agreements`.

O'rnatgichga FFmpeg qo'shish uchun `npm run dist` dan oldin bu papkaga
`ffmpeg.exe` va `ffprobe.exe` ni (va litsenziya faylini) joylang. Fayllar git'ga
kirmaydi. Diqqat: GPL yig'malarini (masalan libx264 bilan) tarqatish GPL shartlariga
bo'ysunadi — tijoriy tarqatishdan oldin litsenziyani tekshiring. Tasvir `-c:v copy`
bilan yoziladi, kamera ovozi esa FFmpeg ning o'z AAC kodlovchisiga (LGPL) o'tkaziladi,
ya'ni LGPL yig'masi ham yetarli (faqat «sinov kamerasi» va juda katta qismlarni
kichraytirish H.264 kodlovchisini talab qiladi).
