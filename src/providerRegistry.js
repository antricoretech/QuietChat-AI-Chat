import OpenAI from 'openai';

const PROVIDER_DEFS = [
  {
    id: 'groq',
    label: 'Groq (qwen/qwen3.8-27b)',
    baseURL: 'https://api.groq.com/openai/v1',
    getKey: () => process.env.GROQ_API_KEY,
    model: 'qwen/qwen3.8-27b',
  },
  {
    id: 'nearai',
    label: 'NEAR AI (Qwen3.8-27B-abliterated)',
    baseURL: 'https://cloud-api.near.ai/v1',
    getKey: () => process.env.NEARAI_API_KEY,
    model: 'Qwen/Qwen3.8-27B-abliterated',
  },
  {
    id: 'nearai-deepseek',
    label: 'NEAR AI (DeepSeek-V4.1-Flash-abliterated)',
    baseURL: 'https://cloud-api.near.ai/v1',
    getKey: () => process.env.NEARAI_API_KEY,
    model: 'deepseek-ai/DeepSeek-V4.1-Flash-1017-abliterated',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter (openrouter/free)',
    baseURL: 'https://openrouter.ai/api/v1',
    getKey: () => process.env.OPENROUTER_API_KEY,
    model: process.env.OPENROUTER_FREE_MODEL || 'openrouter/free',
    defaultHeaders: {
      'HTTP-Referer': process.env.APP_URL || 'http://localhost:3000',
      'X-Title': process.env.APP_NAME || 'QuietChat Local',
    },
  },
  {
    id: 'venice',
    label: 'Venice AI (zai-org-glm-5-2)',
    baseURL: 'https://api.venice.ai/api/v1',
    getKey: () => process.env.VENICE_API_KEY,
    model: 'zai-org-glm-5-2',
  },
  {
    id: 'aimlapi',
    label: 'AI/ML API (alibaba/qwen3.7-max)',
    baseURL: 'https://api.aimlapi.com/v1',
    getKey: () => process.env.AIMLAPI_API_KEY,
    model: 'alibaba/qwen3.7-max',
  },
];

let activeProviderId = null;

function buildClient(def) {
  return new OpenAI({
    baseURL: def.baseURL,
    apiKey: def.getKey(),
    timeout: 10000,
    ...(def.defaultHeaders ? { defaultHeaders: def.defaultHeaders } : {}),
    fetch: globalThis.fetch,
  });
}

export async function checkAllProviders() {
  const checks = await Promise.all(
    PROVIDER_DEFS.map(async (def) => {
      const apiKey = def.getKey();
      if (!apiKey) {
        return {
          id: def.id,
          label: def.label,
          model: def.model,
          ok: false,
          error: 'API key not set',
        };
      }

      try {
        const client = buildClient(def);
        const probe = await client.chat.completions.create({
          model: def.model,
          max_tokens: 32,
          temperature: 0,
          messages: [{ role: 'user', content: 'Say hi in one word.' }],
        });
        const content = probe.choices?.[0]?.message?.content?.trim();
        if (!content) {
          return {
            id: def.id,
            label: def.label,
            model: def.model,
            ok: false,
            error: 'Returned empty content',
          };
        }
        return {
          id: def.id,
          label: def.label,
          model: def.model,
          ok: true,
          error: null,
        };
      } catch (err) {
        return {
          id: def.id,
          label: def.label,
          model: def.model,
          ok: false,
          error: err?.message ? String(err.message).slice(0, 120) : 'Request failed',
        };
      }
    })
  );

  const working = checks.filter((c) => c.ok);
  if (!activeProviderId || !working.some((w) => w.id === activeProviderId)) {
    activeProviderId = working[0]?.id || null;
  }

  return {
    activeProviderId,
    providers: checks,
  };
}

export function setActiveProvider(providerId) {
  const def = PROVIDER_DEFS.find((d) => d.id === providerId);
  if (!def || !def.getKey()) {
    return null;
  }
  activeProviderId = def.id;
  return activeProviderId;
}

export function getProviderConfig(requestedProviderId = null) {
  const targetId = requestedProviderId || activeProviderId;
  const def = PROVIDER_DEFS.find((d) => d.id === targetId && d.getKey());
  if (!def) {
    return null;
  }
  return {
    id: def.id,
    label: def.label,
    model: def.model,
    client: buildClient(def),
  };
}
