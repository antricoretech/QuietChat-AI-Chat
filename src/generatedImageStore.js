import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { pgPool } from './clients.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '../public');

let tableReady = false;

export async function ensureGeneratedImagesTable() {
  if (tableReady) return;
  await pgPool.query(`
    CREATE TABLE IF NOT EXISTS persona_generated_images (
      id BIGSERIAL PRIMARY KEY,
      persona_id TEXT NOT NULL,
      persona_name TEXT,
      user_id TEXT,
      message_id BIGINT,
      job_id TEXT UNIQUE,
      local_url TEXT NOT NULL,
      source_url TEXT,
      model TEXT,
      prompt TEXT,
      meta_tags TEXT[] NOT NULL DEFAULT '{}',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_pgi_persona_id ON persona_generated_images (persona_id);
    CREATE INDEX IF NOT EXISTS idx_pgi_meta_tags ON persona_generated_images USING GIN (meta_tags);
  `);
  tableReady = true;
}

const META_TAG_PATTERNS = [
  // Outfits
  'lingerie', 'bikini', 'bra', 'panty', 'panties', 'babydoll', 'baby doll', 'saree', 'kurta',
  'dress', 'one-piece', 'one piece', 'swimsuit', 'sweater', 'jacket', 'camisole', 'top', 'hoodie',
  // Colors
  'black', 'white', 'red', 'blue', 'pink', 'green', 'yellow', 'emerald', 'pastel', 'mustard', 'gold',
  // Locations / settings
  'bedroom', 'bed', 'beach', 'cafe', 'coffee', 'balcony', 'rooftop', 'studio', 'gym', 'rain',
  'rainy', 'night', 'sunset', 'garden', 'apartment', 'marine drive', 'terrace', 'hotel',
  // Pose / mood / style
  'selfie', 'candid', 'smile', 'smirk', 'lying', 'laying', 'sitting', 'standing', 'close-up',
  'portrait', 'intimate', 'romantic', 'playful', 'hot', 'spicy', 'transparent', 'lace', 'silk',
];

export function extractImageMetaTags(prompt, extraTags = []) {
  const text = String(prompt || '').toLowerCase();
  const tags = new Set();

  for (const raw of extraTags) {
    const clean = String(raw || '').trim().toLowerCase();
    if (clean) tags.add(clean);
  }

  for (const kw of META_TAG_PATTERNS) {
    const re = new RegExp(`\\b${kw.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')}\\b`, 'i');
    if (re.test(text)) {
      tags.add(kw.replace(/\s+/g, '-'));
    }
  }

  if (tags.size === 0) {
    tags.add('chat-generated');
  }
  return [...tags];
}

export function resolvePersonaSlug(persona, fallbackPersonaId = 'unknown') {
  const avatar = String(persona?.avatar_url || '');
  const match = avatar.match(/\/uploads\/personas\/([^/]+)\//i);
  if (match?.[1]) return match[1];

  const base = String(persona?.name || fallbackPersonaId)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return base || String(fallbackPersonaId);
}

function extFromContentType(contentType, url) {
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('png')) return 'png';
  if (ct.includes('webp')) return 'webp';
  if (ct.includes('svg')) return 'svg';
  if (/\.png(\?|$)/i.test(url)) return 'png';
  if (/\.webp(\?|$)/i.test(url)) return 'webp';
  return 'jpg';
}

export async function persistGeneratedImage({
  personaId,
  userId = null,
  messageId = null,
  jobId = null,
  imageUrl,
  prompt = '',
  model = null,
}) {
  await ensureGeneratedImagesTable();

  const url = String(imageUrl || '').trim();
  if (!url) throw new Error('persistGeneratedImage requires imageUrl');

  const { rows: pRows } = await pgPool.query(
    'SELECT id, name, avatar_url, personality_tags FROM personas WHERE id = $1 LIMIT 1',
    [personaId]
  );
  const persona = pRows[0] || null;
  const slug = resolvePersonaSlug(persona, personaId);
  const personaName = persona?.name || slug;
  const safeJobId = String(jobId || crypto.randomUUID().slice(0, 8)).replace(/[^a-zA-Z0-9_-]/g, '');

  let localUrl = url;
  if (/^https?:\/\//i.test(url)) {
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`Failed to download generated image (${res.status}): ${url}`);
    }
    const contentType = res.headers.get('content-type') || 'image/jpeg';
    const ext = extFromContentType(contentType, url);
    const buffer = Buffer.from(await res.arrayBuffer());

    const genDir = path.join(PUBLIC_DIR, 'uploads', 'personas', slug, 'generated');
    fs.mkdirSync(genDir, { recursive: true });

    const filename = `${slug}-chat-${safeJobId}.${ext}`;
    fs.writeFileSync(path.join(genDir, filename), buffer);
    localUrl = `/uploads/personas/${slug}/generated/${filename}`;
  }

  const metaTags = extractImageMetaTags(prompt, [slug]);

  await pgPool.query(
    `INSERT INTO persona_generated_images (
       persona_id, persona_name, user_id, message_id, job_id,
       local_url, source_url, model, prompt, meta_tags
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (job_id) DO UPDATE SET
       local_url = EXCLUDED.local_url,
       source_url = EXCLUDED.source_url,
       prompt = COALESCE(NULLIF(EXCLUDED.prompt, ''), persona_generated_images.prompt),
       meta_tags = EXCLUDED.meta_tags`,
    [
      personaId,
      personaName,
      userId,
      messageId,
      safeJobId,
      localUrl,
      /^https?:\/\//i.test(url) ? url : null,
      model,
      prompt,
      metaTags,
    ]
  );

  return { localUrl, metaTags, slug };
}
