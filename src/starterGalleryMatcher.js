const GENERIC_MEDIA_WORDS = new Set([
  'photo', 'pic', 'pics', 'picture', 'selfie', 'portrait', 'image', 'images',
  'snap', 'send', 'show', 'share', 'one', 'cute', 'hot', 'new', 'please',
]);

const CUSTOM_IMAGE_REQUEST_RE = /\b(lingerie|bikini|bra|panty|panties|saree|dress|kurta|lehenga|hoodie|jacket|white|red|black|blue|pink|green|yellow|transparent|sheer|beach|bedroom|cafe|coffee|gym|rooftop|rain|rainy|night|pool|shower|bed|balcony|car)\b/i;

function tokenize(text) {
  return new Set(
    String(text || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !GENERIC_MEDIA_WORDS.has(w))
  );
}

export function matchStarterGallery(persona, promptText) {
  const gallery = Array.isArray(persona?.starter_gallery) ? persona.starter_gallery : [];
  if (gallery.length === 0) return null;

  // Never hijack custom outfit/color/scene photo requests with a generic starter gallery photo
  if (CUSTOM_IMAGE_REQUEST_RE.test(String(promptText || ''))) {
    return null;
  }

  const queryTokens = tokenize(promptText);
  let bestMatch = null;
  let bestScore = 0;

  for (const item of gallery) {
    const itemText = `${(item.tags || []).join(' ')} ${item.summary || ''}`;
    const itemTokens = tokenize(itemText);

    let overlap = 0;
    for (const token of itemTokens) {
      if (queryTokens.has(token)) {
        overlap += 1;
      }
    }

    if (overlap >= 2 && overlap > bestScore) {
      bestScore = overlap;
      bestMatch = { ...item, score: overlap };
    }
  }

  return bestMatch;
}
