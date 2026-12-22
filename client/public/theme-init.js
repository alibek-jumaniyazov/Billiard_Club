/*
 * Erta mavzu skripti — index.html <head> ida, CSS va React'dan OLDIN, sinxron yuklanadi:
 *  - <html> ga `js` klassi qo'shiladi (qidiruv botlari uchun statik matn #seo-static yashiriladi);
 *  - tanlangan rejim (och/qorong'i) darhol qo'llanadi — sahifa noto'g'ri rangda "chaqnab" qolmaydi;
 *  - grafika rejimi (data-perf="full"|"lite") — src/utils/perfMode.ts dagi qoidalar bilan
 *    AYNAN bir xil (kalitlar va chegaralar; perfMode.test.ts tekshiradi): arzon qurilma
 *    birinchi kadrdanoq yengil rejimda chiziladi.
 *
 * Nega alohida fayl, ichki (inline) <script> emas: production'da Content-Security-Policy
 * `script-src 'self'` (deploy/nginx/billiardclub-security-headers.conf) — ichki skriptlar
 * brauzerda bloklanadi. Kalit AppSettingsContext THEME_KEY bilan bir xil ('bc.theme'),
 * ranglar — PALETTES[rejim].themeColor (src/theme/tokens.ts).
 */
(function () {
  var d = document.documentElement;
  d.classList.add('js');
  var mode = 'light';
  try {
    if (localStorage.getItem('bc.theme') === 'dark') mode = 'dark';
  } catch (e) {
    /* localStorage taqiqlangan (maxfiy rejim) — och rejim qoladi */
  }
  d.setAttribute('data-theme', mode);
  d.style.colorScheme = mode;
  d.style.background = mode === 'dark' ? '#0b0d0c' : '#f3efe6';
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', mode === 'dark' ? '#0b0d0c' : '#f3efe6');

  var pref = null;
  var autoVerdict = null;
  try {
    pref = localStorage.getItem('bc.perf');
    autoVerdict = localStorage.getItem('bc.perf.auto');
  } catch (e) {
    /* localStorage taqiqlangan — qurilma belgilari bo'yicha */
  }
  var perf = 'full';
  if (pref === 'lite' || pref === 'full') {
    perf = pref;
  } else {
    var nav = navigator;
    var low =
      autoVerdict === 'lite' ||
      (nav.connection && nav.connection.saveData === true) ||
      (typeof nav.deviceMemory === 'number' && nav.deviceMemory <= 2) ||
      (typeof nav.hardwareConcurrency === 'number' && nav.hardwareConcurrency > 0 && nav.hardwareConcurrency <= 2) ||
      (window.matchMedia && window.matchMedia('(prefers-reduced-transparency: reduce)').matches);
    if (low) perf = 'lite';
  }
  d.setAttribute('data-perf', perf);

  /*
   * iPhone «bosh ekran» ilovasi (standalone, status-bar: black-translucent). iOS 26–27 da WebKit
   * xatosi (bugs.webkit.org 313800): sahifa status-bar OSTIDAN boshlanadi, lekin ko'rinish
   * (innerHeight) ekrandan status-bar balandligicha QISQA — pastdagi bo'lakni tizim chizadi, unga
   * sahifa yetmaydi; env(safe-area-inset-*) esa 0/0 qaytarishi mumkin. Farq o'lchanadi va
   * index.css (--safe-*) ga beriladi:
   *  --ios-app-top — tik holatda status-bar balandligi: kontent status-bar ostida qolmaydi
   *                  (env() to'g'ri bo'lsa max() bir xil qiymat oladi — ikki barobar bo'lmaydi);
   *  --ios-app-gap — ko'rinish «uy» chizig'idan yuqorida tugaydi: pastki zaxira shuncha kamayadi.
   * Boshqa holat (bug 301994): status-bar ortida tizimning yaxlit to'rtburchagi, sahifa uning
   * ostidan boshlanib ekran pastigacha yetadi (env: yuqori 0, pastki > 0) — tuzatish kerak emas.
   * Xato bo'lmagan qurilmada farq 0 — hech narsa o'zgarmaydi. iPad (ko'p oynali rejim) hisobga
   * olinmaydi: u yerda oyna ekrandan kichik bo'lishi odatiy.
   */
  var ua = navigator.userAgent || '';
  if (/iPhone|iPod/.test(ua) && navigator.standalone === true) {
    d.setAttribute('data-ios-app', '');
    var insets = function () {
      var el = document.createElement('div');
      el.style.cssText =
        'position:absolute;visibility:hidden;pointer-events:none;' +
        'padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)';
      d.appendChild(el);
      var cs = getComputedStyle(el);
      var r = { top: parseFloat(cs.paddingTop) || 0, bottom: parseFloat(cs.paddingBottom) || 0 };
      d.removeChild(el);
      return r;
    };
    var fit = function () {
      var w = window.innerWidth;
      var h = window.innerHeight;
      var portrait = h >= w;
      var full = portrait ? Math.max(screen.width, screen.height) : Math.min(screen.width, screen.height);
      var gap = Math.round(full - h);
      if (gap > 80) return; // klaviatura va h.k. — oxirgi to'g'ri qiymat qoladi
      var env = insets();
      if (gap < 0 || (env.top === 0 && env.bottom > 0)) gap = 0;
      d.style.setProperty('--ios-app-gap', gap + 'px');
      // Yotiq holatda iPhone status-bar'ni ko'rsatmaydi
      d.style.setProperty('--ios-app-top', (portrait ? gap : 0) + 'px');
    };
    fit();
    window.addEventListener('resize', fit);
    window.addEventListener('load', fit);
    window.addEventListener('pageshow', fit);
    window.addEventListener('orientationchange', function () {
      setTimeout(fit, 350);
    });
  }
})();
