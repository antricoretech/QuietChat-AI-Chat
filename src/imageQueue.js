import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Queue, Worker } from 'bullmq';
import { redis, pubClient, pgPool } from './clients.js';
import { refundCoins } from './coinWallet.js';
import { persistGeneratedImage } from './generatedImageStore.js';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '../public');

export const IMAGE_QUEUE_NAME = 'image-gen';
export const PIXVERSE_MODEL_KEY = 'settings:pixverse_image_model';
export const PIXVERSE_FREE_MODELS = [
  { id: 'seedream-4.0', label: 'Seedream 4.0 (Free Relax)' },
  { id: 'qwen-image', label: 'Qwen-image (Free Relax)' },
  { id: 'gemini-3.1-flash-lite', label: 'Nano Banana 2 Lite (Free Relax)' },
];

export const imageQueue = new Queue(IMAGE_QUEUE_NAME, {
  connection: redis,
  defaultJobOptions: {
    attempts: 3,
    backoff: {
      type: 'exponential',
      delay: 2000,
    },
    removeOnComplete: 200,
    removeOnFail: 200,
  },
});

const INTIMATE_TERMS_RE = /\b(bikini|lingerie|nude|naked|explicit|nsfw|boudoir|topless|intimate|bra|panties)\b/i;

async function callMockEndpoint(payload) {
  const url = process.env.UNCENSORED_IMAGE_API_URL || 'http://127.0.0.1:3000/api/mock-image';
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`Mock image endpoint returned ${res.status}`);
  }
  const data = await res.json();
  return data.imageUrl;
}

async function resolvePersonaRefImages(personaId, fallbackFaceRefUrl) {
  const candidates = [];
  if (personaId) {
    const { rows } = await pgPool.query(
      'SELECT avatar_url, face_ref_url, starter_gallery FROM personas WHERE id = $1 LIMIT 1',
      [personaId]
    );
    const p = rows[0];
    if (p) {
      if (p.avatar_url) candidates.push(p.avatar_url);
      if (p.face_ref_url) candidates.push(p.face_ref_url);
      if (Array.isArray(p.starter_gallery)) {
        for (const item of p.starter_gallery) {
          const u = typeof item === 'string' ? item : item?.url;
          if (u) candidates.push(u);
        }
      }
    }
  }
  if (fallbackFaceRefUrl) candidates.push(fallbackFaceRefUrl);

  const resolved = [];
  const seen = new Set();
  for (const raw of candidates) {
    const val = String(raw || '').trim();
    if (!val || seen.has(val)) continue;
    seen.add(val);

    if (val.startsWith('/uploads/')) {
      const absPath = path.join(PUBLIC_DIR, val.replace(/^\/+/, ''));
      if (fs.existsSync(absPath)) {
        resolved.push(absPath);
      }
    } else if (/^https?:\/\//i.test(val)) {
      resolved.push(val);
    }
    if (resolved.length >= 1) break;
  }
  return resolved;
}

function getPixverseCliBin() {
  if (process.env.PIXVERSE_CLI_BIN) return process.env.PIXVERSE_CLI_BIN;
  const managed = path.join(
    os.homedir(),
    '.pixverse-agent-plugin/runtime/pixverse-cli/current/node_modules/.bin/pixverse'
  );
  return fs.existsSync(managed) ? managed : 'pixverse';
}

async function getActivePixverseModel() {
  try {
    const saved = await redis.get(PIXVERSE_MODEL_KEY);
    if (saved && PIXVERSE_FREE_MODELS.some((m) => m.id === saved)) {
      return saved;
    }
  } catch {
    // ignore redis read errors and fall back to env
  }
  return process.env.PIXVERSE_IMAGE_MODEL || 'seedream-4.0';
}

async function runPixverseCli(cliBin, model, refImages, finalPrompt, relaxMode) {
  const args = ['create', 'image', '--model', model, '--aspect-ratio', '3:4'];
  if (relaxMode) args.push('--relax-mode');
  if (refImages.length > 0) {
    args.push('--images', ...refImages);
  }
  args.push('--prompt', finalPrompt, '--timeout', '180', '--json');

  const { stdout, stderr } = await execFileAsync(cliBin, args, {
    timeout: 195000,
    maxBuffer: 4 * 1024 * 1024,
  });

  const output = String(stdout || '').trim();
  const jsonStart = output.indexOf('{');
  if (jsonStart === -1) {
    throw new Error(`PixVerse (${model}) returned non-JSON: ${(stderr || output).slice(0, 200)}`);
  }

  const parsed = JSON.parse(output.slice(jsonStart));
  const imageUrl = parsed.image_url || parsed.imageUrl || parsed.url;
  if (!imageUrl) {
    throw new Error(`PixVerse (${model}) did not return image_url: ${output.slice(0, 200)}`);
  }
  return imageUrl;
}

async function generateWithPixverse({ prompt, faceRefUrl, personaId }) {
  const cliBin = getPixverseCliBin();
  const primaryModel = await getActivePixverseModel();
  const relaxMode = process.env.PIXVERSE_RELAX_MODE !== 'false';
  const refImages = await resolvePersonaRefImages(personaId, faceRefUrl);

  const finalPrompt =
    refImages.length > 0 && !/reference photo/i.test(prompt)
      ? `Preserve ONLY the exact face, facial features, skin tone, and hair of the woman in the reference photo. Do NOT copy her clothing, saree, or dupatta from the reference photo; dress her strictly in the new outfit and setting requested: ${prompt}`
      : prompt;

  const fallbackOrder = [
    primaryModel,
    ...PIXVERSE_FREE_MODELS.map((m) => m.id).filter((id) => id !== primaryModel),
  ];

  let lastErr = null;
  for (const model of fallbackOrder) {
    try {
      const imageUrl = await runPixverseCli(cliBin, model, refImages, finalPrompt, relaxMode);
      return { imageUrl, modelUsed: model };
    } catch (err) {
      lastErr = err;
      console.warn(`[imageQueue] PixVerse model ${model} failed, trying next fallback:`, err.message);
    }
  }
  throw lastErr || new Error('All PixVerse Relax Mode models failed');
}

async function generateImageForJob(job, worker) {
  const { prompt, faceRefUrl, personaId } = job.data;
  const mode = (process.env.IMAGE_PROVIDER_MODE || 'free_test').toLowerCase();

  if (mode === 'pixverse') {
    return generateWithPixverse({ prompt, faceRefUrl, personaId });
  }

  if (mode === 'mock') {
    return callMockEndpoint({ prompt, faceRefUrl, personaId });
  }

  if (mode === 'free_test') {
    if (INTIMATE_TERMS_RE.test(prompt)) {
      return callMockEndpoint({ prompt, faceRefUrl, personaId });
    }

    try {
      const pollinationsUrl = `https://image.pollinations.ai/prompt/${encodeURIComponent(
        prompt
      )}?width=768&height=1024&nologo=true&seed=${encodeURIComponent(job.id || Date.now())}`;

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12000);
      const res = await fetch(pollinationsUrl, {
        method: 'GET',
        signal: controller.signal,
      });
      clearTimeout(timeout);

      if (res.status === 429) {
        const retryAfter = Number(res.headers.get('retry-after') || 10) * 1000;
        await worker.rateLimit(retryAfter);
        throw Worker.RateLimitError();
      }

      if (res.ok) {
        return pollinationsUrl;
      }
    } catch (err) {
      if (err?.name === 'RateLimitError') throw err;
      console.warn('[imageQueue] Pollinations unavailable, falling back to mock-image:', err.message);
    }

    return callMockEndpoint({ prompt, faceRefUrl, personaId });
  }

  // mode === 'production'
  const apiUrl = process.env.UNCENSORED_IMAGE_API_URL;
  const apiKey = process.env.UNCENSORED_IMAGE_API_KEY;
  if (!apiUrl) {
    throw new Error('UNCENSORED_IMAGE_API_URL is not configured for production mode');
  }

  const res = await fetch(apiUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    },
    body: JSON.stringify({
      prompt,
      face_ref_url: faceRefUrl,
      persona_id: personaId,
    }),
  });

  if (res.status === 429) {
    const retryAfter = Number(res.headers.get('retry-after') || 15) * 1000;
    await worker.rateLimit(retryAfter);
    throw Worker.RateLimitError();
  }

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Production image API error ${res.status}: ${body.slice(0, 200)}`);
  }

  const data = await res.json();
  const imageUrl = data.imageUrl || data.image_url || data.url || data.data?.[0]?.url;
  if (!imageUrl) {
    throw new Error('Production image API did not return an image URL');
  }
  return imageUrl;
}

export function createImageWorker() {
  const worker = new Worker(
    IMAGE_QUEUE_NAME,
    async (job) => {
      const { userId, personaId, prompt } = job.data;
      const genResult = await generateImageForJob(job, worker);
      const rawImageUrl = typeof genResult === 'string' ? genResult : genResult?.imageUrl;
      const modelUsed =
        (typeof genResult === 'object' && genResult?.modelUsed) ||
        ((process.env.IMAGE_PROVIDER_MODE || '').toLowerCase() === 'pixverse'
          ? process.env.PIXVERSE_IMAGE_MODEL || 'seedream-4.0'
          : process.env.IMAGE_PROVIDER_MODE || 'free_test');

      let imageUrl = rawImageUrl;
      if (rawImageUrl && !rawImageUrl.startsWith('data:')) {
        try {
          const { rows: msgRows } = await pgPool.query(
            'SELECT id FROM chat_messages WHERE image_job_id = $1 LIMIT 1',
            [String(job.id)]
          );
          const saved = await persistGeneratedImage({
            personaId,
            userId,
            messageId: msgRows[0]?.id || null,
            jobId: String(job.id),
            imageUrl: rawImageUrl,
            prompt,
            model: modelUsed,
          });
          imageUrl = saved.localUrl;
        } catch (err) {
          console.warn('[imageQueue] Could not persist generated image locally:', err.message);
        }
      }

      await pgPool.query(
        `UPDATE chat_messages
         SET image_url = $1
         WHERE image_job_id = $2`,
        [imageUrl, String(job.id)]
      );

      await pubClient.publish(
        `user-events:${userId}`,
        JSON.stringify({
          type: 'image_ready',
          jobId: String(job.id),
          personaId,
          imageUrl,
          prompt,
        })
      );

      return { imageUrl };
    },
    {
      connection: redis,
      concurrency:
        (process.env.IMAGE_PROVIDER_MODE || '').toLowerCase() === 'pixverse'
          ? Math.min(4, Number(process.env.IMAGE_WORKER_CONCURRENCY || 4))
          : 12,
      limiter: {
        max: 15,
        duration: 60000,
      },
    }
  );

  worker.on('failed', async (job, err) => {
    if (!job) return;
    const maxAttempts = job.opts?.attempts || 1;
    const isFinalFailure = job.attemptsMade >= maxAttempts;

    if (isFinalFailure) {
      const { userId, personaId, coinCost, txId } = job.data;
      try {
        if (coinCost > 0) {
          await refundCoins({
            userId,
            amount: coinCost,
            reason: `image_failed_refund:${job.id}`,
            personaId,
            refundTxId: `refund:${txId || job.id}`,
          });
        }
      } catch (refundErr) {
        console.error('[imageQueue] Refund error:', refundErr);
      }

      await pubClient.publish(
        `user-events:${userId}`,
        JSON.stringify({
          type: 'image_failed',
          jobId: String(job.id),
          personaId,
          error: err?.message || 'Image generation failed',
          refunded: coinCost > 0,
        })
      );
    }
  });

  return worker;
}
