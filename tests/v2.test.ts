import { describe, expect, it } from "vitest";
import {
  dirLabels, dirOf, firstDir, freshness, timesNote, headsignName, lineVehicleRows, withDirections, nextStops, stopRows, vehicleDir,
  type V2Arrival, type V2Pattern, type V2Run, type V2Stop, type V2Vehicle,
} from "../src/lib/v2";
import { directionGroups } from "../src/lib/directions";
import type { LineStatic } from "../src/lib/types";

const pat = (id: string, direction: 0 | 1, headsign: string, n = 10): V2Pattern =>
  ({ id, direction, headsign, stops: Array.from({ length: n }, (_, i) => `s${i}`), shape: [] });
const stopOf = (id: string, name: string): V2Stop =>
  ({ id, name, name_en: null, lat: 0, lon: 0, modes: ["metro"], lines: [], source: "stasy" });
const arr = (line: string, headsign: string, at: number, extra: Partial<V2Arrival> = {}): V2Arrival => ({
  line, stop: "x", headsign, at, scheduled_at: at, delay_s: null, source: "timetable", run: `${line}:run:${at}`,
  vehicle: null, vehicle_label: null, platform: null, status: "scheduled", ...extra,
});

// M3 at Σύνταγμα: two headsigns towards the airport, one the other way.
const m3 = [pat("M3-0", 0, "ΔΗΜΟΤΙΚΟ ΘΕΑΤΡΟ", 23), pat("M3-2", 0, "ΔΗΜΟΤΙΚΟ ΘΕΑΤΡΟ", 28), pat("M3-3", 0, "ΕΛ. ΒΕΝΙΖΕΛΟΣ", 28),
  pat("M3-1", 1, "Δ. ΠΛΑΚΕΝΤΙΑΣ", 23)];
const m3stops = { a: stopOf("a", "Δημοτικό Θέατρο"), b: stopOf("b", "Ελ. Βενιζέλος") };

describe("headsignName", () => {
  it("gives an all-caps headsign the case of the stop it names", () => {
    expect(headsignName("ΔΗΜΟΤΙΚΟ ΘΕΑΤΡΟ", m3stops)).toBe("Δημοτικό Θέατρο");
    expect(headsignName("ΕΛΛΗΝΙΚΟ", [stopOf("e", "Ελληνικό")])).toBe("Ελληνικό");
  });
  it("takes the case of a stop whose words an abbreviated headsign starts", () => {
    expect(headsignName("Δ. ΠΛΑΚΕΝΤΙΑΣ", [stopOf("d", "Δουκίσσης Πλακεντίας")])).toBe("Δ. Πλακεντίας");
    expect(headsignName("ΑΓ. ΑΝΤΩΝΙΟΣ", [stopOf("d", "Άγιος Αντώνιος")])).toBe("Αγ. Αντώνιος");
    expect(headsignName("Δ. ΠΛΑΚΕΝΤΙΑΣ", [stopOf("d", "Δουκίσσης Πλακεντίας Νέα")])).toBe("Δ. ΠΛΑΚΕΝΤΙΑΣ");
  });
  it("leaves a headsign in mixed case, or one that names no stop", () => {
    expect(headsignName("Πικροδάφνη", m3stops)).toBe("Πικροδάφνη");
    expect(headsignName("Δ. ΠΛΑΚΕΝΤΙΑΣ", m3stops)).toBe("Δ. ΠΛΑΚΕΝΤΙΑΣ");
    expect(headsignName("ΣΥΝΤΑΓΜΑ")).toBe("ΣΥΝΤΑΓΜΑ");
  });
});

describe("directions", () => {
  it("finds a headsign's direction from the line's patterns, ignoring case and accents", () => {
    expect(dirOf(m3, "Ελ. Βενιζέλος")).toBe(0);
    expect(dirOf(m3, "Δ. ΠΛΑΚΕΝΤΙΑΣ")).toBe(1);
    expect(dirOf(m3, "Πουθενά")).toBeNull();
  });
  it("takes the Vehicle's own direction first, else its headsign's", () => {
    const v = { headsign: "Δ. ΠΛΑΚΕΝΤΙΑΣ" } as V2Vehicle;
    expect(vehicleDir(v, m3)).toBe(1);
    expect(vehicleDir({ ...v, direction: 0 }, m3)).toBe(0);
    expect(vehicleDir({ ...v, direction: null }, m3)).toBe(1);
  });
  it("labels each direction with its most common headsign", () => {
    expect(dirLabels(m3, m3stops)).toEqual(["Δημοτικό Θέατρο", "Δ. ΠΛΑΚΕΝΤΙΑΣ"]);
    expect(dirLabels([pat("p", 1, "Α")])).toEqual([null, "Α"]);
  });
});

describe("stopRows", () => {
  const now = 1000;
  it("puts both M3 headsigns of one direction in one row, under the next train's headsign", () => {
    const rows = stopRows([
      arr("stasy:M3", "ΕΛ. ΒΕΝΙΖΕΛΟΣ", 1300),
      arr("stasy:M3", "ΔΗΜΟΤΙΚΟ ΘΕΑΤΡΟ", 1100),
      arr("stasy:M3", "Δ. ΠΛΑΚΕΝΤΙΑΣ", 1200),
      arr("stasy:M3", "ΔΗΜΟΤΙΚΟ ΘΕΑΤΡΟ", 1500),
      arr("stasy:M3", "ΕΛ. ΒΕΝΙΖΕΛΟΣ", 1700),
    ], now, { "stasy:M3": m3 }, m3stops);
    expect(rows.map(r => [r.line, r.dir, r.headsign, r.times.map(t => t.at)])).toEqual([
      ["stasy:M3", 0, "Δημοτικό Θέατρο", [1100, 1300, 1500]],
      ["stasy:M3", 1, "Δ. ΠΛΑΚΕΝΤΙΑΣ", [1200]],
    ]);
  });
  it("keys by headsign when the line's patterns are unknown, and drops times long gone", () => {
    const rows = stopRows([arr("oasa:040", "ΣΥΝΤΑΓΜΑ", 900), arr("oasa:040", "ΣΥΝΤΑΓΜΑ", 1060), arr("oasa:040", "ΠΕΙΡΑΙΑΣ", 1030)], now);
    expect(rows.map(r => [r.dir, r.headsign, r.times.length])).toEqual([[null, "ΠΕΙΡΑΙΑΣ", 1], [null, "ΣΥΝΤΑΓΜΑ", 1]]);
  });
  it("names the first known vehicle of a row", () => {
    const rows = stopRows([arr("oasa:040", "Α", 1100), arr("oasa:040", "Α", 1200, { vehicle: "oasa:7", source: "live" })], now);
    expect(rows[0].vehicle).toBe("oasa:7");
    expect(rows[0].times[1].live).toBe(true);
  });
});

describe("vehicle card", () => {
  it("lists the stops still ahead of a run, at most 8", () => {
    const run: V2Run = { id: "r", line: "l", headsign: "h", pattern: "p", vehicle: "v", vehicle_label: null, status: "running",
      stops: Array.from({ length: 12 }, (_, i) => ({ stop: `s${i}`, scheduled_at: 100 * i, at: 100 * i, delay_s: null,
        source: i < 6 ? "live" : "timetable", platform: null, passed: i < 2 })) };
    const n = nextStops(run);
    expect(n).toHaveLength(8);
    expect(n[0]).toMatchObject({ stop: "s2", at: 200, live: true });
    expect(n[7]).toMatchObject({ stop: "s9", live: false });
  });
  it("tags freshness: GPS age short, red over 90″; an estimate says «πρόγραμμα»", () => {
    const v = (kind: "gps" | "estimate", at: number) => ({ position: { kind, lat: 0, lon: 0, bearing: null, at } }) as V2Vehicle;
    expect(freshness(v("gps", 962), 1000)).toEqual({ text: "38″", warn: false });
    expect(freshness(v("gps", 760), 1000)).toEqual({ text: "4′", warn: true });
    expect(freshness(v("estimate", 100), 1000)).toEqual({ text: "πρόγραμμα", warn: false });
  });
});

describe("line card", () => {
  const veh = (id: string, headsign: string, next: string | null, extra: Partial<V2Vehicle> = {}): V2Vehicle => ({
    id, line: "stasy:M3", run: null, mode: "metro", headsign, label: null, delay_s: null, next_stop: next, motion: null,
    source: "stasy", position: { kind: "estimate", lat: 0, lon: 0, bearing: null, at: 0 }, ...extra,
  });
  const stops = { s3: stopOf("s3", "Τρίτη"), s7: stopOf("s7", "Έβδομη"), s20: stopOf("s20", "Εικοστή") };
  it("lists a direction's vehicles from the start of the line to its end, each with its next stop", () => {
    const rows = lineVehicleRows([
      veh("a", "ΕΛ. ΒΕΝΙΖΕΛΟΣ", "s20", { label: "#12", delay_s: 120 }),
      veh("b", "Δ. ΠΛΑΚΕΝΤΙΑΣ", "s3"),
      veh("c", "ΔΗΜΟΤΙΚΟ ΘΕΑΤΡΟ", "s7"),
      veh("d", "ΔΗΜΟΤΙΚΟ ΘΕΑΤΡΟ", null),
    ], m3, stops, 0);
    expect(rows.map(r => [r.id, r.next, r.label, r.delay_s])).toEqual([
      ["c", "Έβδομη", null, null], ["a", "Εικοστή", "#12", 120], ["d", null, null, null],
    ]);
  });
  it("shows a vehicle of no known direction under both", () => {
    const v = veh("x", "Πουθενά", "s3");
    expect(lineVehicleRows([v], m3, stops, 0).map(r => r.id)).toEqual(["x"]);
    expect(lineVehicleRows([v], m3, stops, 1).map(r => r.id)).toEqual(["x"]);
    expect(lineVehicleRows([{ ...v, direction: 1 }], m3, stops, 0)).toEqual([]);
  });
});

describe("bus directions", () => {
  const bus = [pat("oasa:5512", 0, "ΠΕΙΡΑΙΑΣ - ΣΥΝΤΑΓΜΑ"), pat("oasa:5513", 0, "ΣΥΝΤΑΓΜΑ - ΠΕΙΡΑΙΑΣ"), pat("oasa:5535", 0, "ΠΕΙΡΑΙΑΣ - ΣΥΝΤΑΓΜΑ")];
  const groups = [{ to: "ΣΥΝΤΑΓΜΑ", variants: ["5512", "5535"] }, { to: "ΠΕΙΡΑΙΑΣ", variants: ["5513"] }];
  it("takes each pattern's direction from the group of its variant", () => {
    expect(withDirections(bus, groups).map(p => p.direction)).toEqual([0, 1, 0]);
  });
  // B5, 2027-01-01: «→ Αγ. Παρασκευή» listed the stops from Αγ. Παρασκευή to Στ. Λαρίσης, because /v2's numbers
  // were kept under the groups' labels. However /v2 numbers the patterns, a label is the last stop of its direction.
  it.each([["all 0", 0, 0], ["all 1", 1, 1], ["as the groups", 0, 1], ["the other way round", 1, 0]] as const)(
    "a label is where its direction's stops end, with /v2 directions %s", (_, a, b) => {
      const st: LineStatic = { id: "Β5", stops: { lar: { name: "ΣΤ. ΛΑΡΙΣΗΣ", lat: 37.99, lon: 23.72 }, par: { name: "ΑΓ. ΠΑΡΑΣΚΕΥΗ", lat: 38.01, lon: 23.82 } },
        variants: { 2168: { headsign: "x", direction: 0, shape: [], stops: ["par", "lar"] }, 4549: { headsign: "y", direction: 0, shape: [], stops: ["lar", "par"] } } } as unknown as LineStatic;
      const g = directionGroups(st);
      const ps = withDirections([{ ...pat("oasa:2168", a, "x"), stops: ["oasa:par", "oasa:lar"] }, { ...pat("oasa:4549", b, "y"), stops: ["oasa:lar", "oasa:par"] }], g);
      expect(ps.map(p => p.direction).sort()).toEqual([0, 1]);
      for (const p of ps) expect(st.stops[p.stops.at(-1)!.slice(5)].name).toBe(g[p.direction].to);
    });
  it("finds a pattern by its last stop when the static file is from another feed (new variant ids)", () => {
    const ps = [{ ...pat("oasa:1", 0, "a"), stops: ["oasa:x", "oasa:pir"] }, { ...pat("oasa:2", 1, "b"), stops: ["oasa:y", "oasa:syn"] }];
    expect(withDirections(ps, groups, { 5512: { headsign: "", stops: ["syn"] }, 5513: { headsign: "", stops: ["pir"] } }).map(p => p.direction)).toEqual([1, 0]);
  });
  it("then by its headsign, when the last stop moved too", () => {
    const ps = [{ ...pat("oasa:1", 0, "ΣΥΝΤΑΓΜΑ - ΠΕΙΡΑΙΑΣ"), stops: ["oasa:n1"] }, { ...pat("oasa:2", 0, "ΠΕΙΡΑΙΑΣ - ΣΥΝΤΑΓΜΑ"), stops: ["oasa:n2"] }];
    expect(withDirections(ps, groups, { 5512: { headsign: "Πειραιάς - Σύνταγμα", stops: ["syn"] }, 5513: { headsign: "Σύνταγμα - Πειραιάς", stops: ["pir"] } })
      .map(p => p.direction)).toEqual([1, 0]);
  });
  it("does not guess from a headsign both groups have: the pattern turns with the others", () => {
    const ps = [pat("oasa:5512", 1, ""), pat("oasa:5513", 0, ""), pat("oasa:9", 0, "")];
    const same = { headsign: "", stops: ["z"] };
    expect(withDirections(ps, groups, { 5512: same, 5513: same }).map(p => p.direction)).toEqual([0, 1, 1]);
  });
  it("turns a pattern the static file does not know with the ones it knows", () => {
    const ps = [pat("oasa:5512", 1, "a"), pat("oasa:5513", 0, "b"), pat("oasa:9999", 1, "c")];
    expect(withDirections(ps, groups).map(p => p.direction)).toEqual([0, 1, 0]);
  });
  it("keeps the patterns as they are without two groups, or when the groups name none of them", () => {
    expect(withDirections(m3, groups)).toBe(m3);
    expect(withDirections(bus, groups.slice(0, 1))).toBe(bus);
  });
});

describe("timesNote", () => {
  it("says which times are live when a card mixes live and timetable times", () => {
    expect(timesNote([{ live: true }, { live: false }])).toBe("έντονα: ζωντανά · πλάγια: πρόγραμμα");
  });
  it("one word when all times are of one kind, nothing with no times", () => {
    expect(timesNote([{ live: false }, { live: false }])).toBe("πρόγραμμα");
    expect(timesNote([{ live: true }])).toBe("ζωντανά");
    expect(timesNote([])).toBeNull();
  });
});

describe("firstDir", () => {
  it("the first direction that has a label: a line with only direction 1 opens on 1", () => {
    expect(firstDir(["Α", "Β"])).toBe(0);
    expect(firstDir([null, "Β"])).toBe(1);
    expect(firstDir(["Α", null])).toBe(0);
    expect(firstDir([null, null])).toBe(0);
  });
});
