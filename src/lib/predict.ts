// Predicted motion along the route between GPS updates (docs/superpowers/specs/2026-10-05-predicted-motion-design.md).
// Positions along a shape are `s`, metres from its start. Shapes are [lat, lon]; points [lon, lat].

import { distanceM, type LngLat } from "./glide";
import { bearingDeg } from "./heading";
import { headingAlong } from "./turn";
import { drive, NO_SPEED, walk } from "./motion";

const NEAR_ROUTE_M = 150;    // farther than this, the shape says nothing about the vehicle
const TIE_M = 20;            // other legs this close to the nearest are candidates too
const AMBIGUOUS_M = 50;      // candidates farther apart than this along the shape: ambiguous
const BACK_TOLERANCE_M = 30; // GPS noise backwards along the route
const LEFT_OUT_COST = NEAR_ROUTE_M + TIE_M + 1;   // a stop left out of stopOffsets costs more than any leg it could take
const STANDING_M = 20;       // smaller moves count as standing
const MAX_SPEED = 20;        // m/s (72 km/h)
// Real feeds: fixes arrive 20-50 s old, and a line may refresh only every 30-120 s.
const MAX_GAP_S = 180;       // samples farther apart in time give no speed
const MAX_LATE_S = 120;      // samples this old on arrival give no speed

// lengthM (rev 20): the shape's length in the server's metres, to scale along_m to endS.
export interface Route { shape: [number, number][]; stopIds: string[]; stopS: number[]; endS: number; lengthM?: number }
// key: variant + trip. speed: the backend's smoothed speed (contract rev 3), if any.
export interface Sample {
  pos: LngLat; at: number; key: string; speed?: number | null;
  steps?: (number | null)[] | null;   // rev 6: typical m/s per step ahead
  along?: number | null;               // rev 20: the server's s (along_m, scaled): no projection
}
export interface Track {
  s: number; at: number; key: string;
  speed: number | null;   // m/s; null: unknown (moves at NO_SPEED unless held)
  stopS: number[];        // the route's stops (it waits at the ones ahead)
  endS: number;
  alts?: number[];        // held first sample: every candidate s
  steps?: (number | null)[] | null;   // backend path_speeds (rev 6); walked instead of the stops
}

const pt = (p: [number, number]): LngLat => [p[1], p[0]];
const rad = Math.PI / 180;

// Cumulative Haversine distance along a shape, cached once per shape array.
const cumOf = new WeakMap<[number, number][], Float64Array>();
function shapeCum(shape: [number, number][]): Float64Array {
  let c = cumOf.get(shape);
  if (c && c.length === shape.length) return c;
  c = new Float64Array(shape.length);
  let walked = 0;
  for (let i = 1; i < shape.length; i++) {
    walked += distanceM(pt(shape[i - 1]), pt(shape[i]));
    c[i] = walked;
  }
  cumOf.set(shape, c);
  return c;
}

// Nearest point of segment ab to p, on a local flat projection: [fraction along ab, metres off].
function nearestOnSegment(p: LngLat, a: LngLat, b: LngLat): [number, number] {
  const kx = Math.cos(p[1] * rad);
  const ax = (a[0] - p[0]) * kx, ay = a[1] - p[1], dx = (b[0] - a[0]) * kx, dy = b[1] - a[1];
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)) : 0;
  return [t, Math.hypot(ax + t * dx, ay + t * dy) * 111_320];
}

// Every leg of the shape that passes within TIE_M of the nearest one (and within NEAR_ROUTE_M), by s.
export function projectCandidates(shape: [number, number][], p: LngLat): { s: number; offM: number }[] {
  const n = shape.length;
  if (n < 2) return [];
  const cum = shapeCum(shape);
  const kx = Math.cos(p[1] * rad);
  const px = p[0], py = p[1];
  const hits: { s: number; offM: number }[] = [];
  let min = Infinity;
  for (let i = 1; i < n; i++) {
    const aLat = shape[i - 1][0], aLon = shape[i - 1][1];
    const bLat = shape[i][0], bLon = shape[i][1];
    const ax = (aLon - px) * kx, ay = aLat - py;
    const dx = (bLon - aLon) * kx, dy = bLat - aLat;
    const d2 = dx * dx + dy * dy;
    const t = d2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / d2)) : 0;
    const off = Math.hypot(ax + t * dx, ay + t * dy) * 111_320;
    if (off < min) min = off;
    if (off <= NEAR_ROUTE_M + TIE_M) {
      hits.push({ s: cum[i - 1] + t * (cum[i] - cum[i - 1]), offM: off });
    }
  }
  if (!(min <= NEAR_ROUTE_M)) return [];
  // One candidate per leg: merge neighbours (consecutive segments meeting at a vertex).
  const limit = min + TIE_M;
  const near = hits.filter(h => h.offM <= limit);
  near.sort((x, y) => x.s - y.s);
  const out: { s: number; offM: number }[] = [];
  for (const h of near) {
    const last = out[out.length - 1];
    if (last && h.s - last.s < AMBIGUOUS_M) { if (h.offM < last.offM) out[out.length - 1] = h; }
    else out.push(h);
  }
  return out;
}

export function pointAt(shape: [number, number][], s: number): LngLat {
  const n = shape.length;
  if (s <= 0 || n < 2) return pt(shape[0]);
  const cum = shapeCum(shape);
  if (s >= cum[n - 1]) return pt(shape[n - 1]);
  // Binary search for the first index hi with cum[hi] >= s and cum[hi] > cum[hi - 1].
  let lo = 1, hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] < s) lo = mid + 1; else hi = mid;
  }
  while (lo < n && cum[lo] === cum[lo - 1]) lo++;
  if (lo >= n) return pt(shape[n - 1]);
  const len = cum[lo] - cum[lo - 1];
  const k = len > 0 ? (s - cum[lo - 1]) / len : 0;
  const aLat = shape[lo - 1][0], aLon = shape[lo - 1][1];
  return [aLon + (shape[lo][1] - aLon) * k, aLat + (shape[lo][0] - aLat) * k];
}

// Each shape's leg bearings and starts, worked out once (a train asks every frame).
const legsOf = new WeakMap<[number, number][], { bearing: number[]; at: number[] }>();
export function headingAt(shape: [number, number][], s: number): number | null {
  // Through each corner the heading turns over a few metres (turn.ts), not in one jump at the vertex.
  let legs = legsOf.get(shape);
  if (!legs) {
    const cum = shapeCum(shape);
    const bearing: number[] = [], at: number[] = [];
    for (let i = 1; i < shape.length; i++) {
      if (cum[i] > cum[i - 1]) { bearing.push(bearingDeg(pt(shape[i - 1]), pt(shape[i]))); at.push(cum[i - 1]); }
    }
    at.push(shape.length ? cum[shape.length - 1] : 0);
    legs = { bearing, at };
    legsOf.set(shape, legs);
  }
  return legs.bearing.length ? headingAlong(legs.bearing, legs.at, s) : null;
}

export function shapeLength(shape: [number, number][]): number {
  if (shape.length < 2) return 0;
  const cum = shapeCum(shape);
  return cum[shape.length - 1];
}

// s of each stop, in order. Each stop takes one of its legs (a stop stands on the side of the street its
// direction uses) so that no stop stands more than BACK_TOLERANCE_M behind any stop before it, and the
// stops stand, all together, closest to the shape; on a tie, the earlier leg. Chosen for the whole run,
// not stop by stop: on a loop the first stop is near both ends of the shape, and taking the end would
// push every later stop to the end too (web#16). A stop may also be left out: it takes the place of the stop
// before, at a cost above any leg's. So a terminus found only at the shape's end is left out, not every stop after it.
// The paths no other one beats. A path is worth keeping while no other has both a lower cost and no
// higher max (a higher max rules more later legs out): one best path per leg is not enough (web#20).
// Of two equal ones, the earlier stays.
function frontier<T extends { max: number; cost: number }>(xs: T[]): T[] {
  if (xs.length <= 1) return xs;
  const indexed = xs.map((x, i) => ({ x, i }));
  indexed.sort((a, b) => a.x.max - b.x.max || a.x.cost - b.x.cost || a.i - b.i);
  const kept: { x: T; i: number }[] = [];
  let minCost = Infinity;
  for (const item of indexed) {
    if (item.x.cost < minCost) {
      minCost = item.x.cost;
      kept.push(item);
    }
  }
  kept.sort((a, b) => a.i - b.i);
  return kept.map(k => k.x);
}

export function stopOffsets(shape: [number, number][], stops: LngLat[]): number[] {
  type Step = { s: number; max: number; cost: number; from: number };
  const steps: Step[][] = [];
  for (const p of stops) {
    const before = steps[steps.length - 1] ?? [{ s: 0, max: 0, cost: 0, from: -1 }];
    const next: Step[] = [];
    for (const c of projectCandidates(shape, p)) before.forEach((b, k) => {
      if (c.s >= b.max - BACK_TOLERANCE_M) next.push({ s: c.s, max: Math.max(b.max, c.s), cost: b.cost + c.offM, from: k });
    });
    // After the legs: on equal cost, a stop in place wins over one left out.
    before.forEach((b, k) => next.push({ ...b, cost: b.cost + LEFT_OUT_COST, from: k }));
    steps.push(frontier(next));
  }
  const last = steps[steps.length - 1];
  if (!last) return [];
  // The least cost; on a tie (float noise only: 0.1 m less may be a leg km away), the earlier path.
  let k = last.reduce((b, x, i) => (x.cost < last[b].cost - 1e-6 ? i : b), 0);
  const out: number[] = [];
  for (let i = steps.length - 1; i >= 0; i--) {
    out.push(steps[i][k].s);
    k = steps[i][k].from;
  }
  return out.reverse();
}

const plausible = (from: number, to: number, dt: number) =>
  to >= from - BACK_TOLERANCE_M && to - from <= MAX_SPEED * dt + 100;

// Fold a new GPS sample into a vehicle's track. Returns `prev` itself when the sample is not newer.
// The backend's speed wins over the two-sample one: it comes from a longer history.
export function updateTrack(prev: Track | null, sample: Sample, route: Route, nowSec: number): Track | null {
  const late = nowSec - sample.at > MAX_LATE_S;
  if (prev && prev.key === sample.key && sample.at <= prev.at) {
    // The same fix, now with the step speeds it came without (a restarted backend): take them.
    if (sample.at === prev.at && !prev.alts && !late && !prev.steps?.length && sample.steps?.length) return { ...prev, steps: sample.steps };
    return prev;
  }
  // The server's place on the shape names the pass of a loop; else every leg near the fix.
  const cands = sample.along != null ? [sample.along] : projectCandidates(route.shape, sample.pos).map(c => c.s);
  if (!cands.length) return null;
  const given = typeof sample.speed === "number" && sample.speed >= 0 && !late ? Math.min(sample.speed, MAX_SPEED) : null;
  const steps = (alts?: number[]) => (alts ? null : late ? null : (sample.steps ?? null));
  const fresh = (s: number, alts?: number[]): Track => ({
    s, at: sample.at, key: sample.key, speed: alts ? null : given, stopS: route.stopS, endS: route.endS, alts,
    steps: steps(alts),
  });
  if (!prev || prev.key !== sample.key) {
    const ambiguous = cands[cands.length - 1] - cands[0] > AMBIGUOUS_M;
    return fresh(cands[0], ambiguous ? cands : undefined);
  }
  const dt = sample.at - prev.at;
  // The pair (previous candidate, new candidate) with the least plausible progress.
  let best: [number, number] | null = null;
  for (const from of prev.alts ?? [prev.s]) for (const to of cands) {
    if (plausible(from, to, dt) && (!best || Math.abs(to - from) < Math.abs(best[1] - best[0]))) best = [from, to];
  }
  if (!best) return fresh(cands[0], cands.length > 1 ? cands : undefined);
  const [from, s] = best;
  const moved = s - from;
  let speed: number | null = moved < STANDING_M ? 0 : Math.min(moved / dt, MAX_SPEED);
  if (dt > MAX_GAP_S || late) speed = null;
  speed = given ?? speed;
  return { s, at: sample.at, key: sample.key, speed, stopS: route.stopS, endS: route.endS, steps: steps() };
}

const STOP_PASSED_M = 15;   // a stop this close ahead is the one the vehicle stands at
const drives = new WeakMap<Track, (dt: number) => number>();

// Where the vehicle is at nowSec: walking its typical step speeds, else driving with stops, from its
// fix. A held first sample (which leg of a loop?) stands.
export function predictS(t: Track, nowSec: number): number {
  if (t.alts) return t.s;
  let f = drives.get(t);
  if (!f) {
    const stops = t.stopS.filter(x => x > t.s + STOP_PASSED_M).map(x => x - t.s);
    drives.set(t, f = t.steps?.length ? walk(t.steps, t.speed ?? NO_SPEED, t.endS - t.s) : drive(t.speed ?? NO_SPEED, stops, t.endS - t.s));
  }
  return t.s + f(nowSec - t.at);
}
