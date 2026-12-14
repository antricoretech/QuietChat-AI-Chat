import { redis, pgPool } from './clients.js';

const OFFLINE_SET_KEY = 'presence:offline';
const PRESENCE_INIT_KEY = 'presence:initialized';
const ROTATE_INTERVAL_MS = Number(process.env.PRESENCE_ROTATE_MS || 180_000); // 3 minutes
const OFFLINE_RATIO = 0.3; // ~30% offline at any given time

let rotateTimer = null;

async function getActiveIds() {
  const { rows } = await pgPool.query(
    'SELECT id FROM personas WHERE is_active = TRUE ORDER BY sort_order ASC'
  );
  return rows.map((r) => r.id);
}

/**
 * Initialize random online/offline presence in Redis and start periodic rotation.
 */
export async function initPresence() {
  const alreadyInit = await redis.get(PRESENCE_INIT_KEY);
  const ids = await getActiveIds();

  if (!alreadyInit && ids.length > 0) {
    const shuffled = [...ids].sort(() => Math.random() - 0.5);
    const offlineCount = Math.max(1, Math.round(ids.length * OFFLINE_RATIO));
    const offlineIds = shuffled.slice(0, offlineCount);

    await redis.del(OFFLINE_SET_KEY);
    if (offlineIds.length > 0) {
      await redis.sadd(OFFLINE_SET_KEY, ...offlineIds);
    }
    await redis.set(PRESENCE_INIT_KEY, '1', 'EX', 3600);
    console.log(
      `[presence] Initialized ${ids.length - offlineIds.length} online, ${offlineIds.length} offline`
    );
  }

  if (!rotateTimer) {
    rotateTimer = setInterval(() => {
      rotateRandomPresence().catch((err) =>
        console.warn('[presence] Rotation warning:', err.message)
      );
    }, ROTATE_INTERVAL_MS);
  }
}

export function stopPresence() {
  if (rotateTimer) {
    clearInterval(rotateTimer);
    rotateTimer = null;
  }
}

/**
 * Flip 1-2 random personas between online and offline to keep presence organic.
 */
export async function rotateRandomPresence() {
  const ids = await getActiveIds();
  if (ids.length < 2) return;

  const offlineSet = new Set(await redis.smembers(OFFLINE_SET_KEY));
  const targetOfflineCount = Math.max(1, Math.round(ids.length * OFFLINE_RATIO));

  const pick = ids[Math.floor(Math.random() * ids.length)];
  if (offlineSet.has(pick) && offlineSet.size >= targetOfflineCount) {
    await redis.srem(OFFLINE_SET_KEY, pick);
  } else if (!offlineSet.has(pick) && offlineSet.size <= targetOfflineCount + 2) {
    await redis.sadd(OFFLINE_SET_KEY, pick);
  }
}

export async function isPersonaOnline(personaId) {
  const isOffline = await redis.sismember(OFFLINE_SET_KEY, personaId);
  return isOffline === 0;
}

export async function bringPersonaOnline(personaId) {
  await redis.srem(OFFLINE_SET_KEY, personaId);
}

export async function applyPresence(personas) {
  if (!Array.isArray(personas) || personas.length === 0) return personas;
  const offlineIds = new Set(await redis.smembers(OFFLINE_SET_KEY));
  return personas.map((p) => ({
    ...p,
    is_online: !offlineIds.has(p.id),
  }));
}
