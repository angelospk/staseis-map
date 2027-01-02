import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DayStats } from "../src/lib/stats";
import type { Schedule } from "../src/lib/timetable";
import reliability from "./fixtures/reliability-v1.json";

const T0 = Date.UTC(2026, 9, 6, 21, 0) / 1000; // 2026-10-07 00:00 Athens
const dayFile = (date: string, first = T0): DayStats => ({
  version: 1, date, tz: "Europe/Athens", generated_at: 0, first_fix: first, last_fix: T0 + 86_399,
  files: 25, fixes: 24, vehicles: 1, lines: 1, by_line: [{ line: "1", fixes: 24, vehicles: 1, dist_m: 1, time_s: 1 }],
  hours: Array.from({ length: 24 }, (_, h) => ({ h, fixes: 1, vehicles: 1, lines: 1, dist_m: 1, time_s: 1 })),
});

const RAW = Symbol("malformed JSON");
let files: Record<string, unknown>;
let fail: Set<string>;
const fetchMock = vi.fn(async (url: string) => {
  const name = url.split("/v1/")[1];
  if (fail.has(name)) throw new TypeError("network");
  if (!(name in files)) return new Response("", { status: 404 });
  if (files[name] === RAW) return new Response("{not json", { status: 200 });
  return new Response(JSON.stringify(files[name]), { status: 200 });
});

let ls: Map<string, string>;
const fakeStorage = {
  getItem: (k: string) => ls.get(k) ?? null,
  setItem: (k: string, v: string) => { ls.set(k, v); },
  removeItem: (k: string) => { ls.delete(k); },
};

async function load() {
  vi.resetModules();
  return import("../src/lib/stats");
}

beforeEach(() => {
  files = {};
  fail = new Set();
  fetchMock.mockClear();
  ls = new Map();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("localStorage", fakeStorage);
});
afterEach(() => vi.unstubAllGlobals());

describe("validDay", () => {
  it("rejects a file that is not the day asked for or has broken hours", async () => {
    const { validDay } = await load();
    const d = dayFile("2026-10-07");
    expect(validDay(d, "2026-10-07")).toBe(true);
    expect(validDay(d, "2026-10-08")).toBe(false);
    expect(validDay({ ...d, version: 2 }, "2026-10-07")).toBe(false);
    expect(validDay({ ...d, hours: d.hours.slice(1) }, "2026-10-07")).toBe(false);
    expect(validDay({ ...d, hours: d.hours.map((h, i) => (i === 3 ? { ...h, h: 4 } : h)) }, "2026-10-07")).toBe(false);
    expect(validDay({ ...d, hours: d.hours.map((h, i) => (i === 3 ? { ...h, time_s: -1 } : h)) }, "2026-10-07")).toBe(false);
    expect(validDay({ ...d, by_line: [{ line: "1", dist_m: NaN }] } as unknown as DayStats, "2026-10-07")).toBe(false);
    expect(validDay(null, "2026-10-07")).toBe(false);
    expect(validDay({ ...d, tz: "Mars/Olympus" }, "2026-10-07")).toBe(false);
  });
});

describe("storedDays", () => {
  it("reads the newest days; partial and broken files are left out and counted", async () => {
    const { storedDays, LONG_DAYS } = await load();
    const dates = Array.from({ length: LONG_DAYS + 2 }, (_, i) => `2026-09-${String(i + 1).padStart(2, "0")}`);
    files["index.json"] = { version: 1, latest: dates.at(-1), days: dates };
    for (const d of dates) files[`days/${d}.json`] = dayFile(d);
    files[`days/${dates.at(-1)}.json`] = dayFile(dates.at(-1)!, T0 + 12 * 3600); // starts at noon
    files[`days/${dates.at(-2)}.json`] = { ...dayFile(dates.at(-2)!), hours: [] };
    const r = (await storedDays())!;
    expect(fetchMock).toHaveBeenCalledTimes(LONG_DAYS + 1);
    expect(r.days.map(d => d.date)).toEqual(dates.slice(2, -2));
    expect(r.partial).toBe(1);
    expect(r.bad).toBe(1);
  });

  it("a malformed day file is counted, not fatal; a malformed index throws", async () => {
    const { storedDays } = await load();
    files["index.json"] = { version: 1, latest: "2026-10-08", days: ["2026-10-07", "2026-10-08"] };
    files["days/2026-10-07.json"] = dayFile("2026-10-07");
    files["days/2026-10-08.json"] = RAW;
    const r = (await storedDays(0))!;
    expect(r.days.map(d => d.date)).toEqual(["2026-10-07"]);
    expect(r.bad).toBe(1);
    files["index.json"] = RAW;
    await expect(storedDays(3600_000)).rejects.toThrow();
  });

  it("caches an hour and shares a load in flight", async () => {
    const { storedDays } = await load();
    files["index.json"] = { version: 1, latest: "2026-10-07", days: ["2026-10-07"] };
    files["days/2026-10-07.json"] = dayFile("2026-10-07");
    const [a, b] = await Promise.all([storedDays(0), storedDays(0)]);
    expect(a).toBe(b);
    await storedDays(3599_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await storedDays(3600_000);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("no index yet is null; a failed fetch throws and is not cached", async () => {
    const { storedDays } = await load();
    expect(await storedDays(0)).toBeNull();
    files["index.json"] = { version: 1, latest: "2026-10-07", days: ["2026-10-07"] };
    fail.add("days/2026-10-07.json");
    await expect(storedDays(3600_000)).rejects.toThrow();
    fail.clear();
    files["days/2026-10-07.json"] = dayFile("2026-10-07");
    expect((await storedDays(3600_001))!.days).toHaveLength(1);
  });

  it("caps concurrent day fetches at 5 across LONG_DAYS", async () => {
    const { storedDays, LONG_DAYS } = await load();
    const dates = Array.from({ length: LONG_DAYS }, (_, i) => `2026-09-${String(i + 1).padStart(2, "0")}`);
    files["index.json"] = { version: 1, latest: dates.at(-1), days: dates };
    for (const d of dates) files[`days/${d}.json`] = dayFile(d);

    let inFlight = 0;
    let maxInFlight = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const name = url.split("/v1/")[1];
      if (name.startsWith("days/")) {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise(resolve => setTimeout(resolve, 2));
        inFlight--;
      }
      return new Response(JSON.stringify(files[name]), { status: 200 });
    }));

    const r = (await storedDays(0))!;
    expect(r.days.map(d => d.date)).toEqual(dates);
    expect(maxInFlight).toBe(5);
  });
});

describe("loadOftenMissedDepartures", () => {
  const schedule: Schedule = {
    line: "040", date: "2026-12-24", expired: false, source: "oasa-daily",
    directions: [{
      direction: 0, headsign: "Σύνταγμα",
      departures: [{ t: "14:30", trip: "x", seen: false }, { t: "15:00", trip: "y" }, { t: "16:00", trip: "z", seen: true }],
    }],
  };
  const weekdayNow = Date.parse("2026-12-24T10:00:00Z"); // Thu 12:00 Athens
  const weekendNow = Date.parse("2026-12-26T10:00:00Z"); // Sat 12:00 Athens

  const missedDay = (date: string, missedTrips: string[], opts?: { partial?: boolean; networkMissed?: number; source?: "oasa_daily" | "gtfs" }): DayStats => {
    const first = Date.parse(`${date}T00:00:00+02:00`) / 1000;
    const netMissed = opts?.networkMissed ?? 5;
    return {
      ...dayFile(date, opts?.partial ? first + 12 * 3600 : first),
      last_fix: first + 86_399,
      trips: {
        gtfs: "g", gtfs_expired: false, min_coverage: .5,
        planned: 100, run: 95 - netMissed, partial: 5, missed: netMissed, unmeasured: 0,
        by_line: [{
          line: "040", planned: 20, run: 15, partial: 5, missed: 0, unmeasured: 0,
          missed_trips: missedTrips, schedule_source: opts?.source ?? "oasa_daily",
        }],
      },
    };
  };

  // 28 calendar days ending 2026-12-23 (before Thu 2026-12-24).
  const all28Dates = Array.from({ length: 28 }, (_, i) => {
    const d = new Date(Date.UTC(2026, 10, 26 + i));
    return d.toISOString().slice(0, 10);
  });

  it("makes 0 fetches on weekends, expired schedules, non-oasa-daily schedules, or when no future unseen departures exist", async () => {
    const { loadOftenMissedDepartures } = await load();
    files["index.json"] = { version: 1, latest: all28Dates.at(-1), days: all28Dates };
    for (const d of all28Dates) files[`days/${d}.json`] = missedDay(d, ["go 14:30"]);

    expect(await loadOftenMissedDepartures("040", schedule, weekendNow)).toEqual([]);
    expect(await loadOftenMissedDepartures("040", { ...schedule, expired: true }, weekdayNow)).toEqual([]);
    expect(await loadOftenMissedDepartures("040", { ...schedule, source: "gtfs" }, weekdayNow)).toEqual([]);
    expect(await loadOftenMissedDepartures("040", schedule, Date.parse("2026-12-24T15:01:00Z"))).toEqual([]); // 17:01 Athens: all past
    expect(await loadOftenMissedDepartures("040", {
      ...schedule,
      directions: [{ direction: 0, headsign: "Σύνταγμα", departures: [{ t: "14:30", trip: "x", seen: true }] }],
    }, weekdayNow)).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stops early after 5 usable weekdays and matches oftenMissedDepartures", async () => {
    const { loadOftenMissedDepartures, oftenMissedDepartures, storedDays } = await load();
    files["index.json"] = { version: 1, latest: all28Dates.at(-1), days: all28Dates };
    for (const d of all28Dates) files[`days/${d}.json`] = missedDay(d, ["go 14:30"]);
    // Make 2026-12-23 (newest weekday) partial and 2026-12-21 untrusted (>25% missed) so 2 batches (10 weekday files) are needed.
    files["days/2026-12-23.json"] = missedDay("2026-12-23", ["go 15:00"], { partial: true });
    files["days/2026-12-21.json"] = missedDay("2026-12-21", ["go 15:00"], { networkMissed: 40 });
    // On the 5th usable weekday (2026-12-15), 14:30 was not missed -> still 4 of 5.
    files["days/2026-12-15.json"] = missedDay("2026-12-15", ["go 15:00"]);

    const incremental = await loadOftenMissedDepartures("040", schedule, weekdayNow);
    expect(incremental).toEqual([{ direction: 0, time: "14:30" }]);
    // 1 index.json + 10 weekday files (2 batches of 5); never fetched weekends or remaining 10+ older days.
    expect(fetchMock).toHaveBeenCalledTimes(11);
    const fetchedUrls = fetchMock.mock.calls.map(([u]) => String(u));
    expect(fetchedUrls.some(u => u.includes("2026-12-19") || u.includes("2026-12-20"))).toBe(false);

    // Calling storedDays now reuses cached index.json + the 10 already-fetched day files (only 18 remaining fetches).
    const full = (await storedDays(weekdayNow))!;
    expect(fetchMock).toHaveBeenCalledTimes(29);
    expect(incremental).toEqual(oftenMissedDepartures(full.all, "040", schedule, weekdayNow));
  });

  it("reuses warm storedDays cache without extra fetches", async () => {
    const { loadOftenMissedDepartures, storedDays } = await load();
    files["index.json"] = { version: 1, latest: all28Dates.at(-1), days: all28Dates };
    for (const d of all28Dates) files[`days/${d}.json`] = missedDay(d, ["go 14:30"]);

    await storedDays(weekdayNow);
    expect(fetchMock).toHaveBeenCalledTimes(29);
    const result = await loadOftenMissedDepartures("040", schedule, weekdayNow + 1000);
    expect(result).toEqual([{ direction: 0, time: "14:30" }]);
    expect(fetchMock).toHaveBeenCalledTimes(29);
  });

  it("exhausts candidate weekdays and returns [] when fewer than 5 usable weekdays exist", async () => {
    const { loadOftenMissedDepartures } = await load();
    const dates = ["2026-12-18", "2026-12-19", "2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23"];
    files["index.json"] = { version: 1, latest: "2026-12-23", days: dates };
    for (const d of dates) files[`days/${d}.json`] = missedDay(d, ["go 14:30"]);

    expect(await loadOftenMissedDepartures("040", schedule, weekdayNow)).toEqual([]);
    // 1 index.json + 4 weekdays (Fri 18, Mon 21, Tue 22, Wed 23); Sat 19 & Sun 20 skipped.
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it("aborts in-flight fetches via AbortSignal without caching abort or cancelling another caller", async () => {
    const { loadOftenMissedDepartures } = await load();
    files["index.json"] = { version: 1, latest: all28Dates.at(-1), days: all28Dates };
    for (const d of all28Dates) files[`days/${d}.json`] = missedDay(d, ["go 14:30"]);

    const seenSignals: AbortSignal[] = [];
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
      const name = url.split("/v1/")[1];
      const sig = init?.signal;
      if (sig) seenSignals.push(sig);
      if (sig?.aborted) return Promise.reject(sig.reason ?? new DOMException("Aborted", "AbortError"));
      return new Promise<Response>((resolve, reject) => {
        const timer = setTimeout(() => resolve(new Response(JSON.stringify(files[name]), { status: 200 })), 15);
        sig?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(sig.reason ?? new DOMException("Aborted", "AbortError"));
        }, { once: true });
      });
    }));

    const acA = new AbortController();
    const acB = new AbortController();
    const reqA = loadOftenMissedDepartures("040", schedule, weekdayNow, acA.signal);
    const reqB = loadOftenMissedDepartures("040", schedule, weekdayNow, acB.signal);
    acA.abort();

    await expect(reqA).rejects.toThrow();
    expect(seenSignals.some(s => s.aborted)).toBe(true);
    // Caller B completes normally despite Caller A aborting.
    expect(await reqB).toEqual([{ direction: 0, time: "14:30" }]);
    // Subsequent call after abort is not poisoned by the earlier abort.
    expect(await loadOftenMissedDepartures("040", schedule, weekdayNow)).toEqual([{ direction: 0, time: "14:30" }]);
  });
});

describe("latestDay offline cache", () => {
  it("saves the latest day per city and falls back to it when the network fails", async () => {
    let mod = await load();
    files["latest.json"] = dayFile("2026-10-07");
    expect((await mod.latestDay(0))!.date).toBe("2026-10-07");
    expect([...ls.keys()].some(k => k.includes("athens"))).toBe(true);

    mod = await load(); // no in-memory cache
    fail.add("latest.json");
    expect((await mod.latestDay(0))!.date).toBe("2026-10-07");

    ls.clear();
    mod = await load();
    await expect(mod.latestDay(0)).rejects.toThrow();
  });

  it("ignores a broken saved day and clears it when the server has no stats", async () => {
    let mod = await load();
    ls.set("stats.latest.v1.athens", "{not json");
    fail.add("latest.json");
    await expect(mod.latestDay(0)).rejects.toThrow();

    fail.clear();
    mod = await load();
    files["latest.json"] = dayFile("2026-10-07");
    await mod.latestDay(0);
    delete files["latest.json"];
    mod = await load();
    expect(await mod.latestDay(0)).toBeNull();
    expect(ls.size).toBe(0);
  });
});

describe("loadReliability", () => {
  const window = { from: "2026-11-29", to: "2026-12-26", used_days: 24 };
  // 30 trips a day; Mon 21 and Tue 22 count, Sat 19 counts, Wed 23 has over a quarter of the network missed.
  const tripDay = (date: string, missed: number, networkMissed = missed): DayStats => {
    const first = Date.parse(`${date}T00:00:00+02:00`) / 1000;
    return { ...dayFile(date, first), last_fix: first + 86_399,
      trips: { gtfs: "g", gtfs_expired: false, min_coverage: .5, planned: 100, run: 100 - networkMissed, partial: 0, missed: networkMissed, unmeasured: 0,
        by_line: [{ line: "040", planned: 30, run: 30 - missed, partial: 0, missed, unmeasured: 0, missed_trips: null, schedule_source: "oasa_daily" }] } };
  };
  const putDays = () => {
    const days = [tripDay("2026-12-19", 3), tripDay("2026-12-21", 2), tripDay("2026-12-22", 1), tripDay("2026-12-23", 9, 40)];
    files["index.json"] = { version: 1, latest: "2026-12-23", days: days.map(d => d.date) };
    for (const d of days) files[`days/${d.date}.json`] = d;
  };
  const counted = { weekday: { missed: 3, measured: 60 }, weekend: { missed: 3, measured: 30 },
    window: { from: "2026-12-19", to: "2026-12-23", used_days: 3 } };

  it("reads the central file once, and no day files", async () => {
    putDays();
    files["reliability.json"] = reliability;
    const { loadReliability } = await load();
    expect(await loadReliability("040")).toEqual({ weekday: { missed: 87, measured: 1240 }, weekend: { missed: 31, measured: 300 }, window });
    expect(await loadReliability("608")).toEqual({ weekday: { missed: 45, measured: 900 }, weekend: null, window });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("hides a line with both parts null, or not in the file", async () => {
    putDays();
    files["reliability.json"] = reliability;
    const { loadReliability } = await load();
    expect(await loadReliability("909")).toBeNull();
    expect(await loadReliability("999")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["missing", undefined], ["not JSON", RAW], ["another version", { ...reliability, version: 2 }],
    ["another city", { ...reliability, city: "thessaloniki" }], ["no window", { ...reliability, window: null }],
    ["a broken part", { ...reliability, lines: [{ line: "040", weekday: { missed: 5, measured: 0 }, weekend: null }] }],
  ])("counts from the day files when the central file is %s", async (_, body) => {
    putDays();
    if (body !== undefined) files["reliability.json"] = body;
    const { loadReliability } = await load();
    expect(await loadReliability("040")).toEqual(counted);
  });

  it("counts from the day files when the network fails, then asks for the file again", async () => {
    putDays();
    files["reliability.json"] = reliability;
    fail.add("reliability.json");
    const { loadReliability, lineReliability, storedDays } = await load();
    const r = await loadReliability("040");
    expect(r).toEqual(counted);
    expect(r).toMatchObject(lineReliability((await storedDays())!.days, "040"));
    fail.clear();
    expect((await loadReliability("040"))!.window).toEqual(window);
  });

  it("gives the central file's figures when both count the same days", async () => {
    putDays();
    const { loadReliability } = await load();
    const own = await loadReliability("040");
    files["reliability.json"] = { version: 1, city: "athens", window: counted.window, lines: [{ line: "040", weekday: counted.weekday, weekend: counted.weekend }] };
    expect(await (await load()).loadReliability("040")).toEqual(own);
  });

  it("is null when both sources fail, or too few trips were measured", async () => {
    const { loadReliability } = await load();
    fail.add("reliability.json").add("index.json");
    expect(await loadReliability("040")).toBeNull();
    fail.delete("index.json");
    files["index.json"] = { version: 1, latest: "2026-12-21", days: ["2026-12-21"] };
    const d = tripDay("2026-12-21", 1);
    d.trips!.by_line[0].planned = 19;
    files["days/2026-12-21.json"] = d;
    expect(await loadReliability("040")).toBeNull();
  });

  it("asks for nothing in another city", async () => {
    vi.stubGlobal("location", { pathname: "/thessaloniki/", search: "" });
    const { loadReliability } = await load();
    expect(await loadReliability("01")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
