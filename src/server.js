import 'dotenv/config';
import path from 'node:path';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { redis, subClient, pgPool } from './clients.js';
import {
  listActivePersonas,
  listAllPersonas,
  upsertPersona,
  deletePersona,
} from './personaStore.js';
import { getOrCreateWallet, topupCoins } from './coinWallet.js';
import { handleChatStream } from './chatRoute.js';
import { checkAllProviders, setActiveProvider } from './providerRegistry.js';
import { PIXVERSE_FREE_MODELS, PIXVERSE_MODEL_KEY } from './imageQueue.js';
import { startTelegramBot, stopTelegramBot } from './telegramBot.js';
import { initPresence, stopPresence, applyPresence } from './presenceManager.js';
import {
  ADMIN_COOKIE_NAME,
  ensureAdminBootstrap,
  authenticateAdmin,
  getAdminFromRequest,
  revokeAdminSession,
} from './adminAuth.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '../public');
const UPLOADS_DIR = path.join(PUBLIC_DIR, 'uploads');

const app = express();
app.use(express.json({ limit: '10mb' }));
app.use(express.static(PUBLIC_DIR));

app.get('/admin', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'admin.html'));
});

async function requireAdmin(req, res) {
  const sessionAdmin = await getAdminFromRequest(req);
  if (sessionAdmin) {
    req.admin = sessionAdmin;
    return true;
  }

  const adminKey = req.headers['x-admin-key'];
  const expected = process.env.ADMIN_API_KEY || '1234';
  if (adminKey && adminKey === expected) {
    req.admin = { email: 'api-key', role: 'admin' };
    return true;
  }

  res.status(401).json({ error: 'Unauthorized' });
  return false;
}

function buildCookieHeader(token, maxAgeSeconds) {
  const parts = [
    `${ADMIN_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (process.env.NODE_ENV === 'production') {
    parts.push('Secure');
  }
  return parts.join('; ');
}

// Track active SSE clients per userId for Redis Pub/Sub fanout
const sseClientsByUser = new Map();

subClient.on('message', (channel, message) => {
  if (!channel.startsWith('user-events:')) return;
  const userId = channel.slice('user-events:'.length);
  const clients = sseClientsByUser.get(userId);
  if (!clients || clients.size === 0) return;

  let parsed;
  try {
    parsed = JSON.parse(message);
  } catch {
    parsed = { type: 'message', raw: message };
  }

  const eventName = parsed.type || 'message';
  const payload = `event: ${eventName}\ndata: ${JSON.stringify(parsed)}\n\n`;
  for (const res of clients) {
    if (!res.writableEnded) {
      res.write(payload);
    }
  }
});

app.get('/health', async (_req, res) => {
  try {
    await pgPool.query('SELECT 1');
    const pong = await redis.ping();
    res.json({ ok: true, postgres: 'up', redis: pong });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/personas', async (_req, res) => {
  try {
    const personas = await applyPresence(await listActivePersonas());
    res.json({ personas });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/providers', async (_req, res) => {
  try {
    const result = await checkAllProviders();
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/providers/select', (req, res) => {
  const { providerId } = req.body || {};
  const selected = setActiveProvider(providerId);
  if (!selected) {
    return res.status(400).json({ error: 'Invalid or unconfigured providerId' });
  }
  res.json({ activeProviderId: selected });
});

app.post('/api/admin/login', async (req, res) => {
  try {
    const { email, password } = req.body || {};
    const auth = await authenticateAdmin(email, password);
    if (!auth) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }
    res.setHeader('Set-Cookie', buildCookieHeader(auth.token, auth.maxAgeSeconds));
    res.json({ ok: true, admin: auth.admin });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/logout', async (req, res) => {
  await revokeAdminSession(req).catch(() => {});
  res.setHeader('Set-Cookie', buildCookieHeader('', 0));
  res.json({ ok: true });
});

app.get('/api/admin/me', async (req, res) => {
  const admin = await getAdminFromRequest(req);
  if (!admin) {
    return res.status(401).json({ error: 'Not authenticated' });
  }
  res.json({ admin });
});

app.get('/api/admin/personas', async (req, res) => {
  if (!(await requireAdmin(req, res))) return;
  try {
    const personas = await listAllPersonas();
    res.json({ personas });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/personas', async (req, res) => {
  if (!(await requireAdmin(req, res))) return;

  try {
    const saved = await upsertPersona(req.body);
    res.json({ persona: saved });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/admin/personas/:id', async (req, res) => {
  if (!(await requireAdmin(req, res))) return;
  try {
    const deleted = await deletePersona(req.params.id);
    if (!deleted) {
      return res.status(404).json({ error: 'Persona not found' });
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/upload', async (req, res) => {
  if (!(await requireAdmin(req, res))) return;
  try {
    const { dataUrl, personaName, slot } = req.body || {};
    const match = /^data:(image\/(png|jpeg|jpg|webp|gif|svg\+xml));base64,(.+)$/i.exec(
      String(dataUrl || '')
    );
    if (!match) {
      return res.status(400).json({ error: 'Invalid base64 image dataUrl' });
    }

    const mime = match[1].toLowerCase();
    const extMap = {
      'image/png': 'png',
      'image/jpeg': 'jpg',
      'image/jpg': 'jpg',
      'image/webp': 'webp',
      'image/gif': 'gif',
      'image/svg+xml': 'svg',
    };
    const ext = extMap[mime] || 'png';
    const buffer = Buffer.from(match[3], 'base64');

    const slug = String(personaName || '')
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    const safeSlot = String(slot || 'image')
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '');

    if (slug) {
      const targetDir = path.join(UPLOADS_DIR, 'personas', slug);
      await fs.mkdir(targetDir, { recursive: true });
      const filename = `${slug}-${safeSlot}.${ext}`;
      await fs.writeFile(path.join(targetDir, filename), buffer);
      return res.json({ url: `/uploads/personas/${slug}/${filename}` });
    }

    await fs.mkdir(UPLOADS_DIR, { recursive: true });
    const filename = `${crypto.randomUUID()}.${ext}`;
    await fs.writeFile(path.join(UPLOADS_DIR, filename), buffer);

    res.json({ url: `/uploads/${filename}` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/admin/upload', async (req, res) => {
  if (!(await requireAdmin(req, res))) return;
  try {
    const url = String(req.body?.url || '');
    if (!url.startsWith('/uploads/')) {
      return res.json({ ok: true, skipped: true });
    }
    const relPath = decodeURIComponent(url.slice('/uploads/'.length));
    const resolved = path.resolve(UPLOADS_DIR, relPath);
    if (!resolved.startsWith(UPLOADS_DIR + path.sep)) {
      return res.status(400).json({ error: 'Invalid upload path' });
    }
    await fs.unlink(resolved).catch(() => {});
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/admin/image-model', async (req, res) => {
  if (!(await requireAdmin(req, res))) return;
  try {
    const saved = await redis.get(PIXVERSE_MODEL_KEY);
    const activeModel =
      saved && PIXVERSE_FREE_MODELS.some((m) => m.id === saved)
        ? saved
        : process.env.PIXVERSE_IMAGE_MODEL || 'seedream-4.0';
    res.json({ activeModel, models: PIXVERSE_FREE_MODELS });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/image-model', async (req, res) => {
  if (!(await requireAdmin(req, res))) return;
  try {
    const modelId = String(req.body?.modelId || '').trim();
    if (!PIXVERSE_FREE_MODELS.some((m) => m.id === modelId)) {
      return res.status(400).json({ error: 'Unsupported PixVerse free Relax model' });
    }
    await redis.set(PIXVERSE_MODEL_KEY, modelId);
    res.json({ ok: true, activeModel: modelId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/wallet/:userId', async (req, res) => {
  try {
    const wallet = await getOrCreateWallet(req.params.userId, 100);
    res.json({ wallet });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/wallet/:userId/topup', async (req, res) => {
  try {
    const amount = Number(req.body?.amount) || 100;
    const result = await topupCoins({
      userId: req.params.userId,
      amount,
      reason: 'local_test_topup',
      txId: `topup:${req.params.userId}:${crypto.randomUUID()}`,
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/history/:userId/:personaId', async (req, res) => {
  try {
    const { userId, personaId } = req.params;
    const { rows } = await pgPool.query(
      `SELECT id, user_id, persona_id, role, content, image_url, image_job_id, created_at
       FROM chat_messages
       WHERE user_id = $1 AND persona_id = $2
       ORDER BY id ASC
       LIMIT 100`,
      [userId, personaId]
    );
    res.json({ messages: rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/history/:userId/:personaId', async (req, res) => {
  try {
    const { userId, personaId } = req.params;
    await pgPool.query(
      'DELETE FROM chat_messages WHERE user_id = $1 AND persona_id = $2',
      [userId, personaId]
    );
    await pgPool.query(
      'DELETE FROM relationship_memories WHERE user_id = $1 AND persona_id = $2',
      [userId, personaId]
    );
    await redis.del(`memory:${userId}:${personaId}`);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/chat/stream', handleChatStream);

app.get('/api/events/:userId', async (req, res) => {
  const { userId } = req.params;
  const channel = `user-events:${userId}`;

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  let clients = sseClientsByUser.get(userId);
  if (!clients) {
    clients = new Set();
    sseClientsByUser.set(userId, clients);
    await subClient.subscribe(channel);
  }
  clients.add(res);

  res.write(`event: connected\ndata: ${JSON.stringify({ userId })}\n\n`);

  const keepAlive = setInterval(() => {
    if (!res.writableEnded) {
      res.write(': ping\n\n');
    }
  }, 20000);

  req.on('close', async () => {
    clearInterval(keepAlive);
    clients.delete(res);
    if (clients.size === 0) {
      sseClientsByUser.delete(userId);
      await subClient.unsubscribe(channel).catch(() => {});
    }
  });
});

app.post('/api/mock-image', async (req, res) => {
  const { prompt = '', personaId = 'persona' } = req.body || {};
  await new Promise((resolve) => setTimeout(resolve, 2500));

  const label = encodeURIComponent(`${personaId} • ${String(prompt).slice(0, 36)}`);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="640" viewBox="0 0 512 640">
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#1a1612"/>
        <stop offset="100%" stop-color="#2e2314"/>
      </linearGradient>
    </defs>
    <rect width="512" height="640" fill="url(#bg)"/>
    <circle cx="256" cy="240" r="88" fill="#d4af37" opacity="0.22"/>
    <circle cx="256" cy="230" r="56" fill="#d4af37" opacity="0.45"/>
    <rect x="136" y="340" width="240" height="140" rx="28" fill="#d4af37" opacity="0.25"/>
    <text x="256" y="540" text-anchor="middle" fill="#f3d98b" font-family="sans-serif" font-size="20" font-weight="bold">QuietChat Local Portrait</text>
    <text x="256" y="572" text-anchor="middle" fill="#b8a88a" font-family="sans-serif" font-size="13">${label}</text>
  </svg>`;

  const imageUrl = `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
  res.json({ imageUrl, mode: 'mock' });
});

const PORT = Number(process.env.PORT || 3000);
app.listen(PORT, () => {
  console.log(`[server] QuietChat API listening on http://127.0.0.1:${PORT}`);
  initPresence().catch((err) => {
    console.error('[server] Presence init error:', err.message);
  });
  ensureAdminBootstrap().catch((err) => {
    console.error('[server] Admin bootstrap error:', err.message);
  });
  startTelegramBot()
    .then((bot) => {
      if (!bot) {
        console.log('[server] Telegram bot disabled (set TELEGRAM_BOT_TOKEN in .env to enable)');
      }
    })
    .catch((err) => {
      console.error('[server] Telegram bot failed to start:', err.message);
    });
});

async function shutdown(signal) {
  console.log(`[server] Received ${signal}, shutting down...`);
  stopPresence();
  await stopTelegramBot().catch(() => {});
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
