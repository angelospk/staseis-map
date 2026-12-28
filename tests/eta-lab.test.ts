import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { passTime, passesFor, routePasses, predRow, score, scoreShown, shownMinutes, summary, type Fix, type Pred, type Route } from "../lab/eta/eta";
import { load } from "../lab/eta/load";
import { routesOf } from "../lab/eta/routes";

// Points along a north-south street through the stop at (38, 23.7): 1° lat ≈ 111 195 m.
const stop = { lat: 38, lon: 23.7 };
const at = (m: number) => ({ lat: 38 + m / 111195, lon: 23.7 });
const fix = (t: number, m: number, off = 0): Fix => ({ t, lat: at(m).lat, lon: 23.7 + off / 87_600 });

describe("passTime", () => {
  it("a fix within 40 m of the stop is the pass", () => {
    expect(passTime([fix(0, -500), fix(60, -20), fix(120, 300)], stop)).toBe(60);
  });
  it("interpolates between the fix before and the fix after by distance", () => {
    expect(passTime([fix(0, -300), fix(100, 100)], stop)).toBeCloseTo(75, 0);
  });
  it("null while the vehicle has not reached the stop", () => {
    expect(passTime([fix(0, -900), fix(60, -600), fix(120, -300)], stop)).toBeNull();
  });
  it("null on a parallel street 200 m away", () => {
    expect(passTime([fix(0, -300, 200), fix(100, 100, 200)], stop)).toBeNull();
  });
  it("only passes at or after `after` count (loops pass a stop twice)", () => {
    const fixes = [fix(0, -10), fix(100, 500), fix(200, 900), fix(300, 500), fix(400, 10)];
    expect(passTime(fixes, stop)).toBe(0);
    expect(passTime(fixes, stop, 50)).toBe(400);
  });
  it("a bus that waits at the stop (a terminus) passes when it leaves, not when it arrives", () => {
    const fixes = [fix(0, -300), fix(60, -10), fix(180, 5), fix(300, 10), fix(420, 12), fix(560, 15), fix(620, 400)];
    expect(passTime(fixes, stop)).toBe(560);
  });
  it("a short stop inside 40 m is still the arrival", () => {
    expect(passTime([fix(0, -300), fix(60, -10), fix(100, 20), fix(160, 400)], stop)).toBe(60);
  });
  it("a wait that runs to the end of the data has no pass yet", () => {
    expect(passTime([fix(0, -300), fix(60, -10), fix(180, 5), fix(300, 10)], stop)).toBeNull();
  });
  it("a wait with a gap in the fixes ends only at a fix outside the stop", () => {
    const fixes = [fix(0, -10), fix(60, 5), fix(120, 10), fix(400, 12)];
    expect(passTime(fixes, stop)).toBeNull();
    expect(passTime([...fixes, fix(460, 400)], stop)).toBe(400);
  });
  it("a wait that began before `after` still counts from its start", () => {
    const fixes = [fix(0, -10), fix(60, 5), fix(120, 10), fix(180, 12), fix(240, 400)];
    expect(passTime(fixes, stop, 100)).toBe(180);
  });
  it("ignores unsorted input order", () => {
    expect(passTime([fix(100, 100), fix(0, -300)], stop)).toBeCloseTo(75, 0);
  });
});

describe("score", () => {
  const p = (q: number, at: number, vehicle = "v1", stop = "s1"): Pred => ({ q, stop, vehicle, at });

  it("error = predicted − actual, bucketed by the real time to arrival", () => {
    const passes = { "s1|v1": [1000] };
    // asked at 700 (5 min before): predicted 1060 → +60 s; asked at 100 (15 min before): predicted 900 → −100 s
    const r = score([p(700, 1060), p(100, 900)], passes, 5000);
    const b5 = r.buckets.find(b => b.label === "5-10′")!;
    const b10 = r.buckets.find(b => b.label === "10-20′")!;
    expect(b5.n).toBe(1);
    expect(b5.median_abs_s).toBe(60);
    expect(b5.within_60).toBe(1);
    expect(b10.n).toBe(1);
    expect(b10.median_abs_s).toBe(100);
    expect(b10.within_60).toBe(0);
    expect(b10.within_120).toBe(1);
    expect(r.matched).toBe(2);
  });

  it("buckets are 0-5′, 5-10′, 10-20′, 20′+ and medians are over |error|", () => {
    const passes = { "s1|v1": [600] };
    const r = score([p(500, 530), p(510, 600), p(520, 400)], passes, 5000); // errors −70, 0, −200 → |.| 70, 0, 200
    expect(r.buckets.map(b => b.label)).toEqual(["0-5′", "5-10′", "10-20′", "20′+"]);
    expect(r.buckets[0].n).toBe(3);
    expect(r.buckets[0].median_abs_s).toBe(70);
    expect(r.buckets[0].mean_s).toBeCloseTo(-90, 5); // signed: negative = we said earlier than it came
  });

  it("uses the first pass after the question (minus 60 s grace), not an earlier one", () => {
    const passes = { "s1|v1": [100, 3000] };
    const r = score([p(2000, 3100), p(2900, 3100)], passes, 9000);
    expect(r.matched).toBe(2);
    expect(r.buckets.find(b => b.label === "10-20′")!.median_abs_s).toBe(100);
  });

  it("a bus is listed until it passes: a pass long after it left the list belongs to a later trip", () => {
    // listed 1000-1100 (it passed unseen, then dropped off the list); the next pass is its next lap
    const passes = { "s1|v1": [4500] };
    const r = score([p(1000, 1200), p(1060, 1200), p(1100, 1150)], passes, 9000);
    expect(r.matched).toBe(0);
    expect(r.phantom).toBe(3);
  });

  it("a gap of more than 15 min in the listing starts a new trip", () => {
    const passes = { "s1|v1": [1150, 3000] };
    const r = score([p(1000, 1150), p(1100, 1150), p(2700, 3000), p(2900, 3000)], passes, 9000);
    expect(r.matched).toBe(4);
    expect(r.all.median_abs_s).toBe(0);
  });

  it("a prediction whose vehicle never passes within 20 min of `at` is a phantom", () => {
    const r = score([p(0, 600, "ghost")], {}, 5000);
    expect(r.phantom).toBe(1);
    expect(r.matched).toBe(0);
  });

  it("a run that may still continue after the data ends is unresolved", () => {
    // listed at 1000; data ends at 1700: a listing at 1800 would have extended the run
    const r = score([p(1000, 1300, "ghost")], {}, 1700);
    expect(r.unresolved).toBe(1);
    expect(r.phantom).toBe(0);
  });

  it("a prediction too close to the end of the data is left out, not a phantom", () => {
    const r = score([p(4500, 4800, "ghost")], {}, 5000);
    expect(r.phantom).toBe(0);
    expect(r.unresolved).toBe(1);
  });

  it("counts one row per question even when the same bus is asked about every minute", () => {
    const passes = { "s1|v1": [700] };
    const r = score([p(400, 700), p(460, 700), p(520, 700)], passes, 5000);
    expect(r.matched).toBe(3);
  });
});

describe("score with keep", () => {
  const p = (q: number, at: number, vehicle = "v1", stop = "s1"): Pred => ({ q, stop, vehicle, at });
  it("rows left out still extend the run of the rows that count (a run across midnight)", () => {
    const passes = { "s1|v1": [2000] };
    // counted: the listing at 1000; not counted: the later listings of the same run up to the pass
    const preds = [p(1000, 1900), p(1500, 1950), p(1900, 2000)];
    const r = score(preds, passes, 9000, x => x.q < 1200);
    expect(r.matched).toBe(1);
    expect(r.phantom).toBe(0);
    expect(r.all.median_abs_s).toBe(100);
  });
});

describe("summary (the published weekly accuracy)", () => {
  const p = (q: number, at: number, vehicle = "v1", stop = "s1"): Pred => ({ q, stop, vehicle, at });
  it("keeps the three buckets under 20′, rounds, and counts phantoms as a share", () => {
    const passes = { "s1|v1": [1000] };
    const r = score([p(700, 1060), p(940, 1000), p(100, 900), p(0, 300, "ghost")], passes, 9000);
    const s = summary(r, { from: "2026-10-31", to: "2026-11-06", stops: 5 });
    expect(s).toEqual({
      v: 1, from: "2026-10-31", to: "2026-11-06", stops: 5, preds: 4,
      buckets: [
        { label: "0-5′", n: 1, median_s: 0, within_120: 1 },
        { label: "5-10′", n: 1, median_s: 60, within_120: 1 },
        { label: "10-20′", n: 1, median_s: 100, within_120: 1 },
      ],
      phantom_share: 0.25,
    });
  });
});

// Line 171 at Argyroupoli: north along one side of the road past the opposite stop (30 m from ours),
// 400 m on, a turn, then south past the queried stop.
describe("passesFor along the route", () => {
  const LON = 87_743;   // metres per degree of longitude here
  const pt = (x: number, y: number): [number, number] => [38 + y / 111_195, 23.7 + x / LON];
  const shape = [pt(30, -2000), pt(30, 400), pt(0, 400), pt(0, -2000)];
  const stops = { ours: { lat: 38, lon: 23.7 } };
  const route: Route = { shape, stops: [{ id: "first", s: 0 }, { id: "opposite", s: 2000 }, { id: "ours", s: 2830 }, { id: "last", s: 4830 }] };
  const at = (t: number, x: number, y: number, line = "171"): Fix => ({ t, lat: pt(x, y)[0], lon: pt(x, y)[1], line });
  // 10 m/s: at the opposite stop at t = 200, at the turn at 240, at ours at 283
  const trip = [at(140, 30, -600), at(170, 30, -300), at(200, 30, 0), at(230, 30, 300), at(260, 0, 230), at(290, 0, -70), at(320, 0, -370)];
  const pred = (q: number, line = "171"): Pred => ({ q, at: 283, stop: "ours", vehicle: "v", line });
  const passes = (fixes: Fix[], routes: Record<string, Route[]> = { "171": [route] }, preds = [pred(100)]) =>
    passesFor(preds, { v: fixes }, stops, routes)["ours|v"];

  it("counts the pass of the queried stop, not the earlier one of the opposite stop", () => {
    expect(passes(trip, {})[0]).toBe(200);           // the 40 m circle alone: the wrong side
    const p = passes(trip);
    expect(p).toHaveLength(1);
    expect(p[0]).toBeGreaterThan(278);
    expect(p[0]).toBeLessThan(284);
  });
  it("a bus that stands at the opposite stop has not passed ours, whatever its GPS jitter", () => {
    const standing = [at(200, 28, 0), at(230, 22, 12), at(260, 25, -9), at(290, 18, 8), at(320, 24, -14)];
    expect(passes([...trip.slice(0, 2), ...standing])).toEqual([]);
  });
  it("a short stop on the way in is the arrival, and standing there gives one pass", () => {
    const p = passes([...trip.slice(0, 5), at(283, 0, 2), at(313, 2, -6), at(343, 1, 5), at(373, 0, -300)]);
    expect(p).toHaveLength(1);
    expect(p[0]).toBeLessThan(284);
  });
  it("no pass across a gap of more than 5 min", () => {
    expect(passes([at(0, 0, 300), at(400, 0, -300)])).toEqual([]);
  });
  it("two laps give two passes", () => {
    expect(passes([...trip, ...trip.map(f => ({ ...f, t: f.t + 3600 }))])).toHaveLength(2);
  });
  it("two variants of a line give one pass, and the fixes of another line none", () => {
    expect(passes(trip, { "171": [route, { ...route, stops: route.stops.map(s => ({ ...s, s: s.s + 10 })) }] })).toHaveLength(1);
    expect(passes(trip.map(f => ({ ...f, line: "124" })))).toEqual([]);
  });
  it("a route-less fallback uses only that line's fixes, not another line's same vehicle", () => {
    const mixed = [...trip, { ...at(900, 30, -600), line: "124" }];   // bus also seen on 124, far from the stop
    expect(passes(mixed, {}, [pred(100, "124")])).toEqual([]);
    expect(passes(mixed, {}, [pred(100, "171")])[0]).toBe(200);
  });
  it("the first or last stop of a route keeps the 40 m circle: a pass there is the departure", () => {
    const end: Route = { shape, stops: [{ id: "ours", s: 0 }, { id: "last", s: 4830 }] };
    expect(passes(trip, { "171": [end] })).toEqual(passes(trip, {}));
  });
  it("a line without a route, or old rows without a line, keep the circle", () => {
    expect(passes(trip.map(f => ({ ...f, line: "999" })), {}, [pred(100, "999")])[0]).toBe(200);
    expect(passes(trip, {}, [pred(100, "999")])).toEqual([]);   // never borrow fixes labelled another line
    expect(passes(trip.map(({ line: _, ...f }) => f), { "171": [route] }, [{ q: 100, at: 283, stop: "ours", vehicle: "v" }])[0]).toBe(200);
    expect(passes(trip.map(({ line: _, ...f }) => f), { "171": [route] })).toEqual(passes(trip, {}));
    // Mixed old line-less fixes and explicit other-line fixes: only line-less rows may form the fallback pass.
    const mixed = [...trip.map(({ line: _, ...f }) => f), { ...trip[2], line: "124", t: 500 }];
    expect(passes(mixed, { "171": [route] })).toEqual(passes(trip, {}));
  });
  it("slow small moves still cross the target and are interpolated", () => {
    const pt = (x: number): [number, number] => [38, 23.7 + x / LON];
    const straight = [pt(0), pt(1000)];
    const stop = { lat: 38, lon: 23.7 + 1000 / LON };
    const fix = (t: number, x: number): Fix => ({ t, lat: 38, lon: 23.7 + x / LON });
    const p = routePasses([fix(0, 950), fix(10, 970), fix(20, 990), fix(30, 1010)], straight, 1000, stop);
    expect(p).toHaveLength(1);
    expect(p[0]).toBeGreaterThan(17);   // target 985 is 15 m past 970 of the 20 m step 970->990
    expect(p[0]).toBeLessThan(19);
  });
  it("a standing fix moves the interpolation point and its time together", () => {
    const pt = (x: number): [number, number] => [38, 23.7 + x / LON];
    const straight = [pt(0), pt(1000)];
    const stop = { lat: 38, lon: 23.7 + 500 / LON };
    const fix = (t: number, x: number): Fix => ({ t, lat: 38, lon: 23.7 + x / LON });
    const p = routePasses([fix(0, 450), fix(50, 460), fix(100, 520)], straight, 500, stop);
    expect(p).toHaveLength(1);
    expect(p[0]).toBeGreaterThan(70);   // with the first standing fix's stale place it was 75
    expect(p[0]).toBeLessThan(73);
  });
  it("routesOf reads the server's line file and puts each stop on its own side", () => {
    const f = {
      variants: { "3897": { shape, stops: ["first", "opposite", "ours", "gone", "last"] } },
      stops: Object.fromEntries([["first", pt(30, -2000)], ["opposite", pt(34, 0)], ["ours", pt(-4, 0)], ["last", pt(0, -2000)]]
        .map(([id, p]) => [id, { lat: (p as number[])[0], lon: (p as number[])[1] }])),
    };
    const [r] = routesOf(f);
    expect(r.stops.map(s => s.id)).toEqual(["first", "opposite", "ours", "last"]);
    expect(r.stops[1].s).toBeCloseTo(2000, -1.5);
    expect(r.stops[2].s).toBeCloseTo(2830, -1.5);
  });
});

describe("scoreShown (by the minutes the user sees)", () => {
  const p = (q: number, at: number, more: Partial<Pred> = {}): Pred => ({ q, stop: "s1", vehicle: "v1", line: "171", at, ...more });

  it("shows whole minutes, and «τώρα» (0) under 45 s", () => {
    expect([-20, 0, 44, 45, 89, 90, 330].map(s => shownMinutes(p(1000, 1000 + s)))).toEqual([0, 0, 0, 1, 1, 2, 6]);
  });
  it("groups by the shown minutes, not by the real time to the pass", () => {
    // shown 4′, came after 12′: a 10-20′ row in `score`, a 3-5′ row here
    const r = scoreShown([p(1000, 1240), p(1660, 1700)], { "s1|v1": [1720] }, 9000);
    expect(r.all.map(g => [g.label, g.n])).toEqual([["τώρα", 1], ["1-2′", 0], ["3-5′", 1], ["6-10′", 0], ["11-15′", 0], ["16-20′", 0], ["21′+", 0]]);
    expect(r.all[2].median_s).toBe(480);   // actual − predicted: + = later than we said
  });
  it("gives signed p15, median and p85, and the share inside 2 min", () => {
    // 21 buses shown 5′, errors -100, -90 … +100, then one 300 s late
    const errs = [...Array.from({ length: 21 }, (_, i) => -100 + 10 * i), 300];
    const preds = errs.flatMap((_, i) => [p(1000, 1300, { vehicle: `b${i}` }), p(1590, 1600, { vehicle: `b${i}` })]);   // still listed at 1590
    const passes = Object.fromEntries(errs.map((e, i) => [`s1|b${i}`, [1300 + e]]));
    const g = scoreShown(preds, passes, 9000).all[2];
    expect(g.n).toBe(22);
    expect(g.p15_s).toBeCloseTo(-68.5, 5);
    expect(g.median_s).toBeCloseTo(5, 5);
    expect(g.p85_s).toBeCloseTo(78.5, 5);
    expect(g.within_120).toBeCloseTo(21 / 22, 5);
  });
  it("coverage is the share with a seen pass; a row that is still open does not count", () => {
    const r = scoreShown([p(1000, 1240), p(1000, 1240, { vehicle: "ghost" }), p(8900, 9140, { vehicle: "late" })], { "s1|v1": [1250] }, 9000);
    expect(r.all[2]).toMatchObject({ n: 1, coverage: 0.5 });
    expect(r.all[0]).toMatchObject({ n: 0, coverage: null, median_s: null, within_120: null });
  });
  it("in_range is over the rows that had a range, null without one", () => {
    const passes = { "s1|v1": [1300] };
    expect(scoreShown([p(1000, 1240)], passes, 9000).all[2].in_range).toBeNull();
    const r = scoreShown([p(1000, 1240, { at_low: 1200, at_high: 1300 }), p(1010, 1240, { at_low: 1200, at_high: 1290 }), p(1020, 1240)], passes, 9000);
    expect(r.all[2]).toMatchObject({ n: 3, in_range: 0.5 });
  });
  it("splits by stop, by line and by line at a stop", () => {
    const passes = { "s1|v1": [1240], "s1|v2": [1300], "s2|v1": [1240] };
    const r = scoreShown([p(1000, 1240), p(1000, 1240, { vehicle: "v2", line: "124" }), p(1000, 1240, { stop: "s2" })], passes, 9000);
    expect(Object.keys(r.by_stop).sort()).toEqual(["s1", "s2"]);
    expect(r.by_stop.s1[2].n).toBe(2);
    expect(r.by_line["171"][2].n).toBe(2);
    expect(r.by_line["124"][2].median_s).toBe(60);
    expect(r.by_stop_line["s1 171"][2].n).toBe(1);
  });
});

describe("predRow (what the sampler keeps)", () => {
  const a = { line: "171", vehicle: "v1", at: 1240, position_at: 980, stops_away: 4, distance_m: 1500, trip_id: "t1", delay_s: 60, headsign: "X", eta_s: 240 };
  it("keeps the calibration fields and drops the rest", () => {
    expect(predRow(1000, "s1", a)).toEqual({
      q: 1000, stop: "s1", line: "171", vehicle: "v1", at: 1240, position_at: 980, stops_away: 4, distance_m: 1500, trip_id: "t1", delay_s: 60,
    });
  });
  it("keeps the range and `waiting` when the server sends them", () => {
    expect(predRow(1000, "s1", { ...a, at_low: 1200, at_high: 1290, waiting: true })).toMatchObject({ at_low: 1200, at_high: 1290, waiting: true });
    expect(JSON.parse(JSON.stringify(predRow(1000, "s1", a)))).not.toHaveProperty("at_low");
  });
});

describe("load (resilient JSONL reader)", () => {
  it("skips corrupt JSONL lines and keeps valid predictions and fixes", () => {
    const dir = mkdtempSync(join(tmpdir(), "eta-load-"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      writeFileSync(join(dir, "preds-2026-11-09.jsonl"),
        '{"q":1000,"stop":123,"vehicle":45,"line":"171","at":1240}\n{truncated\n');
      writeFileSync(join(dir, "fixes-2026-11-09.jsonl"),
        'not json\n{"vehicle":"45","t":1010,"lat":38,"lon":23.7,"line":"171"}\n');
      const got = load(dir, "2026-11-09", "2026-11-09");
      expect(got.preds).toHaveLength(1);
      expect(got.preds[0]).toMatchObject({ stop: "123", vehicle: "45", at: 1240 });
      expect(got.fixesByVehicle["45"]).toHaveLength(1);
      expect(got.end).toBe(1010);
      expect(warn).toHaveBeenCalledOnce();
    } finally {
      warn.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
