import { describe, expect, it } from "vitest";
import { AREA_MAX, areaStops, areaVehicles, nearestStopName, stableTop, type AreaBus } from "../src/lib/area";
import { stationCard } from "../src/lib/legacy";
import type { MetroData } from "../src/lib/metro";
import type { SuburbanTrain } from "../src/lib/trains";
import type { TripIndex } from "../src/lib/trip";
import type { View } from "../src/lib/tiles";

const view: View = { north: 38.005, south: 37.985, east: 23.755, west: 23.725 };
const centre: [number, number] = [37.995, 23.740];   // [lat, lon]

// 100 at the centre, 101..109 inside the view in growing distance, four just outside the
// four sides, one stop with no id, and one stop far east inside the view (a line stops there).
const stops: TripIndex["s"] = [
  ["ΚΕΝΤΡΟ", 37.995, 23.740, "100"],
  ...Array.from({ length: 9 }, (_, i): [string, number, number, string] => {
    const k = i + 1;
    return [`ΣΤΑΣΗ ${k}`, 37.995 + k * 0.0002, 23.740, `10${k}`];
  }),
  ["ΧΩΡΙΣ ID", 37.9955, 23.7405, undefined],
  ["ΒΟΡΡΑΣ ΕΞΩ", 38.006, 23.740, "N1"],
  ["ΝΟΤΟΣ ΕΞΩ", 37.984, 23.740, "S1"],
  ["ΑΝΑΤΟΛΗ ΕΞΩ", 37.995, 23.756, "E1"],
  ["ΔΥΣΗ ΕΞΩ", 37.995, 23.724, "W1"],
];

const ix: TripIndex = {
  v: "t",
  s: stops,
  l: {
    "040": { a: [0, 1] },
    "10": { b: [0, 2] },
  },
};

const metro: MetroData = {
  source: "t",
  lines: [],
  stations: [
    { name: "ΣΥΝΤΑΓΜΑ", lat: 37.995, lon: 23.742, lines: ["M2", "M3"] },
    { name: "ΕΞΩ", lat: 38.008, lon: 23.742, lines: ["M1"] },   // outside the view, within the corner radius
  ],
};

describe("areaStops", () => {
  it("keeps only stops inside all four sides of the view", () => {
    const rows = areaStops(view, ix, metro, null, 50);
    const keys = rows.map(r => r.key);
    for (const outside of ["N1", "S1", "E1", "W1"]) expect(keys).not.toContain(`s:${outside}`);
    expect(keys).toContain("s:100");
    expect(keys).toContain("s:109");
    expect(keys).not.toContain("s:undefined");
  });

  it("leaves out stops with no id and lists lines only for the kept bus stops", () => {
    const rows = areaStops(view, ix, metro, null, 50);
    expect(rows.some(r => r.kind === "bus" && r.name === "ΧΩΡΙΣ ID")).toBe(false);
    const first = rows.find(r => r.key === "s:100");
    expect(first).toMatchObject({ kind: "bus", name: "ΚΕΝΤΡΟ", m: 0 });
    expect(first!.lines).toEqual(["10", "040"]);
    expect(first!.card).toMatchObject({ kind: "stop", id: "oasa:100" });
  });

  it("orders stops nearest to the centre first", () => {
    const rows = areaStops(view, ix, metro, null, 50);
    const ms = rows.map(r => r.m);
    expect(ms).toEqual([...ms].sort((a, b) => a - b));
    expect(rows[0].key).toBe("s:100");
  });

  it("cuts the result to max, by default AREA_MAX = 8", () => {
    expect(AREA_MAX).toBe(8);
    const all = areaStops(view, ix, metro, null, 50);
    const eight = areaStops(view, ix, metro, null, 8);
    expect(eight).toHaveLength(8);
    expect(eight).toEqual(all.slice(0, 8));
    expect(areaStops(view, ix, metro, null)).toEqual(eight);
  });

  it("a metro station inside the view is listed with its stationCard", () => {
    const rows = areaStops(view, ix, metro, null, 50);
    const card = stationCard("ΣΥΝΤΑΓΜΑ", ["M2", "M3"]);
    const rail = rows.find(r => r.key === `r:${card.id}`);
    expect(rail).toBeDefined();
    expect(rail).toMatchObject({ kind: "metro", name: "ΣΥΝΤΑΓΜΑ", card });
    expect(rail!.card).toEqual(card);
    expect(rail!.lines).toEqual(["M2", "M3"]);
    // The station beyond the north side does not enter the list, though it is within the corner radius.
    expect(rows.some(r => r.name === "ΕΞΩ")).toBe(false);
  });
});

describe("areaVehicles", () => {
  const nowS = 1_000;
  const bus = (line: string, id: string, lat: number, lon: number, position_at: number, delay_s: number | null, to = ""): AreaBus =>
    ({ line, id, lat, lon, position_at, delay_s, to });

  it("keeps only vehicles inside the view, nearest first, and skips vehicles 601 s old", () => {
    const buses: AreaBus[] = [
      bus("040", "1", 37.995, 23.740, nowS - 10, 0, "Σύνταγμα"),
      bus("041", "2", 37.994, 23.740, nowS - 601, 0, "Πειραιάς"),
      bus("051", "4", 38.006, 23.740, nowS - 10, 0, "Βόρεια"),
      bus("052", "5", 37.995, 23.756, nowS - 10, 0, "Ανατολικά"),
      bus("053", "6", 37.984, 23.740, nowS - 10, 0, "Νότια"),
      bus("054", "7", 37.995, 23.724, nowS - 10, 0, "Δυτικά"),
    ];
    const rows = areaVehicles(view, { buses, trains: [], nowS, only: { fresh: false, onTime: false } });
    expect(rows.map(r => r.key)).toEqual(["v:040/1"]);
    expect(rows[0]).toMatchObject({ kind: "bus", line: "040", id: "1", delay_s: 0, age_s: 10, to: "Σύνταγμα", card: { kind: "vehicle", id: "oasa:1", line: "oasa:040" } });
  });

  it("only.onTime drops a vehicle with delay 400 s", () => {
    const buses: AreaBus[] = [
      bus("042", "3", 37.995, 23.740, nowS - 10, 400, "Τρίτη"),
      bus("040", "1", 37.995, 23.740, nowS - 10, 0, "Σύνταγμα"),
      bus("043", "5", 37.995, 23.740, nowS - 10, 100, "Πέμπτη"),
    ];
    const rows = areaVehicles(view, { buses, trains: [], nowS, only: { fresh: false, onTime: true } });
    expect(rows.map(r => r.key)).toEqual(["v:040/1", "v:043/5"]);
    expect(areaVehicles(view, { buses, trains: [], nowS, only: { fresh: false, onTime: false } }).map(r => r.key)).toEqual(["v:042/3", "v:040/1", "v:043/5"]);
  });

  it("only.fresh drops a vehicle whose position is older than 90 s", () => {
    const buses: AreaBus[] = [
      bus("040", "1", 37.995, 23.740, nowS - 100, 0),
      bus("041", "2", 37.995, 23.740, nowS - 10, 0),
    ];
    expect(areaVehicles(view, { buses, trains: [], nowS, only: { fresh: true, onTime: false } }).map(r => r.key)).toEqual(["v:041/2"]);
    expect(areaVehicles(view, { buses, trains: [], nowS, only: { fresh: false, onTime: false } }).map(r => r.key)).toEqual(["v:040/1", "v:041/2"]);
  });

  it("keeps stale positions with their age_s for buses and suburban trains", () => {
    const buses: AreaBus[] = [bus("040", "1", 37.995, 23.740, nowS - 180, 0)];
    const trains: SuburbanTrain[] = [
      { train: "1230", corridor: "PIRAIR", service: "Suburban", lat: 37.9955, lon: 23.7405, course: 90, speed_kmh: 60,
        delay_min: 2, from: "", to: "Αεροδρόμιο", next_station: "", position_at: nowS - 210 },
    ];
    const rows = areaVehicles(view, { buses, trains, nowS, only: { fresh: false, onTime: false } });
    expect(rows.find(r => r.key === "v:040/1")).toMatchObject({ age_s: 180 });
    expect(rows.find(r => r.key === "t:1230")).toMatchObject({ age_s: 210 });
  });

  it("the same line/id twice gives one row and the first wins", () => {
    const buses: AreaBus[] = [
      bus("050", "9", 37.995, 23.740, nowS - 10, 0, "Πρώτη"),
      bus("050", "9", 37.999, 23.745, nowS - 10, 0, "Δεύτερη"),
      bus("051", "8", 37.996, 23.741, nowS - 10, 0, "Άλλη"),
    ];
    const rows = areaVehicles(view, { buses, trains: [], nowS, only: { fresh: false, onTime: false } });
    expect(rows.filter(r => r.key === "v:050/9")).toHaveLength(1);
    const row = rows.find(r => r.key === "v:050/9")!;
    expect(row).toMatchObject({ to: "Πρώτη", lat: 37.995, lon: 23.740 });
  });

  it("orders vehicles nearest to the centre first and has no limit", () => {
    const buses: AreaBus[] = Array.from({ length: 12 }, (_, i) =>
      bus("07" + (i % 3), `b${i}`, 37.99 + i * 0.0004, 23.736, nowS - 10, 0));
    const rows = areaVehicles(view, { buses, trains: [], nowS, only: { fresh: false, onTime: false } });
    expect(rows).toHaveLength(12);
    const ms = rows.map(r => r.m);
    expect(ms).toEqual([...ms].sort((a, b) => a - b));
  });

  it("lists a suburban train with its trainCard and delay in seconds", () => {
    const trains: SuburbanTrain[] = [
      { train: "1230", corridor: "PIRAIR", service: "Suburban", lat: 37.9955, lon: 23.7405, course: 90, speed_kmh: 60,
        delay_min: 2, from: "", to: "Αεροδρόμιο", next_station: "", position_at: nowS - 20 },
      { train: "1231", corridor: "PIRAIR", service: "Suburban", lat: 38.01, lon: 23.7405, course: 90, speed_kmh: 60,
        delay_min: null, from: "", to: "Πειραιάς", next_station: "", position_at: nowS - 20 },
    ];
    const rows = areaVehicles(view, { buses: [], trains, nowS, only: { fresh: false, onTime: false } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      key: "t:1230", kind: "suburban", line: "proastiakos:PIRAIR", id: "1230", delay_s: 120, age_s: 20, to: "Αεροδρόμιο",
      card: { kind: "vehicle", id: "proastiakos:1230", line: "proastiakos:PIRAIR" },
    });
  });
});

describe("stableTop", () => {
  const row = (key: string) => ({ key });

  it("keeps the previous order for rows still present, drops missing ones, appends new ones and cuts to max", () => {
    const prev = ["a", "b", "c"];
    const next = [row("c"), row("d"), row("a"), row("e")];
    expect(stableTop(prev, next, 10).map(r => r.key)).toEqual(["a", "c", "d", "e"]);
    expect(stableTop(prev, next, 3).map(r => r.key)).toEqual(["a", "c", "d"]);
    expect(stableTop(["a", "b"], [row("x")], 8).map(r => r.key)).toEqual(["x"]);
    expect(stableTop(["a"], [], 8)).toEqual([]);
  });
});

describe("nearestStopName", () => {
  it("returns the name of the nearest stop within 400 m and null past it", () => {
    expect(nearestStopName(ix, centre[0], centre[1])).toBe("ΚΕΝΤΡΟ");
    expect(nearestStopName(ix, centre[0], centre[1] + 0.0001)).toBe("ΚΕΝΤΡΟ");
    expect(nearestStopName(ix, 38.02, 23.78)).toBeNull();
    expect(nearestStopName(ix, 38.02, 23.78, 5000)).not.toBeNull();
  });
});
