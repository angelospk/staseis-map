// Bus and trolley stops on the map (from zoom STOPS_ZOOM), out of public/trips.json, and what a tapped
// stop's card shows: the lines that call there, the stop of the same name across the street, and the
// live arrivals (backend GET /v1/stops/{id}) grouped by line and headsign.

// No value import of trip.ts: it loads with the planner only.
import { distanceM } from "./glide";
import { bearingDeg } from "./heading";
import { fold } from "./search";
import { ageLabel, isStalePos } from "./format";
import type { TripIndex } from "./trip";

export const STOPS_ZOOM = 15;
export const TWIN_M = 200;   // the same name closer than this is the stop across the street
export const ACROSS_M = 100; // another name closer than this, where a shared line runs the other way, is too

export interface StopArrival {
  line: string; headsign: string; variant: string; vehicle: string;
  eta_s: number; at: number; delay_s: number; position_at: number;
  source?: "live" | "schedule";   // contract rev 8; "schedule": a trip with no bus yet
  // rev 8; null: unmatched (trip_id, scheduled) or unknown; missing: an older server
  trip_id?: string | null; scheduled?: number | null; stops_away?: number | null; distance_m?: number | null;
  // rev 28, live rows in Athens: 8 in 10 buses came between at_low and at_high (Unix s); waiting: still at its first stop
  at_low?: number; at_high?: number; waiting?: boolean;
}
// Contract rev 18: how often a line usually passes at this hour of this kind of day, learnt from the past
// weeks; next_at only when the weeks agree and today's timetable has a run near it (the server decides).
export interface Usual {
  line: string; headsign: string; day_type: string; days: number;
  headway_min: number | null; next_hour_headway_min: number | null; next_at: number | null; spread_s: number | null;
}
export interface StopBoard {
  stop: { id: string; name: string; lat: number; lon: number; code?: string };   // code: rev 21, OASA only
  lines: string[];
  arrivals: StopArrival[];
  usual?: Usual[];   // rev 18; missing: an older server
  updated_at: number;
  refreshing?: boolean;   // citybus: a stale board, a new one is on its way (staseis-rt#136)
  warming?: boolean;   // rev 22: after a restart a line of the stop has no poll yet, so its buses may be missing
}

// West, south, east, north.
export type StopBox = [number, number, number, number];

// The map gets only the stops it can show: inside `box` (null: none), and always the open one (`keep`).
// The whole city's stops (8300 in Athens) in a GeoJSON source held ~90 MB in MapLibre's worker.
export function busStopsFC(ix: TripIndex, box?: StopBox | null, keep?: number | null): GeoJSON.FeatureCollection<GeoJSON.Point> {
  const features: GeoJSON.Feature<GeoJSON.Point>[] = [];
  ix.s.forEach(([, lat, lon], i) => {
    if (i !== keep && box !== undefined && (!box || lon < box[0] || lat < box[1] || lon > box[2] || lat > box[3])) return;
    features.push({ type: "Feature", id: i, geometry: { type: "Point", coordinates: [lon, lat] }, properties: { i } });
  });
  return { type: "FeatureCollection", features };
}

// The index of the stop with a GTFS id (a picked line's stops carry ids), or -1.
const byId = new WeakMap<TripIndex, Map<string, number>>();
export function stopIndex(ix: TripIndex, id: string): number {
  let m = byId.get(ix);
  if (!m) byId.set(ix, (m = new Map(ix.s.flatMap(([, , , sid], i) => (sid ? [[sid, i] as [string, number]] : [])))));
  return m.get(id) ?? -1;
}

const byLine = (a: string, b: string) => a.localeCompare(b, "el", { numeric: true });

// Reverse index built lazily once per TripIndex: O(1) lookup for linesAt, adjacent and headings.
interface StopRev {
  lines: Map<number, { line: string; variants: string[] }[]>;
  adj: Map<number, Set<number>>;
  passes: Map<number, { line: string; prev: number; next: number }[]>;
}
const revCache = new WeakMap<TripIndex, StopRev>();
function revOf(ix: TripIndex): StopRev {
  let r = revCache.get(ix);
  if (r) return r;
  const lineMap = new Map<number, Map<string, string[]>>();
  const adj = new Map<number, Set<number>>();
  const passes = new Map<number, { line: string; prev: number; next: number }[]>();
  const link = (a: number, b: number) => {
    let sa = adj.get(a); if (!sa) adj.set(a, (sa = new Set())); sa.add(b);
    let sb = adj.get(b); if (!sb) adj.set(b, (sb = new Set())); sb.add(a);
  };
  for (const [line, vs] of Object.entries(ix.l)) {
    for (const [v, seq] of Object.entries(vs)) {
      const seenInVar = new Set<number>();
      for (let p = 0; p < seq.length; p++) {
        const k = seq[p];
        if (!seenInVar.has(k)) {
          seenInVar.add(k);
          let lm = lineMap.get(k);
          if (!lm) lineMap.set(k, (lm = new Map()));
          let vl = lm.get(line);
          if (!vl) lm.set(line, (vl = []));
          vl.push(v);
        }
        if (p > 0) link(seq[p - 1], k);
        if (seq.length >= 2) {
          const prev = seq[Math.max(0, p - 1)], next = seq[Math.min(seq.length - 1, p + 1)];
          if (prev !== next) {
            let pl = passes.get(k);
            if (!pl) passes.set(k, (pl = []));
            pl.push({ line, prev, next });
          }
        }
      }
    }
  }
  const lines = new Map<number, { line: string; variants: string[] }[]>();
  for (const [k, lm] of lineMap) {
    const arr: { line: string; variants: string[] }[] = [];
    for (const [line, variants] of lm) arr.push({ line, variants });
    arr.sort((a, b) => byLine(a.line, b.line));
    lines.set(k, arr);
  }
  revCache.set(ix, (r = { lines, adj, passes }));
  return r;
}

// The lines that call at stop i, with their variants through it.
export function linesAt(ix: TripIndex, i: number): { line: string; variants: string[] }[] {
  return revOf(ix).lines.get(i) ?? [];
}

// The same from the board alone, until the stop index loads: its lines, with the variants of their arrivals.
export function boardLines(b: StopBoard): { line: string; variants: string[] }[] {
  return b.lines.map(line => ({ line, variants: [...new Set(b.arrivals.filter(a => a.line === line).map(a => a.variant))].sort() }))
    .sort((a, b) => byLine(a.line, b.line));
}

// The lines with a bus on its way, soonest first: their files are loaded ahead, so a tapped bus shows its stops at once.
export function linesToWarm(arrivals: StopArrival[], max = 4): string[] {
  const out: string[] = [];
  for (const a of [...arrivals].sort((x, y) => x.eta_s - y.eta_s)) {
    if (a.source !== "schedule" && !out.includes(a.line)) out.push(a.line);
  }
  return out.slice(0, max);
}

// The stops across the street from stop i, nearest first; m in metres. Either the same name within TWIN_M,
// or (a loop line's «1η/2η ΚΟΜΒΟΣ») another name within ACROSS_M where a line of both runs the other way.
export function twins(ix: TripIndex, i: number): { i: number; m: number }[] {
  const [name, lat, lon] = ix.s[i], key = fold(name);
  const dLat = TWIN_M / 110_574 + 1e-5;
  const dLon = TWIN_M / (111_320 * Math.max(0.1, Math.cos((lat * Math.PI) / 180))) + 1e-5;
  const out: { i: number; m: number }[] = [];
  let mine: Map<string, number[]> | undefined;
  let adjSet: Set<number> | undefined;
  for (let j = 0; j < ix.s.length; j++) {
    if (j === i) continue;
    const [n, la, lo] = ix.s[j];
    if (Math.abs(la - lat) > dLat || Math.abs(lo - lon) > dLon) continue;
    const m = distanceM([lon, lat], [lo, la]);
    if (m <= TWIN_M && fold(n) === key) out.push({ i: j, m: Math.round(m) });
    else if (m <= ACROSS_M) {
      adjSet ??= revOf(ix).adj.get(i);
      if (adjSet?.has(j)) continue;
      mine ??= headings(ix, i);
      const theirs = headings(ix, j);
      let opposite = false;
      for (const [line, hs] of mine) {
        const th = theirs.get(line);
        if (th && th.some(b => hs.some(a => angleDiff(a, b) > 120))) { opposite = true; break; }
      }
      if (opposite) out.push({ i: j, m: Math.round(m) });
    }
  }
  return out.sort((a, b) => a.m - b.m);
}

const angleDiff = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

// Which way each line runs at stop k: per line, the bearing from the stop before to the stop after, per pass.
function headings(ix: TripIndex, k: number): Map<string, number[]> {
  const out = new Map<string, number[]>();
  const list = revOf(ix).passes.get(k);
  if (!list) return out;
  const at = (x: number): [number, number] => [ix.s[x][2], ix.s[x][1]];
  for (const { line, prev, next } of list) {
    let hs = out.get(line);
    if (!hs) out.set(line, (hs = []));
    hs.push(bearingDeg(at(prev), at(next)));
  }
  return out;
}

// Where a bus runs to: OASA headsigns name the route end to end ("ΠΕΙΡΑΙΑΣ - ΣΥΝΤΑΓΜΑ"), the last is the end.
// The places of a headsign: split at " - ", but not inside brackets ("ΛΑΓΚΑΔΑΣ - ΘΕΣ/ΝΙΚΗ (ΛΑΓΚΑΔΑΣ - ΛΑΓΥΝΑ - ΘΕΣ/ΝΙΚΗ)").
function places(headsign: string): string[] {
  const out: string[] = [];
  let depth = 0, from = 0;
  for (let i = 0; i < headsign.length; i++) {
    const c = headsign[i];
    if (c === "(") depth++;
    else if (c === ")") depth = Math.max(0, depth - 1);
    else if (!depth && headsign.startsWith(" - ", i)) { out.push(headsign.slice(from, i)); from = i + 3; i += 2; }
  }
  out.push(headsign.slice(from));
  return out;
}
export const toward = (headsign: string) => places(headsign).pop()!.trim() || headsign;

// Where a bus of `line`/`variant` at stop k runs to. On a loop the headsign names the turn (OASA: "ΣΤ. ΚΟΡΩΠΙ -
// ... - ΑΥΛΑΚΙ"), the same on both sides of a road; after the turn the bus runs back to the start: back, and to
// is the headsign's first place (or the first stop). The turn: the stop named as the headsign's end, else the
// stop farthest from the start. Anything unknown: the headsign's end.
export function headTo(ix: TripIndex, line: string, variant: string, k: number, headsign: string): { to: string; back: boolean } {
  const end = toward(headsign), plain = { to: destinationOf(ix, line, variant) ?? end, back: false };
  const seq = ix.l[line]?.[variant];
  const p = seq ? seq.indexOf(k) : -1;
  if (!seq || p < 0 || seq.length < 3) return plain;
  const pt = (x: number): [number, number] => [ix.s[x][2], ix.s[x][1]];
  const first = seq[0], last = seq[seq.length - 1];
  if (first !== last) return plain;   // a loop starts and ends at one stop
  const key = fold(end);
  let turn = seq.findIndex(x => fold(ix.s[x][0]) === key);
  if (turn < 0) {
    let far = -1;
    seq.forEach((x, q) => { const d = distanceM(pt(first), pt(x)); if (d > far) { far = d; turn = q; } });
  }
  if (p <= turn) return plain;
  const parts = places(headsign);
  return { to: parts.length > 1 ? parts[0].trim() : ix.s[first][0], back: true };
}

// The variant's end as the stop index has it (destination.ts, built into trips*.json), or null.
export function destinationOf(ix: TripIndex, line: string, variant: string): string | null {
  const k = ix.d?.h?.[line]?.[variant];
  return k == null || ix.d!.n[k] == null ? null : ix.d!.n[k].toLocaleUpperCase("el");
}

// The end of a line at stop k: the end of its variants that pass there (not those that end there), when they
// all have one and it is the same; else null. For a row with no variant, and the lines with no bus near.
export function lineTowardAt(ix: TripIndex, line: string, k: number): string | null {
  const names = new Set<string | null>();
  for (const [v, seq] of Object.entries(ix.l[line] ?? {})) {
    const p = seq.indexOf(k);
    if (p >= 0 && p < seq.length - 1) names.add(destinationOf(ix, line, v));
  }
  return names.size === 1 ? [...names][0] : null;
}

const GONE_MS = 60_000;

// here: at the stop (it is the bus's next one, at most HERE_M away); away: stops to go, from 2;
// est: no trip, a time from speed only; low, high: the range in whole minutes, rounded outwards; waiting: a live
// bus still at its first stop; age: seconds since its GPS fix. Each is left out when not so or not known.
export interface ArrivalTime { min: number; vehicle: string; late: number; here?: true; away?: number; est?: true; low?: number; high?: number; waiting?: true; age?: number }
export interface ArrivalGroup { line: string; headsign: string; variant: string; times: ArrivalTime[] }
export const HERE_M = 50;
// An old GPS fix (the map markers' STALE_POS_S, 90 s; the app's freshGpsAgeS): the row says its age.
export const isAged = (t: ArrivalTime) => t.age != null && isStalePos(t.age);

export const timeText = (t: ArrivalTime) =>
  t.here ? "στη στάση" : `${t.est ? "~" : ""}${t.min === 0 ? "τώρα" : `${t.min}′`}`;

export interface EtaView { text: string; low?: number; high?: number; waiting?: true }
const RANGE_MIN = 3, RANGE_MAX = 10;   // minutes shown as a range: nearer it says less than the number, further it is too wide

// The time of a row's first bus (web#150): its measured range at 3-10′, «~12′» further out or while it waits at its
// first stop, else timeText. cached: an old board (no network, a failed refresh) has no range, only «~N′».
export function etaView(t: ArrivalTime, cached = false, range = true): EtaView {
  if (t.here || t.min === 0) return { text: timeText(t) };
  const about = { text: `~${t.min}′` };
  if (cached) return about;
  if (!range) return { text: timeText(t) };   // range fields are Athens only (rev 28)
  if (t.waiting) return { ...about, waiting: true };
  if (t.low == null || t.high == null || t.min < RANGE_MIN) return { text: timeText(t) };
  if (t.min > RANGE_MAX) return about;
  return t.low < t.high ? { text: timeText(t), low: t.low, high: t.high } : { text: timeText(t) };
}

export const rangeText = (v: EtaView) => (v.low != null && v.high != null ? `${v.low}–${v.high}′` : v.text);

// The same for a screen reader, when the digits alone do not say it («3–7′», «~12′»); else null.
export function etaSpoken(v: EtaView): string | null {
  if (v.low != null && v.high != null) return `σε ${v.low} έως ${v.high} λεπτά`;
  const m = /^~(\d+)′$/.exec(v.text);
  return m ? `περίπου ${m[1]} ${m[1] === "1" ? "λεπτό" : "λεπτά"}` : null;
}

// Arrivals by line and headsign, soonest first, each with up to 3 times in minutes from `at` (so an
// answer cached a while still counts down); late: the delay in whole minutes. A bus more than GONE_MS past its
// time is left out. gps: false where position_at is not a GPS fix (citybus.gr): no age.
export function arrivalGroups(arrivals: StopArrival[], nowMs: number, gps = true): ArrivalGroup[] {
  const groups = new Map<string, ArrivalGroup>();
  for (const a of [...arrivals].sort((x, y) => x.at - y.at)) {
    if (a.at * 1000 < nowMs - GONE_MS) continue;   // an old answer kept through failed refreshes
    if (a.source === "schedule") continue;          // the card lists buses only
    const key = `${a.line}|${a.headsign}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { line: a.line, headsign: a.headsign, variant: a.variant, times: [] }));
    if (g.times.length >= 3) continue;
    const left = a.at * 1000 - nowMs;
    const t: ArrivalTime = { min: left < 45_000 ? 0 : Math.max(1, Math.round(left / 60_000)), vehicle: a.vehicle, late: Math.round(a.delay_s / 60) };
    if (a.stops_away === 1 && a.distance_m != null && a.distance_m <= HERE_M) t.here = true;
    if (a.stops_away != null && a.stops_away >= 2) t.away = a.stops_away;
    if (a.trip_id === null) { t.est = true; t.late = 0; }
    if (a.source === "live" && !t.est) {
      if (a.waiting === true) t.waiting = true;
      if (a.at_low != null && a.at_high != null && a.at_low <= a.at && a.at <= a.at_high) {
        t.low = Math.max(1, Math.floor((a.at_low * 1000 - nowMs) / 60_000));
        t.high = Math.max(1, Math.ceil((a.at_high * 1000 - nowMs) / 60_000));
      }
    }
    if (gps && a.position_at > 0) t.age = Math.max(0, Math.floor(nowMs / 1000 - a.position_at));
    g.times.push(t);
  }
  return [...groups.values()];
}

// What an alert at stop k watches, per line (AlertForm): each variant through the stop, boarded there.
// i: the stop's place in the variant (near `hint` when it passes twice: a loop), from: k itself.
export function alertLinesAt(ix: TripIndex, k: number, lines?: string[], hint?: Record<string, number>): { line: string; variants: { id: string; i: number; from: number }[] }[] {
  return linesAt(ix, k).filter(l => !lines || lines.includes(l.line)).map(l => ({
    line: l.line,
    variants: l.variants.map(id => {
      const seq = ix.l[l.line][id], h = hint?.[id];
      return { id, i: h != null && seq[h] === k ? h : seq.indexOf(k), from: k };
    }),
  }));
}

// The line under an arrival's headsign: where the bus is (stops to go) and how it runs. est: no trip,
// so no delay to tell; late of 2 minutes or more is late (an early bus is on time). tripless: the city's
// buses never carry a trip (citybus.gr), so one with no trip is a live GPS bus, not an estimate (rt#124).
// A bus waiting at its first stop says that instead of the stops to go: it is not «on time» before it leaves.
// An old fix says its age and never «on time»; old: the whole board is old, so where the bus was is left out too.
export function arrivalNote(t: ArrivalTime, tripless = false, old = false): { text: string; tone: "ok" | "late" | "muted" } {
  if (old || isAged(t)) {
    const pos = t.age != null ? `Θέση πριν ${ageLabel(t.age)}` : "εκτίμηση";
    if (old) return { text: pos, tone: "muted" };
    if (!t.est && t.late >= 2) return { text: `${pos} · αργεί ${t.late}′`, tone: "late" };
    const at = t.waiting ? ["στην αφετηρία"] : t.away ? [`${t.away} στάσεις πριν`] : [];
    return { text: [...at, pos].join(" · "), tone: "muted" };
  }
  if (t.here) return { text: "στη στάση", tone: "ok" };
  if (t.waiting) return t.late >= 2 ? { text: `στην αφετηρία · αργεί ${t.late}′`, tone: "late" } : { text: "στην αφετηρία", tone: "ok" };
  const where = t.away ? [`${t.away} στάσεις πριν`] : [];
  if (t.est && tripless) return { text: [...where, "ζωντανά"].join(" · "), tone: "ok" };
  if (t.est) return { text: [...where, "εκτίμηση"].join(" · "), tone: "muted" };
  if (t.late >= 2) return { text: [...where, `αργεί ${t.late}′`].join(" · "), tone: "late" };
  return { text: [...where, "στην ώρα του"].join(" · "), tone: "ok" };
}

// The name of the stop n stops before place i of a line's variant (where the bus is when an alert
// n stops before fires), or null.
export function stopBack(ix: TripIndex, line: string, variant: string, i: number, n: number): string | null {
  const seq = ix.l[line]?.[variant], k = i - n;
  return seq && k >= 0 && k < seq.length ? ix.s[seq[k]]?.[0] ?? null : null;
}

// A stop's arrival groups split into the user's lines (favourites and lines on the map) and the others.
export function mineFirst<G extends { line: string }>(groups: G[], mine: string[]): { mine: G[]; also: G[] } {
  return { mine: groups.filter(g => mine.includes(g.line)), also: groups.filter(g => !mine.includes(g.line)) };
}

const clock = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Athens", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

// The usual service of the lines with no bus on its way (groups: the live ones), one row per line and headsign
// (map#24, wording 2): the server's usual time while it is ahead, else the usual gap at this hour; rows with
// neither are left out. Nothing from a server before rev 18.
export function usualRows(usual: Usual[] | undefined, groups: ArrivalGroup[], nowMs: number): { line: string; headsign: string; variant?: string; text: string }[] {
  const out: { line: string; headsign: string; variant?: string; text: string }[] = [];
  for (const u of usual ?? []) {
    if (groups.some(g => g.line === u.line)) continue;
    const text = u.next_at != null && u.next_at * 1000 > nowMs
      ? `Συνήθως περνά ~${clock.format(new Date(u.next_at * 1000))} (από τις προηγούμενες εβδομάδες)`
      : u.headway_min != null ? `Συνήθως περνά κάθε ~${u.headway_min}′ τέτοια ώρα` : null;
    if (text) out.push({ line: u.line, headsign: u.headsign, text });
  }
  return out;
}

// The timetable runs of the lines with no bus on its way (groups: the live ones), one row per line and
// headsign with its next two times and its first variant (for headTo on a loop): all cities, including
// OASA's daily-schedule rows (`source: "schedule"`) when no bus is live. A time already past is left out.
export function scheduleRows(arrivals: StopArrival[], groups: ArrivalGroup[], nowMs: number): { line: string; headsign: string; variant: string; text: string }[] {
  const rows = new Map<string, { line: string; headsign: string; variant: string; times: number[] }>();
  for (const a of [...arrivals].sort((x, y) => x.at - y.at)) {
    if (a.source !== "schedule" || a.at * 1000 < nowMs || groups.some(g => g.line === a.line)) continue;
    const key = `${a.line}|${a.headsign}`;
    let r = rows.get(key);
    if (!r) rows.set(key, (r = { line: a.line, headsign: a.headsign, variant: a.variant, times: [] }));
    if (r.times.length < 2 && !r.times.includes(a.at)) r.times.push(a.at);   // one run on two variants: once
  }
  return [...rows.values()].map(r => ({ line: r.line, headsign: r.headsign, variant: r.variant,
    text: `Κατά πρόγραμμα ${r.times.map(t => clock.format(new Date(t * 1000))).join(", ")} · όχι live` }));
}

// The same fallback in the stop card and favourites: upcoming scheduled departures for every city,
// then the usual headway/time only for lines that have neither a live bus nor a scheduled run.
export function boardFallback(board: StopBoard, citybus: boolean, nowMs: number) {
  void citybus;   // kept for call-site compatibility: scheduled departures now show in every city
  const groups = arrivalGroups(board.arrivals, nowMs);
  const scheduled = scheduleRows(board.arrivals, groups, nowMs);
  const scheduledLines = new Set(scheduled.map(r => r.line));
  const usual = usualRows(board.usual, groups, nowMs).filter(u => !scheduledLines.has(u.line));
  return [...scheduled, ...usual];
}

// How fresh the stop card's board is: one label over its rows. first: the next bus of each row. est: a row with no
// trip (estimate); tripless: the city's buses never carry a trip (citybus.gr), so est there is still a live GPS bus;
// cached: an old board that has not refreshed yet.
export type BoardState = "offline" | "failed" | "loading" | "live" | "estimate" | "timetable" | "empty";
export function boardState(b: { offline: boolean; failed: boolean; loading: boolean; first: ArrivalTime[]; scheduled: boolean; cached?: boolean; tripless?: boolean }): BoardState {
  if (b.offline) return "offline";
  if (b.failed) return "failed";
  if (b.loading) return "loading";
  if (b.cached && b.first.length) return "estimate";
  if (b.first.some(t => (!t.est || b.tripless) && !isAged(t))) return "live";
  if (b.first.length) return "estimate";
  return b.scheduled ? "timetable" : "empty";
}
export const BOARD_LABEL: Record<BoardState, string> = {
  offline: "Χωρίς σύνδεση", failed: "Δεν ανανεώθηκε", loading: "Φορτώνουν ακόμη", live: "Ζωντανά",
  estimate: "Εκτίμηση", timetable: "Πρόγραμμα", empty: "Ενημερώθηκε",
};

// The code on the stop sign, so a rider can find the stop: OASA's stop_code from the server (rev 21;
// it differs from the stop id for a third of the stops, «040054» for 40054), elsewhere the stop id.
export function signCode(code: string | undefined, id: string | null | undefined, athens: boolean): string | null {
  if (code) return code;
  return athens ? null : id || null;
}
