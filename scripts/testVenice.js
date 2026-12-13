import 'dotenv/config';
import { veniceLlm, redis, pubClient, subClient, pgPool } from '../src/clients.js';

async function main() {
  try {
    const completion = await veniceLlm.chat.completions.create({
      model: 'zai-org-glm-5-2',
      messages: [{ role: 'user', content: 'Say hello in one short sentence.' }],
      max_tokens: 32,
    });
    console.log('Venice AI response:', JSON.stringify(completion.choices[0]?.message, null, 2));
  } finally {
    await Promise.all([redis.quit(), pubClient.quit(), subClient.quit(), pgPool.end()]);
  }
}

main().catch((err) => {
  console.error('Venice AI error:', err?.message || err);
  process.exit(1);
});
