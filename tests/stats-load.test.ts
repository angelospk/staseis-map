import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DayStats } from "../src/lib/stats";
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
