'use strict';

/**
 * O'yin videosi botini sozlash: webhook, buyruqlar menyusi (uz/ru) va bot tavsifi.
 *   npm run replay:telegram:setup -- https://sizning-domen.uz
 *
 * Bot — ALOHIDA (REPLAY_TELEGRAM_*): mijoz chekdagi kodni yuboradi, bot o'yin
 * ma'lumotlari va videoni yuboradi. Avval server deploy qilingan va migratsiya
 * bajarilgan bo'lishi kerak.
 */
const path = require('node:path');
const { webhookUrl: ownerWebhookUrl } = require('./setup-owner-telegram.cjs');

class SetupError extends Error {}

const WEBHOOK_PATH = '/api/public/replay-telegram/webhook';

const COMMANDS = {
  uz: [
    { command: 'start', description: 'Boshlash — chekdagi kodni yuboring' },
    { command: 'help', description: 'Qanday ishlaydi' },
    { command: 'lang', description: 'Tilni almashtirish' },
  ],
  ru: [
    { command: 'start', description: 'Начать — отправьте код с чека' },
    { command: 'help', description: 'Как это работает' },
    { command: 'lang', description: 'Сменить язык' },
  ],
};

const DESCRIPTION = {
  uz: "Billiard o'yiningiz videosi. O'yin tugagach chekdagi kodni (yoki QR ni) yuboring — bot o'yin ma'lumotlari va stol kamerasidagi videoni yuboradi.",
  ru: 'Видео вашей бильярдной игры. После игры отправьте код с чека (или отсканируйте QR) — бот пришлёт данные игры и видео с камеры стола.',
};
const SHORT = {
  uz: "Chekdagi kod bilan o'yiningiz videosini oling.",
  ru: 'Получите видео своей игры по коду с чека.',
};

/** Ommaviy HTTPS domen tekshiruvi egalar botidagi bilan bir xil */
function webhookUrl(origin) {
  const ownerUrl = ownerWebhookUrl(origin, false);
  return `${new URL(ownerUrl).origin}${WEBHOOK_PATH}`;
}

function configuration(env) {
  const token = (env.REPLAY_TELEGRAM_BOT_TOKEN || '').trim();
  const username = (env.REPLAY_TELEGRAM_BOT_USERNAME || '').trim().replace(/^@/, '');
  const secret = (env.REPLAY_TELEGRAM_WEBHOOK_SECRET || '').trim();
  const apiBase = ((env.REPLAY_TELEGRAM_API_BASE || '').trim() || 'https://api.telegram.org').replace(/\/+$/, '');
  if (!/^[0-9]+:[A-Za-z0-9_-]{20,}$/.test(token)) {
    throw new SetupError('server/.env ga REPLAY_TELEGRAM_BOT_TOKEN kiriting (BotFather bergan token).');
  }
  if (!/^[A-Za-z0-9_-]{32,256}$/.test(secret)) {
    throw new SetupError('REPLAY_TELEGRAM_WEBHOOK_SECRET 32–256 ta A-Z, a-z, 0-9, _ yoki - belgisidan iborat bo‘lsin.');
  }
  if (!/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(username)) {
    throw new SetupError('REPLAY_TELEGRAM_BOT_USERNAME ga botning username qiymatini kiriting (@ belgisiz).');
  }
  try {
    const u = new URL(apiBase);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('protocol');
  } catch {
    throw new SetupError('REPLAY_TELEGRAM_API_BASE noto‘g‘ri manzil.');
  }
  return { token, username, secret, apiBase };
}

async function setupReplayTelegram(origin, env = process.env, fetchImpl = fetch) {
  let url;
  try {
    url = webhookUrl(origin);
  } catch (error) {
    throw new SetupError(error && error.message ? error.message.replace('owner:telegram:setup', 'replay:telegram:setup') : 'Manzil noto‘g‘ri.');
  }
  const { token, username, secret, apiBase } = configuration(env);

  async function telegram(method, payload = {}) {
    let response;
    let body;
    try {
      response = await fetchImpl(`${apiBase}/bot${token}/${method}`, {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15_000),
      });
      body = await response.json();
    } catch {
      // Fetch xatosida URL (token bilan) bo'lishi mumkin — chiqarmaymiz
      throw new SetupError(`${method}: Telegram bilan bog‘lanib bo‘lmadi. Tarmoqni tekshiring va qayta urinib ko‘ring.`);
    }
    if (!response.ok || body?.ok !== true) {
      throw new SetupError(`${method}: Telegram so‘rovni rad etdi. Bot tokeni va server sozlamalarini tekshiring.`);
    }
    return body.result;
  }

  const previous = await telegram('getWebhookInfo');
  if (!previous || typeof previous.url !== 'string') {
    throw new SetupError('getWebhookInfo: Telegram javobi kutilgan formatda emas.');
  }
  if (previous.url && previous.url !== url) {
    throw new SetupError('Bu botda boshqa webhook bor. U o‘zgartirilmadi. O‘yin videosi uchun BotFather orqali ALOHIDA bot yarating.');
  }

  const bot = await telegram('getMe');
  if (bot?.is_bot !== true || typeof bot.username !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(bot.username)) {
    throw new SetupError('getMe: Telegram bot username qiymatini qaytarmadi.');
  }
  if (username.toLowerCase() !== bot.username.toLowerCase()) {
    throw new SetupError(`server/.env da REPLAY_TELEGRAM_BOT_USERNAME=${bot.username} qilib saqlang, serverni qayta ishga tushiring va buyruqni takrorlang. Webhook o‘zgartirilmadi.`);
  }

  // Deploy qilingan marshrut va sir mosligini OLDIN tekshiramiz (bo'sh yangilanish hech narsa qilmaydi)
  try {
    const probe = await fetchImpl(url, {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': secret },
      body: '{}',
      signal: AbortSignal.timeout(15_000),
    });
    const result = await probe.json();
    if (!probe.ok || result?.ok !== true) throw new Error('Not ready');
  } catch {
    throw new SetupError('Server webhooki tayyor emas. Deploy, migratsiya, HTTPS/proxy va REPLAY_TELEGRAM_* sozlamalarini tekshiring. Telegram webhooki o‘zgartirilmadi.');
  }

  const configured = await telegram('setWebhook', {
    url,
    secret_token: secret,
    allowed_updates: ['message', 'callback_query'],
    max_connections: 20,
  });
  if (configured !== true) throw new SetupError('setWebhook: Telegram o‘rnatishni tasdiqlamadi.');

  await telegram('setMyCommands', { commands: COMMANDS.uz });
  await telegram('setMyCommands', { commands: COMMANDS.ru, language_code: 'ru' });
  await telegram('setMyDescription', { description: DESCRIPTION.uz });
  await telegram('setMyDescription', { description: DESCRIPTION.ru, language_code: 'ru' });
  await telegram('setMyShortDescription', { short_description: SHORT.uz });
  await telegram('setMyShortDescription', { short_description: SHORT.ru, language_code: 'ru' });

  const current = await telegram('getWebhookInfo');
  if (current?.url !== url) {
    throw new SetupError('Webhook o‘rnatilgandan keyingi tekshiruv mos kelmadi. Sozlamalarni tekshiring.');
  }
  return { username: bot.username, url };
}

async function main() {
  require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });
  if (process.argv.length !== 3) {
    throw new SetupError('Foydalanish: npm run replay:telegram:setup -- https://sizning-domen.uz');
  }
  const result = await setupReplayTelegram(process.argv[2]);
  console.log(`@${result.username} uchun webhook, buyruqlar menyusi va tavsif o‘rnatildi.`);
  console.log(`Manzil: ${result.url}`);
  console.log('Endi klub admini «Kameralar (beta)» bo‘limida klub kompyuterini ulaydi; chekda kod va QR chiqadi.');
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error instanceof SetupError ? error.message : 'Sozlash yakunlanmadi. Muhit va bog‘liqliklarni tekshiring.');
    process.exitCode = 1;
  });
}

module.exports = { setupReplayTelegram, webhookUrl, configuration, COMMANDS };
