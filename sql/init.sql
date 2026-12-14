-- QuietChat PostgreSQL Schema (idempotent)

CREATE TABLE IF NOT EXISTS personas (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  age INTEGER NOT NULL CHECK (age >= 18),
  language_style TEXT NOT NULL CHECK (language_style IN ('Hinglish', 'English')),
  personality_tags TEXT[] NOT NULL,
  coins_per_msg INTEGER NOT NULL DEFAULT 2,
  coins_per_image INTEGER NOT NULL DEFAULT 15,
  avatar_url TEXT NOT NULL,
  face_ref_url TEXT NOT NULL,
  visual_dna TEXT NOT NULL,
  bio TEXT NOT NULL DEFAULT '',
  gender TEXT NOT NULL DEFAULT 'female',
  greeting TEXT NOT NULL DEFAULT '',
  system_prompt TEXT NOT NULL,
  starter_gallery JSONB NOT NULL DEFAULT '[]',
  is_online BOOLEAN NOT NULL DEFAULT TRUE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INTEGER NOT NULL DEFAULT 100,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS relationship_memories (
  user_id TEXT NOT NULL,
  persona_id TEXT NOT NULL,
  memory_summary TEXT NOT NULL DEFAULT '',
  total_messages INTEGER NOT NULL DEFAULT 0,
  last_summarized_at_count INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, persona_id)
);

CREATE TABLE IF NOT EXISTS user_wallets (
  user_id TEXT PRIMARY KEY,
  coin_balance INTEGER NOT NULL DEFAULT 100 CHECK (coin_balance >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS coin_transactions (
  tx_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES user_wallets(user_id),
  delta INTEGER NOT NULL,
  reason TEXT NOT NULL,
  persona_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id SERIAL PRIMARY KEY,
  user_id TEXT NOT NULL,
  persona_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  image_url TEXT,
  image_job_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chat_messages_user_persona
  ON chat_messages (user_id, persona_id, id DESC);

CREATE INDEX IF NOT EXISTS idx_coin_transactions_user
  ON coin_transactions (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS admin_users (
  id SERIAL PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'admin',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
