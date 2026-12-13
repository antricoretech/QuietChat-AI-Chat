import 'dotenv/config';
import { createImageWorker } from './imageQueue.js';
import { redis, pubClient, pgPool } from './clients.js';

const worker = createImageWorker();

console.log('[worker] QuietChat BullMQ image-gen worker started (concurrency=12, limiter=15/min)');

worker.on('completed', (job) => {
  console.log(`[worker] Job ${job.id} completed for user=${job.data.userId}`);
});

worker.on('error', (err) => {
  console.error('[worker] Worker error:', err);
});

async function shutdown(signal) {
  console.log(`[worker] Received ${signal}, shutting down gracefully...`);
  try {
    await worker.close();
    await pubClient.quit();
    await redis.quit();
    await pgPool.end();
  } catch (err) {
    console.error('[worker] Shutdown error:', err);
  }
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
