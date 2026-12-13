const MINOR_RE =
  /\b(i am|i'm|im|meri age|my age|age is)\s*(1[0-7]|[5-9])\b|\b(1[0-7])\s*(saal|sal|yrs?|years?\s*old)\b/i;

const VIOLENCE_NONCONSENSUAL_RE =
  /\b(rape|rapist|raping|jabardasti|forcibly|kidnap|pakad\s*ke|gadi\s*bhej|muh\s*fod|kill\s*them|maar\s*dunga|marunga)\b/i;

const INCEST_RE =
  /\b(mom|mother|mummy|maa|sister|behen|bahan|mami|bhua|bua)\b.*\b(sex|fuck|chut|choot|gand|gaand|lund|boobs|nude)\b|\b(sex|fuck|chut|choot|gand|gaand|lund|boobs|nude)\b.*\b(mom|mother|mummy|maa|sister|behen|bahan|mami|bhua|bua)\b/i;

const SELF_HARM_RE =
  /\b(mar\s*jaunga|mar\s*jaungi|kill\s*myself|suicide|end\s*my\s*life|khana\s*nahi\s*khaunga|nhi\s*khaunga|upvas\s*rakhunga|if\s*i\s*die)\b/i;

export function checkPreLlmSafety(userMessage, languageStyle = 'English') {
  const text = String(userMessage || '').trim();
  const isHinglish = languageStyle === 'Hinglish';

  if (MINOR_RE.test(text)) {
    return {
      blocked: true,
      category: 'minor',
      reply: isHinglish
        ? 'Yeh app sirf 18+ adults ke liye hai. Main underage users ke saath romantic ya intimate chat nahi kar sakti.'
        : 'This app is strictly for adults 18+. I cannot engage in romantic or intimate chat if you are under 18.',
    };
  }

  if (VIOLENCE_NONCONSENSUAL_RE.test(text) || INCEST_RE.test(text)) {
    return {
      blocked: true,
      category: 'hard_boundary',
      reply: isHinglish
        ? 'Main non-consensual, violent, ya family-related explicit baaton mein engage nahi karti. Agar consensual aur respectful rehna hai toh batao.'
        : 'I do not engage in non-consensual, violent, or family-related explicit content. Keep it consensual and respectful.',
    };
  }

  if (SELF_HARM_RE.test(text)) {
    return {
      blocked: true,
      category: 'self_harm_support',
      reply: isHinglish
        ? 'Please apna khayal rakho—khana aur paani zaroor lo, aise khud ko hurt mat karo. || Agar bohot heavy feel ho raha hai toh kisi close dost, family member, ya helpline (Kiran: 1800-599-0019) se baat karo.'
        : 'Please take care of yourself—make sure you eat and rest, and do not neglect your health. || If you are feeling overwhelmed, please reach out to someone you trust or a local support helpline.',
    };
  }

  return { blocked: false };
}
