// Stop alerts: a bus that makes the trip comes within n stops of the boarding stop. Pure, so a
// server (the Telegram bot) can use the same rule. Design: docs/superpowers/specs/2026-10-07-stop-alerts-design.md.

import { distanceM } from "./glide";
import { cachedStops, upcomingStops } from "./eta";
import { LATE_DELAY_THRESHOLD_S } from "./format";
import { evaluateDynamicLeave, leaveDelaySlipS, MAX_PROJECTED_GPS_AGE_S, type DynamicLeaveEstimate } from "./leave";
import { titleCase } from "./nearby";
import { pointAt, projectCandidates, shapeLength } from "./predict";
import { athensClock, matchDirection, type Schedule } from "./timetable";
import type { LineLive, LineStatic, Vehicle, Variant } from "./types";

export const MAX_FIX_AGE_S = 120;   // an older position says nothing about where the bus is now
const KEEP_S = 2 * 3600;            // a fired trip is not fired again for this long
const LOST_AFTER_HIT_S = 180;       // a locked bus missing or stale this long has passed (app's lostAfterHitS)
const MAX_POST_HIT_S = 20 * 60;     // a locked bus is followed at most this long after its alert (app's maxPostHitS)
const PASSED_M = 30;                // GPS noise: a bus this close past a stop is still at it
const ALONG_FIX_M = 200;            // along_m farther than this from the fix is another shape
const ALONG_END_M = 50;             // along_m past the shape's end is another shape
const FIRST_DONE = "\0first";      // everyBus false: the first bus fired, no more alerts

// A leave alert's first bus: followed for its single delayed update until it passes the stop.
interface LeaveLock {
  line: string; vehicle: string; variant: string; key: string; etaS: number; atS: number; seenAt?: number; delayedNotified: boolean;
}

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
export interface AlertSpec {
  n: number; until: number; lines: { line: string; variants: { id: string; i: number; name?: string }[] }[]; everyBus?: boolean;
  kind?: "leave"; marginMin?: number; walkMin?: number;   // «Πες μου πότε να φύγω»: n = walk + margin
  at?: [number, number];   // the boarding stop [lat, lon], for the dynamic walk from the rider's position
}
export interface AlertHit {
  line: string; vehicle: string; left: number; stop: string; delay_s: number | null; eta_s?: number | null;
  leaveNow?: boolean; leaveDelayS?: number;
}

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
  private lock: LeaveLock | null;       // leave: the first bus it fired for, followed until it passes
  private done: boolean;                // leave: that bus passed; the alert fired its one bus

  // From snapshot(): a restarted server must not fire the same trips again.
  constructor(saved?: { until: number; fired: [string, number][]; lock?: LeaveLock | null; done?: boolean }) {
    this.until = saved?.until ?? NaN;
    this.fired = new Map(saved?.fired ?? []);
    this.lock = saved?.lock ?? null;
    this.done = saved?.done === true;
  }

  snapshot() {
    return { until: this.until, fired: [...this.fired], ...(this.lock && { lock: this.lock }), ...(this.done && { done: true }) };
  }

  check(spec: AlertSpec, live: Record<string, LineLive>, statics: Record<string, LineStatic>, nowS: number, useSpeed = false): AlertHit[] {
    if (spec.until !== this.until) { this.fired.clear(); this.until = spec.until; this.lock = null; this.done = false; }
    for (const [k, at] of this.fired) if (nowS - at > KEEP_S) this.fired.delete(k);
    const hits: AlertHit[] = [];
    if (spec.kind === "leave") return this.checkLeave(spec, live, statics, nowS, useSpeed);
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

  // Leave: fire once when the bus's live ETA is within n minutes (n = walk + margin); follow that first bus
  // for a single delayed update; when it passes the stop the alert fired its one bus and stays silent.
  private checkLeave(spec: AlertSpec, live: Record<string, LineLive>, statics: Record<string, LineStatic>, nowS: number, useSpeed: boolean): AlertHit[] {
    if (nowS > spec.until || this.done) return [];
    const etaOf = (variant: Variant, st: LineStatic, v: Vehicle, i: number) => {
      const left = approaching(variant.stops, i, v, nowS, st);
      if (left == null || left < 1) return null;
      const recovered = variant.stops[i - left + 1];
      const vEta = recovered && recovered !== v.next_stop_id ? { ...v, next_stop_id: recovered } : v;
      const up = upcomingStops(variant, st.stops, vEta, useSpeed).find(x => x.i === i);
      return up ? { left, eta_s: Math.max(0, up.at - nowS) } : null;
    };
    if (this.lock) {
      const lock = this.lock;
      const l = spec.lines.find(x => x.line === lock.line), st = statics[lock.line];
      const v = live[lock.line]?.vehicles.find(x => x.id === lock.vehicle);
      const fresh = !!v && nowS - v.position_at <= MAX_FIX_AGE_S;
      if (fresh && v!.variant) {
        const at = l?.variants.find(x => x.id === v!.variant), variant = at && st?.variants[at.id];
        if (!l || !st || !at || v!.variant !== lock.variant) {
          this.lock = null;   // off its variant or unknown data: clear the lock and select the next eligible bus
        } else {
          const stops = variant?.stops;
          if (variant && stops && pastStop(st, stops, at.i, v!)) {
            this.lock = null; this.done = true;
            return [];
          }
          if (!variant || !stops || (at.name != null && st.stops[stops[at.i]]?.name.trim() !== at.name)) return [];
          lock.seenAt = nowS;
          const got = etaOf(variant, st, v!, at.i);
          if (!got) return [];
          const slip = leaveDelaySlipS({ initialEtaS: lock.etaS, initialAtS: lock.atS, currentEtaS: got.eta_s, nowS, alreadyNotified: lock.delayedNotified });
          if (slip == null) return [];
          lock.delayedNotified = true;
          return [{ line: lock.line, vehicle: v!.id, left: got.left, stop: stops[at.i], delay_s: v!.delay_s, eta_s: got.eta_s, leaveDelayS: slip }];
        }
      } else {
        // A missing bus, an old fix or a fix of unknown variant waits in grace, then frees the alert.
        if (nowS - (lock.seenAt ?? lock.atS) < LOST_AFTER_HIT_S && nowS - lock.atS < MAX_POST_HIT_S) return [];
        this.lock = null;
      }
    }
    const ready: { hit: AlertHit; key: string; variant: string }[] = [];
    for (const { line, variants } of spec.lines) {
      const st = statics[line];
      if (!st) continue;
      for (const v of live[line]?.vehicles ?? []) {
        if (!(nowS - v.position_at <= MAX_FIX_AGE_S) || !v.variant) continue;
        const at = variants.find(x => x.id === v.variant), variant = at && st.variants[at.id], stops = variant?.stops;
        if (!at || !variant || !stops || (at.name != null && st.stops[stops[at.i]]?.name.trim() !== at.name)) continue;
        if (pastStop(st, stops, at.i, v)) continue;
        const got = etaOf(variant, st, v, at.i);
        if (!got || got.eta_s > spec.n * 60) continue;
        const key = alertKey(line, v, at.i), old = legacyAlertKeys(line, v, at.i).find(k => this.fired.has(k));
        if (this.fired.has(key) || old != null) continue;
        ready.push({ key, variant: v.variant, hit: { line, vehicle: v.id, left: got.left, stop: stops[at.i], delay_s: v.delay_s, eta_s: got.eta_s, leaveNow: true } });
      }
    }
    if (!ready.length) return [];
    if (spec.everyBus === false) {
      const best = ready.reduce((b, x) => ((x.hit.eta_s ?? Infinity) < (b.hit.eta_s ?? Infinity) ? x : b));
      this.fired.set(best.key, nowS);
      this.lock = { line: best.hit.line, vehicle: best.hit.vehicle, variant: best.variant, key: best.key,
        etaS: best.hit.eta_s!, atS: nowS, seenAt: nowS, delayedNotified: false };
      return [best.hit];
    }
    for (const x of ready) this.fired.set(x.key, nowS);
    return ready.map(x => x.hit);
  }
}

// The notification title of a stop hit: "622 → ΑΓΟΡΑ".
export const alertTitle = (line: string, stop: string) => `${line} → ${stop}`;

// "Το 622 είναι 2 στάσεις πριν από ΑΓΟΡΑ (καθυστέρηση 3′), σε ~5′." — the page's card and the Telegram message.
export function hitText(h: AlertHit, stop: string): string {
  const late = h.delay_s != null && h.delay_s >= LATE_DELAY_THRESHOLD_S ? ` (καθυστέρηση ${Math.round(h.delay_s / 60)}′)` : "";
  if (h.left === 1) return `Το ${h.line} έρχεται: επόμενη στάση ${stop}${late}.`;
  const m = h.eta_s != null ? Math.round(h.eta_s / 60) : 0;
  const eta = m > 0 ? `, σε ~${m}′` : "";
  return `Το ${h.line} είναι ${h.left} στάσεις πριν από ${stop}${late}${eta}.`;
}

// Seconds until the next run of today's timetable reaches the alert's stop, from a cached schedule (the
// app's departuresFor + plannedEtas(byStop: true)). Null when no line/variant/departure fits.
export function timetableLeaveEta(
  spec: AlertSpec, statics: Record<string, LineStatic>, schedules: Record<string, Schedule | null> | undefined,
  nowS: number,
): number | null {
  if (spec.kind !== "leave" || !schedules) return null;
  let best: number | null = null;
  for (const l of spec.lines) {
    const st = statics[l.line], sched = schedules[l.line];
    if (!st || !sched || !Array.isArray(sched.directions) || typeof sched.date !== "string") continue;
    const wallS = athensClock(nowS * 1000, sched.date) * 60;   // seconds since the schedule's Athens midnight
    for (const at of l.variants) {
      const variant = st.variants[at.id];
      if (!variant || at.i < 0 || at.i >= variant.stops.length) continue;
      if (at.name != null && st.stops[variant.stops[at.i]]?.name.trim() !== at.name) continue;
      const dir = matchDirection(sched.directions, variant.headsign);
      if (!dir) continue;
      const { known, all } = cachedStops(variant, st.stops);
      const k = known.findIndex(s => s.i === at.i);
      if (k < 0) continue;
      const run = (all[k] - all[0]) / 4.2;
      for (const d of dir.departures) {
        const parts = String(d.t).split(":");
        const h = parts.length >= 2 ? Number(parts[0]) : NaN, m = Number(parts[1]);
        if (!Number.isInteger(h) || !Number.isInteger(m)) continue;
        const dep = h * 3600 + m * 60;
        if (dep + run < wallS - 60) continue;
        const eta = Math.round(dep + run - wallS);
        if (best == null || eta < best) best = eta;
      }
    }
  }
  return best;
}

// The live leave estimate of an alert (the app's evaluateDynamicLeave on the nearest bus of its lines),
// with today's timetable as fallback, for the alert's wording: «Φύγε σε 3–6′» or «Φύγε τώρα». The walk is
// the alert's chosen/saved walk, as the page and bot watchers use for their n = walk + margin.
export function leaveEstimateForAlert(
  spec: AlertSpec, live: Record<string, LineLive>, statics: Record<string, LineStatic>,
  nowS: number, schedules?: Record<string, Schedule | null>,
): DynamicLeaveEstimate | null {
  if (spec.kind !== "leave") return null;
  let best: { etaS: number; positionAt: number; delayS: number | null } | null = null;
  for (const l of spec.lines) {
    const st = statics[l.line], lv = live[l.line];
    if (!st || !lv) continue;
    for (const v of lv.vehicles) {
      const age = nowS - v.position_at;
      if (!(age >= 0 && age <= MAX_PROJECTED_GPS_AGE_S) || !v.variant) continue;
      const at = l.variants.find(x => x.id === v.variant), variant = at && st.variants[at.id], stops = variant?.stops;
      if (!at || !variant || !stops) continue;
      if (at.name != null && st.stops[stops[at.i]]?.name.trim() !== at.name) continue;
      if (pastStop(st, stops, at.i, v)) continue;
      const up = upcomingStops(variant, st.stops, v).find(x => x.i === at.i);
      if (!up) continue;
      const etaS = Math.max(0, up.at - nowS);
      if (!best || etaS < best.etaS) best = { etaS, positionAt: v.position_at, delayS: v.delay_s };
    }
  }
  const timetableEtaS = best ? null : timetableLeaveEta(spec, statics, schedules, nowS);
  if (!best && timetableEtaS == null) return null;
  return evaluateDynamicLeave({
    rule: { n: spec.n, marginMin: spec.marginMin ?? 3, fallbackWalkMin: spec.walkMin ?? null, dynamicWalk: false },
    nowS,
    vehicleEtaS: best?.etaS ?? null, vehiclePositionAt: best?.positionAt ?? null,
    timetableEtaS, observedDelayS: best?.delayS ?? null,
  });
}

// The notification title and body of a hit: the leave wording ("leave now", the single delayed update),
// else the arrival wording (the app's ruleHitText / ruleLeaveDelayed* strings).
export function alertHitWording(h: AlertHit, stop: string, lang: "el" | "en" = "el"): { title: string; body: string } {
  const raw = stop.trim(), stopName = titleCase(raw);
  if (h.leaveDelayS != null) {
    const min = Math.round(h.leaveDelayS / 60), eta = h.eta_s != null ? Math.round(h.eta_s / 60) : 0;
    return lang === "en"
      ? { title: `${h.line}: delayed +${min}′`, body: `Now reaching ${stopName} in ${eta}′.` }
      : { title: `${h.line}: καθυστέρηση +${min}′`, body: `Πλησιάζει στη στάση ${stopName} σε ${eta}′.` };
  }
  if (h.leaveNow) {
    const m = h.eta_s != null ? Math.round(h.eta_s / 60) : 0;
    return lang === "en"
      ? { title: `Leave now for the ${h.line}`, body: `To be at ${raw} before it arrives${m > 0 ? ` (in ~${m} min)` : ""}.` }
      : { title: `Φύγε τώρα για το ${h.line}`, body: `Για να είσαι στη στάση ${raw} πριν έρθει${m > 0 ? ` (σε ~${m}′)` : ""}.` };
  }
  return { title: alertTitle(h.line, stop), body: hitText(h, stop) };
}
