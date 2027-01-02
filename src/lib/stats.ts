// Daily network statistics from the backend (docs/API.md "Daily statistics" in staseis-rt),
// read from its `stats` branch on GitHub so the home server does not serve them.
import { PAGE_CITY, STATS_BASE } from "./config";
import { isCitybusCity, STATS_DIRS } from "./cities";
import { athensDay } from "./disruptions";
import type { Schedule } from "./timetable";

export type HourStats = { h: number; fixes: number; vehicles: number; lines: number; dist_m: number; time_s: number };
export type LineStats = { line: string; fixes: number; vehicles: number; dist_m: number; time_s: number };
type TripCount = { planned: number; run: number; partial: number; missed: number; unmeasured: number };
// Where a day's (or a line's) scheduled trips come from (rt#99): OASA's daily schedule once the GTFS
// has expired, else the GTFS. Missing on days before rt#99: "gtfs".
export type ScheduleSource = "oasa_daily" | "gtfs" | "mixed" | "citybus_timetable";
export type TripLine = TripCount & { line: string; missed_trips: string[] | null; schedule_source?: "oasa_daily" | "gtfs" | "citybus_timetable" };
export type TripStats = TripCount & { gtfs: string; gtfs_expired: boolean; min_coverage: number; by_line: TripLine[]; schedule_source?: ScheduleSource };
export type DayStats = {
  version: number; date: string; tz: string; generated_at: number; first_fix: number; last_fix: number;
  files: number; fixes: number; vehicles: number; lines: number; hours: HourStats[]; by_line: LineStats[];
  trips?: TripStats; // missing on days before 2026-10-27 or without a static GTFS
  start_delay?: StartDelays; // missing on days before the backend measured it (rt#72)
};
// How late a line's runs of OASA's daily schedule left their first stop on a day (rt docs/API.md
// "Start delays"). minutes: [floor(delay / 60), runs] pairs, so several days add up.
export type LineDelay = { line: string; runs: number; mean_s: number; p90_s: number; sum_s: number; minutes: [number, number][] };
export type StartDelays = { runs: number; by_line: LineDelay[] };
export type Ranked = { line: string; kmh: number; km: number; hours: number };

export const MIN_LINE_HOURS = 15; // vehicle-hours of speed samples before a line is ranked
export const DATA_URL = `https://github.com/angelospk/staseis-rt/tree/stats/v1${STATS_DIRS[PAGE_CITY] ? `/${STATS_DIRS[PAGE_CITY]}` : ""}`;

export const kmh = (dist_m: number, time_s: number): number | null => (time_s > 0 ? (dist_m / time_s) * 3.6 : null);

export const hourly = (d: DayStats) =>
  d.hours.map(h => ({ h: h.h, vehicles: h.vehicles, kmh: kmh(h.dist_m, h.time_s) }));

// The n slowest and n fastest lines with enough samples; a line is never in both lists.
export function ranking(d: DayStats, n: number, minHours = MIN_LINE_HOURS) {
  const all: Ranked[] = d.by_line
    .filter(l => l.time_s >= minHours * 3600)
    .map(l => ({ line: l.line, kmh: (l.dist_m / l.time_s) * 3.6, km: Math.round(l.dist_m / 1000), hours: Math.round(l.time_s / 3600) }))
    .sort((a, b) => a.kmh - b.kmh || a.line.localeCompare(b.line));
  const k = Math.min(n, Math.floor(all.length / 2));
  return { slow: all.slice(0, k), fast: all.slice(Math.max(all.length - n, k)).reverse(), eligible: all.length };
}

// A citybus.gr city's trips count against the citybus.gr timetable (staseis-rt#151). A bus with no
// run code is matched to a run about 3 times in 4 (rt#149), so some runs that ran count as unseen.
export const CITYBUS_PLAN_NOTE = "Τα δρομολόγια μετρούν με το ωράριο του citybus.gr. Λεωφορείο χωρίς κωδικό δρομολογίου ταιριάζει σε δρομολόγιο περίπου 3 φορές στις 4, άρα κάποια δρομολόγια που έγιναν μετρούν σαν να μη φάνηκαν.";

export const MIN_LINE_TRIPS = 20; // measured trips before a line is ranked by missed trips

// Share of the measured scheduled trips that ran, and the n lines with the largest share never seen.
// A line with no trip seen at all is counted in `unseen`, not ranked: it may not have run at all,
// or its timetable changed (an expired GTFS still lists it).
export function tripShare(d: DayStats, n = 5) {
  const t = d.trips;
  const measured = t ? t.planned - t.unmeasured : 0;
  if (!t || measured <= 0) return null;
  const worst = t.by_line
    .filter(l => l.run + l.partial > 0)
    .map(l => ({ line: l.line, missed: l.missed, measured: l.planned - l.unmeasured }))
    .filter(l => l.missed > 0 && l.measured >= MIN_LINE_TRIPS)
    .sort((a, b) => b.missed / b.measured - a.missed / a.measured || a.line.localeCompare(b.line))
    .slice(0, n);
  const unseen = t.by_line.filter(l => l.planned > l.unmeasured && l.run + l.partial === 0).length;
  // The expired-GTFS warning holds only for the lines still planned from it.
  const source = t.schedule_source ?? "gtfs";
  const gtfsLines = source === "oasa_daily" ? 0 : t.by_line.filter(l => (l.schedule_source ?? "gtfs") === "gtfs").length;
  const expired = t.gtfs_expired && source !== "oasa_daily";
  return { share: t.run / measured, run: t.run, measured, expired, source, gtfsLines, gtfs: t.gtfs, worst, unseen };
}

// Hours the day is partial in: before its first fix or after its last (history started late,
// or the day's end is missing), and service hours (05:00-24:00) without a single fix (an outage).
// A citybus.gr city (`citybus = true`) runs its own hours (a day can start at 10:00 or end at 19:33 and
// be whole), so its day is partial only when the span between the first and the last fix is under 10 hours,
// or an hour from 05:00 strictly between the first and the last fix has no fix (matches app stats.dart).
export function gaps(d: DayStats, citybus = false): number[] {
  if (!d.fixes) return d.hours.map(h => h.h);
  const hour = (t: number) => +new Intl.DateTimeFormat("en-GB", { timeZone: d.tz, hour: "numeric", hourCycle: "h23" }).format(t * 1000);
  const first = hour(d.first_fix), last = hour(d.last_fix);
  if (citybus) {
    const short = d.last_fix - d.first_fix < 10 * 3600;
    return d.hours
      .filter(h => (short && (h.h < first || h.h > last)) || (h.h >= 5 && h.h > first && h.h < last && h.fixes === 0))
      .map(h => h.h);
  }
  return d.hours.filter(h => h.h < first || h.h > last || (h.h >= 5 && h.fixes === 0)).map(h => h.h);
}

// The newest day, fetched again on a later call if the last try failed or is over an hour old.
// The last good day is kept per city in localStorage, so offline users still see it.
const LATEST_KEY = `stats.latest.v1.${PAGE_CITY}`;
function cachedLatest(): DayStats | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(LATEST_KEY);
    const day = raw ? JSON.parse(raw) as DayStats : null;
    return day && validDay(day, day.date) ? day : null;
  } catch {
    return null; // private mode, blocked storage or a broken value
  }
}
function saveLatest(day: DayStats | null) {
  try {
    if (typeof localStorage === "undefined") return;
    if (day) localStorage.setItem(LATEST_KEY, JSON.stringify(day));
    else localStorage.removeItem(LATEST_KEY);
  } catch { /* private mode */ }
}
let cache: { at: number; day: DayStats | null } | null = null;
export async function latestDay(now = Date.now()): Promise<DayStats | null> {
  if (cache && now - cache.at < 3600_000) return cache.day;
  try {
    const r = await fetch(`${STATS_BASE}/latest.json`);
    if (r.status === 404) {
      cache = { at: now, day: null };
      saveLatest(null);
      return null;
    }
    if (!r.ok) throw new Error(`stats: HTTP ${r.status}`);
    const day = (await r.json()) as DayStats;
    if (!validDay(day, day?.date)) throw new Error("stats: unknown format");
    saveLatest(day);
    cache = { at: now, day };
    return day;
  } catch (e) {
    const saved = cachedLatest();
    if (saved) return saved;
    throw e;
  }
}

// ---- Start delays: the slowest lines over the newest days.

export const MIN_DELAY_RUNS = 20; // measured runs in the period before a line is ranked by delay

const int = (v: unknown) => typeof v === "number" && Number.isInteger(v);
// The well-formed line entries of a day's start_delay; none when the day has no such field.
function delayLines(d: DayStats): LineDelay[] {
  const by = d.start_delay?.by_line;
  if (!Array.isArray(by)) return [];
  return by.filter(l => typeof l?.line === "string" && int(l.runs) && l.runs > 0 && int(l.sum_s) && Array.isArray(l.minutes)
    && l.minutes.every(m => Array.isArray(m) && int(m[0]) && int(m[1]) && m[1] >= 0)
    && l.minutes.reduce((s, m) => s + m[1], 0) === l.runs); // else the p90 would be made up
}

export const hasDelays = (days: DayStats[]) => days.some(d => delayLines(d).length > 0);

export type SlowLine = { line: string; runs: number; mean_s: number; p90_min: number };

// The lines whose runs left latest on average over the `window` calendar days ending at the newest
// day, with at least minRuns runs measured. p90_min: 9 in 10 runs left less than this many minutes
// late (from the days' minute histograms added up). Ties: higher p90, then line id.
export function slowLines(days: DayStats[], window: number, n = 10, minRuns = MIN_DELAY_RUNS) {
  const newest = days.reduce((a, d) => (d.date > a ? d.date : a), "");
  const from = newest ? new Date(Date.parse(`${newest}T12:00:00Z`) - (window - 1) * 86_400_000).toISOString().slice(0, 10) : "";
  const sums = new Map<string, { runs: number; sum: number; minutes: Map<number, number> }>();
  let measured = 0, runs = 0;
  for (const d of days) {
    if (d.date < from) continue;
    const ls = delayLines(d);
    if (ls.length) measured++;
    for (const l of ls) {
      const s = sums.get(l.line) ?? { runs: 0, sum: 0, minutes: new Map() };
      s.runs += l.runs; s.sum += l.sum_s; runs += l.runs;
      for (const [m, k] of l.minutes) s.minutes.set(m, (s.minutes.get(m) ?? 0) + k);
      sums.set(l.line, s);
    }
  }
  const all: (SlowLine & { mean: number })[] = [];
  for (const [line, s] of sums) {
    if (s.runs < minRuns) continue;
    const need = Math.ceil(0.9 * s.runs);
    let seen = 0, p90 = 0;
    for (const [m, k] of [...s.minutes].sort((a, b) => a[0] - b[0])) {
      seen += k;
      if (seen >= need) { p90 = m + 1; break; }
    }
    all.push({ line, runs: s.runs, mean: s.sum / s.runs, mean_s: Math.round(s.sum / s.runs), p90_min: p90 });
  }
  all.sort((a, b) => b.mean - a.mean || b.p90_min - a.p90_min || a.line.localeCompare(b.line));
  return { days: measured, runs, eligible: all.length, rows: all.slice(0, n).map(({ mean: _, ...l }) => l) };
}

// ---- Long-term: the stored days combined. Speeds are pooled (sum dist / sum time), never a mean of means.

export const LONG_DAYS = 28; // newest day files read for the long-term tab

// A day without gaps; partial days are left out of every long-term figure.
export const complete = (d: DayStats, citybus = false) => gaps(d, citybus).length === 0;

export const isWeekend = (date: string) => [0, 6].includes(new Date(`${date}T12:00:00Z`).getUTCDay());

export type HourBand = { h: number; kmh: number | null; min: number | null; max: number | null; n: number };

// Per local hour: pooled km/h over the days, the slowest and fastest day, and the days with a speed.
export function hourBand(days: DayStats[]): HourBand[] {
  return Array.from({ length: 24 }, (_, h) => {
    let dist = 0, time = 0, min: number | null = null, max: number | null = null, n = 0;
    for (const d of days) {
      const v = kmh(d.hours[h].dist_m, d.hours[h].time_s);
      if (v == null) continue;
      dist += d.hours[h].dist_m; time += d.hours[h].time_s; n++;
      min = min == null ? v : Math.min(min, v);
      max = max == null ? v : Math.max(max, v);
    }
    return { h, kmh: kmh(dist, time), min, max, n };
  });
}

export type TypeHour = { h: number; vehicles: number | null; kmh: number | null };
export type DayType = { days: number; hours: TypeHour[] };

// Weekdays and weekend apart: vehicles per hour as a plain mean of the days (a count), speed pooled.
export function byDayType(days: DayStats[]): { weekday: DayType; weekend: DayType } {
  const group = (ds: DayStats[]): DayType => ({
    days: ds.length,
    hours: Array.from({ length: 24 }, (_, h) => ({
      h,
      vehicles: ds.length ? ds.reduce((s, d) => s + d.hours[h].vehicles, 0) / ds.length : null,
      kmh: kmh(ds.reduce((s, d) => s + d.hours[h].dist_m, 0), ds.reduce((s, d) => s + d.hours[h].time_s, 0)),
    })),
  });
  return { weekday: group(days.filter(d => !isWeekend(d.date))), weekend: group(days.filter(d => isWeekend(d.date))) };
}

export type Trend = { line: string; kmh: number; base: number; change: number };

// The newest day's lines against the earlier days of the same type (weekday or weekend), pooled.
// Both sides need minHours of speed samples. null: fewer than 2 earlier days of that type.
export function lineTrends(days: DayStats[], n: number, minHours = MIN_LINE_HOURS) {
  const sorted = [...days].sort((a, b) => a.date.localeCompare(b.date));
  const latest = sorted.at(-1);
  if (!latest) return null;
  const weekend = isWeekend(latest.date);
  const base = sorted.slice(0, -1).filter(d => isWeekend(d.date) === weekend);
  if (base.length < 2) return null;
  const sums = new Map<string, { dist: number; time: number }>();
  for (const d of base) for (const l of d.by_line) {
    const s = sums.get(l.line) ?? { dist: 0, time: 0 };
    s.dist += l.dist_m; s.time += l.time_s;
    sums.set(l.line, s);
  }
  const all: Trend[] = [];
  for (const l of latest.by_line) {
    const s = sums.get(l.line);
    if (!s || l.time_s < minHours * 3600 || s.time < minHours * 3600 || s.dist <= 0) continue;
    const now = (l.dist_m / l.time_s) * 3.6, was = (s.dist / s.time) * 3.6;
    all.push({ line: l.line, kmh: now, base: was, change: now / was - 1 });
  }
  return {
    date: latest.date, weekend, baseDays: base.length, eligible: all.length,
    slower: all.filter(t => t.change < 0).sort((a, b) => a.change - b.change || a.line.localeCompare(b.line)).slice(0, n),
    faster: all.filter(t => t.change > 0).sort((a, b) => b.change - a.change || a.line.localeCompare(b.line)).slice(0, n),
  };
}

const num = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0;
const zone = (tz: unknown) => {
  try {
    return typeof tz === "string" && !!new Intl.DateTimeFormat("en-GB", { timeZone: tz });
  } catch {
    return false; // gaps() would throw on it
  }
};

// A day file as docs/API.md describes it, and the day that was asked for.
export function validDay(d: unknown, date: string): d is DayStats {
  const x = d as DayStats | null;
  return !!x && x.version === 1 && x.date === date && zone(x.tz) && num(x.first_fix) && num(x.last_fix) && num(x.fixes)
    && Array.isArray(x.hours) && x.hours.length === 24
    && x.hours.every((h, i) => h?.h === i && [h.fixes, h.vehicles, h.dist_m, h.time_s].every(num))
    && Array.isArray(x.by_line) && x.by_line.every(l => typeof l?.line === "string" && [l.dist_m, l.time_s].every(num));
}

// days: the complete ones (long-term figures); all: every readable one, partial too (start delays).
export type Stored = { days: DayStats[]; partial: number; bad: number; all: DayStats[] };

export type OftenMissedDeparture = { direction: number; time: string };

export type ReliabilityPart = { missed: number; measured: number };
export type LineReliability = { weekday: ReliabilityPart | null; weekend: ReliabilityPart | null };
export type ReliabilityWindow = { from: string; to: string; used_days: number };
export type ReliabilityReport = LineReliability & { window: ReliabilityWindow };

const validClock = (value: unknown): value is string => typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
const minuteOf = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));

function usableMissedDay(day: DayStats, line: string): boolean {
  if (!complete(day)) return false;
  const trips = day.trips;
  if (!trips) return false;
  const denominator = trips.planned - trips.unmeasured;
  if (denominator <= 0 || trips.missed / denominator > .25) return false;
  const row = trips.by_line.find(x => x.line === line);
  return !!row && row.schedule_source === "oasa_daily" && row.run + row.partial > 0 && row.unmeasured === 0;
}

// A complete day whose trip counts can be trusted: over a quarter missed is a fault of the feed, not of the lines.
function trustedTrips(day: DayStats): TripStats | null {
  const trips = day.trips;
  if (!trips || !complete(day)) return null;
  const measured = trips.planned - trips.unmeasured;
  return measured > 0 && trips.missed / measured <= .25 ? trips : null;
}

/** Measured trips that did not appear over complete days with the current OASA timetable. */
export function lineReliability(days: DayStats[], line: string, minMeasured = 20): LineReliability {
  const result = { weekday: { missed: 0, measured: 0 }, weekend: { missed: 0, measured: 0 } };
  for (const day of days) {
    const row = trustedTrips(day)?.by_line.find(x => x.line === line);
    if (!row || row.schedule_source !== "oasa_daily" || row.unmeasured > 0 || row.run + row.partial <= 0) continue;
    const measured = row.planned - row.unmeasured;
    if (measured <= 0 || row.missed > measured) continue;
    const part = isWeekend(day.date) ? result.weekend : result.weekday;
    part.missed += row.missed;
    part.measured += measured;
  }
  return {
    weekday: result.weekday.measured >= minMeasured ? result.weekday : null,
    weekend: result.weekend.measured >= minMeasured ? result.weekend : null,
  };
}

function athensMinute(now: number): number {
  const wall = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Athens", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  return Number(wall.find(x => x.type === "hour")?.value ?? 0) * 60 + Number(wall.find(x => x.type === "minute")?.value ?? 0);
}

function hasFutureUnseenDeparture(schedule: Schedule, now: number): boolean {
  const nowMinute = athensMinute(now);
  for (const direction of schedule.directions) {
    for (const departure of direction.departures) {
      if (departure.seen !== true && validClock(departure.t) && minuteOf(departure.t) > nowMinute) return true;
    }
  }
  return false;
}

/** Future departures that were missed on at least four of the five newest usable weekdays. */
export function oftenMissedDepartures(days: DayStats[], line: string, schedule: Schedule, now: number): OftenMissedDeparture[] {
  if (schedule.source !== "oasa-daily" || schedule.expired) return [];
  const today = athensDay(now);
  if (isWeekend(today)) return [];
  const usable = days.filter(d => d.date < today && !isWeekend(d.date) && usableMissedDay(d, line))
    .sort((a, b) => b.date.localeCompare(a.date)).slice(0, 5);
  if (usable.length < 5) return [];
  const missed = new Map<string, number>();
  for (const day of usable) {
    const seen = new Set<string>();
    const row = day.trips!.by_line.find(x => x.line === line);
    for (const raw of row?.missed_trips ?? []) {
      const [way, time] = raw.trim().split(/\s+/);
      if ((way !== "go" && way !== "come") || !validClock(time)) continue;
      seen.add(`${way === "go" ? 0 : 1}|${time}`);
    }
    for (const key of seen) missed.set(key, (missed.get(key) ?? 0) + 1);
  }
  const nowMinute = athensMinute(now);
  const out: OftenMissedDeparture[] = [];
  for (const direction of schedule.directions) {
    for (const departure of direction.departures) {
      if (departure.seen === true || !validClock(departure.t) || minuteOf(departure.t) <= nowMinute) continue;
      if ((missed.get(`${direction.direction}|${departure.t}`) ?? 0) >= 4) out.push({ direction: direction.direction, time: departure.t });
    }
  }
  return out.sort((a, b) => a.time.localeCompare(b.time));
}

const TIMEOUT = 15_000;
const CACHE_TTL = 3600_000;
const STATS_CONCURRENCY = 5;

const abortError = (signal: AbortSignal) => signal.reason ?? new DOMException("Aborted", "AbortError");

function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortError(signal));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      v => { signal.removeEventListener("abort", onAbort); resolve(v); },
      e => { signal.removeEventListener("abort", onAbort); reject(e); },
    );
  });
}

async function mapPool<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      try {
        out[i] = await fn(items[i], i);
      } catch (e) {
        next = items.length;
        throw e;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// null for 404. A body that is not JSON throws, or gives null when `lenient` (a day file: counted as bad).
const get = async (path: string, lenient = false, signal?: AbortSignal) => {
  const timeout = AbortSignal.timeout(TIMEOUT);
  const reqSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const r = await fetch(`${STATS_BASE}/${path}`, { signal: reqSignal });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`stats: HTTP ${r.status}`);
  const text = await r.text();
  try {
    return JSON.parse(text) as unknown;
  } catch (e) {
    if (lenient) return null;
    throw e;
  }
};

let indexCache: { at: number; dates: string[] | null } | null = null;
const dayCache = new Map<string, { at: number; day: DayStats | null }>();

async function fetchIndex(now: number, signal?: AbortSignal): Promise<string[] | null> {
  if (indexCache && now - indexCache.at < CACHE_TTL) return indexCache.dates;
  if (signal?.aborted) throw abortError(signal);
  const index = (await get("index.json", false, signal)) as { days?: unknown } | null;
  if (!index) {
    indexCache = { at: now, dates: null };
    return null;
  }
  if (!Array.isArray(index.days)) throw new Error("stats: unknown index format");
  const dates = (index.days as unknown[]).filter((d): d is string => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort().slice(-LONG_DAYS);
  indexCache = { at: now, dates };
  return dates;
}

async function fetchDay(date: string, now: number, signal?: AbortSignal): Promise<DayStats | null> {
  const cached = dayCache.get(date);
  if (cached && now - cached.at < CACHE_TTL) return cached.day;
  if (signal?.aborted) throw abortError(signal);
  const raw = await get(`days/${date}.json`, true, signal);
  const day = validDay(raw, date) ? raw : null;
  dayCache.set(date, { at: now, day });
  return day;
}

// The newest LONG_DAYS complete days, oldest first; null before the first day exists. A fetch
// failure throws and is not cached; a missing or malformed file is skipped and counted in `bad`.
let stored: { at: number; load: Promise<Stored | null> } | null = null;
export function storedDays(now = Date.now()): Promise<Stored | null> {
  if (stored && now - stored.at < CACHE_TTL) return stored.load;
  const load = (async () => {
    const dates = await fetchIndex(now);
    if (!dates) return null;
    const files = await mapPool(dates, STATS_CONCURRENCY, d => fetchDay(d, now));
    const ok = files.filter((f): f is DayStats => f !== null);
    const cb = isCitybusCity(PAGE_CITY);
    const days = ok.filter(d => complete(d, cb));
    return { days, partial: ok.length - days.length, bad: files.length - ok.length, all: ok };
  })();
  stored = { at: now, load };
  load.catch(() => { if (stored?.load === load) stored = null; });
  return load;
}

/** Load only the weekday stats needed to flag future often-missed departures for a line. */
export async function loadOftenMissedDepartures(
  line: string,
  schedule: Schedule,
  now = Date.now(),
  signal?: AbortSignal,
): Promise<OftenMissedDeparture[]> {
  const today = athensDay(now);
  if (schedule.source !== "oasa-daily" || schedule.expired || isWeekend(today) || !hasFutureUnseenDeparture(schedule, now)) {
    return [];
  }
  if (signal?.aborted) throw abortError(signal);
  if (stored && now - stored.at < CACHE_TTL) {
    const s = await raceAbort(stored.load, signal);
    return s ? oftenMissedDepartures(s.all, line, schedule, now) : [];
  }
  const dates = await fetchIndex(now, signal);
  if (!dates) return [];
  const candidates = dates.filter(d => d < today && !isWeekend(d)).reverse();
  const collected: DayStats[] = [];
  for (let i = 0; i < candidates.length && collected.length < 5; i += STATS_CONCURRENCY) {
    if (signal?.aborted) throw abortError(signal);
    const batch = candidates.slice(i, i + STATS_CONCURRENCY);
    const fetched = await Promise.all(batch.map(d => fetchDay(d, now, signal)));
    for (const day of fetched) {
      if (day && usableMissedDay(day, line)) {
        collected.push(day);
        if (collected.length >= 5) break;
      }
    }
  }
  return oftenMissedDepartures(collected, line, schedule, now);
}

// ---- A line's unseen trips, from the central file of the stats branch (staseis-rt),
// Athens only: the one city whose lines are planned from OASA's daily schedule.

type ReliabilityFile = { window: ReliabilityWindow; lines: Map<string, LineReliability> };

const isoDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
const count = (v: unknown): v is number => int(v) && (v as number) >= 0;

// null: an unknown version, another city or a broken file, so the caller counts by itself.
function parseReliability(body: unknown): ReliabilityFile | null {
  const x = body as { version?: unknown; city?: unknown; window?: Partial<ReliabilityWindow>; lines?: unknown } | null;
  const w = x?.window;
  if (x?.version !== 1 || x.city !== "athens" || !w || !isoDay(w.from) || !isoDay(w.to) || !count(w.used_days) || !Array.isArray(x.lines)) return null;
  const okPart = (p: ReliabilityPart | null | undefined) => p == null || (count(p.missed) && count(p.measured) && p.measured > 0 && p.missed <= p.measured);
  const part = (p: ReliabilityPart | null | undefined) => (p ? { missed: p.missed, measured: p.measured } : null);
  const lines: ReliabilityFile["lines"] = new Map();
  for (const l of x.lines as ({ line?: unknown } & Partial<LineReliability> | null)[]) {
    if (typeof l?.line !== "string" || !okPart(l.weekday) || !okPart(l.weekend)) return null;
    lines.set(l.line, { weekday: part(l.weekday), weekend: part(l.weekend) });
  }
  return { window: { from: w.from, to: w.to, used_days: w.used_days }, lines };
}

let central: { at: number; load: Promise<ReliabilityFile | null> } | null = null;
function centralReliability(now: number): Promise<ReliabilityFile | null> {
  if (central && now - central.at < 3600_000) return central.load;
  const load = get("reliability.json").then(parseReliability, () => null);
  central = { at: now, load };
  void load.then(f => { if (!f && central?.load === load) central = null; });   // a failure is not kept
  return load;
}

// The same figures counted here from the day files.
export function reliabilityFromDays(s: Pick<Stored, "days" | "all">, line: string): ReliabilityReport | null {
  const dates = s.all.map(d => d.date).sort();
  if (!dates.length) return null;
  // used_days is the window's valid days, the same as the central file's window.used_days.
  const used = s.days.filter(d => trustedTrips(d)?.by_line.some(l => l.schedule_source === "oasa_daily"));
  return { ...lineReliability(s.days, line), window: { from: dates[0], to: dates.at(-1)!, used_days: used.length } };
}

/** The line's unseen trips: the central file, else the day files. null when there is nothing to show. */
export async function loadReliability(line: string, now = Date.now()): Promise<ReliabilityReport | null> {
  if (PAGE_CITY !== "athens") return null;
  const file = await centralReliability(now);
  let r: ReliabilityReport | null;
  if (file) {
    const l = file.lines.get(line);
    r = l ? { ...l, window: file.window } : null;
  } else {
    const s = await storedDays(now).catch(() => null);
    r = s && reliabilityFromDays(s, line);
  }
  return r && (r.weekday || r.weekend) ? r : null;
}

const pct = (p: ReliabilityPart) => `${Math.round((p.missed / p.measured) * 100)}%`;
const ddmm = (d: string) => d.slice(5).split("-").reverse().join("/");
// «29/11–26/12 · 24 πλήρεις μέρες. Μπορεί να έλειπε μόνο το GPS.»
export const reliabilityNote = (w: ReliabilityWindow) =>
  `${ddmm(w.from)}–${ddmm(w.to)} · ${w.used_days} ${w.used_days === 1 ? "πλήρης μέρα" : "πλήρεις μέρες"}. Μπορεί να έλειπε μόνο το GPS.`;
// The parts that have data: «καθημερινές» 7% (87/1240).
export const reliabilityParts = (r: LineReliability) =>
  ([["καθημερινές", r.weekday], ["Σαββατοκύριακα", r.weekend]] as const)
    .flatMap(([name, p]) => (p ? [{ name, pct: pct(p), of: `(${p.missed}/${p.measured})` }] : []));
