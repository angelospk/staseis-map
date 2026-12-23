// The one smart card at the top of «Κοντά σου» and «Αγαπημένα» (app: lib/core/home_sheet.dart pickSmart):
// «Πάμε δουλειά» on a weekday morning at home, «Γυρνάς σπίτι» away from home (the evening 19:00–03:00 is
// the last-rides card, #108), else the next bus of a favourite stop; without Home and favourites it asks
// where home is. Pure: no fetch, no DOM.

import { distM, type Pt } from "./geo";
import type { FavStop } from "./favs";
import { athensWall } from "./plan";

export type SmartKind = "toWork" | "goHome" | "eveningHome" | "askHome" | "nextFav" | "none";

export const HOME_NEAR_M = 500; // closer than this the user is home
export const FAVOURITE_WALK_RADIUS_M = 1500; // the app skips a favourite stop beyond this walking range
const WALK_METRES_PER_MIN = 75;
const STREET_DETOUR = 1.3;

/** Minutes on foot for a straight-line distance, matching the app's walk estimate. */
export function walkMinutes(straightM: number): number {
  return Math.min(120, Math.max(1, Math.ceil(straightM * STREET_DETOUR / WALK_METRES_PER_MIN)));
}

/** The full arrival list filtered to the departures still reachable after walking to the stop (walkS 0 keeps all). */
export function catchableArrivals<T extends { at: number }>(arrivals: T[], nowS: number, walkS: number): T[] {
  return walkS > 0 ? arrivals.filter(a => a.at - nowS >= walkS) : arrivals;
}

const athensClock = (nowS: number) => new Date(athensWall(nowS) * 1000); // read the wall clock in UTC fields

export function pickSmart(o: { nowS: number; me: Pt | null; home: Pt | null; work: Pt | null; hasFav: boolean }): SmartKind {
  const rest: SmartKind = o.hasFav ? "nextFav" : "none";
  if (!o.me) return rest;
  if (!o.home) return o.hasFav ? "nextFav" : "askHome";
  const w = athensClock(o.nowS);
  const hour = w.getUTCHours(), day = w.getUTCDay(); // 0 = Sunday
  const atHome = distM(o.me, o.home) < HOME_NEAR_M;
  if (!atHome) {
    return hour >= 19 || hour < 3 ? "eveningHome" : "goHome";
  }
  if (o.work && day >= 1 && day <= 5 && hour >= 6 && hour < 16) return "toWork";
  return rest;
}

// The favourite stop of the time of day: in the morning (Athens before 15:00) the one near Home, after
// that near Work; without saved places the first stop keeps its place in the list.
export function pickFavStop(stops: FavStop[], o: { nowS: number; home: Pt | null; work: Pt | null; me?: Pt | null }): FavStop | null {
  if (!stops.length) return null;
  const reachable = o.me
    ? stops.filter(s => distM(o.me!, [s.lat, s.lon]) <= FAVOURITE_WALK_RADIUS_M)
    : stops;
  if (!reachable.length) return null;
  const morning = athensClock(o.nowS).getUTCHours() < 15;
  const at = morning ? o.home ?? o.work : o.work ?? o.home;
  if (!at) return reachable[0];
  const d = (s: FavStop) => distM([s.lat, s.lon], at);
  return reachable.reduce((best, s) => (d(s) < d(best) ? s : best), reachable[0]);
}
