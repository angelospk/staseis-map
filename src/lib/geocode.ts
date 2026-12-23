// Photon geocoder client, kept separate from trip.ts so SearchModal does not pull in routing code.

import { CITIES, type CityId } from "./cities";
import { PAGE_CITY } from "./config";
import { matchStreet, normStreet, retryForQuery, sameLocality } from "./addressRules";
import type { Place, Pt } from "./geo";
import { buildGreeklishDict, fold, greeklishToGreekQuery, hasLatin } from "./search";

// Compare structured fields, not display names or the rank of the first hit.
// Keep suffixes/ranges literal: 30, 30Α and 30-32 are three different searches.
const norm = normStreet;
const numberKey = (s: unknown) => norm(s).replace(/\s/g, "").replace(/–/g, "-");
const addressQuery = /^(.+?)\s+(\d{1,4}(?:\s*[-–]\s*\d{1,4})?(?:\s*[α-ωa-z])?)(?:\s*,\s*([^,]+))?$/i;
// Extra city/postal text (or the number first) is not safe to auto-select.
const numberToken = /(?:^|\s)\d{1,4}(?:[-–]\d{1,4})?[α-ωa-z]?(?=\s|,|$)/gi;
// Greek ordinals (28ης, 28η, 3ος, 21ου…) name a street or a date, not a house number.
const ordinalNumber = /^\d{1,4}(?:[-–]\d{1,4})?(?:ησ|οσ|ου|ων|εσ|οι|η|ο)$/;
const isOrdinal = (s: unknown) => ordinalNumber.test(numberKey(s));
// Only a leading ordinal before a street name is a name/date («28η Οκτωβρίου»), never a suffix house number («Σταδίου 30Η»).
const leadingOrdinal = (text: string) => {
  const m = /^(\S+)(?=\s+\S)/.exec(fold(text).trim());
  return !!m && isOrdinal(m[1]);
};
const addressOf = (text: string) => addressQuery.exec(text.trim());
export const numberedQuery = (text: string) =>
  !leadingOrdinal(text) && [...fold(text).matchAll(numberToken)].some(m => !isOrdinal(m[0])) && /[α-ωa-z]/i.test(fold(text));
// House-number suffixes compare by their written letter (30Α = 30A, 30Η = 30H), never by sound (30Ι ≠ 30Y).
const SUFFIX: Record<string, string> = { α: "a", β: "b", ε: "e", ζ: "z", η: "h", ι: "i", κ: "k", μ: "m", ν: "n", ο: "o", ρ: "p", τ: "t", υ: "y", χ: "x" };
const houseKey = (s: string) => s.replace(/([α-ω])$/, c => SUFFIX[c] ?? c);
const numberIn = (text: string) => {
  const folded = fold(text);
  for (const m of folded.matchAll(numberToken)) {
    if (!folded.slice(0, m.index).trim() && isOrdinal(m[0])) continue;
    return m[0].replace(/\s+/g, "");
  }
  return "";
};

const placeNames = (p: Record<string, unknown>) =>
  [p.city, p.district, p.locality].filter((x): x is string => typeof x === "string" && x.trim() !== "");

// Cadastre declaration candidates: pre-position the manual pin only, never route directly.
interface Declaration { count: number; candidates: Pt[] }
const declarationOf = (raw: unknown): Declaration | null => {
  if (!raw || typeof raw !== "object") return null;
  const d = raw as { source?: unknown; count?: unknown; candidates?: unknown };
  if (d.source !== "cadastre") return null;
  if (typeof d.count !== "number" || !Number.isInteger(d.count) || d.count < 1 || !Array.isArray(d.candidates)) return null;
  const candidates = d.candidates.flatMap((c): Pt[] => {
    if (!Array.isArray(c) || c.length !== 2 || !c.every(x => typeof x === "number" && Number.isFinite(x))) return [];
    const [lat, lon] = c as [number, number];
    return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? [[lat, lon]] : [];
  });
  return candidates.length ? { count: d.count, candidates } : null;
};
// One observation is the same only when both identity and coordinates agree.
const observationKey = (p: Place) =>
  [p.label, p.hint ?? "", p.kind ?? "", p.address ?? "", p.pts.map(pt => pt.join(",")).join(";")].join("|");
const combineCandidates = (lists: Place[][]): Place[] => {
  const seen = new Set<string>();
  return lists.flat().filter(p => {
    const key = observationKey(p);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

// Photon answers (GeoJSON, [lon, lat]): areas, streets and addresses, other places (poi). Left out: bus
// stops (the index has them, with their lines) and municipal boundaries (the area of the name comes too). A long street comes in pieces with the same name and area:
// the first one stands for all.
export function parsePhoton(body: unknown, query = "", city: CityId = PAGE_CITY): Place[] {
  const features = (body as { features?: unknown } | null)?.features;
  if (!Array.isArray(features)) return [];
  const seen = new Set<string>();
  const address = addressOf(query);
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
    const declaration = p.type === "street" ? declarationOf(p.declaration) : null;
    const hint = [...new Set([
      ...street, ...place,
    ].filter(x => x !== label))].join(", ");
    const places = placeNames(p);
    const streetMatch = address
      ? matchStreet(address[1], p.street, { number: address[2], locality: address[3], candidatePlaces: places, city })
      : null;
    const matched = !!address && !!streetMatch && p.type !== "street" && p.interpolated !== true && p.match?.interpolated !== true
      && houseKey(numberKey(p.housenumber)) === houseKey(numberKey(address[2]))
      && (!address[3] || places.some(x => sameLocality(city, x, address[3])));
    const key = [label, hint, ...(matched ? [lat, lon] : [])].join("|");
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ label, ...(hint ? { hint } : {}), pts: declaration ? declaration.candidates : [[lat, lon]], lines: [], kind,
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
// The self-hosted Tachyon proxy understands the opt-in Cadastre hint; public Photon does not need it.
const DECLARATION_HINTS = !GEOCODE_URL.includes("photon.komoot.io");
const geocoded = new Map<string, Place[]>();
export const clearGeocodeCache = () => geocoded.clear();

let greeklishDictLoad: Promise<Map<string, string>> | null = null;
const loadGreeklishDict = () =>
  (greeklishDictLoad ??= import("./accents.json").then(
    m => buildGreeklishDict(m.default as string[]),
    () => { greeklishDictLoad = null; return new Map<string, string>(); },
  ));
export async function geocode(query: string, signal?: AbortSignal, near?: Pt, city: CityId = PAGE_CITY): Promise<Place[]> {
  // About 1 km: the point is sent as it is cached, so one answer serves the points near it.
  // Without a point, bias to the city's centre (as the app does).
  const center = CITIES[city].center;
  const at = (near ?? [center[1], center[0]]).map(x => Number(x.toFixed(2)));
  const q = query.trim(), key = `${city}|${fold(q)}|${at}`;
  const hit = geocoded.get(key);
  if (hit) return hit;
  const ask = async (qq: string, addressLayer = false, matchQuery = q) => {
    const u = new URL(GEOCODE_URL);
    const params: Record<string, string> = { q: qq, bbox: GEOCODE_BOX[city], limit: "8" };
    if (addressLayer) {
      params.layer = "address";
      if (DECLARATION_HINTS) params.hint = "1";
    }
    // The page's city only.
    Object.entries(params).forEach(([k, v]) => u.searchParams.set(k, v));
    u.searchParams.set("lat", String(at[0]));
    u.searchParams.set("lon", String(at[1]));
    const r = await fetch(u, { signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const [west, south, east, north] = GEOCODE_BOX[city].split(",").map(Number);
    // Keep the city boundary even if an upstream geocoder ignores bbox.
    return parsePhoton(await r.json(), matchQuery, city).filter(p => p.pts.every(([lat, lon]) => lat >= south && lat <= north && lon >= west && lon <= east));
  };
  const address = addressOf(q);
  const numbered = !!address || numberedQuery(q);
  let found = await ask(q, numbered);
  if (!numbered && !found.length && hasLatin(q)) {
    const alt = greeklishToGreekQuery(q, await loadGreeklishDict());
    if (alt) found = await ask(alt, false, q);
  }
  if (numbered) {
    const matchesOf = (list: Place[]) => list.filter(p => p.address === "matched");
    const retry = address ? retryForQuery(address[1], address[2], address[3], city) : null;
    let matches = matchesOf(found);
    if (retry && (matches.length === 0 || retry.rule.retryAlways)) {
      // One targeted address-layer retry for an approved alias; combine before deciding.
      const alternate = await ask(retry.query, true, q);
      found = combineCandidates([found, alternate]);
      matches = matchesOf(found);
    }
    if (!found.length && hasLatin(q)) {
      const alt = greeklishToGreekQuery(q, await loadGreeklishDict());
      if (alt) {
        const alternate = await ask(alt, true, q);
        found = combineCandidates([found, alternate]);
        matches = matchesOf(found);
      }
    }
    if (!found.length) {
      // A miss in the address layer asks once more without a filter; keep that fallback preview-only.
      found = address
        ? await ask([address[1], address[3]].filter(Boolean).join(", "), false, "")
        : await ask(q, false, "");
    }
    const ambiguous = matches.length > 1;
    // Do this after bbox filtering. Never infer a number from the query or a street centroid.
    found = (matches.length ? matches : found).map((p): Place => {
      if (p.address && !ambiguous) return p;
      const num = address ? address[2].replace(/\s+/g, "") : numberIn(q);
      const warning = p.address ? "Έλεγξε το σημείο"
        : num ? `Δεν επιβεβαιώθηκε ο αριθμός ${num}`
        : "Δεν επιβεβαιώθηκε ο αριθμός";
      return { ...p, address: p.address ? "ambiguous" : "unconfirmed", ...(p.address ? {} : { requested: q }),
        hint: [warning, p.hint].filter(Boolean).join(" · ") };
    });
  }
  geocoded.set(key, found);
  return found;
}
