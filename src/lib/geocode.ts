// Photon geocoder client, kept separate from trip.ts so SearchModal does not pull in routing code.

import { CITIES, type CityId } from "./cities";
import { PAGE_CITY } from "./config";
import type { Place, Pt } from "./geo";
import { fold, greeklish } from "./search";

// Compare structured fields, not display names or the rank of the first hit.
// Keep suffixes/ranges literal: 30, 30Α and 30-32 are three different searches.
const addressQuery = /^(.+?)\s+(\d{1,4}(?:\s*[-–]\s*\d{1,4})?(?:\s*[α-ωa-z])?)(?:\s*,\s*([^,]+))?$/i;
// Extra city/postal text (or the number first) is not safe to auto-select.
const numberToken = /(?:^|\s)\d{1,4}(?:[-–]\d{1,4})?[α-ωa-z]?(?=\s|,|$)/i;
export const numberedQuery = (text: string) => numberToken.test(text) && /[α-ωa-z]/i.test(fold(text));
const norm = (s: unknown) => typeof s === "string" ? fold(s).trim().replace(/\s+/g, " ") : "";
const numberKey = (s: unknown) => norm(s).replace(/\s/g, "").replace(/–/g, "-");
const greekRe = /[α-ω]/, latinRe = /[a-z]/;
// Match a Greek field with a Latin/Greeklish query by the same key (app parity).
const sameAddressText = (a: string, b: string) =>
  a.length > 0 && b.length > 0 &&
  (a === b || ((greekRe.test(a) && latinRe.test(b) || latinRe.test(a) && greekRe.test(b)) && greeklish(a) === greeklish(b)));

// Photon answers (GeoJSON, [lon, lat]): areas, streets and addresses, other places (poi). Left out: bus
// stops (the index has them, with their lines) and municipal boundaries (the area of the name comes too). A long street comes in pieces with the same name and area:
// the first one stands for all.
export function parsePhoton(body: unknown, query = ""): Place[] {
  const features = (body as { features?: unknown } | null)?.features;
  if (!Array.isArray(features)) return [];
  const seen = new Set<string>();
  const address = addressQuery.exec(query.trim());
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
    const matched = address && p.type !== "street" && p.interpolated !== true && p.match?.interpolated !== true
      && sameAddressText(norm(p.street), norm(address[1]))
      && sameAddressText(numberKey(p.housenumber), numberKey(address[2]))
      && (!address[3] || [p.city, p.district, p.locality].some(x => sameAddressText(norm(x), norm(address[3]))));
    const key = [label, hint, ...(matched ? [lat, lon] : [])].join("|");
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ label, ...(hint ? { hint } : {}), pts: [[lat, lon]], lines: [], kind,
      ...(matched ? { address: "matched" as const } : {}) }];
  });
}

// Photon bbox (west,south,east,north) of each city's area: Athens and Thessaloniki hand-set, a citybus.gr
// city its tile box.
export const GEOCODE_BOX = {
  ...Object.fromEntries(Object.values(CITIES).map(c => [c.id, `${c.box.west},${c.box.south},${c.box.east},${c.box.north}`])),
  athens: "23.3,37.6,24.2,38.35",
  thessaloniki: "22.70,40.45,23.20,40.80",
} as Record<CityId, string>;

// Areas and streets (Ταύρος has no stop of its name), from Photon (OpenStreetMap data, made for search
// as you type; the caller waits for a pause in typing). Answers are cached; a point biases them to the
// places near it, and a house number the map does not know falls back to its street.
const GEOCODE_URL = import.meta.env.VITE_GEOCODE_URL || "https://geocode.haroldpoi.dev/api";
const geocoded = new Map<string, Place[]>();
export async function geocode(query: string, signal?: AbortSignal, near?: Pt): Promise<Place[]> {
  // About 1 km: the point is sent as it is cached, so one answer serves the points near it.
  // Without a point, bias to the page city's centre (as the app does).
  const center = CITIES[PAGE_CITY].center;
  const at = (near ?? [center[1], center[0]]).map(x => Number(x.toFixed(2)));
  const q = query.trim(), key = `${fold(q)}|${at}`;
  const hit = geocoded.get(key);
  if (hit) return hit;
  const ask = async (qq: string) => {
    const u = new URL(GEOCODE_URL);
    // The page's city only.
    Object.entries({ q: qq, bbox: GEOCODE_BOX[PAGE_CITY], limit: "8" }).forEach(([k, v]) => u.searchParams.set(k, v));
    u.searchParams.set("lat", String(at[0]));
    u.searchParams.set("lon", String(at[1]));
    const r = await fetch(u, { signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const [west, south, east, north] = GEOCODE_BOX[PAGE_CITY].split(",").map(Number);
    // Keep the city boundary even if an upstream geocoder ignores bbox.
    return parsePhoton(await r.json(), qq === q ? q : "").filter(p => p.pts.every(([lat, lon]) => lat >= south && lat <= north && lon >= west && lon <= east));
  };
  let found = await ask(q);
  const address = addressQuery.exec(q);
  if (address || numberedQuery(q)) {
    if (address && !found.length) found = await ask([address[1], address[3]].filter(Boolean).join(", "));
    const matches = found.filter(p => p.address === "matched").filter((p, i, all) => all.findIndex(x => x.pts[0].join() === p.pts[0].join()) === i);
    const ambiguous = matches.length > 1;
    // Do this after bbox filtering. Never infer a number from the query or a street centroid.
    found = (matches.length ? matches : found).map((p): Place => {
      if (p.address && !ambiguous) return p;
      const warning = p.address ? "Έλεγξε το σημείο" : "Δεν επιβεβαιώθηκε ο αριθμός";
      return { ...p, address: p.address ? "ambiguous" : "unconfirmed", hint: [warning, p.hint].filter(Boolean).join(" · ") };
    });
  }
  geocoded.set(key, found);
  return found;
}
