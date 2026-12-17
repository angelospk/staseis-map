// «Κοντά σου»: the stops around a point, grouped by name, with the lines that stop there.

import { distanceM } from "./glide";
import { fold } from "./search";
import { linesAt } from "./stops";
import type { TripIndex } from "./trip";

// One group of nearby stops: stops of one name close together, the metres to the nearest of them, and
// the lines of all of them.
export interface NearGroup { name: string; ids: string[]; idx: number[]; m: number; lines: string[] }

const byLine = (a: string, b: string) => a.localeCompare(b, "el", { numeric: true });

// Metres between two [lat, lon] points (distanceM takes [lon, lat]).
const between = (a: [number, number], b: [number, number]) => distanceM([a[1], a[0]], [b[1], b[0]]);

// The lines with a variant that stops at one of the given stops, once each, in Greek numeric order.
function linesOf(ix: TripIndex, idx: number[]): string[] {
  const seen = new Set<string>();
  for (const k of idx) for (const { line } of linesAt(ix, k)) seen.add(line);
  return [...seen].sort(byLine);
}

// The stops within radiusM of `at` ([lat, lon]), nearest first: a stop joins a group when its name
// (folded) and its distance to the group's first stop (mergeM) allow it, else it starts one. Stops
// without a GTFS id are left out (their card cannot open). The lines are found after the cut to max.
export function nearbyGroups(ix: TripIndex, at: [number, number], o: { radiusM?: number; max?: number; mergeM?: number } = {}): NearGroup[] {
  const radiusM = o.radiusM ?? 1000, max = o.max ?? 5, mergeM = o.mergeM ?? 150;
  const dLat = radiusM / 110_574 + 1e-5;
  const dLon = radiusM / (111_320 * Math.max(0.1, Math.cos((at[0] * Math.PI) / 180))) + 1e-5;
  const near: { k: number; id: string; d: number }[] = [];
  for (let k = 0; k < ix.s.length; k++) {
    const x = ix.s[k];
    const id = x[3];
    if (!id) continue;
    if (Math.abs(x[1] - at[0]) > dLat || Math.abs(x[2] - at[1]) > dLon) continue;
    const d = between(at, [x[1], x[2]]);
    if (d <= radiusM) near.push({ k, id, d });
  }
  near.sort((a, b) => a.d - b.d || a.k - b.k);

  // The group's first stop, not its last one: a chain of stops cannot stretch a group across a district.
  type Entry = { key: string; seed: [number, number]; g: NearGroup };
  const found: Entry[] = [];
  const byKey = new Map<string, Entry[]>();
  for (const { k, id, d } of near) {
    const [name, lat, lon] = ix.s[k];
    const key = fold(name);
    let list = byKey.get(key);
    let hit = list?.find(x => between(x.seed, [lat, lon]) <= mergeM);
    if (!hit) {
      hit = { key, seed: [lat, lon], g: { name, ids: [], idx: [], m: Math.round(d), lines: [] } };
      found.push(hit);
      if (list) list.push(hit); else byKey.set(key, [hit]);
    }
    hit.g.ids.push(id);
    hit.g.idx.push(k);
  }
  const out = found.slice(0, max).map(x => x.g);
  for (const g of out) g.lines = linesOf(ix, g.idx);
  return out;
}

// Use groups to limit the search area, not as boarding points. Each selectable row must describe
// the very same GTFS stop that it opens, even when both directions share a name and a line.
export function nearbyPlatforms(ix: TripIndex, at: [number, number], groups: NearGroup[]) {
  const stops = new Map<string, { id: string; name: string; m: number; lines: string[] }>();
  for (const g of groups) for (const k of g.idx) {
    const [name, lat, lon, id] = ix.s[k];
    if (!id || stops.has(id)) continue;
    stops.set(id, { id, name, m: Math.round(between(at, [lat, lon])), lines: linesOf(ix, [k]) });
  }
  return [...stops.values()].sort((a, b) => a.m - b.m);
}

// The lines of the first n groups, once each: what the map shows when «Κοντά σου» opens.
export function focusLines(groups: NearGroup[], n = 3): string[] {
  return [...new Set(groups.slice(0, n).flatMap(g => g.lines))];
}

export type Perm = "granted" | "denied" | "prompt" | "unknown";

// What the page does on open: a link wins, an allowed location loads at once, a refused one shows
// nothing, and a location not decided yet is asked for once, then shown as a button. last: the answer this browser
// gave the last time, for a browser without the Permissions API (Safari before iOS 16).
// picked: the page loads right after a hand pick of the city. favs: this city has favourites; a visit back then opens
// on them (the ★ panel), not on the map or the location question (audit 2026-11-24: most visitors never came back).
export function onOpen(o: { linked: boolean; perm: Perm; asked: boolean; last?: Perm; picked?: boolean; favs?: boolean }): "load" | "ask" | "button" | "none" | "favs" {
  const perm = o.perm === "unknown" ? o.last ?? "unknown" : o.perm;
  if (o.linked || o.picked) return "none";
  if (o.favs) return "favs";
  if (perm === "denied") return "none";
  if (perm === "granted") return "load";
  return o.asked ? "button" : "ask";
}

// What «Κοντά σου» says when the fix is in another city: a city the user chose (picker or URL) stays; one tap goes
// to the fix's city; otherwise the panel asks which city.
export function elsewhere(o: { fixCity: string | null; cityId: string; hasPos: boolean; locked: boolean }): "go" | "pick" | null {
  if (!o.hasPos || o.fixCity === o.cityId) return null;
  if (o.locked) return o.fixCity ? "go" : null;
  return "pick";
}

// A distance for people: whole tens of metres under 1 km, then km with one decimal and a Greek comma.
export function distText(m: number): string {
  const n = Math.round(m / 10) * 10;
  if (n < 1000) return `${n} μ`;
  return `${(n / 1000).toFixed(1).replace(".", ",").replace(",0", "")} χλμ`;
}

// OASA writes names in capitals, with no accents: each word in capitals is shown as a name (its first letter up, the
// rest down), with its accent back (accents.json, scripts/accents.py: «ΑΓΙΑΣ ΤΡΙΑΔΟΣ» → «Αγίας Τριάδος»); a word the
// list does not know stays as it is written, an acronym in capitals. Other words are left as they are.
// The list is its own chunk (~19 KB gzip), loaded with the stop index (state.loadStops): until then, no accents.
const foldWord = (w: string) => w.toLocaleLowerCase("el").normalize("NFD").replace(/\p{Mn}/gu, "").replace(/ς/g, "σ");
let accents: Map<string, string> | null = null;
let accentsLoad: Promise<void> | null = null;
const titleCache = new Map<string, string>();
export const loadAccents = () =>
  (accentsLoad ??= import("./accents.json").then(
    m => { accents = new Map((m.default as string[]).map(a => [foldWord(a), a])); titleCache.clear(); },
    () => { accentsLoad = null; },   // the next call tries again; names show without accents meanwhile
  ));
const ACRONYMS = new Set(["ΙΚΑ", "ΟΤΕ", "ΗΣΑΠ", "ΔΕΗ", "ΕΥΔΑΠ", "ΚΑΠΗ", "ΟΑΕΔ", "ΤΥΠΕΤ", "ΕΚΑΒ", "ΚΑΤ", "ΚΤΕΛ", "ΟΑΚΑ", "ΤΕΙ", "ΕΛΤΑ", "ΟΣΕ", "ΣΕΦ", "ΟΑΣΑ", "ΕΡΤ", "ΕΟΤ"]);
export const titleCase = (s: string) => {
  const hit = titleCache.get(s);
  if (hit !== undefined) return hit;
  const out = s.replace(/\p{L}+/gu, w => {
    if (w.length < 2 || w !== w.toLocaleUpperCase("el") || ACRONYMS.has(w)) return w;
    const low = w.toLocaleLowerCase("el"), a = /\p{Mn}/u.test(w.normalize("NFD")) ? low : accents?.get(foldWord(w)) ?? low;
    return a[0].toUpperCase() + a.slice(1);   // not the Greek locale's upper case: it drops the accent («Ά» → «Α»)
  });
  if (titleCache.size > 16_000) titleCache.clear();
  titleCache.set(s, out);
  return out;
};

// Minutes on foot for a straight-line distance, at 80 m a minute: an estimate, at least 1.
export const walkMin = (m: number) => Math.max(1, Math.ceil(m / 80));

const native = (id: string) => id.slice(id.indexOf(":") + 1);

// A stop's rows in its card: closed, the first n and the other lines as chips (rows first, then the quiet ones);
// open, every row. more: the toggle shows (open, or something is left out).
export function foldRows<R extends { line: string }>(rows: R[], quiet: string[], n: number, open: boolean): { shown: R[]; rest: string[]; more: boolean } {
  if (open) return { shown: rows, rest: [], more: true };
  const shown = rows.slice(0, n), seen = new Set(shown.map(r => native(r.line)));
  const rest = [...new Set([...rows.slice(n).map(r => native(r.line)), ...quiet])].filter(l => !seen.has(l));
  return { shown, rest, more: rows.length > n || rest.length > 0 };
}

// Under a row's headsign: how its next bus runs. A delay is told only when the feed knows it.
export function rowNote(t: { live: boolean; delay_s: number | null }): { text: string; tone: "ok" | "late" | "muted" } {
  if (!t.live) return { text: "από το πρόγραμμα", tone: "muted" };
  if (t.delay_s == null) return { text: "ζωντανά", tone: "muted" };
  const late = Math.round(t.delay_s / 60);
  return late >= 2 ? { text: `αργεί ${late}′`, tone: "late" } : { text: "στην ώρα του", tone: "ok" };
}
