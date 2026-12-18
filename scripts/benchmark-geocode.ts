// Frozen 100-case public address benchmark for the web geocoder.
//
// Runs the production matcher and baseline c891223 on identical public queries and
// sanitized Tachyon responses. Replay mode makes no network requests.
//
//   npm run benchmark:geocode -- --replay
//   npm run benchmark:geocode -- --live --port 18789
//   npm run benchmark:geocode -- --record --port 18789
//
// Exit status is nonzero when the release gate fails.

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { normStreet, sameLocality, sameStreetName } from "../src/lib/addressRules";
import type { Place } from "../src/lib/geo";

type CityId = "athens" | "thessaloniki";
type Mode = "replay" | "live" | "record";
type Status = "exact" | "ambiguous" | "preview" | "miss" | "error";

interface Location {
  id: string;
  city: CityId;
  name: string;
  address: string;
  street: string;
  number: string;
  locality?: string;
  official: string | null;
  osm: string | null;
  wikidata: string | null;
  retrieved: string;
  coords: { lat: number; lon: number; source: string; method?: string } | null;
  coordsNote?: string;
}
interface Case {
  id: string;
  city: CityId;
  category: string;
  reserved: boolean;
  query: string;
  expect: "exact" | "not-exact";
  target?: string;
  control?: string;
  basis?: string[];
  rationale: string;
}
interface CasesFile {
  version: number;
  retrieved: string;
  cities: string[];
  categories: string[];
  provider: Record<string, unknown>;
  locations: Record<string, Location>;
  cases: Case[];
}
interface SanitizedFeature {
  type: "Feature";
  geometry: { type: "Point"; coordinates: [number, number] };
  properties: Record<string, unknown>;
}
interface SanitizedCollection {
  type: "FeatureCollection";
  features: SanitizedFeature[];
}
type ResponseFixture = Record<string, SanitizedCollection>;

interface RunResult {
  status: Status;
  places: Place[];
  error?: string;
  features: SanitizedFeature[];
  keys: string[];
}
interface CanonicalResult {
  ok: boolean;
  reason: string;
}
interface Evaluation {
  result: RunResult;
  canonical?: CanonicalResult;
  correctExact: boolean;
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CASES_PATH = join(ROOT, "tests/fixtures/geocode/cases.json");
const RESPONSES_PATH = join(ROOT, "tests/fixtures/geocode/responses.json");
const BASELINE_REF = "c891223";
const CITY_BBOX: Record<string, CityId> = {
  "23.35,37.65,24.15,38.25": "athens",
  "22.70,40.45,23.20,40.80": "thessaloniki",
};
const PARSER_PROPERTIES = [
  "name", "street", "housenumber", "city", "district", "locality",
  "osm_key", "osm_value", "type", "interpolated",
];
const EXPECTED_COUNTS = {
  total: 100, athens: 50, thessaloniki: 50, positives: 75, negatives: 25,
  ordinary: 40, alias: 15, title: 10, greeklish: 10, reserved: 20,
  locations: 52, coords: 35, official: 41,
};

function parseArgs(argv: string[]) {
  const modes: Mode[] = [];
  let port = 18789;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--replay" || arg === "--live" || arg === "--record") modes.push(arg.slice(2) as Mode);
    else if (arg === "--port") {
      port = Number(argv[++i]);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`invalid port: ${argv[i]}`);
    } else if (arg === "--help" || arg === "-h") {
      console.log("Usage: npm run benchmark:geocode -- --replay | --live --port 18789 | --record --port 18789");
      process.exit(0);
    } else throw new Error(`unknown argument: ${arg}`);
  }
  if (modes.length > 1) throw new Error(`choose one mode, got: ${modes.join(", ")}`);
  return { mode: modes[0] ?? "replay", port };
}

function sanitizeResponse(body: unknown): SanitizedCollection {
  if (!body || typeof body !== "object" || !Array.isArray((body as { features?: unknown }).features)) {
    throw new Error("provider response has no features array");
  }
  const features: SanitizedFeature[] = [];
  for (const raw of (body as { features: unknown[] }).features) {
    if (!raw || typeof raw !== "object") continue;
    const f = raw as { geometry?: { coordinates?: unknown }; properties?: Record<string, unknown> };
    const c = f.geometry?.coordinates;
    if (!Array.isArray(c) || c.length < 2) continue;
    const lon = Number(c[0]), lat = Number(c[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    const source = f.properties && typeof f.properties === "object" ? f.properties : {};
    const properties: Record<string, unknown> = {};
    for (const key of PARSER_PROPERTIES) if (source[key] !== undefined) properties[key] = source[key];
    const match = source.match;
    if (match && typeof match === "object" && typeof (match as { interpolated?: unknown }).interpolated === "boolean") {
      properties.match = { interpolated: (match as { interpolated: boolean }).interpolated };
    }
    features.push({ type: "Feature", geometry: { type: "Point", coordinates: [lon, lat] }, properties });
  }
  return { type: "FeatureCollection", features };
}

const isHttpUrl = (value: unknown) => {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
};

function validateFixture(fixture: CasesFile): string[] {
  const issues: string[] = [];
  const { cases, locations } = fixture;
  if (!Array.isArray(cases)) return ["cases.json has no cases array"];
  if (!locations || typeof locations !== "object") return ["cases.json has no locations object"];
  if (fixture.version !== 1) issues.push(`cases.json version: expected 1, got ${String(fixture.version)}`);
  if (!Array.isArray(fixture.cities) || !["athens", "thessaloniki"].every(city => fixture.cities.includes(city))) {
    issues.push("cases.json cities missing athens/thessaloniki");
  }
  if (!Array.isArray(fixture.categories)
    || !["ordinary", "title", "alias", "greeklish", "negative"].every(category => fixture.categories.includes(category))) {
    issues.push("cases.json categories missing required values");
  }
  if (!fixture.retrieved) issues.push("cases.json missing retrieval date");
  if (!fixture.provider || typeof fixture.provider !== "object") issues.push("cases.json missing provider object");
  else {
    for (const key of ["name", "version", "index"]) {
      if (typeof fixture.provider[key] !== "string" || !fixture.provider[key].trim()) {
        issues.push(`cases.json missing provider.${key}`);
      }
    }
    for (const key of ["binarySha256", "indexSha256"]) {
      if (typeof fixture.provider[key] !== "string" || !/^[0-9a-f]{64}$/.test(fixture.provider[key])) {
        issues.push(`cases.json malformed provider.${key}`);
      }
    }
  }
  const count = (pred: (c: Case) => boolean) => cases.filter(pred).length;
  const actual = {
    total: cases.length,
    athens: count(c => c.city === "athens"),
    thessaloniki: count(c => c.city === "thessaloniki"),
    positives: count(c => c.expect === "exact"),
    negatives: count(c => c.expect === "not-exact"),
    ordinary: count(c => c.category === "ordinary"),
    alias: count(c => c.category === "alias"),
    title: count(c => c.category === "title"),
    greeklish: count(c => c.category === "greeklish"),
    reserved: count(c => c.reserved === true),
    locations: Object.keys(locations).length,
    coords: Object.values(locations).filter(l => l?.coords).length,
    official: Object.values(locations).filter(l => l?.official).length,
  };
  for (const [key, expected] of Object.entries(EXPECTED_COUNTS)) {
    const got = actual[key as keyof typeof actual];
    if (got !== expected) issues.push(`fixture count ${key}: expected ${expected}, got ${got}`);
  }
  const ids = new Set<string>();
  for (const c of cases) {
    if (!c || typeof c.id !== "string") { issues.push("case without id"); continue; }
    if (ids.has(c.id)) issues.push(`duplicate case id: ${c.id}`);
    ids.add(c.id);
    if (!["athens", "thessaloniki"].includes(c.city)) issues.push(`${c.id}: unknown city ${c.city}`);
    if (typeof c.query !== "string" || !c.query.trim()) issues.push(`${c.id}: empty query`);
    if (typeof c.rationale !== "string" || !c.rationale.trim()) issues.push(`${c.id}: missing rationale`);
    if (c.expect === "exact") {
      if (!c.target) issues.push(`${c.id}: positive case without target`);
      else {
        const loc = locations[c.target];
        if (!loc) issues.push(`${c.id}: missing target location ${c.target}`);
        else if (loc.city !== c.city) issues.push(`${c.id}: target ${c.target} city ${loc.city} != ${c.city}`);
      }
    } else if (c.expect === "not-exact") {
      if (!c.control) issues.push(`${c.id}: negative case without control kind`);
      if (!Array.isArray(c.basis)) issues.push(`${c.id}: negative case without basis array`);
      else for (const id of c.basis) if (!locations[id]) issues.push(`${c.id}: unknown basis location ${id}`);
    } else issues.push(`${c.id}: unknown expect value`);
  }
  const targets = new Set(cases.filter(c => c.expect === "exact").map(c => c.target));
  if (targets.size !== EXPECTED_COUNTS.locations) issues.push(`unique positive targets: expected ${EXPECTED_COUNTS.locations}, got ${targets.size}`);
  for (const [id, loc] of Object.entries(locations)) {
    if (!loc || loc.id !== id) issues.push(`location ${id}: id mismatch`);
    if (!loc?.name?.trim()) issues.push(`location ${id}: missing name`);
    if (!loc?.street?.trim()) issues.push(`location ${id}: missing street`);
    if (!loc?.number?.trim()) issues.push(`location ${id}: missing number`);
    if (!loc?.locality?.trim()) issues.push(`location ${id}: missing locality`);
    if (!loc?.retrieved) issues.push(`location ${id}: missing retrieval date`);
    for (const field of ["official", "osm", "wikidata"] as const) {
      const value = loc?.[field];
      if (value != null && !isHttpUrl(value)) issues.push(`location ${id}: invalid ${field} URL`);
    }
    if (![loc?.official, loc?.osm, loc?.wikidata].some(isHttpUrl)) issues.push(`location ${id}: no evidence URL`);
    if (loc?.coords) {
      if (!Number.isFinite(loc.coords.lat) || !Number.isFinite(loc.coords.lon)
        || Math.abs(loc.coords.lat) > 90 || Math.abs(loc.coords.lon) > 180) issues.push(`location ${id}: invalid coords`);
      if (!loc.coords.source) issues.push(`location ${id}: coords without source`);
    } else if (!loc?.coordsNote?.trim()) {
      issues.push(`location ${id}: missing coords without coordsNote`);
    }
    if (!targets.has(id)) issues.push(`location ${id}: not referenced by a positive case`);
  }
  return issues;
}

function classify(places: Place[]): Status {
  if (places.some(p => p.address === "matched")) return "exact";
  if (places.some(p => p.address === "ambiguous")) return "ambiguous";
  return places.length ? "preview" : "miss";
}

function labelOf(f: SanitizedFeature): string {
  const p = f.properties;
  if (typeof p.name === "string" && p.name) return p.name;
  return [p.street, p.housenumber].filter(x => typeof x === "string" && x).join(" ");
}

function featureCheck(f: SanitizedFeature, loc: Location): CanonicalResult {
  const p = f.properties;
  const street = typeof p.street === "string" ? p.street : "";
  const number = typeof p.housenumber === "string" ? p.housenumber : "";
  const places = [p.city, p.district, p.locality].filter((x): x is string => typeof x === "string" && !!x);
  const streetOk = sameStreetName(street, loc.street);
  const numberOk = normStreet(number).replace(/\s+/g, "") === normStreet(loc.number).replace(/\s+/g, "");
  const expectedLoc = loc.locality ?? "";
  const localityOk = places.some(place => sameLocality(loc.city, place, expectedLoc));
  const ok = streetOk && numberOk && localityOk;
  return {
    ok,
    reason: ok ? "ok"
      : `street ${streetOk ? "ok" : `expected "${loc.street}" got "${street}"`}; number ${numberOk ? "ok" : `expected "${loc.number}" got "${number}"`}; locality ${localityOk ? "ok" : `expected "${expectedLoc}" got [${places.join(", ")}]`}`,
  };
}

function canonicalForPlace(place: Place, features: SanitizedFeature[], loc: Location): CanonicalResult {
  const pt = place.pts?.[0];
  if (!pt) return { ok: false, reason: "matched place has no coordinates" };
  const [lat, lon] = pt;
  const atPoint = features.filter(f => {
    const [flon, flat] = f.geometry.coordinates;
    return Math.abs(flat - lat) < 1e-5 && Math.abs(flon - lon) < 1e-5;
  });
  const candidates = atPoint.filter(f => labelOf(f) === place.label);
  if (!candidates.length) return { ok: false, reason: `no provider feature with label "${place.label}" at matched coordinates ${lat},${lon}` };
  let lastReason = "";
  for (const f of candidates) {
    const check = featureCheck(f, loc);
    if (check.ok) return check;
    lastReason = check.reason;
  }
  return { ok: false, reason: lastReason };
}

function evidenceOf(loc: Location): string {
  return [
    loc.official ? `official=${loc.official}` : null,
    loc.osm ? `osm=${loc.osm}` : null,
    loc.wikidata ? `wikidata=${loc.wikidata}` : null,
  ].filter(Boolean).join(" ") || "no evidence URL";
}

function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r, dLon = (lon2 - lon1) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function distanceStats(values: number[]) {
  if (!values.length) return { n: 0, median: NaN, p95: NaN, within30: 0, pct30: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const p95 = sorted[Math.max(0, Math.ceil(0.95 * sorted.length) - 1)];
  const within30 = sorted.filter(d => d <= 30).length;
  return { n: sorted.length, median, p95, within30, pct30: 100 * within30 / sorted.length };
}

async function runGeocode(fn: () => Promise<Place[]>, env: { active: { keys: string[]; features: SanitizedFeature[] } | null }): Promise<RunResult> {
  const active = { keys: [] as string[], features: [] as SanitizedFeature[] };
  env.active = active;
  try {
    const places = await fn();
    return { status: classify(places), places, features: active.features, keys: active.keys };
  } catch (e) {
    return { status: "error", places: [], error: e instanceof Error ? e.message : String(e), features: active.features, keys: active.keys };
  } finally {
    env.active = null;
  }
}

async function main() {
  const started = Date.now();
  const args = parseArgs(process.argv.slice(2));
  const mode = args.mode;
  const fixture = JSON.parse(readFileSync(CASES_PATH, "utf8")) as CasesFile;
  const dataIssues = validateFixture(fixture);

  let responses: ResponseFixture | null = null;
  if (mode === "replay") {
    if (!existsSync(RESPONSES_PATH)) {
      dataIssues.push(`missing replay fixture: ${RESPONSES_PATH}`);
      responses = {};
    } else {
      try {
        const parsed = JSON.parse(readFileSync(RESPONSES_PATH, "utf8")) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not a JSON object");
        responses = parsed as ResponseFixture;
      } catch (e) {
        dataIssues.push(`invalid replay fixture: ${e instanceof Error ? e.message : String(e)}`);
        responses = {};
      }
    }
  }

  // Load the candidate matcher while location is still unset (Athens PAGE_CITY; city is explicit).
  (globalThis as { location?: unknown }).location = undefined;
  const candidateMod = await import(pathToFileURL(join(ROOT, "src/lib/geocode.ts")).href);
  if (typeof candidateMod.geocode !== "function" || typeof candidateMod.clearGeocodeCache !== "function") {
    throw new Error("candidate geocode failed to load");
  }

  // Load baseline c891223 in a temp copy per city, with location set before dynamic import.
  // Append only a cache-clear helper; the baseline matching code is unchanged.
  const baselineSource = execFileSync("git", ["-C", ROOT, "show", `${BASELINE_REF}:src/lib/geocode.ts`], { encoding: "utf8" });
  const baselineTemp = mkdtempSync(join(tmpdir(), "staseis-geocode-baseline-"));
  const baseline: Partial<Record<CityId, { geocode: (q: string) => Promise<Place[]>; clear: () => void }>> = {};
  try {
    for (const city of ["athens", "thessaloniki"] as CityId[]) {
      const lib = join(baselineTemp, city, "src", "lib");
      cpSync(join(ROOT, "src/lib"), lib, { recursive: true });
      writeFileSync(join(lib, "geocode.ts"), `${baselineSource}\nexport const clearGeocodeCache = () => geocoded.clear();\n`, "utf8");
      (globalThis as { location?: unknown }).location = new URL(`http://bench.local/${city}/`);
      const mod = await import(pathToFileURL(join(lib, "geocode.ts")).href);
      if (typeof mod.geocode !== "function" || typeof mod.clearGeocodeCache !== "function") {
        throw new Error(`baseline geocode failed to load for ${city}`);
      }
      baseline[city] = { geocode: (q: string) => mod.geocode(q), clear: () => mod.clearGeocodeCache() };
    }

    const recorded: ResponseFixture = {};
    const responseCache = new Map<string, SanitizedCollection>();
    const env: { active: { keys: string[]; features: SanitizedFeature[] } | null } = { active: null };
    let liveFailures = 0;
    const realFetch = globalThis.fetch;

    (globalThis as { fetch: typeof fetch }).fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const keys = [...url.searchParams.keys()].sort().join(",");
      if (keys !== "bbox,layer,limit,q" && keys !== "bbox,limit,q") {
        throw new Error(`unexpected geocode request parameters: ${keys}`);
      }
      if (url.searchParams.has("lat") || url.searchParams.has("lon")) throw new Error("benchmark requests must not include proximity");
      const q = url.searchParams.get("q");
      const bbox = url.searchParams.get("bbox") ?? "";
      const layer = url.searchParams.get("layer");
      const limit = url.searchParams.get("limit");
      const city = CITY_BBOX[bbox];
      if (q === null || !city || limit !== "8" || (layer !== null && layer !== "address")) {
        throw new Error(`unexpected geocode request: ${url.search}`);
      }
      const key = `${city}|${q}|${layer ?? ""}`;
      let body: SanitizedCollection;
      if (mode === "replay") {
        if (!responses || !Object.hasOwn(responses, key)) throw new Error(`missing fixture response: ${key}`);
        body = responses[key];
      } else {
        const cached = responseCache.get(key);
        if (cached) {
          body = cached;
        } else {
          const local = new URL(`http://127.0.0.1:${args.port}/api`);
          local.searchParams.set("q", q);
          local.searchParams.set("bbox", bbox);
          local.searchParams.set("limit", limit);
          if (layer) local.searchParams.set("layer", layer);
          try {
            const r = await realFetch(local, { signal: init?.signal, redirect: "error" });
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            body = sanitizeResponse(await r.json());
          } catch (e) {
            liveFailures++;
            throw new Error(`Tachyon request failed for ${key}: ${e instanceof Error ? e.message : String(e)}`);
          }
          responseCache.set(key, body);
          if (mode === "record") recorded[key] = body;
        }
      }
      if (env.active) {
        env.active.keys.push(key);
        env.active.features.push(...body.features);
      }
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;

    const candidateEvals: Evaluation[] = [];
    const baselineEvals: Evaluation[] = [];
    for (const c of fixture.cases) {
      const target = c.target ? fixture.locations[c.target] : undefined;
      // Clear the geocoder cache before each case so accentless/uppercase inputs
      // still reach the provider and are verified against their own response.
      candidateMod.clearGeocodeCache();
      const candResult = await runGeocode(
        () => candidateMod.geocode(c.query, undefined, undefined, c.city) as Promise<Place[]>, env);
      const candCanonical = candResult.status === "exact" && target
        ? canonicalForTarget(candResult.places, candResult.features, target)
        : undefined;
      const candCorrect = candResult.status === "exact" && !!candCanonical?.ok && !!(c.target);
      candidateEvals.push({ result: candResult, canonical: candCanonical, correctExact: candCorrect });

      baseline[c.city]!.clear();
      const baseResult = await runGeocode(() => baseline[c.city]!.geocode(c.query), env);
      const baseCanonical = baseResult.status === "exact" && target
        ? canonicalForTarget(baseResult.places, baseResult.features, target)
        : undefined;
      const baseCorrect = baseResult.status === "exact" && !!baseCanonical?.ok && !!(c.target);
      baselineEvals.push({ result: baseResult, canonical: baseCanonical, correctExact: baseCorrect });
    }

    if (mode === "record") {
      const complete = dataIssues.length === 0 && liveFailures === 0
        && candidateEvals.length === fixture.cases.length && baselineEvals.length === fixture.cases.length
        && !candidateEvals.some(e => e.result.status === "error")
        && !baselineEvals.some(e => e.result.status === "error");
      if (complete) {
        const sorted = Object.fromEntries(Object.keys(recorded).sort().map(k => [k, recorded[k]]));
        writeFileSync(RESPONSES_PATH, JSON.stringify(sorted, null, 2) + "\n", "utf8");
        console.log(`Recorded ${Object.keys(sorted).length} sanitized responses -> tests/fixtures/geocode/responses.json`);
      } else {
        console.error("Not recording responses: fixture validation or execution did not complete cleanly");
      }
    }
    // Metrics.
    const positive = fixture.cases.filter(c => c.expect === "exact");
    const negative = fixture.cases.filter(c => c.expect === "not-exact");
    const reserved = fixture.cases.filter(c => c.reserved);
    const statusCounts = (evals: Evaluation[], subset: Case[]) => {
      const counts: Record<Status, number> = { exact: 0, ambiguous: 0, preview: 0, miss: 0, error: 0 };
      for (const c of subset) counts[evals[fixture.cases.indexOf(c)].result.status]++;
      return counts;
    };
    const candPositiveStatuses = statusCounts(candidateEvals, positive);
    const candCorrect = candidateEvals.filter((e, i) => fixture.cases[i].expect === "exact" && e.correctExact);
    const baseCorrect = baselineEvals.filter((e, i) => fixture.cases[i].expect === "exact" && e.correctExact);
    const candFalseExact = candidateEvals.filter((e, i) =>
      (fixture.cases[i].expect === "exact" ? (e.result.status === "exact" && !e.correctExact) : e.result.status === "exact"));
    const baseFalseExact = baselineEvals.filter((e, i) =>
      (fixture.cases[i].expect === "exact" ? (e.result.status === "exact" && !e.correctExact) : e.result.status === "exact"));
    const negativeOutcomes = { ambiguous: 0, preview: 0, miss: 0, exact: 0, error: 0 };
    const baselineNegativeOutcomes = { ambiguous: 0, preview: 0, miss: 0, exact: 0, error: 0 };
    fixture.cases.forEach((c, i) => {
      if (c.expect === "not-exact") {
        const cs = candidateEvals[i].result.status;
        const bs = baselineEvals[i].result.status;
        if (cs === "exact") negativeOutcomes.exact++; else if (cs === "error") negativeOutcomes.error++; else negativeOutcomes[cs]++;
        if (bs === "exact") baselineNegativeOutcomes.exact++; else if (bs === "error") baselineNegativeOutcomes.error++; else baselineNegativeOutcomes[bs]++;
      }
    });
    const uniqueTargets = [...new Set(positive.map(c => c.target!))];
    // A location counts as resolved when any positive query for it is exact and canonical-correct.
    const targetResolved = (evals: Evaluation[], id: string) =>
      fixture.cases.some((c, i) => c.expect === "exact" && c.target === id && evals[i].correctExact);
    const uniqueResolved = uniqueTargets.filter(id => targetResolved(candidateEvals, id));
    const baseUniqueResolved = uniqueTargets.filter(id => targetResolved(baselineEvals, id));
    const missingCoordLocations = uniqueTargets.filter(id => !fixture.locations[id]?.coords);
    const distinctTargets = new Set(positive.map(c => c.target!)).size;
    const queryDistances: number[] = [];
    const locationDistances = new Map<string, number>();
    fixture.cases.forEach((c, i) => {
      if (c.expect !== "exact" || !candidateEvals[i].correctExact) return;
      const loc = fixture.locations[c.target!];
      if (!loc?.coords) return;
      const matched = candidateEvals[i].result.places.find(p => p.address === "matched");
      const pt = matched?.pts?.[0];
      if (!pt) return;
      const d = haversineM(loc.coords.lat, loc.coords.lon, pt[0], pt[1]);
      queryDistances.push(d);
      if (!locationDistances.has(c.target!)) locationDistances.set(c.target!, d);
    });
    const locStats = distanceStats([...locationDistances.values()]);
    const queryStats = distanceStats(queryDistances);

    const gate: { kind: string; id?: string; message: string }[] = [];
    for (const issue of dataIssues) gate.push({ kind: "missing-data", message: issue });
    fixture.cases.forEach((c, i) => {
      const cand = candidateEvals[i];
      const base = baselineEvals[i];
      if (cand.result.status === "error") {
        gate.push({ kind: "execution-error", id: c.id, message: `candidate failed: ${cand.result.error}` });
      }
      if (base.result.status === "error") {
        gate.push({ kind: "execution-error", id: c.id, message: `baseline failed: ${base.result.error}` });
      }
      if (c.expect === "exact") {
        if (cand.result.status !== "exact") {
          gate.push({ kind: "positive-not-exact", id: c.id, message: `expected exact, got ${cand.result.status}` });
        } else if (!cand.correctExact) {
          gate.push({ kind: "positive-wrong-destination", id: c.id, message: `exact result is not the target: ${cand.canonical?.reason ?? "canonical check failed"}` });
        }
        if (base.correctExact && !cand.correctExact) {
          gate.push({ kind: "baseline-regression", id: c.id, message: `baseline ${BASELINE_REF} was exact-correct; candidate is not` });
        }
      } else if (cand.result.status === "exact") {
        gate.push({ kind: "negative-false-exact", id: c.id, message: `negative control became an automatic exact destination` });
      }
    });
    if (candCorrect.length <= baseCorrect.length) {
      gate.push({ kind: "coverage-not-improved", message: `candidate correct exact ${candCorrect.length} <= baseline ${baseCorrect.length}` });
    }

    // Print report.
    const lines: string[] = [];
    const pct = (n: number, d: number) => d ? `${(100 * n / d).toFixed(1)}%` : "n/a";
    lines.push(`Staseis address geocode benchmark (${mode})`);
    lines.push(`Provider: Tachyon ${String(fixture.provider.version ?? "?")} · binary sha256 ${String(fixture.provider.binarySha256 ?? "?")}`);
    lines.push(`Index: ${String(fixture.provider.index ?? "?")} · sha256 ${String(fixture.provider.indexSha256 ?? "?")}`);
    lines.push(`Baseline: ${BASELINE_REF} · fixture retrieved ${fixture.retrieved}`);
    lines.push(`Cases: ${fixture.cases.length} (Athens ${actualCityCount(fixture, "athens")}, Thessaloniki ${actualCityCount(fixture, "thessaloniki")}); positives ${positive.length}; negatives ${negative.length}; unique positive locations ${distinctTargets}; reserved ${reserved.length}`);
    lines.push("");
    lines.push("Candidate (working tree):");
    lines.push(`  Correct exact: ${candCorrect.length}/${positive.length} (${pct(candCorrect.length, positive.length)})`);
    lines.push(`  False exact: ${candFalseExact.length}/${fixture.cases.length}`);
    lines.push(`  Positives: exact ${candPositiveStatuses.exact}, ambiguous ${candPositiveStatuses.ambiguous}, preview ${candPositiveStatuses.preview}, miss ${candPositiveStatuses.miss}, error ${candPositiveStatuses.error}`);
    lines.push(`  Negatives: ambiguous ${negativeOutcomes.ambiguous}, preview ${negativeOutcomes.preview}, miss ${negativeOutcomes.miss}, exact ${negativeOutcomes.exact}, error ${negativeOutcomes.error}`);
    lines.push(`  Unique locations resolved exact: ${uniqueResolved.length}/${uniqueTargets.length}; reserved positives: ${reserved.filter(c => c.expect === "exact" && candidateEvals[fixture.cases.indexOf(c)].correctExact).length}/${reserved.filter(c => c.expect === "exact").length}; reserved negative false exact: ${reserved.filter(c => c.expect !== "exact" && candidateEvals[fixture.cases.indexOf(c)].result.status === "exact").length}/${reserved.filter(c => c.expect !== "exact").length}`);
    lines.push(`  Pinpoint distance vs independent coordinates (unique locations, n=${locStats.n}): median ${locStats.median.toFixed(1)} m, P95 ${locStats.p95.toFixed(1)} m, <=30 m ${locStats.within30}/${locStats.n} (${locStats.pct30.toFixed(1)}%)`);
    lines.push(`  Positive queries with independent coordinates: ${queryDistances.length}/${positive.length} (distance median ${queryStats.median.toFixed(1)} m, P95 ${queryStats.p95.toFixed(1)} m, <=30 m ${queryStats.within30}/${queryStats.n} ${queryStats.pct30.toFixed(1)}%)`);
    lines.push(`  Missing independent coordinates: ${missingCoordLocations.length}/${uniqueTargets.length} unique locations (${missingCoordLocations.join(", ")})`);
    lines.push("");
    lines.push(`Baseline ${BASELINE_REF}:`);
    lines.push(`  Correct exact: ${baseCorrect.length}/${positive.length} (${pct(baseCorrect.length, positive.length)})`);
    lines.push(`  False exact: ${baseFalseExact.length}/${fixture.cases.length}`);
    lines.push(`  Negatives: ambiguous ${baselineNegativeOutcomes.ambiguous}, preview ${baselineNegativeOutcomes.preview}, miss ${baselineNegativeOutcomes.miss}, exact ${baselineNegativeOutcomes.exact}, error ${baselineNegativeOutcomes.error}`);
    lines.push(`  Unique locations resolved exact: ${baseUniqueResolved.length}/${uniqueTargets.length}`);
    lines.push(`  Reserved positives: ${reserved.filter(c => c.expect === "exact" && baselineEvals[fixture.cases.indexOf(c)].correctExact).length}/${reserved.filter(c => c.expect === "exact").length}; reserved negative false exact: ${reserved.filter(c => c.expect !== "exact" && baselineEvals[fixture.cases.indexOf(c)].result.status === "exact").length}/${reserved.filter(c => c.expect !== "exact").length}`);
    lines.push("");
    lines.push("Baseline differences (candidate vs baseline):");
    const diffs: string[] = [];
    fixture.cases.forEach((c, i) => {
      const cand = candidateEvals[i];
      const base = baselineEvals[i];
      const describe = (e: Evaluation) => {
        if (e.result.status === "error") return `error(${e.result.error})`;
        if (e.result.status === "exact") {
          if (c.expect === "exact") return e.correctExact ? "exact-correct" : `exact-wrong(${e.canonical?.reason ?? "?"})`;
          return "FALSE-EXACT";
        }
        return e.result.status;
      };
      const cb = describe(base), cc = describe(cand);
      if (cb !== cc || cand.result.status !== base.result.status) {
        diffs.push(`  ${c.id} ${c.city} [${c.category}] ${JSON.stringify(c.query)}: baseline ${cb} -> candidate ${cc}`);
      } else if (c.expect === "exact" && cb === "exact-correct") {
        const bpt = base.result.places.find(p => p.address === "matched")?.pts?.[0];
        const cpt = cand.result.places.find(p => p.address === "matched")?.pts?.[0];
        if (bpt && cpt && (Math.abs(bpt[0] - cpt[0]) > 1e-6 || Math.abs(bpt[1] - cpt[1]) > 1e-6)) {
          diffs.push(`  ${c.id} ${c.city} [${c.category}] ${JSON.stringify(c.query)}: both exact-correct, point changed ${bpt.join(",")} -> ${cpt.join(",")}`);
        }
      }
    });
    const improved = fixture.cases.filter((c, i) => c.expect === "exact" && candidateEvals[i].correctExact && !baselineEvals[i].correctExact).map(c => c.id);
    const lost = fixture.cases.filter((c, i) => c.expect === "exact" && !candidateEvals[i].correctExact && baselineEvals[i].correctExact).map(c => c.id);
    lines.push(`  Correct exact change: ${candCorrect.length - baseCorrect.length >= 0 ? "+" : ""}${candCorrect.length - baseCorrect.length}; improved positive IDs: ${improved.length ? improved.join(", ") : "none"}; lost positive IDs: ${lost.length ? lost.join(", ") : "none"}`);
    lines.push(...(diffs.length ? diffs : ["  none"]));
    lines.push("");
    if (gate.length) {
      lines.push(`Gate: FAIL (${gate.length} finding${gate.length === 1 ? "" : "s"})`);
      for (const issue of gate) {
        const idx = issue.id ? fixture.cases.findIndex(c => c.id === issue.id) : -1;
        const c = idx >= 0 ? fixture.cases[idx] : undefined;
        const ev = idx >= 0 ? candidateEvals[idx] : undefined;
        let expectedText = issue.kind;
        let actualText = "";
        let evidenceText = "";
        if (c && ev) {
          if (c.expect === "exact") {
            const loc = fixture.locations[c.target!];
            expectedText = `expected exact ${loc?.street} ${loc?.number}, ${loc?.locality} (${loc?.name})`;
            evidenceText = loc ? evidenceOf(loc) : "";
          } else {
            expectedText = `expected not-exact (${c.control})`;
            evidenceText = (c.basis ?? []).map(id => {
              const loc = fixture.locations[id];
              return loc ? `${id}: ${evidenceOf(loc)}` : id;
            }).join("; ") || "control derived from duplicate/sibling public map results; no single target";
          }
          const places = ev.result.places.slice(0, 4).map(p => `${p.address ?? "preview"} "${p.label}"${p.hint ? ` (${p.hint})` : ""} @${p.pts[0]?.join(",") ?? "?"}`);
          actualText = `actual ${ev.result.status}${ev.canonical && !ev.canonical.ok ? ` [${ev.canonical.reason}]` : ""}: ${places.length ? places.join("; ") : ev.result.error ?? "(no places)"}`;
          if (c.rationale) actualText += `; rationale: ${c.rationale}`;
        }
        lines.push(`  FAIL ${issue.id ? `[${issue.id}] ` : ""}${issue.kind}: ${issue.message}`);
        if (c) {
          lines.push(`    ${c.city}/${c.category} query=${JSON.stringify(c.query)}`);
          lines.push(`    ${expectedText}`);
          lines.push(`    ${actualText}`);
          lines.push(`    evidence: ${evidenceText}`);
        }
      }
    } else {
      lines.push("Gate: PASS (0 findings)");
    }
    lines.push(`Elapsed: ${Date.now() - started} ms`);
    console.log(lines.join("\n"));
    process.exitCode = gate.length ? 1 : 0;
  } finally {
    rmSync(baselineTemp, { recursive: true, force: true });
  }
}

function canonicalForTarget(places: Place[], features: SanitizedFeature[], loc: Location): CanonicalResult {
  const exact = places.filter(p => p.address === "matched");
  if (exact.length !== 1) return { ok: false, reason: `expected one matched place, got ${exact.length}` };
  return canonicalForPlace(exact[0], features, loc);
}

function actualCityCount(fixture: CasesFile, city: CityId): number {
  return fixture.cases.filter(c => c.city === city).length;
}

main().catch(e => {
  console.error(`benchmark error: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
});
