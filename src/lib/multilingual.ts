/**
 * Multilingual Query Normalizer, Devanagari Transliterator & Hinglish Intent Helper.
 * Ensures Devanagari queries (e.g. "रवीन्द्रनाथ के नाटक"), phonetic Romanized Hindi
 * variants ("Rabindranath Ke Natak" vs "Ravindra Ke Natak"), and conversational
 * Hinglish requests ("Mujhe Python ki Books Chaiye") map cleanly onto the catalog index.
 */

export const ENGLISH_STOPWORDS = new Set([
  "i", "want", "books", "book", "on", "in", "of", "for", "to", "the", "a", "an",
  "and", "or", "with", "by", "from", "any", "some", "suggest", "recommend",
  "find", "search", "me", "give", "show", "related", "about", "there", "are",
  "how", "many", "publications", "publication", "student", "students", "please",
  "need", "looking", "author", "published", "want", "good", "best",
]);

export const HINGLISH_STOPWORDS = new Set([
  "mujhe", "mujhko", "mere", "meri", "mera", "humko", "hame", "hamein",
  "chahiye", "chaiye", "chahie", "chaahiye", "chahiyen",
  "ki", "ka", "ke", "ko", "se", "me", "mein", "par", "pe", "per", "tak",
  "aur", "ya", "hai", "hain", "ho", "tha", "thi", "the",
  "kya", "kaun", "kitna", "kitni", "kitne",
  "batao", "bataiye", "dikhao", "dikhaiye", "do", "de", "dena", "dijiye",
  "koi", "kuch", "acchi", "achi", "achhi", "badhiya", "badiya",
  "liye", "wala", "wali", "wale", "baare", "bare", "pls",
  "kitab", "kitaab", "kitaben", "kitabein", "kitaabein", "pustak", "pustaken",
]);

export const DEVANAGARI_STOPWORDS = new Set([
  "मुझे", "मुझको", "मेरा", "मेरी", "मेरे", "हमको", "हमें",
  "चाहिए", "चाहिये", "की", "के", "का", "को", "से", "में", "पर",
  "और", "या", "है", "हैं", "हो", "था", "थी", "थे",
  "क्या", "कौन", "कितना", "कितनी", "कितने",
  "बताओ", "बताइए", "दिखाओ", "दिखाइए", "दो", "दीजिए",
  "कोई", "कुछ", "अच्छी", "लिए", "वाला", "वाली", "वाले", "बारे",
  "किताब", "किताबें", "पुस्तक", "पुस्तकें",
]);

export const ABBREVIATION_MAP: Record<string, string> = {
  cs: "computer science",
  cse: "computer science engineering",
  ds: "data structures",
  dsa: "data structures algorithms",
  algo: "algorithms",
  algos: "algorithms",
  ml: "machine learning",
  ai: "artificial intelligence",
  dl: "deep learning",
  dbms: "database management systems",
  os: "operating systems",
  cn: "computer networks",
  py: "python programming",
  cpp: "c++ programming",
  oop: "object oriented programming",
  btech: "btech undergraduate textbook",
  mtech: "mtech graduate reference",
  mech: "mechanical engineering",
  eee: "electrical engineering",
  ece: "electronics communication engineering",
  chem: "chemistry chemical engineering",
  math: "mathematics",
  stats: "statistics",
  quantum: "quantum mechanics information processing",
  fem: "finite element method",
};

/**
 * Semantic bridge from Hindi/Sanskrit literary & academic genre terms to English
 * MARC subject headings & embeddings (used for semantic vectors & GraphRAG).
 */
export const HINDI_CONCEPT_HINTS: Record<string, string[]> = {
  natak: ["plays", "drama", "theatre"],
  katha: ["short stories", "fiction", "literature"],
  kahani: ["short stories", "fiction"],
  kavita: ["poetry", "poems"],
  kavya: ["poetry", "hindi literature"],
  upanyas: ["novel", "fiction"],
  itihas: ["history"],
  vigyan: ["science"],
  ganit: ["mathematics"],
  bhautiki: ["physics"],
  rasayan: ["chemistry"],
  arthshastra: ["economics"],
  samajshastra: ["sociology"],
  manovigyan: ["psychology"],
  darshan: ["philosophy"],
  sangeet: ["music"],
  paryavaran: ["environment", "ecology"],
  vyakaran: ["grammar"],
  bhasha: ["language", "linguistics"],
  rabindranath: ["tagore"],
  ravindranath: ["tagore"],
};

const DEVANAGARI_REGEX = /[\u0900-\u097F]/;

const DEVANAGARI_VOWELS: Record<string, string> = {
  "अ": "a", "आ": "a", "इ": "i", "ई": "i", "उ": "u", "ऊ": "u",
  "ऋ": "ri", "ए": "e", "ऐ": "ai", "ओ": "o", "औ": "au", "ऑ": "o", "ऍ": "e",
};

const DEVANAGARI_MATRAS: Record<string, string> = {
  "ा": "a", "ि": "i", "ी": "i", "ु": "u", "ू": "u",
  "ृ": "ri", "े": "e", "ै": "ai", "ो": "o", "ौ": "au", "ॉ": "o", "ॅ": "e",
};

const DEVANAGARI_CONSONANTS: Record<string, string> = {
  "क": "k", "ख": "kh", "ग": "g", "घ": "gh", "ङ": "n",
  "च": "ch", "छ": "chh", "ज": "j", "झ": "jh", "ञ": "n",
  "ट": "t", "ठ": "th", "ड": "d", "ढ": "dh", "ण": "n",
  "त": "t", "थ": "th", "द": "d", "ध": "dh", "न": "n",
  "प": "p", "फ": "ph", "ब": "b", "भ": "bh", "म": "m",
  "य": "y", "र": "r", "ल": "l", "व": "v",
  "श": "sh", "ष": "sh", "स": "s", "ह": "h",
  "क़": "q", "ख़": "kh", "ग़": "gh", "ज़": "z", "ड़": "d", "ढ़": "dh", "फ़": "f",
};

const VIRAMA = "्";
const NUKTA = "़";

export function containsDevanagari(text: string): boolean {
  return DEVANAGARI_REGEX.test(text);
}

/**
 * Extracts Unicode words keeping Devanagari combining signs intact together with ASCII tokens.
 */
export function tokenizeUnicode(text: string, minLen = 1): string[] {
  const matches = text.toLowerCase().match(/[\u0900-\u097Fa-z0-9+]+/gi) ?? [];
  return matches.filter((t) => t.length >= minLen);
}

export function isQueryStopword(token: string): boolean {
  const t = token.toLowerCase().trim();
  return (
    ENGLISH_STOPWORDS.has(t) ||
    HINGLISH_STOPWORDS.has(t) ||
    DEVANAGARI_STOPWORDS.has(t)
  );
}

/**
 * Normalizes Devanagari nasal conjuncts (न्+द / म्+प -> anusvara) for variant-tolerant matching.
 */
export function normalizeDevanagariNasal(word: string): string {
  return word
    .replace(/(?:\u0928|\u0923)\u094D(?=[\u0924-\u0927])/g, "ं")
    .replace(/\u092E\u094D(?=[\u092A-\u092D])/g, "ं")
    .replace(/\u0901/g, "ं");
}

/**
 * Algorithmic Devanagari -> colloquial Hindi Romanization with word-final schwa deletion.
 */
export function transliterateDevanagariWord(word: string): string {
  const chars = Array.from(word);
  let out = "";
  let i = 0;
  let hadPrevVirama = false;
  let vowelsSeen = 0;

  while (i < chars.length) {
    let ch = chars[i];
    if (i + 1 < chars.length && chars[i + 1] === NUKTA && DEVANAGARI_CONSONANTS[ch + NUKTA]) {
      ch = ch + NUKTA;
      i += 1;
    }

    if (DEVANAGARI_VOWELS[ch]) {
      out += DEVANAGARI_VOWELS[ch];
      vowelsSeen += 1;
      hadPrevVirama = false;
    } else if (DEVANAGARI_CONSONANTS[ch]) {
      const c = DEVANAGARI_CONSONANTS[ch];
      const next = chars[i + 1];
      if (next === VIRAMA) {
        out += c;
        i += 1;
        hadPrevVirama = true;
      } else if (next && DEVANAGARI_MATRAS[next]) {
        out += c + DEVANAGARI_MATRAS[next];
        i += 1;
        vowelsSeen += 1;
        hadPrevVirama = false;
      } else {
        const atEnd =
          i === chars.length - 1 ||
          (i + 1 === chars.length - 1 &&
            (chars[i + 1] === "ं" || chars[i + 1] === "ँ" || chars[i + 1] === "ः"));
        if (atEnd && (out.length > 0 || vowelsSeen > 0) && !hadPrevVirama) {
          out += c;
        } else {
          out += c + "a";
          vowelsSeen += 1;
        }
        hadPrevVirama = false;
      }
    } else if (ch === "ं" || ch === "ँ") {
      const next = chars[i + 1] || "";
      const nextC = DEVANAGARI_CONSONANTS[next] || "";
      out += /^[pb]h?$|^m$/.test(nextC) ? "m" : "n";
      hadPrevVirama = false;
    } else if (ch === "ः") {
      out += "h";
    } else if (ch === "\u200d" || ch === "\u200c") {
      // zero-width joiners ignored
    } else if (/[a-z0-9]/i.test(ch)) {
      out += ch.toLowerCase();
    }
    i += 1;
  }

  return out;
}

/**
 * Generates phonetic variants for an Indic/Romanized Hindi token (e.g.
 * "रवीन्द्रनाथ" <-> "ravindranath" <-> "rabindranath" <-> "ravindra" <-> "rabindra").
 */
export function expandIndicTokenVariants(
  token: string,
  treatAsIndicRoman: boolean
): string[] {
  const lower = token.toLowerCase().trim();
  if (!lower) return [];

  const out = new Set<string>([lower]);

  const addIndicRomanForms = (roman: string) => {
    const clean = roman
      .replace(/aa/g, "a")
      .replace(/ee/g, "i")
      .replace(/ii/g, "i")
      .replace(/oo/g, "u")
      .replace(/uu/g, "u");
    if (clean.length >= 2) out.add(clean);

    const swapBV = (w: string): string[] => {
      const res: string[] = [w];
      if (w.includes("v")) res.push(w.replace(/v/g, "b"));
      if (w.includes("w")) res.push(w.replace(/w/g, "b"));
      if (w.includes("b")) res.push(w.replace(/b/g, "v"));
      return res;
    };

    for (const base of [roman, clean]) {
      for (const variant of swapBV(base)) {
        if (variant.length >= 2) out.add(variant);
        // Handle compound honorific suffix "-nath" (e.g. Ravindra <-> Ravindranath / Rabindranath)
        if (variant.endsWith("nath") && variant.length >= 8) {
          out.add(variant.slice(0, -4));
        } else if (/(?:ravindra|rabindra)$/.test(variant)) {
          out.add(`${variant}nath`);
        }
      }
    }
  };

  if (containsDevanagari(lower)) {
    const nasalNorm = normalizeDevanagariNasal(lower);
    if (nasalNorm !== lower) out.add(nasalNorm);
    const roman = transliterateDevanagariWord(lower);
    if (roman.length >= 2) {
      out.add(roman);
      addIndicRomanForms(roman);
    }
  } else if (
    treatAsIndicRoman ||
    /^(?:ravindr|rabindr)/.test(lower) ||
    /(?:natak|nath|chandra|bharati|sangeet|lekhankan)$/.test(lower)
  ) {
    addIndicRomanForms(lower);
  }

  return Array.from(out);
}

export interface MultilingualAnalysis {
  hasDevanagari: boolean;
  hasHinglish: boolean;
  rawTokens: string[];
  coreTokens: string[];
  bm25Terms: string[];
  conceptHints: string[];
  semanticQuery: string;
  enhancedQuery: string | null;
  enhancementReason: string | null;
  queryTermGroups: string[][];
}

export function analyzeMultilingualQuery(rawQuery: string): MultilingualAnalysis {
  const trimmed = rawQuery.trim();
  const hasDevanagari = containsDevanagari(trimmed);
  const rawTokens = tokenizeUnicode(trimmed, 1);

  const hasHinglish =
    !hasDevanagari &&
    rawTokens.some(
      (t) =>
        HINGLISH_STOPWORDS.has(t) ||
        HINDI_CONCEPT_HINTS[t] !== undefined ||
        /^(?:ravindr|rabindr)/.test(t)
    );

  const nonStop = rawTokens.filter((t) => t.length >= 2 && !isQueryStopword(t));
  const coreTokens = nonStop.length > 0 ? nonStop : rawTokens.filter((t) => t.length >= 2);

  const treatAsIndicRoman = hasDevanagari || hasHinglish;
  const bm25Set = new Set<string>();
  const semanticTokens: string[] = [];
  const conceptHintSet = new Set<string>();
  const queryTermGroups: string[][] = [];

  for (const tok of coreTokens) {
    if (ABBREVIATION_MAP[tok]) {
      const expandedWords = ABBREVIATION_MAP[tok].split(/\s+/);
      for (const ew of expandedWords) {
        bm25Set.add(ew);
        semanticTokens.push(ew);
      }
      queryTermGroups.push([tok, ...expandedWords]);
      continue;
    }

    const variants = expandIndicTokenVariants(tok, treatAsIndicRoman);
    const group = new Set<string>(variants);

    for (const v of variants) {
      bm25Set.add(v);
      if (!containsDevanagari(v)) {
        semanticTokens.push(v);
      }
      const hints = HINDI_CONCEPT_HINTS[v];
      if (hints) {
        for (const h of hints) {
          conceptHintSet.add(h);
          semanticTokens.push(h);
        }
      }
    }

    queryTermGroups.push(Array.from(group));
  }

  const conceptHints = Array.from(conceptHintSet);
  const dedupSemantic = Array.from(new Set(semanticTokens));
  const semanticQuery =
    dedupSemantic.length > 0 ? dedupSemantic.join(" ") : trimmed;

  // Build helpful enhancedQuery for conversational Hinglish / Indic queries
  let enhancedQuery: string | null = null;
  let enhancementReason: string | null = null;

  const hasHinglishFraming = rawTokens.some(
    (t) => HINGLISH_STOPWORDS.has(t) || DEVANAGARI_STOPWORDS.has(t)
  );
  if ((hasHinglishFraming || hasDevanagari) && coreTokens.length > 0) {
    const cleanLatinWords = coreTokens.flatMap((tok) => {
      if (ABBREVIATION_MAP[tok]) return ABBREVIATION_MAP[tok].split(/\s+/);
      if (containsDevanagari(tok)) {
        const roman = transliterateDevanagariWord(tok);
        const swapped = roman.includes("v") ? roman.replace(/v/g, "b") : roman;
        return swapped ? [swapped] : [tok];
      }
      return [tok];
    });
    const candidate = Array.from(new Set(cleanLatinWords)).join(" ").trim();
    if (candidate && candidate.toLowerCase() !== trimmed.toLowerCase()) {
      enhancedQuery = candidate;
      enhancementReason = hasDevanagari
        ? "Transliterated Devanagari script & preserved Hindi catalog terms"
        : "Normalized Hinglish phrasing to core library search terms";
    }
  }

  return {
    hasDevanagari,
    hasHinglish,
    rawTokens,
    coreTokens,
    bm25Terms: Array.from(bm25Set),
    conceptHints,
    semanticQuery,
    enhancedQuery,
    enhancementReason,
    queryTermGroups,
  };
}
