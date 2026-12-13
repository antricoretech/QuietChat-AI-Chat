import 'dotenv/config';
import Redis from 'ioredis';
import pg from 'pg';
import OpenAI from 'openai';

const REDIS_URL = process.env.REDIS_URL || 'redis://127.0.0.1:6379';
const DATABASE_URL =
  process.env.DATABASE_URL || 'postgresql://appuser:localpass@127.0.0.1:5432/quietchat_db';

export const redis = new Redis(REDIS_URL, {
  maxRetriesPerRequest: null,
  enableReadyCheck: false,
});

export const pubClient = redis.duplicate();
export const subClient = redis.duplicate();

export const pgPool = new pg.Pool({
  connectionString: DATABASE_URL,
  max: 10,
});

const defaultHeaders = {
  'HTTP-Referer': process.env.APP_URL || 'http://localhost:3000',
  'X-Title': process.env.APP_NAME || 'QuietChat Local',
};

// Primary client configured via .env (works with Groq, NEAR AI Cloud, OpenRouter, Venice, AI/ML API, or local Ollama)
export const llm = new OpenAI({
  baseURL: process.env.UNCENSORED_LLM_BASE_URL || 'https://api.groq.com/openai/v1',
  apiKey:
    process.env.UNCENSORED_LLM_API_KEY ||
    process.env.GROQ_API_KEY ||
    process.env.NEARAI_API_KEY ||
    process.env.OPENROUTER_API_KEY ||
    'ollama',
  defaultHeaders,
  fetch: globalThis.fetch,
});

export const groqLlm = new OpenAI({
  baseURL: 'https://api.groq.com/openai/v1',
  apiKey: process.env.GROQ_API_KEY || process.env.UNCENSORED_LLM_API_KEY,
  fetch: globalThis.fetch,
});

export const nearAiLlm = new OpenAI({
  baseURL: 'https://cloud-api.near.ai/v1',
  apiKey: process.env.NEARAI_API_KEY || process.env.UNCENSORED_LLM_API_KEY,
  fetch: globalThis.fetch,
});

// Optional dedicated OpenRouter client for free-tier local testing
export const openrouterLlm = process.env.OPENROUTER_API_KEY
  ? new OpenAI({
      baseURL: 'https://openrouter.ai/api/v1',
      apiKey: process.env.OPENROUTER_API_KEY,
      defaultHeaders,
      fetch: globalThis.fetch,
    })
  : null;

export const veniceLlm = new OpenAI({
  baseURL: 'https://api.venice.ai/api/v1',
  apiKey: process.env.VENICE_API_KEY,
  fetch: globalThis.fetch,
});

export const aimlLlm = new OpenAI({
  baseURL: 'https://api.aimlapi.com/v1',
  apiKey: process.env.AIMLAPI_API_KEY,
  fetch: globalThis.fetch,
});

export const CHAT_MODEL =
  process.env.UNCENSORED_LLM_MODEL ||
  process.env.OPENROUTER_FREE_MODEL ||
  'openrouter/free';

export const JSON_MODEL =
  process.env.UNCENSORED_JSON_MODEL ||
  CHAT_MODEL;
