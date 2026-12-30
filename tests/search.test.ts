import { describe, expect, it } from "vitest";
import { damerauLevenshtein, damerauLevenshteinFolded, fold, greeklish, greeklishKeys, hasLatin, keepsDoubles } from "../src/lib/search";

// The Greek name and the Greeklish query fold to one key; a query matches the names whose key holds its own.
const same = (greek: string, ...latin: string[]) => {
  for (const q of latin) expect(greeklish(q), `${q} ~ ${greek}`).toBe(greeklish(greek));
};

describe("greeklish", () => {
  it("matches the common spellings of a Greek name", () => {
    same("Σύνταγμα", "syntagma", "sintagma", "SYNTAGMA");
    same("Κηφισιά", "kifisia", "kifissia", "kifisia");
    same("Θησείο", "thiseio", "thisio");
    expect(greeklish("8η ΨΥΧΙΚΟΥ").startsWith(greeklish("thi"))).toBe(false);   // a number, not θ
    same("Χαλάνδρι", "chalandri", "halandri", "xalandri");
    same("Ομόνοια", "omonoia", "omonia");
    same("Πειραιάς", "peiraias", "pireas", "piraias");
    same("Ευαγγελισμός", "evaggelismos", "evangelismos", "euaggelismos");
    same("Αμπελόκηποι", "ampelokipoi", "abelokipi", "ambelokipoi");
    same("Βύρωνας", "vyronas", "vironas", "byronas");
    same("Ψυχικό", "psychiko", "psixiko");
    same("Εξάρχεια", "exarcheia", "eksarxeia", "exarxia");
    same("Μοσχάτο", "moschato", "mosxato");
    same("Ευκαρπία", "efkarpia", "eukarpia");
    same("Ντάβαρη", "davari", "ntavari");
    same("Γλυφάδα", "glyfada", "glifada");
    same("Μουσείο", "mouseio", "musio");
    same("Αφροδίτης", "afroditis", "aphroditis");
  });
  it("finds the name while it is typed, also when the last letter starts a pair (nt, mp, ou...)", () => {
    const finds = (name: string, typed: string) => greeklishKeys(typed).some(k => greeklish(name).startsWith(k));
    for (const [name, word] of [["ΣΥΝΤΑΓΜΑ", "syntagma"], ["ΑΜΠΕΛΟΚΗΠΟΙ", "ampelokipoi"], ["ΜΟΥΣΕΙΟ", "mouseio"],
      ["ΘΗΣΕΙΟ", "thiseio"], ["ΧΑΛΑΝΔΡΙ", "chalandri"], ["ΕΥΑΓΓΕΛΙΣΜΟΣ", "evangelismos"], ["ΑΦΡΟΔΙΤΗΣ", "aphroditis"],
      ["ΑΦΙΔΝΕΣ", "aphidnes"], ["ΑΦΙΔΝΕΣ", "afidnes"], ["ΕΥΚΑΡΠΙΑ", "efkarpia"]] as const)
      for (let n = 1; n <= word.length; n++) expect(finds(name, word.slice(0, n)), `${word.slice(0, n)} ~ ${name}`).toBe(true);
  });
  it("finds a Latin query from the middle of a word: its first letter may be the second half of nt, mp, gk", () => {
    const inside = (name: string, typed: string) => greeklishKeys(typed).some(k => greeklish(name).includes(k));
    expect(inside("ΣΥΝΤΑΓΜΑ", "tagma")).toBe(true);    // ΝΤ = d
    expect(inside("ΚΑΜΠΟΣ", "pos")).toBe(true);        // ΜΠ = v
    expect(inside("ΑΓΚΙΣΤΡΙ", "kistri")).toBe(true);   // ΓΚ = g
    expect(inside("ΑΚΡΟΠΟΛΗ", "tagma")).toBe(false);
    expect(inside("ΣΥΝΤΑΓΜΑ", "pagma")).toBe(false);
  });
  it("keeps word breaks, so a word start is still one", () => {
    expect(greeklish("ΠΛ. ΣΥΝΤΑΓΜΑΤΟΣ")).toBe(`pl. ${greeklish("syntagmatos")}`);
  });
  it("tells a Latin query from a Greek one or a number", () => {
    expect(hasLatin("syntagma")).toBe(true);
    expect(hasLatin("Σύνταγμα")).toBe(false);
    expect(hasLatin("040")).toBe(false);
  });
});

describe("keepsDoubles", () => {
  it("is true for doubled Latin vowels, a letter three or more times, or one letter typed twice", () => {
    for (const q of ["foo", "zoo", "zzzz", "zz", "syntagmaaa", "FOO"]) expect(keepsDoubles(q), q).toBe(true);
  });
  it("is false for doubled consonants, ordinary names, numbers and single letters", () => {
    for (const q of ["kifissia", "kall", "ell", "syntagma", "040", "11", "z", ""]) expect(keepsDoubles(q), q).toBe(false);
  });
});

describe("greeklish with doubles kept", () => {
  it("keeps doubled letters only when doubles is true, with separate caches for the two forms", () => {
    for (const [first, second] of [[false, true], [true, false]] as const) {
      const expected = (doubles: boolean) => (doubles ? "zoodoxu" : "zodoxu");
      expect(greeklish("ΖΩΟΔΟΧΟΥ", first)).toBe(expected(first));
      expect(greeklish("ΖΩΟΔΟΧΟΥ", second)).toBe(expected(second));
      expect(greeklish("ΖΩΟΔΟΧΟΥ", first)).toBe(expected(first));
      expect(greeklish("ΖΩΟΔΟΧΟΥ", second)).toBe(expected(second));
    }
  });
});

describe("fold", () => {
  it("folds a null or missing name to an empty string instead of throwing", () => {
    expect(fold(null as any)).toBe("");
    expect(fold(undefined as any)).toBe("");
    expect(greeklish(null as any)).toBe("");
    expect(fold("Σύνταγμα")).toBe("συνταγμα");
  });
});

// Reference DP implementation of restricted Damerau-Levenshtein (OSA) for parity checks.
function referenceDL(a: string, b: string): number {
  const m = a.length, n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        v = Math.min(v, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = v;
    }
  }
  return dp[m][n];
}

describe("damerauLevenshtein and damerauLevenshteinFolded", () => {
  it("identifies exact matches, substitutions, insertions, deletions, and transpositions within max = 1", () => {
    // Exact
    expect(damerauLevenshteinFolded("συνταγμα", "συνταγμα")).toBe(0);
    expect(damerauLevenshteinFolded("", "")).toBe(0);
    // Substitution
    expect(damerauLevenshteinFolded("συνταγμα", "συντογμα")).toBe(1);
    expect(damerauLevenshteinFolded("abc", "xbc")).toBe(1);
    expect(damerauLevenshteinFolded("abc", "abx")).toBe(1);
    // Deletion / insertion
    expect(damerauLevenshteinFolded("συνταγμα", "συντγμα")).toBe(1);
    expect(damerauLevenshteinFolded("συντγμα", "συνταγμα")).toBe(1);
    expect(damerauLevenshteinFolded("abc", "bc")).toBe(1);
    expect(damerauLevenshteinFolded("bc", "abc")).toBe(1);
    expect(damerauLevenshteinFolded("abc", "ab")).toBe(1);
    expect(damerauLevenshteinFolded("ab", "abc")).toBe(1);
    expect(damerauLevenshteinFolded("a", "")).toBe(1);
    expect(damerauLevenshteinFolded("", "a")).toBe(1);
    // Adjacent transposition
    expect(damerauLevenshteinFolded("συνταγμα", "συντγαμα")).toBe(1);
    expect(damerauLevenshteinFolded("ab", "ba")).toBe(1);
    expect(damerauLevenshteinFolded("abc", "bac")).toBe(1);
    expect(damerauLevenshteinFolded("abc", "acb")).toBe(1);
    expect(damerauLevenshteinFolded("aab", "aba")).toBe(1);
    // More than 1 edit -> returns 2 (max + 1)
    expect(damerauLevenshteinFolded("συνταγμα", "συντγμ")).toBe(2);
    expect(damerauLevenshteinFolded("abc", "cab")).toBe(2);
    expect(damerauLevenshteinFolded("abc", "xyz")).toBe(2);
    expect(damerauLevenshteinFolded("abc", "a")).toBe(2);
    expect(damerauLevenshteinFolded("abc", "abcde")).toBe(2);
    expect(damerauLevenshteinFolded("abc", "bad")).toBe(2);
  });

  it("folds uppercase Greek, diacritics, and final sigma in damerauLevenshtein", () => {
    expect(damerauLevenshtein("Σύνταγμα", "ΣΥΝΤΑΓΜΑ")).toBe(0);
    expect(damerauLevenshtein("Πειραιάς", "πειραιασ")).toBe(0);
    expect(damerauLevenshtein("Πειραιάς", "ΠΕΙΡΑΙΆ")).toBe(1);
    expect(damerauLevenshtein("Σύνταγμα", "ΣΎΝΤΓΑΜΑ")).toBe(1);
    expect(damerauLevenshtein("Ομόνοια", "ΟΜΟΝΟΑ")).toBe(1);
  });

  it("matches reference DP across max = 0, 1, 2 for a broad corpus of pairs", () => {
    const words = [
      "", "a", "b", "ab", "ba", "aa", "abc", "acb", "bac", "cab", "axc", "abx", "abcd",
      "συνταγμα", "συντγαμα", "συντογμα", "συντγμα", "συνταγμασ", "ομονοια", "ομονοα", "πειραιασ",
    ];
    for (const a of words) {
      for (const b of words) {
        const ref = referenceDL(a, b);
        for (const max of [0, 1, 2]) {
          const got = damerauLevenshteinFolded(a, b, max);
          if (ref <= max) {
            expect(got, `(${a}, ${b}, max=${max})`).toBe(ref);
          } else {
            expect(got, `(${a}, ${b}, max=${max})`).toBeGreaterThan(max);
          }
        }
      }
    }
  });
});
