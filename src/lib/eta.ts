// Estimated times of arrival of the stops ahead of a vehicle, from its last fix.
// Distances are metres along the shape, times are seconds since the epoch.

import { projectCandidates, stopOffsets } from "./predict";

export const FALLBACK_MPS = 3.5;   // m/s (12.6 km/h): a city bus over its whole run
const STEP_M = 200;                // the backend gives one typical speed per 200 m step
const MIN_MPS = 1;                 // m/s: slower than this is a standstill, not a speed
const MAX_MPS = 15;                // m/s (54 km/h)
const AHEAD_M = 30;                // GPS noise: a candidate this far past the next stop still is it

const sane = (mps: number) => Math.min(MAX_MPS, Math.max(MIN_MPS, mps));

// Seconds to drive `dist` metres: each step at its own speed, the metres between the steps and
// beyond the last one at the mean of the known steps, else at the vehicle's own speed, else at
// the fallback speed.
export function driveSeconds(
  dist: number,
  steps: (number | null)[] | null | undefined,
  speed?: number | null,
): number {
  if (!(dist > 0)) return 0;
  const known = (steps ?? []).filter((x): x is number => typeof x === "number");
  const base = known.length
    ? sane(known.reduce((a, b) => a + b, 0) / known.length)
    : typeof speed === "number" && Number.isFinite(speed)
      ? sane(speed)
      : FALLBACK_MPS;
  let left = dist, sec = 0;
  for (let k = 0; left > 0; k++) {
    const run = Math.min(left, STEP_M);
    const step = steps?.[k];
    sec += run / (typeof step === "number" ? sane(step) : base);
    left -= run;
  }
  return sec;
}

// Cache stopOffsets per (variant, stops) so upcomingStops avoids re-running DP projection on every poll.
const offsetCache = new WeakMap<object, WeakMap<object, { known: { id: string; i: number }[]; all: number[] }>>();
export function cachedStops(
  variant: { shape: [number, number][]; stops: string[] },
  stops: Record<string, { name: string; lat: number; lon: number }>,
) {
  let byStops = offsetCache.get(variant);
  if (!byStops) offsetCache.set(variant, (byStops = new WeakMap()));
  let hit = byStops.get(stops);
  if (!hit) {
    const known = variant.stops.map((id, i) => ({ id, i })).filter(s => stops[s.id]);
    const all = stopOffsets(variant.shape, known.map(s => [stops[s.id].lon, stops[s.id].lat]));
    byStops.set(stops, (hit = { known, all }));
  }
  return hit;
}

export type ProjectedCandidate = { s: number; offM: number };
export type EtaVariant = { shape: [number, number][]; stops: string[] };
export type EtaStops = Record<string, { name: string; lat: number; lon: number }>;
export type EtaVehicle = {
  lat: number;
  lon: number;
  position_at: number;
  next_stop_id: string | null;
  path_speeds?: (number | null)[] | null;
  speed?: number | null;
};

export function projectVehicle(
  variant: Pick<EtaVariant, "shape">,
  v: Pick<EtaVehicle, "lat" | "lon">,
): ProjectedCandidate[] {
  return projectCandidates(variant.shape, [v.lon, v.lat]);
}

function resolvePosition(
  variant: EtaVariant,
  stops: EtaStops,
  v: EtaVehicle,
  cands?: readonly ProjectedCandidate[],
): { known: { id: string; i: number }[]; all: number[]; first: number; s: number } | null {
  if (v.next_stop_id === null) return null;
  // A stop the table does not know has no place on the shape; keep its variant index all the same. Every
  // stop is placed, the passed ones too: on a loop the stops before put the next one on its right pass.
  const { known, all } = cachedStops(variant, stops);
  const projected = cands ?? projectVehicle(variant, v);
  if (!projected.length) return null;
  // The next stop's visit (a loop can pass a stop twice): the one the vehicle is closest behind; a
  // visit it is only a little past (GPS noise) counts after every visit it is behind.
  let first = -1, gap = Infinity;
  variant.stops.forEach((id, k) => {
    if (id !== v.next_stop_id) return;
    const f = known.findIndex(s => s.i >= k);
    if (f < 0) return;
    const gaps = projected.map(c => all[f] - c.s).filter(g => g >= -AHEAD_M);
    const before = gaps.filter(g => g >= 0);
    const g = before.length ? Math.min(...before) : gaps.length ? 1e9 - Math.max(...gaps) : Infinity;
    if (first < 0 || g < gap) { first = f; gap = g; }
  });
  if (first < 0) return null;
  const nextS = all[first];
  // The leg that puts the vehicle where a bus heading for its next stop could be; never past that stop.
  const behind = projected.filter(c => c.s <= nextS + AHEAD_M);
  const fit = behind.length
    ? behind.reduce((a, b) => (b.s > a.s ? b : a)).s
    : projected.reduce((a, b) => (b.s < a.s ? b : a)).s;
  return { known, all, first, s: Math.min(fit, nextS) };
}

// Estimated arrival timestamp (Unix s) at a single stop index `i` of `variant`, or null if `i` is not ahead
// of the vehicle. Accepts optional precomputed `projectCandidates` results to avoid re-scanning the shape.
export function stopEtaAt(
  variant: EtaVariant,
  stops: EtaStops,
  v: EtaVehicle,
  i: number,
  useSpeed = false,
  cands?: readonly ProjectedCandidate[],
): number | null {
  const pos = resolvePosition(variant, stops, v, cands);
  if (!pos) return null;
  const { known, all, first, s } = pos;
  let j = -1;
  for (let k = first; k < known.length; k++) {
    if (known[k].i === i) { j = k; break; }
    if (known[k].i > i) break;
  }
  if (j < 0) return null;
  return Math.max(
    v.position_at,
    v.position_at + Math.round(driveSeconds(all[j] - s, v.path_speeds, useSpeed ? v.speed : null)),
  );
}

// The stop the vehicle is heading for and every stop after it on the variant, with its time. `useSpeed`:
// without path_speeds, drive at the vehicle's own speed (a citybus.gr city: citybus.gr's time to the next
// stop over the metres left); Athens and Thessaloniki keep the fallback (a parked bus there sends speed 0).
export function upcomingStops(
  variant: EtaVariant,
  stops: EtaStops,
  v: EtaVehicle,
  useSpeed = false,
): { id: string; name: string; i: number; at: number }[] {
  const pos = resolvePosition(variant, stops, v);
  if (!pos) return [];
  const { known, all, first, s } = pos;
  const out: { id: string; name: string; i: number; at: number }[] = [];
  for (let j = first; j < known.length; j++) {
    const stop = known[j];
    out.push({
      id: stop.id,
      name: stops[stop.id].name,
      i: stop.i,
      at: Math.max(v.position_at, v.position_at + Math.round(driveSeconds(all[j] - s, v.path_speeds, useSpeed ? v.speed : null))),
    });
  }
  return out;
}
