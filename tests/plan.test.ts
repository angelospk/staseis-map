import { describe, expect, it } from "vitest";
import fixture from "./fixtures/v2/plan.json";
import { rankLive } from "../src/lib/liveFirst";
import { changesText, departAfter, groupCorridorPlans, laterAfter, leaveText, mergePlan, parsePlan, planAlternative, planRetry, planFC, planKey, planChangeWait, planShareText, planSteps, planStops, planSummary, planTight, planUrl, hasRail, otherRoutes, plannerBoardInfo, justMissedWalkingWarning, rideKind, timeBreakdown, timeBreakdownMinutes, timeBreakdownText, walkText, rankPlans, riderScore,
  type Itinerary, type PlanResponse, type PlanSummary } from "../src/lib/plan";

const plan = fixture as unknown as PlanResponse;

// Σύνταγμα → M2 → Ελληνικό, walk 95 m, bus 122 → Σαρωνίδα stop, walk to the end (CONTRACT §9 example).
const twoRides: PlanResponse = {
  ...plan,
  itineraries: [{
    depart_at: 1791185350, arrive_at: 1791188000, duration_s: 2650, transfers: 1, walk_m: 610, modes: ["metro", "bus"],
    legs: [
      { kind: "walk", from: { stop: null, lat: 37.97527, lon: 23.73552 }, to: { stop: "stasy:syn", lat: 37.97527, lon: 23.73552 },
        depart_at: 1791185350, arrive_at: 1791185350, distance_m: 0, shape: [[37.97527, 23.73552], [37.97527, 23.73552]] },
      { kind: "ride", line: "stasy:M2", mode: "metro", headsign: "Ελληνικό", run: "stasy:run:1:2026-10-05",
        from: { stop: "stasy:syn", lat: 37.97527, lon: 23.73552 }, to: { stop: "stasy:ell", lat: 37.8926, lon: 23.7471 },
        depart_at: 1791185400, arrive_at: 1791186400, hops: 10, source: "timetable",
        shape: [[37.97527, 23.73552], [37.9681, 23.729], [37.8926, 23.7471]] },
      { kind: "walk", from: { stop: "stasy:ell", lat: 37.8926, lon: 23.7471 }, to: { stop: "oasa:330032", lat: 37.8921, lon: 23.748 },
        depart_at: 1791186400, arrive_at: 1791186600, distance_m: 95, shape: [[37.8926, 23.7471], [37.8921, 23.748]] },
      { kind: "ride", line: "oasa:122", mode: "bus", headsign: "Σαρωνίδα", run: "oasa:run:x:2026-10-05",
        from: { stop: "oasa:330032", lat: 37.8921, lon: 23.748 }, to: { stop: "oasa:330140", lat: 37.8752, lon: 23.7531 },
        depart_at: 1791186700, arrive_at: 1791187600, hops: 9, source: "timetable",
        shape: [[37.8921, 23.748], [37.884, 23.7502], [37.8752, 23.7531]] },
      { kind: "walk", from: { stop: "oasa:330140", lat: 37.8752, lon: 23.7531 }, to: { stop: null, lat: 37.8739, lon: 23.754 },
        depart_at: 1791187600, arrive_at: 1791188000, distance_m: 515, shape: [[37.8752, 23.7531], [37.8739, 23.754]] },
    ],
  }] as Itinerary[],
  lines: {
    "stasy:M2": { id: "stasy:M2", mode: "metro", label: "M2", name: "Ανθούπολη - Ελληνικό", name_en: null, color: "#e30613", text_color: "#ffffff", source: "stasy" },
    // No label: the id after the source prefix stands in.
    "oasa:122": { id: "oasa:122", mode: "bus", label: null, name: "Σαρωνίδα", name_en: null, color: "#153ce0", text_color: "#ffffff", source: "oasa" },
  },
  stops: {
    "stasy:syn": { id: "stasy:syn", name: "Σύνταγμα", name_en: null, lat: 37.97527, lon: 23.73552, modes: ["metro"], lines: [], source: "stasy" },
    "stasy:ell": { id: "stasy:ell", name: "Ελληνικό", name_en: null, lat: 37.8926, lon: 23.7471, modes: ["metro"], lines: [], source: "stasy" },
    "oasa:330032": { id: "oasa:330032", name: "Ελληνικό (λεωφ.)", name_en: null, lat: 37.8921, lon: 23.748, modes: ["bus"], lines: [], source: "oasa" },
    "oasa:330140": { id: "oasa:330140", name: "Πλατεία", name_en: null, lat: 37.8752, lon: 23.7531, modes: ["bus"], lines: [], source: "oasa" },
  },
};


describe("rankPlans", () => {
  const leg = (mode: string, hops: number) => ({ kind: "ride" as const, mode, hops, line: "oasa:X", from: { stop: "a", lat: 0, lon: 0 }, to: { stop: "b", lat: 0, lon: 0 }, depart_at: 0, arrive_at: 600, shape: [] });
  it("charges transfers and keeps a direct option ahead", () => {
    const direct = { ...plan.itineraries[0], duration_s: 1800, transfers: 0 };
    const transfer = { ...plan.itineraries[0], duration_s: 1500, transfers: 1, legs: [leg("bus", 4), leg("bus", 4)] };
    expect(rankPlans([transfer, direct]).map(x => x.transfers)).toEqual([0, 1]);
    expect(riderScore(transfer, direct.duration_s)).toBe(2460);
  });
  it("demotes a short first bus leg when a direct route exists", () => {
    const direct = { ...plan.itineraries[0], duration_s: 2400, transfers: 0 };
    const short = { ...plan.itineraries[0], duration_s: 2200, transfers: 1, legs: [leg("bus", 2), leg("bus", 5)] };
    expect(rankPlans([short, direct]).map(x => x.transfers)).toEqual([0, 1]);
    expect(riderScore(short, direct.duration_s)).toBe(3760);
  });
  it("keeps a small-saving transfer below direct after live adjustments", () => {
    const direct = { ...plan.itineraries[0], duration_s: 30 * 60, transfers: 0 };
    const transfer = { ...plan.itineraries[0], duration_s: 23 * 60, transfers: 1, legs: [leg("bus", 5), leg("bus", 5)] };
    expect(rankPlans([transfer, direct], it => it.transfers ? -10_000 : 0).map(x => x.transfers)).toEqual([0, 1]);
  });
  it("does not demote a transfer below a direct bus that leaves much later", () => {
    const base = plan.itineraries[0];
    // Direct leaves in 50 min and rides 40 min; transfer leaves now and rides 35 min.
    const direct = { ...base, depart_at: base.depart_at + 50 * 60, arrive_at: base.depart_at + 90 * 60, duration_s: 40 * 60, transfers: 0 };
    const transfer = { ...base, depart_at: base.depart_at, arrive_at: base.depart_at + 35 * 60, duration_s: 35 * 60, transfers: 1, legs: [leg("bus", 5), leg("bus", 5)] };
    expect(rankPlans([direct, transfer])[0]).toBe(transfer);
  });
  it("does not keep a missed direct route above a working transfer", () => {
    const base = plan.itineraries[0];
    const direct = { ...base, duration_s: 30 * 60, transfers: 0, legs: [{ ...leg("bus", 12), missed: true }] };
    const transfer = { ...base, duration_s: 22 * 60, transfers: 1, legs: [leg("bus", 5), leg("bus", 5)] };
    const extra = (it: Itinerary) => it.legs.some(l => l.missed) ? 15 * 60 : 0;
    expect(rankPlans([direct, transfer], extra)[0]).toBe(transfer);
  });
  it("uses a working direct as the anchor and demotes a missed direct below working options", () => {
    const base = plan.itineraries[0];
    const viable = { ...base, duration_s: 30 * 60, transfers: 0, legs: [leg("bus", 12)] };
    const missed = { ...base, duration_s: 28 * 60, transfers: 0, legs: [{ ...leg("bus", 12), missed: true }] };
    const transfer = { ...base, duration_s: 25 * 60, transfers: 1, legs: [leg("bus", 5), leg("bus", 5)] };
    const extra = (it: Itinerary) => it.legs.some(l => l.missed) ? 15 * 60 : 0;
    const ranked = rankPlans([missed, transfer, viable], extra);
    expect(ranked.map(x => x.duration_s)).toEqual([30 * 60, 25 * 60, 28 * 60]);
  });
  it("rankLive keeps a missed direct below a small-saving working transfer", () => {
    const base = plan.itineraries[0];
    const viable = { ...base, duration_s: 30 * 60, transfers: 0, legs: [leg("bus", 12)] };
    const missed = { ...base, duration_s: 28 * 60, transfers: 0, legs: [{ ...leg("bus", 12), missed: true }] };
    const transfer = { ...base, duration_s: 25 * 60, transfers: 1, legs: [leg("bus", 5), leg("bus", 5)] };
    expect(rankLive([missed, transfer, viable]).map(x => x.duration_s)).toEqual([30 * 60, 25 * 60, 28 * 60]);
  });
  it("rankLive keeps a missed transfer connection below working options", () => {
    const base = plan.itineraries[0];
    const direct = { ...base, duration_s: 30 * 60, transfers: 0, legs: [leg("bus", 12)] };
    const working = { ...base, duration_s: 25 * 60, transfers: 1, legs: [leg("bus", 5), leg("bus", 5)] };
    const missed = { ...base, duration_s: 20 * 60, transfers: 1, legs: [leg("bus", 5), { ...leg("bus", 5), missed: true }] };
    expect(rankLive([missed, working, direct]).map(x => x.duration_s)).toEqual([30 * 60, 25 * 60, 20 * 60]);
  });
  it("demotes a transfer that saves exactly eight minutes, but keeps one that saves nine", () => {
    const base = plan.itineraries[0];
    const direct = { ...base, duration_s: 30 * 60, transfers: 0 };
    const exact = { ...base, duration_s: 22 * 60, transfers: 1, legs: [leg("bus", 5), leg("bus", 5)] };
    const better = { ...base, duration_s: 21 * 60, transfers: 1, legs: [leg("bus", 5), leg("bus", 5)] };
    expect(rankPlans([exact, direct], it => it.transfers ? -10_000 : 0).map(x => x.transfers)).toEqual([0, 1]);
    expect(rankPlans([direct, exact], it => it.transfers ? -10_000 : 0).map(x => x.transfers)).toEqual([0, 1]);
    expect(rankPlans([better, direct], it => it.transfers ? -10_000 : 0)[0]).toBe(better);
  });
  it("does not treat a zero-hop first ride as a short bus leg", () => {
    const base = plan.itineraries[0];
    const direct = { ...base, duration_s: 40 * 60, transfers: 0 };
    const zeroHops = { ...base, duration_s: 25 * 60, transfers: 1, legs: [leg("bus", 0), leg("bus", 5)] };
    expect(riderScore(zeroHops, direct.duration_s)).toBe(25 * 60 + 8 * 60);
    expect(rankPlans([direct, zeroHops])[0]).toBe(zeroHops);
  });
  it("charges the wait for a later departure", () => {
    const base = plan.itineraries[0];
    const early = { ...base, depart_at: 1000, arrive_at: 2200, duration_s: 1200, transfers: 0 };
    const later = { ...base, depart_at: 1800, arrive_at: 2300, duration_s: 500, transfers: 0 };
    expect(rankPlans([later, early])[0]).toBe(early);
  });
  it("prefers a close route with less walking", () => {
    const longWalk = { ...plan.itineraries[0], duration_s: 30 * 60, transfers: 0, walk_m: 1400 };
    const shortWalk = { ...plan.itineraries[0], duration_s: 32 * 60, transfers: 0, walk_m: 650 };
    expect(rankPlans([longWalk, shortWalk])[0]).toBe(shortWalk);
  });
});

describe("planUrl", () => {
  // The ends go as the middle of their ~250 m grid cell (as the app's approxPoint), never the exact GPS fix.
  it("sends each end as the middle of its grid cell and asks for 5 options", () => {
    expect(planUrl("https://x.dev", [37.975512, 23.734849], [38.07419, 23.81051]))
      .toBe("https://x.dev/v2/plan?from=37.97625,23.73375&to=38.07375,23.81125&n=5");
  });
  it("gives every point of one cell the same URL", () => {
    expect(planUrl("https://x.dev", [37.97501, 23.73251], [38.0731, 23.8101]))
      .toBe(planUrl("https://x.dev", [37.97749, 23.73499], [38.0749, 23.8124]));
  });
  it("planKey matches the snapped ends and separates neighbouring cells", () => {
    expect(planKey([37.975512, 23.734849])).toBe("37.97625,23.73375");
    expect(planKey([37.97501, 23.73251])).toBe(planKey([37.97749, 23.73499]));
    expect(planKey([37.9799, 23.73])).not.toBe(planKey([37.9801, 23.73]));
  });
  it("rounds `after` down to the minute when given", () => {
    expect(planUrl("https://x.dev", [37.97625, 23.73375], [38.07375, 23.81125], 1791185399))
      .toBe("https://x.dev/v2/plan?from=37.97625,23.73375&to=38.07375,23.81125&n=5&after=1791185340");
  });
});

describe("groupCorridorPlans", () => {
  const mk = (line: string, departAt: number, durationS: number, opts?: {
    fromStop?: string; toStop?: string; fromLat?: number; toLat?: number; transfers?: number; mode?: string; alt_lines?: string[];
  }): Itinerary => ({
    depart_at: departAt,
    arrive_at: departAt + durationS,
    duration_s: durationS,
    transfers: opts?.transfers ?? 0,
    walk_m: 120,
    modes: [opts?.mode ?? "bus"],
    legs: [{
      kind: "ride",
      line,
      mode: opts?.mode ?? "bus",
      headsign: "Σύνταγμα",
      from: { stop: opts?.fromStop ?? "oasa:1001", lat: opts?.fromLat ?? 37.943, lon: 23.647 },
      to: { stop: opts?.toStop ?? "oasa:1002", lat: opts?.toLat ?? 37.975, lon: 23.735 },
      depart_at: departAt,
      arrive_at: departAt + durationS,
      hops: 10,
      shape: [],
      ...(opts?.alt_lines ? { alt_lines: opts.alt_lines } : {}),
    }],
  });

  const corridorLines = {
    "oasa:040": { id: "oasa:040", mode: "bus", label: "040", name: "Πειραιάς - Σύνταγμα", name_en: null, color: "#153ce0", text_color: "#ffffff", source: "oasa" },
    "oasa:Α2": { id: "oasa:Α2", mode: "bus", label: "Α2", name: "Ακαδημία - Βούλα", name_en: null, color: "#1e88e5", text_color: "#ffffff", source: "oasa" },
    "oasa:Β2": { id: "oasa:Β2", mode: "bus", label: "Β2", name: "Στ. Συγγρού Φιξ - Άγ. Κοσμάς", name_en: null, color: "#3949ab", text_color: "#ffffff", source: "oasa" },
    "oasa:Ε90": { id: "oasa:Ε90", mode: "bus", label: "Ε90", name: "Πειραιάς - Πανεπιστημιούπολη", name_en: null, color: "#00897b", text_color: "#ffffff", source: "oasa" },
  };

  it("merges co-serving Athens 040/Α2/Β2 departures at the exact same stops and preserves backend alt_lines", () => {
    const base = 1791185400;
    const it040 = mk("oasa:040", base, 1500, { alt_lines: ["oasa:Ε90"] });
    const itA2 = mk("oasa:Α2", base + 180, 1620);
    const itB2 = mk("oasa:Β2", base + 420, 1740);
    const itOtherStop = mk("oasa:550", base + 120, 1560, { fromStop: "oasa:9999", fromLat: 37.9434 }); // different stop across the road
    const grouped = rankPlans([itA2, it040, itB2, itOtherStop]);
    expect(grouped).toHaveLength(2);
    expect(grouped[0].legs[0].line).toBe("oasa:040");
    expect(grouped[0].legs[0].alt_lines).toEqual(["oasa:Ε90", "oasa:Α2", "oasa:Β2"]);
    expect(grouped[1].legs[0].line).toBe("oasa:550");
  });

  it("never merges a later departure of a shared line (A@08:05 -> Y stays separate from A@08:00 -> X)", () => {
    const base = 1791185400;
    const mk2 = (dep: number, line2: string): Itinerary => ({
      depart_at: dep, arrive_at: dep + 1800, duration_s: 1800, transfers: 1, walk_m: 100, modes: ["bus", "bus"],
      legs: [
        { kind: "ride", line: "oasa:A", mode: "bus", headsign: "X", from: { stop: "s1", lat: 37.9, lon: 23.7 }, to: { stop: "s2", lat: 37.91, lon: 23.71 }, depart_at: dep, arrive_at: dep + 800, hops: 4, shape: [] },
        { kind: "ride", line: line2, mode: "bus", headsign: "Z", from: { stop: "s2", lat: 37.91, lon: 23.71 }, to: { stop: "s3", lat: 37.92, lon: 23.72 }, depart_at: dep + 1000, arrive_at: dep + 1800, hops: 4, shape: [] },
      ],
    });
    expect(groupCorridorPlans([mk2(base, "oasa:X"), mk2(base + 300, "oasa:Y")])).toHaveLength(2);
  });

  it("keeps all unmerged departures intact in parsePlan when last=true", () => {
    const base = 1791185400;
    const parsed = parsePlan({
      ...plan,
      last: true,
      itineraries: [mk("oasa:040", base, 1500), mk("oasa:Α2", base + 180, 1560)],
    });
    expect(parsed?.itineraries).toHaveLength(2);
  });

  it("formats grouped altLines in planSummary", () => {
    const base = 1791185400;
    const it040 = mk("oasa:040", base, 1500, { alt_lines: ["oasa:Ε90"] });
    const grouped = rankPlans([it040, mk("oasa:Α2", base + 180, 1620), mk("oasa:Β2", base + 420, 1740)]);
    // Original input must not be mutated.
    expect(it040.legs[0].alt_lines).toEqual(["oasa:Ε90"]);

    const resp: PlanResponse = { ...plan, itineraries: grouped, lines: corridorLines };
    const summary = planSummary(grouped[0], resp, base - 60);
    expect(summary.rides[0].altLines).toEqual([
      { label: "Ε90", bg: "#00897b", fg: "#000000" },
      { label: "Α2", bg: "#1e88e5", fg: "#000000" },
      { label: "Β2", bg: "#3949ab", fg: "#ffffff" },
    ]);
    expect(summary.altLines).toEqual(summary.rides[0].altLines);
  });

  it("never merges two departures of the exact same line", () => {
    const base = 1791185400;
    const first = mk("oasa:040", base, 1500);
    const second = mk("oasa:040", base + 300, 1500);
    const grouped = groupCorridorPlans([first, second]);
    expect(grouped).toHaveLength(2);
    expect(grouped[0].legs[0].alt_lines).toBeUndefined();
    expect(grouped[1].legs[0].alt_lines).toBeUndefined();
  });

  it("keeps different corridor departures separate when beyond time, duration, mode or stop distance thresholds", () => {
    const base = 1791185400;
    const primary = mk("oasa:040", base, 1500);
    const tooLate = mk("oasa:Α2", base + 901, 1500);
    const tooSlow = mk("oasa:Β2", base + 120, 1801);
    const farStop = mk("oasa:Ε90", base + 120, 1500, { fromStop: "oasa:5555", fromLat: 37.945 });
    const diffMode = mk("oasa:Α2", base + 120, 1500, { mode: "trolley" });
    expect(groupCorridorPlans([primary, tooLate, tooSlow, farStop, diffMode])).toHaveLength(5);
  });

  it("keeps a second departure of an already-merged alt line separate", () => {
    const base = 1791185400;
    const it040 = mk("oasa:040", base, 1500);
    const itA2First = mk("oasa:Α2", base + 180, 1500);
    const itA2Second = mk("oasa:Α2", base + 600, 1500);
    const grouped = groupCorridorPlans([it040, itA2First, itA2Second]);
    expect(grouped).toHaveLength(2);
    expect(grouped[0].legs[0].line).toBe("oasa:040");
    expect(grouped[0].legs[0].alt_lines).toEqual(["oasa:Α2"]);
    expect(grouped[1].legs[0].line).toBe("oasa:Α2");
    expect(grouped[1].depart_at).toBe(base + 600);
  });
});

describe("parsePlan", () => {
  it("accepts a plan body", () => {
    expect(parsePlan(fixture)?.itineraries).toHaveLength(2);
  });
  it("keeps an optional planner name and ignores a non-string one", () => {
    expect(parsePlan({ ...plan, planner: "motis" })?.planner).toBe("motis");
    expect(parsePlan({ ...plan, planner: "raptor" })?.planner).toBe("raptor");
    expect(parsePlan({ ...plan, planner: 42 })?.planner).toBeUndefined();
    expect(parsePlan(fixture)?.planner).toBeUndefined();
  });
  it("rejects bodies without an itineraries array or lines/stops maps", () => {
    expect(parsePlan(null)).toBeNull();
    expect(parsePlan({ error: "busy" })).toBeNull();
    expect(parsePlan({ ...plan, itineraries: "x" })).toBeNull();
    expect(parsePlan({ ...plan, lines: undefined })).toBeNull();
    expect(parsePlan({ ...plan, stops: null })).toBeNull();
  });
});

describe("planSummary", () => {
  it("gives Athens clock times, whole minutes and the rides", () => {
    const s = planSummary(plan.itineraries[0], plan, 1791185350 - 5 * 60 - 30);
    expect(s).toEqual({
      depart: "10:29", arrive: "10:47", mins: 18, leaveIn: 5, transfers: 0, walk_m: 203,
      rides: [{ line: "oasa:L", label: "L", color: "#153ce0", text: "#ffffff", mode: "bus", kind: "bus", headsign: "East", from: "Stop 0", to: "Stop 3" }],
      chain: [{ kind: "walk", min: 1 }, { kind: "ride", ride: 0 }, { kind: "walk", min: 2 }],
    });
  });
  it("never says to leave in less than 0 minutes", () => {
    expect(planSummary(plan.itineraries[0], plan, 1791185350 + 120).leaveIn).toBe(0);
  });
  it("labels a line without a label by its id after the source prefix", () => {
    const s = planSummary(twoRides.itineraries[0], twoRides, 1791185000);
    expect(s.rides.map(r => r.label)).toEqual(["M2", "122"]);
    expect(s.rides[1]).toMatchObject({ from: "Ελληνικό (λεωφ.)", to: "Πλατεία", headsign: "Σαρωνίδα", mode: "bus" });
    expect(s.transfers).toBe(1);
  });
  it("treats an empty label or colour as missing", () => {
    const blank = { ...twoRides, lines: { "stasy:M2": { ...twoRides.lines["stasy:M2"], label: "", color: "", text_color: "" } } };
    expect(planSummary(twoRides.itineraries[0], blank, 0).rides[0]).toMatchObject({ label: "M2", color: "#3b5bdb", text: "#ffffff" });
    expect(planFC(twoRides.itineraries[0], blank).features[0].properties!.color).toBe("#3b5bdb");
  });
  it("falls back to the stop id and a default colour when the maps lack them", () => {
    const bare = { ...twoRides, lines: {}, stops: {} };
    const r = planSummary(twoRides.itineraries[0], bare, 1791185000).rides[0];
    expect(r).toMatchObject({ label: "M2", color: "#3b5bdb", text: "#ffffff", from: "stasy:syn", to: "stasy:ell" });
  });
});

describe("planFC", () => {
  it("draws rides in the line colour and walks as walks, in [lon, lat]", () => {
    const fc = planFC(twoRides.itineraries[0], twoRides);
    expect(fc.type).toBe("FeatureCollection");
    // The 0 m walk at the start is left out.
    expect(fc.features.map(f => [f.properties!.kind, f.properties!.color])).toEqual([
      ["ride", "#e30613"], ["walk", null], ["ride", "#153ce0"], ["walk", null],
    ]);
    expect(fc.features[0].geometry).toEqual({ type: "LineString", coordinates: [[23.73552, 37.97527], [23.729, 37.9681], [23.7471, 37.8926]] });
  });
  it("marks the active step (and its leg) when following, without changing the geometry", () => {
    const it = twoRides.itineraries[0], steps = planSteps(it, twoRides);
    const fc = planFC(it, twoRides, { steps, active: 3 });
    expect(fc.features.map(f => [f.properties!.kind, f.properties!.active])).toEqual([
      ["ride", false], ["walk", false], ["ride", true], ["walk", false],
    ]);
    expect(fc.features[2].properties!.step).toBe(3);
    // Without active every feature stays plain (existing callers).
    expect(planFC(it, twoRides).features.every(f => f.properties!.active === undefined)).toBe(true);
  });
});

describe("planStops", () => {
  it("names where to get on, change and get off, without repeating a stop", () => {
    expect(planStops(twoRides.itineraries[0], twoRides)).toEqual([
      { at: [37.97527, 23.73552], name: "Σύνταγμα" },
      { at: [37.8926, 23.7471], name: "Ελληνικό" },
      { at: [37.8921, 23.748], name: "Ελληνικό (λεωφ.)" },
      { at: [37.8752, 23.7531], name: "Πλατεία" },
    ]);
    // One ride: on and off.
    expect(planStops(plan.itineraries[0], plan).map(s => s.name)).toEqual(["Stop 0", "Stop 3"]);
  });
  it("keeps one pin when a change is at the same stop", () => {
    const it0 = twoRides.itineraries[0];
    const same: Itinerary = { ...it0, legs: it0.legs.map((l, k) => k === 3 ? { ...l, from: it0.legs[1].to } : k === 2 ? { ...l, to: it0.legs[1].to, distance_m: 0 } : l) };
    expect(planStops(same, twoRides).map(s => s.name)).toEqual(["Σύνταγμα", "Ελληνικό", "Πλατεία"]);
  });
});

describe("planRetry", () => {
  // Offline, busy or a server error: asked again a few times; a 4xx (bad ends) would only repeat itself.
  it("retries offline, 429 and 5xx up to 3 times, never a 4xx", () => {
    expect([0, 429, 500, 503].map(s => planRetry(s, 0))).toEqual([true, true, true, true]);
    expect(planRetry(400, 0)).toBe(false);
    expect(planRetry(404, 0)).toBe(false);
    expect(planRetry(200, 0)).toBe(false);   // a 200 that did not parse: the same answer again
    expect(planRetry(503, 3)).toBe(false);
  });
});

// A bus-only answer (the STASY feed may still be loading) must not hide the static metro/tram estimate.
describe("hasRail", () => {
  const rows = (r: PlanResponse) => r.itineraries.map(it => planSummary(it, r, 0));
  const busOnly: PlanResponse = { ...twoRides, itineraries: [{ ...twoRides.itineraries[0], legs: twoRides.itineraries[0].legs.filter(l => l.kind === "walk" || l.mode === "bus") }] };
  it("is true when a visible row rides the metro or tram", () => {
    expect(hasRail(rows(twoRides))).toBe(true);
  });
  it("is false for bus-only rows and for none", () => {
    expect(rows(busOnly)[0].rides.map(r => r.mode)).toEqual(["bus"]);
    expect(hasRail(rows(busOnly))).toBe(false);
    expect(hasRail([])).toBe(false);
  });
});

// OASA and citybus.gr write names in capitals: the planner shows them as names (nearby.ts titleCase), never raw.
describe("names in the planner", () => {
  const caps: PlanResponse = {
    ...twoRides,
    stops: { ...twoRides.stops, "oasa:330032": { ...twoRides.stops["oasa:330032"], name: "ΜΑΡΑΤΟΥ" }, "oasa:330140": { ...twoRides.stops["oasa:330140"], name: "ΠΟΤΑΜΟΣ ΧΑΡΑΔΡΟΣ" } },
    itineraries: [{ ...twoRides.itineraries[0], legs: twoRides.itineraries[0].legs.map(l => l.line === "oasa:122" ? { ...l, headsign: "ΣΑΡΩΝΙΔΑ" } : l) }],
  };
  it("title-cases stop names and the headsign in the summary, the steps and the pins", () => {
    const s = planSummary(caps.itineraries[0], caps, 0);
    expect(s.rides[1]).toMatchObject({ from: "Μαρατου", to: "Ποταμος Χαραδρος", headsign: "Σαρωνιδα" });
    expect(JSON.stringify(s)).not.toMatch(/ΜΑΡΑΤΟΥ|ΠΟΤΑΜΟΣ|ΣΑΡΩΝΙΔΑ/);
    expect(JSON.stringify(planSteps(caps.itineraries[0], caps))).not.toMatch(/ΜΑΡΑΤΟΥ|ΠΟΤΑΜΟΣ|ΣΑΡΩΝΙΔΑ/);
    expect(planStops(caps.itineraries[0], caps).map(p => p.name)).toContain("Ποταμος Χαραδρος");
  });
  it("keeps acronyms and mixed-case names as written", () => {
    const keep = { ...caps, stops: { ...caps.stops, "oasa:330032": { ...caps.stops["oasa:330032"], name: "ΣΤΑΘΜΟΣ ΚΤΕΛ" } } };
    expect(planSummary(keep.itineraries[0], keep, 0).rides[1].from).toBe("Σταθμος ΚΤΕΛ");
    expect(planSummary(twoRides.itineraries[0], twoRides, 0).rides[0].from).toBe("Σύνταγμα");
  });
});

describe("rideKind", () => {
  it("sorts a ride into bus, metro, tram or suburban (the chip's icon)", () => {
    expect(["bus", "trolley", "metro", "tram", "suburban", "rail", "", "ferry"].map(rideKind))
      .toEqual(["bus", "bus", "metro", "tram", "suburban", "suburban", "bus", "bus"]);
  });
});

describe("the chain of a row", () => {
  it("walks (in minutes) and rides in order, without a 0 m walk", () => {
    const s = planSummary(twoRides.itineraries[0], twoRides, 0);
    // 0 m walk to Σύνταγμα left out; 95 m change walk = 200 s → 4′ (ceil, as the steps); 515 m to the end = 400 s → 7′.
    expect(s.chain).toEqual([{ kind: "ride", ride: 0 }, { kind: "walk", min: 4 }, { kind: "ride", ride: 1 }, { kind: "walk", min: 7 }]);
    expect(s.rides.map(r => r.kind)).toEqual(["metro", "bus"]);
  });
  it("leaves out a short walk inside a stop (under 40 m)", () => {
    const it0 = twoRides.itineraries[0];
    const short: Itinerary = { ...it0, legs: it0.legs.map((l, k) => k === 2 ? { ...l, distance_m: 20 } : l) };
    expect(planSummary(short, twoRides, 0).chain.map(c => c.kind)).toEqual(["ride", "ride", "walk"]);
  });
});

describe("planSteps", () => {
  const steps = planSteps(twoRides.itineraries[0], twoRides);
  const stationWalk = (planner?: string): PlanResponse => ({
    ...twoRides,
    ...(planner ? { planner } : {}),
    itineraries: [{
      depart_at: 1000, arrive_at: 2136, duration_s: 1136, transfers: 0, walk_m: 600, modes: ["metro"],
      legs: [
        { kind: "walk", from: { stop: null, lat: 37.9, lon: 23.7 }, to: { stop: "stasy:ell", lat: 37.8926, lon: 23.7471 },
          depart_at: 1000, arrive_at: 1536, distance_m: 600, shape: [] },
        { kind: "ride", line: "stasy:M2", mode: "metro", headsign: "Σύνταγμα",
          from: { stop: "stasy:ell", lat: 37.8926, lon: 23.7471 }, to: { stop: "stasy:syn", lat: 37.97527, lon: 23.73552 },
          depart_at: 1536, arrive_at: 2136, hops: 5, shape: [] },
      ],
    }],
  });
  it("lists the walks and rides to follow, with times, stops and the change", () => {
    expect(steps.map(s => s.kind)).toEqual(["ride", "station", "walk", "ride", "walk"]);
    expect(steps[0]).toMatchObject({ kind: "ride", depart: "10:30", arrive: "10:46", hops: 10, min: 17, change: false,
      fromStop: "stasy:syn", toStop: "stasy:ell", fromAt: [37.97527, 23.73552], toAt: [37.8926, 23.7471] });
    expect(steps[0].kind === "ride" && steps[0].ride).toMatchObject({ label: "M2", kind: "metro", headsign: "Ελληνικό", from: "Σύνταγμα", to: "Ελληνικό" });
    // The way out of Ελληνικό: 129 s of the 200 s walk above walking the 95 m (71 s -> 1′ street, 129 s -> 2′ out).
    expect(steps[1]).toEqual({ kind: "station", station: "Ελληνικό", at: [37.8926, 23.7471], min: 2, exit: true });
    expect(steps[2]).toEqual({ kind: "walk", m: 95, min: 1, from: [37.8926, 23.7471], to: [37.8921, 23.748], toName: "Ελληνικό (λεωφ.)", first: false });
    // The change: 100 s between the walk's arrival and the bus → 2′ wait.
    expect(steps[3]).toMatchObject({ kind: "ride", change: true, wait: 2, depart: "10:51", arrive: "11:06", hops: 9, min: 15 });
    expect(steps[4]).toMatchObject({ kind: "walk", m: 515, min: 7, toName: null });
  });
  it("marks the first walk, from the start", () => {
    const first = planSteps(plan.itineraries[0], plan)[0];
    expect(first).toMatchObject({ kind: "walk", first: true, m: 60, toName: "Stop 0" });
  });
  it("a change at the same stop is still a change, with no walk", () => {
    const it0 = twoRides.itineraries[0];
    const same: Itinerary = { ...it0, legs: it0.legs.filter((_, k) => k !== 2) };
    const st = planSteps(same, twoRides);
    expect(st.map(s => s.kind)).toEqual(["ride", "ride", "walk"]);
    expect(st[1]).toMatchObject({ change: true, wait: 5 });
  });
  it("subtracts station entry seconds before rounding the street walk", () => {
    // MOTIS: 600 m at 1.33 m/s = 451 s + 85 s station entry = 536 s -> 8′ walk, 1′ entry (not 11′ walk).
    const r = stationWalk("motis");
    const st = planSteps(r.itineraries[0], r);
    expect(st).toHaveLength(3);
    expect(st[0]).toMatchObject({ kind: "walk", m: 600, min: 8 });
    expect(st[1]).toMatchObject({ kind: "station", entry: true, min: 1 });
    expect(st[2]).toMatchObject({ kind: "ride", min: 10 });
  });
  it("uses RAPTOR's 1.2 m/s (also when planner is omitted) for the station walk split", () => {
    // 600 m at 1.2 m/s = 500 s + 36 s = 536 s: under a minute of station time, so one 9′ walk and no station step.
    for (const planner of [undefined, "raptor"]) {
      const r = stationWalk(planner);
      const st = planSteps(r.itineraries[0], r);
      expect(st).toHaveLength(2);
      expect(st[0]).toMatchObject({ kind: "walk", m: 600, min: 9 });
      expect(st[1]).toMatchObject({ kind: "ride", min: 10 });
    }
  });
});

describe("texts of a row", () => {
  it("counts the changes", () => {
    expect([0, 1, 2, 3].map(changesText)).toEqual(["χωρίς αλλαγή", "1 αλλαγή", "2 αλλαγές", "3 αλλαγές"]);
  });
  it("rounds the walk to 50 m", () => {
    expect([0, 30, 60, 349, 610].map(walkText)).toEqual(["χωρίς περπάτημα", "ελάχιστο περπάτημα", "περπάτημα 50 μ.", "περπάτημα 350 μ.", "περπάτημα 600 μ."]);
  });
  it("says when to leave, only within the hour", () => {
    expect([0, 4, 60, 61].map(leaveText)).toEqual(["φύγε τώρα", "φύγε σε 4′", "φύγε σε 60′", null]);
  });
});

describe("time breakdown", () => {
  it("counts walking, waiting and riding seconds, including gaps before rides", () => {
    const it = twoRides.itineraries[0];
    // 0 m walk + 200 s change walk + 400 s final walk; 50 s + 100 s gaps before the rides; 1000 s + 900 s riding.
    expect(timeBreakdown(it)).toEqual({ walk: 600, wait: 150, ride: 1900 });
    const times = timeBreakdown(it)!;
    expect(times.walk + times.wait + times.ride).toBe(it.duration_s);
    // A direct train shift only moves the wait, as the app's Itinerary.timeBreakdown.
    expect(timeBreakdown(it, 60)).toEqual({ walk: 600, wait: 210, ride: 1900 });
    expect(timeBreakdown(it, -150)).toEqual({ walk: 600, wait: 0, ride: 1900 });
    expect(timeBreakdown(it, -151)).toBeNull();
  });

  it("is independent of the reported total duration", () => {
    const it = { ...twoRides.itineraries[0], duration_s: 9999 };
    expect(timeBreakdown(it)).toEqual({ walk: 600, wait: 150, ride: 1900 });
  });

  it("returns null for malformed leg timelines, like the app", () => {
    const base = twoRides.itineraries[0];
    expect(timeBreakdown({ ...base, legs: [] })).toBeNull();
    expect(timeBreakdown({ ...base, depart_at: base.depart_at + 1 })).toBeNull();
    expect(timeBreakdown({ ...base, arrive_at: base.arrive_at + 1 })).toBeNull();
    // A gap before a walk is not waiting time.
    const gapWalk = structuredClone(base);
    gapWalk.legs[2].depart_at += 60;
    gapWalk.legs[2].arrive_at += 60;
    gapWalk.legs[3].depart_at += 60;
    gapWalk.legs[3].arrive_at += 60;
    gapWalk.legs[4].depart_at += 60;
    gapWalk.legs[4].arrive_at += 60;
    gapWalk.arrive_at += 60;
    expect(timeBreakdown(gapWalk)).toBeNull();
    const reversed = structuredClone(base);
    reversed.legs[1].arrive_at = reversed.legs[1].depart_at - 1;
    expect(timeBreakdown(reversed)).toBeNull();
    const unknown = structuredClone(base);
    (unknown.legs[0] as { kind: string }).kind = "station";
    expect(timeBreakdown(unknown)).toBeNull();
  });

  it("renders the app's Greek line with minutes that add up to the displayed total", () => {
    const it = plan.itineraries[0];
    const s = planSummary(it, plan, 0);
    expect(timeBreakdownText(timeBreakdown(it)!, s.mins)).toBe("Περπάτημα 3′ · Αναμονή 0′ · Διαδρομή 15′");
    // 44′ total with parts that independently round to 10 + 3 + 32 = 45′: the line still adds up.
    const times = timeBreakdown(twoRides.itineraries[0])!;
    expect(timeBreakdownMinutes(times, 44)).toEqual({ walk: 10, wait: 2, ride: 32 });
    expect(timeBreakdownText(times, 44)).toBe("Περπάτημα 10′ · Αναμονή 2′ · Διαδρομή 32′");
  });
});

describe("planner departure clarity", () => {
  it("marks a live bus from its boarding stop", () => {
    const it = plan.itineraries[0];
    const first = it.legs.find(l => l.kind === "ride");
    expect(first?.kind).toBe("ride");
    const info = plannerBoardInfo(it, plan, 1791185350, [{ line: first!.line!, at: 1791185415, source: "live" }]);
    expect(info?.kind).toBe("live");
    expect(info?.arrivalAt).toBe(1791185415);
  });
  it("distinguishes rail estimates and scheduled buses", () => {
    expect(plannerBoardInfo(twoRides.itineraries[0], twoRides, 1791185350)?.kind).toBe("estimate");
    expect(plannerBoardInfo(plan.itineraries[0], plan, 1791185350)?.kind).toBe("scheduled");
  });
  it("reports a bus that arrives just before the walk is complete", () => {
    const it = plan.itineraries[0];
    const first = it.legs.find(l => l.kind === "ride")!;
    const info = plannerBoardInfo(it, plan, 1791185350, [{ line: first.line!, at: 1791185370, source: "live" }]);
    expect(info?.warning).toBe("οριακά · δεν προλαβαίνεις");
    expect(justMissedWalkingWarning(1000, 240, 1060)).toBe("σε 1′ · θέλει 4′ περπάτημα");
    expect(justMissedWalkingWarning(1000, 240, 1250)).toBeNull();
    // The bus liveFirst moved the leg to is itself the tight one: the warning stays on it.
    const moved = structuredClone(it);
    const leg = moved.legs.find(l => l.kind === "ride")!;
    Object.assign(leg, { source: "live", depart_at: 1791185370 });
    expect(plannerBoardInfo(moved, plan, 1791185350, [{ line: leg.line!, at: 1791185370, source: "live" }])?.warning).toBe("οριακά · δεν προλαβαίνεις");
  });
  it("shows the next catchable live run after a tight one", () => {
    const it = plan.itineraries[0];
    const first = it.legs.find(l => l.kind === "ride")!;
    const info = plannerBoardInfo(it, plan, 1791185350, [
      { line: first.line!, at: 1791185370, source: "live" },
      { line: first.line!, at: 1791185420, source: "live" },
    ]);
    expect(info).toMatchObject({ kind: "live", arrivalAt: 1791185420, warning: "οριακά · δεν προλαβαίνεις" });
  });
  it("does not share a live run with a later itinerary", () => {
    const first = plan.itineraries[0].legs.find(l => l.kind === "ride")!;
    expect(plannerBoardInfo(plan.itineraries[1], plan, 1791185350, [{
      line: first.line!, at: 1791185415, source: "live", run: first.run,
    }])?.kind).toBe("scheduled");
  });
  it("does not call an opposite-direction arrival live when the feed has no run id", () => {
    const it = structuredClone(plan.itineraries[0]);
    const leg = it.legs.find(l => l.kind === "ride")!;
    expect(plannerBoardInfo(it, plan, 1791185350, [{
      line: leg.line!, at: leg.depart_at + 15, source: "live", run: null, headsign: "WEST",
    }])?.kind).toBe("scheduled");
  });
  it("matches the planned direction when the feed has no run id", () => {
    const it = structuredClone(plan.itineraries[0]);
    const leg = it.legs.find(l => l.kind === "ride")!;
    expect(plannerBoardInfo(it, plan, 1791185350, [{
      line: leg.line!, at: leg.depart_at + 15, source: "live", run: null, headsign: leg.headsign,
    }])?.kind).toBe("live");
  });
  it("does not use a directed arrival when the planned direction is missing", () => {
    const it = structuredClone(plan.itineraries[0]);
    const leg = it.legs.find(l => l.kind === "ride")!;
    delete leg.headsign;
    expect(plannerBoardInfo(it, plan, 1791185350, [{
      line: leg.line!, at: leg.depart_at + 15, source: "live", run: null, headsign: "WEST",
    }])?.kind).toBe("scheduled");
  });
  it("ignores an opposite-direction arrival in a moved-leg warning", () => {
    const it = structuredClone(plan.itineraries[0]);
    const leg = it.legs.find(l => l.kind === "ride")!;
    Object.assign(leg, { source: "live", depart_at: 1791185370 });
    expect(plannerBoardInfo(it, plan, 1791185350, [{
      line: leg.line!, at: 1791185370, source: "live", run: null, headsign: "WEST",
    }])?.warning).toBeUndefined();
  });
  it("matches a live arrival that runs the same corridor on an alt line", () => {
    const it = structuredClone(plan.itineraries[0]);
    const leg = it.legs.find(l => l.kind === "ride")!;
    leg.run = "primary-run";
    leg.alt_lines = ["oasa:ALT"];
    const info = plannerBoardInfo(it, plan, 1791185350, [{ line: "oasa:ALT", at: 1791185415, source: "live", run: "alt-run" }]);
    expect(info).toMatchObject({ kind: "live", arrivalAt: 1791185415 });
  });
});

describe("planShareText", () => {
  const sum: PlanSummary = {
    depart: "08:02", arrive: "08:26", mins: 24, leaveIn: 3, transfers: 1, walk_m: 300,
    rides: [
      { line: "oasa:040", label: "040", color: "#000", text: "#fff", mode: "bus", kind: "bus", headsign: "Σύνταγμα", from: "Πλατεία", to: "Ομόνοια" },
      { line: "stasy:M1", label: "M1", color: "#000", text: "#fff", mode: "metro", kind: "metro", headsign: "Κηφισιά", from: "Ομόνοια", to: "Κηφισιά" },
    ],
    chain: [{ kind: "ride", ride: 0 }, { kind: "ride", ride: 1 }],
  };
  it("writes the trip, its times, changes and every ride", () => {
    expect(planShareText("Σύνταγμα", "Κηφισιά", sum)).toBe([
      "Διαδρομή: Σύνταγμα → Κηφισιά",
      "Ξεκίνα στις 08:02",
      "08:02 → 08:26 · 24′ · 1 αλλαγή",
      "040 προς Σύνταγμα: Πλατεία → Ομόνοια",
      "M1 προς Κηφισιά: Ομόνοια → Κηφισιά",
    ].join("\n"));
  });
  it("a single ride without changes", () => {
    expect(planShareText("Α", "Β", { ...sum, transfers: 0, rides: [sum.rides[1]] })).toBe([
      "Διαδρομή: Α → Β", "Ξεκίνα στις 08:02", "08:02 → 08:26 · 24′ · χωρίς αλλαγή", "M1 προς Κηφισιά: Ομόνοια → Κηφισιά",
    ].join("\n"));
  });
});

describe("tight trips and alternatives", () => {
  const sum = (it: Itinerary, nowS: number) => planSummary(it, twoRides, nowS);
  it("flags a trip that leaves now or a change with two minutes or less", () => {
    const it = twoRides.itineraries[0];
    expect(planTight(it, sum(it, it.depart_at - 600))).toBe("Οριακά: αλλαγή με 2′ αναμονή");
    expect(planTight(it, sum(it, it.depart_at))).toMatch(/Οριακά: ξεκίνα τώρα/);
    expect(planTight(it, sum(it, it.depart_at - 60))).toMatch(/Οριακά: 1′/);
  });
  it("picks a non-tight alternative first, then the closest in time", () => {
    const rows = [
      { at: "a", mins: 47, tight: "Οριακά: αλλαγή με 1′ αναμονή" },
      { at: "b", mins: 51, tight: null },
      { at: "c", mins: 55, tight: null },
    ];
    expect(planAlternative(rows, "a")?.at).toBe("b");
    const allTight = rows.map(r => ({ ...r, tight: "Οριακά" }));
    expect(planAlternative(allTight, "a")?.at).toBe("b");
    expect(planAlternative([rows[0]], "a")).toBeNull();
  });
});

describe("later trips (`after`)", () => {
  it("asks after the last departure shown, a minute on", () => {
    expect(laterAfter(twoRides)).toBe(1791185350 + 60);
    expect(planUrl("https://x.dev", [37.97625, 23.73375], [38.07375, 23.81125], laterAfter(plan)!))
      .toMatch(/&after=\d+$/);
    expect(laterAfter({ ...plan, itineraries: [] })).toBeNull();
  });
  it("adds a later page to the list: new trips after, none twice, the lines and stops of both", () => {
    const a = plan, it1 = plan.itineraries[1];
    const later: Itinerary = { ...it1, depart_at: it1.depart_at + 1800, arrive_at: it1.arrive_at + 1800 };
    const b: PlanResponse = { ...twoRides, after: 9, last: true, itineraries: [it1, later] };
    const m = mergePlan(a, b);
    expect(m.itineraries.map(i => i.depart_at)).toEqual([...a.itineraries.map(i => i.depart_at), later.depart_at]);
    expect(m.last).toBe(true);
    expect(m.after).toBe(a.after);   // the first page's time: the «all left» check still asks again
    expect(Object.keys(m.lines)).toEqual(expect.arrayContaining([...Object.keys(a.lines), "stasy:M2"]));
    expect(Object.keys(m.stops)).toEqual(expect.arrayContaining([...Object.keys(a.stops), "stasy:syn"]));
  });
  it("a later page with nothing new is the last", () => {
    expect(mergePlan(plan, { ...plan, last: false }).last).toBe(true);
  });
});

describe("departAfter", () => {
  // 1791185350 = Mon 2026-10-05 10:29:10 in Athens (EEST, UTC+3).
  const now = 1791185350;
  it("is today's Athens time when still ahead", () => {
    expect(departAfter("11:00", now)).toBe(Date.UTC(2026, 9, 5, 8, 0) / 1000);
    expect(departAfter("10:20", now)).toBe(Date.UTC(2026, 9, 6, 7, 20) / 1000);
  });
  it("is tomorrow when the time has passed", () => {
    expect(departAfter("09:00", now)).toBe(Date.UTC(2026, 9, 6, 6, 0) / 1000);
  });
  it("follows the change to winter time (EET, UTC+2)", () => {
    // Sat 2026-10-24 12:00 Athens; Sunday 25th is winter time.
    expect(departAfter("08:00", Date.UTC(2026, 9, 24, 9, 0) / 1000)).toBe(Date.UTC(2026, 9, 25, 6, 0) / 1000);
  });
  it("rejects what is not a time", () => {
    expect(departAfter("", now)).toBeNull();
    expect(departAfter("25:00", now)).toBeNull();
    expect(departAfter("ab:cd", now)).toBeNull();
  });
});

describe("otherRoutes", () => {
  const row = (...rides: [string, "bus" | "metro"][]) => ({ rides: rides.map(([label, kind]) => ({ label, kind })) });
  const trips = [{ line: "040" }, { line: "550" }];
  const xfers = [{ legs: [{ line: "A1" }, { line: "B2" }] }, { legs: [{ line: "A1" }, { line: "C3" }] }];
  it("drops a bus line a timed trip rides alone, keeps the others", () => {
    expect(otherRoutes([row(["040", "bus"])], trips, []).trips).toEqual([{ line: "550" }]);
  });
  it("keeps a line that a timed trip rides only as part of a change", () => {
    expect(otherRoutes([row(["040", "bus"], ["B2", "bus"])], trips, []).trips).toEqual(trips);
  });
  it("drops a change a timed trip makes with the same two bus lines", () => {
    expect(otherRoutes([row(["A1", "bus"], ["B2", "bus"])], [], xfers).xfers).toEqual([xfers[1]]);
  });
  it("a timed trip by metro hides no bus line", () => {
    expect(otherRoutes([row(["040", "metro"])], trips, xfers)).toEqual({ trips, xfers });
  });
  it("every line timed: nothing left", () => {
    expect(otherRoutes([row(["040", "bus"]), row(["550", "bus"])], trips, []).trips).toEqual([]);
  });
});

describe("Proastiakos corridor labels", () => {
  it("falls back to human-readable corridor names instead of raw codes", () => {
    const make = (id: string, label: string | null) => {
      const r: PlanResponse = {
        ...plan,
        itineraries: [{
          depart_at: 1791185400, arrive_at: 1791187200, duration_s: 1800, transfers: 0, walk_m: 0, modes: ["suburban"],
          legs: [{
            kind: "ride", line: id, mode: "suburban", headsign: "Αεροδρόμιο",
            from: { stop: "p:1", lat: 37.94, lon: 23.64 }, to: { stop: "p:2", lat: 37.93, lon: 23.94 },
            depart_at: 1791185400, arrive_at: 1791187200, hops: 5, shape: [[37.94, 23.64], [37.93, 23.94]],
          }],
        }],
        lines: {
          [id]: { id, mode: "suburban", label, name: id, name_en: null, color: "#7E57C2", text_color: "#ffffff", source: "proastiakos" },
        },
        stops: {
          "p:1": { id: "p:1", name: "Πειραιάς", name_en: null, lat: 37.94, lon: 23.64, modes: ["suburban"], lines: [], source: "proastiakos" },
          "p:2": { id: "p:2", name: "Αεροδρόμιο", name_en: null, lat: 37.93, lon: 23.94, modes: ["suburban"], lines: [], source: "proastiakos" },
        },
      };
      return planSummary(r.itineraries[0], r, 1791185300).rides[0].label;
    };
    expect(make("proastiakos:PIRAIR", "PIRAIR")).toBe("Πειραιάς – Αεροδρόμιο");
    expect(make("proastiakos:PIRAIR", null)).toBe("Πειραιάς – Αεροδρόμιο");
    expect(make("proastiakos:KIATO", "KIATO")).toBe("Πειραιάς – Κιάτο");
    expect(make("proastiakos:CHALKIDA", null)).toBe("Αθήνα – Χαλκίδα");
  });
});
