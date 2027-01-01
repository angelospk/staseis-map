import { describe, expect, it } from "vitest";
import { boardStops, liveAdjust, rankLive, type Arrival } from "../src/lib/liveFirst";
import { planTight, timeBreakdown, timeBreakdownText, type Itinerary, type PlanLeg, type PlanSummary } from "../src/lib/plan";

const NOW = 1_000_000;
const min = (n: number) => NOW + n * 60;
const at = (stop: string | null) => ({ stop, lat: 0, lon: 0 });
const walk = (from: string | null, to: string | null, dep: number, mins: number): PlanLeg =>
  ({ kind: "walk", from: at(from), to: at(to), depart_at: min(dep), arrive_at: min(dep + mins), distance_m: 100, shape: [] });
const ride = (line: string, mode: string, from: string, to: string, dep: number, mins: number, extra: Partial<PlanLeg> = {}): PlanLeg =>
  ({ kind: "ride", line, mode, headsign: "ΤΕΡΜΑ", run: `${line}:run:${dep}`, from: at(from), to: at(to), depart_at: min(dep), arrive_at: min(dep + mins), source: "timetable", shape: [], ...extra });
const trip = (...legs: PlanLeg[]): Itinerary => {
  const depart_at = legs[0].depart_at, arrive_at = legs.at(-1)!.arrive_at;
  const rides = legs.filter(l => l.kind === "ride");
  return { depart_at, arrive_at, duration_s: arrive_at - depart_at, transfers: rides.length - 1, walk_m: 200, modes: rides.map(r => r.mode!), legs };
};
const live = (line: string, inMin: number, extra: Partial<Arrival> = {}): Arrival =>
  ({ line, at: min(inMin), source: "live", run: "other-run", headsign: "ΤΕΡΜΑ", ...extra });

describe("liveAdjust", () => {
  const simple = () => trip(walk(null, "s1", 10, 5), ride("oasa:3", "bus", "s1", "s2", 15, 20), walk("s2", null, 35, 4));

  it("keeps a confirmed departure when the board shows the bus arriving a minute earlier", () => {
    const confirmed = simple();
    const bus = confirmed.legs[1];
    bus.source = "live";
    const board = { s1: [live("oasa:3", 14, { run: bus.run })] };
    const [it] = liveAdjust([confirmed], board, NOW);
    expect(it.legs[1]).toMatchObject({ source: "live", depart_at: min(15), run: bus.run });
    expect(boardStops([confirmed])).toEqual([]);
    expect(boardStops([confirmed], true)).toEqual(["s1"]);
    const [later] = liveAdjust([confirmed], { s1: [live("oasa:3", 19, { run: bus.run })] }, NOW, true);
    expect(later.legs[1]).toMatchObject({ source: "live", depart_at: min(19) });
    const [lost] = liveAdjust([confirmed], { s1: [] }, NOW, true);
    expect(lost.legs[1].source).toBe("timetable");
  });

  it("does not give a later confirmed run to the earlier timetable card at the same stop", () => {
    const later = trip(ride("oasa:3", "bus", "s1", "s2", 21, 20, { source: "live", run: "tracked" }));
    const [first, second] = liveAdjust([simple(), later], { s1: [live("oasa:3", 20, { run: "tracked" })] }, NOW);
    expect(first.legs[1].source).toBe("timetable");
    expect(second.legs[0]).toMatchObject({ source: "live", depart_at: min(21) });
    const [previous, updated] = liveAdjust([simple(), later], { s1: [live("oasa:3", 24, { run: "tracked" })] }, NOW, true);
    expect(previous.legs[1].source).toBe("timetable");
    expect(updated.legs[0]).toMatchObject({ source: "live", depart_at: min(24) });
  });

  it("recognises the same OASA run with and without the daily departure suffix", () => {
    const later = trip(ride("oasa:3", "bus", "s1", "s2", 21, 20, { source: "live", run: "oasa:run:T01@2330:2026-12-28" }));
    const [first] = liveAdjust([simple(), later], { s1: [live("oasa:3", 20, { run: "oasa:run:T01:2026-12-28" })] }, NOW);
    expect(first.legs[1].source).toBe("timetable");
    const early = trip(ride("oasa:3", "bus", "s1", "s2", 10, 20, { source: "live", run: "oasa:run:T01@2319:2026-12-28" }));
    const updated = liveAdjust([early, later], { s1: [live("oasa:3", 9, { run: "oasa:run:T01:2026-12-28" })] }, NOW, true);
    expect(updated.map(it => it.legs[0].source)).toEqual(["live", "timetable"]);
  });

  it("keeps a confirmed ride when another leg changes but drops an unreachable confirmation", () => {
    const both = trip(ride("oasa:3", "bus", "s1", "s2", 10, 10),
      ride("oasa:9", "bus", "s2", "s3", 22, 10, { source: "live" }));
    const [ok] = liveAdjust([both], { s1: [live("oasa:3", 11)] }, NOW);
    expect(ok.legs[1]).toMatchObject({ source: "live", depart_at: min(22) });
    const [late] = liveAdjust([both], { s1: [live("oasa:3", 12.5)] }, NOW);
    expect(late.legs[1]).toMatchObject({ source: "timetable", missed: true });
    const [next] = liveAdjust([both], { s1: [live("oasa:3", 12.5)], s2: [live("oasa:9", 25)] }, NOW);
    expect(next.legs[1]).toMatchObject({ source: "live", depart_at: min(25) });
    expect(next.legs[1].missed).toBeUndefined();
  });

  it("keeps polling the initial stops and does not lose a confirmation outside the request cap", () => {
    const earlier = Array.from({ length: 16 }, (_, i) =>
      trip(ride("oasa:3", "bus", "x" + i, "s2", 10 + i, 5, { source: "live" })));
    const all = [...earlier, simple()];
    expect(boardStops(all, true).slice(0, 16)).toContain("s1");
    const updated = liveAdjust(all, { s1: [] }, NOW, true);
    expect(updated[15].legs[0].source).toBe("live");
  });

  it("assigns a shared daily id only to the closest departure, including timetable legs", () => {
    const daily = (time: number, suffix: string, source: string) => trip(ride("oasa:3", "bus", "s1", "s2", time, 10,
      { source, run: `oasa:run:T01@${suffix}:2026-12-28` }));
    const first = daily(5, "2325", "live"), last = daily(10, "2330", "live");
    const row = (n: number) => live("oasa:3", n, { run: "oasa:run:T01:2026-12-28" });
    const updated = liveAdjust([first, last], { s1: [row(9)] }, NOW, true);
    expect(updated.map(it => it.legs[0].source)).toEqual(["timetable", "live"]);
    expect(updated[1].depart_at).toBe(min(9));
    const scheduled = daily(10, "2330", "timetable");
    const reversed = liveAdjust([first, scheduled], { s1: [row(9)] }, NOW, true);
    expect(reversed.map(it => it.legs[0].source)).toEqual(["timetable", "live"]);
    expect(reversed[1].depart_at).toBe(min(9));
    const earlier = daily(5, "2325", "timetable");
    const original = liveAdjust([earlier, last], { s1: [row(4)] }, NOW);
    expect(original.map(it => it.depart_at)).toEqual([min(4), min(10)]);
    const two = liveAdjust([earlier, last], { s1: [row(9), row(4)] }, NOW, true);
    expect(two.map(it => it.depart_at)).toEqual([min(4), min(9)]);
  });

  it("recovers a delayed connection even with the same run and warns when it moves out of reach", () => {
    const it = trip(ride("oasa:3", "bus", "s1", "s2", 10, 10),
      ride("oasa:9", "bus", "s2", "s3", 22, 10, { source: "live", run: "confirmed" }));
    const transfer = (n: number) => live("oasa:9", n, { run: "confirmed" });
    const [later] = liveAdjust([it], { s1: [live("oasa:3", 12.5)], s2: [transfer(25)] }, NOW);
    expect(later.legs[1]).toMatchObject({ source: "live", depart_at: min(25) });
    const [early] = liveAdjust([it], { s1: [live("oasa:3", 11)], s2: [transfer(20)] }, NOW, true);
    expect(early.legs[1]).toMatchObject({ source: "timetable", missed: true });
    const [replacement] = liveAdjust([it], { s1: [live("oasa:3", 12.5)], s2: [transfer(22), transfer(25)] }, NOW);
    expect(replacement.legs[1]).toMatchObject({ source: "live", depart_at: min(25) });
  });

  it("lets a refreshed departure expire when it moves out of walking range", () => {
    const it = simple();
    const bus = it.legs[1];
    bus.source = "live";
    const [gone] = liveAdjust([it], { s1: [live("oasa:3", 3, { run: bus.run })] }, NOW, true);
    expect(gone.depart_at).toBe(min(-2));
    expect(gone.legs[0].arrive_at).toBe(gone.legs[1].depart_at);
    expect(gone.legs[1].source).toBe("timetable");
  });

  it("takes the live bus of the line at the boarding stop, whatever its run", () => {
    const [it] = liveAdjust([simple()], { s1: [live("oasa:3", 8)] }, NOW);
    const bus = it.legs[1];
    expect(bus).toMatchObject({ source: "live", depart_at: min(8), arrive_at: min(28) });
    expect(it.depart_at).toBe(min(3));      // the walk ends when the bus comes
    expect(it.arrive_at).toBe(min(32));
    expect(it.duration_s).toBe(29 * 60);
    expect(it.key).toBe(`${min(10)}-${min(39)}-0`);   // the planner's own times: stable while the bus moves
  });

  it("clamps the first leg to now when a live bus leaves the walk start in the past, keeping the breakdown", () => {
    // Five-minute walk with the live bus arriving in four and a half minutes: the walk would start 30 s ago.
    const [it] = liveAdjust([simple()], { s1: [{ ...live("oasa:3", 8), at: NOW + 270 }] }, NOW);
    expect(it.depart_at).toBe(NOW);
    expect(it.legs[0]).toMatchObject({ depart_at: NOW, arrive_at: NOW + 270 });
    expect(it.duration_s).toBe(it.arrive_at - NOW);
    const times = timeBreakdown(it)!;
    expect(times).toEqual({ walk: 270 + 240, wait: 0, ride: 20 * 60 });
    expect(times.walk + times.wait + times.ride).toBe(it.duration_s);
    expect(timeBreakdownText(times, Math.round(it.duration_s / 60))).toBe("Περπάτημα 9′ · Αναμονή 0′ · Διαδρομή 20′");
  });

  it("skips a live bus the walk cannot reach, and one for another direction", () => {
    const [it] = liveAdjust([simple()], { s1: [live("oasa:3", 2), live("oasa:3", 6, { headsign: "ΑΛΛΟΥ" }), live("oasa:3", 12)] }, NOW);
    expect(it.legs[1].depart_at).toBe(min(12));
  });

  it("does not use a directed live arrival when the planned direction is missing", () => {
    const it0 = trip(walk(null, "s1", 10, 5), ride("oasa:3", "bus", "s1", "s2", 15, 20, { headsign: undefined }));
    const [it] = liveAdjust([it0], { s1: [live("oasa:3", 16, { headsign: "ΑΛΛΟΥ" })] }, NOW);
    expect(it.legs[1]).toMatchObject({ source: "timetable", depart_at: min(15) });
  });

  it("keeps the timetable without a live bus, or with only one far later", () => {
    expect(liveAdjust([simple()], {}, NOW)[0].legs[1]).toMatchObject({ source: "timetable", depart_at: min(15) });
    expect(liveAdjust([simple()], { s1: [live("oasa:3", 8, { status: "cancelled" })] }, NOW)[0].legs[1].source).toBe("timetable");
    expect(liveAdjust([simple()], { s1: [live("oasa:3", 50)] }, NOW)[0].legs[1]).toMatchObject({ source: "timetable", depart_at: min(15) });
    expect(liveAdjust([simple()], { s1: [{ ...live("oasa:3", 8), source: "timetable" }] }, NOW)[0].legs[1].source).toBe("timetable");
  });

  it("takes a corridor line that comes first, and names it", () => {
    const it0 = trip(walk(null, "s1", 10, 5), ride("oasa:3", "bus", "s1", "s2", 15, 20, { alt_lines: ["oasa:5"] }));
    const [it] = liveAdjust([it0], { s1: [live("oasa:3", 20), live("oasa:5", 9)] }, NOW);
    expect(it.legs[1]).toMatchObject({ line: "oasa:5", alt_lines: ["oasa:3"], depart_at: min(9), source: "live" });
  });
  it("updates headsign and run from the chosen alt-line arrival when present", () => {
    const it0 = trip(walk(null, "s1", 10, 5), ride("oasa:3", "bus", "s1", "s2", 15, 20, {
      alt_lines: ["oasa:5"], headsign: "ΤΕΡΜΑ", run: "old-run",
    }));
    const [it] = liveAdjust([it0], { s1: [live("oasa:5", 9, { headsign: "Τέρμα", run: "live-run-5" })] }, NOW);
    expect(it.legs[1]).toMatchObject({ line: "oasa:5", alt_lines: ["oasa:3"], headsign: "Τέρμα", run: "live-run-5" });
    const [bare] = liveAdjust([it0], { s1: [{ ...live("oasa:5", 9), headsign: null, run: null }] }, NOW);
    expect(bare.legs[1]).toMatchObject({ line: "oasa:5", headsign: "ΤΕΡΜΑ", run: "old-run" });
  });

  it("clamps a leading walk that a live bus just before now pulls into the past", () => {
    const walkIn: PlanLeg = { ...walk(null, "s1", 0, 0), depart_at: NOW - 50, arrive_at: NOW - 20 };
    const bus: PlanLeg = {
      ...ride("oasa:3", "bus", "s1", "s2", 0, 20),
      depart_at: NOW - 20, arrive_at: NOW - 20 + 20 * 60,
    };
    const walkOut: PlanLeg = {
      ...walk("s2", null, 0, 4),
      depart_at: NOW - 20 + 20 * 60, arrive_at: NOW - 20 + 20 * 60 + 240,
    };
    const it0 = trip(walkIn, bus, walkOut);
    const [it] = liveAdjust([it0], { s1: [{ line: "oasa:3", at: NOW - 20, source: "live", run: "r", headsign: "ΤΕΡΜΑ" }] }, NOW);
    expect(it.depart_at).toBe(NOW);
    expect(it.legs[0].depart_at).toBe(it.depart_at);
    expect(it.legs[0].arrive_at).toBeGreaterThanOrEqual(it.legs[0].depart_at);
    const times = timeBreakdown(it);
    expect(times).not.toBeNull();
    expect(times!.walk + times!.wait + times!.ride).toBe(it.duration_s);
  });

  it("gives each later planned trip on the same path the next live bus", () => {
    const later = trip(walk(null, "s1", 30, 5), ride("oasa:3", "bus", "s1", "s2", 35, 20), walk("s2", null, 55, 4));
    const out = liveAdjust([later, simple()], { s1: [live("oasa:3", 8), live("oasa:3", 24)] }, NOW);
    expect(out.map(i => i.legs[1].depart_at)).toEqual([min(24), min(8)]);   // the input order stays
  });

  it("counts boardings, not walks, when assigning a single bus to successive trips", () => {
    const later = trip(ride("oasa:3", "bus", "s1", "s2", 20, 20));
    const [a, b] = liveAdjust([simple(), later], { s1: [live("oasa:3", 16)] }, NOW);
    expect(a.legs[1].source).toBe("live");
    expect(b.legs[0]).toMatchObject({ source: "timetable", depart_at: min(20) });
  });

  it("does not shift a live connection into reach when the first bus was just due", () => {
    const two = trip(walk(null, "s1", 0, 0.5), ride("oasa:3", "bus", "s1", "s2", 0.5, 5),
      ride("oasa:9", "bus", "s2", "s3", 7, 5));
    const [it] = liveAdjust([two], { s1: [live("oasa:3", -0.25)], s2: [live("oasa:9", 5), live("oasa:9", 7)] }, NOW);
    expect(it.legs[1]).toMatchObject({ depart_at: min(0.5), arrive_at: min(5.5) });
    expect(it.legs[2]).toMatchObject({ source: "live", depart_at: min(7) });
  });

  it("moves the change on: the next live bus after the rider gets there, or the train", () => {
    const two = trip(walk(null, "s1", 10, 5), ride("oasa:3", "bus", "s1", "s2", 15, 10), walk("s2", "m1", 25, 2),
      ride("stasy:M1", "metro", "m1", "m2", 28, 10), walk("m2", "s3", 38, 2), ride("oasa:9", "bus", "s3", "s4", 42, 10));
    const [it] = liveAdjust([two], { s1: [live("oasa:3", 22)], s3: [live("oasa:9", 40), live("oasa:9", 49)] }, NOW);
    expect(it.legs[3].depart_at).toBe(min(34));   // 32 at the stop + 2 walk: the planned train has left
    expect(it.legs[5]).toMatchObject({ depart_at: min(49), source: "live" });
    expect(it.arrive_at).toBe(min(59));
  });

  it("does not take a transfer bus that leaves before the rider reaches the stop", () => {
    const two = trip(walk(null, "s1", 10, 5), ride("oasa:3", "bus", "s1", "s2", 15, 10), walk("s2", "s3", 25, 2),
      ride("oasa:9", "bus", "s3", "s4", 30, 10));
    const [it] = liveAdjust([two], { s1: [live("oasa:3", 15)], s3: [live("oasa:9", 26)] }, NOW);
    expect(it.legs[3]).toMatchObject({ source: "timetable", depart_at: min(30) });
    expect(it.legs[3].missed).toBeUndefined();
  });

  it("flags a bus missed by 30 seconds after a live delay and accepts a reachable replacement", () => {
    const two = trip(walk(null, "s1", 10, 5), ride("oasa:3", "bus", "s1", "s2", 15, 10), walk("s2", "s3", 25, 2),
      ride("oasa:9", "trolley", "s3", "s4", 30, 10));
    const boards = { s1: [live("oasa:3", 18.5)], s3: [live("oasa:9", 30)] };
    const [it] = liveAdjust([two], boards, NOW);
    expect(it.legs[3]).toMatchObject({ source: "timetable", missed: true });
    boards.s3.push(live("oasa:9", 30.5));
    const [next] = liveAdjust([two], boards, NOW);
    expect(next.legs[3]).toMatchObject({ source: "live", depart_at: min(30.5) });
    expect(next.legs[3].missed).toBeUndefined();
  });

  it("keeps the timetable-only transfer grace window", () => {
    const two = trip(walk(null, "s1", 10, 5), ride("oasa:3", "bus", "s1", "s2", 15, 10), walk("s2", "s3", 25, 2),
      ride("oasa:9", "bus", "s3", "s4", 26, 10));
    const [it] = liveAdjust([two], {}, NOW);
    expect(it.legs[3]).toMatchObject({ source: "timetable", depart_at: min(27) });
    expect(it.legs[3].missed).toBeUndefined();
  });

  it("keeps the suburban transfer grace window", () => {
    const two = trip(walk(null, "s1", 10, 5), ride("oasa:3", "bus", "s1", "s2", 15, 10), walk("s2", "s3", 25, 2),
      ride("proastiakos:1", "suburban", "s3", "s4", 30, 10));
    const [it] = liveAdjust([two], { s1: [live("oasa:3", 18.5)] }, NOW);
    expect(it.legs[3]).toMatchObject({ source: "timetable", depart_at: min(30.5) });
    expect(it.legs[3].missed).toBeUndefined();
  });

  it("marks a timetable bus the rider can no longer make, and ranks that trip behind", () => {
    const missed = trip(walk(null, "s1", 10, 5), ride("oasa:3", "bus", "s1", "s2", 15, 10), ride("oasa:9", "bus", "s2", "s4", 30, 10));
    const sound = trip(walk(null, "s1", 10, 5), ride("oasa:3", "bus", "s1", "s2", 15, 10), ride("oasa:7", "bus", "s2", "s4", 45, 10));
    const out = liveAdjust([missed, sound], { s1: [live("oasa:3", 28)] }, NOW);
    expect(out[0].legs[2]).toMatchObject({ missed: true, source: "timetable" });
    expect(out[1].legs[2].missed).toBeUndefined();
    expect(rankLive(out)[0].legs[2].line).toBe("oasa:7");
    expect(planTight(out[0], { leaveIn: 10 } as PlanSummary)).toBe("Οριακά: η ανταπόκριση μάλλον χάνεται");
  });

  it("lets a timetable bus that has left expire, also with a tracked bus later in the trip", () => {
    const [alone] = liveAdjust([simple()], {}, min(25));
    expect(alone.depart_at).toBeLessThan(min(25) - 60);
    expect(alone.legs[1].depart_at).toBe(min(15));
    const two = trip(walk(null, "s1", 10, 5), ride("oasa:3", "bus", "s1", "s2", 15, 10), ride("oasa:9", "bus", "s2", "s4", 40, 10));
    const [it] = liveAdjust([two], { s2: [live("oasa:9", 45)] }, min(25));
    expect(it.depart_at).toBeLessThan(min(25) - 60);
  });

  it("marks a suburban train the late bus misses; the frequent metro is only moved", () => {
    const via = (mode: string) => trip(walk(null, "s1", 10, 5), ride("oasa:3", "bus", "s1", "s2", 15, 10), ride("x:1", mode, "s2", "s4", 28, 10));
    const boards = { s1: [live("oasa:3", 28)] };
    expect(liveAdjust([via("suburban")], boards, NOW)[0].legs[2].missed).toBe(true);
    expect(liveAdjust([via("metro")], boards, NOW)[0].legs[2].missed).toBeUndefined();
    expect(liveAdjust([via("tram")], boards, NOW)[0].legs[2].missed).toBeUndefined();
  });

  it("does not move a change that still works", () => {
    const two = trip(walk(null, "s1", 10, 5), ride("oasa:3", "bus", "s1", "s2", 15, 10), walk("s2", "m1", 25, 2), ride("stasy:M1", "metro", "m1", "m2", 30, 10));
    const [it] = liveAdjust([two], { s1: [live("oasa:3", 13)] }, NOW);
    expect(it.legs[3].depart_at).toBe(min(30));
    expect(it.arrive_at).toBe(min(40));
  });
});

describe("rankLive", () => {
  it("puts a tracked bus ahead of a slightly faster one known only from the timetable", () => {
    const sure = trip(walk(null, "s1", 0, 5), ride("oasa:3", "bus", "s1", "s2", 5, 25));
    const paper = trip(walk(null, "s9", 0, 5), ride("oasa:9", "bus", "s9", "s2", 5, 21));
    const out = liveAdjust([paper, sure], { s1: [live("oasa:3", 5)] }, NOW);
    expect(rankLive(out)[0].legs[1].line).toBe("oasa:3");
  });
  it("does not charge the metro for having no tracker", () => {
    const metro = trip(walk(null, "m1", 0, 5), ride("stasy:M1", "metro", "m1", "m2", 5, 20));
    const bus = trip(walk(null, "s1", 0, 5), ride("oasa:3", "bus", "s1", "s2", 5, 22));
    const out = liveAdjust([bus, metro], { s1: [live("oasa:3", 5)] }, NOW);
    expect(rankLive(out)[0].legs[1].line).toBe("stasy:M1");
  });
});

describe("rankLive far ahead", () => {
  it("ranks a timetable bus behind a slightly slower metro, also far ahead", () => {
    const soon = trip(walk(null, "m1", 40, 5), ride("stasy:M1", "metro", "m1", "m2", 45, 25));
    const bus = trip(walk(null, "s1", 40, 5), ride("oasa:3", "bus", "s1", "s2", 45, 20));
    expect(rankLive(liveAdjust([soon, bus], {}, NOW))[0].legs[1].line).toBe("stasy:M1");
  });
});

describe("boardStops", () => {
  it("every stop where a bus is boarded, once", () => {
    const it0 = trip(walk(null, "s1", 0, 1), ride("oasa:3", "bus", "s1", "s2", 1, 5), ride("stasy:M1", "metro", "m1", "m2", 8, 5), ride("oasa:9", "bus", "s3", "s4", 15, 5));
    expect(boardStops([it0, it0])).toEqual(["s1", "s3"]);
  });
});
