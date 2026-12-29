import { beforeAll, describe, expect, it } from "vitest";
import { MAP_PICK_PAN_PX, MAP_PICK_PAN_SHIFT_PX, mapPickPanDelta, mapPlace } from "../src/lib/mapPick";
import { loadAccents } from "../src/lib/nearby";
import type { TripIndex } from "../src/lib/geo";

const ix = { v: "1", l: {}, s: [["ΣΥΝΤΑΓΜΑ", 37.9755, 23.7348], ["ΟΜΟΝΟΙΑ", 37.9841, 23.728]] } as TripIndex;

describe("mapPlace", () => {
  beforeAll(loadAccents);
  it("is exactly the tapped point, named after the nearest stop", () => {
    expect(mapPlace([37.976, 23.735], ix)).toMatchObject({ label: "Κοντά σε Σύνταγμα", pts: [[37.976, 23.735]], lines: [] });
  });
  it("has no stop name when none is within 200 m, or while the stops are not loaded", () => {
    expect(mapPlace([37.99, 23.75], ix).label).toBe("Σημείο στον χάρτη");
    expect(mapPlace([37.976, 23.735], undefined).label).toBe("Σημείο στον χάρτη");
  });
});

describe("mapPickPanDelta", () => {
  it("maps Arrow keys to pixel pan deltas with a larger Shift step", () => {
    expect(mapPickPanDelta("ArrowUp")).toEqual([0, -MAP_PICK_PAN_PX]);
    expect(mapPickPanDelta("ArrowDown")).toEqual([0, MAP_PICK_PAN_PX]);
    expect(mapPickPanDelta("ArrowLeft")).toEqual([-MAP_PICK_PAN_PX, 0]);
    expect(mapPickPanDelta("ArrowRight")).toEqual([MAP_PICK_PAN_PX, 0]);
    expect(mapPickPanDelta("ArrowRight", true)).toEqual([MAP_PICK_PAN_SHIFT_PX, 0]);
    expect(mapPickPanDelta("Enter")).toBeNull();
    expect(mapPickPanDelta(" ")).toBeNull();
  });
});
