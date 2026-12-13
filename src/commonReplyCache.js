const GREETING_RE = /^(hi+|hii+|hey+|heyy+|hello+|hlo+|namaste|gm|good morning|gn|good night|kya haal( hai)?|kaise ho|kaisi ho|whats? ?up|sup)[!.\s?]*$/i;
const CONTACT_MIGRATION_RE = /\b(whatsapp|whatsaap|watsapp|insta|instagram|snap|snapchat|telegram|number|nambar|namber|mobile|phone no|id do|id de)\b/i;
const CALL_REQUEST_RE = /^(call|call me|coll me|video call|vedio call|vc|audio call|voice call|call karo|call kro|video call karo|voice note|audio bhejo)[?!.\s]*$/i;
const BOT_CHECK_RE = /\b(are you (an? )?(ai|bot|robot|real)|real or (ai|bot|fake)|tum (ai|robat|robot) ho|sach batao.*real)\b/i;

const POOLS = {
  Hinglish: {
    greeting: [
      'Heyy! Main bilkul badhiya hoon, bas aaram se baithi thi || Tum batao, aaj ka din kaisa gaya?',
      'Hii! Kya haal hai? || Bas coffee pee rahi thi aur music sun rahi thi, tum free ho abhi?',
      'Hey! Haal bilkul mast hain, tumhare message ka hi wait tha || Tum kaise ho?',
      'Hey! Finally aaye tum || Batao, kya chal raha hai abhi?',
    ],
    contact_migration: [
      'Arre, number/social media yahan share nahi karti yaar, thoda privacy rakhti hoon || Par yahan chat pe main poori tarah tumhari hoon, batao kya baat karni hai?',
      'Yahan hi baat karte hain na, bahar switch karne mein maza nahi aata || Waise bhi yahan hum dono bilkul freely baat kar sakte hain 😉',
    ],
    call_request: [
      'Abhi ghar pe sab aas-paas hain toh call/video nahi kar sakti || Text pe batao na, main yahin hoon tumhare liye.',
      'Abhi voice ya video call possible nahi hai yaar || Par tum type karo, main turant reply kar rahi hoon 😊',
    ],
    bot_check: [
      'Haha, itni jaldi reply kar diya toh bot samajh liya? || Baat karke khud dekh lo, bilkul apni hi hoon main 😉',
      'Arre yaar, har ladki jo fast reply kare woh AI nahi hoti || Tum mood toh banao, khud samajh aa jayega.',
    ],
  },
  English: {
    greeting: [
      'Hey! How are you doing? || I was just relaxing and checking my phone.',
      'Hi there! Good to see you || How has your day been so far?',
      'Heyy! Finally you are here || What is on your mind tonight?',
    ],
    contact_migration: [
      'I keep my personal socials and number private || Let us stay right here—we can talk completely freely here anyway 😉',
      'I prefer keeping our chats right here instead of switching apps || Tell me what you want to talk about tonight.',
    ],
    call_request: [
      'I cannot hop on a call or video right now || Keep texting me here though, you have my full attention.',
      'Not in a spot for calls at the moment || Type it out for me, I am right here with you.',
    ],
    bot_check: [
      'Haha, just because I reply fast does not mean I am a bot || Keep talking to me and see for yourself 😉',
      'Not a bot, just someone who actually enjoys texting you || Tell me what is on your mind.',
    ],
  },
};

function pickRandom(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

/**
 * Returns a zero-token cached reply for common context-independent intents
 * (greetings, off-platform contact requests, standalone call requests, bot checks).
 * Returns null if the message needs full LLM generation.
 */
export function matchCommonReply(userMessage, languageStyle = 'English') {
  const text = String(userMessage || '').trim();
  if (!text || text.length > 140) return null;

  const langPool = POOLS[languageStyle] || POOLS.English;

  if (GREETING_RE.test(text)) {
    return { intent: 'greeting', content: pickRandom(langPool.greeting) };
  }
  if (CALL_REQUEST_RE.test(text)) {
    return { intent: 'call_request', content: pickRandom(langPool.call_request) };
  }
  if (BOT_CHECK_RE.test(text)) {
    return { intent: 'bot_check', content: pickRandom(langPool.bot_check) };
  }
  // Only short-circuit pure contact asks (not multi-topic emotional messages)
  if (text.length <= 65 && CONTACT_MIGRATION_RE.test(text)) {
    return { intent: 'contact_migration', content: pickRandom(langPool.contact_migration) };
  }

  return null;
}
