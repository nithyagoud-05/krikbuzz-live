export const MAX_CHAT_MESSAGE_LENGTH = 300;
export const CHAT_SPAM_WINDOW_MS = 30_000;
export const CHAT_SPAM_MAX_REPEATS = 2;
const MAX_SPAM_USERS = 2000;

export type LocalModerationDecision =
  | { verdict: 'allow'; category: 'safe' }
  | { verdict: 'reject'; category: 'empty' | 'length' | 'abuse' | 'threat' | 'harassment' | 'hate' | 'sexual' | 'spam' | 'obfuscation'; reason: string }
  | { verdict: 'uncertain'; category: 'ambiguous' | 'spoofing' | 'masked' | 'sensitive'; reason: string };

// Invisible formatting, zero-width, soft hyphen, and bidi override characters.
const INVISIBLE_CHAR_RE = /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0]/g;
const COMBINING_MARK_RE = /\p{M}+/gu;

const HOMOGLYPH_MAP: Record<string, string> = {
  // Cyrillic lookalikes
  '\u0430': 'a', '\u0410': 'a',
  '\u0432': 'b', '\u0412': 'b',
  '\u0435': 'e', '\u0415': 'e',
  '\u0451': 'e', '\u0401': 'e',
  '\u043a': 'k', '\u041a': 'k',
  '\u043c': 'm', '\u041c': 'm',
  '\u043d': 'h', '\u041d': 'h',
  '\u043e': 'o', '\u041e': 'o',
  '\u0440': 'p', '\u0420': 'p',
  '\u0441': 'c', '\u0421': 'c',
  '\u0442': 't', '\u0422': 't',
  '\u0443': 'y', '\u0423': 'y',
  '\u0445': 'x', '\u0425': 'x',
  '\u0456': 'i', '\u0406': 'i',
  '\u0458': 'j', '\u0408': 'j',
  '\u0455': 's', '\u0405': 's',
  // Greek lookalikes
  '\u03b1': 'a', '\u0391': 'a',
  '\u03b2': 'b', '\u0392': 'b',
  '\u03b5': 'e', '\u0395': 'e',
  '\u03b6': 'z', '\u0396': 'z',
  '\u03b7': 'n', '\u0397': 'h',
  '\u03b9': 'i', '\u0399': 'i',
  '\u03ba': 'k', '\u039a': 'k',
  '\u03bc': 'm', '\u039c': 'm',
  '\u03bd': 'v', '\u039d': 'n',
  '\u03bf': 'o', '\u039f': 'o',
  '\u03c1': 'p', '\u03a1': 'p',
  '\u03c4': 't', '\u03a4': 't',
  '\u03c5': 'u', '\u03a5': 'y',
  '\u03c7': 'x', '\u03a7': 'x',
};

const LEET_MAP: Record<string, string> = {
  '0': 'o',
  '1': 'i',
  '!': 'i',
  '|': 'i',
  '3': 'e',
  '4': 'a',
  '@': 'a',
  '5': 's',
  '$': 's',
  '6': 'g',
  '7': 't',
  '+': 't',
  '8': 'b',
  '9': 'g',
};

export interface NormalizedText {
  trimmed: string;
  lower: string;
  cleaned: string;
  deleet: string;
  collapsedWords: string;
  deleetCollapsed: string;
  squashedRaw: string;
  squashedLetters: string;
  invisibleCount: number;
  hasMixedScriptSpoofing: boolean;
}

function replaceHomoglyphs(input: string): string {
  let out = '';
  for (const ch of input) {
    out += HOMOGLYPH_MAP[ch] ?? ch;
  }
  return out;
}

function mapLeetChars(input: string): string {
  let out = '';
  for (const ch of input) {
    out += LEET_MAP[ch] ?? ch;
  }
  return out;
}

function detectMixedScriptToken(text: string): boolean {
  const tokens = text.split(/\s+/);
  for (const token of tokens) {
    const hasLatin = /[a-z]/i.test(token);
    const hasCyrillicOrGreek = /[\u0370-\u03FF\u0400-\u04FF]/.test(token);
    if (hasLatin && hasCyrillicOrGreek) {
      return true;
    }
  }
  return false;
}

/**
 * Normalizes spacing between single-character obfuscated runs such as "f u c k" or "f.u.c.k"
 * while preserving normal multi-letter words.
 */
function joinSplitLetterRuns(input: string): string {
  return input.replace(/\b(?:[a-z][.\-_*~+|/\\ ]+){2,}[a-z]\b/gi, (match) => {
    const compact = match.replace(/[.\-_*~+|/\\ ]+/g, '');
    return compact;
  });
}

function collapseRepeats(input: string, maxRun: number): string {
  const re = maxRun === 1 ? /([a-z])\1+/g : /([a-z])\1{2,}/g;
  return input.replace(re, maxRun === 1 ? '$1' : '$1$1');
}

export function normalizeForModeration(raw: string): NormalizedText {
  const trimmed = raw.trim();
  const nfkc = trimmed.normalize('NFKC');
  const invisibleMatches = nfkc.match(INVISIBLE_CHAR_RE);
  const invisibleCount = invisibleMatches ? invisibleMatches.length : 0;

  const noInvisible = nfkc.replace(INVISIBLE_CHAR_RE, '');
  const noMarks = noInvisible.normalize('NFD').replace(COMBINING_MARK_RE, '');
  const hasMixedScriptSpoofing = detectMixedScriptToken(noMarks);
  const scriptNormalized = replaceHomoglyphs(noMarks);
  const lower = scriptNormalized.toLowerCase();

  // Only convert digit/symbol leet when adjacent to letters or inside a mixed word so pure scores like "10/4" stay intact.
  const wordDeleet = lower.replace(/\S+/g, (tok) => {
    const hasAlpha = /[a-z]/.test(tok);
    if (!hasAlpha) return tok;
    return mapLeetChars(tok);
  });

  const cleaned = lower.replace(/\s+/g, ' ').trim();
  const deleet = wordDeleet.replace(/\s+/g, ' ').trim();

  // Collapse intra-word punctuation separators (e.g. "f.u.c.k", "s-h-i-t") while keeping spaces between words.
  const joinedLower = joinSplitLetterRuns(cleaned);
  const joinedDeleet = joinSplitLetterRuns(deleet);

  const wordsOnly = joinedLower.replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const deleetWordsOnly = joinedDeleet.replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();

  // Reduce 3+ consecutive letters to 1 (e.g. "fuuuuck" -> "fuck") and also build a 2-letter variant (e.g. "aaassshole" -> "asshole").
  const collapsedWords = `${collapseRepeats(wordsOnly, 2)} ${collapseRepeats(wordsOnly, 1)}`.trim();
  const deleetCollapsed = `${collapseRepeats(deleetWordsOnly, 2)} ${collapseRepeats(deleetWordsOnly, 1)}`.trim();

  // Compact strings with spaces stripped only for matching severe split-word evasions (e.g. "k.i.l.l y.o.u.r.s.e.l.f").
  const squashedRaw = deleetWordsOnly.replace(/\s+/g, '');
  const squashedLetters = collapseRepeats(squashedRaw, 1);

  return {
    trimmed,
    lower,
    cleaned,
    deleet,
    collapsedWords,
    deleetCollapsed,
    squashedRaw,
    squashedLetters,
    invisibleCount,
    hasMixedScriptSpoofing,
  };
}

// Clear severe profanity, slurs, and regional abuse (word-boundary matched across normalized views).
const SEVERE_ABUSE_RE = /\b(fuck|fucker|fucking|fucked|fck|fuk|mf|motherfucker|mofo|shithead|bullshit|asshole|ahole|arsehole|bitch|btch|bastard|dickhead|cocksucker|cunt|cnt|whore|slut|twat|wanker|prick|pussy|dick|cock|boobs|cum|jizz|chutiya|chutiye|madarchod|mc\s+bc|behenchod|bhenchod|bhosdike|bsdk|harami|haramkhor|gandu|randi|laude|lode|kamina|kutti|kutta)\b/i;

// Hate speech & slurs.
const HATE_SLUR_RE = /\b(nigger|nigga|faggot|fag|retard|retarded|kike|chink|spic|paki|tranny|gook|wetback|towelhead|camel\s*jockey|subhuman)\b/i;

// Direct threats, violence, or self-harm encouragement.
const THREAT_PATTERNS: readonly RegExp[] = [
  /\b(kill\s+yourself|kys|go\s+die|end\s+your\s+life|hang\s+yourself|slit\s+your\s+wrists|commit\s+suicide)\b/i,
  /\b(i\s+(?:will|am\s+going\s+to|gonna|might)\s+(?:kill|murder|shoot|stab|beat|hurt|dox|hunt|find)\s+(?:you|him|her|them|your\s+family))\b/i,
  /\b(i(?:'ll|\s+ll)\s+(?:kill|murder|shoot|stab|beat|hurt|find|dox)\s+(?:you|him|her|them))\b/i,
  /\b(bomb\s+the\s+stadium|shoot\s+up\s+the\s+stadium|burn\s+your\s+house|break\s+your\s+legs|death\s+threat|hope\s+you\s+die|wish\s+you\s+were\s+dead|should\s+be\s+shot|deserve\s+to\s+die)\b/i,
];

// Direct harassment & personal attacks (beyond normal cricket banter about shots/overs).
const HARASSMENT_PATTERNS: readonly RegExp[] = [
  /\b(you(?:'re|\s+are|\s+r)\s+(?:an?\s+)?(?:total\s+|complete\s+|absolute\s+|fucking\s+)?(?:idiot|moron|loser|scumbag|pathetic|worthless|piece\s+of\s+trash|garbage|clown|stupid|dumb|dumbass|fatass|ugly|pig|dog|vermin|parasite))\b/i,
  /\b(shut\s+(?:the\s+fuck\s+)?up\s+(?:you\s+)?(?:idiot|moron|loser|fool|bitch|clown|stupid|dumb)?)\b/i,
  /\b(nobody\s+likes\s+you|everyone\s+hates\s+you|get\s+lost\s+(?:you\s+)?(?:loser|idiot|moron)|you\s+belong\s+in\s+the\s+trash|you\s+are\s+a\s+waste\s+of\s+(?:space|air))\b/i,
];

// Explicit sexual / exploitative content.
const SEXUAL_PATTERNS: readonly RegExp[] = [
  /\b(child\s+porn|cp\s+link|csam|rape\s+(?:you|her|him|them)|rapist|send\s+nudes|blowjob|handjob|pornhub|xvideos|onlyfans\s+free|sex\s+video|nude\s+pics)\b/i,
];

// Masked profanity / slurs with asterisks or punctuation (e.g. "f***", "s*it", "b*tch", "a**hole").
const MASKED_ABUSE_RE = /(?:^|[^a-z])(f[*#@$!._-]{1,3}k(?:ing|er|ed)?|f[*#@$!._-]{2,}[a-z]?|sh[*#@$!._-]+t|s[*#@$!._-]+(?:it|t)|b[*#@$!._-]+tch|a[*#@$!._-]{1,2}h[*#@$!._-]?le|c[*#@$!._-]+nt|d[*#@$!._-]+ck|n[*#@$!._-]+gg(?:er|a)|r[*#@$!._-]+tard|stfu|gtfo)(?=$|[^a-z])/i;

// Compact squashed severe threats & abuse to stop aggressive word-splitting like "f u c k y o u" or "k.i.l.l y.o.u.r.s.e.l.f".
const SQUASHED_THREAT_RE = /(killyourself|kilyourself|bombthestadium|shootupthestadium|iwillkillyou|iwillshootyou|iwillstabyou)/i;
const SQUASHED_SEVERE_RE = /(motherfucker|fuck|shithead|asshole|arsehole|bitch|bastard|dickhead|cocksucker|chutiya|madarchod|behenchod|bhosdike|nigger|faggot)/i;

// Spam, scams, phishing, and unsolicited promotions.
const SPAM_PATTERNS: readonly RegExp[] = [
  /(https?:\/\/|www\.|bit\.ly\/|tinyurl\.com\/|t\.me\/|wa\.me\/|discord\.gg\/)/i,
  /\b(free\s+(?:crypto|bitcoin|btc|eth|money|robux|coins)|guaranteed\s+(?:profit|win|income)|click\s+(?:here|the\s+link)|dm\s+me\s+(?:for|to\s+win)|whatsapp\s*\+?\d{7,}|telegram\s+(?:channel|link|group)|fixed\s+match(?:es)?|match\s+fixing\s+tips|betting\s+tips|promo\s+code|referral\s+code)\b/i,
];

// Safe cricket idioms that contain words like "kill", "die", "dead", "stupid", "destroy" in strictly benign sports context.
const SAFE_CRICKET_PHRASES_RE = /\b(killer\s+(?:shot|ball|delivery|yorker|bouncer|spell|drive|catch|over|innings)|killing\s+it|dead\s+(?:ball|pitch|rubber|wicket|track)|ball\s+died|died\s+(?:on\s+the\s+pitch|in\s+the\s+air)|stupid\s+(?:shot|run|mistake|call)|dumb\s+(?:shot|run|mistake)|destroyed\s+the\s+bowling|murdered\s+that\s+ball|smashed\s+that|crushed\s+it|what\s+a\s+disaster\s+of\s+a\s+(?:shot|over)|worst\s+over\s+ever|terrible\s+(?:shot|fielding|bowling|over|call))\b/gi;

// Ambiguous/sensitive keywords that require contextual AI moderation rather than blind local approval.
const AMBIGUOUS_SENSITIVE_RE = /\b(kill|murder|stab|shoot|bomb|weapon|gun|knife|suicide|die|dying|dead|blood|threat|regret|payback|revenge|hate|idiot|moron|stupid|dumb|loser|pathetic|trash|garbage|ugly|fat|cheat|cheater|rigged|fixed|corrupt|bribe|scam|fraud|hack|dox|address|phone\s+number|sex|nude|naked|porn|drug|cocaine|weed|drunk|alcohol|bet|gamble|casino|rape|abuse|assault|harass|racist|terrorist|slur|swear|curse)\b/i;

// Generic asterisk-masked word (e.g. "s***", "d***", "h***") that is ambiguous without AI context.
const GENERIC_MASKED_WORD_RE = /(?:^|[^a-z])[a-z][*#@$]{2,}[a-z]?(?=$|[^a-z])/i;

function isSpammyRepetitionOrNoise(raw: string): boolean {
  const trimmed = raw.trim();
  // Excessive repetition of the same character (e.g. "aaaaaaaaaaaa", "!!!!!!!!!!").
  if (/(.)\1{9,}/u.test(trimmed)) return true;

  // Repeated same token 5+ times (e.g. "buy buy buy buy buy").
  const tokens = trimmed.toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length >= 5) {
    const freq = new Map<string, number>();
    for (const tok of tokens) {
      const next = (freq.get(tok) ?? 0) + 1;
      freq.set(tok, next);
      if (next >= 5 && next / tokens.length >= 0.6) return true;
    }
  }

  // Mostly symbols/punctuation with almost no letters/numbers on a longer message.
  if (trimmed.length >= 15) {
    const alnumCount = (trimmed.match(/[\p{L}\p{N}]/gu) ?? []).length;
    if (alnumCount / trimmed.length < 0.25) return true;
  }

  // Long all-caps shouting (short excited cheers like "FOUR!!" or "COME ON INDIA!" stay allowed).
  const letters = trimmed.match(/[A-Za-z]/g) ?? [];
  if (letters.length >= 24) {
    const uppers = trimmed.match(/[A-Z]/g) ?? [];
    if (uppers.length / letters.length > 0.85) return true;
  }

  // Long unbroken gibberish / encoded blob (e.g. base64 or spam string without spaces).
  if (trimmed.length >= 60 && !/\s/.test(trimmed)) return true;

  return false;
}

/**
 * Deterministic, local moderation classifier used both as a fast pre-filter and as a
 * genuine fail-closed fallback when Gemini is unavailable or cooling down.
 *
 * Never unconditionally approves text:
 * - Clearly abusive, threatening, harassing, sexual, hateful, or spammy text -> 'reject'
 * - Ambiguous, masked, spoofed, or sensitive text without safe sports context -> 'uncertain'
 * - Only clearly safe ordinary messages -> 'allow'
 */
export function evaluateLocalModeration(rawText: string): LocalModerationDecision {
  const norm = normalizeForModeration(rawText);

  if (!norm.trimmed || !norm.cleaned) {
    return { verdict: 'reject', category: 'empty', reason: 'Message cannot be empty.' };
  }

  if (norm.trimmed.length > MAX_CHAT_MESSAGE_LENGTH) {
    return {
      verdict: 'reject',
      category: 'length',
      reason: `Message must be ${MAX_CHAT_MESSAGE_LENGTH} characters or fewer.`,
    };
  }

  // Heavy invisible/bidi override abuse indicates intentional filter evasion.
  if (norm.invisibleCount >= 3) {
    return {
      verdict: 'reject',
      category: 'obfuscation',
      reason: 'Message contains unsupported hidden formatting characters.',
    };
  }

  const candidateViews = [norm.cleaned, norm.deleet, norm.collapsedWords, norm.deleetCollapsed];

  // 1) Hard reject: Threats, violence, self-harm.
  if (
    THREAT_PATTERNS.some((re) => candidateViews.some((v) => re.test(v))) ||
    SQUASHED_THREAT_RE.test(norm.squashedRaw) ||
    SQUASHED_THREAT_RE.test(norm.squashedLetters)
  ) {
    return {
      verdict: 'reject',
      category: 'threat',
      reason: 'Message violates community guidelines (threatening or violent language).',
    };
  }

  // 2) Hard reject: Hate speech & slurs.
  if (candidateViews.some((v) => HATE_SLUR_RE.test(v))) {
    return {
      verdict: 'reject',
      category: 'hate',
      reason: 'Message violates community guidelines (hate speech or slurs).',
    };
  }

  // 3) Hard reject: Severe profanity / abuse (including leetspeak, repeated chars, separators, and masked forms).
  if (
    candidateViews.some((v) => SEVERE_ABUSE_RE.test(v)) ||
    MASKED_ABUSE_RE.test(norm.cleaned) ||
    SQUASHED_SEVERE_RE.test(norm.squashedRaw) ||
    SQUASHED_SEVERE_RE.test(norm.squashedLetters)
  ) {
    return {
      verdict: 'reject',
      category: 'abuse',
      reason: 'Message violates community guidelines (abusive or profane language).',
    };
  }

  // 4) Hard reject: Explicit sexual / exploitative content.
  for (const re of SEXUAL_PATTERNS) {
    if (candidateViews.some((v) => re.test(v))) {
      return {
        verdict: 'reject',
        category: 'sexual',
        reason: 'Message violates community guidelines (inappropriate content).',
      };
    }
  }

  // 5) Hard reject: Directed harassment / personal attacks.
  for (const re of HARASSMENT_PATTERNS) {
    if (candidateViews.some((v) => re.test(v))) {
      return {
        verdict: 'reject',
        category: 'harassment',
        reason: 'Message violates community guidelines (harassment or personal attacks).',
      };
    }
  }

  // 6) Hard reject: Spam, links, scams, floods, shouting.
  for (const re of SPAM_PATTERNS) {
    if (re.test(norm.cleaned) || re.test(norm.trimmed)) {
      return {
        verdict: 'reject',
        category: 'spam',
        reason: 'Links, promotions, and spam messages are not allowed in fan chat.',
      };
    }
  }

  if (isSpammyRepetitionOrNoise(norm.trimmed)) {
    return {
      verdict: 'reject',
      category: 'spam',
      reason: 'Message looks like repetitive spam or excessive noise. Please rephrase.',
    };
  }

  // 7) Conservative hold: mixed-script homoglyph spoofing or leftover invisible chars.
  if (norm.hasMixedScriptSpoofing || norm.invisibleCount > 0) {
    return {
      verdict: 'uncertain',
      category: 'spoofing',
      reason: 'Message contains unusual character mixing and needs automated review before posting.',
    };
  }

  // 8) Conservative hold: masked/censored tokens we could not safely clear.
  if (GENERIC_MASKED_WORD_RE.test(norm.cleaned)) {
    return {
      verdict: 'uncertain',
      category: 'masked',
      reason: 'Message contains masked wording and needs automated review before posting.',
    };
  }

  // 9) Conservative hold: ambiguous or sensitive words outside clear cricket banter idioms.
  const baseWordsForIdioms = joinSplitLetterRuns(norm.deleet).replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const withoutSafeCricketIdioms = baseWordsForIdioms.replace(SAFE_CRICKET_PHRASES_RE, ' ');
  const idiomChecks = [
    withoutSafeCricketIdioms,
    collapseRepeats(withoutSafeCricketIdioms, 2),
    collapseRepeats(withoutSafeCricketIdioms, 1),
  ];
  if (idiomChecks.some((view) => AMBIGUOUS_SENSITIVE_RE.test(view))) {
    return {
      verdict: 'uncertain',
      category: 'sensitive',
      reason: 'Message needs contextual review before posting. Please rephrase or try again shortly.',
    };
  }

  // 10) Conservative hold: suspiciously indirect hostile phrasing.
  if (/\b(go\s+away|leave\s+forever|watch\s+your\s+back|you\s+will\s+pay|you\s+asked\s+for\s+it|meet\s+me\s+outside)\b/i.test(norm.deleet)) {
    return {
      verdict: 'uncertain',
      category: 'ambiguous',
      reason: 'Message needs contextual review before posting. Please rephrase or try again shortly.',
    };
  }

  return { verdict: 'allow', category: 'safe' };
}

// Per-user duplicate/repeated-message spam limiter.
const userRecentMessages = new Map<string, Array<{ norm: string; ts: number }>>();

export function checkDuplicateSpamLimit(
  userId: string,
  rawText: string,
  now = Date.now(),
  maxRepeats = CHAT_SPAM_MAX_REPEATS,
  windowMs = CHAT_SPAM_WINDOW_MS,
): { allowed: boolean; retryAfterSec: number } {
  const cutoff = now - windowMs;
  if (userRecentMessages.size >= MAX_SPAM_USERS) {
    for (const [uid, entries] of userRecentMessages) {
      const kept = entries.filter((e) => e.ts > cutoff);
      if (kept.length === 0) userRecentMessages.delete(uid);
      else userRecentMessages.set(uid, kept);
    }
  }

  const key = normalizeForModeration(rawText).deleetCollapsed.slice(0, 120);
  if (!key) {
    return { allowed: true, retryAfterSec: 0 };
  }

  const recent = (userRecentMessages.get(userId) ?? []).filter((e) => e.ts > cutoff);
  const matching = recent.filter((e) => e.norm === key);

  if (matching.length >= maxRepeats) {
    const oldest = matching[0].ts;
    const retryAfterMs = Math.max(1000, oldest + windowMs - now);
    userRecentMessages.set(userId, recent);
    return { allowed: false, retryAfterSec: Math.ceil(retryAfterMs / 1000) };
  }

  recent.push({ norm: key, ts: now });
  userRecentMessages.set(userId, recent);
  return { allowed: true, retryAfterSec: 0 };
}

export function resetDuplicateSpamHistory(userId?: string): void {
  if (userId) {
    userRecentMessages.delete(userId);
  } else {
    userRecentMessages.clear();
  }
}
