import { llm } from './clients.js';

const FALLBACK_PHOTO_PATTERNS = [
  /\b(pic|pics|photo|photos|selfie|selfies|image|snap|nude|bikini|lingerie|outfit)\b/i,
  /\b(bhejo|dikhao|dikha|pehna|pehen|kapde|tasveer|photu)\b/i,
  /what are you wearing/i,
  /send (me )?(a )?(pic|photo|selfie)/i,
  /show me/i,
];

const MAYBE_VISUAL_RE =
  /\b(pic|pics|photo|photos|selfie|selfies|image|snap|nude|bikini|lingerie|outfit|dress|kurti|saree|wearing|look|looks|pose|camera|click|bhejo|dikhao|dikha|pehna|pehen|kapde|tasveer|photu|show)\b/i;

function heuristicImageIntent(userMessage, persona) {
  const wantsImage = FALLBACK_PHOTO_PATTERNS.some((re) => re.test(userMessage));
  if (!wantsImage) {
    return { wantsImage: false, compiledPrompt: '', raw: { heuristic: true } };
  }

  const scene = userMessage.trim().slice(0, 160);
  const compiledPrompt = `${persona.visual_dna}, candid natural selfie, ${scene}, soft warm lighting, photorealistic`;
  return {
    wantsImage: true,
    compiledPrompt,
    raw: { heuristic: true, scene },
  };
}

export async function extractImageIntent({ userMessage, persona, recentMessages = [] }) {
  if (!MAYBE_VISUAL_RE.test(userMessage)) {
    return { wantsImage: false, compiledPrompt: '', raw: { prefiltered: true } };
  }

  const apiKey =
    process.env.UNCENSORED_LLM_API_KEY ||
    process.env.GROQ_API_KEY ||
    process.env.NEARAI_API_KEY ||
    '';
  if (!apiKey || apiKey === 'your_free_test_key_or_ollama') {
    return heuristicImageIntent(userMessage, persona);
  }

  const model =
    process.env.UNCENSORED_JSON_MODEL ||
    process.env.UNCENSORED_LLM_MODEL ||
    'Qwen/Qwen4-35B-A3B';

  const recentContext = recentMessages
    .slice(-4)
    .map((m) => `${m.role}: ${m.content}`)
    .join('\n');

  try {
    const response = await llm.chat.completions.create({
      model,
      temperature: 0.1,
      max_tokens: 220,
      messages: [
        {
          role: 'system',
          content: `You detect whether the user's message (in English, Hinglish, slang, or indirect asks like "what are you wearing?" or "kya pehna hai?" or "pic bhejo") is asking for a photo, selfie, or visual scene of the persona.
Respond ONLY with valid JSON:
{"wantsImage": boolean, "scenePrompt": "short visual description of pose, outfit, setting, lighting"}`,
        },
        {
          role: 'user',
          content: `Recent context:\n${recentContext}\n\nLatest user message: ${userMessage}`,
        },
      ],
    });

    const rawText = response.choices?.[0]?.message?.content?.trim() || '{}';
    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(jsonMatch ? jsonMatch[0] : rawText);

    const wantsImage = Boolean(parsed.wantsImage);
    const scenePrompt = typeof parsed.scenePrompt === 'string' ? parsed.scenePrompt.trim() : '';
    const compiledPrompt = wantsImage
      ? `${persona.visual_dna}, ${scenePrompt || 'candid warm portrait selfie'}`
      : '';

    return {
      wantsImage,
      compiledPrompt,
      raw: parsed,
    };
  } catch (err) {
    console.warn('[imageIntentExtractor] Falling back to heuristic:', err.message);
    return heuristicImageIntent(userMessage, persona);
  }
}
