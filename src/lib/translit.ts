// Greek → Latin (ELOT-743 readable) stop names: a fallback when /v2 has no name_en, or for
// matching a Latin title against the Greek name. Pure, no Svelte.

import { fold } from "./search";

const SINGLE: Record<string, string> = {
  α: "a", β: "v", γ: "g", δ: "d", ε: "e", ζ: "z", η: "i", θ: "th", ι: "i", κ: "k", λ: "l", μ: "m",
  ν: "n", ξ: "x", ο: "o", π: "p", ρ: "r", σ: "s", ς: "s", τ: "t", υ: "y", φ: "f", χ: "ch", ψ: "ps", ω: "o",
};
const UNVOICED = new Set(["θ", "κ", "ξ", "π", "σ", "ς", "τ", "φ", "χ", "ψ"]);
const GREEK = /^[\u0391-\u03c9]$/u;
const WORD_CHAR = /[\p{L}\p{N}]/u;

// Strip tonos/dialytika, then walk the Greek letters with the ELOT-743 digraphs and readable
// context rules: αυ/ευ/ηυ → av/ev/iv before a voiced sound, af/ef/if otherwise; μπ/ντ/γκ → b/d/g
// at a word start and mp/nt/gk inside; γγ → ng; τσ/τζ → ts/tz; ου → ou. Title-case each word.
export function transliterateStop(greek: string): string {
  const src = greek.normalize("NFD").replace(/\p{M}/gu, "");
  if (!/[\u0391-\u03c9]/.test(src)) return greek.trim();
  let out = "", wordStart = true;
  const cap = (s: string) => (wordStart && s ? s[0].toUpperCase() + s.slice(1) : s);
  for (let i = 0; i < src.length;) {
    const ch = src[i];
    if (GREEK.test(ch)) {
      const a = ch.toLocaleLowerCase("el");
      const b = i + 1 < src.length && GREEK.test(src[i + 1]) ? src[i + 1].toLocaleLowerCase("el") : "";
      const c = i + 2 < src.length && GREEK.test(src[i + 2]) ? src[i + 2].toLocaleLowerCase("el") : "";
      const pair = a + b;
      let roman = "";
      if (pair === "ου") { roman = "ou"; i += 2; }
      else if (pair === "αυ" || pair === "ευ" || pair === "ηυ") {
        const f = !c || UNVOICED.has(c);
        roman = (SINGLE[a] ?? a) + (f ? "f" : "v");
        i += 2;
      }
      else if (pair === "μπ") { roman = wordStart ? "b" : "mp"; i += 2; }
      else if (pair === "ντ") { roman = wordStart ? "d" : "nt"; i += 2; }
      else if (pair === "γκ") { roman = wordStart ? "g" : "gk"; i += 2; }
      else if (pair === "γγ") { roman = "ng"; i += 2; }
      else if (pair === "τσ") { roman = "ts"; i += 2; }
      else if (pair === "τζ") { roman = "tz"; i += 2; }
      else if (pair === "υι") { roman = "yi"; i += 2; }
      else { roman = SINGLE[a] ?? a; i += 1; }
      out += cap(roman);
      wordStart = false;
      continue;
    }
    out += ch;
    if (WORD_CHAR.test(ch)) wordStart = false;
    else if (ch !== "'" && ch !== "’") wordStart = true;
    i += 1;
  }
  return out.trim();
}

// The stop's English name: the server's name_en when it is set and not just the Greek name again,
// otherwise the readable transliteration.
export function stopEnglishName(greek: string, nameEn?: string | null): string {
  const en = (nameEn ?? "").trim();
  if (en && fold(en) !== fold(greek.trim())) return en;
  return transliterateStop(greek);
}
