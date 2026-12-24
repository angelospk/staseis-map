// Device-GPS rider progress on a ride variant (#127) and fusion into a stale onboard bus marker (#128),
// ported from the app's core/rider_progress.dart and core/motion.dart. Pure, no DOM.
// Shapes are [lat, lon]; map positions and routes for fusion are [lon, lat].
import { distanceM, type LngLat } from "./glide";
import { cumulativeLL, pointAtLL, project, subLine } from "./motion";
import { projectCandidates, stopOffsets } from "./predict";
import type { LineStatic, Variant } from "./types";
import type { Itinerary, PlanLeg, PlanStep } from "./plan";

export type RiderLine = LineStatic;

export interface RiderProgress {
  alongM: number;
  nextStopIdx: number;
  stopsLeft: number;
  distanceToTargetM: number;
  etaS: number;
  offRouteM: number;
  targetStopIdx: number | null;
}

const BACKWARD_REJECT_M = 45;
const URBAN_SPEED_MPS = 4.5;

const nativeStop = (id: string | null | undefined) => (id && id.includes(":") ? id.slice(id.indexOf(":") + 1) : id ?? "");

// Stop offsets of a variant, cached per static line object. A no-shape variant uses the straight
// lines through its stop coordinates (a missing stop adds no distance).
const offsetCache = new WeakMap<LineStatic, Map<string, number[]>>();
export function offsetsFor(line: LineStatic, variantId: string): number[] {
  let byVariant = offsetCache.get(line);
  if (!byVariant) offsetCache.set(line, (byVariant = new Map()));
  let hit = byVariant.get(variantId);
  if (hit) return hit;
  const v = line.variants[variantId];
  if (!v) return [];
  if (v.shape.length >= 2) {
    const pts: LngLat[] = [];
    const first = v.shape[0];
    for (const id of v.stops) {
      const s = line.stops[id];
      if (s) pts.push([s.lon, s.lat]);
      else pts.push(pts.length ? pts[pts.length - 1] : [first[1], first[0]]);
    }
    hit = stopOffsets(v.shape, pts);
  } else {
    const out: number[] = [];
    let last: LngLat | null = null;
    for (const id of v.stops) {
      const s = line.stops[id];
      const here: LngLat | null = s ? [s.lon, s.lat] : null;
      out.push((out.length ? out[out.length - 1] : 0) + (last && here ? distanceM(last, here) : 0));
      last = here ?? last;
    }
    hit = out;
  }
  byVariant.set(variantId, hit);
  return hit;
}

function shapeOf(line: LineStatic, v: Variant): [number, number][] {
  if (v.shape.length >= 2) return v.shape;
  return v.stops.flatMap(id => {
    const s = line.stops[id];
    return s ? [[s.lat, s.lon] as [number, number]] : [];
  });
}

export interface RiderProgressOptions {
  line: RiderLine;
  variantId: string;
  position: LngLat;
  accuracyM: number;
  targetStopId?: string | null;
  targetStopIdx?: number | null;
  fromIdx?: number | null;
  toIdx?: number | null;
  speedMps?: number | null;
  previousAlongM?: number | null;
  maxAccuracyM?: number;
  maxOffRouteM?: number;
  atStopM?: number;
}

// Projects a fix onto a variant shape. A fix must be accurate enough (default 65 m) and within
// 120 m of the route. On a self-intersection, previousAlongM picks the forward candidate. A
// backward jump over 45 m is rejected; a smaller one holds the previous place.
export function estimateRiderProgress(o: RiderProgressOptions): RiderProgress | null {
  const { line, variantId, position, accuracyM } = o;
  const maxAccuracyM = o.maxAccuracyM ?? 65;
  const maxOffRouteM = o.maxOffRouteM ?? 120;
  const atStopM = o.atStopM ?? 25;
  const previousAlongM = o.previousAlongM ?? null;
  if (!Number.isFinite(accuracyM) || accuracyM > maxAccuracyM) return null;
  const variant = line.variants[variantId];
  if (!variant || variant.stops.length === 0) return null;
  const offsets = offsetsFor(line, variantId);
  if (offsets.length !== variant.stops.length) return null;
  let shape = shapeOf(line, variant);
  let baseAlongM = 0;
  if (o.fromIdx != null || o.toIdx != null) {
    if (o.fromIdx == null || o.toIdx == null) return null;
    const leg = variantLegRoute(line, variantId, o.fromIdx, o.toIdx);
    if (!leg) return null;
    shape = leg.route.map(([lon, lat]) => [lat, lon] as [number, number]);
    baseAlongM = leg.startM;
  }
  if (shape.length < 2) return null;
  const candidates = projectCandidates(shape, position).filter(c => c.offM <= maxOffRouteM);
  if (!candidates.length) return null;

  let selected: { s: number; offM: number } | null = null;
  if (candidates.length === 1) selected = candidates[0];
  else {
    if (previousAlongM == null) return null;
    const forward = candidates.filter(c => baseAlongM + c.s >= previousAlongM - BACKWARD_REJECT_M);
    if (!forward.length) return null;
    forward.sort((a, b) => {
      const da = Math.max(0, baseAlongM + a.s - previousAlongM), db = Math.max(0, baseAlongM + b.s - previousAlongM);
      return da - db || a.offM - b.offM;
    });
    const first = forward[0], firstS = baseAlongM + first.s;
    if (forward.length > 1 && Math.abs(baseAlongM + forward[1].s - firstS) > 80 && firstS - previousAlongM > 80) return null;
    selected = first;
  }

  let along = baseAlongM + selected.s;
  if (previousAlongM != null) {
    const backwards = previousAlongM - along;
    if (backwards > BACKWARD_REJECT_M) return null;
    if (backwards > 0) along = previousAlongM;
  }

  let target = o.targetStopIdx ?? null;
  if (target == null && o.targetStopId != null) {
    const idx = variant.stops.indexOf(o.targetStopId);
    target = idx < 0 ? null : idx;
  }
  if (target == null && o.fromIdx != null && o.toIdx != null) target = o.toIdx;
  if (target != null && (target < 0 || target >= offsets.length)) target = null;

  let next = 0;
  while (next < offsets.length && offsets[next] < along - atStopM) next++;
  if (next >= offsets.length) next = offsets.length - 1;
  const stopsLeft = target == null ? Math.max(1, offsets.length - next) : Math.max(0, target - next + 1);
  const distance = target == null ? 0 : Math.max(0, offsets[target] - along);
  const speed = typeof o.speedMps === "number" && Number.isFinite(o.speedMps) && o.speedMps > 0.8
    ? Math.min(20, Math.max(0.8, o.speedMps)) : URBAN_SPEED_MPS;
  return {
    alongM: along,
    nextStopIdx: next,
    stopsLeft,
    distanceToTargetM: distance,
    etaS: Math.ceil(distance / speed),
    offRouteM: selected.offM,
    targetStopIdx: target,
  };
}

// Fuses a clean rider projection into a stale onboard bus marker. The marker may advance from its
// backend shown position by at most maxAdvanceM plus 8 m for every second the backend fix is old
// (up to 180 m), never backwards, never off the route, and only when the move is over 8 m.
export interface FuseOnboardOptions {
  backendPosition: LngLat;
  route: LngLat[];
  riderAlongM: number;
  backendAlongM?: number | null;
  backendAgeS?: number;
  maxAdvanceM?: number;
  riderOffRouteM?: number;
}
export function fuseOnboardBusPosition(o: FuseOnboardOptions): LngLat {
  const { backendPosition, route, riderAlongM, riderOffRouteM = 0 } = o;
  if (route.length < 2 || !Number.isFinite(riderAlongM) || riderOffRouteM > 120) return backendPosition;
  const cum = cumulativeLL(route), length = cum[cum.length - 1] ?? 0;
  if (!Number.isFinite(length) || length <= 0) return backendPosition;
  let base = o.backendAlongM ?? null;
  if (base == null) {
    const p = project(route, cum, backendPosition);
    if (!Number.isFinite(p.s) || p.off > 120) return backendPosition;
    base = p.s;
  }
  if (!Number.isFinite(base) || riderAlongM < base - 45) return backendPosition;
  const cap = Math.max(0, o.maxAdvanceM ?? 500) + Math.min(180, Math.max(0, o.backendAgeS ?? 0) * 8);
  const target = Math.min(length, Math.min(riderAlongM, base + cap));
  return target <= base + 8 ? backendPosition : pointAtLL(route, cum, target);
}

// The ride leg of the itinerary that matches a planner ride step.
export function rideLegForStep(it: Itinerary, step: PlanStep): PlanLeg | null {
  if (step.kind !== "ride") return null;
  const line = step.ride.line;
  const from = nativeStop(step.fromStop), to = nativeStop(step.toStop);
  return it.legs.find(l => l.kind === "ride" && l.line === line && nativeStop(l.from.stop) === from && nativeStop(l.to.stop) === to)
    ?? it.legs.find(l => l.kind === "ride" && l.line === line && nativeStop(l.to.stop) === to)
    ?? null;
}

// The geometry of one ride leg on a variant: its shape from the boarding stop to the alighting stop,
// in map geometry ([lon, lat]), and where that slice starts on the full variant shape.
export function variantLegRoute(line: LineStatic, variantId: string, fromIdx: number, toIdx: number): { route: LngLat[]; startM: number } | null {
  const v = line.variants[variantId];
  if (!v || fromIdx < 0 || toIdx <= fromIdx || toIdx >= v.stops.length) return null;
  const offsets = offsetsFor(line, variantId);
  if (offsets.length !== v.stops.length) return null;
  const startM = offsets[fromIdx], endM = offsets[toIdx];
  if (!(endM > startM)) return null;
  const full = variantRouteLL(line, variantId);
  if (full.length < 2) return null;
  const cum = cumulativeLL(full);
  const route = subLine(full, cum, startM, endM);
  return route.length >= 2 ? { route, startM } : null;
}

// How far a candidate ride leg's geometry is from the plan leg's shape, in metres (sampled).
function legGeometryScore(line: LineStatic, variantId: string, fromIdx: number, toIdx: number, leg: PlanLeg): number {
  const legRoute = variantLegRoute(line, variantId, fromIdx, toIdx);
  if (legRoute && leg.shape.length >= 2) {
    const cum = cumulativeLL(legRoute.route);
    const n = leg.shape.length, step = Math.max(1, Math.floor(n / 24));
    let sum = 0, count = 0;
    for (let i = 0; i < n; i += step) {
      const p = leg.shape[i];
      sum += project(legRoute.route, cum, [p[1], p[0]]).off;
      count++;
    }
    const last = leg.shape[n - 1];
    if ((n - 1) % step !== 0) {
      sum += project(legRoute.route, cum, [last[1], last[0]]).off;
      count++;
    }
    return sum / Math.max(1, count);
  }
  const fs = line.stops[nativeStop(leg.from.stop)], ts = line.stops[nativeStop(leg.to.stop)];
  let score = 0;
  if (fs && leg.shape.length) score += distanceM([leg.shape[0][1], leg.shape[0][0]], [fs.lon, fs.lat]);
  if (ts && leg.shape.length) {
    const last = leg.shape[leg.shape.length - 1];
    score += distanceM([last[1], last[0]], [ts.lon, ts.lat]);
  }
  return score;
}

// The static variant and ordered stop occurrences of a plan ride leg, resolved from its (possibly
// prefixed) stop ids, hop count and geometry. Repeated stops on loops resolve to the right pass.
export function resolveRideVariant(line: LineStatic, leg: PlanLeg): { variantId: string; fromIdx: number; toIdx: number } | null {
  const from = nativeStop(leg.from.stop), to = nativeStop(leg.to.stop);
  if (!from || !to) return null;
  const hasHops = typeof leg.hops === "number" && Number.isFinite(leg.hops);
  const picks: { variantId: string; fromIdx: number; toIdx: number; hopsDiff: number }[] = [];
  for (const [variantId, v] of Object.entries(line.variants)) {
    for (let fromIdx = 0; fromIdx < v.stops.length; fromIdx++) {
      if (v.stops[fromIdx] !== from) continue;
      for (let toIdx = fromIdx + 1; toIdx < v.stops.length; toIdx++) {
        if (v.stops[toIdx] !== to) continue;
        picks.push({ variantId, fromIdx, toIdx, hopsDiff: hasHops ? Math.abs((toIdx - fromIdx) - leg.hops!) : 0 });
      }
    }
  }
  if (!picks.length) return null;
  let pool = picks;
  if (hasHops) {
    const minHops = Math.min(...picks.map(p => p.hopsDiff));
    pool = picks.filter(p => p.hopsDiff === minHops);
  }
  let best = pool[0], bestScore = Infinity;
  for (const p of pool) {
    const score = legGeometryScore(line, p.variantId, p.fromIdx, p.toIdx, leg);
    if (score < bestScore) { best = p; bestScore = score; }
  }
  return { variantId: best.variantId, fromIdx: best.fromIdx, toIdx: best.toIdx };
}

// The fusion route of a variant in map geometry ([lon, lat]), falling back to its stop coordinates.
export function variantRouteLL(line: LineStatic, variantId: string): LngLat[] {
  const v = line.variants[variantId];
  if (!v) return [];
  if (v.shape.length >= 2) return v.shape.map(([lat, lon]) => [lon, lat] as LngLat);
  return v.stops.flatMap(id => {
    const s = line.stops[id];
    return s ? [[s.lon, s.lat] as LngLat] : [];
  });
}
