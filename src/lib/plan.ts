// Trip planning (/v2/plan, CONTRACT §9): the response types and the pure helpers that turn an
// itinerary into a summary, map layers and stop pins. No fetch, no DOM.

import type { FeatureCollection, LineString } from "geojson";
import { clock } from "./format";
import { badgeTextColor } from "./lineColors";
import { titleCase } from "./nearby";
import { fold } from "./search";
import type { V2Line, V2Stop } from "./v2";

export interface PlanPoint {
  stop: string | null;
  lat: number;
  lon: number;
}

export interface PlanLeg {
  kind: "walk" | "ride";
  from: PlanPoint;
  to: PlanPoint;
  depart_at: number;
  arrive_at: number;
  shape: [number, number][];   // [lat, lon]
  distance_m?: number;
  line?: string;
  mode?: string;
  headsign?: string;
  run?: string;
  hops?: number;
  source?: string;
  alt_lines?: string[];
  missed?: boolean;   // liveFirst.ts: a later bus that left before the rider can be there
  service_status?: "unconfirmed";
  service_notice_url?: string;
  service_notice_title?: string;
}

export interface Itinerary {
  depart_at: number;
  arrive_at: number;
  duration_s: number;
  transfers: number;
  walk_m: number;
  modes: string[];
  legs: PlanLeg[];
}

export interface PlanResponse {
  service_day: string;
  from: { lat: number; lon: number };
  to: { lat: number; lon: number };
  after: number;
  last: boolean;
  planner?: string;   // rev 26: "raptor" or "motis"; older responses omit it (treat as raptor)
  itineraries: Itinerary[];
  walk_only: { distance_m: number; duration_s: number } | null;
  lines: Record<string, V2Line>;
  stops: Record<string, V2Stop>;
  sources: { id: string; state: string; updated_at: number | null }[];
  service_notices?: { id: string; title: string; url: string; cutoff_at: number; modes: string[] }[];
}

const COMFORTABLE_WALK_M = 800;

// What a ride is drawn as: its chip's icon. The backend says "trolley" for a trolleybus and "rail" or
// "suburban" for the Proastiakos (CONTRACT §9).
export type RideKind = "bus" | "metro" | "tram" | "suburban";
export const rideKind = (mode: string): RideKind =>
  mode === "metro" || mode === "tram" ? mode : mode === "suburban" || mode === "rail" ? "suburban" : "bus";

export interface PlanRide {
  line: string;
  label: string;
  color: string;
  text: string;
  mode: string;
  kind: RideKind;
  headsign: string;   // these three in title case: OASA and citybus.gr write them in capitals
  from: string;
  to: string;
  altLines?: { label: string; bg: string; fg: string }[];
  serviceStatus?: "unconfirmed";
  serviceNoticeUrl?: string;
  serviceNoticeTitle?: string;
}

// A row's chain: each walk in minutes and each ride (an index into rides), in order.
export type ChainItem = { kind: "walk"; min: number } | { kind: "ride"; ride: number };

export interface PlanSummary {
  depart: string;
  arrive: string;
  mins: number;
  leaveIn: number;
  transfers: number;
  walk_m: number;
  rides: PlanRide[];
  chain: ChainItem[];
  altLines?: { label: string; bg: string; fg: string }[];
}

export interface TimeBreakdown {
  walk: number;
  wait: number;
  ride: number;
}

export interface PlannerBoardInfo {
  kind: "live" | "estimate" | "scheduled";
  arrivalAt?: number;
  warning?: string;
}

export interface PlannerArrival { line: string; at: number; source: string; run?: string | null; headsign?: string | null; status?: string }
const BOARD_MATCH_WINDOW_S = 10 * 60;

// A stop can serve both directions. Share this check between boarding, labels and walking warnings.
export function matchesLiveRide(leg: PlanLeg, a: PlannerArrival): boolean {
  if (a.source !== "live" || a.status === "cancelled") return false;
  if (a.line !== leg.line && !leg.alt_lines?.includes(a.line)) return false;
  const head = fold(a.headsign).trim();
  return !head || head === fold(leg.headsign).trim();
}

/** The first transit leg is the one whose boarding stop determines the visible departure label. */
export function firstRideLeg(it: Itinerary): PlanLeg | null {
  return it.legs.find(l => l.kind === "ride") ?? null;
}

/** Classify the first boarding departure with an optional cached stop board. */
export function plannerBoardInfo(it: Itinerary, r: PlanResponse, nowS: number, arrivals: PlannerArrival[] = []): PlannerBoardInfo | null {
  const leg = firstRideLeg(it);
  if (!leg) return null;
  const mode = rideKind(leg.mode ?? r.lines[leg.line ?? ""]?.mode ?? "");
  if (mode === "metro" || mode === "tram") {
    return { kind: "estimate", arrivalAt: leg.depart_at };
  }
  // A leg liveFirst.ts has already moved to a tracked bus: that is its time, whatever the run ids say.
  const moved = leg.source === "live";
  const near = arrivals.filter(a => {
    if (a.at < nowS - 60 || !matchesLiveRide(leg, a)) return false;
    if (moved) return a.at <= leg.depart_at;
    // A run id is the strongest match. Older boards can omit it, so use the
    // planned boarding time as a bounded fallback instead of sharing a later
    // arrival with every itinerary at this stop and line.
    const sameRun = leg.run && a.run && a.line === leg.line;
    return sameRun ? leg.run === a.run : Math.abs(a.at - leg.depart_at) <= BOARD_MATCH_WINDOW_S;
  }).sort((a, b) => a.at - b.at);
  if (!moved && !near.length) return { kind: "scheduled" };
  const walk = it.legs.find(l => l.kind === "walk" && l.to.stop === leg.from.stop);
  const walkS = walk ? Math.max(0, walk.arrive_at - walk.depart_at) : 0;
  // Keep the first bus that can be reached. If the first live run is too tight, retain its
  // short warning while showing the later catchable run on the card.
  const live = moved ? leg.depart_at : (near.find(a => !walkS || a.at - nowS >= walkS) ?? near[0]).at;
  const missed = near.find(a => walkS > 0 && a.at - nowS < walkS && a.at - nowS >= walkS - 180);
  const warning = missed ? justMissedWalkingWarning(nowS, walkS, missed.at) : undefined;
  return {
    kind: "live",
    arrivalAt: live,
    ...(warning ? { warning } : {}),
  };
}

/** A live bus that is just before the walking time remains useful feedback even when it is not catchable. */
export function justMissedWalkingWarning(nowS: number, walkS: number, arrivalAt: number): string | null {
  const etaS = arrivalAt - nowS;
  if (walkS <= 0 || etaS >= walkS || etaS < walkS - 180) return null;
  const etaMin = Math.max(1, Math.ceil(etaS / 60));
  const walkMin = Math.max(1, Math.ceil(walkS / 60));
  return etaMin >= walkMin ? "οριακά · δεν προλαβαίνεις" : `σε ${etaMin}′ · θέλει ${walkMin}′ περπάτημα`;
}

// One step of the route view. A walk: metres, minutes, and where it ends (a stop's name; null for the trip's end).
// A station: the minutes down to the platform (entry), the way out (exit) or a change inside the station (change).
// A ride: its line, times, stops, and for a change (change: true) the minutes waited at the stop.
export type PlanStep =
  | { kind: "walk"; m: number; min: number; from: [number, number]; to: [number, number]; toName: string | null; first: boolean }
  | { kind: "station"; station: string; at: [number, number]; min: number; entry?: boolean; exit?: boolean; change?: boolean; line?: string }
  | { kind: "ride"; ride: PlanRide; depart: string; arrive: string; hops: number; min: number; wait: number; change: boolean; live?: boolean; missed?: boolean;
      fromStop: string | null; toStop: string | null; fromAt: [number, number]; toAt: [number, number] };

interface PlanPin { at: [number, number]; name: string }

const COLOR = "#3b5bdb";
// A shorter walk is the same place (a change inside a stop, a walk across the street): no walk step or chip.
const WALK_MIN_M = 40;
const TEXT = "#ffffff";

// The ends go as the middle of their grid cell (~280 m north-south, ~220 m east-west in Athens), so «Η θέση
// μου» is never sent exactly. The app does the same (approxPoint, lib/data/store.dart).
const GRID = 0.0025;
const snap = (x: number) => Number(((Math.floor(x / GRID) + 0.5) * GRID).toFixed(5));
export const approxPoint = ([lat, lon]: [number, number]): [number, number] => [snap(lat), snap(lon)];
const flip = ([lat, lon]: [number, number]): [number, number] => [lon, lat];
const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

// The grid cell of a point as planUrl sends it: equal keys mean the same snapped point.
export const planKey = ([lat, lon]: [number, number]) => `${String(snap(lat))},${String(snap(lon))}`;

export function planUrl(base: string, from: [number, number], to: [number, number], afterS?: number, last = false): string {
  const after = afterS == null ? "" : `&after=${Math.floor(afterS / 60) * 60}`;
  return `${base}/v2/plan?from=${planKey(from)}&to=${planKey(to)}&n=5${after}${last ? "&last=true" : ""}`;
}

const CORRIDOR_DEPART_S = 15 * 60;
const CORRIDOR_DURATION_S = 5 * 60;

// Interchangeable "όποιο έρθει πρώτο" options must share the exact same boarding & alighting stop IDs
// so riders are never told to catch a bus that actually stops across the street.
const sameStop = (a: PlanPoint, b: PlanPoint): boolean =>
  a.stop != null && b.stop != null && a.stop === b.stop;

const rideLegsOf = (it: Itinerary) => it.legs.filter(l => l.kind === "ride");

const sameModes = (a: Itinerary, b: Itinerary, aRides: PlanLeg[], bRides: PlanLeg[]): boolean => {
  const ma = a.modes?.length ? a.modes : aRides.map(l => l.mode ?? "");
  const mb = b.modes?.length ? b.modes : bRides.map(l => l.mode ?? "");
  return ma.length === mb.length && ma.every((m, i) => m === mb[i]);
};

/** Collapse co-serving corridor options that share stops, transfers, modes, timing (<= 15 min) and duration (+/- 5 min)
 * into one card with `alt_lines`, while never merging two departures of the exact same line. */
export function groupCorridorPlans<T extends Itinerary>(plans: readonly T[]): T[] {
  const groups: { plan: T; rides: PlanLeg[]; rideIdxs: number[] }[] = [];
  for (const cand of plans) {
    const cRides = rideLegsOf(cand);
    const match = groups.find(g => {
      const rep = g.plan;
      if (rep.transfers !== cand.transfers) return false;
      if (Math.abs(rep.depart_at - cand.depart_at) > CORRIDOR_DEPART_S) return false;
      if (Math.abs(rep.duration_s - cand.duration_s) > CORRIDOR_DURATION_S) return false;
      if (g.rides.length === 0 || g.rides.length !== cRides.length) return false;
      if (!sameModes(rep, cand, g.rides, cRides)) return false;
      for (let i = 0; i < g.rides.length; i++) {
        if (!sameStop(g.rides[i].from, cRides[i].from) || !sameStop(g.rides[i].to, cRides[i].to)) return false;
        // If a ride leg uses the same line, it must be the exact same departure (same run / depart_at)
        // so a later run (e.g. A@08:05 → Y) is never folded into an earlier trip (A@08:00 → X).
        const rl = g.rides[i], cl = cRides[i];
        if (rl.service_status !== cl.service_status || rl.service_notice_url !== cl.service_notice_url) return false;
        if ((rl.line ?? "") && (rl.line ?? "") === (cl.line ?? "") && rl.depart_at !== cl.depart_at) return false;
      }
      return g.rides.some((rl, i) => {
        const cl = cRides[i].line ?? "";
        if (!cl || cl === (rl.line ?? "")) return false;
        return !(rl.alt_lines ?? []).includes(cl);
      });
    });

    if (!match) {
      const rideIdxs: number[] = [];
      cand.legs.forEach((l, idx) => { if (l.kind === "ride") rideIdxs.push(idx); });
      groups.push({ plan: cand, rides: cRides, rideIdxs });
      continue;
    }

    const nextLegs = [...match.plan.legs];
    let changed = false;
    match.rideIdxs.forEach((legIdx, i) => {
      const rl = match.rides[i];
      const cl = cRides[i];
      const seen = new Set<string>(rl.line ? [rl.line] : []);
      const merged: string[] = [];
      for (const id of [...(rl.alt_lines ?? []), cl.line ?? "", ...(cl.alt_lines ?? [])]) {
        if (!id || seen.has(id)) continue;
        seen.add(id);
        merged.push(id);
      }
      const prevLen = rl.alt_lines?.length ?? 0;
      if (merged.length !== prevLen || merged.some((id, k) => id !== rl.alt_lines?.[k])) {
        const updated = { ...rl, alt_lines: merged };
        nextLegs[legIdx] = updated;
        match.rides[i] = updated;
        changed = true;
      }
    });
    if (changed) {
      match.plan = { ...match.plan, legs: nextLegs };
    }
  }
  return groups.map(g => g.plan);
}

/** Rider-score ordering for alternatives. Transfers cost eight minutes. A short non-rail first ride
 * is penalized when a direct option exists, and transfers that save eight minutes or less over the
 * fastest direct option are penalized. `directDepartAt` lets the saving include departure wait. */
export function riderScore(it: Itinerary, directDurationS?: number, directDepartAt?: number): number {
  const first = firstRideLeg(it);
  const hops = first?.hops ?? 0;
  const shortFirst = !!first && hops > 0 && hops <= 2 && !RAIL_MODES.has(first.mode ?? "");
  const directEffectiveS = directDurationS != null && directDepartAt != null
    ? directDurationS + (directDepartAt - it.depart_at)
    : directDurationS;
  const smallSaving = directEffectiveS != null && it.transfers > 0 && directEffectiveS - it.duration_s <= 8 * 60;
  return it.duration_s + it.transfers * 8 * 60
    + Math.max(0, it.walk_m - COMFORTABLE_WALK_M)
    + (directDurationS != null && it.transfers > 0 && shortFirst ? 10 * 60 : 0)
    + (smallSaving ? 8 * 60 : 0);
}

/** Orders by Rider Score plus the wait since the earliest departure; then groups corridors. */
export function rankPlans<T extends Itinerary>(plans: readonly T[], extra: (p: T) => number = () => 0): T[] {
  const firstDepart = plans.length ? Math.min(...plans.map(p => p.depart_at)) : 0;
  const effectiveS = (p: Itinerary) => p.duration_s + p.depart_at - firstDepart;
  // A missed direct option is not a working fallback: it must not demote a working transfer.
  const missed = (p: Itinerary) => p.legs.some(l => l.missed);
  const direct = plans.filter(p => p.transfers === 0 && !missed(p))
    .sort((a, b) => effectiveS(a) - effectiveS(b) || a.arrive_at - b.arrive_at)[0];
  const directDuration = direct?.duration_s;
  const directEffectiveS = direct ? effectiveS(direct) : undefined;
  const ranked = plans.map((plan, index) => {
    const smallSaving = directEffectiveS != null && plan.transfers > 0 && directEffectiveS - effectiveS(plan) <= 8 * 60;
    // A missed direct is not a working fallback: with a working anchor it goes below
    // small-saving transfers too, in a lower tier.
    const missedDirect = directEffectiveS != null && plan.transfers === 0 && missed(plan);
    return {
      plan,
      index,
      // Keep a transfer that saves eight minutes or less (including any departure wait) below a direct route,
      // and demote a missed direct option when a working direct anchor exists.
      demotion: missedDirect ? 2 : smallSaving ? 1 : 0,
      score: riderScore(plan, directDuration, direct?.depart_at) + plan.depart_at - firstDepart + extra(plan),
    };
  })
    .sort((a, b) => a.demotion - b.demotion
      || a.score - b.score || a.plan.arrive_at - b.plan.arrive_at || a.plan.transfers - b.plan.transfers || a.index - b.index);
  return groupCorridorPlans(ranked.map(x => x.plan));
}

export function parsePlan(body: unknown): PlanResponse | null {
  if (!isRec(body) || !Array.isArray(body.itineraries) || !isRec(body.lines) || !isRec(body.stops)) return null;
  // An itinerary without legs or times would crash the planner's rows (or draw nothing): dropped, the others kept.
  const valid = body.itineraries.filter(it => isRec(it) && Array.isArray(it.legs) && it.legs.length > 0 && Number.isFinite(it.depart_at) && Number.isFinite(it.arrive_at)) as unknown as Itinerary[];
  // last=true (EveningCard / last-ride queries) must keep every unmerged departure intact.
  const itineraries = body.last === true ? valid : rankPlans(valid);
  const parsed: Record<string, unknown> = { ...body, itineraries };
  if (typeof body.planner !== "string") delete parsed.planner;
  return parsed as unknown as PlanResponse;
}

// A failed plan request is asked again (tries: retries so far) when offline, busy or a server error;
// a 4xx, or a 200 that did not parse, would only repeat itself.
export const PLAN_RETRY_MS = 30_000;
export const planRetry = (status: number, tries: number) =>
  tries < 3 && (status === 0 || status === 429 || status >= 500);

export const hhmm = (t: number) => clock(t).slice(0, 5);

// A line without a label shows its id after the source prefix ("oasa:122" -> "122").
const idLabel = (id: string) => id.slice(id.indexOf(":") + 1);

// Human-readable fallback labels for Proastiakos corridors (matches public/suburban.json & app).
export const SUBURBAN_CORRIDOR_LABELS: Record<string, string> = {
  PIRAIR: "Πειραιάς – Αεροδρόμιο",
  KIATO: "Πειραιάς – Κιάτο",
  CHALKIDA: "Αθήνα – Χαλκίδα",
};

const stopName = (r: PlanResponse, id: string) => titleCase(r.stops[id]?.name ?? id);
const minutes = (s: number) => Math.max(1, Math.round(s / 60));
const walkMinutes = (s: number) => Math.max(1, Math.ceil(s / 60));
const isWalk = (l: PlanLeg) => l.kind === "walk" && (l.distance_m ?? 0) >= WALK_MIN_M;

function lineLabelFor(id: string, mode: string, known: V2Line | undefined): string {
  const raw = idLabel(id);
  const rawLabel = known?.label || raw;
  const suburban = mode === "suburban" || mode === "rail" || id.startsWith("proastiakos:");
  return suburban
    ? SUBURBAN_CORRIDOR_LABELS[rawLabel] ?? known?.label ?? SUBURBAN_CORRIDOR_LABELS[raw] ?? (known?.name || rawLabel)
    : rawLabel;
}

function planRide(l: PlanLeg, r: PlanResponse): PlanRide {
  const line = l.line ?? "";
  const known = r.lines[line];
  const mode = l.mode ?? known?.mode ?? "";
  const label = lineLabelFor(line, mode, known);
  const seenAlts = new Set<string>([line]);
  const altLines: { label: string; bg: string; fg: string }[] = [];
  for (const altId of l.alt_lines ?? []) {
    if (!altId || seenAlts.has(altId)) continue;
    seenAlts.add(altId);
    const altKnown = r.lines[altId];
    const altMode = l.mode ?? altKnown?.mode ?? "";
    const altBg = altKnown?.color || COLOR;
    altLines.push({
      label: lineLabelFor(altId, altMode, altKnown),
      bg: altBg,
      fg: badgeTextColor(altBg, altKnown?.text_color),
    });
  }
  const rideColor = known?.color || COLOR;
  return {
    line,
    label,
    color: rideColor,
    text: badgeTextColor(rideColor, known?.text_color),
    mode,
    kind: rideKind(mode),
    headsign: titleCase(l.headsign ?? ""),
    from: stopName(r, l.from.stop ?? ""),
    to: stopName(r, l.to.stop ?? ""),
    ...(altLines.length ? { altLines } : {}),
    ...(l.service_status ? { serviceStatus: l.service_status } : {}),
    ...(l.service_notice_url ? { serviceNoticeUrl: l.service_notice_url } : {}),
    ...(l.service_notice_title ? { serviceNoticeTitle: l.service_notice_title } : {}),
  };
}

export function planSummary(it: Itinerary, r: PlanResponse, nowS: number): PlanSummary {
  const rides: PlanRide[] = [], chain: ChainItem[] = [];
  for (const l of it.legs) {
    if (l.kind === "ride") { chain.push({ kind: "ride", ride: rides.length }); rides.push(planRide(l, r)); }
    else if (isWalk(l)) chain.push({ kind: "walk", min: walkMinutes(l.arrive_at - l.depart_at) });
  }
  const altSeen = new Set<string>();
  const altLines: { label: string; bg: string; fg: string }[] = [];
  for (const ride of rides) {
    for (const alt of ride.altLines ?? []) {
      if (altSeen.has(alt.label)) continue;
      altSeen.add(alt.label);
      altLines.push(alt);
    }
  }
  return {
    depart: hhmm(it.depart_at),
    arrive: hhmm(it.arrive_at),
    mins: Math.round(it.duration_s / 60),
    leaveIn: Math.max(0, Math.floor((it.depart_at - nowS) / 60)),
    transfers: it.transfers,
    walk_m: it.walk_m,
    rides,
    chain,
    ...(altLines.length ? { altLines } : {}),
  };
}

// Use leg times, including time between legs when the next one is a ride. A direct train prediction
// shifts the boarding time, with the ride and subsequent walk retaining their planned lengths.
// Same seconds as the app's Itinerary.timeBreakdown (lib/core/plan.dart).
export function timeBreakdown(it: Itinerary, shift = 0): TimeBreakdown | null {
  const legs = it.legs;
  if (!legs.length || legs[0].depart_at !== it.depart_at || legs[legs.length - 1].arrive_at !== it.arrive_at) return null;
  let walk = 0, wait = 0, ride = 0, previous = it.depart_at;
  for (const leg of legs) {
    const gap = leg.depart_at - previous;
    const elapsed = leg.arrive_at - leg.depart_at;
    if (gap < 0 || elapsed < 0) return null;
    if (leg.kind === "walk" && gap === 0) walk += elapsed;
    else if (leg.kind === "ride") { wait += gap; ride += elapsed; }
    else return null;
    previous = leg.arrive_at;
  }
  wait += shift;
  return wait < 0 ? null : { walk, wait, ride };
}

// Whole minutes for a row, rounded as the app does, but with the leftover second rounding assigned
// to the largest fraction so the three parts add up to the displayed total.
export function timeBreakdownMinutes(times: TimeBreakdown, totalMin: number): TimeBreakdown {
  const raw = [times.walk, times.wait, times.ride];
  const floors = raw.map(s => Math.floor(s / 60));
  const exactTotal = Math.round(raw.reduce((a, b) => a + b, 0) / 60);
  if (exactTotal !== totalMin) {
    // A malformed total that disagrees with the legs keeps the app's per-part rounding.
    return { walk: Math.round(times.walk / 60), wait: Math.round(times.wait / 60), ride: Math.round(times.ride / 60) };
  }
  const mins = [...floors];
  let left = totalMin - floors.reduce((a, b) => a + b, 0);
  const order = raw.map((s, i) => ({ i, rem: s / 60 - floors[i] })).sort((a, b) => b.rem - a.rem || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    mins[i]++;
    left--;
  }
  return { walk: mins[0], wait: mins[1], ride: mins[2] };
}

export const timeBreakdownText = (times: TimeBreakdown, totalMin = Math.round((times.walk + times.wait + times.ride) / 60)): string => {
  const m = timeBreakdownMinutes(times, totalMin);
  return `Περπάτημα ${m.walk}′ · Αναμονή ${m.wait}′ · Διαδρομή ${m.ride}′`;
};

const RAIL_MODES = new Set(["metro", "tram", "suburban", "rail"]);
export const isRailMode = (mode: string) => RAIL_MODES.has(mode);
// RAPTOR plans walks at 1.2 m/s (and older responses omit `planner`); MOTIS walks at 1.33 m/s (rev 26).
const walkMps = (planner?: string) => (planner === "motis" ? 1.33 : 1.2);

// The route view of one trip, as on the app: walk to the stop, the ride, the change, … the walk to the end. The
// planner counts a station's own minutes into the walks (staseis-rt #207, 120 s a metro end): the part above
// walking the distance is a station step of its own, down to the platform (entry), out of it (exit), or a change
// inside it from train to train.
export function planSteps(it: Itinerary, r: PlanResponse): PlanStep[] {
  const out: PlanStep[] = [];
  const mps = walkMps(r.planner);
  let rode = false;
  let afterRail = false;   // the last ride was a train: a walk from its station starts with the way out
  let prevEnd = it.depart_at;
  const lineLabel = (id: string) => r.lines[id]?.label || idLabel(id);
  const railRide = (l?: PlanLeg | null) => !!l && l.kind === "ride" && RAIL_MODES.has(l.mode ?? r.lines[l.line ?? ""]?.mode ?? "");
  it.legs.forEach((l, n) => {
    if (l.kind === "ride") {
      const rail = railRide(l);
      out.push({
        kind: "ride", ride: planRide(l, r), depart: hhmm(l.depart_at), arrive: hhmm(l.arrive_at), hops: l.hops ?? 0,
        min: minutes(l.arrive_at - l.depart_at), change: rode,
        wait: Math.max(0, Math.round((l.depart_at - prevEnd) / 60)), live: l.source === "live", missed: l.missed,
        fromStop: l.from.stop, toStop: l.to.stop, fromAt: [l.from.lat, l.from.lon], toAt: [l.to.lat, l.to.lon],
      });
      rode = true;
      afterRail = rail;
      prevEnd = l.arrive_at;
      return;
    }
    if (l.kind !== "walk") return;
    const next = n + 1 < it.legs.length ? it.legs[n + 1] : null;
    const from = l.from.stop ? stopName(r, l.from.stop) : "";
    const fromAt: [number, number] = [l.from.lat, l.from.lon];
    const toAt: [number, number] = [l.to.lat, l.to.lon];
    const dur = Math.max(0, l.arrive_at - l.depart_at);
    const dist = l.distance_m ?? 0;
    const extra = l.distance_m == null ? 0 : Math.max(0, dur - Math.round(l.distance_m / mps));   // the station's seconds in this walk
    const totalMin = dur === 0 ? 0 : Math.max(1, Math.round(dur / 60));
    // A change from train to train inside one station: its minutes are the station's.
    if (afterRail && railRide(next) && l.from.stop != null && dist < WALK_MIN_M) {
      out.push({ kind: "station", station: from, at: fromAt, min: totalMin, change: true, line: lineLabel(next!.line ?? "") });
      prevEnd = l.arrive_at;
      return;
    }
    // Before a train: the way in, down to the platform, after the walk to the station.
    const into = !afterRail && railRide(next) && l.to.stop != null ? extra : 0;
    // After a train the planner counts the station's way out in this walk.
    const outExtra = afterRail && l.from.stop != null ? extra : 0;
    if (dist < WALK_MIN_M) {
      // No street to walk (under 40 m): the station's own way in or out is still a step.
      if (into >= 60) {
        out.push({ kind: "station", station: stopName(r, l.to.stop!), at: toAt, min: Math.round(into / 60), entry: true });
        prevEnd = l.arrive_at;
      } else if (outExtra >= 60) {
        out.push({ kind: "station", station: from, at: fromAt, min: Math.round(outExtra / 60), exit: true });
        prevEnd = l.arrive_at;
      }
      return;
    }
    const outSec = outExtra >= 60 ? outExtra : 0;
    const outMin = outSec > 0 ? Math.round(outSec / 60) : 0;
    if (outSec > 0) {
      out.push({ kind: "station", station: from, at: fromAt, min: outMin, exit: true });
    }
    const inSec = into >= 60 ? into : 0;
    const inMin = inSec > 0 ? Math.round(inSec / 60) : 0;
    const walkSec = Math.max(0, dur - outSec - inSec);
    const walkMin = walkSec === 0 ? 0 : Math.max(1, Math.round(walkSec / 60));
    out.push({ kind: "walk", m: dist, min: walkMin, from: fromAt, to: toAt, toName: l.to.stop ? stopName(r, l.to.stop) : null, first: n === 0 });
    if (inMin > 0) {
      out.push({ kind: "station", station: stopName(r, l.to.stop!), at: toAt, min: inMin, entry: true });
    }
    prevEnd = l.arrive_at;
  });
  return out;
}

// A trip as a message to share (Telegram): the ends, when to start, the times and changes, and each ride's line and direction.
export function planShareText(from: string, to: string, s: PlanSummary): string {
  return [
    `Διαδρομή: ${from} → ${to}`,
    `Ξεκίνα στις ${s.depart}`,
    `${s.depart} → ${s.arrive} · ${s.mins}′ · ${changesText(s.transfers)}`,
    ...s.rides.map(r => `${r.label}${r.headsign ? ` προς ${r.headsign}` : ""}: ${r.from} → ${r.to}`),
  ].join("\n");
}

// The shortest wait at a change (minutes from a ride's arrival to the next ride's departure); null without changes.
export function planChangeWait(it: Itinerary): number | null {
  let prevEnd = it.depart_at, rode = false, min: number | null = null;
  for (const l of it.legs) {
    if (l.kind === "ride") {
      if (rode) {
        const wait = Math.max(0, Math.round((l.depart_at - prevEnd) / 60));
        min = min == null ? wait : Math.min(min, wait);
      }
      rode = true;
    }
    prevEnd = l.arrive_at;
  }
  return min;
}

// «Οριακά»: leaving now or a change with two minutes or less to spare. Null when the trip is comfortable.
export function planTight(it: Itinerary, s: PlanSummary): string | null {
  if (it.legs.some(l => l.missed)) return "Οριακά: η ανταπόκριση μάλλον χάνεται";
  if (s.leaveIn <= 1) return s.leaveIn === 0 ? "Οριακά: ξεκίνα τώρα" : "Οριακά: 1′ για να ξεκινήσεις";
  const wait = planChangeWait(it);
  if (wait != null && wait <= 2) return wait === 0 ? "Οριακά: αλλαγή χωρίς αναμονή" : `Οριακά: αλλαγή με ${wait}′ αναμονή`;
  return null;
}

// The best alternative to a tight trip: a trip that is not tight when there is one, else the closest in time.
export function planAlternative<T extends { at: string; mins: number; tight?: string | null }>(rows: readonly T[], currentAt: string): T | null {
  const others = rows.filter(r => r.at !== currentAt);
  if (!others.length) return null;
  const cur = rows.find(r => r.at === currentAt);
  const rank = (r: T) => (r.tight ? 1000 : 0) + Math.abs(r.mins - (cur?.mins ?? r.mins));
  return [...others].sort((a, b) => rank(a) - rank(b))[0];
}

export const changesText = (n: number) => (n === 0 ? "χωρίς αλλαγή" : n === 1 ? "1 αλλαγή" : `${n} αλλαγές`);
export const walkText = (m: number) =>
  m <= 0 ? "χωρίς περπάτημα" : m < 50 ? "ελάχιστο περπάτημα" : `περπάτημα ${Math.round(m / 50) * 50} μ.`;
// «φύγε σε 4′» while the trip leaves within the hour; a later one shows only its clock.
export const leaveText = (min: number) => (min > 60 ? null : min === 0 ? "φύγε τώρα" : `φύγε σε ${min}′`);

// «Αργότερα»: the next page starts a minute after the latest departure shown (null: nothing shown).
export const laterAfter = (r: PlanResponse) =>
  r.itineraries.length ? Math.max(...r.itineraries.map(it => it.depart_at)) + 60 : null;

const itKeyOf = (it: Itinerary) => `${it.depart_at}-${it.arrive_at}-${it.transfers}`;
// A later page added to the list: its new trips after, none twice, the lines and stops of both. A page with
// nothing new is the last (no button that adds nothing). `after` stays the first page's.
export function mergePlan(a: PlanResponse, b: PlanResponse): PlanResponse {
  const merged = [...a.itineraries];
  const index = new Map(merged.map((it, i) => [itKeyOf(it), i]));
  const hasWarning = (it: Itinerary) => it.legs.some(l => l.service_status === "unconfirmed");
  for (const it of b.itineraries) {
    const key = itKeyOf(it), at = index.get(key);
    if (at == null) { index.set(key, merged.length); merged.push(it); }
    else if (!hasWarning(merged[at]) && hasWarning(it)) merged[at] = it;
  }
  return {
    ...a,
    last: b.last || merged.length === a.itineraries.length,
    itineraries: merged.sort((x, y) => x.depart_at - y.depart_at),
    lines: { ...a.lines, ...b.lines },
    stops: { ...a.stops, ...b.stops },
    service_notices: [...new Map([...(a.service_notices ?? []), ...(b.service_notices ?? [])].map(n => [n.id, n])).values()],
  };
}

// An Athens wall-clock time as the unix second of that instant read as UTC (for the day and the offset).
const WALL = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Athens", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
export function athensWall(t: number): number {
  const p = Object.fromEntries(WALL.formatToParts(new Date(t * 1000)).map(x => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) / 1000;
}

// The hour of the day in Athens (0-23) at a unix second.
export function athensHour(t: number): number {
  return Number(WALL.formatToParts(new Date(t * 1000)).find(x => x.type === "hour")?.value ?? 0) % 24;
}

// «Αναχώρηση στις HH:MM» as `after`: that time today in Athens, or tomorrow once it has passed.
export function departAfter(hhmm: string, nowS: number): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  const off = athensWall(nowS) - nowS;
  const day = Math.floor(athensWall(nowS) / 86400) * 86400;
  let t = day + Number(m[1]) * 3600 + Number(m[2]) * 60 - off;
  if (t < nowS) t += 86400;
  return t + off - (athensWall(t) - t);   // the summer/winter change between now and then
}

// Does a visible timed trip ride the metro or tram? Then it stands for the static «Με μετρό…» estimate.
export const hasRail = (rows: { rides: { mode: string }[] }[]) =>
  rows.some(p => p.rides.some(r => r.mode === "metro" || r.mode === "tram"));

/** «Άλλες διαδρομές» under the timed trips (as on the app): the lines from the stop index, without a bus line a
 *  timed trip already rides alone, and without a change a timed trip already makes (the same two bus lines). */
export function otherRoutes<T extends { line: string }, X extends { legs: { line: string }[] }>(
  rows: { rides: { label: string; kind: RideKind }[] }[], trips: readonly T[], xfers: readonly X[]): { trips: T[]; xfers: X[] } {
  const buses = (p: (typeof rows)[number]) => (p.rides.every(r => r.kind === "bus") ? p.rides.map(r => r.label).join(">") : "");
  const timed = new Set(rows.map(buses).filter(Boolean));
  return {
    trips: trips.filter(t => !timed.has(t.line)),
    xfers: xfers.filter(x => !timed.has(x.legs.map(l => l.line).join(">"))),
  };
}

// The geometry of an itinerary on the map. With following (`steps`, `active` = the step's index), each leg also
// says whether it is the active step and which step it belongs to; without them the properties are unchanged.
export function planFC(it: Itinerary, r: PlanResponse, o?: { steps: PlanStep[]; active: number }): FeatureCollection<LineString> {
  const legs = it.legs.filter(l => !(l.kind === "walk" && l.distance_m === 0));
  const legStep: (number | undefined)[] = [];
  if (o) {
    let si = 0;
    for (const l of legs) {
      while (si < o.steps.length && o.steps[si].kind === "station") si++;
      const st = o.steps[si];
      if (st && st.kind === l.kind) {
        legStep.push(si);
        si++;
      } else legStep.push(undefined);
    }
  }
  return {
    type: "FeatureCollection",
    features: legs.map((l, k) => ({
      type: "Feature" as const,
      properties: {
        kind: l.kind,
        color: l.kind === "ride" ? r.lines[l.line ?? ""]?.color || COLOR : null,
        ...(o ? { active: legStep[k] === o.active, ...(legStep[k] != null ? { step: legStep[k] } : {}) } : {}),
      },
      geometry: { type: "LineString" as const, coordinates: l.shape.map(flip) },
    })),
  };
}

// The pins of a plan: get on, change, get off. A change at the same stop is one pin.
export function planStops(it: Itinerary, r: PlanResponse): PlanPin[] {
  const out: PlanPin[] = [];
  let prev: string | null = null;
  for (const l of it.legs) {
    if (l.kind !== "ride") continue;
    for (const p of [l.from, l.to]) {
      if (!p.stop || p.stop === prev) continue;
      out.push({ at: [p.lat, p.lon], name: stopName(r, p.stop) });
      prev = p.stop;
    }
  }
  return out;
}
