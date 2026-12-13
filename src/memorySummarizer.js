import { pgPool, redis, llm } from './clients.js';

const MEMORY_TTL_SECONDS = 86400;

function memoryKey(userId, personaId) {
  return `memory:${userId}:${personaId}`;
}

export async function loadMemory(userId, personaId) {
  const key = memoryKey(userId, personaId);
  const cached = await redis.get(key);
  if (cached) {
    return JSON.parse(cached);
  }

  const { rows } = await pgPool.query(
    `SELECT user_id, persona_id, memory_summary, total_messages, last_summarized_at_count
     FROM relationship_memories
     WHERE user_id = $1 AND persona_id = $2`,
    [userId, personaId]
  );

  const memory = rows[0] || {
    user_id: userId,
    persona_id: personaId,
    memory_summary: '',
    total_messages: 0,
    last_summarized_at_count: 0,
  };

  await redis.set(key, JSON.stringify(memory), 'EX', MEMORY_TTL_SECONDS);
  return memory;
}

export async function maybeSummarizeMemory(userId, personaId) {
  const { rows } = await pgPool.query(
    `INSERT INTO relationship_memories (user_id, persona_id, total_messages)
     VALUES ($1, $2, 1)
     ON CONFLICT (user_id, persona_id) DO UPDATE SET
       total_messages = relationship_memories.total_messages + 1,
       updated_at = NOW()
     RETURNING *`,
    [userId, personaId]
  );

  const mem = rows[0];
  await redis.set(memoryKey(userId, personaId), JSON.stringify(mem), 'EX', MEMORY_TTL_SECONDS);

  if (mem.total_messages - mem.last_summarized_at_count < 12) {
    return mem;
  }

  const { rows: recentRows } = await pgPool.query(
    `SELECT role, content
     FROM chat_messages
     WHERE user_id = $1 AND persona_id = $2
     ORDER BY id DESC
     LIMIT 16`,
    [userId, personaId]
  );

  const transcript = recentRows
    .reverse()
    .map((m) => `${m.role === 'user' ? 'User' : 'Persona'}: ${m.content}`)
    .join('\n');

  const model = process.env.UNCENSORED_JSON_MODEL || process.env.UNCENSORED_LLM_MODEL || 'Qwen/Qwen4-35B-A3B';

  try {
    const completion = await llm.chat.completions.create({
      model,
      temperature: 0.3,
      max_tokens: 240,
      messages: [
        {
          role: 'system',
          content:
            'Summarize the ongoing relationship, user preferences, inside jokes, and key facts into a concise <=140-word bulleted memory block. Output only bullet points.',
        },
        {
          role: 'user',
          content: `Existing memory:\n${mem.memory_summary || '(none)'}\n\nRecent exchange:\n${transcript}`,
        },
      ],
    });

    const summary = completion.choices?.[0]?.message?.content?.trim();
    if (!summary) return mem;

    const { rows: updated } = await pgPool.query(
      `UPDATE relationship_memories
       SET memory_summary = $3,
           last_summarized_at_count = total_messages,
           updated_at = NOW()
       WHERE user_id = $1 AND persona_id = $2
       RETURNING *`,
      [userId, personaId, summary]
    );

    const updatedMem = updated[0];
    await redis.set(memoryKey(userId, personaId), JSON.stringify(updatedMem), 'EX', MEMORY_TTL_SECONDS);
    return updatedMem;
  } catch (err) {
    console.warn('[memorySummarizer] Skipping LLM summarization:', err.message);
    return mem;
  }
}
