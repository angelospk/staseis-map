// Device-GPS rider progress on a ride variant (#127) and fusion into a stale onboard bus marker (#128),
// ported from the app's core/rider_progress.dart and core/motion.dart. Pure, no DOM.
// Shapes are [lat, lon]; map positions and routes for fusion are [lon, lat].
import { distanceM, type LngLat } from "./glide";
import { cumulativeLL, pointAtLL, project } from "./motion";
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
  const shape = shapeOf(line, variant);
  if (shape.length < 2) return null;
  const candidates = projectCandidates(shape, position).filter(c => c.offM <= maxOffRouteM);
  if (!candidates.length) return null;

  let selected: { s: number; offM: number } | null = null;
  if (candidates.length === 1) selected = candidates[0];
  else {
    if (previousAlongM == null) return null;
    const forward = candidates.filter(c => c.s >= previousAlongM - BACKWARD_REJECT_M);
    if (!forward.length) return null;
    forward.sort((a, b) => {
      const da = Math.max(0, a.s - previousAlongM), db = Math.max(0, b.s - previousAlongM);
      return da - db || a.offM - b.offM;
    });
    const first = forward[0];
    if (forward.length > 1 && Math.abs(forward[1].s - first.s) > 80 && first.s - previousAlongM > 80) return null;
    selected = first;
  }

  let along = selected.s;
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

// The static variant of a plan ride leg, resolved from its (possibly prefixed) stop ids.
export function resolveRideVariant(line: LineStatic, leg: PlanLeg): { variantId: string; fromIdx: number; toIdx: number } | null {
  const from = nativeStop(leg.from.stop), to = nativeStop(leg.to.stop);
  if (!from || !to) return null;
  let best: { variantId: string; fromIdx: number; toIdx: number; score: number } | null = null;
  for (const [variantId, v] of Object.entries(line.variants)) {
    const fromIdx = v.stops.indexOf(from), toIdx = v.stops.indexOf(to);
    if (fromIdx < 0 || toIdx < fromIdx) continue;
    const fs = line.stops[from], ts = line.stops[to];
    let score = 0;
    if (fs && leg.shape.length) score += distanceM([leg.shape[0][1], leg.shape[0][0]], [fs.lon, fs.lat]);
    if (ts && leg.shape.length) {
      const last = leg.shape[leg.shape.length - 1];
      score += distanceM([last[1], last[0]], [ts.lon, ts.lat]);
    }
    if (!best || score < best.score) best = { variantId, fromIdx, toIdx, score };
  }
  return best ? { variantId: best.variantId, fromIdx: best.fromIdx, toIdx: best.toIdx } : null;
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
