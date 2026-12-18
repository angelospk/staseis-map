// Lightweight stop-index & distance primitives shared by the map, stop cards and planner,
// so importing them never pulls the full trip-routing engine (trip.ts) into the entry chunk.

import type { StopDirs } from "./towards";
import type { CityId } from "./cities";
import { PAGE_CITY } from "./config";

export type Pt = [number, number];   // [lat, lon]

// s: every stop [name, lat, lon, GTFS stop_id] (files before the id lack it); l: line → variant → its
// stops, as indexes into s; d: which way each line leaves a stop (older files lack it).
export interface TripIndex {
  v: string;
  s: [string, number, number, string?][];
  l: Record<string, Record<string, number[]>>;
  d?: StopDirs;
}

// A place to start or end at: stops of one name close together, an area or street (geocoder), or the
// user's location.
export interface Place {
  label: string;
  hint?: string;
  // A matching OSM label is not a verified entrance. Fallbacks and ambiguous pins need a choice.
  address?: "matched" | "ambiguous" | "unconfirmed";
  // The user's text, when a street fallback has to keep the requested house number.
  requested?: string;
  pts: Pt[];
  lines: string[];
  kind?: "stop" | "area" | "street" | "poi" | "me" | "metro" | "metro-any";
}

export const needsAddressPin = (p: Place | null | undefined) =>
  p?.address === "unconfirmed" || p?.address === "ambiguous";

// The chosen map point is a confirmed destination: no unverified OSM address flag remains.
export function confirmAddressPin(place: Place, at: Pt): Place {
  const next: Place = { ...place, label: place.requested?.trim() || place.label, pts: [at] };
  delete next.address;
  delete next.requested;
  const rest = (place.hint ?? "").split(" · ")
    .filter(part => !part.startsWith("Δεν επιβεβαιώθηκε ο αριθμός") && part !== "Έλεγξε το σημείο");
  next.hint = [...rest, "Επιλεγμένο σημείο"].filter(Boolean).join(" · ");
  return next;
}

export function distM(a: Pt, b: Pt): number {
  return Math.hypot((a[1] - b[1]) * Math.cos((a[0] * Math.PI) / 180), a[0] - b[0]) * 111_320;
}

// The stop index of each city (scripts/trips.ts): Athens keeps trips.json.
export const tripsFile = (c: CityId) => (c === "athens" ? "trips.json" : `trips-${c}.json`);

let index: Promise<TripIndex> | null = null;
export function loadTripIndex(): Promise<TripIndex> {
  if (index) return index;
  const file = tripsFile(PAGE_CITY);
  const p = fetch(`${import.meta.env.BASE_URL}${file}`).then(r => {
    if (!r.ok) throw new Error(`${file}: HTTP ${r.status}`);
    return r.json();
  }).then((ix: TripIndex) => {
    // A 200 of another shape would be cached for the session and crash the stop layer: a failure.
    if (!ix || !Array.isArray(ix.s) || !ix.l || typeof ix.l !== "object") throw new Error(`${file}: unexpected shape`);
    return ix;
  });
  p.catch(() => { if (index === p) index = null; });   // the next call tries again
  return (index = p);
}
