import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { fetchTrains } from "../src/lib/api";
import { lineTrains, railMotions, runIds, stasyFromV2, suburbanFromV2, trainsFC } from "../src/lib/trains";
import type { Corridor } from "../src/lib/suburban";

const read = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/v2/${name}`, import.meta.url), "utf8"));
const railBody = read("rail-vehicles.json");
const suburbanBody = read("suburban-vehicles.json");

describe("rail polling endpoints", () => {
  it("polls /v2/vehicles/rail and /v2/vehicles/suburban, not the old /v1 rail vehicles", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (u: string) => { urls.push(u); return new Response("{}", { status: 200 }); });
    await fetchTrains("metro");
    await fetchTrains("suburban");
    vi.unstubAllGlobals();
    expect(urls).toEqual([
      "https://transit.haroldpoi.dev/v2/vehicles/rail",
      "https://transit.haroldpoi.dev/v2/vehicles/suburban",
    ]);
  });
});

describe("stasyFromV2", () => {
  it("reads the recorded /v2/vehicles/rail answer for metro and tram, with motions by trip", () => {
    const colors = { M1: "#00a651", M2: "#e30613", M3: "#0072bc", T6: "#f39200", T7: "#f39200" };
    const trains = stasyFromV2(railBody, colors);
    expect(trains.length).toBe(railBody.vehicles.length);
    const first = railBody.vehicles[0];
    const trip = first.run.split(":")[2];
    expect(trains.find(t => t.trip === trip)).toMatchObject({
      trip, line: first.line.slice(first.line.indexOf(":") + 1),
      route_color: colors[first.line.slice(first.line.indexOf(":") + 1) as keyof typeof colors], headsign: first.headsign,
    });
    const motions = railMotions(railBody);
    expect(Object.keys(motions).sort()).toEqual(trains.map(t => t.trip).sort());
    expect(runIds(railBody)).toMatchObject({ [trip]: first.id });
    const fc = trainsFC({ stasy: trains, suburban: [], corridors: {}, nowS: railBody.updated_at + 60, sel: null, motions });
    expect(fc.features.some(f => f.properties?.glyph === "metro")).toBe(true);
    expect(fc.features.some(f => f.properties?.glyph === "tram")).toBe(true);
    // A picked line card can still list its trains.
    expect(lineTrains({ kind: "metro", id: "M1" }, trains, [], railBody.updated_at).length).toBeGreaterThan(0);
  });
  it("keeps malformed rows out instead of throwing", () => {
    expect(stasyFromV2({ vehicles: [{ id: 1 }, null] })).toEqual([]);
    expect(stasyFromV2({ vehicles: "x" })).toEqual([]);
  });
});

describe("malformed rail motions", () => {
  const base = { id: "stasy:run:1:2026-12-28", run: "stasy:run:1:2026-12-28", line: "stasy:M1", mode: "metro" };
  it("drops a malformed path or knot instead of throwing", () => {
    expect(railMotions({ vehicles: [
      { ...base, motion: { path: {}, knots: [[0, 1]] } },
      { ...base, motion: { path: [[38, 23], [38, 24]], knots: [[0, "x"]] } },
      { ...base, motion: { path: [[38, 23], [38, 24]], knots: [[0, 2], [1, 1]] } },
      { ...base, motion: { path: [[38, 23], [38, 24]], knots: [[0, 1], [0, 1]] } },
    ] })).toEqual({});
  });
  it("uses the trip from the run or the vehicle id for both motions and run ids", () => {
    expect(runIds({ vehicles: [{ id: "stasy:run:9:2026-12-28", run: null }] })).toEqual({ "9": "stasy:run:9:2026-12-28" });
    expect(Object.keys(railMotions({ vehicles: [{ ...base, run: null, id: "stasy:run:7:2026-12-28",
      motion: { path: [[38, 23], [38, 23.01]], knots: [[0, 1], [1, 2]] } }] }))).toEqual(["7"]);
  });
});

describe("suburbanFromV2", () => {
  const corridors: Record<string, Corridor> = {
    PIRAIR: { name: "Πειραιάς – Αεροδρόμιο", color: "#7E57C2", stations: [], path: [] },
    KIATO: { name: "Πειραιάς – Κιάτο", color: "#D9822B", stations: [], path: [] },
    CHALKIDA: { name: "Αθήνα – Χαλκίδα", color: "#7E57C2", stations: [], path: [] },
  };
  it("reads the recorded /v2/vehicles/suburban answer for the Proastiakos", () => {
    const trains = suburbanFromV2(suburbanBody);
    expect(trains.length).toBe(suburbanBody.vehicles.length);
    const first = suburbanBody.vehicles[0];
    const train = trains.find(t => t.train === first.label);
    expect(train).toMatchObject({
      train: first.label, corridor: first.line.slice(first.line.indexOf(":") + 1),
      lat: first.position.lat, lon: first.position.lon, course: first.position.bearing,
      position_at: first.position.at, delay_min: first.delay_s / 60,
    });
    expect(train?.speed_kmh).toBeCloseTo(first.motion.speed * 3.6, 6);
    const fc = trainsFC({ stasy: [], suburban: trains, corridors, nowS: suburbanBody.updated_at, sel: null });
    expect(fc.features.length).toBe(trains.length);
    for (const f of fc.features) expect(f.properties?.kind).toBe("suburban");
  });
  it("leaves out rows without a GPS fix or a corridor", () => {
    expect(suburbanFromV2({ vehicles: [{ id: "proastiakos:1", label: "1", line: "proastiakos:PIRAIR", position: { kind: "estimate" } }] })).toEqual([]);
    expect(suburbanFromV2({ vehicles: "x" })).toEqual([]);
  });
});
