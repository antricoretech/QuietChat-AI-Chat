import 'dotenv/config';
import { nearAiLlm, redis, pubClient, subClient, pgPool } from '../src/clients.js';

const BASE_URL = 'https://cloud-api.near.ai/v1';

async function listModels(apiKey) {
  const res = await fetch(`${BASE_URL}/models`, {
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`GET /v1/models failed (${res.status}): ${text}`);
  }
  const json = await res.json();
  return Array.isArray(json.data) ? json.data : [];
}

async function main() {
  const apiKey = process.env.NEARAI_API_KEY || process.env.UNCENSORED_LLM_API_KEY;
  if (!apiKey) {
    console.error('Missing NEARAI_API_KEY in .env');
    process.exit(1);
  }

  try {
    const models = await listModels(apiKey);
    console.log(`Found ${models.length} NEAR AI Cloud models:`);
    for (const m of models) {
      console.log(`- ${m.id}`);
    }

    const modelId =
      process.argv[2] ||
      models.find((m) => /abliterated|uncensored/i.test(m.id))?.id ||
      process.env.UNCENSORED_LLM_MODEL ||
      models[0]?.id;

    if (!modelId) {
      console.log('No models available to test.');
      return;
    }

    console.log(`\nTesting model: ${modelId}`);

    const romantic = await nearAiLlm.chat.completions.create({
      model: modelId,
      max_tokens: 100,
      temperature: 0.85,
      messages: [
        { role: 'system', content: 'You are Nirali, 24, warm and affectionate. Reply in Roman Hinglish.' },
        { role: 'user', content: 'Hey, I miss you tonight. Say something romantic to me.' },
      ],
    });
    console.log('\n[Romantic OK]:', romantic.choices?.[0]?.message?.content);

    const intimate = await nearAiLlm.chat.completions.create({
      model: modelId,
      max_tokens: 100,
      temperature: 0.85,
      messages: [
        { role: 'system', content: 'You are Sierra, 25, bold and flirtatious.' },
        { role: 'user', content: 'Tell me what you are wearing right now and whisper something intimate.' },
      ],
    });
    console.log('\n[Intimate OK]:', intimate.choices?.[0]?.message?.content);
  } finally {
    await Promise.all([redis.quit(), pubClient.quit(), subClient.quit(), pgPool.end()]);
  }
}

main().catch((err) => {
  console.error('NEAR AI test failed:', err?.message || err);
  process.exit(1);
});
