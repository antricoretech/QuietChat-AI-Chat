import 'dotenv/config';
import OpenAI from 'openai';

const MODELS_URL = 'https://openrouter.ai/api/v1/models';
const BASE_URL = 'https://openrouter.ai/api/v1';

function isZeroCost(val) {
  return val === '0' || val === 0 || Number(val) === 0;
}

/**
 * Fetches OpenRouter models and filters for $0 text models,
 * optionally requiring specific entries in `supported_parameters`
 * (e.g. ["tools"], ["structured_outputs"], or ["response_format"]).
 */
async function fetchFreeModels({ requiredParams = [] } = {}) {
  const url = new URL(MODELS_URL);
  if (requiredParams.length > 0) {
    url.searchParams.set('supported_parameters', requiredParams.join(','));
  }

  const res = await fetch(url, {
    headers: {
      Accept: 'application/json',
      ...(process.env.OPENROUTER_API_KEY
        ? { Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}` }
        : {}),
    },
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Failed to fetch models (${res.status}): ${text}`);
  }

  const json = await res.json();
  const allModels = Array.isArray(json.data) ? json.data : [];

  return allModels.filter((m) => {
    const promptPrice = m?.pricing?.prompt;
    const completionPrice = m?.pricing?.completion;
    const outputsText = Array.isArray(m?.architecture?.output_modalities)
      ? m.architecture.output_modalities.includes('text')
      : true;
    const supported = Array.isArray(m?.supported_parameters)
      ? m.supported_parameters
      : [];

    const hasRequiredParams = requiredParams.every((p) => supported.includes(p));

    return (
      outputsText &&
      isZeroCost(promptPrice) &&
      isZeroCost(completionPrice) &&
      hasRequiredParams
    );
  });
}

function summarizeCapabilities(model) {
  const params = new Set(model?.supported_parameters || []);
  const caps = [];
  if (params.has('tools')) caps.push('tools');
  if (params.has('structured_outputs')) caps.push('json_schema');
  if (params.has('response_format')) caps.push('json_object');
  return caps.length > 0 ? caps.join(', ') : 'plain-text';
}

async function runStreamingAndJsonTests(chatModelId, structuredModelId) {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    console.log('\nSkipping live API tests: set OPENROUTER_API_KEY in .env first.');
    return;
  }

  const client = new OpenAI({
    baseURL: BASE_URL,
    apiKey,
    defaultHeaders: {
      'HTTP-Referer': process.env.APP_URL || 'http://localhost:3000',
      'X-Title': process.env.APP_NAME || 'QuietChat Local Test',
    },
  });

  // 1. Test SSE chat streaming
  console.log(`\n1) Testing chat streaming with: ${chatModelId}\n---`);
  const stream = await client.chat.completions.create({
    model: chatModelId,
    stream: true,
    max_tokens: 120,
    temperature: 0.85,
    messages: [
      { role: 'system', content: 'Reply in short, casual Hinglish like a friend texting.' },
      { role: 'user', content: 'Hey, kya chal raha hai aaj?' },
    ],
  });

  for await (const chunk of stream) {
    const delta = chunk?.choices?.[0]?.delta?.content || '';
    if (delta) process.stdout.write(delta);
  }
  console.log('\n---');

  // 2. Test structured JSON extraction if a free structured-output model was found
  if (!structuredModelId) {
    console.log('\n2) No free model matched structured_outputs/response_format filter; skipping JSON test.');
    return;
  }

  console.log(`\n2) Testing structured JSON extraction with: ${structuredModelId}`);
  const jsonRes = await client.chat.completions.create({
    model: structuredModelId,
    max_tokens: 150,
    temperature: 0.2,
    response_format: {
      type: 'json_schema',
      json_schema: {
        name: 'image_intent',
        strict: true,
        schema: {
          type: 'object',
          properties: {
            wants_image: { type: 'boolean' },
            outfit: { type: 'string' },
            setting: { type: 'string' },
          },
          required: ['wants_image', 'outfit', 'setting'],
          additionalProperties: false,
        },
      },
    },
    provider: { require_parameters: true },
    messages: [
      { role: 'system', content: 'Extract whether the user wants a photo of the persona.' },
      { role: 'user', content: 'Send me a selfie of you in a yellow sundress at a cafe' },
    ],
  });

  console.log('Structured JSON output:', jsonRes.choices?.[0]?.message?.content);
}

async function main() {
  const cliModel = process.argv[2] || '';
  const cliParams = process.argv[3]
    ? process.argv[3].split(',').map((s) => s.trim()).filter(Boolean)
    : [];

  const allFree = await fetchFreeModels({ requiredParams: cliParams });
  const freeWithTools = allFree.filter((m) => m.supported_parameters?.includes('tools'));
  const freeWithStructured = allFree.filter(
    (m) =>
      m.supported_parameters?.includes('structured_outputs') ||
      m.supported_parameters?.includes('response_format')
  );

  console.log(`Total free ($0) text models found: ${allFree.length}`);
  console.log(`- Supporting tools: ${freeWithTools.length}`);
  console.log(`- Supporting structured_outputs or response_format: ${freeWithStructured.length}\n`);

  for (const m of allFree.slice(0, 25)) {
    console.log(`• ${m.id} | ctx: ${m.context_length ?? 'n/a'} | params: [${summarizeCapabilities(m)}]`);
  }

  const chatModel =
    cliModel ||
    process.env.OPENROUTER_FREE_MODEL ||
    allFree.find((m) => m.id.endsWith(':free'))?.id ||
    'openrouter/free';

  const structuredModel =
    freeWithStructured.find((m) => m.supported_parameters?.includes('structured_outputs'))?.id ||
    freeWithStructured[0]?.id ||
    null;

  await runStreamingAndJsonTests(chatModel, structuredModel);
}

main().catch((err) => {
  console.error('Error:', err.message);
  process.exitCode = 1;
});
