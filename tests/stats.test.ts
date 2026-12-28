import { describe, expect, it } from "vitest";
import type { Schedule } from "../src/lib/timetable";
import { byDayType, complete, gaps, hourBand, hourly, isWeekend, kmh, lineReliability, lineTrends, oftenMissedDepartures, ranking, reliabilityNote, reliabilityParts, tripShare, type TripLine, type DayStats, type LineStats } from "../src/lib/stats";

const line = (id: string, speed: number, hours: number): LineStats =>
  ({ line: id, fixes: 1, vehicles: 1, time_s: hours * 3600, dist_m: (speed / 3.6) * hours * 3600 });

const day = (by_line: LineStats[], fixesPerHour: (h: number) => number = () => 10): DayStats => ({
  version: 1, date: "2026-10-06", tz: "Europe/Athens", generated_at: 0, first_fix: 0, last_fix: 0,
  files: 1, fixes: 0, vehicles: 0, lines: by_line.length, by_line,
  hours: Array.from({ length: 24 }, (_, h) => ({ h, fixes: fixesPerHour(h), vehicles: h, lines: 1, dist_m: h * 100, time_s: h ? 36 : 0 })),
});

describe("kmh", () => {
  it("is null without time", () => {
    expect(kmh(100, 0)).toBeNull();
    expect(kmh(1000, 360)).toBe(10);
  });
});

describe("hourly", () => {
  it("keeps 24 hours; an hour without time has no speed", () => {
    const h = hourly(day([]));
    expect(h).toHaveLength(24);
    expect(h[0]).toEqual({ h: 0, vehicles: 0, kmh: null });
    expect(h[5].kmh).toBeCloseTo(50);
  });
});

describe("ranking", () => {
  it("drops lines under the threshold and sorts both ends", () => {
    const lines = [line("a", 10, 20), line("b", 5, 20), line("c", 30, 20), line("d", 1, 14.9), line("e", 20, 15)];
    const r = ranking(day(lines), 2);
    expect(r.slow.map(x => x.line)).toEqual(["b", "a"]);
    expect(r.fast.map(x => x.line)).toEqual(["c", "e"]);
    expect(r.eligible).toBe(4);
    expect(r.fast[0]).toMatchObject({ line: "c", km: 600, hours: 20 });
    expect(r.fast[0].kmh).toBeCloseTo(30);
  });

  it("never shows a line in both lists, and breaks ties by line id", () => {
    const r = ranking(day([line("b", 10, 20), line("a", 10, 20), line("c", 12, 20)]), 10);
    expect(r.slow.map(x => x.line)).toEqual(["a"]);
    expect(r.fast.map(x => x.line)).toEqual(["c", "b"]);
    expect(ranking(day([]), 10)).toEqual({ slow: [], fast: [], eligible: 0 });
  });
});

// 00:00 and 23:59 on 2026-10-06 in Athens (UTC+3).
const T0 = Date.UTC(2026, 9, 5, 21, 0) / 1000, T24 = T0 + 86_399;
const full = (d: DayStats, first = T0, last = T24): DayStats => ({ ...d, fixes: 1, first_fix: first, last_fix: last });

describe("gaps", () => {
  it("names the hours before the first fix and after the last", () => {
    expect(gaps(full(day([]), T0 + 2 * 3600 + 600))).toEqual([0, 1]);
    expect(gaps(full(day([]), T0, T0 + 21 * 3600))).toEqual([22, 23]);
    expect(gaps({ ...day([]), fixes: 0 })).toHaveLength(24);
  });

  it("names the service hours without any fix", () => {
    expect(gaps(full(day([])))).toEqual([]);
    // Night hours 1-4 are often empty: not a gap.
    expect(gaps(full(day([], h => (h >= 1 && h <= 4 ? 0 : 5))))).toEqual([]);
    expect(gaps(full(day([], h => (h < 12 ? 0 : 5))))).toEqual([5, 6, 7, 8, 9, 10, 11]);
  });

  it("treats citybus.gr days with non-24h overnight shutdowns as complete when span >= 10h", () => {
    // 07:00–20:00 Athens (13h span), empty outside 07–20.
    const normal = full(day([], h => (h >= 7 && h <= 20 ? 5 : 0)), T0 + 7 * 3600, T0 + 20 * 3600);
    expect(gaps(normal, false).length).toBeGreaterThan(0);
    expect(gaps(normal, true)).toEqual([]);
    expect(complete(normal, true)).toBe(true);
    // An interior outage hour between first and last fix is still flagged.
    const outage = full(day([], h => (h >= 7 && h <= 20 && h !== 13 ? 5 : 0)), T0 + 7 * 3600, T0 + 20 * 3600);
    expect(gaps(outage, true)).toEqual([13]);
    expect(complete(outage, true)).toBe(false);
    // A short span (< 10h) is flagged as partial.
    const short = full(day([], h => (h >= 10 && h <= 16 ? 5 : 0)), T0 + 10 * 3600, T0 + 16 * 3600);
    expect(gaps(short, true).length).toBeGreaterThan(0);
    expect(complete(short, true)).toBe(false);
  });
});

// Long-term helpers: complete days of known hours and lines.
const ld = (date: string, kmhAt: (h: number) => number | null, vehicles = 100, by_line: LineStats[] = []): DayStats => full({
  ...day(by_line),
  date,
  hours: Array.from({ length: 24 }, (_, h) => {
    const v = kmhAt(h);
    return { h, fixes: 10, vehicles, lines: 1, time_s: v == null ? 0 : 3600, dist_m: v == null ? 0 : v * 1000 };
  }),
});

describe("complete / isWeekend", () => {
  it("a day with gaps is not complete", () => {
    expect(complete(ld("2026-10-07", () => 10))).toBe(true);
    expect(complete(full(day([]), T0 + 12 * 3600))).toBe(false);
  });
  it("Saturday and Sunday are the weekend", () => {
    expect(["2026-10-09", "2026-10-10", "2026-10-11", "2026-10-12"].map(isWeekend)).toEqual([false, true, true, false]);
  });
});

describe("hourBand", () => {
  it("pools sums per hour, never a mean of means; min-max of the days", () => {
    const a = ld("2026-10-07", h => (h === 3 ? null : 10));
    // Day b: hour 8 has 3x the time of day a at 20 km/h; pooled = (10*1 + 20*3) / 4 = 17.5.
    const b = ld("2026-10-08", () => 20);
    b.hours[8] = { ...b.hours[8], time_s: 3 * 3600, dist_m: 3 * 20_000 };
    const band = hourBand([a, b]);
    expect(band).toHaveLength(24);
    expect(band[8].kmh).toBeCloseTo(17.5);
    expect(band[8]).toMatchObject({ min: 10, max: 20, n: 2 });
    expect(band[3]).toMatchObject({ kmh: 20, min: 20, max: 20, n: 1 });
    expect(hourBand([])[0]).toEqual({ h: 0, kmh: null, min: null, max: null, n: 0 });
  });
});

describe("byDayType", () => {
  it("splits weekdays from the weekend; vehicles a plain mean, speed pooled", () => {
    const t = byDayType([
      ld("2026-10-08", () => 10, 100), ld("2026-10-09", () => 20, 200),
      ld("2026-10-10", () => 30, 50),
    ]);
    expect(t.weekday.days).toBe(2);
    expect(t.weekend.days).toBe(1);
    expect(t.weekday.hours[9]).toMatchObject({ h: 9, vehicles: 150 });
    expect(t.weekday.hours[9].kmh).toBeCloseTo(15);
    expect(t.weekend.hours[9].vehicles).toBe(50);
    expect(t.weekend.hours[9].kmh).toBeCloseTo(30);
    expect(byDayType([]).weekend).toEqual({ days: 0, hours: expect.any(Array) });
    expect(byDayType([]).weekend.hours[0]).toEqual({ h: 0, vehicles: null, kmh: null });
  });
});

describe("lineTrends", () => {
  // Weekdays 07, 08, 09 (Wed-Fri), weekend 10, 11, Monday 12 the latest.
  const days = (latest: LineStats[]) => [
    ld("2026-10-07", () => 10, 100, [line("a", 20, 20), line("b", 10, 20), line("c", 15, 20), line("thin", 10, 20)]),
    ld("2026-10-08", () => 10, 100, [line("a", 20, 20), line("b", 20, 60), line("c", 15, 20)]),
    ld("2026-10-10", () => 10, 100, [line("a", 99, 20), line("b", 99, 20), line("c", 99, 20)]),
    ld("2026-10-12", () => 10, 100, latest),
  ];

  it("compares the latest day with the earlier days of its type, pooled", () => {
    const r = lineTrends(days([line("a", 10, 20), line("b", 22.5, 20), line("c", 15, 20), line("thin", 5, 14)]), 5)!;
    expect(r).toMatchObject({ date: "2026-10-12", weekend: false, baseDays: 2, eligible: 3 });
    // a: 20 -> 10 = -50 %. b: base (10*20 + 20*60) / 80 = 17.5 -> 22.5. c: no change, in neither list.
    expect(r.slower.map(x => x.line)).toEqual(["a"]);
    expect(r.slower[0].change).toBeCloseTo(-0.5);
    expect(r.faster.map(x => x.line)).toEqual(["b"]);
    expect(r.faster[0].base).toBeCloseTo(17.5);
    expect(r.faster[0].kmh).toBeCloseTo(22.5);
  });

  it("orders by change and keeps n", () => {
    const r = lineTrends(days([line("a", 18, 20), line("b", 1, 20), line("c", 14, 20)]), 2)!;
    expect(r.slower.map(x => x.line)).toEqual(["b", "a"]);
    expect(lineTrends(days([line("a", 18, 20), line("b", 1, 20), line("c", 14, 20)]), 1)!.slower.map(x => x.line)).toEqual(["b"]);
  });

  it("is null with fewer than 2 earlier days of the same type", () => {
    const d = days([]);
    expect(lineTrends(d.slice(0, 3), 5)).toBeNull(); // latest Saturday, no earlier weekend day
    expect(lineTrends([d[0], d[3]], 5)).toBeNull();
  });
});

describe("tripShare", () => {
  const tl = (line: string, planned: number, run: number, missed: number, unmeasured = 0): TripLine =>
    ({ line, planned, run, partial: planned - run - missed - unmeasured, missed, unmeasured, missed_trips: null });

  it("is null for a day without trips, or with no measured trip", () => {
    expect(tripShare(day([]))).toBeNull();
    const none = { gtfs: "g", gtfs_expired: false, min_coverage: 0.5, planned: 3, run: 0, partial: 0, missed: 0, unmeasured: 3, by_line: [] };
    expect(tripShare({ ...day([]), trips: none })).toBeNull();
  });

  it("shares the run trips of the measured ones and lists the lines that missed most", () => {
    const by_line = [tl("040", 100, 80, 15), tl("Α1", 100, 98, 2), tl("Χ96", 10, 2, 8), tl("550", 60, 30, 20, 10), tl("Β2", 40, 40, 0),
      tl("122Θ", 52, 0, 52)];
    const trips = { gtfs: "2026-07-08", gtfs_expired: true, min_coverage: 0.5, planned: 310, run: 250, partial: 5, missed: 45, unmeasured: 10, by_line };
    const s = tripShare({ ...day([]), trips }, 3)!;
    expect(s.share).toBeCloseTo(250 / 300);
    expect(s).toMatchObject({ run: 250, measured: 300, expired: true, gtfs: "2026-07-08", unseen: 1 });
    // Χ96 has too few trips to rank (MIN_LINE_TRIPS); 550 missed 20 of 50 measured; Β2 missed none;
    // 122Θ was never seen at all (no service that day, or a timetable that changed): counted, not ranked.
    expect(s.worst).toEqual([{ line: "550", missed: 20, measured: 50 }, { line: "040", missed: 15, measured: 100 }, { line: "Α1", missed: 2, measured: 100 }]);
  });

  it("warns about the expired GTFS only for the lines planned from it (rt#99)", () => {
    const base = { gtfs: "2026-07-08", gtfs_expired: true, min_coverage: 0.5, planned: 100, run: 90, partial: 0, missed: 10, unmeasured: 0 };
    const daily = { ...tl("040", 50, 45, 5), schedule_source: "oasa_daily" as const };
    const old = { ...tl("Α1", 50, 45, 5), schedule_source: "gtfs" as const };
    // A day before rt#99 has no schedule_source: planned from the GTFS.
    expect(tripShare({ ...day([]), trips: { ...base, by_line: [tl("040", 100, 90, 10)] } })).toMatchObject({ expired: true, source: "gtfs", gtfsLines: 1 });
    expect(tripShare({ ...day([]), trips: { ...base, schedule_source: "oasa_daily", by_line: [daily] } })).toMatchObject({ expired: false, source: "oasa_daily", gtfsLines: 0 });
    expect(tripShare({ ...day([]), trips: { ...base, schedule_source: "mixed", by_line: [daily, old] } })).toMatchObject({ expired: true, source: "mixed", gtfsLines: 1 });
    // A valid GTFS is no warning, whatever the source.
    expect(tripShare({ ...day([]), trips: { ...base, gtfs_expired: false, by_line: [old] } })).toMatchObject({ expired: false });
  });
});

describe("oftenMissedDepartures", () => {
  const schedule: Schedule = {
    line: "040", date: "2026-12-24", expired: false, source: "oasa-daily",
    directions: [{ direction: 0, headsign: "Σύνταγμα", departures: [{ t: "14:30", trip: "x", seen: false }, { t: "15:00", trip: "y" }] }],
  };
  const dates = ["2026-12-23", "2026-12-22", "2026-12-21", "2026-12-18", "2026-12-17"];
  const days = dates.map((date, i) => ({
    ...day([]), date, fixes: 240, first_fix: (Date.parse(`${date}T00:00:00Z`) - 2 * 3600_000) / 1000, last_fix: (Date.parse(`${date}T00:00:00Z`) - 2 * 3600_000 + 23 * 3600_000) / 1000,
    trips: { gtfs: "g", gtfs_expired: false, min_coverage: .5, planned: 100, run: 90, partial: 5, missed: 5, unmeasured: 0,
      by_line: [{ line: "040", planned: 20, run: 15, partial: 5, missed: 0, unmeasured: 0, missed_trips: i === 4 ? ["go 15:00"] : ["go 14:30"] , schedule_source: "oasa_daily" as const }] },
  })) as DayStats[];

  it("flags a future departure missed on four of five usable weekdays", () => {
    expect(days.every(d => complete(d))).toBe(true);
    expect(oftenMissedDepartures(days, "040", schedule, Date.parse("2026-12-24T10:00:00Z"))).toEqual([{ direction: 0, time: "14:30" }]);
  });

  it("does not warn on weekends or for a departure already past", () => {
    expect(oftenMissedDepartures(days, "040", schedule, Date.parse("2026-12-26T10:00:00Z"))).toEqual([]);
    expect(oftenMissedDepartures(days, "040", schedule, Date.parse("2026-12-24T15:01:00Z"))).toEqual([]);
  });
});

describe("lineReliability", () => {
  it("keeps weekday and weekend totals and skips stale or incomplete days", () => {
    const make = (date: string, missed: number, source: "oasa_daily" | "gtfs" = "oasa_daily"): DayStats => ({
      ...day([]), date, fixes: 240, first_fix: (Date.parse(`${date}T00:00:00Z`) - 2 * 3600_000) / 1000, last_fix: (Date.parse(`${date}T00:00:00Z`) - 2 * 3600_000 + 23 * 3600_000) / 1000,
      trips: { gtfs: "g", gtfs_expired: false, min_coverage: .5, planned: 100, run: 90 - missed, partial: 0, missed, unmeasured: 0,
        by_line: [{ line: "040", planned: 20, run: 18 - missed, partial: 0, missed, unmeasured: 0, missed_trips: null, schedule_source: source }] },
    });
    expect(lineReliability([
      make("2026-12-21", 2), make("2026-12-22", 1), make("2026-12-19", 3), make("2026-12-18", 2),
      make("2026-12-20", 2, "gtfs"), { ...make("2026-12-17", 2), fixes: 0 },
    ], "040")).toEqual({ weekday: { missed: 5, measured: 60 }, weekend: { missed: 3, measured: 20 } });
    const bad = make("2026-12-21", 2);
    bad.trips!.by_line[0] = { ...bad.trips!.by_line[0], planned: 20, run: 1, partial: 5, missed: 25, unmeasured: 0 };
    expect(lineReliability([bad], "040")).toEqual({ weekday: null, weekend: null });
  });
});

describe("reliability copy", () => {
  it("names each part that has data", () => {
    expect(reliabilityParts({ weekday: { missed: 87, measured: 1240 }, weekend: { missed: 31, measured: 300 } })).toEqual([
      { name: "καθημερινές", pct: "7%", of: "(87/1240)" }, { name: "Σαββατοκύριακα", pct: "10%", of: "(31/300)" }]);
    expect(reliabilityParts({ weekday: null, weekend: { missed: 31, measured: 300 } }).map(p => p.name)).toEqual(["Σαββατοκύριακα"]);
  });
  it("tells the window and the days used", () => {
    expect(reliabilityNote({ from: "2026-11-29", to: "2026-12-26", used_days: 24 })).toBe("29/11–26/12 · 24 πλήρεις μέρες. Μπορεί να έλειπε μόνο το GPS.");
    expect(reliabilityNote({ from: "2026-12-05", to: "2027-01-01", used_days: 1 })).toBe("05/12–01/01 · 1 πλήρης μέρα. Μπορεί να έλειπε μόνο το GPS.");
  });
});
