import * as Joi from 'joi';

/**
 * Muhit o'zgaruvchilari sxemasi — server noto'g'ri konfiguratsiya bilan
 * ishga tushmasligi uchun (masalan JWT_SECRET yo'q bo'lsa darhol yiqiladi,
 * birinchi login paytida emas).
 */
export const envValidationSchema = Joi.object({
  NODE_ENV: Joi.string().valid('development', 'production', 'test').default('development'),
  PORT: Joi.number().default(5000),

  DB_HOST: Joi.string().required(),
  DB_PORT: Joi.number().default(5432),
  DB_NAME: Joi.string().required(),
  DB_USER: Joi.string().required(),
  DB_PASS: Joi.string().allow('').required(),

  JWT_SECRET: Joi.string().min(32).required(),
  // Refresh siri access siridan farq qilishi SHART — aks holda qisqa muddatli
  // access token refresh yo'lida ham o'tib, yangi juftliklar chiqarib berardi
  JWT_REFRESH_SECRET: Joi.string().min(32).disallow(Joi.ref('JWT_SECRET')).required(),
  // Qisqa access TTL — o'g'irlangan token zarar oynasini toraytiradi,
  // uzluksizlik rotatsiyali refresh oqimi zimmasida
  JWT_EXPIRES_IN: Joi.string().default('15m'),
  JWT_REFRESH_EXPIRES_IN: Joi.string().default('7d'),

  // Faqat reverse proxy (nginx/Caddy) ortida true qilinadi — aks holda
  // X-Forwarded-For orqali rate-limit identifikatsiyasini aldash mumkin
  TRUST_PROXY: Joi.boolean().default(false),

  FRONTEND_URL: Joi.string().default('http://localhost:5173'),

  TELEGRAM_BOT_TOKEN: Joi.string().allow('').optional(),
  TELEGRAM_CHAT_ID: Joi.string().allow('').optional(),
  TRIAL_TELEGRAM_BOT_TOKEN: Joi.string().allow('').optional(),
  TRIAL_TELEGRAM_BOT_USERNAME: Joi.string().pattern(/^[A-Za-z][A-Za-z0-9_]{4,31}$/).allow('').optional(),
  TRIAL_TELEGRAM_WEBHOOK_SECRET: Joi.string().pattern(/^[A-Za-z0-9_-]{32,256}$/).allow('').optional(),
  // Klub egalari boti — IXTIYORIY alohida bot. Bo'sh bo'lsa ro'yxatdan o'tish boti
  // (TRIAL_TELEGRAM_*) ishlatiladi va egalar ro'yxatdan o'tishda avtomatik ulanadi
  OWNER_TELEGRAM_BOT_TOKEN: Joi.string().allow('').optional(),
  OWNER_TELEGRAM_BOT_USERNAME: Joi.string().pattern(/^[A-Za-z][A-Za-z0-9_]{4,31}$/).allow('').optional(),
  OWNER_TELEGRAM_WEBHOOK_SECRET: Joi.string().pattern(/^[A-Za-z0-9_-]{32,256}$/).allow('').optional(),
  // O'yin videosi boti (kameralar, beta) — IXTIYORIY. Bo'sh bo'lsa video yozilaveradi,
  // faqat mijozga bot orqali berish o'chiq turadi
  REPLAY_TELEGRAM_BOT_TOKEN: Joi.string().allow('').optional(),
  REPLAY_TELEGRAM_BOT_USERNAME: Joi.string().pattern(/^@?[A-Za-z][A-Za-z0-9_]{4,31}$/).allow('').optional(),
  REPLAY_TELEGRAM_WEBHOOK_SECRET: Joi.string().pattern(/^[A-Za-z0-9_-]{32,256}$/).allow('').optional(),
  // O'z Bot API serveringiz (local Bot API — 2000 MB gacha fayl); bo'sh — api.telegram.org
  REPLAY_TELEGRAM_API_BASE: Joi.string().uri({ scheme: ['http', 'https'] }).allow('').optional(),
  REPLAY_MAX_PART_MB: Joi.number().min(5).max(1900).allow('').optional(),
  // Vaqtinchalik papka: yuklanayotgan qismlar va saytdagi pleyer keshi `web/` (bo'sh — tizim temp)
  REPLAY_UPLOAD_DIR: Joi.string().allow('').optional(),
  // Saytda ko'rish keshi: qism umri (soat) va umumiy hajm (MB)
  REPLAY_WEB_CACHE_HOURS: Joi.number().min(1).max(72).allow('').optional(),
  REPLAY_WEB_CACHE_MB: Joi.number().min(100).max(102400).allow('').optional(),

  SUPERADMIN_USERNAME: Joi.string().optional(),
  SUPERADMIN_PASSWORD: Joi.string().optional(),
  SEED_DEMO_CLUB: Joi.string().optional(),

  // Desktop o'rnatgichlari saqlanadigan papka. Bo'sh bo'lsa <server>/uploads/releases.
  // Konteynerda ishlatilsa BU PAPKA doimiy diskka (volume) ulanishi shart —
  // aks holda har deploy'da relizlar yo'qolib, mijozlar yangilana olmay qoladi.
  RELEASES_DIR: Joi.string().allow('').optional(),

  // Oflayn obuna ruxsatnomasini imzolash kaliti (ECDSA P-256, PKCS8 PEM).
  // Bo'sh bo'lsa server birinchi ishga tushishda o'zi yaratadi va
  // LICENSE_KEY_FILE ga yozadi.
  // BIR NECHTA NUSXADA (bir nechta server/pod) ishlatilsa BU QIYMAT MAJBURIY:
  // aks holda har nusxa o'z kalitini yaratadi va bir nusxa bergan
  // ruxsatnomani klient boshqasining kaliti bilan tekshirib rad etadi.
  LICENSE_PRIVATE_KEY: Joi.string().allow('').optional(),
  LICENSE_KEY_FILE: Joi.string().allow('').optional(),
});
