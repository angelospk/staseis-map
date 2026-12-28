// ETA lab: how close the live arrival prediction is to when the bus really passes the stop.
// A fix is one vehicle position (Unix seconds); a pred is one arrival the API showed.
//   bunx vitest run tests/eta-lab.test.ts

import { projectCandidates } from "../../src/lib/predict";

export interface Fix { t: number; lat: number; lon: number; line?: string }
// q: when we asked, at: the arrival it predicted (Unix seconds). The optional fields are missing
// from rows sampled before the sampler kept them (2026-12-28), or when the server does not send them.
export interface Pred {
  q: number;
  stop: string;
  vehicle: string;
  at: number;
  line?: string;
  position_at?: number;
  stops_away?: number | null;
  distance_m?: number | null;
  trip_id?: string | null;
  delay_s?: number;
  at_low?: number;
  at_high?: number;
  waiting?: boolean;
}

// The row the sampler writes for one live arrival of /v1/stops/{id}; JSON drops the undefined ones.
export function predRow(q: number, stop: string, a: Omit<Pred, "q" | "stop">): Pred {
  const { line, vehicle, at, position_at, stops_away, distance_m, trip_id, delay_s, at_low, at_high, waiting } = a;
  return { q, stop, line, vehicle, at, position_at, stops_away, distance_m, trip_id, delay_s, at_low, at_high, waiting };
}

// One variant of a line: its shape ([lat, lon]) and its stops in order, `s` metres from the start.
export interface Route { shape: [number, number][]; stops: { id: string; s: number }[] }

export interface Bucket {
  label: string;
  n: number;
  median_abs_s: number | null;
  p90_abs_s: number | null;
  mean_s: number | null;     // signed: negative = we said earlier than it came
  within_60: number | null;  // share with |error| <= 60 s
  within_120: number | null;
}

export interface Score {
  matched: number;
  phantom: number;
  unresolved: number;
  all: Bucket;
  buckets: Bucket[];         // always 0-5′, 5-10′, 10-20′, 20′+, in that order
}

const M_LAT = 111195;
const LABELS = ["0-5′", "5-10′", "10-20′", "20′+"];

// Equirectangular metres: fine at city scale, and the stop is never more than a few km away.
function metres(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const dy = (bLat - aLat) * M_LAT;
  const dx = (bLon - aLon) * M_LAT * Math.cos(((aLat + bLat) / 2) * Math.PI / 180);
  return Math.hypot(dx, dy);
}

// Without a route (see passesFor): when the vehicle passes the stop at or after `after`: a fix inside 40 m, else the crossing
// of the leg whose two ends add up to about its length (the stop lies on the segment).
export function passTime(fixes: Fix[], stop: { lat: number; lon: number }, after = -Infinity): number | null {
  const fx = [...fixes].sort((a, b) => a.t - b.t);
  for (let i = 0; i < fx.length; i++) {
    const b = fx[i];
    const dB = metres(b.lat, b.lon, stop.lat, stop.lon);
    if (b.t >= after && dB <= 40) {
      // A bus that waits here (a terminus, a layover) passes when it leaves: that is what
      // the prediction there means. A short stop stays the arrival. The wait runs over
      // every fix inside, also across a gap in the fixes and from before `after`, and ends
      // only at a fix outside.
      const inside = (k: number) => metres(fx[k].lat, fx[k].lon, stop.lat, stop.lon) <= 40;
      let first = i, last = i;
      while (first > 0 && inside(first - 1)) first--;
      while (last + 1 < fx.length && inside(last + 1)) last++;
      if (fx[last].t - fx[first].t < 120) return b.t;
      if (last + 1 >= fx.length) return null;   // still waiting when the data ends
      return fx[last].t;
    }
    const a = fx[i - 1];
    if (!a) continue;
    const dA = metres(a.lat, a.lon, stop.lat, stop.lon);
    const ab = metres(a.lat, a.lon, b.lat, b.lon);
    if (!(ab > 0) || dA + dB <= 0) continue;
    if (dA + dB > 1.3 * ab + 50) continue;   // a parallel street, not a pass
    const pass = a.t + (b.t - a.t) * dA / (dA + dB);
    if (pass >= after) return pass;
  }
  return null;
}

const STAND_M = 30;     // a smaller move is a standing bus with GPS noise
const GAP_S = 300;      // two fixes farther apart say nothing about when it passed between them
const NEAR_STOP_M = 1500;
const ARRIVE_M = 15;    // the bus is at the stop this many metres before its point
const MAX_MPS = 20;

// When the vehicle passes the point `s` metres along the shape, interpolated between two fixes.
// A road driven both ways puts a fix on two places of the shape. The right pair of places is the one
// as far apart along the shape as the two fixes are on the ground, in the direction of travel, so the
// opposite stop is not a pass. Fixes closer than 30 m form a cluster: a cluster that gets away from
// its first place is slow real movement (its small steps are checked and can cross the target), while
// a cluster that stays within 30 m is a standing bus with GPS noise and gives no pass.
export function routePasses(fixes: Fix[], shape: [number, number][], s: number, stop: { lat: number; lon: number }): number[] {
  const target = s - ARRIVE_M, out: number[] = [];
  const check = (a: Fix, b: Fix) => {
    const dt = b.t - a.t;
    if (!(dt > 0) || dt > GAP_S) return;
    if (metres(a.lat, a.lon, stop.lat, stop.lon) > NEAR_STOP_M &&
        metres(b.lat, b.lon, stop.lat, stop.lon) > NEAR_STOP_M) return;
    const ground = metres(a.lat, a.lon, b.lat, b.lon);
    if (!(ground > 0)) return;
    let best = Infinity, from = 0, to = 0;
    const ends = projectCandidates(shape, [b.lon, b.lat]);
    for (const x of projectCandidates(shape, [a.lon, a.lat])) for (const y of ends) {
      const cost = Math.abs(y.s - x.s - ground) + x.offM + y.offM;
      if (cost < best) { best = cost; from = x.s; to = y.s; }
    }
    if (from < target && target <= to && to - from <= MAX_MPS * dt + 100) {
      out.push(a.t + dt * (target - from) / (to - from));
    }
  };
  const sorted = [...fixes].sort((x, y) => x.t - y.t);
  let cluster: Fix[] = [];
  const flush = () => {
    if (cluster.length >= 2) {
      const first = cluster[0], last = cluster[cluster.length - 1];
      if (metres(first.lat, first.lon, last.lat, last.lon) >= STAND_M) {
        for (let i = 1; i < cluster.length; i++) check(cluster[i - 1], cluster[i]);
      }
    }
    cluster = [];
  };
  for (const b of sorted) {
    if (!cluster.length) { cluster = [b]; continue; }
    const a = cluster[cluster.length - 1];
    const dt = b.t - a.t;
    if (metres(a.lat, a.lon, b.lat, b.lon) < STAND_M && dt > 0 && dt <= GAP_S) {
      cluster.push(b);
    } else {
      flush();
      check(a, b);
      cluster = [b];
    }
  }
  flush();
  return out;
}

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
}

function p90(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(0.9 * s.length) - 1))];
}

function bucket(label: string, errs: number[]): Bucket {
  const abs = errs.map(e => Math.abs(e)), n = errs.length;
  return {
    label,
    n,
    median_abs_s: median(abs),
    p90_abs_s: p90(abs),
    mean_s: n ? errs.reduce((a, e) => a + e, 0) / n : null,
    within_60: n ? abs.filter(e => e <= 60).length / n : null,
    within_120: n ? abs.filter(e => e <= 120).length / n : null,
  };
}

// The pass each pred waited for; null: none seen (phantom); undefined: the data ends too soon.
// A bus stays listed at the stop until it passes, so a trip is one run of
// preds for the same stop|vehicle with no gap over 15 min, and its pass must come between
// 60 s before the question and 5 min after the run's last listing. A pass later than that
// is the next lap. Without one, a run that ends within 15 min of the data's end is
// unresolved, not phantom: it may still go on.
// `keep` picks the rows that count; the others still extend the runs (a run across midnight).
function* match(preds: Pred[], passes: Record<string, number[]>, end: number, keep: (p: Pred) => boolean): Generator<[Pred, number | null | undefined]> {
  const runEnd = new Map<Pred, number>(), byKey: Record<string, Pred[]> = {};
  for (const p of preds) (byKey[`${p.stop}|${p.vehicle}`] ??= []).push(p);
  for (const ps of Object.values(byKey)) {
    ps.sort((a, b) => a.q - b.q);
    for (let i = ps.length - 1, last = Infinity; i >= 0; i--) {
      if (i === ps.length - 1 || ps[i + 1].q - ps[i].q > 900) last = ps[i].q;
      runEnd.set(ps[i], last);
    }
  }
  for (const p of preds) {
    if (!keep(p)) continue;
    const last = runEnd.get(p)!;
    const actual = (passes[`${p.stop}|${p.vehicle}`] ?? []).find(x => x >= p.q - 60 && x <= last + 300);
    yield [p, actual ?? (last + 900 > end ? undefined : null)];
  }
}

// One row per pred, by the real time to the pass.
export function score(preds: Pred[], passes: Record<string, number[]>, end: number, keep: (p: Pred) => boolean = () => true): Score {
  const errs: number[][] = LABELS.map(() => []);
  const all: number[] = [];
  let matched = 0, phantom = 0, unresolved = 0;
  for (const [p, actual] of match(preds, passes, end, keep)) {
    if (actual === undefined) { unresolved++; continue; }
    if (actual === null) { phantom++; continue; }
    matched++;
    const err = p.at - actual, horizon = Math.max(0, actual - p.q);
    errs[horizon < 300 ? 0 : horizon < 600 ? 1 : horizon < 1200 ? 2 : 3].push(err);
    all.push(err);
  }
  return { matched, phantom, unresolved, all: bucket("όλα", all), buckets: LABELS.map((l, i) => bucket(l, errs[i])) };
}

// One group of shown minutes. Errors are actual − predicted: + = the bus came later than we said
// (the opposite sign of Bucket.mean_s).
export interface ShownGroup {
  label: string;
  n: number;                  // preds with a seen pass
  coverage: number | null;    // n / (n + phantom)
  p15_s: number | null;
  median_s: number | null;
  p85_s: number | null;
  within_120: number | null;
  in_range: number | null;    // share inside at_low..at_high, over the rows that had them
}

export interface ShownScore {
  all: ShownGroup[];          // always one per SHOWN label, in that order
  by_stop: Record<string, ShownGroup[]>;
  by_line: Record<string, ShownGroup[]>;
  by_stop_line: Record<string, ShownGroup[]>;   // "<stop> <line>"
}

const SHOWN: [label: string, max: number][] = [["τώρα", 0], ["1-2′", 2], ["3-5′", 5], ["6-10′", 10], ["11-15′", 15], ["16-20′", 20], ["21′+", Infinity]];

// The minutes on the stop card when we asked; 0 = «τώρα».
export function shownMinutes(p: Pred): number {
  const s = p.at - p.q;
  return s < 45 ? 0 : Math.max(1, Math.round(s / 60));
}

// Linear between the two nearest ranks.
function quantile(sorted: number[], f: number): number | null {
  if (!sorted.length) return null;
  const x = f * (sorted.length - 1), i = Math.floor(x);
  return sorted[i] + (x - i) * ((sorted[i + 1] ?? sorted[i]) - sorted[i]);
}

export function scoreShown(preds: Pred[], passes: Record<string, number[]>, end: number, keep: (p: Pred) => boolean = () => true): ShownScore {
  interface Acc { errs: number[]; phantom: number; ranged: number; inside: number }
  const empty = (): Acc[] => SHOWN.map(() => ({ errs: [], phantom: 0, ranged: 0, inside: 0 }));
  const all = empty(), stops: Record<string, Acc[]> = {}, lines: Record<string, Acc[]> = {}, both: Record<string, Acc[]> = {};
  for (const [p, actual] of match(preds, passes, end, keep)) {
    if (actual === undefined) continue;
    const m = shownMinutes(p), g = SHOWN.findIndex(([, max]) => m <= max);
    const groups = [all, stops[p.stop] ??= empty()];
    if (p.line) groups.push(lines[p.line] ??= empty(), both[`${p.stop} ${p.line}`] ??= empty());
    for (const { [g]: acc } of groups) {
      if (actual === null) { acc.phantom++; continue; }
      acc.errs.push(actual - p.at);
      if (p.at_low == null || p.at_high == null) continue;
      acc.ranged++;
      if (actual >= p.at_low && actual <= p.at_high) acc.inside++;
    }
  }
  const close = (accs: Acc[]): ShownGroup[] => accs.map(({ errs, phantom, ranged, inside }, i) => {
    const e = errs.sort((a, b) => a - b), n = e.length;
    return {
      label: SHOWN[i][0], n, coverage: n + phantom ? n / (n + phantom) : null,
      p15_s: quantile(e, 0.15), median_s: quantile(e, 0.5), p85_s: quantile(e, 0.85),
      within_120: n ? e.filter(x => Math.abs(x) <= 120).length / n : null,
      in_range: ranged ? inside / ranged : null,
    };
  });
  const each = (r: Record<string, Acc[]>) => Object.fromEntries(Object.entries(r).map(([k, a]) => [k, close(a)]));
  return { all: close(all), by_stop: each(stops), by_line: each(lines), by_stop_line: each(both) };
}

// Every pass of every stop|vehicle pair the preds mention (a bus can loop and pass twice), along the
// routes of the lines it was predicted on. The 40 m circle stays for a line without a route, and for the
// first or last stop of one: there the bus waits, and its pass is when it leaves.
export function passesFor(
  preds: Pred[],
  fixesByVehicle: Record<string, Fix[]>,
  stops: Record<string, { lat: number; lon: number }>,
  routes: Record<string, Route[]> = {},
): Record<string, number[]> {
  const linesOf: Record<string, Set<string | undefined>> = {};
  for (const p of preds) (linesOf[`${p.stop}|${p.vehicle}`] ??= new Set()).add(p.line);
  const out: Record<string, number[]> = {};
  for (const [key, lines] of Object.entries(linesOf)) {
    const [id, vehicle] = key.split("|"), stop = stops[id], fixes = fixesByVehicle[vehicle], times: number[] = [];
    if (stop && fixes?.length) {
      for (const line of lines) {
        const own = line === undefined ? fixes.filter(f => f.line == null) : fixes.filter(f => f.line === line);
        const unlabelled = fixes.filter(f => f.line == null);
        if (!own.length) {
          // Old fix rows have no line metadata: circle only those, never explicit other-line rows.
          if (unlabelled.length && (line === undefined || !fixes.some(f => f.line === line))) {
            times.push(...circlePasses(unlabelled, stop));
          }
          continue;
        }
        const on = (line !== undefined && routes[line] || []).map(r => ({ r, i: r.stops.findIndex(s => s.id === id) })).filter(x => x.i >= 0);
        if (!on.length || on.some(({ r, i }) => i === 0 || i === r.stops.length - 1)) {
          times.push(...circlePasses(own, stop));
          continue;
        }
        for (const { r, i } of on) times.push(...routePasses(own, r.shape, r.stops[i].s, stop));
      }
    }
    // Two variants of a line see the same pass: a later one must be at least 2 min after the last.
    out[key] = times.sort((a, b) => a - b).filter((t, i, all) => !i || t - all[i - 1] >= 120);
  }
  return out;
}

function circlePasses(fixes: Fix[], stop: { lat: number; lon: number }): number[] {
  const times: number[] = [];
  for (let after = -Infinity; ;) {
    const t = passTime(fixes, stop, after);
    if (t === null) return times;
    times.push(t);
    after = t + 120;
  }
}

// What the ⓘ sheet shows (web#27): the three buckets under 20′ only, because past 20′ the bus
// is often still before its start and the time comes from the timetable. Read by
// src/lib/eta-accuracy.ts; bump `v` on any change of shape.
export interface Published {
  v: 1;
  from: string;
  to: string;
  stops: number;
  preds: number;             // matched + phantom
  buckets: { label: string; n: number; median_s: number; within_120: number }[];
  phantom_share: number;
}

export function summary(s: Score, at: { from: string; to: string; stops: number }): Published {
  const preds = s.matched + s.phantom;
  return {
    v: 1, ...at, preds,
    buckets: s.buckets.slice(0, 3).filter(b => b.n > 0).map(b => ({
      label: b.label, n: b.n, median_s: Math.round(b.median_abs_s!), within_120: Math.round(100 * b.within_120!) / 100,
    })),
    phantom_share: preds ? Math.round(100 * s.phantom / preds) / 100 : 0,
  };
}
