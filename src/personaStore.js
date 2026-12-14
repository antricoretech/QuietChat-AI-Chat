import { pgPool, redis } from './clients.js';

const ACTIVE_LIST_KEY = 'personas:active_list';
const PERSONA_TTL_SECONDS = 3600;
let schemaReady = false;

async function ensureSchema() {
  if (schemaReady) return;
  await pgPool.query(`
    ALTER TABLE personas
      ADD COLUMN IF NOT EXISTS bio TEXT NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS gender TEXT NOT NULL DEFAULT 'female',
      ADD COLUMN IF NOT EXISTS greeting TEXT NOT NULL DEFAULT ''
  `);
  schemaReady = true;
}

function personaCacheKey(id) {
  return `persona:${id}`;
}

export async function getPersonaById(id) {
  await ensureSchema();
  const cacheKey = personaCacheKey(id);
  const cached = await redis.get(cacheKey);
  if (cached) {
    return JSON.parse(cached);
  }

  const { rows } = await pgPool.query(
    'SELECT * FROM personas WHERE id = $1 AND is_active = TRUE LIMIT 1',
    [id]
  );

  if (rows.length === 0) {
    return null;
  }

  const persona = rows[0];
  await redis.set(cacheKey, JSON.stringify(persona), 'EX', PERSONA_TTL_SECONDS);
  return persona;
}

export async function listActivePersonas() {
  await ensureSchema();
  const cached = await redis.get(ACTIVE_LIST_KEY);
  if (cached) {
    return JSON.parse(cached);
  }

  const { rows } = await pgPool.query(
    'SELECT * FROM personas WHERE is_active = TRUE ORDER BY sort_order ASC, created_at ASC'
  );

  await redis.set(ACTIVE_LIST_KEY, JSON.stringify(rows), 'EX', PERSONA_TTL_SECONDS);
  return rows;
}

export async function listAllPersonas() {
  await ensureSchema();
  const { rows } = await pgPool.query(
    'SELECT * FROM personas ORDER BY sort_order ASC, created_at ASC'
  );
  return rows;
}

export async function deletePersona(id) {
  await ensureSchema();
  const { rowCount } = await pgPool.query('DELETE FROM personas WHERE id = $1', [id]);
  await redis.del(personaCacheKey(id), ACTIVE_LIST_KEY);
  return rowCount > 0;
}

export async function upsertPersona(persona) {
  await ensureSchema();
  const {
    id,
    name,
    age,
    language_style,
    personality_tags,
    coins_per_msg = 2,
    coins_per_image = 15,
    avatar_url,
    face_ref_url,
    visual_dna,
    bio = '',
    gender = 'female',
    greeting = '',
    system_prompt,
    starter_gallery = [],
    is_online = true,
    is_active = true,
    sort_order = 100,
  } = persona;

  const { rows } = await pgPool.query(
    `INSERT INTO personas (
      id, name, age, language_style, personality_tags,
      coins_per_msg, coins_per_image, avatar_url, face_ref_url,
      visual_dna, bio, gender, greeting, system_prompt, starter_gallery,
      is_online, is_active, sort_order, updated_at
    ) VALUES (
      $1, $2, $3, $4, $5,
      $6, $7, $8, $9,
      $10, $11, $12, $13, $14, $15::jsonb,
      $16, $17, $18, NOW()
    )
    ON CONFLICT (id) DO UPDATE SET
      name = EXCLUDED.name,
      age = EXCLUDED.age,
      language_style = EXCLUDED.language_style,
      personality_tags = EXCLUDED.personality_tags,
      coins_per_msg = EXCLUDED.coins_per_msg,
      coins_per_image = EXCLUDED.coins_per_image,
      avatar_url = EXCLUDED.avatar_url,
      face_ref_url = EXCLUDED.face_ref_url,
      visual_dna = EXCLUDED.visual_dna,
      bio = EXCLUDED.bio,
      gender = EXCLUDED.gender,
      greeting = EXCLUDED.greeting,
      system_prompt = EXCLUDED.system_prompt,
      starter_gallery = EXCLUDED.starter_gallery,
      is_online = EXCLUDED.is_online,
      is_active = EXCLUDED.is_active,
      sort_order = EXCLUDED.sort_order,
      updated_at = NOW()
    RETURNING *`,
    [
      id,
      name,
      age,
      language_style,
      personality_tags,
      coins_per_msg,
      coins_per_image,
      avatar_url,
      face_ref_url,
      visual_dna,
      bio,
      gender,
      greeting,
      system_prompt,
      JSON.stringify(starter_gallery),
      is_online,
      is_active,
      sort_order,
    ]
  );

  await redis.del(personaCacheKey(id), ACTIVE_LIST_KEY);
  return rows[0];
}
