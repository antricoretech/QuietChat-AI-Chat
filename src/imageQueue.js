import { Queue, Worker } from 'bullmq';
import { redis, pubClient, pgPool } from './clients.js';
import { refundCoins } from './coinWallet.js';

export const IMAGE_QUEUE_NAME = 'image-gen';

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

async function generateImageForJob(job, worker) {
  const { prompt, faceRefUrl, personaId } = job.data;
  const mode = (process.env.IMAGE_PROVIDER_MODE || 'free_test').toLowerCase();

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
      const imageUrl = await generateImageForJob(job, worker);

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
      concurrency: 12,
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
