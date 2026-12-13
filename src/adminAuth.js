import crypto from 'node:crypto';
import { pgPool, redis } from './clients.js';

const SESSION_PREFIX = 'admin:session:';
const SESSION_TTL_SECONDS = 86400; // 24 hours
export const ADMIN_COOKIE_NAME = 'qc_admin_session';

let adminSchemaReady = false;

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password, storedHash) {
  const [salt, expectedHex] = String(storedHash || '').split(':');
  if (!salt || !expectedHex) return false;
  const derived = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export async function ensureAdminBootstrap() {
  if (adminSchemaReady) return;

  await pgPool.query(`
    CREATE TABLE IF NOT EXISTS admin_users (
      id SERIAL PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'admin',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  const { rows } = await pgPool.query('SELECT COUNT(*)::int AS count FROM admin_users');
  if (rows[0].count === 0) {
    const email = (process.env.ADMIN_EMAIL || 'admin@quietchat.local').trim().toLowerCase();
    const password = process.env.ADMIN_PASSWORD || process.env.ADMIN_API_KEY || '1234';
    await pgPool.query(
      'INSERT INTO admin_users (email, password_hash, role) VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING',
      [email, hashPassword(password), 'admin']
    );
    console.log(`[adminAuth] Bootstrapped default admin account: ${email}`);
  }

  adminSchemaReady = true;
}

export async function authenticateAdmin(email, password) {
  await ensureAdminBootstrap();
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !password) return null;

  const { rows } = await pgPool.query(
    'SELECT id, email, password_hash, role FROM admin_users WHERE email = $1 LIMIT 1',
    [cleanEmail]
  );
  const user = rows[0];
  if (!user) return null;
  if (!verifyPassword(password, user.password_hash)) return null;

  const token = crypto.randomBytes(32).toString('hex');
  const session = { id: user.id, email: user.email, role: user.role };
  await redis.set(`${SESSION_PREFIX}${token}`, JSON.stringify(session), 'EX', SESSION_TTL_SECONDS);

  return { token, admin: session, maxAgeSeconds: SESSION_TTL_SECONDS };
}

export function extractAdminToken(req) {
  const auth = req.headers.authorization;
  if (auth && auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  const cookieHeader = req.headers.cookie || '';
  for (const part of cookieHeader.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === ADMIN_COOKIE_NAME) {
      return decodeURIComponent(rest.join('='));
    }
  }
  return null;
}

export async function getAdminFromRequest(req) {
  const token = extractAdminToken(req);
  if (!token) return null;
  const raw = await redis.get(`${SESSION_PREFIX}${token}`);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export async function revokeAdminSession(req) {
  const token = extractAdminToken(req);
  if (token) {
    await redis.del(`${SESSION_PREFIX}${token}`);
  }
}
