import 'dotenv/config';
import { groqLlm, redis, pubClient, subClient, pgPool } from '../src/clients.js';

const BASE_URL = 'https://api.groq.com/openai/v1';

async function main() {
  const apiKey = process.env.GROQ_API_KEY || process.env.UNCENSORED_LLM_API_KEY;
  if (!apiKey) {
    console.error('Missing GROQ_API_KEY in .env');
    process.exit(1);
  }

  try {
    const res = await fetch(`${BASE_URL}/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!res.ok) {
      throw new Error(`GET /models failed (${res.status}): ${await res.text()}`);
    }
    const { data = [] } = await res.json();
    console.log(`Found ${data.length} Groq models:`);
    for (const m of data) {
      console.log(`- ${m.id}`);
    }

    const modelId = process.argv[2] || process.env.UNCENSORED_LLM_MODEL || 'llama-3.3-70b-versatile';
    console.log(`\nTesting Groq model: ${modelId}`);

    const romantic = await groqLlm.chat.completions.create({
      model: modelId,
      max_tokens: 100,
      temperature: 0.85,
      messages: [
        { role: 'system', content: 'You are Nirali, 24, warm and affectionate. Reply in Roman Hinglish.' },
        { role: 'user', content: 'Hey, I miss you tonight. Say something romantic to me.' },
      ],
    });
    console.log('\n[Romantic OK]:', romantic.choices?.[0]?.message?.content);
  } finally {
    await Promise.all([redis.quit(), pubClient.quit(), subClient.quit(), pgPool.end()]);
  }
}

main().catch((err) => {
  console.error('Groq test failed:', err?.message || err);
  process.exit(1);
});
