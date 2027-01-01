import { describe, expect, it } from "vitest";
import { boardState, BOARD_LABEL, isAged, arrivalGroups, etaSpoken, etaView, rangeText, timeText, toward, headTo, linesAt, busStopsFC, stopIndex, twins, alertLinesAt, arrivalNote, stopBack, mineFirst, boardLines, linesToWarm, usualRows, scheduleRows, boardFallback, signCode, type StopArrival, type Usual, type ArrivalGroup, type ArrivalTime } from "../src/lib/stops";
import range from "./fixtures/stop-range-v1.json";
import type { TripIndex } from "../src/lib/trip";

// 0 and 1: one stop on both sides of a street (~44 m), 2: the same name 1 km away, 3: another name close by.
const ix: TripIndex = {
  v: "t",
  s: [
    ["Άγιος Νικόλαος", 37.98, 23.7, "100"],
    ["ΑΓΙΟΣ ΝΙΚΟΛΑΟΣ", 37.9804, 23.7, "101"],
    ["Άγιος Νικόλαος", 37.99, 23.7, "102"],
    ["Πλατεία", 37.9801, 23.7001, "103"],
  ],
  l: {
    "040": { a: [0, 3], b: [1] },
    "10": { c: [3, 0, 2] },
    "Α1": { d: [2] },
  },
};

describe("busStopsFC", () => {
  it("one point per stop, keyed by its index, with its GTFS id", () => {
    const fc = busStopsFC(ix);
    expect(fc.features).toHaveLength(4);
    expect(fc.features[1]).toEqual({ type: "Feature", id: 1, geometry: { type: "Point", coordinates: [23.7, 37.9804] },
      properties: { i: 1 } });
  });
});

describe("busStopsFC with a box", () => {
  it("only the stops inside it, and the open one wherever it is", () => {
    const near: [number, number, number, number] = [23.699, 37.979, 23.701, 37.981];   // west, south, east, north
    expect(busStopsFC(ix, near).features.map(f => f.id)).toEqual([0, 1, 3]);
    expect(busStopsFC(ix, near, 2).features.map(f => f.id)).toEqual([0, 1, 2, 3]);
    expect(busStopsFC(ix, null, 2).features.map(f => f.id)).toEqual([2]);
  });
});

describe("stopIndex", () => {
  it("a GTFS id to its index; an unknown id is -1", () => {
    expect(stopIndex(ix, "102")).toBe(2);
    expect(stopIndex(ix, "nope")).toBe(-1);
  });
});

describe("linesAt", () => {
  it("the lines that call at a stop and their variants through it, by line number", () => {
    expect(linesAt(ix, 0)).toEqual([{ line: "10", variants: ["c"] }, { line: "040", variants: ["a"] }]);
    expect(linesAt(ix, 1)).toEqual([{ line: "040", variants: ["b"] }]);
  });
});

describe("twins", () => {
  it("the stop of the same name across the street, nearest first; far ones and other names are not", () => {
    expect(twins(ix, 0)).toEqual([{ i: 1, m: 44 }]);
    expect(twins(ix, 1)).toEqual([{ i: 0, m: 44 }]);
    expect(twins(ix, 3)).toEqual([]);
  });
  it("a stop of another name close by, where the same line runs the other way («1η/2η ΚΟΜΒΟΣ»)", () => {
    expect(twins(loop, 1).map(t => t.i)).toEqual([3]);
    expect(twins(loop, 3).map(t => t.i)[0]).toBe(1);
    expect(twins(loop, 1)[0].m).toBeGreaterThan(40);
    expect(twins(loop, 1)[0].m).toBeLessThan(70);
  });
  it("the next stop the same way is not across the street", () => {
    expect(twins(loop, 4).map(t => t.i)).not.toContain(1);
    expect(twins(loop, 1).map(t => t.i)).not.toContain(4);
  });
});

// A loop line (309Β-like): out from the start along the north side, round at ΑΥΛΑΚΙ, back on the south side.
// 1 and 3: the two sides of one road (~58 m); 4: the next stop after 1, the same way.
const loop: TripIndex = {
  v: "t",
  s: [
    ["ΑΦΕΤΗΡΙΑ", 37.9, 23.9, "200"],
    ["1η ΚΟΜΒΟΣ", 37.9005, 23.905, "201"],
    ["ΑΥΛΑΚΙ", 37.9, 23.92, "202"],
    ["2η ΚΟΜΒΟΣ", 37.9, 23.9052, "203"],
    ["ΕΠΟΜΕΝΗ", 37.9005, 23.906, "204"],
  ],
  l: { L: { v: [0, 1, 4, 2, 3, 0] } },
};

describe("headTo", () => {
  it("on a loop, before the turn: the headsign's end", () => {
    expect(headTo(loop, "L", "v", 1, "ΑΦΕΤΗΡΙΑ - ΑΥΛΑΚΙ")).toEqual({ to: "ΑΥΛΑΚΙ", back: false });
  });
  it("on a loop, after the turn: back to the headsign's start", () => {
    expect(headTo(loop, "L", "v", 3, "ΣΤ. ΚΟΡΩΠΙ - ΑΥΛΑΚΙ")).toEqual({ to: "ΣΤ. ΚΟΡΩΠΙ", back: true });
  });
  it("a headsign that names no stop: the turn is the stop farthest from the start, the end the first stop", () => {
    expect(headTo(loop, "L", "v", 3, "ΚΥΚΛΙΚΗ")).toEqual({ to: "ΑΦΕΤΗΡΙΑ", back: true });
    expect(headTo(loop, "L", "v", 4, "ΚΥΚΛΙΚΗ")).toEqual({ to: "ΚΥΚΛΙΚΗ", back: false });
  });
  it("a line that ends elsewhere, or an unknown variant or stop: the headsign's end", () => {
    expect(headTo(ix, "040", "a", 0, "Χ - Υ")).toEqual({ to: "Υ", back: false });
    expect(headTo(loop, "L", "nope", 3, "Χ - Υ")).toEqual({ to: "Υ", back: false });
    expect(headTo(loop, "L", "v", 2, "Χ - ΑΥΛΑΚΙ")).toEqual({ to: "ΑΥΛΑΚΙ", back: false });
    // Ends 44 m from its start, at another stop: not a loop.
    const near: TripIndex = { ...loop, s: [...loop.s, ["ΤΕΡΜΑ", 37.9004, 23.9, "205"]], l: { L: { v: [0, 1, 4, 2, 3, 5] } } };
    expect(headTo(near, "L", "v", 3, "Χ - ΑΥΛΑΚΙ")).toEqual({ to: "ΑΥΛΑΚΙ", back: false });
  });
});

describe("arrivalGroups", () => {
  const now = 1_000_000_000_000;
  const a = (line: string, headsign: string, inS: number, vehicle: string, delay = 0): StopArrival =>
    ({ line, headsign, variant: line + headsign, vehicle, eta_s: inS, at: now / 1000 + inS, delay_s: delay, position_at: 0 });
  it("by line and headsign, soonest first, in minutes from `at` (an answer cached a while ages)", () => {
    const g = arrivalGroups([a("040", "ΠΕΙΡΑΙΑΣ", 60, "1"), a("10", "ΧΑΛΑΝΔΡΙ", 30, "2", 400), a("040", "ΠΕΙΡΑΙΑΣ", 600, "3"),
      a("040", "ΣΥΝΤΑΓΜΑ", 900, "4")], now + 30_000);
    expect(g).toEqual([
      { line: "10", headsign: "ΧΑΛΑΝΔΡΙ", variant: "10ΧΑΛΑΝΔΡΙ", times: [{ min: 0, vehicle: "2", late: 7 }] },
      { line: "040", headsign: "ΠΕΙΡΑΙΑΣ", variant: "040ΠΕΙΡΑΙΑΣ", times: [{ min: 0, vehicle: "1", late: 0 }, { min: 10, vehicle: "3", late: 0 }] },
      { line: "040", headsign: "ΣΥΝΤΑΓΜΑ", variant: "040ΣΥΝΤΑΓΜΑ", times: [{ min: 15, vehicle: "4", late: 0 }] },
    ]);
  });
  it("a bus more than a minute past its time is gone (an old answer after failed refreshes)", () => {
    const g = arrivalGroups([a("040", "Π", 0, "1"), a("040", "Π", 300, "2")], now + 61_000);
    expect(g[0].times.map(t => t.vehicle)).toEqual(["2"]);
    expect(arrivalGroups([a("040", "Π", 0, "1")], now + 61_000)).toEqual([]);
  });
  it("only buses: a timetable trip with no bus yet (source schedule) is left out", () => {
    const sch = { ...a("040", "Π", 120, ""), source: "schedule" as const };
    expect(arrivalGroups([sch, { ...a("040", "Π", 300, "2"), source: "live" as const }], now)[0].times.map(t => t.vehicle)).toEqual(["2"]);
    expect(arrivalGroups([sch], now)).toEqual([]);
  });
  it("rev 8: at the stop (next stop, ≤ 50 m), stops away from 2 on, and an estimate without a trip (~, never late)", () => {
    const live = (inS: number, v: string, extra: Partial<StopArrival>, delay = 0): StopArrival =>
      ({ ...a("040", "Π", inS, v, delay), source: "live", trip_id: "t" + v, scheduled: now / 1000 + inS, ...extra });
    const g = arrivalGroups([
      live(10, "1", { stops_away: 1, distance_m: 40 }),
      live(200, "2", { stops_away: 1, distance_m: 600 }),
      live(400, "3", { stops_away: 4, distance_m: 1500 }),
    ], now);
    expect(g[0].times).toEqual([
      { min: 0, vehicle: "1", late: 0, here: true },
      { min: 3, vehicle: "2", late: 0 },
      { min: 7, vehicle: "3", late: 0, away: 4 },
    ]);
    const est = arrivalGroups([live(420, "9", { trip_id: null, scheduled: null, stops_away: 2, distance_m: 900 }, 300)], now);
    expect(est[0].times).toEqual([{ min: 7, vehicle: "9", late: 0, away: 2, est: true }]);
  });
  it("an old server without the rev 8 fields: no hint, no estimate mark", () => {
    expect(arrivalGroups([a("040", "Π", 0, "1"), a("040", "Π", 300, "2", 180)], now)[0].times)
      .toStrictEqual([{ min: 0, vehicle: "1", late: 0 }, { min: 5, vehicle: "2", late: 3 }]);
  });
  it("under 45 s is now (min 0), 45 s and more is in minutes", () => {
    const min = (inS: number) => arrivalGroups([a("040", "Π", inS, "1")], now)[0].times[0].min;
    expect([min(30), min(44)]).toEqual([0, 0]);
    expect(min(45)).toBe(1);
  });
  it("at most 3 times a group", () => {
    const many = [1, 2, 3, 4].map(k => a("040", "Π", k * 120, String(k)));
    expect(arrivalGroups(many, now)[0].times.map(t => t.vehicle)).toEqual(["1", "2", "3"]);
  });
});

describe("the range of a first bus (web#150)", () => {
  const now = 1_798_322_400_000;
  // The backend's formula for a fresh fix: half = 35 s + 14% of the time to go.
  const live = (inS: number, extra: Partial<StopArrival> = {}): StopArrival => {
    const at = now / 1000 + inS, half = Math.round(35 + .14 * inS);
    return { line: "171", headsign: "Β", variant: "1", vehicle: "v", eta_s: inS, at, delay_s: 0, position_at: at - inS,
      source: "live", trip_id: "t", at_low: at - half, at_high: at + half, ...extra };
  };
  const view = (a: StopArrival, cached = false, later = 0) => etaView(arrivalGroups([a], now + later)[0].times[0], cached);
  const text = (...x: Parameters<typeof view>) => rangeText(view(...x));

  it("3 to 10 minutes: from the floor of the early end to the ceiling of the late one", () => {
    expect([180, 300, 480, 600].map(s => text(live(s)))).toEqual(["2–4′", "3–7′", "6–10′", "8–12′"]);
    expect(etaSpoken(view(live(300)))).toBe("σε 3 έως 7 λεπτά");
  });
  it("1 and 2 minutes: one number; under 45 s or at the stop: as before", () => {
    expect([60, 120, 149].map(s => text(live(s)))).toEqual(["1′", "2′", "2′"]);
    expect(etaSpoken(view(live(120)))).toBeNull();
    expect(text(live(44))).toBe("τώρα");
    expect(text(live(200, { stops_away: 1, distance_m: 20 }))).toBe("στη στάση");
  });
  it("11 minutes and more: about", () => {
    expect([660, 720].map(s => text(live(s)))).toEqual(["~11′", "~12′"]);
    expect(etaSpoken(view(live(720)))).toBe("περίπου 12 λεπτά");
    expect(etaSpoken({ text: "~1′" })).toBe("περίπου 1 λεπτό");
  });
  it("counts down between two answers, over the edge of a minute, and never under 1", () => {
    const a = live(300);   // low 223 s, high 377 s
    expect([0, 17_000, 43_000, 44_000, 120_000].map(ms => text(a, false, ms))).toEqual(["3–7′", "3–6′", "3–6′", "2–6′", "1–5′"]);
    expect(text(live(180, { at_low: now / 1000 }))).toBe("1–4′");
    expect([0, 30_000, 31_000].map(ms => text(live(660), false, ms))).toEqual(["~11′", "~11′", "8–13′"]);
  });
  it("waiting at its first stop: about, at any minute, with or without the ends", () => {
    for (const s of [120, 480, 720]) {
      expect(view(live(s, { waiting: true }))).toEqual({ text: `~${s / 60}′`, waiting: true });
      expect(view(live(s, { waiting: true, at_low: undefined, at_high: undefined })).text).toBe(`~${s / 60}′`);
    }
    expect(text(live(20, { waiting: true }))).toBe("τώρα");
  });
  it("no range without both ends, with ends the wrong way round, or on a row that is not live", () => {
    const at = now / 1000 + 300;
    for (const x of [{ at_low: undefined, at_high: undefined }, { at_low: undefined }, { at_high: undefined },
      { at_low: at + 20, at_high: at - 100 }, { source: undefined }] as Partial<StopArrival>[]) expect(view(live(300, x))).toEqual({ text: "5′" });
    expect(text(live(720, { at_low: undefined, at_high: undefined }))).toBe("12′");
    expect(text(live(300, { trip_id: null }))).toBe("~5′");   // no trip: an estimate, as before
  });
  it("a cached board: about, never a range or a bus at its first stop", () => {
    expect(view(live(300), true)).toEqual({ text: "~5′" });
    expect(view(live(60), true)).toEqual({ text: "~1′" });
    expect(view(live(720, { waiting: true }), true)).toEqual({ text: "~12′" });
    expect(text(live(20), true)).toBe("τώρα");
  });
  it("ignores range fields outside Athens, cached boards still show about", () => {
    const t = arrivalGroups([live(300)], now)[0].times[0];
    expect(etaView(t, false, false)).toEqual({ text: "5′" });
    expect(etaView(t, true, false)).toEqual({ text: "~5′" });
    expect(etaView(arrivalGroups([live(300, { waiting: true })], now)[0].times[0], false, false)).toEqual({ text: "5′" });
  });
  it("reads the backend's fixture", () => {
    const g = arrivalGroups(range.arrivals as StopArrival[], range.updated_at * 1000);
    expect(g.map(x => [x.line, x.times.map(t => rangeText(etaView(t)))])).toEqual([["171", ["4′", "3–8′", "8′"]], ["124", ["~10′"]]]);
  });
});

describe("timeText", () => {
  it("at the stop, now, minutes; an estimate without a trip carries ~, now too", () => {
    expect(timeText({ min: 0, vehicle: "1", late: 0, here: true })).toBe("στη στάση");
    expect(timeText({ min: 0, vehicle: "1", late: 0 })).toBe("τώρα");
    expect(timeText({ min: 0, vehicle: "1", late: 0, est: true })).toBe("~τώρα");
    expect(timeText({ min: 7, vehicle: "1", late: 0 })).toBe("7′");
    expect(timeText({ min: 7, vehicle: "1", late: 0, est: true })).toBe("~7′");
  });
});

describe("toward", () => {
  it("the last stop of an end-to-end headsign", () => {
    expect(toward("Α. ΠΑΤΗΣΙΑ - Ν. ΠΑΓΚΡΑΤΙ - Ν. ΕΛΒΕΤΙΑ")).toBe("Ν. ΕΛΒΕΤΙΑ");
    expect(toward("ΠΕΙΡΑΙΑΣ - ΣΥΝΤΑΓΜΑ(ΠΡΟΣΩΡΙΝΗ ΛΟΓΩ ΕΡΓΩΝ)")).toBe("ΣΥΝΤΑΓΜΑ(ΠΡΟΣΩΡΙΝΗ ΛΟΓΩ ΕΡΓΩΝ)");
    expect(toward("ΚΥΚΛΙΚΗ")).toBe("ΚΥΚΛΙΚΗ");
  });
  it("a dash inside brackets is not a stop (OASTH 83B)", () => {
    expect(toward("ΛΑΓΚΑΔΑΣ - ΘΕΣ/ΝΙΚΗ (ΛΑΓΚΑΔΑΣ - ΛΑΓΥΝΑ - ΘΕΣ/ΝΙΚΗ)")).toBe("ΘΕΣ/ΝΙΚΗ (ΛΑΓΚΑΔΑΣ - ΛΑΓΥΝΑ - ΘΕΣ/ΝΙΚΗ)");
    expect(toward("ΣΥΝΤΑΓΜΑ - ΠΕΙΡΑΙΑΣ (22:00 - 06:00)")).toBe("ΠΕΙΡΑΙΑΣ (22:00 - 06:00)");
  });
});

describe("alertLinesAt", () => {
  const ix: TripIndex = { v: "2026-10-06", s: [["Α", 0, 0], ["Β", 0, 0.001], ["Γ", 0, 0.002]],
    l: { "040": { "1": [0, 1, 2], "2": [2, 1, 0] }, "550": { "9": [1, 2, 1] } } };
  it("boards every variant through the stop at the stop", () => {
    expect(alertLinesAt(ix, 1)).toEqual([
      { line: "040", variants: [{ id: "1", i: 1, from: 1 }, { id: "2", i: 1, from: 1 }] },
      { line: "550", variants: [{ id: "9", i: 0, from: 1 }] },
    ]);
  });
  it("keeps only the given lines, and takes the hinted pass of a loop", () => {
    expect(alertLinesAt(ix, 1, ["550"], { "9": 2 })).toEqual([{ line: "550", variants: [{ id: "9", i: 2, from: 1 }] }]);
    expect(alertLinesAt(ix, 1, ["550"], { "9": 1 })).toEqual([{ line: "550", variants: [{ id: "9", i: 0, from: 1 }] }]);
  });
});

describe("arrivalNote", () => {
  it("says where the bus is and whether it is on time", () => {
    expect(arrivalNote({ min: 4, vehicle: "v", late: 0 })).toEqual({ text: "στην ώρα του", tone: "ok" });
    expect(arrivalNote({ min: 4, vehicle: "v", late: 1 })).toEqual({ text: "στην ώρα του", tone: "ok" });
    expect(arrivalNote({ min: 9, vehicle: "v", late: 3, away: 4 })).toEqual({ text: "4 στάσεις πριν · αργεί 3′", tone: "late" });
    expect(arrivalNote({ min: 0, vehicle: "v", late: 0, here: true })).toEqual({ text: "στη στάση", tone: "ok" });
  });
  it("says a bus waits at its first stop, and its delay only when it has one", () => {
    expect(arrivalNote({ min: 12, vehicle: "v", late: 0, away: 8, waiting: true })).toEqual({ text: "στην αφετηρία", tone: "ok" });
    expect(arrivalNote({ min: 12, vehicle: "v", late: 5, away: 8, waiting: true })).toEqual({ text: "στην αφετηρία · αργεί 5′", tone: "late" });
  });
  it("says estimate, never a delay, for a bus with no trip", () => {
    expect(arrivalNote({ min: 6, vehicle: "v", late: 0, est: true, away: 2 })).toEqual({ text: "2 στάσεις πριν · εκτίμηση", tone: "muted" });
  });
  it("in the citybus.gr cities a bus with no trip is a live GPS bus: live, not estimate", () => {
    expect(arrivalNote({ min: 6, vehicle: "v", late: 0, est: true, away: 2 }, true)).toEqual({ text: "2 στάσεις πριν · ζωντανά", tone: "ok" });
    expect(arrivalNote({ min: 6, vehicle: "v", late: 0, est: true }, true)).toEqual({ text: "ζωντανά", tone: "ok" });
  });
  it("counts an early bus as on time", () => {
    expect(arrivalNote({ min: 6, vehicle: "v", late: -3 })).toEqual({ text: "στην ώρα του", tone: "ok" });
  });
});

describe("the age of a GPS fix on the stop card", () => {
  const now = 1_798_322_400_000, nowS = now / 1000;
  const bus = (age: number, extra: Partial<StopArrival> = {}): StopArrival => ({ line: "040", headsign: "Π", variant: "1", vehicle: "v",
    eta_s: 300, at: nowS + 300, delay_s: 0, position_at: nowS - age, source: "live", trip_id: "t", stops_away: 4, distance_m: 1500, ...extra });
  const time = (a: StopArrival, gps = true) => arrivalGroups([a], now, gps)[0].times[0];

  it("is old past 90 s; unknown with no fix time or where the time is not a GPS fix", () => {
    expect([0, 90, 91, 240].map(s => isAged(time(bus(s))))).toEqual([false, false, true, true]);
    expect(time(bus(0, { position_at: 0 }))).not.toHaveProperty("age");
    expect(time(bus(240), false)).not.toHaveProperty("age");
    expect(time(bus(-5)).age).toBe(0);
  });
  it("an old fix says its age, never «on time»; a delay stays", () => {
    expect(arrivalNote(time(bus(60)))).toEqual({ text: "4 στάσεις πριν · στην ώρα του", tone: "ok" });
    expect(arrivalNote(time(bus(150)))).toEqual({ text: "4 στάσεις πριν · Θέση πριν 2′", tone: "muted" });
    expect(arrivalNote(time(bus(150, { delay_s: 240 })))).toEqual({ text: "Θέση πριν 2′ · αργεί 4′", tone: "late" });
    expect(arrivalNote(time(bus(150, { waiting: true })))).toEqual({ text: "στην αφετηρία · Θέση πριν 2′", tone: "muted" });
    expect(arrivalNote(time(bus(150, { stops_away: 1, distance_m: 10 })))).toEqual({ text: "Θέση πριν 2′", tone: "muted" });
  });
  it("an old board says only the age, or an estimate when the age is not known", () => {
    expect(arrivalNote(time(bus(40, { delay_s: 240 })), false, true)).toEqual({ text: "Θέση πριν 40″", tone: "muted" });
    expect(arrivalNote(time(bus(40), false), true, true)).toEqual({ text: "εκτίμηση", tone: "muted" });
  });
  it("the board has one state: the connection first, then its buses, then the timetable", () => {
    const state = (o: Partial<Parameters<typeof boardState>[0]> = {}) =>
      BOARD_LABEL[boardState({ offline: false, failed: false, loading: false, first: [time(bus(20))], scheduled: true, ...o })];
    expect(state()).toBe("Ζωντανά");
    expect(state({ first: [time(bus(150)), time(bus(20))] })).toBe("Ζωντανά");
    expect(state({ first: [time(bus(150))] })).toBe("Εκτίμηση");
    expect(state({ first: [] })).toBe("Πρόγραμμα");
    expect(state({ first: [], scheduled: false })).toBe("Ενημερώθηκε");
    expect(state({ loading: true })).toBe("Φορτώνουν ακόμη");
    expect(state({ failed: true, loading: true })).toBe("Δεν ανανεώθηκε");
    expect(state({ offline: true, failed: true, loading: true })).toBe("Χωρίς σύνδεση");
  });
});

describe("the board state with estimated rows and cached boards (app #171, web#189)", () => {
  const at = (est = false, age?: number): ArrivalTime =>
    ({ min: 5, vehicle: "v", late: 0, ...(est ? { est: true as const } : {}), ...(age != null ? { age } : {}) });
  const state = (o: Partial<Parameters<typeof boardState>[0]> = {}) =>
    BOARD_LABEL[boardState({ offline: false, failed: false, loading: false, first: [at(false, 20)], scheduled: false, ...o })];

  it("a board whose only rows are estimates is never live; one fresh non-estimated row makes it live", () => {
    expect(state({ first: [at(true, 20)] })).toBe("Εκτίμηση");
    expect(state({ first: [at(true, 20), at(false, 20)] })).toBe("Ζωντανά");
    expect(state({ first: [at(true, 20), at(false, 150)] })).toBe("Εκτίμηση");
  });

  it("a cached board with rows is an estimate even with a fresh fix; empty cached still falls through", () => {
    expect(state({ first: [at(false, 20)], cached: true })).toBe("Εκτίμηση");
    expect(state({ first: [at(false, 20)] })).toBe("Ζωντανά");
    expect(state({ first: [], cached: true, scheduled: true })).toBe("Πρόγραμμα");
    expect(state({ first: [], cached: true })).toBe("Ενημερώθηκε");
  });

  it("precedence: offline > failed > loading > cached/estimate", () => {
    const fresh = [at(false, 20)];
    expect(state({ offline: true, failed: true, loading: true, first: fresh, cached: true })).toBe("Χωρίς σύνδεση");
    expect(state({ failed: true, loading: true, first: fresh, cached: true })).toBe("Δεν ανανεώθηκε");
    expect(state({ loading: true, first: fresh, cached: true })).toBe("Φορτώνουν ακόμη");
  });

  it("citybus.gr rows never carry a trip, so an estimate mark there is still a live GPS bus", () => {
    expect(state({ first: [at(true, 20)], tripless: true })).toBe("Ζωντανά");
    expect(state({ first: [at(true, 20)], tripless: true, cached: true })).toBe("Εκτίμηση");
  });
});

describe("stopBack", () => {
  it("names the stop n stops before place i of a variant", () => {
    expect(stopBack(ix, "10", "c", 2, 1)).toBe("Άγιος Νικόλαος");
    expect(stopBack(ix, "10", "c", 2, 2)).toBe("Πλατεία");
  });
  it("is null before the first stop or for an unknown line or variant", () => {
    expect(stopBack(ix, "10", "c", 1, 2)).toBeNull();
    expect(stopBack(ix, "99", "c", 2, 1)).toBeNull();
    expect(stopBack(ix, "10", "z", 2, 1)).toBeNull();
  });
});

describe("mineFirst", () => {
  const g = (line: string) => ({ line, headsign: "Α - Β", variant: "x", times: [] });
  it("splits the groups into the user's lines and the others, keeping their order", () => {
    expect(mineFirst([g("10"), g("040"), g("Α1"), g("040")], ["040"])).toEqual({ mine: [g("040"), g("040")], also: [g("10"), g("Α1")] });
  });
});

describe("boardLines (the card before the stop index loads)", () => {
  const a = (line: string, variant: string, eta_s: number, source: "live" | "schedule" = "live"): StopArrival =>
    ({ line, headsign: "h", variant, vehicle: "v", eta_s, at: 0, delay_s: 0, position_at: 0, source });
  it("lists every line of the board, in line order, with the variants its arrivals name", () => {
    const b = { stop: { id: "1", name: "Σ", lat: 0, lon: 0 }, lines: ["Χ95", "040", "10"], updated_at: 0,
      arrivals: [a("040", "b", 60), a("040", "a", 30), a("040", "a", 90), a("Χ95", "x", 10)] };
    expect(boardLines(b)).toEqual([
      { line: "10", variants: [] },
      { line: "040", variants: ["a", "b"] },
      { line: "Χ95", variants: ["x"] },
    ]);
  });
});

describe("linesToWarm (line files loaded ahead from a stop's board)", () => {
  const a = (line: string, eta_s: number, source: "live" | "schedule" = "live"): StopArrival =>
    ({ line, headsign: "h", variant: "v", vehicle: "v", eta_s, at: 0, delay_s: 0, position_at: 0, source });
  it("takes the lines with a live bus on its way, soonest first, each once, at most max", () => {
    const arr = [a("040", 300), a("10", 60), a("Α1", 30, "schedule"), a("040", 20), a("Χ95", 900), a("B", 100)];
    expect(linesToWarm(arr, 3)).toEqual(["040", "10", "B"]);
  });
  it("is empty for an empty board", () => expect(linesToWarm([])).toEqual([]));
});

describe("usualRows (contract rev 18, map#24)", () => {
  const now = Date.UTC(2026, 10, 4, 19, 20) // 21:20 in Athens
  const u = (line: string, o: Partial<Usual> = {}): Usual => ({ line, headsign: "ΠΕΙΡΑΙΑΣ - ΣΥΝΤΑΓΜΑ", day_type: "weekday", days: 9,
    headway_min: 15, next_hour_headway_min: null, next_at: null, spread_s: null, ...o });
  const live = (line: string): ArrivalGroup => ({ line, headsign: "x", variant: "v", times: [{ min: 3, vehicle: "1", late: 0 }] });

  it("a line with no live bus: the headway as text", () => {
    expect(usualRows([u("040")], [], now)).toEqual([
      { line: "040", headsign: "ΠΕΙΡΑΙΑΣ - ΣΥΝΤΑΓΜΑ", text: "Συνήθως περνά κάθε ~15′ τέτοια ώρα" }]);
  });
  it("a time when the server has one, in Athens time", () => {
    const at = Date.UTC(2026, 10, 4, 19, 40) / 1000;
    expect(usualRows([u("040", { next_at: at, spread_s: 60 })], [], now)[0].text)
      .toBe("Συνήθως περνά ~21:40 (από τις προηγούμενες εβδομάδες)");
  });
  it("a time already past falls back to the headway, or to nothing", () => {
    const past = Date.UTC(2026, 10, 4, 19, 10) / 1000;
    expect(usualRows([u("040", { next_at: past })], [], now)[0].text).toBe("Συνήθως περνά κάθε ~15′ τέτοια ώρα");
    expect(usualRows([u("040", { next_at: past, headway_min: null })], [], now)).toEqual([]);
  });
  it("nothing for a line with a live bus, and nothing from an older server", () => {
    expect(usualRows([u("040"), u("608")], [live("040")], now).map(r => r.line)).toEqual(["608"]);
    expect(usualRows(undefined, [], now)).toEqual([]);
  });
});

describe("signCode", () => {
  it("shows the code on the stop sign: the server's stop_code in Athens, the stop id elsewhere", () => {
    expect(signCode("040054", "40054", true)).toBe("040054");
    expect(signCode(undefined, "40054", true)).toBeNull();   // an older server: the id is not the sign's code
    expect(signCode(undefined, "1011", false)).toBe("1011"); // Thessaloniki: stop_code is the stop id
    expect(signCode("", null, false)).toBeNull();
  });
});

describe("scheduleRows (citybus.gr cities: timetable runs with no bus)", () => {
  const now = Date.UTC(2026, 10, 7, 20, 54) // 22:54 in Athens
  const s = (line: string, hhmm: [number, number], o: Partial<StopArrival> = {}): StopArrival => ({
    line, headsign: "ΚΟΥΤΣΕΛΙΟ", variant: "0302", vehicle: "", eta_s: 0, at: Date.UTC(2026, 10, 7, hhmm[0] - 2, hhmm[1]) / 1000,
    delay_s: 0, position_at: 0, source: "schedule", trip_id: "10", ...o });
  const live = (line: string): ArrivalGroup => ({ line, headsign: "x", variant: "v", times: [{ min: 3, vehicle: "1", late: 0 }] });

  it("a line with no bus: its next two timetable times, in Athens time", () => {
    expect(scheduleRows([s("03", [23, 29]), s("03", [22, 59]), s("03", [23, 59])], [], now)).toEqual([
      { line: "03", headsign: "ΚΟΥΤΣΕΛΙΟ", variant: "0302", text: "Κατά πρόγραμμα 22:59, 23:29 · όχι live" }]);
  });
  it("nothing for a line with a live bus, for live rows, or for a time already past", () => {
    expect(scheduleRows([s("03", [22, 59]), s("05", [23, 5])], [live("03")], now).map(r => r.line)).toEqual(["05"]);
    expect(scheduleRows([s("03", [22, 59], { source: "live" })], [], now)).toEqual([]);
    expect(scheduleRows([s("03", [22, 50])], [], now)).toEqual([]);
  });
  it("one row per line and headsign", () => {
    expect(scheduleRows([s("03", [22, 59]), s("03", [23, 1], { headsign: "ΠΛΑΤΕΙΑ" })], [], now).map(r => r.headsign))
      .toEqual(["ΚΟΥΤΣΕΛΙΟ", "ΠΛΑΤΕΙΑ"]);
  });
  it("one time once: the same run twice (two variants) does not hide the next one", () => {
    expect(scheduleRows([s("03", [22, 59]), s("03", [22, 59], { variant: "0303" }), s("03", [23, 9])], [], now)[0].text)
      .toBe("Κατά πρόγραμμα 22:59, 23:09 · όχι live");
  });
  it("on a loop, the return leg: the variant it keeps leads headTo back to the start", () => {
    const r = scheduleRows([s("L", [23, 0], { variant: "v", headsign: "ΣΤ. ΚΟΡΩΠΙ - ΑΥΛΑΚΙ" })], [], now)[0];
    expect(headTo(loop, r.line, r.variant, 3, r.headsign)).toEqual({ to: "ΣΤ. ΚΟΡΩΠΙ", back: true });
  });
});

describe("boardFallback (scheduled departures for every city)", () => {
  const now = Date.UTC(2026, 10, 7, 20, 54);   // 22:54 in Athens
  const nowSec = now / 1000;
  const arr = (line: string, headsign: string, atS: number, source: StopArrival["source"], o: Partial<StopArrival> = {}): StopArrival => ({
    line, headsign, variant: `${line}-v`, vehicle: source === "live" ? "1" : "", eta_s: Math.max(0, atS - nowSec),
    at: atS, delay_s: 0, position_at: 0, source, ...o,
  });
  const usual = (line: string, headway = 15): Usual => ({
    line, headsign: "ΠΕΙΡΑΙΑΣ - ΣΥΝΤΑΓΜΑ", day_type: "weekday", days: 9,
    headway_min: headway, next_hour_headway_min: null, next_at: null, spread_s: null,
  });
  const base = { stop: { id: "1", name: "Σ", lat: 0, lon: 0 }, lines: ["040", "608", "10"], updated_at: nowSec };

  it("shows OASA scheduled runs when a line has no live bus and keeps usual only for the rest", () => {
    const board = {
      ...base,
      arrivals: [
        arr("040", "ΠΕΙΡΑΙΑΣ - ΣΥΝΤΑΓΜΑ", nowSec + 300, "schedule"),
        arr("040", "ΠΕΙΡΑΙΑΣ - ΣΥΝΤΑΓΜΑ", nowSec + 900, "schedule"),
        arr("10", "ΧΑΛΑΝΔΡΙ", nowSec + 120, "live"),
        arr("608", "ΓΑΛΑΤΣΙ", nowSec + 900, "schedule", { at: nowSec - 60 }),   // already gone
      ],
      usual: [usual("040"), usual("10"), usual("608", 20)],
    };
    const rows = boardFallback(board, false, now);
    expect(rows.filter(r => r.line === "040")).toEqual([
      { line: "040", headsign: "ΠΕΙΡΑΙΑΣ - ΣΥΝΤΑΓΜΑ", variant: "040-v", text: "Κατά πρόγραμμα 22:59, 23:09 · όχι live" },
    ]);
    expect(rows.find(r => r.line === "608")).toMatchObject({ text: "Συνήθως περνά κάθε ~20′ τέτοια ώρα" });
    expect(rows.some(r => r.line === "10")).toBe(false);
  });

  it("keeps usual rows for citybus.gr too only when no scheduled run is left", () => {
    const board = { ...base, arrivals: [], usual: [usual("040")] };
    expect(boardFallback(board, true, now).map(r => r.line)).toEqual(["040"]);
  });
});
