// Network access. With VITE_MOCK=1 every call is answered by mock.ts (left out of prod builds).

import { API_BASE, STATIC_BASE } from "./config";
import { isWarmingBody } from "./held";
import type { FetchResult } from "./poller";
import { SwrCache } from "./swr";
import { scheduleUrl } from "./timetable";
import { railVehiclesUrl, suburbanVehiclesUrl } from "./trains";
import { loadTiles, tileKey, tileOf, tileUrlPath, type CityTiles, type Tile } from "./tiles";
import type { CityLive, LineStatic, LinesIndex, Status } from "./types";

// No cache-busting: all users should share the Cloudflare / browser cache.
export async function getJSON(url: string, signal?: AbortSignal, cache?: RequestCache): Promise<FetchResult> {
  try {
    const r = await fetch(url, cache ? { signal, cache } : { signal });
    let body: unknown = null;
    try { body = await r.json(); } catch { /* Cloudflare error pages are HTML; keep the status */ }
    // Server time, if the API exposes it (Access-Control-Expose-Headers: Date).
    const date = Date.parse(r.headers.get("Date") ?? "");
    return Number.isFinite(date) ? { status: r.status, body, date } : { status: r.status, body };
  } catch {
    return { status: 0, body: null };
  }
}

export const lineUrl = (line: string) => `${API_BASE}/v1/lines/${encodeURIComponent(line)}`;
export const lineStaticUrl = (line: string) => `${STATIC_BASE}/lines/${encodeURIComponent(line)}.json`;

export async function fetchLine(line: string, signal: AbortSignal): Promise<FetchResult> {
  if (import.meta.env.VITE_MOCK === "1") return (await import("./mock")).mockLine(line);
  return getJSON(lineUrl(line), signal);
}

export const tileUrl = (t: Tile) => `${API_BASE}${tileUrlPath(t)}`;

export async function fetchTile(t: Tile, signal?: AbortSignal): Promise<FetchResult> {
  if (import.meta.env.VITE_MOCK === "1") {
    const r = await (await import("./mock")).mockCity();   // the mock city, cut into the tile
    const b = r.body as CityLive;
    return { ...r, body: { ...b, vehicles: b.vehicles.filter(v => tileKey(tileOf(v.lat, v.lon, t.z)) === tileKey(t)) } };
  }
  return getJSON(tileUrl(t), signal);
}

// The city layer: the tiles of the current view (tiles.ts), refreshed all together.
export const fetchCity = (tiles: CityTiles) => (_: string, signal: AbortSignal) =>
  loadTiles(tiles, tiles.tiles, fetchTile, signal);

export async function fetchStatus(): Promise<Status | null> {
  if (import.meta.env.VITE_MOCK === "1") return (await import("./mock")).mockStatus();
  const r = await getJSON(`${API_BASE}/v1/status`, AbortSignal.timeout(15_000));   // under the 60 s between calls
  return r.status === 200 && r.body && typeof r.body === "object" ? (r.body as Status) : null;
}

// Static files change only with a new GTFS: the state keeps them and revalidates them on a version change
// (status gtfs_version), while a stale cached copy stays as the offline fallback. Per-line route files are
// LRU-bounded so browsing many lines does not retain every static file for the whole session.
interface StaticEntry<T> { p: Promise<T>; stale: boolean }
const memo = new Map<string, StaticEntry<unknown>>();
const lineMemo = new Map<string, StaticEntry<unknown>>();
function cached<T>(cache: Map<string, StaticEntry<unknown>>, key: string, load: () => Promise<T>, fresh: boolean, cap = Infinity, touch = false): Promise<T> {
  const prev = cache.get(key) as StaticEntry<T> | undefined;
  if (prev && !fresh && !prev.stale) {
    if (touch) {   // newest last: the first key is the oldest
      cache.delete(key);
      cache.set(key, prev);
    }
    return prev.p;
  }
  const entry: StaticEntry<T> = { p: load(), stale: false };
  if (prev) cache.delete(key);
  cache.set(key, entry);
  entry.p.catch(() => {
    if (cache.get(key) !== entry) return;
    if (prev) {
      cache.delete(key);
      cache.set(key, { p: prev.p, stale: true });
    } else cache.delete(key);
  });
  while (cache.size > cap) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined || oldest === key) break;
    cache.delete(oldest);
  }
  // A stale entry asked again offline keeps answering with its old copy and stays stale for a retry.
  return prev && !fresh ? entry.p.catch(() => prev.p) : entry.p;
}
const once = <T>(key: string, load: () => Promise<T>, fresh = false) => cached(memo, key, load, fresh);
const onceLine = <T>(key: string, load: () => Promise<T>, cap: number, fresh = false) => cached(lineMemo, key, load, fresh, cap, true);

// Called when a new GTFS goes live: the loaded line files are revalidated on their next read, keeping the
// old copy offline.
export function invalidateLineStatics(): void {
  for (const e of lineMemo.values()) e.stale = true;
}

const isObj = (b: unknown): b is Record<string, unknown> => !!b && typeof b === "object" && !Array.isArray(b);

// A 200 with JSON of another shape (a proxy's error page, a captive portal) is a failure, not data.
async function staticJSON<T>(url: string, ok: (b: Record<string, unknown>) => boolean, fresh = false): Promise<T> {
  // A timeout: a stalled request would stay memoized (once), and every later load would wait on it.
  const r = await getJSON(url, AbortSignal.timeout(20_000), fresh ? "no-cache" : undefined);
  // status: a 404 means the file does not exist (an unknown line); 0 means offline.
  if (r.status !== 200 || !isObj(r.body)) throw Object.assign(new Error(`HTTP ${r.status}: ${url}`), { status: r.status });
  if (!ok(r.body)) throw new Error(`Unexpected shape: ${url}`);
  return r.body as T;
}

export const fetchLines = (fresh = false) =>
  once("lines", async (): Promise<LinesIndex> =>
    import.meta.env.VITE_MOCK === "1" ? (await import("./mock")).mockLines() : staticJSON(`${STATIC_BASE}/lines.json`, b => Array.isArray(b.lines) && b.lines.length > 0, fresh), fresh);

export const fetchLineStatic = (line: string, fresh = false) =>
  onceLine("line:" + line, async (): Promise<LineStatic> =>
    import.meta.env.VITE_MOCK === "1" ? (await import("./mock")).mockLineStatic(line) : staticJSON(lineStaticUrl(line), b => isObj(b.variants) && isObj(b.stops), fresh), 48, fresh);

// The cards' data goes through one cache: a card opened again shows the last answer at once (peek)
// and asks again only past the server's cache time.
export const railCache = new SwrCache(() => Date.now());
const railGet = (url: string, ttl: number, mock: () => Promise<FetchResult>) =>
  railCache.get(url, ttl, () => (import.meta.env.VITE_MOCK === "1" ? mock() : getJSON(url, AbortSignal.timeout(10_000))));

export async function fetchSchedule(line: string, signal?: AbortSignal): Promise<FetchResult> {
  if (import.meta.env.VITE_MOCK === "1") return (await import("./mock")).mockSchedule(line);
  const url = scheduleUrl(line);
  return railCache.get(url, 60_000, () => getJSON(url, signal ?? AbortSignal.timeout(10_000)));
}

// Trains on the map (trains.ts): the vehicles of both networks, and the run of a tapped train.
export async function fetchTrains(kind: "metro" | "suburban", signal?: AbortSignal): Promise<FetchResult> {
  if (import.meta.env.VITE_MOCK === "1") return (await import("./mock")).mockTrains(kind);
  return getJSON(kind === "metro" ? railVehiclesUrl : suburbanVehiclesUrl, signal);
}

// A bus stop's lines and live arrivals (backend, cached 15 s), shared like the rail boards.
export const stopUrl = (id: string) => `${API_BASE}/v1/stops/${encodeURIComponent(id)}`;
// citybus (staseis-rt#136): a stale board comes at once with `refreshing`, a new one a moment later; so a
// board that says so is not kept, and the card asks again in 2 s, at most 3 times in a row. So is one still
// `warming` after a restart (rev 22): a line of the stop has no poll yet.
export const boardPending = (body: unknown) => {
  const b = body as { refreshing?: boolean; warming?: boolean } | null | undefined;
  return !!(b?.refreshing || b?.warming);
};
export const stopTtl = (body: unknown) => (boardPending(body) ? 0 : 15_000);
export const stopDelay = (refreshing: boolean, quick: number) =>
  refreshing && quick < 3 ? { ms: 2_000, quick: quick + 1 } : { ms: 20_000, quick: 0 };

// Persistent bounded LRU cache for recent stop boards so offline visits keep counting down from `row.at`.
const STOP_CACHE_KEY = "staseis.stopCache.v1";
export const STOP_CACHE_MAX = 20;
export const STOP_CACHE_TTL_MS = 3 * 3600 * 1000;
export interface CachedStopResult extends FetchResult { cached?: true }
interface StoredStopEntry { id: string; at: number; body: Record<string, unknown> }

let stopStore: { storage: Storage; entries: StoredStopEntry[] } | null = null;
let stopFlushTimer: ReturnType<typeof setTimeout> | undefined;
const stopStorage = (): Storage | null => {
  try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; }
};
// The parsed board cache is kept in memory and written back on a short debounce: polling a stop no longer
// parses and stringifies the entire list on every read/write. A new Storage object (tests, storage reset) reloads.
function loadStopStore(): StoredStopEntry[] {
  const storage = stopStorage();
  if (!storage) return [];
  if (stopStore && stopStore.storage === storage) return stopStore.entries;
  let entries: StoredStopEntry[] = [];
  try {
    const raw = storage.getItem(STOP_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) entries = parsed.filter((e): e is StoredStopEntry =>
        !!e && typeof e === "object" && typeof e.id === "string" && typeof e.at === "number" && isObj(e.body));
    }
  } catch { /* corrupt cache */ }
  stopStore = { storage, entries };
  return entries;
}

function flushStopStore(): void {
  if (stopFlushTimer !== undefined) { clearTimeout(stopFlushTimer); stopFlushTimer = undefined; }
  const storage = stopStorage(), st = stopStore;
  if (!storage || !st || st.storage !== storage) return;
  try { storage.setItem(STOP_CACHE_KEY, JSON.stringify(st.entries)); } catch { /* private mode / quota */ }
}
function scheduleStopFlush(): void {
  if (stopFlushTimer !== undefined) return;
  stopFlushTimer = setTimeout(() => { stopFlushTimer = undefined; flushStopStore(); }, 250);
}
if (typeof window !== "undefined") window.addEventListener("pagehide", flushStopStore);

function stopUpdatedMs(body: Record<string, unknown>, fallbackMs: number): number {
  const u = body.updated_at;
  return typeof u === "number" && Number.isFinite(u) && u > 0 ? u * 1000 : fallbackMs;
}

export function writeCachedStop(id: string, body: unknown, nowMs = Date.now()): void {
  if (!isObj(body) || !Array.isArray(body.arrivals) || boardPending(body)) return;
  const updated = body.updated_at;
  if (typeof updated !== "number" || !Number.isFinite(updated) || updated <= 0) return;
  const entries = loadStopStore();
  let keep = 0;
  for (const e of entries) {
    if (e.id === id || nowMs - stopUpdatedMs(e.body, e.at) > STOP_CACHE_TTL_MS) continue;
    entries[keep++] = e;
  }
  entries.length = keep;
  entries.push({ id, at: nowMs, body });
  while (entries.length > STOP_CACHE_MAX) entries.shift();
  scheduleStopFlush();
}

export function readCachedStop(id: string, nowMs = Date.now()): CachedStopResult | undefined {
  const entries = loadStopStore();
  const hit = entries.find(e => e.id === id);
  if (!hit) return undefined;
  if (nowMs - stopUpdatedMs(hit.body, hit.at) > STOP_CACHE_TTL_MS) return undefined;
  return { status: 200, body: hit.body, at: hit.at, cached: true };
}

export async function fetchStop(id: string): Promise<CachedStopResult> {
  const r = await railGet(stopUrl(id), stopTtl(railCache.peek(stopUrl(id))?.body), async () => (await import("./mock")).mockStop(id));
  if (r.status === 200 && isObj(r.body) && Array.isArray(r.body.arrivals)) {
    if (!boardPending(r.body)) writeCachedStop(id, r.body);
    return r;
  }
  const fallback = readCachedStop(id);
  return fallback ?? r;
}

export const peekStop = (id: string): CachedStopResult | undefined =>
  railCache.peek(stopUrl(id)) ?? readCachedStop(id);

// The unified /v2 API (v2.ts) for the cards: a Line with its patterns, its vehicles now, a Stop board, a Run.
// A body without its main field (a source still warming up: `line: null`), or with a field of the wrong type,
// counts as a 503 (so does a body whose source says warming_up, held.ts), so it is not cached and no card maps over a string. No mock: with VITE_MOCK=1 they answer
// as offline (status 0).
const v2Get = (path: string, ttl: number, ok: (b: Record<string, unknown>) => boolean, signal?: AbortSignal): Promise<FetchResult> => {
  if (signal?.aborted) return Promise.resolve({ status: 0, body: null });
  const url = `${API_BASE}/v2/${path}`;
  const load = async (reqSignal: AbortSignal): Promise<FetchResult> => {
    if (import.meta.env.VITE_MOCK === "1") return { status: 0, body: null };
    const r = await getJSON(url, reqSignal);
    return r.status === 200 && !(isObj(r.body) && ok(r.body) && !isWarmingBody(r.body)) ? { ...r, status: 503 } : r;
  };
  // A caller with an AbortSignal (planner board polling) must not abort a shared cache flight used by
  // other consumers: keep its cancellation private and leave the shared cache untouched.
  if (signal) return load(AbortSignal.any([signal, AbortSignal.timeout(10_000)]));
  return railCache.get(url, ttl, () => load(AbortSignal.timeout(10_000)));
};
const enc = encodeURIComponent;
const arr = (f: string) => (b: Record<string, unknown>) => Array.isArray(b[f]);
const optArr = (v: unknown) => v == null || Array.isArray(v);
const lineOk = (b: Record<string, unknown>) => isObj(b.line) && Array.isArray(b.patterns) && isObj(b.stops);
export const fetchV2Line = (id: string) => v2Get(`lines/${enc(id)}`, 3_600_000, lineOk);
export const fetchV2LineVehicles = (id: string) => v2Get(`lines/${enc(id)}/vehicles`, 10_000, arr("vehicles"));
// The last good answers, of any age: a line card opened again shows them at once, then asks again.
export const peekV2Line = (id: string) => railCache.peek(`${API_BASE}/v2/lines/${enc(id)}`);
export const peekV2LineVehicles = (id: string) => railCache.peek(`${API_BASE}/v2/lines/${enc(id)}/vehicles`);
export const fetchV2Stop = (id: string, signal?: AbortSignal) =>
  v2Get(`stops/${enc(id)}`, 15_000, b => isObj(b.stop) && optArr(b.lines) && optArr(b.arrivals), signal);
export const peekV2Stop = (id: string) => railCache.peek(`${API_BASE}/v2/stops/${enc(id)}`);
export const fetchV2Run = (id: string) => v2Get(`runs/${enc(id)}`, 15_000, b => isObj(b.run) && Array.isArray(b.run.stops));
// The search indexes (B8): every Line and every Stop of every mode.
export const fetchV2Lines = () => v2Get("lines", 3_600_000, arr("lines"));
export const fetchV2Stops = () => v2Get("stops", 3_600_000, arr("stops"));
// Service disruptions (disruptions.ts), cached 5 min by the server.
export const fetchV2Alerts = () => v2Get("alerts", 300_000, arr("alerts"));
