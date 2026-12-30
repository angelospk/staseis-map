// Finder search: lines by label or name, stops by name, plus the recent-picks list. Pure, no Svelte.

import { damerauLevenshteinFolded, fold, greeklish, greeklishKeys, hasLatin, keepsDoubles, parseSearchTokens } from "./search";
import type { MuniCard } from "./muniLine";
import type { MunicipalRoute, MunicipalStop } from "./municipal";
import { normalizeLineId } from "./selection";
import type { V2Line } from "./v2";

export type Chip = "bus" | "metro" | "tram" | "suburban";
// A row of the /v2/stops index.
export type StopEntry = [id: string, name: string, lat: number, lon: number, modes: string[], lines: string[]];
export interface Recent { kind: "line" | "stop"; id: string; label: string; name?: string }

const noZeros = (s: string) => s.replace(/^0+(?=.)/, "");

// Trolleys share the bus chip; modes without a chip (ferry...) are null.
export function chipOf(mode: string): Chip | null {
  if (mode === "bus" || mode === "trolley") return "bus";
  if (mode === "metro" || mode === "tram" || mode === "suburban") return mode;
  return null;
}

// Stable sort by rank; entries ranked -1 are dropped.
function rankSort<T>(items: T[], rank: (x: T) => number): T[] {
  return items.map(x => [rank(x), x] as const).filter(([r]) => r >= 0).sort((a, b) => a[0] - b[0]).map(([, x]) => x);
}

export function findLines(lines: V2Line[], query: string, chips: Chip[]): V2Line[] {
  const parsed = parseSearchTokens(query);
  const effectiveText = parsed.text || parsed.direction || "";
  const q = fold(effectiveText);
  if (!q) return [];
  const dirQ = parsed.text && parsed.direction ? fold(parsed.direction) : "";
  const qid = fold(normalizeLineId(effectiveText));
  const qz = noZeros(qid);
  const gq = hasLatin(q) ? greeklishKeys(q) : [];   // Greeklish: «syntagma» finds ΣΥΝΤΑΓΜΑ
  const qDoubles = gq.length > 0 ? keepsDoubles(q) : false;
  const dirGq = dirQ && hasLatin(dirQ) ? greeklishKeys(dirQ) : [];
  const dirDoubles = dirGq.length > 0 ? keepsDoubles(dirQ) : false;
  const matchesDir = (l: V2Line) =>
    !dirQ || fold(l.name).includes(dirQ) || (!!l.name_en && fold(l.name_en).includes(dirQ)) || dirGq.some(k => greeklish(l.name, dirDoubles).includes(k));
  const rank = (l: V2Line) => {
    if (!matchesDir(l)) return -1;
    if (l.label) {
      const id = fold(normalizeLineId(l.label));
      const iz = noZeros(id);
      if (id === qid || iz === qz) return 0;
      if (id.startsWith(qid) || iz.startsWith(qz)) return 1;
    }
    if (fold(l.name).includes(q) || (l.name_en && fold(l.name_en).includes(q)) || gq.some(k => greeklish(l.name, qDoubles).includes(k))) return 2;
    return -1;
  };
  const shown = lines.filter(l => (!chips.length || (chipOf(l.mode) !== null && chips.includes(chipOf(l.mode)!))) && (!parsed.mode || chipOf(l.mode) === parsed.mode));
  return rankSort(shown, rank);
}

// True when a word of `name` starts with `q` (a word begins after any non-letter, non-digit).
const WORD_CHAR = /[\p{L}\p{N}]/u;
function wordStarts(name: string, q: string): boolean {
  for (let i = name.indexOf(q); i >= 0; i = name.indexOf(q, i + 1)) {
    if (i === 0 || !WORD_CHAR.test(name[i - 1])) return true;
  }
  return false;
}

interface StopIndexPrep {
  folded: string[];
  greeklish?: string[];
  doubled?: string[];
  busOnly: Uint8Array;
  chipMask: Uint8Array;
}
const CHIP_BIT: Record<Chip, number> = { bus: 1, metro: 2, tram: 4, suburban: 8 };
const stopPrepCache = new WeakMap<StopEntry[], StopIndexPrep>();
function prepStops(stops: StopEntry[]): StopIndexPrep {
  let p = stopPrepCache.get(stops);
  if (p) return p;
  const n = stops.length;
  const folded = new Array<string>(n);
  const busOnly = new Uint8Array(n);
  const chipMask = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const s = stops[i];
    folded[i] = fold(s[1]);
    let mask = 0, allBus = 1;
    for (let j = 0; j < s[4].length; j++) {
      const c = chipOf(s[4][j]);
      if (c !== null) mask |= CHIP_BIT[c];
      if (c !== "bus") allBus = 0;
    }
    busOnly[i] = allBus;
    chipMask[i] = mask;
  }
  stopPrepCache.set(stops, (p = { folded, busOnly, chipMask }));
  return p;
}

export interface StopSearchOptions { position?: [number, number]; }
export function findStops(stops: StopEntry[], query: string, chips: Chip[], options: StopSearchOptions = {}): StopEntry[] {
  const parsed = parseSearchTokens(query);
  const effectiveText = parsed.text || parsed.direction || "";
  const raw = fold(effectiveText);
  if (raw.length < 2) return [];
  const latin = hasLatin(raw);   // Greeklish: «syntagma» finds ΣΥΝΤΑΓΜΑ, also while typed
  const qs = latin ? greeklishKeys(raw) : [raw];
  const qDoubles = latin ? keepsDoubles(raw) : false;
  const prep = prepStops(stops);
  let wantMask = 0;
  for (let i = 0; i < chips.length; i++) wantMask |= CHIP_BIT[chips[i]];
  // Buckets 0..5 (stable order without full sort!) — ranks are strictly integers 0..5.
  const buckets: StopEntry[][] = [[], [], [], [], [], []];
  const n = stops.length;
  if (!latin) {
    const q = raw;
    for (let i = 0; i < n; i++) {
      if (wantMask && !(prep.chipMask[i] & wantMask)) continue;
      if (parsed.mode && !stops[i][4].some(m => chipOf(m) === parsed.mode)) continue;
      const name = prep.folded[i];
      const idx = name.indexOf(q);
      if (idx < 0) continue;
      const base = idx === 0 ? 0 : (idx === 0 || !WORD_CHAR.test(name[idx - 1]) || wordStarts(name, q)) ? 2 : 4;
      buckets[base + prep.busOnly[i]].push(stops[i]);
    }
  } else {
    // Lazily cache greeklish names once per stop index so Latin search avoids recomputing on every keystroke.
    const names = qDoubles
      ? (prep.doubled ?? (prep.doubled = stops.map(s => greeklish(s[1], true))))
      : (prep.greeklish ?? (prep.greeklish = stops.map(s => greeklish(s[1]))));
    for (let i = 0; i < n; i++) {
      if (wantMask && !(prep.chipMask[i] & wantMask)) continue;
      if (parsed.mode && !stops[i][4].some(m => chipOf(m) === parsed.mode)) continue;
      const name = names[i];
      let r = 99;
      for (let j = 0; j < qs.length; j++) {
        const q = qs[j];
        const idx = name.indexOf(q);
        if (idx < 0) continue;
        const c = idx === 0 ? 0 : (!WORD_CHAR.test(name[idx - 1]) || wordStarts(name, q)) ? 2 : 4;
        if (c < r) { r = c; if (r === 0) break; }
      }
      if (r < 99) buckets[r + prep.busOnly[i]].push(stops[i]);
    }
  }
  const sortByDistance = (list: StopEntry[]) => {
    if (!options.position || list.length < 2) return list;
    const [lat, lon] = options.position;
    const d = (s: StopEntry) => Math.hypot((s[2] - lat) * 111_000, (s[3] - lon) * 85_000);
    return list.map((s, i) => [d(s), i, s] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(x => x[2]);
  };
  let result = sortByDistance(buckets[0]).concat(
    sortByDistance(buckets[1]),
    sortByDistance(buckets[2]),
    sortByDistance(buckets[3]),
    sortByDistance(buckets[4]),
    sortByDistance(buckets[5]),
  );
  if (!result.length) {
    const gQuery = greeklish(effectiveText);
    if ((gQuery.match(/\p{L}/gu)?.length ?? 0) < 4) return result;
    const gNames = prep.greeklish ?? (prep.greeklish = stops.map(s => greeklish(s[1])));
    const modeBit = parsed.mode ? (CHIP_BIT[parsed.mode as Chip] ?? 0) : 0;
    const fuzzy: StopEntry[] = [];
    for (let i = 0; i < n; i++) {
      if (wantMask && !(prep.chipMask[i] & wantMask)) continue;
      if (parsed.mode && (modeBit ? !(prep.chipMask[i] & modeBit) : !stops[i][4].some(m => chipOf(m) === parsed.mode))) continue;
      if (damerauLevenshteinFolded(prep.folded[i], raw, 1) <= 1 || damerauLevenshteinFolded(gNames[i], gQuery, 1) <= 1) {
        fuzzy.push(stops[i]);
      }
    }
    result = sortByDistance(fuzzy);
  }
  return result;
}

// Municipal lines and stops (the «Δημοτικά» layer). People say «Χολαργός», the data says «Δήμος
// Παπάγου-Χολαργού»: a query word of 5+ letters matches by its stem (the last 2 letters cut), so the
// nominative finds the genitive.
const stems = (query: string) => fold(query.trim()).split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(w => (w.length >= 5 ? w.slice(0, -2) : w));
const hasAll = (text: string, ws: string[]) => { const t = fold(text); return ws.every(w => t.includes(w)); };

export function findMuniLines(cards: MuniCard[], query: string): MuniCard[] {
  const ws = stems(query);
  if (!ws.length) return [];
  const qid = normalizeLineId(query);
  const rank = (c: MuniCard) => {
    const ref = c.ref ? normalizeLineId(c.ref) : "";
    if (ref && ref === qid) return 0;
    if (ref && ref.startsWith(qid)) return 1;
    if (hasAll(c.municipality, ws)) return 2;
    if (hasAll(c.name, ws)) return 3;
    return -1;
  };
  return rankSort(cards, rank);
}

export interface MuniStopHit { id: string; name: string; municipality: string }

// Named stops only (an unnamed one cannot be told apart in a list), with the municipality of a route
// through them.
export function findMuniStops(stops: Record<string, MunicipalStop>, routes: MunicipalRoute[], query: string): MuniStopHit[] {
  const q = fold(query.trim());
  if (q.length < 2) return [];
  const where = new Map<string, string>();
  for (const r of routes) for (const id of r.stops) if (!where.has(id)) where.set(id, r.municipality);
  const hits: MuniStopHit[] = [];
  for (const [id, s] of Object.entries(stops)) if (s.name) hits.push({ id, name: s.name, municipality: where.get(id) ?? "" });
  const rank = (h: MuniStopHit) => { const n = fold(h.name); return n.startsWith(q) ? 0 : wordStarts(n, q) ? 1 : n.includes(q) ? 2 : -1; };
  return rankSort(hits, rank);
}

// The municipalities on the layer, each once, without «Δήμος», sorted.
export function muniPlaces(routes: MunicipalRoute[]): string[] {
  return [...new Set(routes.map(r => r.municipality.replace(/^Δήμος\s+/, "")))].sort((a, b) => a.localeCompare(b, "el"));
}

// Newest first, no duplicates (same kind + id), at most `max` entries.
export function pushRecent(list: Recent[], item: Recent, max = 5): Recent[] {
  return [item, ...list.filter(r => r.kind !== item.kind || r.id !== item.id)].slice(0, max);
}

// A mode chip pressed or released. All four modes pressed is the same as none: back to «Όλα».
export function toggleChip(chips: Chip[], c: Chip): Chip[] {
  const next = chips.includes(c) ? chips.filter(x => x !== c) : [...chips, c];
  return next.length === 4 ? [] : next;
}

// Next highlighted index in a keyboard-navigable result list (wrapping at both ends; -1 means none / empty list).
export function stepActiveIndex(current: number, delta: 1 | -1, count: number): number {
  if (count <= 0) return -1;
  if (current < 0 || current >= count) return delta === 1 ? 0 : count - 1;
  return (current + delta + count) % count;
}

// [lon, lat] of every stop a line serves: what the map frames when the line is picked.
export function lineStopPoints(stops: StopEntry[], line: string): [number, number][] {
  return stops.filter(s => s[5].includes(line)).map(s => [s[3], s[2]]);
}
