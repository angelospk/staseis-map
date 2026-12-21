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
const FIRST_DONE = "\0first";      // everyBus false: the first bus fired, no more alerts

// The vehicle's place along its variant shape from the server's along_m, or null when it does not fit.
function alongPosition(variant: Variant, v: Vehicle): number | null {
  if (v.along_m == null) return null;
  const L = shapeLength(variant.shape), s = v.along_m * (variant.length_m ? L / variant.length_m : 1);
  if (!(s >= 0) || s > L + ALONG_END_M) return null;
  const at = Math.min(s, L), [lon, lat] = pointAt(variant.shape, at);
  return distanceM([lon, lat], [v.lon, v.lat]) <= ALONG_FIX_M ? at : null;
}

// The bus's position relative to stop i of its variant: passed, or still before it with stops left;
// null when the static geometry or the stop's place on it is missing.
function positionState(st: LineStatic, variant: Variant, v: Vehicle, i: number): { passed: true } | { passed: false; left: number | null } | null {
  if (variant.shape.length < 2) return null;
  const { known, all } = cachedStops(variant, st.stops);
  const k = known.findIndex(s => s.i === i);
  if (k < 0) return null;
  const off = all[k], along = alongPosition(variant, v);
  let s: number;
  if (along != null) {
    if (along - off > PASSED_M) return { passed: true };
    s = along;
  } else {
    const cands = projectCandidates(variant.shape, [v.lon, v.lat]);
    if (!cands.length) return null;
    if (cands.every(c => c.s - off > PASSED_M)) return { passed: true };
    s = Math.min(...cands.map(c => c.s));
  }
  for (let j = 0; j <= k; j++) if (all[j] >= s - PASSED_M) return { passed: false, left: i - known[j].i + 1 };
  return { passed: false, left: null };
}

// Past stops[i] by both next_stop_id and position (pastStop in the app's rules.dart): a noisy
// next_stop_id alone does not end a run, and missing geometry never counts as GPS agreement.
// A stop the variant passes twice never counts as past.
export function pastStop(st: LineStatic, stops: string[], i: number, v: Vehicle): boolean {
  const next = v.next_stop_id;
  if (!next) return false;
  const k = stops.indexOf(next);
  if (!(k > i && stops.indexOf(next, k + 1) < 0)) return false;
  const variant = v.variant ? st.variants[v.variant] : undefined;
  return variant != null && positionState(st, variant, v, i)?.passed === true;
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
  const pos = variant ? positionState(st, variant, v, i) : null;
  return pos && !pos.passed ? pos.left : null;
}

// until: Unix s. name: the boarding stop's name in the planner's index; a static file with another
// name there is from other GTFS data, so its stop positions do not match.
export interface AlertSpec { n: number; until: number; lines: { line: string; variants: { id: string; i: number; name?: string }[] }[]; everyBus?: boolean }
export interface AlertHit { line: string; vehicle: string; left: number; stop: string; delay_s: number | null; eta_s?: number | null }

// The key of a vehicle's run to stop i of an alert line (the app keys RuleWatcher per vehicle):
// the vehicle id, so a trip id that shows up or changes mid-trip changes nothing.
export function alertKey(line: string, v: Vehicle, i: number): string {
  return `${line}|${v.id || v.trip_id || v.variant || ""}|${i}`;
}
// The keys saved by older versions (trip id, else vehicle id and variant): read so a restart keeps them.
// The vehicle-and-variant key is also checked when live data now has a trip id.
export const legacyAlertKeys = (line: string, v: Vehicle, i: number, variant = v.variant) =>
  [`${line}|${v.id}|${variant}|${i}`, ...(v.trip_id != null ? [`${line}|${v.trip_id}|${i}`] : [])];

// Fires once per vehicle per alert; an alert with another end time is a new alert.
export class AlertWatch {
  private fired: Map<string, number>;   // vehicle key → when fired (s)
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
    if (nowS > spec.until || (spec.everyBus === false && this.fired.has(FIRST_DONE))) return hits;
    for (const { line, variants } of spec.lines) {
      const st = statics[line];
      if (!st) continue;
      for (const v of live[line]?.vehicles ?? []) {
        const at = variants.find(x => x.id === v.variant);
        const variant = at && st.variants[at.id];
        const stops = variant?.stops;
        // A finished run frees the vehicle for its next run: past the boarding stop, or off the watched variant.
        if (v.variant && nowS - v.position_at <= MAX_FIX_AGE_S &&
            (!at || (variant && stops && pastStop(st, stops, at.i, v)))) {
          for (const x of variants) {
            this.fired.delete(alertKey(line, v, x.i));
            for (const old of legacyAlertKeys(line, v, x.i, x.id)) this.fired.delete(old);
          }
        }
        if (!at || !variant || !stops || (at.name != null && st.stops[stops[at.i]]?.name.trim() !== at.name)) continue;
        const left = approaching(stops, at.i, v, nowS, st);
        if (left == null || left < 1 || left > spec.n) continue;
        const key = alertKey(line, v, at.i), old = legacyAlertKeys(line, v, at.i).find(k => this.fired.has(k));
        if (this.fired.has(key) || old != null) {
          if (!this.fired.has(key)) this.fired.set(key, this.fired.get(old!)!);
          continue;
        }
        this.fired.set(key, nowS);
        const recovered = stops[at.i - left + 1];
        const vEta = recovered && recovered !== v.next_stop_id ? { ...v, next_stop_id: recovered } : v;
        const up = upcomingStops(variant, st.stops, vEta, useSpeed).find(x => x.i === at.i);
        const eta_s = up ? Math.max(0, up.at - nowS) : null;
        hits.push({ line, vehicle: v.id, left, stop: stops[at.i], delay_s: v.delay_s, ...(eta_s != null && { eta_s }) });
      }
    }
    if (spec.everyBus === false && hits.length) {
      const best = hits.reduce((b, h) => (h.left < b.left ? h : b));
      this.fired.set(FIRST_DONE, nowS);
      return [best];
    }
    return hits;
  }
}

// The notification title of a stop hit: "622 → ΑΓΟΡΑ".
export const alertTitle = (line: string, stop: string) => `${line} → ${stop}`;

// "Το 622 είναι 2 στάσεις πριν από ΑΓΟΡΑ (καθυστέρηση 3′), σε ~5′." — the page's card and the Telegram message.
export function hitText(h: AlertHit, stop: string): string {
  const late = h.delay_s != null && h.delay_s >= 60 ? ` (καθυστέρηση ${Math.round(h.delay_s / 60)}′)` : "";
  if (h.left === 1) return `Το ${h.line} έρχεται: επόμενη στάση του η ${stop}${late}.`;
  const m = h.eta_s != null ? Math.round(h.eta_s / 60) : 0;
  const eta = m > 0 ? `, σε ~${m}′` : "";
  return `Το ${h.line} είναι ${h.left} στάσεις πριν από ${stop}${late}${eta}.`;
}
