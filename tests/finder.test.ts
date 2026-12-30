import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { chipOf, findLines, findStops, lineStopPoints, pushRecent, stepActiveIndex, toggleChip, type Recent, type StopEntry } from "../src/lib/finder";
import { damerauLevenshtein, greeklish } from "../src/lib/search";
import type { V2Line } from "../src/lib/v2";

const line = (id: string, mode: string, label: string | null, name: string, name_en: string | null = null): V2Line =>
  ({ id, mode, label, name, name_en, color: "#000", text_color: "#fff", source: id.split(":")[0] });

const lines: V2Line[] = [
  line("oasa:040", "bus", "040", "ΠΕΙΡΑΙΑΣ - ΣΥΝΤΑΓΜΑ", "PEIRAIAS - SYNTAGMA"),
  line("oasa:400", "bus", "400", "ΑΚΡΟΠΟΛΗ - ΠΕΙΡΑΙΑΣ"),
  line("oasa:Α1", "bus", "Α1", "ΠΕΙΡΑΙΑΣ - ΒΟΥΛΑ"),
  line("oasa:2", "trolley", "2", "ΚΥΨΕΛΗ - ΠΑΓΚΡΑΤΙ"),
  line("stasy:M3", "metro", "M3", "Δημοτικό Θέατρο - Αεροδρόμιο"),
  line("stasy:T6", "tram", "T6", "Σύνταγμα - Πικροδάφνη"),
  line("proastiakos:A1", "suburban", "A1", "Πειραιάς - Αεροδρόμιο"),
];

const stop = (id: string, name: string, modes: string[], ls: string[] = []): StopEntry => [id, name, 37.9, 23.7, modes, ls];
const stops: StopEntry[] = [
  stop("oasa:1", "ΣΥΝΤΑΓΜΑ", ["bus"], ["oasa:040"]),
  stop("oasa:2", "ΠΛ. ΣΥΝΤΑΓΜΑΤΟΣ", ["bus", "trolley"], ["oasa:2"]),
  stop("stasy:συνταγμα-metro", "Σύνταγμα", ["metro"], ["stasy:M3"]),
  stop("stasy:συνταγμα-tram", "Σύνταγμα", ["tram"], ["stasy:T6"]),
  stop("oasa:3", "ΑΓ. ΣΥΝΤΑΓΜΑΤΑΡΧΗΣ", ["bus"]),
  stop("oasa:4", "ΠΕΙΡΑΙΑΣ", ["bus"]),
];
const ids = <T extends { id: string } | StopEntry>(xs: T[]) => xs.map(x => (Array.isArray(x) ? x[0] : (x as { id: string }).id));

describe("chipOf", () => {
  it("puts trolleys under the bus chip and keeps the rail modes", () => {
    expect(["bus", "trolley", "metro", "tram", "suburban", "ferry"].map(chipOf)).toEqual(["bus", "bus", "metro", "tram", "suburban", null]);
  });
});

describe("findLines", () => {
  it("returns nothing for an empty query", () => {
    expect(findLines(lines, "  ", [])).toEqual([]);
  });
  it("puts the exact label first, then label prefixes, then name matches", () => {
    expect(ids(findLines(lines, "40", []))).toEqual(["oasa:040", "oasa:400"]);
    expect(ids(findLines(lines, "040", []))[0]).toBe("oasa:040");
  });
  it("reads Latin look-alikes and lowercase in a label", () => {
    expect(ids(findLines(lines, "a1", []))).toEqual(["oasa:Α1", "proastiakos:A1"]);
    expect(ids(findLines(lines, "m3", []))).toEqual(["stasy:M3"]);
  });
  it("matches the name without accents or case, Greek or English", () => {
    expect(ids(findLines(lines, "πειραιας", []))).toEqual(["oasa:040", "oasa:400", "oasa:Α1", "proastiakos:A1"]);
    expect(ids(findLines(lines, "syntagma", []))).toEqual(["oasa:040", "stasy:T6"]);
    expect(ids(findLines(lines, "kypseli", []))).toEqual(["oasa:2"]);
  });
  it("keeps only the chosen modes; trolleys count as bus", () => {
    expect(ids(findLines(lines, "πειραιας", ["suburban"]))).toEqual(["proastiakos:A1"]);
    expect(ids(findLines(lines, "2", ["bus"]))).toEqual(["oasa:2"]);
    expect(ids(findLines(lines, "συνταγμα", ["tram", "bus"]))).toEqual(["oasa:040", "stasy:T6"]);
  });
  it("returns nothing for garbage input like zzzz or foo", () => {
    const extended = [...lines, line("oasa:0", "bus", null, "ΛΟΦΟΣ ΣΚΟΥΖΕ - ΟΜΟΝΟΙΑ")];
    expect(findLines(extended, "zzzz", [])).toEqual([]);
    expect(findLines(extended, "foo", [])).toEqual([]);
  });
  it("finds a Greek-labelled line by a Latin look-alike label", () => {
    const extended = [...lines, line("oasa:Χ95", "bus", "Χ95", "ΣΥΝΤΑΓΜΑ - ΑΕΡΟΛ. ΑΘΗΝΩΝ")];
    expect(ids(findLines(extended, "X95", []))).toEqual(["oasa:Χ95"]);
    expect(ids(findLines(extended, "x95", []))).toEqual(["oasa:Χ95"]);
  });
});

describe("findStops", () => {
  it("needs two letters", () => {
    expect(findStops(stops, "σ", [])).toEqual([]);
    expect(findStops(stops, "", [])).toEqual([]);
  });
  it("puts names that start with the query first (a station before the bus poles of the same rank), then a word that starts with it, then any match", () => {
    expect(ids(findStops(stops, "συνταγμα", []))).toEqual(
      ["stasy:συνταγμα-metro", "stasy:συνταγμα-tram", "oasa:1", "oasa:2", "oasa:3"]);
  });
  it("finds Greek names from Greeklish, in the same order", () => {
    expect(ids(findStops(stops, "syntagma", []))).toEqual(ids(findStops(stops, "συνταγμα", [])));
    expect(ids(findStops(stops, "pireas", []))).toEqual(["oasa:4"]);
    expect(ids(findStops(stops, "syn", [])).length).toBe(5);   // typing: «syn» before «synt»
    expect(ids(findStops([stop("oasa:5", "ΘΗΣΕΙΟ", ["bus"])], "th", []))).toEqual(["oasa:5"]);   // two letters, one sound
    expect(ids(findStops(stops, "sintagmatos", ["bus"]))).toEqual(["oasa:2"]);
  });
  it("keeps only the chosen modes; a bus + trolley stop counts as bus", () => {
    expect(ids(findStops(stops, "συνταγμα", ["metro"]))).toEqual(["stasy:συνταγμα-metro"]);
    expect(ids(findStops(stops, "συνταγματος", ["bus"]))).toEqual(["oasa:2"]);
  });

  it("matches fuzzy fallback for substitutions, transpositions, insertions, deletions, and Greeklish", () => {
    const fuzzyStops: StopEntry[] = [
      stop("s1", "Σύνταγμα", ["metro"]),
      stop("s2", "ΣΥΝΤΑΓΜΑ", ["bus"]),
      stop("s3", "Πειραιάς", ["bus"]),
      stop("s4", "Ομόνοια", ["tram"]),
    ];
    // Greek transposition, substitution, deletion, insertion (including uppercase, accents, final sigma)
    expect(ids(findStops(fuzzyStops, "ΣΎΝΤΓΑΜΑ", []))).toEqual(["s1", "s2"]);
    expect(ids(findStops(fuzzyStops, "Συντογμα", []))).toEqual(["s1", "s2"]);
    expect(ids(findStops(fuzzyStops, "Συντγμα", []))).toEqual(["s1", "s2"]);
    expect(ids(findStops(fuzzyStops, "Συνταγγμα", []))).toEqual(["s1", "s2"]);
    expect(ids(findStops(fuzzyStops, "ΠΕΙΡΑΙΑΧ", []))).toEqual(["s3"]);
    expect(ids(findStops(fuzzyStops, "Ομονοα", []))).toEqual(["s4"]);
    // Greeklish fuzzy fallback (substitution, transposition, deletion, insertion)
    expect(ids(findStops(fuzzyStops, "syntgama", []))).toEqual(["s1", "s2"]);
    expect(ids(findStops(fuzzyStops, "syntogma", []))).toEqual(["s1", "s2"]);
    expect(ids(findStops(fuzzyStops, "syntgma", []))).toEqual(["s1", "s2"]);
    expect(ids(findStops(fuzzyStops, "syntagmax", []))).toEqual(["s1", "s2"]);
    expect(ids(findStops(fuzzyStops, "omonoa", []))).toEqual(["s4"]);
  });

  it("respects chip filters, parsed mode filters, and both together in fuzzy fallback", () => {
    expect(ids(findStops(stops, "συντγαμα", ["metro"]))).toEqual(["stasy:συνταγμα-metro"]);
    expect(ids(findStops(stops, "συντγαμα", ["bus"]))).toEqual(["oasa:1"]);
    expect(ids(findStops(stops, "μετρό συντγαμα", []))).toEqual(["stasy:συνταγμα-metro"]);
    expect(ids(findStops(stops, "bus συντγαμα", []))).toEqual(["oasa:1"]);
    // Both chips and parsed.mode active
    expect(ids(findStops(stops, "μετρό συντγαμα", ["metro", "bus"]))).toEqual(["stasy:συνταγμα-metro"]);
    expect(ids(findStops(stops, "μετρό συντγαμα", ["tram"]))).toEqual([]);
  });

  it("breaks fuzzy fallback ties by distance when position is given", () => {
    const farNear: StopEntry[] = [
      ["far", "Σύνταγμα", 38.05, 23.80, ["bus"], []],
      ["near", "ΣΥΝΤΑΓΜΑ", 37.975, 23.735, ["bus"], []],
    ];
    expect(ids(findStops(farNear, "συντγαμα", [], { position: [37.975, 23.735] }))).toEqual(["near", "far"]);
  });

  it("preserves exact fuzzy results and stays within latency budget on the 8,322-stop Athens dataset", () => {
    const raw = JSON.parse(readFileSync(resolve(process.cwd(), "public/trips.json"), "utf8")) as {
      s: [string, number, number, string][];
    };
    const athensStops: StopEntry[] = raw.s.map(([name, lat, lon, id]) => [`oasa:${id}`, name, lat, lon, ["bus"], []]);
    expect(athensStops.length).toBeGreaterThanOrEqual(8000);

    // Reference naive fuzzy matcher (previous algorithm) for exact parity verification
    const naiveFuzzy = (query: string) => {
      const gq = greeklish(query);
      return athensStops.filter(s =>
        Math.min(damerauLevenshtein(s[1], query), damerauLevenshtein(greeklish(s[1]), gq)) <= 1
      );
    };

    const fuzzyQueries = ["συντγαμα", "syntgama", "ομονοα", "ermou 12", "platia syntagmatos", "ΣΎΝΤΓΑΜΑ", "kifisais"];
    for (const q of fuzzyQueries) {
      expect(ids(findStops(athensStops, q, [])), `parity for "${q}"`).toEqual(ids(naiveFuzzy(q)));
    }

    // Warmup + latency check (strict budget well below the 6-17 ms uncached baseline)
    for (let i = 0; i < 5; i++) {
      findStops(athensStops, "ermou 12", []);
      findStops(athensStops, "συντγαμα", []);
    }
    const samples: number[] = [];
    for (let i = 0; i < 15; i++) {
      const t0 = performance.now();
      findStops(athensStops, "συντγαμα", []);
      samples.push(performance.now() - t0);
    }
    samples.sort((a, b) => a - b);
    const medianMs = samples[Math.floor(samples.length / 2)];
    expect(medianMs).toBeLessThan(5);
  });
});

describe("reliable search on the Athens stop index", () => {
  const raw = JSON.parse(readFileSync(resolve(process.cwd(), "public/trips.json"), "utf8")) as {
    s: [string, number, number, string][];
  };
  const athensStops: StopEntry[] = raw.s.map(([name, lat, lon, id]) => [`oasa:${id}`, name, lat, lon, ["bus"], []]);

  it("finds no stop for garbage input", () => {
    for (const q of ["zzzz", "zzz", "zz", "foo", "fooo", "xyz", "aaaa", "www", "asdfgh", "qwerty", "ζζζζ", "οοοο"])
      expect(ids(findStops(athensStops, q, [])), q).toEqual([]);
  });
  it("still finds the stop for real names and typos", () => {
    const nameHits = (q: string, name: string) => {
      const r = findStops(athensStops, q, []);
      expect(r.length, q).toBeGreaterThan(0);
      expect(r.some(s => s[1].includes(name)), `${q} → ${name}`).toBe(true);
    };
    nameHits("syntgma", "ΣΥΝΤΑΓΜΑ");
    nameHits("syntagma", "ΣΥΝΤΑΓΜΑ");
    nameHits("syntagmaaa", "ΣΥΝΤΑΓΜΑ");
    nameHits("omonoia", "ΟΜΟΝΟΙΑ");
    nameHits("peiraias", "ΠΕΙΡΑΙΑΣ");
    nameHits("kifissia", "ΚΗΦΙΣΙΑΣ");
    nameHits("zoo", "ΖΩΟΔΟΧΟΥ");
    nameHits("zoodochou", "ΖΩΟΔΟΧΟΥ");
    nameHits("zodochou", "ΖΩΟΔΟΧΟΥ");
    nameHits("proodou", "ΠΡΟΟΔΟΥ");
    nameHits("alkinoou", "ΑΛΚΙΝΟΟΥ");
  });
  it("keeps the same answer for a doubled-letter query after a plain query", () => {
    const first = ids(findStops(athensStops, "zoo", []));
    expect(first.length).toBeGreaterThan(0);
    expect(ids(findStops(athensStops, "syntagma", [])).length).toBeGreaterThan(0);
    expect(ids(findStops(athensStops, "zoo", []))).toEqual(first);
  });
});

describe("pushRecent", () => {
  const r = (id: string): Recent => ({ kind: "line", id, label: id });
  it("puts the newest first, once, and keeps five", () => {
    let list: Recent[] = [];
    for (const id of ["a", "b", "c", "d", "e", "f"]) list = pushRecent(list, r(id));
    expect(list.map(x => x.id)).toEqual(["f", "e", "d", "c", "b"]);
    expect(pushRecent(list, r("c")).map(x => x.id)).toEqual(["c", "f", "e", "d", "b"]);
  });
});

describe("toggleChip", () => {
  it("adds and removes a mode; all four modes are the same as none (Όλα)", () => {
    expect(toggleChip([], "bus")).toEqual(["bus"]);
    expect(toggleChip(["bus", "tram"], "bus")).toEqual(["tram"]);
    expect(toggleChip(["bus", "metro", "tram"], "suburban")).toEqual([]);
  });
});

describe("lineStopPoints", () => {
  it("gives [lon, lat] of every stop the line serves", () => {
    const s = [stop("a", "A", ["bus"], ["oasa:040"]), stop("b", "B", ["bus"], ["oasa:2"])];
    s[0][2] = 37.95; s[0][3] = 23.6;
    expect(lineStopPoints(s, "oasa:040")).toEqual([[23.6, 37.95]]);
    expect(lineStopPoints(s, "stasy:M3")).toEqual([]);
  });
});

describe("stepActiveIndex", () => {
  it("returns -1 when the list is empty", () => {
    expect(stepActiveIndex(-1, 1, 0)).toBe(-1);
    expect(stepActiveIndex(0, -1, 0)).toBe(-1);
    expect(stepActiveIndex(2, 1, -1)).toBe(-1);
  });
  it("moves forward from -1 to 0 and wraps from last to first", () => {
    expect(stepActiveIndex(-1, 1, 3)).toBe(0);
    expect(stepActiveIndex(0, 1, 3)).toBe(1);
    expect(stepActiveIndex(1, 1, 3)).toBe(2);
    expect(stepActiveIndex(2, 1, 3)).toBe(0);
  });
  it("moves backward from -1 or 0 to last and steps down normally", () => {
    expect(stepActiveIndex(-1, -1, 3)).toBe(2);
    expect(stepActiveIndex(0, -1, 3)).toBe(2);
    expect(stepActiveIndex(2, -1, 3)).toBe(1);
    expect(stepActiveIndex(1, -1, 3)).toBe(0);
  });
  it("handles a single item and out-of-range indices", () => {
    expect(stepActiveIndex(-1, 1, 1)).toBe(0);
    expect(stepActiveIndex(0, 1, 1)).toBe(0);
    expect(stepActiveIndex(0, -1, 1)).toBe(0);
    expect(stepActiveIndex(9, 1, 3)).toBe(0);
    expect(stepActiveIndex(9, -1, 3)).toBe(2);
  });
});
