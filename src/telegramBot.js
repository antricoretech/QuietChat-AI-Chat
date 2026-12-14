import 'dotenv/config';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { Bot, InlineKeyboard, InputFile } from 'grammy';
import { redis, pgPool } from './clients.js';
import { listActivePersonas, getPersonaById } from './personaStore.js';
import { getOrCreateWallet, topupCoins } from './coinWallet.js';
import { runChatTurn, queueOfflineTurn } from './chatRoute.js';
import { isPersonaOnline } from './presenceManager.js';

let activeBot = null;
let tgSubClient = null;

function getTgUserId(tgId) {
  return `tg:${tgId}`;
}

async function getActivePersonaForUser(userId) {
  const savedId = await redis.get(`tg:persona:${userId}`);
  if (savedId) {
    const persona = await getPersonaById(savedId);
    if (persona) return persona;
  }

  const personas = await listActivePersonas();
  if (personas.length === 0) return null;

  const fallback = personas[0];
  await redis.set(`tg:persona:${userId}`, fallback.id);
  return fallback;
}

async function setActivePersonaForUser(userId, personaId) {
  const persona = await getPersonaById(personaId);
  if (!persona) return null;
  await redis.set(`tg:persona:${userId}`, persona.id);
  return persona;
}

function buildPersonasKeyboard(personas, activePersonaId) {
  const kb = new InlineKeyboard();
  for (const p of personas) {
    const prefix = p.id === activePersonaId ? '✓ ' : '';
    kb.text(`${prefix}${p.name} (${p.language_style})`, `select_persona:${p.id}`).row();
  }
  return kb;
}

function parseDataUrl(dataUrl) {
  const match = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(dataUrl);
  if (!match) return null;
  const mimeType = match[1].toLowerCase();
  const isBase64 = Boolean(match[2]);
  const payload = match[3];
  const buffer = isBase64
    ? Buffer.from(payload, 'base64')
    : Buffer.from(decodeURIComponent(payload), 'utf8');
  return { mimeType, buffer };
}

async function sendImageToTelegram(api, chatId, imageUrl, caption = '') {
  const safeCaption = caption ? caption.slice(0, 1024) : undefined;

  if (imageUrl.startsWith('data:')) {
    const parsed = parseDataUrl(imageUrl);
    if (!parsed) {
      throw new Error('Invalid data URL for image');
    }
    if (parsed.mimeType === 'image/svg+xml') {
      await api.sendDocument(chatId, new InputFile(parsed.buffer, 'portrait.svg'), {
        caption: safeCaption || 'Generated portrait (SVG preview)',
      });
      return;
    }
    const ext = parsed.mimeType.split('/')[1]?.replace('jpeg', 'jpg') || 'png';
    await api.sendPhoto(chatId, new InputFile(parsed.buffer, `photo.${ext}`), {
      caption: safeCaption,
    });
    return;
  }

  const port = Number(process.env.PORT || 3000);
  const resolvedUrl = imageUrl.startsWith('/')
    ? `http://127.0.0.1:${port}${imageUrl}`
    : imageUrl;

  const isLocalUrl = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//i.test(resolvedUrl);

  if (!isLocalUrl) {
    try {
      await api.sendPhoto(chatId, resolvedUrl, { caption: safeCaption });
      return;
    } catch (err) {
      console.warn('[telegramBot] Direct URL sendPhoto failed, retrying via buffer:', err.message);
    }
  }

  const res = await fetch(resolvedUrl);
  if (!res.ok) {
    throw new Error(`Failed to fetch image (${res.status})`);
  }
  const contentType = (res.headers.get('content-type') || 'image/jpeg').toLowerCase();
  const buffer = Buffer.from(await res.arrayBuffer());

  if (contentType.includes('svg')) {
    await api.sendDocument(chatId, new InputFile(buffer, 'portrait.svg'), {
      caption: safeCaption,
    });
    return;
  }

  const ext = contentType.includes('png') ? 'png' : contentType.includes('webp') ? 'webp' : 'jpg';
  await api.sendPhoto(chatId, new InputFile(buffer, `photo.${ext}`), {
    caption: safeCaption,
  });
}

function formatSingleReply(text) {
  return String(text || '')
    .split('||')
    .map((s) => s.trim())
    .filter(Boolean)
    .join(' ');
}

function registerBotHandlers(bot) {
  bot.command('start', async (ctx) => {
    const userId = getTgUserId(ctx.from.id);
    const wallet = await getOrCreateWallet(userId, 100);
    const persona = await getActivePersonaForUser(userId);

    const kb = new InlineKeyboard()
      .text('Switch Companion', 'open_personas')
      .text(`Wallet (${wallet.coin_balance} credits)`, 'open_wallet');

    if (!persona) {
      await ctx.reply(
        'Welcome to QuietChat! No active personas are seeded yet. Run `npm run seed` first.',
        { reply_markup: kb }
      );
      return;
    }

    await ctx.reply(
      `Hey! Welcome to QuietChat.\n\n` +
        `Active companion: *${persona.name}* (${persona.age}, ${persona.language_style})\n` +
        (persona.bio ? `_${persona.bio}_\n` : '') +
        `Wallet: *${wallet.coin_balance} credits* (${persona.coins_per_msg}/msg, ${persona.coins_per_image}/photo)\n\n` +
        `Just send a message to start chatting, or tap below to switch companions.`,
      { parse_mode: 'Markdown', reply_markup: kb }
    );
  });

  bot.command('help', async (ctx) => {
    await ctx.reply(
      `QuietChat Bot Commands:\n` +
        `/start - Welcome & active companion\n` +
        `/personas - Browse & switch companions\n` +
        `/persona <id> - Switch to a persona by ID\n` +
        `/wallet - Check credit balance & top up test credits\n` +
        `/reset - Clear chat history & memory for current companion\n` +
        `/help - Show this help message`
    );
  });

  bot.command('personas', async (ctx) => {
    const userId = getTgUserId(ctx.from.id);
    const [personas, active] = await Promise.all([
      listActivePersonas(),
      getActivePersonaForUser(userId),
    ]);

    if (personas.length === 0) {
      await ctx.reply('No active personas found. Run `npm run seed` to add personas.');
      return;
    }

    await ctx.reply('Choose your companion:', {
      reply_markup: buildPersonasKeyboard(personas, active?.id),
    });
  });

  bot.command('persona', async (ctx) => {
    const userId = getTgUserId(ctx.from.id);
    const arg = String(ctx.match || '').trim().toLowerCase();
    if (!arg) {
      const [personas, active] = await Promise.all([
        listActivePersonas(),
        getActivePersonaForUser(userId),
      ]);
      await ctx.reply('Choose your companion:', {
        reply_markup: buildPersonasKeyboard(personas, active?.id),
      });
      return;
    }

    const updated = await setActivePersonaForUser(userId, arg);
    if (!updated) {
      await ctx.reply(`Persona "${arg}" not found. Use /personas to see available companions.`);
      return;
    }

    await ctx.reply(
      `Switched to *${updated.name}* (${updated.age}, ${updated.language_style}). Say hi!`,
      { parse_mode: 'Markdown' }
    );
  });

  bot.command('wallet', async (ctx) => {
    const userId = getTgUserId(ctx.from.id);
    const wallet = await getOrCreateWallet(userId, 100);
    const kb = new InlineKeyboard().text('+100 Test Credits', 'topup_coins');
    await ctx.reply(`Your balance: *${wallet.coin_balance} credits*`, {
      parse_mode: 'Markdown',
      reply_markup: kb,
    });
  });

  bot.command(['reset', 'clear'], async (ctx) => {
    const userId = getTgUserId(ctx.from.id);
    const persona = await getActivePersonaForUser(userId);
    if (!persona) {
      await ctx.reply('No active companion selected.');
      return;
    }

    await pgPool.query(
      'DELETE FROM chat_messages WHERE user_id = $1 AND persona_id = $2',
      [userId, persona.id]
    );
    await pgPool.query(
      'DELETE FROM relationship_memories WHERE user_id = $1 AND persona_id = $2',
      [userId, persona.id]
    );
    await redis.del(`memory:${userId}:${persona.id}`);

    await ctx.reply(`Cleared chat history and memory with *${persona.name}*.`, {
      parse_mode: 'Markdown',
    });
  });

  bot.callbackQuery('open_personas', async (ctx) => {
    const userId = getTgUserId(ctx.from.id);
    const [personas, active] = await Promise.all([
      listActivePersonas(),
      getActivePersonaForUser(userId),
    ]);
    await ctx.answerCallbackQuery();
    if (personas.length === 0) {
      await ctx.reply('No active personas found.');
      return;
    }
    await ctx.reply('Choose your companion:', {
      reply_markup: buildPersonasKeyboard(personas, active?.id),
    });
  });

  bot.callbackQuery('open_wallet', async (ctx) => {
    const userId = getTgUserId(ctx.from.id);
    const wallet = await getOrCreateWallet(userId, 100);
    await ctx.answerCallbackQuery();
    await ctx.reply(`Your balance: *${wallet.coin_balance} credits*`, {
      parse_mode: 'Markdown',
      reply_markup: new InlineKeyboard().text('+100 Test Credits', 'topup_coins'),
    });
  });

  bot.callbackQuery('topup_coins', async (ctx) => {
    const userId = getTgUserId(ctx.from.id);
    const result = await topupCoins({
      userId,
      amount: 100,
      reason: 'telegram_test_topup',
      txId: `topup:${userId}:${crypto.randomUUID()}`,
    });
    await ctx.answerCallbackQuery({ text: '+100 credits added!' });
    await ctx.reply(`Added 100 test credits! New balance: *${result.coinBalance} credits*`, {
      parse_mode: 'Markdown',
    });
  });

  bot.callbackQuery(/^select_persona:(.+)$/, async (ctx) => {
    const personaId = ctx.match[1];
    const userId = getTgUserId(ctx.from.id);
    const persona = await setActivePersonaForUser(userId, personaId);
    if (!persona) {
      await ctx.answerCallbackQuery({ text: 'Persona not found', show_alert: true });
      return;
    }

    await ctx.answerCallbackQuery({ text: `Switched to ${persona.name}` });
    await ctx.reply(
      `Now chatting with *${persona.name}* (${persona.age}, ${persona.language_style}). Say hi!`,
      { parse_mode: 'Markdown' }
    );
  });

  bot.on('message:text', async (ctx) => {
    const text = ctx.message.text.trim();
    if (!text || text.startsWith('/')) return;

    const userId = getTgUserId(ctx.from.id);
    const persona = await getActivePersonaForUser(userId);
    if (!persona) {
      await ctx.reply('No active personas available. Run `npm run seed` first.');
      return;
    }

    await ctx.replyWithChatAction('typing').catch(() => {});
    const typingInterval = setInterval(() => {
      ctx.replyWithChatAction('typing').catch(() => {});
    }, 4000);

    let instantImage = null;
    let imageSkippedReason = null;

    try {
      const online = await isPersonaOnline(persona.id);
      if (!online) {
        await queueOfflineTurn({ userId, personaId: persona.id, message: text });
        const firstName = String(persona.name || '').trim().split(/\s+/)[0];
        await ctx.reply(
          `_${firstName} is currently offline — she'll come online and reply shortly._`,
          { parse_mode: 'Markdown' }
        );
        return;
      }

      const result = await runChatTurn({
        userId,
        personaId: persona.id,
        message: text,
        onImageInstant: (data) => {
          instantImage = data;
        },
        onImageSkipped: (data) => {
          imageSkippedReason = data;
        },
      });

      const replyText = formatSingleReply(result.content);
      if (replyText) {
        await ctx.reply(replyText);
      }

      if (instantImage?.imageUrl) {
        await sendImageToTelegram(
          ctx.api,
          ctx.chat.id,
          instantImage.imageUrl,
          instantImage.summary || undefined
        ).catch((err) => {
          console.error('[telegramBot] Failed to send instant image:', err.message);
        });
      }

      if (imageSkippedReason?.reason === 'INSUFFICIENT_COINS') {
        await ctx.reply(
          `Not enough credits for a photo (needs ${imageSkippedReason.required} credits). Tap below to top up!`,
          { reply_markup: new InlineKeyboard().text('+100 Test Credits', 'topup_coins') }
        );
      }
    } catch (err) {
      if (err.code === 'INSUFFICIENT_COINS') {
        await ctx.reply(
          `You need *${err.required} credits* to send a message.`,
          {
            parse_mode: 'Markdown',
            reply_markup: new InlineKeyboard().text('+100 Test Credits', 'topup_coins'),
          }
        );
        return;
      }

      console.error('[telegramBot] Chat turn error:', err);
      await ctx.reply('Oops, something went wrong on my end. Please try again in a moment.');
    } finally {
      clearInterval(typingInterval);
    }
  });

  bot.catch((err) => {
    console.error('[telegramBot] Unhandled Grammy error:', err.error || err);
  });
}

async function startImageEventSubscriber(bot) {
  tgSubClient = redis.duplicate();
  await tgSubClient.psubscribe('user-events:tg:*');

  tgSubClient.on('pmessage', async (_pattern, channel, rawMessage) => {
    const userId = channel.slice('user-events:'.length);
    const chatId = userId.slice('tg:'.length);
    if (!chatId) return;

    let event;
    try {
      event = JSON.parse(rawMessage);
    } catch {
      return;
    }

    if (event.type === 'chat_reply' && event.content) {
      const replyText = formatSingleReply(event.content);
      if (replyText) {
        await bot.api.sendMessage(chatId, replyText).catch(() => {});
      }
      if (event.imageUrl && !event.imageJobId) {
        await sendImageToTelegram(bot.api, chatId, event.imageUrl).catch(() => {});
      }
    } else if (event.type === 'image_ready' && event.imageUrl) {
      try {
        await sendImageToTelegram(bot.api, chatId, event.imageUrl);
      } catch (err) {
        console.error(`[telegramBot] Failed to deliver image_ready to ${chatId}:`, err.message);
      }
    } else if (event.type === 'image_failed') {
      const note = event.refunded
        ? 'Could not generate that photo right now — your credits have been refunded.'
        : 'Could not generate that photo right now.';
      await bot.api.sendMessage(chatId, note).catch(() => {});
    }
  });
}

/**
 * Start the Telegram bot using long polling if TELEGRAM_BOT_TOKEN is configured.
 * Returns the Bot instance, or null if disabled/unconfigured.
 */
export async function startTelegramBot() {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) {
    return null;
  }
  if (process.env.TELEGRAM_BOT_ENABLED === 'false') {
    return null;
  }
  if (activeBot) {
    return activeBot;
  }

  const bot = new Bot(token);
  registerBotHandlers(bot);

  await startImageEventSubscriber(bot);

  await bot.api.setMyCommands([
    { command: 'start', description: 'Welcome & active companion' },
    { command: 'personas', description: 'Browse & switch companions' },
    { command: 'wallet', description: 'Check credits & top up' },
    { command: 'reset', description: 'Clear chat history & memory' },
    { command: 'help', description: 'Show available commands' },
  ]);

  activeBot = bot;

  // bot.start() runs long polling indefinitely; launch without blocking caller
  bot.start({
    onStart: (botInfo) => {
      console.log(`[telegramBot] Listening as @${botInfo.username}`);
    },
  });

  return bot;
}

export async function stopTelegramBot() {
  if (activeBot) {
    await activeBot.stop();
    activeBot = null;
  }
  if (tgSubClient) {
    await tgSubClient.punsubscribe('user-events:tg:*').catch(() => {});
    await tgSubClient.quit().catch(() => {});
    tgSubClient = null;
  }
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  if (!process.env.TELEGRAM_BOT_TOKEN?.trim()) {
    console.error('[telegramBot] TELEGRAM_BOT_TOKEN is required to run standalone.');
    process.exit(1);
  }

  startTelegramBot().catch((err) => {
    console.error('[telegramBot] Startup error:', err);
    process.exit(1);
  });

  const shutdown = async (signal) => {
    console.log(`[telegramBot] Received ${signal}, shutting down...`);
    await stopTelegramBot();
    await redis.quit().catch(() => {});
    await pgPool.end().catch(() => {});
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}
