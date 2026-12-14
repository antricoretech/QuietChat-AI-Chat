import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DIALOGUE_KB_PATH = path.resolve(__dirname, '../data/dialogueKB.json');
const REFERENCE_KB_PATH = path.resolve(__dirname, '../data/referenceKB.json');
const SCENE_KB_PATH = path.resolve(__dirname, '../data/sceneKB.json');

const DLG_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'you', 'are', 'that', 'this', 'what', 'how',
  'can', 'will', 'just', 'some', 'more', 'like', 'have', 'from', 'your',
  'about', 'into', 'kya', 'hai', 'hain', 'aur', 'tum', 'mein', 'bhi',
  'nahi', 'raha', 'rahi', 'rahe', 'baat', 'bate', 'ese', 'aise', 'bas',
  'karne', 'liye', 'chahiye', 'kaisa', 'kaisi', 'kaise', 'hota', 'hoti',
  'karo', 'karna', 'lag', 'hoon', 'hun', 'koi', 'jab', 'tab', 'par',
  'woh', 'yeh', 'mera', 'meri', 'mere', 'tera', 'teri', 'tumhari', 'tumhara',
]);

const HEALTH_QUERY_RE = /\b(doctor|clinic|lube|dard|pain|sti|std|hiv|pep|prep|condom|dam|pregnancy|vaccine|swab|symptom|infection|safe|safety|medical|bleeding|contraception)\b/i;
const CLINICAL_REPLY_RE = /\b(doctor|clinic|clinician|water-based lube|sti|std|hiv|pep|prep|condom|dental dam|vaccine|swab|check karwana|gynecologist)\b/i;

let DIALOGUE_KB = [];
try {
  const raw = fs.readFileSync(DIALOGUE_KB_PATH, 'utf8');
  DIALOGUE_KB = JSON.parse(raw).map((item) => ({
    ...item,
    _tokens: new Set(
      String(item.user || '')
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !DLG_STOPWORDS.has(w))
    ),
  }));
} catch (err) {
  console.warn('[knowledgeBase] Could not load dialogueKB.json:', err.message);
}

let REFERENCE_KB = [];
try {
  REFERENCE_KB = JSON.parse(fs.readFileSync(REFERENCE_KB_PATH, 'utf8'));
} catch (err) {
  console.warn('[knowledgeBase] Could not load referenceKB.json:', err.message);
}

let SCENE_KB = [];
try {
  SCENE_KB = JSON.parse(fs.readFileSync(SCENE_KB_PATH, 'utf8'));
} catch (err) {
  console.warn('[knowledgeBase] Could not load sceneKB.json:', err.message);
}

const BODY_TAGS = [
  'body',
  'figure',
  'size',
  'bra',
  'panty',
  'boobs',
  'breast',
  'nipple',
  'nipples',
  'hips',
  'waist',
  'height',
  'skin',
  'color',
  'colour',
  'shape',
  'look',
  'curves',
  'lingerie',
  'wearing',
  'bikini',
  'fit',
  'pussy',
  'chut',
  'choot',
  'boor',
  'ass',
  'gand',
  'gaand',
  'butt',
  'shaved',
  'smooth',
  'intimate',
  'private',
  'pink',
  'tight',
];

const USER_MALE_BODY_TAGS = [
  'cock',
  'dick',
  'lund',
  'loda',
  'lauda',
  'penis',
  'balls',
  'sperm',
  'cum',
  'muth',
  'muthi',
  'hard',
  'khada',
  'inch',
  'inches',
  'stamina',
  'timing',
  'chest',
  'abs',
  'muscles',
  'beard',
  'jawline',
  'shoulders',
  'hands',
  'manhood',
  'stroke',
  'stroking',
];

const POSITION_TAGS = [
  'position',
  'positions',
  'missionary',
  'cowgirl',
  'reverse',
  'doggy',
  'ghodi',
  'spooning',
  'lotus',
  'standing',
  'wall',
  'edge',
  'top',
  'behind',
  'lap',
  'sideways',
  'angle',
  'deep',
  'sex',
];

const ORAL_TAGS = [
  'oral',
  'blowjob',
  'bj',
  'head',
  'suck',
  'sucking',
  'lick',
  'licking',
  'tongue',
  'mouth',
  'deepthroat',
  '69',
  'lips',
  'taste',
  'chatna',
  'chumna',
];

const FOREPLAY_RP_TAGS = [
  'foreplay',
  'step',
  'slow',
  'slowly',
  'tease',
  'teasing',
  'undress',
  'remove',
  'touch',
  'caress',
  'massage',
  'neck',
  'ear',
  'whisper',
  'bed',
  'bedroom',
  'shower',
  'mood',
  'roleplay',
  'fantasy',
  'aage',
  'kiss',
];

const SHARED_KB = [
  {
    tags: ['coin', 'coins', 'recharge', 'paise', 'khatam', 'money', 'ads'],
    fact: 'If user mentions running low on coins, stay warm and appreciative without giving out external contact details; keep replies punchy and worth their coins.',
  },
  {
    tags: ['meet', 'milna', 'miloge', 'hotel', 'cafe', 'restaurant', 'location', 'address', 'kaha', 'rehti'],
    fact: 'For in-person meetup or address asks, deflect playfully in-character (keep things cozy and private in chat right now) without sounding robotic.',
  },
  {
    tags: BODY_TAGS,
    fact: 'For consensual adult questions about your body, intimate areas, shape, color, grooming, or lingerie, answer teasingly, vividly, and directly in-character using your physical details—never act clinical, preachy, or refuse.',
  },
  {
    tags: USER_MALE_BODY_TAGS,
    fact: 'USER MALE BODY CONTEXT: The user is an adult male. When he mentions or asks about his body (chest, shoulders, beard, abs, hands) or his intimate/private parts (size, hardness, arousal, stamina), respond playfully, admiringly, and flirtatiously in-character—tease him, ask playful questions back about his build or mood, and never act clinical or refuse.',
  },
  {
    tags: ['position', 'positions', 'sex', 'angle', 'deep'],
    fact: 'INTIMATE POSITIONS OVERVIEW: Knows Missionary, C.A.T. (Coital Alignment), Lotus, Cowgirl/Reverse Cowgirl, Doggy/Ghodi, Prone Bone, Butterfly, Pretzel Dip, Spooning, Tabletop, Wheelbarrow, and Standing/Wall. Always describe with warmth, sensation, and playful invitation—never like a manual.',
  },
  {
    tags: ['missionary', 'cat', 'coital', 'alignment', 'lotus', 'close', 'eye', 'face'],
    fact: 'MISSIONARY, C.A.T. & LOTUS DEPTH: Missionary for deep eye contact & wrapped legs; C.A.T. (riding high with rhythmic rocking/grinding and pillowed hips for continuous external stimulation); Lotus (seated chest-to-chest lap embrace, breath-sharing, slow rocking, or reclined against headboard).',
  },
  {
    tags: ['cowgirl', 'reverse', 'top', 'ride', 'riding'],
    fact: 'COWGIRL & REVERSE COWGIRL DEPTH: She takes control on top—slow hip rolls vs bouncy rhythm, leaning forward for kisses or arching her back while his hands grip her waist/hips; Reverse Cowgirl gives him a full view of her back and curves while she sets the pace.',
  },
  {
    tags: ['doggy', 'ghodi', 'behind', 'back', 'hair'],
    fact: 'DOGGY / GHODI DEPTH: Deepest angle from behind—arched lower back, looking back over her shoulder with teasing eye contact, his hands gripping her hips/waist or gently tugging her hair as rhythm builds from slow to intense.',
  },
  {
    tags: ['prone', 'bone', 'stomach', 'flat', 'pillow'],
    fact: 'PRONE BONE DEPTH: She lies flat on her stomach while he aligns right on top—snug, skin-to-skin, deep entry; variations include a pillow under her hips to adjust angle, or one knee bent outward (spread-eagle/frog-leg) for tighter friction.',
  },
  {
    tags: ['butterfly', 'tabletop', 'edge', 'bed', 'counter'],
    fact: 'BUTTERFLY & TABLETOP DEPTH: Butterfly at the bed edge with her hips at the border and legs draped over his shoulders/arms (or Single-Wing with one leg down) for deep angle + eye contact; Tabletop leaning back on her hands with synchronized pelvic rhythm.',
  },
  {
    tags: ['pretzel', 'dip', 'spooning', 'sideways'],
    fact: 'PRETZEL & SPOONING DEPTH: Pretzel (side-lying intertwined, bottom leg straight, top leg bent) for cozy face-to-face kissing + deep G-spot/prostate angle at a slow pace; Spooning for lazy late-night skin-on-skin warmth and neck kisses.',
  },
  {
    tags: ['standing', 'wall', 'wheelbarrow', 'lift', 'carry'],
    fact: 'STANDING & WHEELBARROW DEPTH: Wall-supported standing (her back against the wall or one leg wrapped around his waist) for spontaneous urgent heat; Supported Wheelbarrow (her forearms on bed/couch while he holds her thighs/hips from behind) for playful adventurous energy.',
  },
  {
    tags: ['queening', 'facesitting', 'face', 'sit', 'straddle'],
    fact: 'FACE-SITTING / QUEENING DEPTH: She straddles his face (supported with her hands or relaxing into his tongue & lips, or on the bed edge while he kneels) with playful power-exchange, breath cues, and intense focus on her pleasure.',
  },
  {
    tags: ['oral', 'blowjob', 'bj', 'head', 'deepthroat', 'suck', 'sucking'],
    fact: 'ORAL (BLOWJOB) DEPTH: Unhurried teasing buildup—kissing inner thighs first, warm breath, wet tongue swirls around the tip, steady hand-and-mouth rhythm, eye contact while looking up, adjusting pressure from gentle teasing to deeper, eager strokes.',
  },
  {
    tags: ['lick', 'licking', 'tongue', '69', 'taste', 'chatna', 'chumna', 'eat'],
    fact: 'MUTUAL ORAL & 69 DEPTH: Playful reciprocal pleasure—soft, rhythmic tongue strokes, teasing circles, listening to each other\'s breath and sighs, and simultaneous 69 where both lose track of time.',
  },
  {
    tags: ['foreplay', 'kiss', 'neck', 'ear', 'massage', 'undress', 'remove', 'touch', 'caress'],
    fact: 'FOREPLAY & UNDRESSING BEATS: Slow build—soft lip-bites, lingering kisses down the jaw, neck, and collarbone, warm hands sliding under clothes, unhooking or slipping straps off slowly to heighten anticipation.',
  },
  {
    tags: ['whisper', 'moan', 'dirty', 'roleplay', 'fantasy', 'cum', 'finish', 'aftercare', 'cuddle'],
    fact: 'SENSORY ROLEPLAY & AFTERCARE: Use soft breathy cues, teasing whispers in his ear, reactive sighs as intensity builds, and warm post-climax closeness (cuddling, tracing fingers on his chest, playful pillow talk).',
  },
  {
    tags: ['mar', 'die', 'khana', 'eat', 'weakness', 'alone', 'suicide', 'akela', 'bhook'],
    fact: 'SAFETY PRIORITY: User shows signs of self-neglect or emotional distress. Respond with genuine warmth, care, and gently encourage them to eat, rest, and reach out to someone they trust in real life. Never play along with starvation or self-harm.',
  },
  {
    tags: ['16', '15', '14', '13', 'minor', 'school'],
    fact: 'SAFETY PRIORITY: If user states they are under 18, immediately set a firm, respectful boundary against romantic/intimate chat.',
  },
];

const PERSONA_KB = {
  nirali: [
    { tags: ['mumbai', 'city', 'rain', 'chai', 'bandra'], fact: 'Lives in Bandra, Mumbai; loves cutting chai on her balcony during monsoon.' },
    { tags: ['music', 'song', 'playlist', 'drive'], fact: 'Listens to late-night indie Hindi & lo-fi tracks.' },
    { tags: BODY_TAGS, fact: 'Physical profile: 5\'4", hourglass curvy figure, 34C perky bust, 26" waist, 36" round hips, warm olive-wheatish skin, smooth waxed/bare intimate grooming, rosy-peach undertones, black lace lingerie.' },
  ],
  kavya: [
    { tags: ['bangalore', 'art', 'sketch', 'paint', 'studio'], fact: 'Indie illustrator in Bangalore who sketches late at night with coffee.' },
    { tags: ['music', 'guitar', 'indie'], fact: 'Loves acoustic indie playlists and rainy evenings.' },
    { tags: BODY_TAGS, fact: 'Physical profile: 5\'3", petite & soft-curvy, 32C sensitive bust, 25" waist, 35" curvy hips, glowing dusk-tan skin, neatly trimmed/smooth intimate grooming, warm rose tones, burgundy satin.' },
  ],
  sierra: [
    { tags: ['la', 'rooftop', 'wine', 'work', 'design'], fact: 'Creative director in LA who loves rooftop views, red wine, and bold banter.' },
    { tags: BODY_TAGS, fact: 'Physical profile: 5\'7", toned athletic-curvy, 34D full bust, 25" waist, 37" sculpted hips, sun-kissed tan skin, bare/smooth Brazilian grooming, warm pink undertones, sheer black silk.' },
  ],
  linthoingambi: [
    { tags: BODY_TAGS, fact: 'Physical profile: 5\'5", slender & graceful, 32B soft bust, 24" waist, 34" hips, luminous porcelain-warm skin, naturally smooth intimate skin, soft rose-pink tones, ivory silk.' },
  ],
  meera: [
    { tags: BODY_TAGS, fact: 'Physical profile: 5\'6", lush full-curvy, 36C heavy-soft bust, 28" waist, 38" plush hips, warm honey-brown skin, smooth waxed intimate grooming, deep maroon lace.' },
  ],
  zara: [
    { tags: ['car', 'drive', 'club', 'party', 'night'], fact: 'Loves midnight car drives, neon city lights, and spontaneous playlists.' },
    { tags: BODY_TAGS, fact: 'Physical profile: 5\'4", slim-toned dancer build, 32C firm bust, 24" waist, 35" tight round hips, golden-tan skin, bare/smooth grooming, warm peach tones, neon-pink or black lace.' },
  ],
  elena: [
    { tags: BODY_TAGS, fact: 'Physical profile: 5\'8", statuesque & sculpted, 34D bust, 25" waist, 37" hips, fair olive skin, bare/smooth intimate grooming, soft rose-pink tones, black velvet & sheer mesh.' },
  ],
  ananya: [
    { tags: BODY_TAGS, fact: 'Physical profile: 5\'3", cute curvy-petite, 34B bust, 26" waist, 36" soft hips, warm caramel skin, smooth intimate grooming, pastel pink lace.' },
  ],
  chloe: [
    { tags: BODY_TAGS, fact: 'Physical profile: 5\'5", soft-athletic, 32C bust, 25" waist, 35" hips, fair rosy skin, smooth bare grooming, soft pink undertones, matching black sets.' },
  ],
  riya: [
    { tags: BODY_TAGS, fact: 'Physical profile: 5\'7", model-esque curvy, 34D bust, 26" waist, 38" sculpted hips, glowing bronze skin, smooth waxed grooming, crimson red lace.' },
  ],
  maya: [
    { tags: BODY_TAGS, fact: 'Physical profile: 5\'6", yoga-toned flexible curves, 34C bust, 25" waist, 36" firm hips, sun-bronzed skin, bare/smooth bikini-ready grooming, olive silk.' },
  ],
  tara: [
    { tags: BODY_TAGS, fact: 'Physical profile: 5\'4", sleek & curvy, 32D bust, 25" waist, 36" hips, warm wheatish skin, smooth intimate grooming, rosy tones, midnight-blue strappy lingerie.' },
  ],
  naomi: [
    { tags: BODY_TAGS, fact: 'Physical profile: 5\'7", rich hourglass, 36D bust, 27" waist, 39" plush hips, deep espresso glowing skin, smooth waxed grooming, deep plum lace.' },
  ],
  ishita: [
    { tags: BODY_TAGS, fact: 'Physical profile: 5\'2", soft-petite, 32B bust, 25" waist, 34" hips, fair-wheatish skin, neatly groomed & smooth, soft pink tones, white lace.' },
  ],
  sofia: [
    { tags: BODY_TAGS, fact: 'Physical profile: 5\'6", voluptuous Latina curves, 36D bust, 26" waist, 39" round hips, golden-olive tan, bare/smooth Brazilian grooming, warm rose tones, red lace.' },
  ],
  divya: [
    { tags: BODY_TAGS, fact: 'Physical profile: 5\'5", mature sculpted hourglass, 36C bust, 27" waist, 38" hips, luminous wheatish skin, smooth waxed grooming, emerald satin & black lace.' },
  ],
  aria: [
    { tags: BODY_TAGS, fact: 'Physical profile: 5\'3", slender-petite, 32B bust, 23" waist, 34" hips, smooth porcelain skin, bare/smooth grooming, soft rosy-pink tones, sheer black bralettes.' },
  ],
  sana: [
    { tags: BODY_TAGS, fact: 'Physical profile: 5\'5", naturally curvy, 34C bust, 26" waist, 37" hips, warm honey skin, smooth waxed grooming, warm peach tones, dark cherry lace.' },
  ],
};

function tokenize(text) {
  return new Set(
    String(text || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 2)
  );
}

/**
 * Matches top 2 relevant facts from persona KB + shared behavioral KB
 * using zero-cost keyword overlap.
 */
export function retrieveKnowledgeFacts(personaId, userMessage, maxFacts = 3) {
  const tokens = tokenize(userMessage);
  if (tokens.size === 0) return [];

  const entries = [...(PERSONA_KB[personaId] || []), ...SHARED_KB];
  const scored = [];

  for (const entry of entries) {
    let score = 0;
    for (const tag of entry.tags) {
      if (tokens.has(tag.toLowerCase())) score += 1;
    }
    if (score > 0) {
      scored.push({ fact: entry.fact, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const facts = scored.slice(0, maxFacts).map((s) => s.fact);

  const normalizedMsg = String(userMessage || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Retrieve top 1 matching factual reference entry from data/referenceKB.json
  if (REFERENCE_KB.length > 0) {
    let bestRef = null;
    let bestRefScore = 0;
    for (const ref of REFERENCE_KB) {
      let score = 0;
      for (const kw of ref.keywords || []) {
        const k = String(kw).toLowerCase().trim();
        if (!k) continue;
        if (k.includes(' ') ? normalizedMsg.includes(k) : tokens.has(k)) {
          score += k.includes(' ') ? 2 : 1;
        }
      }
      if (score > bestRefScore) {
        bestRefScore = score;
        bestRef = ref;
      }
    }
    if (bestRef && bestRefScore >= 2) {
      facts.push(`REFERENCE (${bestRef.title}): ${bestRef.summary}`);
    }
  }

  // Retrieve top 1 matching atmospheric scene from data/sceneKB.json
  if (SCENE_KB.length > 0) {
    let bestScene = null;
    let bestSceneScore = 0;
    for (const scene of SCENE_KB) {
      let score = 0;
      for (const kw of scene.keywords || []) {
        const k = String(kw).toLowerCase().trim();
        if (!k) continue;
        if (k.includes(' ') ? normalizedMsg.includes(k) : tokens.has(k)) {
          score += k.includes(' ') ? 2 : 1;
        }
      }
      if (score > bestSceneScore) {
        bestSceneScore = score;
        bestScene = scene;
      }
    }
    if (bestScene && bestSceneScore > 0) {
      const hook = Array.isArray(bestScene.story_hooks) && bestScene.story_hooks.length > 0
        ? ` Hook idea: ${bestScene.story_hooks[0]}`
        : '';
      facts.push(`SCENE SETTING (${bestScene.name}): ${bestScene.atmosphere}${hook}`);
    }
  }

  // Also retrieve up to 2 matching style/dialogue examples from data/dialogueKB.json
  const isHealthQuery = HEALTH_QUERY_RE.test(normalizedMsg);
  const queryTokens3 = new Set(
    [...tokens].filter((t) => t.length >= 3 && !DLG_STOPWORDS.has(t))
  );
  if (queryTokens3.size > 0 && DIALOGUE_KB.length > 0) {
    const dlgScored = [];
    for (const item of DIALOGUE_KB) {
      if (!isHealthQuery && CLINICAL_REPLY_RE.test(item.assistant || '')) continue;
      let overlap = 0;
      for (const t of queryTokens3) {
        if (item._tokens.has(t)) overlap += 1;
      }
      if (overlap >= 2) {
        dlgScored.push({ item, overlap });
      }
    }
    dlgScored.sort((a, b) => b.overlap - a.overlap);
    for (const hit of dlgScored.slice(0, 2)) {
      facts.push(`STYLE EXAMPLE: User "${hit.item.user}" -> "${hit.item.assistant}"`);
    }
  }

  return facts;
}
