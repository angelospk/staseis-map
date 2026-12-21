// «Κοντά σου»: the stops around a point, grouped by name, with the lines that stop there.

import type { Card } from "./cards";
import { distanceM } from "./glide";
import { railStationCard, stationCard } from "./legacy";
import type { MetroData, MetroStation } from "./metro";
import { fold } from "./search";
import { linesAt } from "./stops";
import type { SuburbanData } from "./suburban";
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

// Metro data has one entry per line at an interchange (ΣΥΝΤΑΓΜΑ / Σύνταγμα (Κέντρο)): same name within 150 m,
// or same line set within 100 m, is one station whose lines are all of them (as on the app, near_home.dart).
export type RailKind = "metro" | "tram" | "suburban";
export type NearKind = "bus" | RailKind;
export interface NearRail {
  kind: RailKind;
  name: string;
  lat: number;
  lon: number;
  m: number;
  lines: string[];
  card: Card;
}
export interface NearBus {
  kind: "bus";
  id: string;
  name: string;
  m: number;
  lines: string[];
}
export type NearPlace = NearBus | NearRail;

export function mergeMetroStations(metro: MetroData): MetroStation[] {
  const cached = mergedMetro.get(metro);
  if (cached) return cached;
  const out: MetroStation[] = [];
  const lineSets: Set<string>[] = [];
  for (const s of metro.stations ?? []) {
    const lines = s.lines ?? [];
    const set = new Set(lines);
    const i = out.findIndex((o, k) => {
      const d = between([o.lat, o.lon], [s.lat, s.lon]);
      const oset = lineSets[k];
      return (o.name === s.name && d <= 150) || (d <= 100 && [...oset].every(x => set.has(x)) && [...set].every(x => oset.has(x)));
    });
    if (i < 0) {
      const sorted = [...set].sort(byLine);
      out.push({ ...s, lines: sorted });
      lineSets.push(new Set(sorted));
    } else {
      const merged = new Set([...out[i].lines, ...lines]);
      const sorted = [...merged].sort(byLine);
      out[i] = { ...out[i], lines: sorted };
      lineSets[i] = new Set(sorted);
    }
  }
  mergedMetro.set(metro, out);
  return out;
}

// Metro JSON is immutable for the lifetime of a page. Reuse the merged interchange list
// while GPS updates recompute only the distance filter.
const mergedMetro = new WeakMap<MetroData, MetroStation[]>();

const railKindOf = (s: MetroStation): "metro" | "tram" =>
  s.lines.length > 0 && s.lines.every(l => l.startsWith("T")) ? "tram" : "metro";

// The metro, tram and suburban stations within radiusM of `at` ([lat, lon]), nearest first, one card each.
export function nearbyRail(at: [number, number], metro: MetroData | null | undefined, suburban: SuburbanData | null | undefined,
  radiusM = 900): NearRail[] {
  const out: NearRail[] = [];
  const seen = new Set<string>();
  const add = (r: NearRail) => {
    if (seen.has(r.card.id)) return;
    seen.add(r.card.id);
    out.push(r);
  };
  if (metro) for (const s of mergeMetroStations(metro)) {
    const d = between(at, [s.lat, s.lon]);
    if (d > radiusM) continue;
    add({ kind: railKindOf(s), name: s.name, lat: s.lat, lon: s.lon, m: Math.round(d), lines: s.lines, card: stationCard(s.name, s.lines) });
  }
  if (suburban) for (const s of suburban.stations ?? []) {
    const d = between(at, [s.lat, s.lon]);
    if (d > radiusM) continue;
    add({ kind: "suburban", name: s.name, lat: s.lat, lon: s.lon, m: Math.round(d),
      lines: [...new Set(s.corridors ?? [])].sort(byLine), card: railStationCard(s.id, s.name) });
  }
  return out.sort((a, b) => a.m - b.m);
}

// The home list's order (as on the app, home_sheet.dart): nearest bus stop first, then nearest rail station, then
// the rest by distance, at most max. The nearest metro, tram and suburban station within keepM stays even when
// closer bus stops would fill the list. A bus stop and a station never merge, even with one name.
export function orderNearby(buses: Omit<NearBus, "kind">[], rails: NearRail[], o: { max?: number; keepM?: number } = {}): NearPlace[] {
  const max = o.max ?? 8, keepM = o.keepM ?? 1000;
  const all: NearPlace[] = [
    ...buses.map(b => ({ ...b, kind: "bus" as const })),
    ...rails,
  ].sort((a, b) => a.m - b.m);
  const first = all.find(p => p.kind === "bus") ?? null;
  const firstRail = all.find(p => p.kind !== "bus") ?? null;
  const keep = new Set<NearPlace>();
  for (const k of ["metro", "tram", "suburban"] as const) {
    const p = all.find(x => x.kind === k && x.m <= keepM);
    if (p) keep.add(p);
  }
  if (first) keep.add(first);
  if (firstRail) keep.add(firstRail);
  const ordered = [first, firstRail, ...all.filter(p => p && p !== first && p !== firstRail)].filter((p): p is NearPlace => p !== null);
  let room = max - ordered.filter(p => keep.has(p)).length;
  return ordered.filter(p => keep.has(p) || room-- > 0).slice(0, max);
}

export const nearKindLabel = (k: NearKind) =>
  k === "bus" ? "στάση λεωφορείων" : k === "metro" ? "μετρό" : k === "tram" ? "τραμ" : "προαστιακός";

// The lines of the first n groups, once each: what the map shows when «Κοντά σου» opens.
export function focusLines(groups: NearGroup[], n = 3): string[] {
  return [...new Set(groups.slice(0, n).flatMap(g => g.lines))];
}

export type Perm = "granted" | "denied" | "prompt" | "unknown";

// A linked card, chosen city or favourites take precedence. Only a current
// permission grant can start geolocation without a tap.
export function onOpen(o: { linked: boolean; perm: Perm; picked?: boolean; favs?: boolean }): "load" | "button" | "none" | "favs" {
  if (o.linked || o.picked) return "none";
  if (o.favs) return "favs";
  if (o.perm === "granted") return "load";
  return o.perm === "denied" ? "none" : "button";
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
