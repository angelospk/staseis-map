import { describe, expect, it } from "vitest";
import { alertHitWording, alertTitle, AlertWatch, approaching, hitText, leaveEstimateForAlert } from "../src/lib/alerts";
import type { LineStatic, Vehicle } from "../src/lib/types";
import type { Schedule } from "../src/lib/timetable";

const NOW = 1_000_000;
const veh = (o: Partial<Vehicle>): Vehicle => ({ id: "v1", lat: 0, lon: 0, bearing: null, position_at: NOW - 10, route_code: "",
  variant: "A", trip_id: "t1", trip_label: null, delay_s: 0, next_stop_id: null, ...o });
const stops = ["s0", "s1", "s2", "s3", "s4", "s5", "s6"];

describe("approaching", () => {
  it("counts the stops left to the boarding stop, the boarding stop included", () => {
    expect(approaching(stops, 5, veh({ next_stop_id: "s5" }), NOW)).toBe(1);
    expect(approaching(stops, 5, veh({ next_stop_id: "s3" }), NOW)).toBe(3);
    expect(approaching(stops, 5, veh({ next_stop_id: "s0" }), NOW)).toBe(6);
  });
  it("gives null once the bus has passed the stop, or when it cannot tell", () => {
    expect(approaching(stops, 5, veh({ next_stop_id: "s6" }), NOW)).toBeNull();
    expect(approaching(stops, 5, veh({ next_stop_id: null }), NOW)).toBeNull();
    expect(approaching(stops, 5, veh({ next_stop_id: "x" }), NOW)).toBeNull();
    expect(approaching(stops, 5, veh({ next_stop_id: "s3", position_at: NOW - 121 }), NOW)).toBeNull();   // old fix
  });
  it("cannot tell on a stop the line passes twice: no answer until the next stop", () => {
    const loop = ["s0", "s1", "s2", "s0", "s3", "s4"];   // s0 is passed twice
    expect(approaching(loop, 5, veh({ next_stop_id: "s0" }), NOW)).toBeNull();
    expect(approaching(loop, 5, veh({ next_stop_id: "s3" }), NOW)).toBe(2);
    expect(approaching(loop, 1, veh({ next_stop_id: "s0" }), NOW)).toBeNull();   // before or after stop 1?
  });
  it("counts age and stops at the exact limits", () => {
    expect(approaching(stops, 5, veh({ next_stop_id: "s5", position_at: NOW - 120 }), NOW)).toBe(1);
    expect(approaching(stops, 0, veh({ next_stop_id: "s0" }), NOW)).toBe(1);
    expect(approaching(stops, 9, veh({ next_stop_id: "s0" }), NOW)).toBeNull();   // no stop 9
  });

  it("with static geometry, a noisy next stop past the boarding stop does not drop a bus still before it", () => {
    const at = (k: number): [number, number] => [38 + k / 100, 23.7];   // shape points [lat, lon]
    const st: LineStatic = {
      id: "622",
      variants: { A: { headsign: "", direction: 0, shape: stops.map((_, k) => at(k)), stops } },
      stops: Object.fromEntries(stops.map((id, k) => [id, { name: `ΣΤΑΣΗ ${k}`, lat: at(k)[0], lon: at(k)[1] }])),
    };
    // Boarding stop is s4; the next stop says s5 (past it), but the GPS is between s2 and s3.
    const noisy = veh({ next_stop_id: "s5", lat: at(2.5)[0], lon: at(2.5)[1] });
    expect(approaching(stops, 4, noisy, NOW)).toBeNull();                         // no static: old answer
    expect(approaching(stops, 4, noisy, NOW, st)).toBe(2);                        // s3, s4 from position
    // The position agrees it passed s4: passed.
    const past = veh({ next_stop_id: "s5", lat: at(4.5)[0], lon: at(4.5)[1] });
    expect(approaching(stops, 4, past, NOW, st)).toBeNull();
    // No shape geometry: old answer.
    expect(approaching(stops, 4, noisy, NOW, { ...st, variants: { A: { ...st.variants.A, shape: [] } } })).toBeNull();
  });
});

describe("alertTitle", () => {
  it("names the line and the stop like the app", () => {
    expect(alertTitle("622", "ΑΓΟΡΑ")).toBe("622 → ΑΓΟΡΑ");
  });
});

describe("hitText", () => {
  const h = { line: "622", vehicle: "v1", left: 3, stop: "s5", delay_s: 0 };
  it("adds the minutes for two or more stops left when the ETA is at least a minute", () => {
    expect(hitText({ ...h, eta_s: 390 }, "ΑΓΟΡΑ")).toBe("Το 622 είναι 3 στάσεις πριν από ΑΓΟΡΑ, σε ~7′.");
    expect(hitText({ ...h, delay_s: 180, eta_s: 780 }, "ΑΓΟΡΑ")).toBe("Το 622 είναι 3 στάσεις πριν από ΑΓΟΡΑ (καθυστέρηση 3′), σε ~13′.");
  });
  it("has no redundant ETA on the next stop, and keeps the wording when the ETA is missing or rounds to 0", () => {
    expect(hitText({ ...h, left: 1, eta_s: 600 }, "ΑΓΟΡΑ")).toBe("Το 622 έρχεται: επόμενη στάση ΑΓΟΡΑ.");
    expect(hitText({ ...h, eta_s: null }, "ΑΓΟΡΑ")).toBe("Το 622 είναι 3 στάσεις πριν από ΑΓΟΡΑ.");
    expect(hitText({ ...h, eta_s: 29 }, "ΑΓΟΡΑ")).toBe("Το 622 είναι 3 στάσεις πριν από ΑΓΟΡΑ.");
    expect(hitText({ ...h, delay_s: 180 }, "ΑΓΟΡΑ")).toBe("Το 622 είναι 3 στάσεις πριν από ΑΓΟΡΑ (καθυστέρηση 3′).");
  });
  it("adds the delay only from two minutes on (120 s), matching the app's policy", () => {
    const noEta = { ...h, eta_s: null };
    expect(hitText({ ...noEta, delay_s: 60 }, "ΑΓΟΡΑ")).toBe("Το 622 είναι 3 στάσεις πριν από ΑΓΟΡΑ.");
    expect(hitText({ ...noEta, delay_s: 119 }, "ΑΓΟΡΑ")).toBe("Το 622 είναι 3 στάσεις πριν από ΑΓΟΡΑ.");
    expect(hitText({ ...noEta, delay_s: 120 }, "ΑΓΟΡΑ")).toBe("Το 622 είναι 3 στάσεις πριν από ΑΓΟΡΑ (καθυστέρηση 2′).");
  });
});

describe("AlertWatch", () => {
  const spec = { n: 3, until: NOW + 7200, lines: [{ line: "622", variants: [{ id: "A", i: 5 }] }] };
  const live = (vs: Vehicle[]) => ({ "622": { line: "622", updated_at: NOW, next_update_at: NOW + 30, vehicles: vs } });
  const statics = { "622": { id: "622", stops: {}, variants: { A: { headsign: "", direction: 0, shape: [], stops } } } };

  it("fires once per trip when a bus comes within n stops, even after skipping stops", () => {
    const w = new AlertWatch();
    expect(w.check(spec, live([veh({ next_stop_id: "s1" })]), statics, NOW)).toEqual([]);   // 5 left
    const hit = w.check(spec, live([veh({ next_stop_id: "s4" })]), statics, NOW);            // 4 → 2: skipped 3
    expect(hit).toEqual([{ line: "622", vehicle: "v1", left: 2, stop: "s5", delay_s: 0 }]);
    expect(w.check(spec, live([veh({ next_stop_id: "s5" })]), statics, NOW)).toEqual([]);   // same trip
    expect(w.check(spec, live([veh({ id: "v2", trip_id: "t2", next_stop_id: "s3" })]), statics, NOW)).toHaveLength(1);
  });

  it("checks the boarding stop's name against the planner's: other GTFS data, no alert", () => {
    const named1 = { ...spec, lines: [{ line: "622", variants: [{ id: "A", i: 5, name: "ΑΛΛΗ" }] }] };
    const named2 = { ...spec, lines: [{ line: "622", variants: [{ id: "A", i: 5, name: "ΑΓΟΡΑ" }] }] };
    const w = new AlertWatch();
    const named = { "622": { ...statics["622"], stops: { s5: { name: "ΑΓΟΡΑ", lat: 0, lon: 0 } } } };
    expect(w.check(named1, live([veh({ next_stop_id: "s4" })]), named, NOW)).toEqual([]);
    const ok = new AlertWatch();
    expect(ok.check(named2, live([veh({ next_stop_id: "s4" })]), named, NOW)).toHaveLength(1);
  });

  it("stops firing once expired", () => {
    const w = new AlertWatch();
    expect(w.check({ ...spec, until: NOW }, live([veh({ next_stop_id: "s4" })]), statics, NOW + 1)).toEqual([]);
  });

  it("ignores buses on other variants, and lines without static data yet", () => {
    const w = new AlertWatch();
    expect(w.check(spec, live([veh({ variant: "B", next_stop_id: "s4" })]), statics, NOW)).toEqual([]);
    expect(w.check(spec, live([veh({ next_stop_id: "s4" })]), {}, NOW)).toEqual([]);
  });

  it("starts over for a new alert", () => {
    const w = new AlertWatch();
    expect(w.check(spec, live([veh({ next_stop_id: "s4" })]), statics, NOW)).toHaveLength(1);
    expect(w.check({ ...spec, until: spec.until + 1 }, live([veh({ next_stop_id: "s4" })]), statics, NOW)).toHaveLength(1);
  });

  it("keeps its fired trips across a save and restore", () => {
    const w = new AlertWatch();
    expect(w.check(spec, live([veh({ next_stop_id: "s4" })]), statics, NOW)).toHaveLength(1);
    const back = new AlertWatch(JSON.parse(JSON.stringify(w.snapshot())));
    expect(back.check(spec, live([veh({ next_stop_id: "s4" })]), statics, NOW)).toEqual([]);
  });

  it("tells a trip without trip_id by vehicle and variant", () => {
    const w = new AlertWatch();
    expect(w.check(spec, live([veh({ trip_id: null, next_stop_id: "s4" })]), statics, NOW)).toHaveLength(1);
    expect(w.check(spec, live([veh({ trip_id: null, next_stop_id: "s5" })]), statics, NOW)).toEqual([]);
  });

  it("keys a fired alert by vehicle: a trip_id that appears or changes mid-trip does not fire it again", () => {
    const w = new AlertWatch();
    expect(w.check(spec, live([veh({ id: "v1", trip_id: null, next_stop_id: "s4" })]), statics, NOW)).toHaveLength(1);
    expect(w.check(spec, live([veh({ id: "v1", trip_id: "t9", next_stop_id: "s5" })]), statics, NOW)).toEqual([]);
    expect(w.check(spec, live([veh({ id: "v1", trip_id: "t10", next_stop_id: "s5" })]), statics, NOW)).toEqual([]);
    expect(w.check(spec, live([veh({ id: "v2", trip_id: "t10", next_stop_id: "s4" })]), statics, NOW)).toHaveLength(1);
  });

  it("falls back to trip id when the vehicle id is missing", () => {
    const w = new AlertWatch();
    expect(w.check(spec, live([veh({ id: "", trip_id: "t1", next_stop_id: "s4" })]), statics, NOW)).toHaveLength(1);
    expect(w.check(spec, live([veh({ id: "", trip_id: "t1", next_stop_id: "s5" })]), statics, NOW)).toEqual([]);
  });

  it("keeps a fired trip from an older saved snapshot (trip key) and moves it to the vehicle key", () => {
    const saved = { until: spec.until, fired: [["622|t1|5", NOW] as [string, number]] };
    const w = new AlertWatch(saved);
    expect(w.check(spec, live([veh({ id: "v1", trip_id: "t1", next_stop_id: "s4" })]), statics, NOW)).toEqual([]);
    expect(w.snapshot().fired.some(([k]) => k === "622|v1|5")).toBe(true);
  });

  it("keeps a fired trip from an older saved snapshot (vehicle and variant key) when live data now has a trip_id", () => {
    const saved = { until: spec.until, fired: [["622|v1|A|5", NOW] as [string, number]] };
    const w = new AlertWatch(saved);
    expect(w.check(spec, live([veh({ id: "v1", trip_id: "t9", variant: "A", next_stop_id: "s4" })]), statics, NOW)).toEqual([]);
    expect(w.snapshot().fired.some(([k]) => k === "622|v1|5")).toBe(true);
  });

  it("fires for the first bus only when everyBus is false, then stops until a new alert", () => {
    const first = { ...spec, everyBus: false };
    const w = new AlertWatch();
    expect(w.check(first, live([veh({ id: "v1", next_stop_id: "s5" }), veh({ id: "v2", trip_id: "t2", next_stop_id: "s3" })]), statics, NOW))
      .toEqual([{ line: "622", vehicle: "v1", left: 1, stop: "s5", delay_s: 0 }]);
    expect(w.check(first, live([veh({ id: "v2", trip_id: "t2", next_stop_id: "s4" })]), statics, NOW)).toEqual([]);
    expect(w.check({ ...first, until: first.until + 1 }, live([veh({ id: "v2", trip_id: "t2", next_stop_id: "s4" })]), statics, NOW)).toHaveLength(1);
  });

  it("fires for every bus when everyBus is true or left out", () => {
    for (const everyBus of [true, undefined]) {
      const w = new AlertWatch();
      const hits = w.check({ ...spec, ...(everyBus === undefined ? {} : { everyBus }) },
        live([veh({ id: "v1", next_stop_id: "s5" }), veh({ id: "v2", trip_id: "t2", next_stop_id: "s3" })]), statics, NOW);
      expect(hits.map(h => h.vehicle).sort()).toEqual(["v1", "v2"]);
    }
  });

  it("alerts again when the same vehicle finishes its run and comes back", () => {
    const pt = (k: number): [number, number] => [38 + k / 100, 23.7];
    const st: LineStatic = {
      id: "622",
      variants: { A: { headsign: "", direction: 0, shape: stops.map((_, k) => pt(k)), stops } },
      stops: Object.fromEntries(stops.map((id, k) => [id, { name: `ΣΤΑΣΗ ${k}`, lat: pt(k)[0], lon: pt(k)[1] }])),
    };
    const all = { ...spec, everyBus: true }, w = new AlertWatch();
    const bus = (next: string, k: number, trip_id: string) =>
      veh({ id: "v1", trip_id, variant: "A", next_stop_id: next, lat: pt(k)[0], lon: pt(k)[1] });
    expect(w.check(all, live([bus("s4", 3.5, "t1")]), { "622": st }, NOW)).toHaveLength(1);
    expect(w.check(all, live([bus("s5", 4.5, "t2")]), { "622": st }, NOW)).toEqual([]);   // same run, new trip id
    expect(w.check(all, live([bus("s6", 5.5, "t2")]), { "622": st }, NOW)).toEqual([]);   // past the boarding stop
    expect(w.check(all, live([bus("s4", 3.5, "t3")]), { "622": st }, NOW)).toHaveLength(1);   // next run
  });

  it("adds the live ETA to a hit when the line's shape gives a time", () => {
    const at = (k: number): [number, number] => [38 + k / 100, 23.7];
    const st: LineStatic = {
      id: "622",
      variants: { A: { headsign: "", direction: 0, shape: stops.map((_, k) => at(k)), stops } },
      stops: Object.fromEntries(stops.map((id, k) => [id, { name: `ΣΤΑΣΗ ${k}`, lat: at(k)[0], lon: at(k)[1] }])),
    };
    const w = new AlertWatch();
    const v = veh({ next_stop_id: "s3", lat: at(2.5)[0], lon: at(2.5)[1] });
    const at4 = { ...spec, n: 3, lines: [{ line: "622", variants: [{ id: "A", i: 4 }] }] };
    const [h] = w.check(at4, live([v]), { "622": st }, NOW);
    expect(h).toMatchObject({ left: 2, stop: "s4" });
    expect(h.eta_s).toBeGreaterThan(0);
    expect(hitText(h, "ΑΓΟΡΑ")).toBe(`Το 622 είναι 2 στάσεις πριν από ΑΓΟΡΑ, σε ~${Math.round(h.eta_s! / 60)}′.`);
  });

  it("leave: fires when the live ETA reaches n minutes, keeps one first bus, updates once when it slips and ends when it passes", () => {
    const at = (k: number): [number, number] => [38 + k / 100, 23.7];
    const st: LineStatic = {
      id: "622",
      variants: { A: { headsign: "", direction: 0, shape: stops.map((_, k) => at(k)), stops } },
      stops: Object.fromEntries(stops.map((id, k) => [id, { name: `ΣΤΑΣΗ ${k}`, lat: at(k)[0], lon: at(k)[1] }])),
    };
    const liveAt = (vs: Vehicle[], nowS: number) => ({ "622": { line: "622", updated_at: nowS, next_update_at: nowS + 30, vehicles: vs } });
    const leaveSpec = { ...spec, n: 10, kind: "leave" as const, marginMin: 3, walkMin: 6, everyBus: false,
      lines: [{ line: "622", variants: [{ id: "A", i: 4 }] }] };
    const w = new AlertWatch();
    const first = veh({ id: "v1", next_stop_id: "s3", lat: at(2.5)[0], lon: at(2.5)[1] });
    const [h] = w.check(leaveSpec, liveAt([first], NOW), { "622": st }, NOW);
    expect(h).toMatchObject({ line: "622", vehicle: "v1", stop: "s4", leaveNow: true });
    expect(h.eta_s!).toBeGreaterThan(0);
    expect(h.eta_s!).toBeLessThanOrEqual(600);
    expect(w.check(leaveSpec, liveAt([first], NOW), { "622": st }, NOW)).toEqual([]);
    // Another bus does not fire while the first is locked.
    const other = veh({ id: "v2", trip_id: "t2", next_stop_id: "s3", lat: at(2.5)[0], lon: at(2.5)[1] });
    expect(w.check(leaveSpec, liveAt([other], NOW), { "622": st }, NOW)).toEqual([]);

    const back = new AlertWatch(JSON.parse(JSON.stringify(w.snapshot())));
    // The locked bus fell behind: its ETA slips by well over 3 minutes.
    const later = NOW + 60;
    const moved = veh({ id: "v1", next_stop_id: "s2", lat: at(1.5)[0], lon: at(1.5)[1], position_at: later - 10 });
    const delayed = back.check(leaveSpec, liveAt([moved], later), { "622": st }, later);
    expect(delayed).toHaveLength(1);
    expect(delayed[0].leaveDelayS).toBeGreaterThanOrEqual(180);
    expect(delayed[0].eta_s!).toBeGreaterThan(h.eta_s!);
    // Only once.
    const again = veh({ id: "v1", next_stop_id: "s2", lat: at(1.5)[0], lon: at(1.5)[1], position_at: later + 25 });
    expect(back.check(leaveSpec, liveAt([again], later + 35), { "622": st }, later + 35)).toEqual([]);
    // Past the stop: the lock goes, and a later bus does not fire again for this alert.
    const passed = veh({ id: "v1", next_stop_id: "s5", lat: at(4.5)[0], lon: at(4.5)[1], position_at: later + 45 });
    expect(back.check(leaveSpec, liveAt([passed], later + 50), { "622": st }, later + 50)).toEqual([]);
    const next = veh({ id: "v3", trip_id: "t3", next_stop_id: "s3", lat: at(2.5)[0], lon: at(2.5)[1], position_at: later + 60 });
    expect(back.check(leaveSpec, liveAt([next], later + 65), { "622": st }, later + 65)).toEqual([]);
  });

  it("leave: stays silent while the ETA is more than n minutes", () => {
    const at = (k: number): [number, number] => [38 + k / 100, 23.7];
    const st: LineStatic = {
      id: "622", variants: { A: { headsign: "", direction: 0, shape: stops.map((_, k) => at(k)), stops } },
      stops: Object.fromEntries(stops.map((id, k) => [id, { name: `ΣΤΑΣΗ ${k}`, lat: at(k)[0], lon: at(k)[1] }])),
    };
    const live = (vs: Vehicle[]) => ({ "622": { line: "622", updated_at: NOW, next_update_at: NOW + 30, vehicles: vs } });
    const leaveSpec = { ...spec, n: 1, kind: "leave" as const, everyBus: false, lines: [{ line: "622", variants: [{ id: "A", i: 4 }] }] };
    const far = veh({ next_stop_id: "s1", lat: at(0.5)[0], lon: at(0.5)[1] });   // many minutes away
    expect(new AlertWatch().check(leaveSpec, live([far]), { "622": st }, NOW)).toEqual([]);
  });

  it("leave: the lock saves the variant and clears after a missing or stale bus, then fires the next eligible bus", () => {
    const at = (k: number): [number, number] => [38 + k / 100, 23.7];
    const st: LineStatic = {
      id: "622", variants: { A: { headsign: "", direction: 0, shape: stops.map((_, k) => at(k)), stops } },
      stops: Object.fromEntries(stops.map((id, k) => [id, { name: `ΣΤΑΣΗ ${k}`, lat: at(k)[0], lon: at(k)[1] }])),
    };
    const liveAt = (vs: Vehicle[], nowS: number) => ({ "622": { line: "622", updated_at: nowS, next_update_at: nowS + 30, vehicles: vs } });
    const leaveSpec = { ...spec, n: 10, kind: "leave" as const, marginMin: 3, walkMin: 6, everyBus: false,
      lines: [{ line: "622", variants: [{ id: "A", i: 4 }] }] };
    const w = new AlertWatch();
    const first = veh({ id: "v1", next_stop_id: "s3", lat: at(2.5)[0], lon: at(2.5)[1] });
    expect(w.check(leaveSpec, liveAt([first], NOW), { "622": st }, NOW)).toHaveLength(1);
    expect(w.snapshot().lock).toMatchObject({ vehicle: "v1", variant: "A" });
    // Another bus does not fire during the grace period of a missing locked bus.
    const other = veh({ id: "v2", trip_id: "t2", next_stop_id: "s3", lat: at(2.5)[0], lon: at(2.5)[1], position_at: NOW + 100 });
    expect(w.check(leaveSpec, liveAt([other], NOW + 100), { "622": st }, NOW + 100)).toEqual([]);
    // Lost for 3 minutes: the lock clears and the next eligible bus fires.
    const next = veh({ id: "v3", trip_id: "t3", next_stop_id: "s3", lat: at(2.5)[0], lon: at(2.5)[1], position_at: NOW + 190 });
    const hits = w.check(leaveSpec, liveAt([next], NOW + 190), { "622": st }, NOW + 190);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ vehicle: "v3", leaveNow: true });
    expect(w.snapshot().lock).toMatchObject({ vehicle: "v3", variant: "A" });
  });

  it("leave: a locked bus that switches variant clears the lock and another eligible bus can fire", () => {
    const at = (k: number): [number, number] => [38 + k / 100, 23.7];
    const st: LineStatic = {
      id: "622", variants: { A: { headsign: "", direction: 0, shape: stops.map((_, k) => at(k)), stops } },
      stops: Object.fromEntries(stops.map((id, k) => [id, { name: `ΣΤΑΣΗ ${k}`, lat: at(k)[0], lon: at(k)[1] }])),
    };
    const liveAt = (vs: Vehicle[], nowS: number) => ({ "622": { line: "622", updated_at: nowS, next_update_at: nowS + 30, vehicles: vs } });
    const leaveSpec = { ...spec, n: 10, kind: "leave" as const, marginMin: 3, walkMin: 6, everyBus: false,
      lines: [{ line: "622", variants: [{ id: "A", i: 4 }] }] };
    const w = new AlertWatch();
    const first = veh({ id: "v1", next_stop_id: "s3", lat: at(2.5)[0], lon: at(2.5)[1] });
    expect(w.check(leaveSpec, liveAt([first], NOW), { "622": st }, NOW)).toHaveLength(1);
    const switched = veh({ id: "v1", variant: "B", next_stop_id: "s3", lat: at(2.5)[0], lon: at(2.5)[1], position_at: NOW + 20 });
    const other = veh({ id: "v2", trip_id: "t2", next_stop_id: "s3", lat: at(2.5)[0], lon: at(2.5)[1], position_at: NOW + 20 });
    const later = NOW + 20;
    const hits = w.check(leaveSpec, liveAt([switched, other], later), { "622": st }, later);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ vehicle: "v2", leaveNow: true });
  });

  it("leave: everyBus fires all eligible buses once without a lock", () => {
    const at = (k: number): [number, number] => [38 + k / 100, 23.7];
    const st: LineStatic = {
      id: "622", variants: { A: { headsign: "", direction: 0, shape: stops.map((_, k) => at(k)), stops } },
      stops: Object.fromEntries(stops.map((id, k) => [id, { name: `ΣΤΑΣΗ ${k}`, lat: at(k)[0], lon: at(k)[1] }])),
    };
    const liveAt = (vs: Vehicle[], nowS: number) => ({ "622": { line: "622", updated_at: nowS, next_update_at: nowS + 30, vehicles: vs } });
    const leaveSpec = { ...spec, n: 10, kind: "leave" as const, marginMin: 3, walkMin: 6, everyBus: true,
      lines: [{ line: "622", variants: [{ id: "A", i: 4 }] }] };
    const w = new AlertWatch();
    const v1 = veh({ id: "v1", next_stop_id: "s3", lat: at(2.5)[0], lon: at(2.5)[1] });
    const v2 = veh({ id: "v2", trip_id: "t2", next_stop_id: "s3", lat: at(3.5)[0], lon: at(3.5)[1] });
    const hits = w.check(leaveSpec, liveAt([v1, v2], NOW), { "622": st }, NOW);
    expect(hits.map(h => h.vehicle).sort()).toEqual(["v1", "v2"]);
    expect(w.snapshot().lock).toBeUndefined();
    expect(w.check(leaveSpec, liveAt([v1, v2], NOW + 10), { "622": st }, NOW + 10)).toEqual([]);
  });
});

describe("leaveEstimateForAlert", () => {
  const at = (k: number): [number, number] => [38 + k / 100, 23.7];
  const st: LineStatic = {
    id: "040", variants: { A: { headsign: "ΠΕΙΡΑΙΑΣ - ΣΥΝΤΑΓΜΑ", direction: 0, shape: stops.map((_, k) => at(k)), stops } },
    stops: Object.fromEntries(stops.map((id, k) => [id, { name: `ΣΤΑΣΗ ${k}`, lat: at(k)[0], lon: at(k)[1] }])),
  };
  const spec = { n: 9, until: NOW + 7200, kind: "leave" as const, marginMin: 3, walkMin: 6,
    lines: [{ line: "040", variants: [{ id: "A", i: 4 }] }] };
  const sched: Schedule = { line: "040", date: "2026-10-08", expired: false,
    directions: [{ direction: 0, headsign: "ΣΥΝΤΑΓΜΑ", departures: [{ t: "10:20", trip: "" }] }] };
  // Thu 2026-10-08 10:00 Athens (UTC+3).
  const T = Date.UTC(2026, 9, 8, 7, 0, 0) / 1000;
  const liveAt = (vs: Vehicle[], nowS: number) => ({ "040": { line: "040", updated_at: nowS, next_update_at: nowS + 30, vehicles: vs } });

  it("uses a stale GPS fix of up to 300 s for a widened range", () => {
    const v = { ...veh({ id: "v1", variant: "A", next_stop_id: "s3", lat: at(2.5)[0], lon: at(2.5)[1] }), position_at: T - 200 };
    const est = leaveEstimateForAlert(spec, liveAt([v], T), { "040": st }, T, { "040": sched });
    expect(est).not.toBeNull();
    expect(est!.confidence).toBe("estimated");
    expect(est!.highS - est!.lowS).toBeGreaterThan(120);
  });

  it("falls back to today's timetable when no live vehicle is usable", () => {
    const est = leaveEstimateForAlert({ ...spec, at: [at(4)[0], at(4)[1]] }, {}, { "040": st }, T, { "040": sched });
    expect(est).not.toBeNull();
    expect(est!.confidence).toBe("scheduled");
    expect(est!.midS).toBeGreaterThan(0);
    expect(est!.highS - est!.lowS).toBe(240);
    // The next run may be over an hour away: no 3600 s horizon cutoff.
    const late: Schedule = { ...sched, directions: [{ ...sched.directions[0], departures: [{ t: "12:30", trip: "" }] }] };
    const far = leaveEstimateForAlert({ ...spec, at: [at(4)[0], at(4)[1]] }, {}, { "040": st }, T, { "040": late });
    expect(far?.confidence).toBe("scheduled");
    expect(far!.midS).toBeGreaterThan(3600);
    expect(leaveEstimateForAlert(spec, {}, { "040": st }, T, {})).toBeNull();
  });

  it("uses the alert's saved walk and margin, as its watchers do", () => {
    const saved = { ...spec, n: 15, walkMin: 10, marginMin: 3 };
    const v = veh({ id: "v1", variant: "A", next_stop_id: "s3", lat: at(2.5)[0], lon: at(2.5)[1] });
    const est = leaveEstimateForAlert(saved, liveAt([v], T), { "040": st }, T, { "040": sched });
    expect(est?.walkMin).toBe(10);
    expect(est?.marginMin).toBe(3);
  });

  it("reads 24:xx departures on the schedule's service day past midnight", () => {
    const late: Schedule = { ...sched, directions: [{ ...sched.directions[0], departures: [{ t: "24:10", trip: "" }] }] };
    const midnight = Date.UTC(2026, 9, 8, 21, 5, 0) / 1000;   // Fri 2026-10-09 00:05 Athens (UTC+3)
    const est = leaveEstimateForAlert({ ...spec, at: [at(4)[0], at(4)[1]] }, {}, { "040": st }, midnight, { "040": late });
    expect(est?.confidence).toBe("scheduled");
    expect(est!.midS).toBeGreaterThan(0);
    expect(est!.midS).toBeLessThan(3600);
  });
});
