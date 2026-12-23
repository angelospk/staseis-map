// Pinned Home & Work commute routines on the top of «Αγαπημένα» (app lib/ui/favs_screen.dart):
// the nearest favourite stop within 350 m, its next departure and an honest Live / Πρόγραμμα badge.

import { distM, type Pt } from "./geo";
import type { FavStop } from "./favs";
import { titleCase } from "./nearby";
import { savedPlaceLabel, type SavedPlace } from "./savedPlaces";

export const ROUTINE_STOP_M = 350;

export function routineFavStop(stops: FavStop[], place: Pt | null | undefined): FavStop | null {
  if (!place || !stops.length) return null;
  let best: FavStop | null = null, bestM = Infinity;
  for (const s of stops) {
    const d = distM(place, [s.lat, s.lon]);
    if (d <= ROUTINE_STOP_M && d < bestM) { best = s; bestM = d; }
  }
  return best;
}

export const ROUTINE_FRESH_GPS_S = 90;

// A next arrival counts as fresh live when the city has live data and its fix has a real fresh timestamp.
export const routineFreshLive = (positionAt: number | null | undefined, nowS: number, timetableOnly: boolean) =>
  !timetableOnly && typeof positionAt === "number" && Number.isFinite(positionAt) && positionAt > 0 &&
  nowS - positionAt <= ROUTINE_FRESH_GPS_S;

export const routineLive = (favStop: FavStop | null, hasFreshLive: boolean, timetableOnly: boolean) =>
  favStop ? hasFreshLive && !timetableOnly : !timetableOnly;

export function routineSubtitle(o: { stopName?: string; line?: string; headsign?: string; savedPlace?: SavedPlace | null }): string {
  if (o.stopName) return o.line ? `${o.line} → ${titleCase(o.headsign ?? "")} · ${titleCase(o.stopName)}` : titleCase(o.stopName);
  return o.savedPlace ? savedPlaceLabel(o.savedPlace) : "Όρισε διεύθυνση";
}
