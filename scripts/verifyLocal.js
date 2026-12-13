import 'dotenv/config';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { redis, pubClient, subClient, pgPool } from '../src/clients.js';
import { listActivePersonas } from '../src/personaStore.js';
import { getOrCreateWallet } from '../src/coinWallet.js';

async function waitForHealth(baseUrl, timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/health`);
      if (res.ok) return await res.json();
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('Server did not become healthy in time');
}

async function run() {
  console.log('1. Checking Redis & Postgres...');
  const pong = await redis.ping();
  assert.equal(pong, 'PONG', 'Redis ping failed');

  const { rows: tables } = await pgPool.query(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public'`
  );
  const tableNames = new Set(tables.map((t) => t.tablename));
  for (const required of [
    'personas',
    'relationship_memories',
    'user_wallets',
    'coin_transactions',
    'chat_messages',
  ]) {
    assert.ok(tableNames.has(required), `Missing Postgres table: ${required}`);
  }
  console.log('   Redis + 5 Postgres tables verified.');

  console.log('2. Checking 18 seeded personas...');
  const personas = await listActivePersonas();
  assert.ok(personas.length >= 18, `Expected >= 18 personas, got ${personas.length}`);
  console.log(`   Found ${personas.length} active personas.`);

  console.log('3. Checking wallet creation...');
  const testUser = `verify-${Date.now()}`;
  const wallet = await getOrCreateWallet(testUser, 100);
  assert.equal(wallet.coin_balance, 100, 'Initial wallet balance should be 100');
  console.log(`   Wallet verified for ${testUser} (balance=${wallet.coin_balance}).`);

  console.log('4. Starting temporary API server & Worker for SSE + Queue verification...');
  const serverProc = spawn('node', ['src/server.js'], { stdio: 'pipe' });
  const workerProc = spawn('node', ['src/worker.js'], { stdio: 'pipe' });

  try {
    const baseUrl = `http://127.0.0.1:${process.env.PORT || 3000}`;
    const health = await waitForHealth(baseUrl);
    assert.equal(health.ok, true, 'Health check failed');

    // Subscribe to SSE events for testUser
    const eventsAbort = new AbortController();
    const eventsRes = await fetch(`${baseUrl}/api/events/${testUser}`, {
      signal: eventsAbort.signal,
    });
    assert.ok(
      eventsRes.headers.get('content-type')?.includes('text/event-stream'),
      'SSE /api/events did not return text/event-stream'
    );

    const imageReadyPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for image_ready')), 20000);
      (async () => {
        const reader = eventsRes.body.getReader();
        const dec = new TextDecoder();
        let buf = '';
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          if (buf.includes('event: image_ready')) {
            clearTimeout(timer);
            resolve(buf);
            break;
          }
        }
      })().catch((err) => {
        if (err.name !== 'AbortError') reject(err);
      });
    });

    // Trigger chat stream with a photo request that bypasses starter gallery
    const chatRes = await fetch(`${baseUrl}/api/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userId: testUser,
        personaId: 'nirali',
        message: 'send me a candid selfie at Marine Drive sunset',
      }),
    });
    assert.ok(
      chatRes.headers.get('content-type')?.includes('text/event-stream'),
      'SSE /api/chat/stream did not return text/event-stream'
    );
    const chatBody = await chatRes.text();
    assert.ok(chatBody.includes('event: image_queued'), 'Expected image_queued event in chat stream');

    await imageReadyPromise;
    eventsAbort.abort();
    console.log('   SSE streaming + BullMQ mock image queue completion verified!');
  } finally {
    serverProc.kill('SIGTERM');
    workerProc.kill('SIGTERM');
    await Promise.all([redis.quit(), pubClient.quit(), subClient.quit(), pgPool.end()]);
  }

  console.log('\nALL LOCAL VERIFICATION CHECKS PASSED!');
}

run().catch((err) => {
  console.error('\nVerification failed:', err);
  process.exit(1);
});
