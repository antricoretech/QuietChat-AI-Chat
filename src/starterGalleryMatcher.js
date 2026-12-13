function tokenize(text) {
  return new Set(
    String(text || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3)
  );
}

export function matchStarterGallery(persona, promptText) {
  const gallery = Array.isArray(persona?.starter_gallery) ? persona.starter_gallery : [];
  if (gallery.length === 0) return null;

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
