import { beforeEach, describe, expect, it } from "vitest";
import { ALL_MODES, filterModes, loadModes, modesParam, saveModes, toggleMode } from "../src/lib/planModes";
import type { PlanResponse } from "../src/lib/plan";

const ride = (mode: string) => ({ kind: "ride", mode, line: "x", from: { stop: null }, to: { stop: null }, depart_at: 0, arrive_at: 1 });
const r = { lines: {}, stops: {}, itineraries: [
  { depart_at: 0, arrive_at: 1, legs: [ride("trolley")] },
  { depart_at: 0, arrive_at: 1, legs: [ride("bus"), ride("metro")] },
  { depart_at: 0, arrive_at: 1, legs: [ride("suburban")] },
] } as unknown as PlanResponse;

describe("the planner's modes", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    Object.assign(globalThis, { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } });
    saveModes(ALL_MODES);   // drops a choice held from a test whose storage failed
    store.clear();
  });
  it("starts with all, and keeps the rider's choice", () => {
    expect(loadModes()).toEqual(ALL_MODES);
    saveModes(["bus"]);
    expect(loadModes()).toEqual(["bus"]);
    store.set("planModes", "[\"boat\"]");
    expect(loadModes()).toEqual(ALL_MODES);
    store.set("planModes", "{");
    expect(loadModes()).toEqual(ALL_MODES);
  });
  it("keeps the choice for this visit when storage refuses it", () => {
    Object.assign(globalThis, { localStorage: { getItem: () => null, setItem: () => { throw new Error("full"); } } });
    saveModes(["metro"]);
    expect(loadModes()).toEqual(["metro"]);
  });
  it("never turns the last mode off", () => {
    expect(toggleMode(["bus"], "bus")).toEqual(["bus"]);
    expect(toggleMode(["bus"], "tram")).toEqual(["bus", "tram"]);
    expect(toggleMode(ALL_MODES, "metro")).toEqual(["bus", "tram", "suburban"]);
  });
  it("asks the server only when some are off, and drops what an old server still sends", () => {
    expect(modesParam(ALL_MODES)).toBe("");
    expect(modesParam(["bus", "tram"])).toBe("&modes=bus,tram");
    expect(filterModes(r, ["bus"]).itineraries).toEqual([r.itineraries[0]]);
    expect(filterModes(r, ["bus", "metro"]).itineraries).toEqual(r.itineraries.slice(0, 2));
    expect(filterModes(r, ALL_MODES)).toBe(r);
  });
});
