// Case-, accent- and final-sigma-insensitive Greek matching.
const foldCache = new Map<string, string>();
export function fold(s: string | null | undefined): string {
  if (!s) return "";
  let out = foldCache.get(s);
  if (out !== undefined) return out;
  out = s.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("el").replace(/ς/g, "σ");
  if (foldCache.size > 50_000) foldCache.clear();
  foldCache.set(s, out);
  return out;
}

// Greeklish: a Greek name and a Latin query fold to one rough Latin key, so «syntagma», «sintagma» and
// «Σύνταγμα» are one. Sounds written in more than one way fold to one letter (η ι υ ει οι → i, ω → o,
// αι → e, θ th → q (not 8: «8η» is a number), χ ch h x ξ ks → x, β b μπ mp → v, ντ nt δ → d, γγ γκ ng → g); double letters are one.
// Rough on purpose: a few more names match, never fewer.
const GREEK: Record<string, string> = {
  α: "a", β: "v", γ: "g", δ: "d", ε: "e", ζ: "z", η: "i", θ: "th", ι: "i", κ: "k", λ: "l", μ: "m", ν: "n", ξ: "ks",
  ο: "o", π: "p", ρ: "r", σ: "s", τ: "t", υ: "y", φ: "f", χ: "ch", ψ: "ps", ω: "o",
};
const LATIN: Record<string, string> = {
  th: "q", ch: "x", kh: "x", ks: "x", ph: "f", gh: "g", dh: "d", ou: "u", au: "av", eu: "ev", ai: "e", ei: "i", oi: "i",
  mp: "v", mb: "v", nt: "d", gg: "g", gk: "g", ng: "g", b: "v", c: "k", h: "x", w: "o", y: "i",
};
const LATIN_RE = new RegExp(Object.keys(LATIN).sort((a, b) => b.length - a.length).join("|"), "g");
// Doubled letters in the query may be intentional («zoo», «syntagmaaa»): only then keep them in both keys.
// On fold(query.trim()): a doubled Latin vowel, any letter three or more times, or one letter typed twice.
export function keepsDoubles(query: string): boolean {
  const q = fold(query.trim());
  if (/([aeiouy])\1/.test(q)) return true;
  if (/(\p{L})\1\1+/u.test(q)) return true;
  return /^(\p{L})\1$/u.test(q);
}

const keys = new Map<string, string>();
const doubledKeys = new Map<string, string>();
export function greeklish(s: string, doubles = false): string {
  const cache = doubles ? doubledKeys : keys;
  let k = cache.get(s);
  if (k != null) return k;
  k = fold(s)
    .replace(/[αε]υ|ου/g, d => GREEK[d[0]] + "u")            // the υ of αυ ευ ου is not an i
    .replace(/[α-ω]/g, c => GREEK[c] ?? c)
    .replace(/ph/g, "f")
    .replace(/([ae])f(?=[^aeiouy\s])/g, "$1v")                // «efkarpia» = «eukarpia»
    .replace(LATIN_RE, d => LATIN[d]);
  if (!doubles) k = k.replace(/(\p{L})\1+/gu, "$1");
  if (cache.size > 50_000) cache.clear();
  cache.set(s, k);
  return k;
}

// A query with a Latin letter is matched by its Greeklish key.
export const hasLatin = (q: string) => /[a-z]/i.test(q);

// What a last typed letter may still become with the next one («syn» may be «synt», ΣΥΝΤ = sid).
const PAIR_START: Record<string, string[]> = {
  n: ["d", "g"], m: ["v"], o: ["u", "i"], a: ["e"], e: ["i"], t: ["q"], c: ["x"], k: ["x"], p: ["f", "v"], f: ["v"],
};
// The keys of a query being typed: its own, and those its last letter may still turn into.
export function greeklishKeys(query: string): string[] {
  const q = fold(query.trim()), doubles = keepsDoubles(query), full = greeklish(q, doubles), next = PAIR_START[q.slice(-1)];
  // «aph» may go on as «aphr» (ΑΦΡ = avr) or «aphi» (ΑΦΙ = afi).
  const out = /[ae]f$/.test(full) ? [full, full.slice(0, -1) + "v"] : [full];
  if (!next) return midWord(out);
  const head = greeklish(q.slice(0, -1), doubles);
  return midWord([...out, head + greeklish(q.slice(-1), doubles), ...next.map(c => head + c)]);
}

// A query typed from the middle of a word may start with the second half of ντ μπ γκ: «tagma» is in
// ΣΥΝΤΑΓΜΑ (sidagma) as «dagma».
const SECOND_HALF: Record<string, string> = { t: "d", p: "v", k: "g" };
const midWord = (keys: string[]) =>
  [...new Set([...keys, ...keys.filter(k => SECOND_HALF[k[0]]).map(k => SECOND_HALF[k[0]] + k.slice(1))])];

const LATIN_WORD_RE = /\b[A-Za-z]{3,}\b/g;

/** Builds a greeklish-key -> accented Greek word map from words of length >= 3. */
export function buildGreeklishDict(words: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const w of words) {
    if (w.length < 3) continue;
    const key = greeklish(w);
    if (!out.has(key)) out.set(key, w);
  }
  return out;
}

/** Converts Latin tokens (length >= 3) in query to Greek using dict (keyed by greeklish).
 *  Preserves numbers, punctuation and Greek tokens. Returns null if nothing changed. */
export function greeklishToGreekQuery(query: string, dict: Map<string, string>): string | null {
  if (!dict.size) return null;
  let changed = false;
  const out = query.replace(LATIN_WORD_RE, tok => {
    const hit = dict.get(greeklish(tok));
    if (!hit) return tok;
    changed = true;
    return hit;
  });
  return changed ? out : null;
}

/** A bounded Damerau-Levenshtein distance on already-folded strings. Transposition counts as one edit. */
export function damerauLevenshteinFolded(a: string, b: string, max = 1): number {
  if (a === b) return 0;
  if (max <= 0) return max + 1;
  const al = a.length, bl = b.length;
  const diff = al - bl;
  if (diff > max || diff < -max) return max + 1;
  if (max === 1) {
    const minLen = al < bl ? al : bl;
    let i = 0;
    while (i < minLen && a.charCodeAt(i) === b.charCodeAt(i)) i++;
    if (diff === 0) {
      let j = i + 1;
      if (j < al && a.charCodeAt(i) === b.charCodeAt(j) && a.charCodeAt(j) === b.charCodeAt(i)) j++;
      while (j < al && a.charCodeAt(j) === b.charCodeAt(j)) j++;
      return j === al ? 1 : 2;
    }
    if (diff === 1) {
      while (i < bl && a.charCodeAt(i + 1) === b.charCodeAt(i)) i++;
      return i === bl ? 1 : 2;
    }
    while (i < al && a.charCodeAt(i) === b.charCodeAt(i + 1)) i++;
    return i === al ? 1 : 2;
  }
  const prev = Array.from({ length: bl + 1 }, (_, i) => i);
  const prevPrev = [...prev];
  for (let i = 1; i <= al; i++) {
    const row = [i];
    let best = row[0];
    for (let j = 1; j <= bl; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      let v = Math.min(row[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a.charCodeAt(i - 1) === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === b.charCodeAt(j - 1)) {
        v = Math.min(v, prevPrev[j - 2] + 1);
      }
      row[j] = v; best = Math.min(best, v);
    }
    if (best > max) return max + 1;
    prevPrev.splice(0, prevPrev.length, ...prev);
    prev.splice(0, prev.length, ...row);
  }
  return prev[bl];
}

/** A bounded Damerau-Levenshtein distance. Transposition counts as one edit. */
export function damerauLevenshtein(a: string, b: string, max = 1): number {
  return damerauLevenshteinFolded(fold(a), fold(b), max);
}

export type SearchTokens = { text: string; mode?: string; direction?: string };
const MODES: Record<string, string> = { μετρο: "metro", μετρό: "metro", metro: "metro", λεωφορειο: "bus", λεωφορείο: "bus", bus: "bus", τραμ: "tram", tram: "tram", προαστιακος: "suburban", προαστιακός: "suburban" };
/** Extracts optional mode and direction words while preserving the name query. */
export function parseSearchTokens(query: string): SearchTokens {
  const words = query.trim().split(/\s+/).filter(Boolean), rest: string[] = [];
  let mode: string | undefined, direction: string | undefined;
  for (let i = 0; i < words.length; i++) {
    const w = fold(words[i]);
    if (!mode && MODES[w]) { mode = MODES[w]; continue; }
    if (!direction && (w === "προσ" || w === "pros")) { direction = words[++i] ?? ""; continue; }
    rest.push(words[i]);
  }
  return { text: rest.join(" "), mode, direction };
}
