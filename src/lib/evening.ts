// Evening «Τελευταία για σπίτι» (web#108): the last rides home late in the evening, with live boards,
// a backup option and a leave reminder. Pure logic; no fetch, no DOM.

import { distM, type Pt } from "./geo";
import { athensHour, planKey, type Itinerary, type PlanLeg, type PlanResponse } from "./plan";

export interface Boarding {
  run: string | null;
  at: number;
  live: boolean;
  vehicle: string | null;
  cancelled: boolean;
}

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

// A stop board's arrivals that can match a planned run: a run id, a time, and whether it is live or cancelled.
export function parseBoardings(body: unknown): Boarding[] | null {
  if (!isRec(body) || !Array.isArray(body.arrivals)) return null;
  const str = (v: unknown) => (typeof v === "string" && v.length ? v : null);
  const out: Boarding[] = [];
  for (const row of body.arrivals) {
    if (!isRec(row) || typeof row.at !== "number" || !Number.isFinite(row.at)) continue;
    out.push({
      run: str(row.run),
      at: row.at,
      live: row.source === "live",
      vehicle: str(row.vehicle),
      cancelled: row.status === "cancelled",
    });
  }
  return out;
}

export const firstRide = (trip: Itinerary): PlanLeg | null =>
  trip.legs.find(l => l.kind === "ride") ?? null;

// The itinerary's own legs must join up: first departure, last arrival, walks not after a gap, rides timed.
export function validTiming(trip: Itinerary): boolean {
  const legs = trip.legs;
  if (!legs.length || legs[0].depart_at !== trip.depart_at || legs[legs.length - 1].arrive_at !== trip.arrive_at) return false;
  let previous = trip.depart_at;
  for (const leg of legs) {
    const gap = leg.depart_at - previous, elapsed = leg.arrive_at - leg.depart_at;
    if (gap < 0 || elapsed < 0) return false;
    if (leg.kind === "walk") {
      if (gap !== 0) return false;
    } else if (leg.kind !== "ride") {
      return false;
    }
    previous = leg.arrive_at;
  }
  return true;
}

// Seconds to spare at each change: a ride's departure minus the end of the leg before it.
export function planChangeSlacks(it: Itinerary): number[] {
  const out: number[] = [];
  let rode = false;
  for (let n = 0; n < it.legs.length; n++) {
    const leg = it.legs[n];
    if (leg.kind !== "ride") continue;
    if (rode) out.push(leg.depart_at - it.legs[n - 1].arrive_at);
    rode = true;
  }
  return out;
}

export class EveningOption {
  plan: PlanResponse;
  trip: Itinerary;
  first: PlanLeg;
  boarding: Boarding | null;
  dropped: boolean;
  seenLive: boolean;

  constructor(
    plan: PlanResponse,
    trip: Itinerary,
    first: PlanLeg,
    boarding: Boarding | null,
    dropped = false,
    seenLive = boarding?.live === true,
  ) {
    this.plan = plan;
    this.trip = trip;
    this.first = first;
    this.boarding = boarding;
    this.dropped = dropped;
    this.seenLive = seenLive;
  }

  // Several itineraries can start on the same vehicle. Those aren't backups for missing that vehicle.
  get firstKey(): string {
    return this.first.run ?? `${this.first.line ?? ""}|${this.first.from.stop ?? ""}|${this.first.depart_at}`;
  }

  get key(): string {
    const rides = this.trip.legs
      .filter(l => l.kind === "ride")
      .map(l => l.run ?? `${l.line ?? ""}@${l.depart_at}`)
      .join("|");
    return `${this.firstKey}::${rides}::${this.trip.legs.at(-1)?.from.stop ?? ""}`;
  }

  get walkS(): number {
    let total = 0;
    for (const leg of this.trip.legs) {
      if (leg.kind !== "walk") break;
      total += leg.arrive_at - leg.depart_at;
    }
    return total;
  }

  get leaveAt(): number {
    return (this.boarding?.at ?? this.first.depart_at) - this.walkS;
  }

  get live(): boolean {
    return this.boarding?.live === true;
  }

  // The live delay of the first ride shifts it and the legs before the second ride; the rest stays on timetable.
  get adjusted(): Itinerary {
    const delay = (this.boarding?.at ?? this.first.depart_at) - this.first.depart_at;
    if (delay === 0) return this.trip;
    let rides = 0;
    const legs = this.trip.legs.map(l => {
      if (l.kind === "ride") rides++;
      if (rides >= 2) return l;
      return { ...l, depart_at: l.depart_at + delay, arrive_at: l.arrive_at + delay };
    });
    return {
      ...this.trip,
      depart_at: legs[0].depart_at,
      arrive_at: legs[legs.length - 1].arrive_at,
      duration_s: legs[legs.length - 1].arrive_at - legs[0].depart_at,
      legs,
    };
  }

  canCatch(nowS: number): boolean {
    const connection = planChangeSlacks(this.trip)[0] ?? null;
    const delay = (this.boarding?.at ?? this.first.depart_at) - this.first.depart_at;
    return !this.dropped &&
      this.boarding?.cancelled !== true &&
      this.leaveAt >= nowS &&
      (connection == null || delay <= connection);
  }
}

// Boarding history belongs to the first stop + first run, not the whole itinerary: a fresh plan can
// change the onward legs while the first ride stays the same.
const boardingKey = (first: PlanLeg) =>
  `${first.from.stop ?? ""}|${first.run ?? `${first.line ?? ""}@${first.depart_at}`}`;

// The last rides home of tonight, matched with the live boards of their first stop.
export function eveningOptions(
  plans: readonly PlanResponse[],
  boards: Record<string, Boarding[] | null | undefined>,
  previous: readonly EveningOption[] = [],
): EveningOption[] {
  const prior = new Map<string, { dropped: boolean; seenLive: boolean; cancelled: Boarding | null }>();
  for (const o of previous) {
    const k = boardingKey(o.first), p = prior.get(k);
    prior.set(k, {
      dropped: (p?.dropped ?? false) || o.dropped,
      seenLive: (p?.seenLive ?? false) || o.seenLive,
      cancelled: p?.cancelled ?? (o.boarding?.cancelled ? o.boarding : null),
    });
  }
  const out = new Map<string, EveningOption>();
  for (const plan of plans) {
    for (const trip of plan.itineraries) {
      const first = firstRide(trip);
      if (!first || !validTiming(trip)) continue;
      const stop = first.from.stop;
      const rows = stop == null ? null : boards[stop];
      const old = prior.get(boardingKey(first));
      let arrival = first.run == null || rows == null ? null : rows.find(a => a.run === first.run) ?? null;
      // A failed board request falls back to the timetable, but keeps a known cancellation and the
      // record of a run seen live before, so a later successful empty board still drops it.
      if (rows == null && old?.cancelled) arrival = old.cancelled;
      const seenLive = old?.seenLive === true || arrival?.live === true;
      const dropped = rows == null
        ? old?.dropped === true
        : arrival == null && (old?.dropped === true || old?.cancelled != null || old?.seenLive === true);
      const option = new EveningOption(plan, trip, first, arrival, dropped, seenLive);
      if (!out.has(option.key)) out.set(option.key, option);
    }
  }
  return [...out.values()].sort((a, b) => a.leaveAt - b.leaveAt || a.adjusted.arrive_at - b.adjusted.arrive_at);
}

export function eveningBackup(chosen: EveningOption, options: readonly EveningOption[]): EveningOption | null {
  return options.find(o => o.firstKey !== chosen.firstKey && o.leaveAt > chosen.leaveAt) ?? null;
}

export function walkOnlyS(r: PlanResponse): number | null {
  const w = r.walk_only;
  return w && typeof w.duration_s === "number" && Number.isFinite(w.duration_s) ? w.duration_s : null;
}

export const HOME_NEAR_M = 500;

export function eveningHour(nowS: number): boolean {
  const h = athensHour(nowS);
  return h >= 19 || h < 3;
}

export function awayFromHome(me: Pt, home: Pt): boolean {
  return distM(me, home) >= HOME_NEAR_M;
}

export function eveningHomeActive({ nowS, me, home }: { nowS: number; me: Pt | null; home: Pt | null }): boolean {
  return !!me && !!home && eveningHour(nowS) && awayFromHome(me, home);
}

// A leave reminder is armed for the grid cells of both ends (the ~250 m snap planUrl sends, never the precise fix):
// a small move inside the cell still updates it, another origin or destination leaves it alone. Reminders stored
// before the context existed carry none and keep the old behaviour (web#112).
export interface LeaveReminder { trip: string; at: number; from?: string }

export const reminderContext = (from: Pt, to: Pt): string => `${planKey(from)}|${planKey(to)}`;

export const reminderInContext = (r: LeaveReminder, context: string): boolean =>
  r.from == null || r.from === context;

export function loadLeaveReminder(raw: unknown): LeaveReminder | null {
  if (!isRec(raw) || typeof raw.trip !== "string" || !raw.trip.length || typeof raw.at !== "number" || !Number.isFinite(raw.at)) return null;
  const from = raw.from;
  if (from !== undefined && (typeof from !== "string" || !from.length)) return null;
  return from === undefined ? { trip: raw.trip, at: raw.at } : { trip: raw.trip, at: raw.at, from };
}

export const eveningReminderKey = (city: string) => `eveningReminder.v1.${city}`;
