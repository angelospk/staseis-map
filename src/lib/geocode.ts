// Photon geocoder client, kept separate from trip.ts so SearchModal does not pull in routing code.

import { CITIES, type CityId } from "./cities";
import { PAGE_CITY } from "./config";
import type { Place, Pt } from "./geo";
import { fold } from "./search";

// Photon answers (GeoJSON, [lon, lat]): areas, streets and addresses, other places (poi). Left out: bus
// stops (the index has them, with their lines) and municipal boundaries (the area of the name comes too). A long street comes in pieces with the same name and area:
// the first one stands for all.
export function parsePhoton(body: unknown): Place[] {
  const features = (body as { features?: unknown } | null)?.features;
  if (!Array.isArray(features)) return [];
  const seen = new Set<string>();
  return features.flatMap((f): Place[] => {
    const p = f?.properties, c = f?.geometry?.coordinates;
    if (!p || !Array.isArray(c) || p.osm_value === "bus_stop" || p.osm_key === "boundary") return [];
    const lon = Number(c[0]), lat = Number(c[1]);
    const label = p.name ?? (p.street ? [p.street, p.housenumber].filter(Boolean).join(" ") : null);
    if (typeof label !== "string" || !label || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return [];
    // Tachyon uses place=house for addresses, including named buildings.
    const kind = p.type === "house" ? (p.name ? "poi" : "street")
      : p.osm_key === "place" ? "area" : p.type === "street" || (p.housenumber && !p.name) ? "street" : "poi";
    const place = [p.district ?? p.locality, p.city].filter((x): x is string => typeof x === "string" && x !== label);
    const street = kind === "poi" && p.street ? [[p.street, p.housenumber].filter(Boolean).join(" ")] : [];
    const hint = [...new Set([...street, ...place].filter(x => x !== label))].join(", ");
    const key = `${label}|${hint}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ label, ...(hint ? { hint } : {}), pts: [[lat, lon]], lines: [], kind }];
  });
}

// Photon bbox (west,south,east,north) of each city's area: Athens and Thessaloniki hand-set, a citybus.gr
// city its tile box.
export const GEOCODE_BOX = {
  ...Object.fromEntries(Object.values(CITIES).map(c => [c.id, `${c.box.west},${c.box.south},${c.box.east},${c.box.north}`])),
  athens: "23.35,37.65,24.15,38.25",
  thessaloniki: "22.70,40.45,23.20,40.80",
} as Record<CityId, string>;

// Areas and streets (Ταύρος has no stop of its name), from Photon (OpenStreetMap data, made for search
// as you type; the caller waits for a pause in typing). Answers are cached; a point biases them to the
// places near it, and a house number the map does not know falls back to its street.
const GEOCODE_URL = import.meta.env.VITE_GEOCODE_URL || "https://photon.komoot.io/api/";
const geocoded = new Map<string, Place[]>();
export async function geocode(query: string, signal?: AbortSignal, near?: Pt): Promise<Place[]> {
  // About 1 km: the point is sent as it is cached, so one answer serves the points near it.
  const at = near?.map(x => Number(x.toFixed(2)));
  const q = query.trim(), key = `${fold(q)}|${at ?? ""}`;
  const hit = geocoded.get(key);
  if (hit) return hit;
  const ask = async (qq: string) => {
    const u = new URL(GEOCODE_URL);
    // The page's city only.
    Object.entries({ q: qq, bbox: GEOCODE_BOX[PAGE_CITY], limit: "8" }).forEach(([k, v]) => u.searchParams.set(k, v));
    if (at) {
      u.searchParams.set("lat", String(at[0]));
      u.searchParams.set("lon", String(at[1]));
    }
    const r = await fetch(u, { signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const [west, south, east, north] = GEOCODE_BOX[PAGE_CITY].split(",").map(Number);
    // Keep the city boundary even if an upstream geocoder ignores bbox.
    return parsePhoton(await r.json()).filter(p => p.pts.every(([lat, lon]) => lat >= south && lat <= north && lon >= west && lon <= east));
  };
  let found = await ask(q);
  const num = /\s+\d+(?:\s*-\s*\d+)?(?:\s*[α-ωa-z])?$/i;   // "30", "30-32", "30Α", "30 Α"
  if (!found.length && num.test(q)) found = await ask(q.replace(num, ""));
  geocoded.set(key, found);
  return found;
}
