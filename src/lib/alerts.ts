// Stop alerts: a bus that makes the trip comes within n stops of the boarding stop. Pure, so a
// server (the Telegram bot) can use the same rule. Design: docs/superpowers/specs/2026-10-07-stop-alerts-design.md.

import { distanceM } from "./glide";
import { cachedStops, upcomingStops } from "./eta";
import { pointAt, projectCandidates, shapeLength } from "./predict";
import type { LineLive, LineStatic, Vehicle, Variant } from "./types";

export const MAX_FIX_AGE_S = 120;   // an older position says nothing about where the bus is now
const KEEP_S = 2 * 3600;            // a fired trip is not fired again for this long
const PASSED_M = 30;                // GPS noise: a bus this close past a stop is still at it
const ALONG_FIX_M = 200;            // along_m farther than this from the fix is another shape
const ALONG_END_M = 50;             // along_m past the shape's end is another shape

// The vehicle's place along its variant shape from the server's along_m, or null when it does not fit.
function alongPosition(variant: Variant, v: Vehicle): number | null {
  if (v.along_m == null) return null;
  const L = shapeLength(variant.shape), s = v.along_m * (variant.length_m ? L / variant.length_m : 1);
  if (!(s >= 0) || s > L + ALONG_END_M) return null;
  const at = Math.min(s, L), [lon, lat] = pointAt(variant.shape, at);
  return distanceM([lon, lat], [v.lon, v.lat]) <= ALONG_FIX_M ? at : null;
}

// True when the position alone puts v past stop i of its variant (pastByPosition in the app's eta.dart);
// null when the static geometry or the stop's place on it is missing.
function pastByPosition(st: LineStatic, variant: Variant, v: Vehicle, i: number): boolean | null {
  if (variant.shape.length < 2) return null;
  const { known, all } = cachedStops(variant, st.stops);
  const k = known.findIndex(s => s.i === i);
  if (k < 0) return null;
  const off = all[k], along = alongPosition(variant, v);
  if (along != null) return along - off > PASSED_M;
  const cands = projectCandidates(variant.shape, [v.lon, v.lat]);
  return cands.length > 0 && cands.every(c => c.s - off > PASSED_M);
}

// Stops left to stops[i] from the position alone, when next_stop_id is noisy, or null if it cannot place v.
function positionLeft(st: LineStatic, variant: Variant, v: Vehicle, i: number): number | null {
  if (variant.shape.length < 2) return null;
  const { known, all } = cachedStops(variant, st.stops);
  const k = known.findIndex(s => s.i === i);
  if (k < 0) return null;
  let s = alongPosition(variant, v);
  if (s == null) {
    const cands = projectCandidates(variant.shape, [v.lon, v.lat]);
    if (!cands.length) return null;
    s = Math.min(...cands.map(c => c.s));
  }
  for (let j = 0; j <= k; j++) if (all[j] >= s - PASSED_M) return i - known[j].i + 1;
  return null;
}

// Past stops[i] by both next_stop_id and position (pastStop in the app's rules.dart): a noisy
// next_stop_id alone does not end a run. A stop the variant passes twice never counts as past.
export function pastStop(st: LineStatic, stops: string[], i: number, v: Vehicle): boolean {
  const next = v.next_stop_id;
  if (!next) return false;
  const k = stops.indexOf(next);
  if (!(k > i && stops.indexOf(next, k + 1) < 0)) return false;
  const variant = v.variant ? st.variants[v.variant] : undefined;
  return variant != null && pastByPosition(st, variant, v, i) !== false;
}

// Stops left to the boarding stop stops[i], itself included (1 = the bus's next stop is yours), or
// null: passed, unknown next stop, or an old fix. A next stop the variant passes twice (loops) says
// nothing about which pass it is: null until the bus reaches another stop. With st, a next stop past
// stops[i] only counts as passed when the GPS position agrees too (pastStop); a noisy next_stop_id
// then counts the stops from the position instead of dropping the bus.
export function approaching(stops: string[], i: number, v: Vehicle, nowS: number, st?: LineStatic): number | null {
  if (!v.next_stop_id || !(nowS - v.position_at <= MAX_FIX_AGE_S) || i < 0 || i >= stops.length) return null;
  const k = stops.indexOf(v.next_stop_id);
  if (k < 0 || stops.indexOf(v.next_stop_id, k + 1) >= 0) return null;
  if (k <= i) return i - k + 1;
  if (!st) return null;
  const variant = v.variant ? st.variants[v.variant] : undefined;
  if (!variant || pastByPosition(st, variant, v, i) !== false) return null;
  return positionLeft(st, variant, v, i);
}

// until: Unix s. name: the boarding stop's name in the planner's index; a static file with another
// name there is from other GTFS data, so its stop positions do not match.
export interface AlertSpec { n: number; until: number; lines: { line: string; variants: { id: string; i: number; name?: string }[] }[] }
export interface AlertHit { line: string; vehicle: string; left: number; stop: string; delay_s: number | null; eta_s?: number | null }

// Fires each trip once per alert; an alert with another end time is a new alert.
export class AlertWatch {
  private fired: Map<string, number>;   // trip key → when fired (s)
  private until: number;

  // From snapshot(): a restarted server must not fire the same trips again.
  constructor(saved?: { until: number; fired: [string, number][] }) {
    this.until = saved?.until ?? NaN;
    this.fired = new Map(saved?.fired ?? []);
  }

  snapshot() {
    return { until: this.until, fired: [...this.fired] };
  }

  check(spec: AlertSpec, live: Record<string, LineLive>, statics: Record<string, LineStatic>, nowS: number, useSpeed = false): AlertHit[] {
    if (spec.until !== this.until) { this.fired.clear(); this.until = spec.until; }
    for (const [k, at] of this.fired) if (nowS - at > KEEP_S) this.fired.delete(k);
    const hits: AlertHit[] = [];
    if (nowS > spec.until) return hits;
    for (const { line, variants } of spec.lines) {
      const st = statics[line];
      if (!st) continue;
      for (const v of live[line]?.vehicles ?? []) {
        const at = variants.find(x => x.id === v.variant);
        const variant = at && st.variants[at.id];
        const stops = variant?.stops;
        if (!at || !variant || !stops || (at.name != null && st.stops[stops[at.i]]?.name.trim() !== at.name)) continue;
        const left = approaching(stops, at.i, v, nowS, st);
        if (left == null || left < 1 || left > spec.n) continue;
        const key = `${line}|${v.trip_id ?? `${v.id}|${v.variant}`}|${at.i}`;
        if (this.fired.has(key)) continue;
        this.fired.set(key, nowS);
        const up = upcomingStops(variant, st.stops, v, useSpeed).find(x => x.i === at.i);
        const eta_s = up ? Math.max(0, up.at - nowS) : null;
        hits.push({ line, vehicle: v.id, left, stop: stops[at.i], delay_s: v.delay_s, ...(eta_s != null && { eta_s }) });
      }
    }
    return hits;
  }
}

// "Το 622 είναι 2 στάσεις πριν από ΑΓΟΡΑ (καθυστέρηση 3′), σε ~5′." — the page's card and the Telegram message.
export function hitText(h: AlertHit, stop: string): string {
  const late = h.delay_s != null && h.delay_s >= 60 ? ` (καθυστέρηση ${Math.round(h.delay_s / 60)}′)` : "";
  if (h.left === 1) return `Το ${h.line} έρχεται: επόμενη στάση του η ${stop}${late}.`;
  const m = h.eta_s != null ? Math.round(h.eta_s / 60) : 0;
  const eta = m > 0 ? `, σε ~${m}′` : "";
  return `Το ${h.line} είναι ${h.left} στάσεις πριν από ${stop}${late}${eta}.`;
}
