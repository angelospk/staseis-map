// The exits of the Athens metro stations, offline (public/metro-exits.json, a copy of the app's
// assets/metro_exits.json, © OpenStreetMap contributors, ODbL): each exit's place, its name
// («Πλατεία Συντάγματος») and whether it has a lift. The station card lists them; the planner names
// the exit nearest to where the trip goes on («Έξοδος: …», «Είσοδος: …»).
//
// The file's station names are as OSM has them («ΣΥΝΤΑΓΜΑ», «Σύνταγμα (Κέντρο)», «Ν.ΚΟΣΜΟΣ»), so a name is
// looked up in a normal form (capitals, no accents, no «ΣΤ.» before it, no «(…)» after it); a short word
// matches the long one it starts («Ν. ΚΟΣΜΟΣ» is «ΝΕΟΣ ΚΟΣΜΟΣ»). A name that still misses, given the
// station's place, takes the station whose exits are within NEAR_M of it.

import { distM, type Pt } from "./geo";
import type { PlanStep } from "./plan";

export interface MetroExit { lat: number; lon: number; name: string | null; wheelchair: boolean }   // wheelchair: a lift (OSM wheelchair=yes)
export type NamedMetroExit = MetroExit & { name: string };

const NEAR_M = 300;   // a station's place this close to an exit: that station's exits

const ACCENTS: Record<string, string> = {
  "Ά": "Α", "Έ": "Ε", "Ή": "Η", "Ί": "Ι", "Ϊ": "Ι", "Ό": "Ο", "Ύ": "Υ", "Ϋ": "Υ", "Ώ": "Ω",
  "ΐ": "Ι", "ΰ": "Υ", "ς": "Σ",
};
const PAREN = /\([^)]*\)/g;
const PUNCT = /[.\-/,]/g;
const SPACE = /\s+/g;
const PREFIX = /^(ΣΤΑΘΜΟΣ|ΜΕΤΡΟ|ΣΤ)\s+/;

/** A station name in the form the lookup compares: «Στ. Σύνταγμα (Κέντρο)» → «ΣΥΝΤΑΓΜΑ». */
export function normStation(name: string): string {
  let s = "";
  for (const ch of name.toUpperCase()) {
    const code = ch.codePointAt(0)!;
    if (code >= 0x300 && code <= 0x36f) continue;   // a combining accent (ΐ upper-cased is Ι + ̈ + ́)
    s += ACCENTS[ch] ?? ch;
  }
  s = s.replace(PAREN, " ").replace(PUNCT, " ").replace(SPACE, " ").trim();
  const cut = s.replace(PREFIX, "");
  return cut || s;
}

// Two normal names are the same station when they have as many words and each word of one starts the other's
// («Ν ΚΟΣΜΟΣ» and «ΝΕΟΣ ΚΟΣΜΟΣ», «ΑΓ ΔΗΜΗΤΡΙΟΣ» and «ΑΓΙΟΣ ΔΗΜΗΤΡΙΟΣ»).
function sameWords(a: string, b: string): boolean {
  const x = a.split(" "), y = b.split(" ");
  if (x.length !== y.length) return false;
  return x.every((w, i) => w.startsWith(y[i]) || y[i].startsWith(w));
}

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export class MetroExits {
  private constructor(private readonly by: Map<string, MetroExit[]>) {}

  static readonly empty = new MetroExits(new Map());

  /** The asset's JSON: {"stations": {"ΣΥΝΤΑΓΜΑ": [{"lat", "lon", "name"?, "wheelchair"?}, …]}}. Two names of one
   *  station («ΣΥΝΤΑΓΜΑ» and «Σύνταγμα (Κέντρο)», «Ν.ΚΟΣΜΟΣ» and «Νέος Κόσμος») join; the same exit twice stays once. */
  static parse(raw: unknown): MetroExits {
    let j: unknown = raw;
    if (typeof raw === "string") {
      try { j = JSON.parse(raw); } catch { return MetroExits.empty; }
    }
    if (!isRec(j) || !isRec(j.stations)) return MetroExits.empty;
    const by = new Map<string, MetroExit[]>();
    for (const [name, value] of Object.entries(j.stations)) {
      const key = normStation(name);
      if (!key) continue;
      let list: MetroExit[] | undefined;
      for (const [k, v] of by) if (sameWords(k, key)) { list = v; break; }
      if (!list) { list = []; by.set(key, list); }
      for (const x of Array.isArray(value) ? value : []) {
        if (!isRec(x)) continue;
        const lat = typeof x.lat === "number" && Number.isFinite(x.lat) ? x.lat : null;
        const lon = typeof x.lon === "number" && Number.isFinite(x.lon) ? x.lon : null;
        if (lat == null || lon == null) continue;
        const trimmed = typeof x.name === "string" ? x.name.trim() : "";
        const nm = trimmed || null;
        if (list.some(o => o.lat === lat && o.lon === lon)) continue;
        list.push({ lat, lon, name: nm, wheelchair: x.wheelchair === true });
      }
    }
    return new MetroExits(by);
  }

  get isEmpty(): boolean { return this.by.size === 0; }

  /** Every exit of [station]; [at], the station's place, finds it when the name does not. */
  exitsOf(station: string, at?: Pt): MetroExit[] {
    const key = normStation(station);
    if (!key) return [];
    const exact = this.by.get(key);
    if (exact) return exact;
    for (const [k, v] of this.by) if (sameWords(key, k)) return v;
    if (!at) return [];
    let best: MetroExit[] | null = null;
    let bestM = NEAR_M;
    for (const list of this.by.values()) {
      for (const x of list) {
        const d = distM(at, [x.lat, x.lon]);
        if (d <= bestM) { bestM = d; best = list; }
      }
    }
    return best ?? [];
  }

  /** The exits of [station] with a name, each name once (an exit with a lift first, so its place is the one kept). */
  namedExitsOf(station: string, at?: Pt): NamedMetroExit[] {
    const out = new Map<string, NamedMetroExit>();
    for (const x of this.exitsOf(station, at)) {
      if (x.name == null) continue;
      const had = out.get(x.name);
      if (!had || (!had.wheelchair && x.wheelchair)) out.set(x.name, x as NamedMetroExit);
    }
    return [...out.values()];
  }

  /** The named exit of [station] nearest to [target]; null when the station has none. */
  bestExit(station: string, target: Pt, at?: Pt): NamedMetroExit | null {
    let best: NamedMetroExit | null = null;
    let bestM = Infinity;
    for (const x of this.exitsOf(station, at)) {
      if (x.name == null) continue;
      const d = distM(target, [x.lat, x.lon]);
      if (d < bestM) { bestM = d; best = x as NamedMetroExit; }
    }
    return best;
  }
}

export const parseMetroExits = (raw: unknown): MetroExits => MetroExits.parse(raw);

let cache: MetroExits | null = null;
let loading: Promise<MetroExits> | null = null;

/** The exits once loaded; null before. */
export const cachedMetroExits = () => cache;

/** The asset, read once. Without it (offline, a broken file): none, never an error. A failed read is not
 *  cached, so a later card or trip tries again. */
export function loadMetroExits(): Promise<MetroExits> {
  if (cache) return Promise.resolve(cache);
  if (!loading) {
    loading = fetch(`${import.meta.env.BASE_URL}metro-exits.json`)
      .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.text(); })
      .then(text => (cache = parseMetroExits(text)))
      .catch(() => MetroExits.empty)
      .finally(() => { loading = null; });
  }
  return loading;
}

const isTram = (kind: string, label: string) => kind === "tram" || /^T\d/.test(label);

/** «Έξοδος: …»/«Είσοδος: …» of a station step ([index] in [steps]): the named exit nearest to where the trip
 *  goes on (out) or comes from (in). A ride that goes straight to a street walk (no exit step) names its exit
 *  too, as on the app. An outer walk uses the chosen place (from/to), not its snapped backend point. Null: not
 *  such a step, a tram, or no named exit. */
export function stepExit(
  exits: MetroExits | null, steps: PlanStep[], index: number, from: Pt, to: Pt,
): { exit: NamedMetroExit; entry: boolean } | null {
  if (!exits || index < 0 || index >= steps.length) return null;
  const s = steps[index];
  if (s.kind === "ride") {
    // Timed results can go directly from a ride to a street walk, without an exit leg.
    if (s.ride.kind === "bus" || isTram(s.ride.kind, s.ride.label) || index + 1 >= steps.length) return null;
    const next = steps[index + 1];
    if (next?.kind !== "walk" || !s.ride.to) return null;   // no named exit for an internal transfer
    const e = exits.bestExit(s.ride.to, next.toName === null ? to : next.to, s.toAt);
    return e ? { exit: e, entry: false } : null;
  }
  if (s.kind !== "station" || !(s.entry || s.exit)) return null;
  // The train it leaves or boards: a tram stop has no exits.
  const ride = s.exit
    ? steps.slice(0, index).reverse().find(x => x.kind === "ride")
    : steps.slice(index + 1).find(x => x.kind === "ride");
  if (ride?.kind === "ride" && isTram(ride.ride.kind, ride.ride.label)) return null;
  let p: Pt | null = null;
  if (s.exit) {
    const next = steps[index + 1];
    if (next?.kind === "walk") p = next.toName === null ? to : next.to;
    else if (next?.kind === "ride") p = next.fromAt;
    else if (next?.kind === "station") p = next.at;
    p ??= to;
  } else {
    const prev = steps[index - 1];
    if (prev?.kind === "walk") p = prev.first ? from : prev.from;
    else if (prev?.kind === "ride") p = prev.toAt;
    else if (prev?.kind === "station") p = prev.at;
    p ??= from;
  }
  const e = exits.bestExit(s.station, p, s.at);
  return e ? { exit: e, entry: !!s.entry } : null;
}
