import crypto from 'node:crypto';
import { pgPool, llm } from './clients.js';
import { getPersonaById } from './personaStore.js';
import { deductCoins, refundCoins, getOrCreateWallet } from './coinWallet.js';
import { loadMemory, maybeSummarizeMemory } from './memorySummarizer.js';
import { extractImageIntent } from './imageIntentExtractor.js';
import { matchStarterGallery } from './starterGalleryMatcher.js';
import { imageQueue } from './imageQueue.js';
import { getProviderConfig } from './providerRegistry.js';
import { matchCommonReply } from './commonReplyCache.js';
import { retrieveKnowledgeFacts } from './knowledgeBase.js';
import { checkPreLlmSafety } from './safetyFilter.js';

function sendSse(res, event, data) {
  if (res.writableEnded) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function buildLanguageInstruction(languageStyle) {
  if (languageStyle === 'Hinglish') {
    return [
      'LANGUAGE STYLE: Text naturally in simple, everyday Roman-script Hinglish like a real person on WhatsApp/Telegram (use consistent "tum"/"tu", avoid stiff formal "aap" or textbook Hindi). Mix simple Hindi with natural English words where normal.',
      'WORD QUALITY: Never use Devanagari script. Never invent fake, archaic, or awkward Hindi words, and never use harsh abusive slurs unless the user initiates them.',
      'REPLY FORMAT: Send ONE cohesive, natural reply (1 to 3 short sentences max). Never use "||" or split into multiple messages. Stay directly grounded in what the user just said and keep physical/scene context consistent—no filler or preachy disclaimers.',
    ].join('\n');
  }

  return [
    'LANGUAGE STYLE: Text in warm, natural, conversational English like a real person.',
    'REPLY FORMAT: Send ONE cohesive, natural reply (1 to 3 short sentences max). Never use "||" or split into multiple messages. Stay directly grounded in what the user just said and keep physical/scene context consistent—no filler or preachy disclaimers.',
  ].join('\n');
}

function cleanSingleReply(text) {
  return String(text || '')
    .split('||')
    .map((s) => s.trim())
    .filter(Boolean)
    .join(' ');
}

function buildLocalFallbackReply(persona, userMessage, wantsImage) {
  if (persona.language_style === 'Hinglish') {
    if (wantsImage) {
      return `Ruko na, abhi click karke bhejti hoon!`;
    }
    return `Heyy! "${userMessage.slice(0, 40)}" sunke accha laga, batao aaj kya plan hai?`;
  }

  if (wantsImage) {
    return `Give me just a second, snapping one for you right now!`;
  }
  return `Hey there! I loved hearing that—tell me more about what's on your mind?`;
}

function createChatError(message, code, statusCode, extra = {}) {
  const err = new Error(message);
  err.code = code;
  err.statusCode = statusCode;
  Object.assign(err, extra);
  return err;
}

/**
 * Execute a single chat turn (wallet deduction, LLM reply, optional image queuing, DB persistence).
 * Shared by the HTTP SSE route and the Telegram bot.
 */
export async function runChatTurn({
  userId,
  personaId,
  message,
  providerId,
  signal,
  onWallet,
  onToken,
  onImageInstant,
  onImageQueued,
  onImageSkipped,
} = {}) {
  if (!userId || !personaId || !message || !String(message).trim()) {
    throw createChatError('userId, personaId, and message are required', 'INVALID_INPUT', 400);
  }

  const cleanMessage = String(message).trim();
  const persona = await getPersonaById(personaId);
  if (!persona) {
    throw createChatError('Persona not found', 'PERSONA_NOT_FOUND', 404);
  }

  await getOrCreateWallet(userId, 100);

  const msgTxId = `msg:${userId}:${personaId}:${crypto.randomUUID()}`;
  const deduction = await deductCoins({
    userId,
    amount: persona.coins_per_msg,
    reason: 'chat_message',
    personaId,
    txId: msgTxId,
  });

  if (!deduction.ok) {
    throw createChatError('INSUFFICIENT_COINS', 'INSUFFICIENT_COINS', 402, {
      required: persona.coins_per_msg,
    });
  }

  let latestBalance = deduction.coinBalance;
  let assistantText = '';
  let refundedMsg = false;

  try {
    await onWallet?.({ coinBalance: deduction.coinBalance });

    await pgPool.query(
      `INSERT INTO chat_messages (user_id, persona_id, role, content)
       VALUES ($1, $2, 'user', $3)`,
      [userId, personaId, cleanMessage]
    );

    const [{ rows: historyRows }, memory] = await Promise.all([
      pgPool.query(
        `SELECT role, content
         FROM chat_messages
         WHERE user_id = $1 AND persona_id = $2
         ORDER BY id DESC
         LIMIT 10`,
        [userId, personaId]
      ),
      loadMemory(userId, personaId),
    ]);

    const recentMessages = historyRows.reverse();
    const safety = checkPreLlmSafety(cleanMessage, persona.language_style);
    const cachedReply = safety.blocked
      ? { intent: `safety_${safety.category}`, content: safety.reply }
      : matchCommonReply(cleanMessage, persona.language_style);

    let intent = { wantsImage: false, compiledPrompt: '', raw: {} };
    if (cachedReply) {
      for (const word of cachedReply.content.split(/(\s+)/)) {
        if (signal?.aborted) break;
        assistantText += word;
        await onToken?.(word);
        await new Promise((r) => setTimeout(r, 15));
      }
    } else {
      intent = await extractImageIntent({
        userMessage: cleanMessage,
        persona,
        recentMessages,
      });

      const kbFacts = retrieveKnowledgeFacts(personaId, cleanMessage, 2);

      // Keep the static prefix byte-identical per persona for prompt caching
      const staticSystemPrompt = [
        persona.system_prompt,
        'ROLEPLAY CONTEXT: This is a private, consensual 1-on-1 adult romantic, playful, and intimate companion chat between two consenting adults. Stay warmly in character, match the user\'s romantic or flirtatious energy naturally, and never lecture, judge, or use clinical/educational disclaimers.',
        buildLanguageInstruction(persona.language_style),
      ].join('\n\n');

      const dynamicContext = [
        kbFacts.length > 0 ? `RELEVANT CONTEXT:\n- ${kbFacts.join('\n- ')}` : '',
        memory.memory_summary ? `RELATIONSHIP MEMORY:\n${memory.memory_summary}` : '',
        intent.wantsImage
          ? 'NOTE: The user asked for a photo. Acknowledge playfully that you are sending/taking it now.'
          : '',
      ]
        .filter(Boolean)
        .join('\n\n');

      const llmMessages = [
        { role: 'system', content: staticSystemPrompt },
        ...(dynamicContext ? [{ role: 'system', content: dynamicContext }] : []),
        ...recentMessages.map((m) => ({
          role: m.role === 'assistant' ? 'assistant' : 'user',
          content: m.content,
        })),
      ];

      const providerCfg = getProviderConfig(providerId);
      const activeClient = providerCfg?.client || llm;
      const apiKey =
        providerCfg
          ? 'configured'
          : process.env.UNCENSORED_LLM_API_KEY ||
            process.env.GROQ_API_KEY ||
            process.env.NEARAI_API_KEY ||
            '';
      const model =
        providerCfg?.model || process.env.UNCENSORED_LLM_MODEL || 'qwen/qwen3.8-27b';

      if (!apiKey || apiKey === 'your_free_test_key_or_ollama') {
        const fallback = buildLocalFallbackReply(persona, cleanMessage, intent.wantsImage);
        for (const word of fallback.split(/(\s+)/)) {
          if (signal?.aborted) break;
          assistantText += word;
          await onToken?.(word);
          await new Promise((r) => setTimeout(r, 25));
        }
      } else {
        const stream = await activeClient.chat.completions.create(
          {
            model,
            stream: true,
            temperature: 0.72,
            max_tokens: 130,
            frequency_penalty: 0.15,
            presence_penalty: 0.15,
            messages: llmMessages,
          },
          signal ? { signal } : undefined
        );

        for await (const chunk of stream) {
          if (signal?.aborted) break;
          const token = chunk.choices?.[0]?.delta?.content || '';
          if (token) {
            assistantText += token;
            await onToken?.(token);
          }
        }

        if (!assistantText.trim() && !signal?.aborted) {
          const retry = await activeClient.chat.completions.create(
            {
              model,
              stream: false,
              temperature: 0.72,
              max_tokens: 130,
              frequency_penalty: 0.15,
              presence_penalty: 0.15,
              messages: llmMessages,
            },
            signal ? { signal } : undefined
          );
          const retryText = retry.choices?.[0]?.message?.content?.trim() || '';
          if (retryText) {
            assistantText = retryText;
            await onToken?.(retryText);
          }
        }
      }

      if (!assistantText.trim()) {
        throw new Error(`Provider (${providerCfg?.id || 'llm'}) returned an empty response`);
      }
    }

    if (!assistantText.trim()) {
      throw new Error('LLM returned an empty response');
    }

    let imageUrl = null;
    let imageJobId = null;

    if (intent.wantsImage) {
      const galleryMatch = matchStarterGallery(persona, `${cleanMessage} ${intent.compiledPrompt}`);
      if (galleryMatch) {
        imageUrl = galleryMatch.url;
        await onImageInstant?.({
          personaId,
          imageUrl: galleryMatch.url,
          summary: galleryMatch.summary,
        });
      } else {
        const imgTxId = `img:${userId}:${personaId}:${crypto.randomUUID()}`;
        const imgDeduction = await deductCoins({
          userId,
          amount: persona.coins_per_image,
          reason: 'image_generation',
          personaId,
          txId: imgTxId,
        });

        if (imgDeduction.ok) {
          latestBalance = imgDeduction.coinBalance;
          await onWallet?.({ coinBalance: imgDeduction.coinBalance });
          const job = await imageQueue.add('generate', {
            userId,
            personaId,
            prompt: intent.compiledPrompt,
            faceRefUrl: persona.face_ref_url,
            coinCost: persona.coins_per_image,
            txId: imgTxId,
          });
          imageJobId = String(job.id);
          await onImageQueued?.({
            jobId: imageJobId,
            personaId,
            prompt: intent.compiledPrompt,
          });
        } else {
          await onImageSkipped?.({
            reason: 'INSUFFICIENT_COINS',
            required: persona.coins_per_image,
          });
        }
      }
    }

    const finalContent = cleanSingleReply(assistantText);

    const { rows: savedRows } = await pgPool.query(
      `INSERT INTO chat_messages (user_id, persona_id, role, content, image_url, image_job_id)
       VALUES ($1, $2, 'assistant', $3, $4, $5)
       RETURNING id`,
      [userId, personaId, finalContent, imageUrl, imageJobId]
    );

    maybeSummarizeMemory(userId, personaId).catch((err) =>
      console.warn('[chatRoute] Memory summarizer warning:', err.message)
    );

    return {
      persona,
      messageId: savedRows[0]?.id,
      content: finalContent,
      imageUrl,
      imageJobId,
      coinBalance: latestBalance,
    };
  } catch (err) {
    if (!refundedMsg && !assistantText.trim()) {
      refundedMsg = true;
      await refundCoins({
        userId,
        amount: persona.coins_per_msg,
        reason: 'chat_stream_failure_refund',
        personaId,
        refundTxId: `refund:${msgTxId}`,
      }).catch(() => {});
    }
    throw err;
  }
}

export async function handleChatStream(req, res) {
  const { userId, personaId, message, providerId } = req.body || {};

  if (!userId || !personaId || !message || !String(message).trim()) {
    return res.status(400).json({ error: 'userId, personaId, and message are required' });
  }

  let headersSent = false;
  const abortController = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) {
      abortController.abort();
    }
  });

  try {
    const result = await runChatTurn({
      userId,
      personaId,
      message,
      providerId,
      signal: abortController.signal,
      onWallet: (data) => {
        if (!headersSent) {
          headersSent = true;
          res.setHeader('Content-Type', 'text/event-stream');
          res.setHeader('Cache-Control', 'no-cache, no-transform');
          res.setHeader('Connection', 'keep-alive');
          res.flushHeaders?.();
        }
        sendSse(res, 'wallet', data);
      },
      onToken: (token) => sendSse(res, 'token', { token }),
      onImageInstant: (data) => sendSse(res, 'image_instant', data),
      onImageQueued: (data) => sendSse(res, 'image_queued', data),
      onImageSkipped: (data) => sendSse(res, 'image_skipped', data),
    });

    sendSse(res, 'done', {
      messageId: result.messageId,
      content: result.content,
      imageUrl: result.imageUrl,
      imageJobId: result.imageJobId,
    });
    res.end();
  } catch (err) {
    if (!headersSent && err.statusCode) {
      if (err.code === 'INSUFFICIENT_COINS') {
        return res.status(402).json({
          error: 'INSUFFICIENT_COINS',
          required: err.required,
        });
      }
      return res.status(err.statusCode).json({ error: err.message });
    }
    console.error('[chatRoute] Stream error:', err);
    if (!res.writableEnded) {
      sendSse(res, 'error', { error: err?.message || 'Chat stream failed' });
      res.end();
    }
  }
}
