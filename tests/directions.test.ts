import { describe, expect, it } from "vitest";
import { directionGroups, focusGroup, groupOf, isHidden, otherDirection } from "../src/lib/directions";
import s040 from "../src/fixtures/lines-040.json";
import type { LineStatic } from "../src/lib/types";

describe("directionGroups", () => {
  it("groups the variants of 040 by last stop", () => {
    const g = directionGroups(s040 as unknown as LineStatic);
    expect(g.map(x => x.to).sort()).toEqual(["ΠΕΙΡΑΙΑΣ", "ΣΥΝΤΑΓΜΑ"]);
    expect(g.find(x => x.to === "ΣΥΝΤΑΓΜΑ")!.variants.sort()).toEqual(["5512", "5535"]);
  });
  it("gives one group for a line with one direction", () => {
    const one = { id: "x", stops: { a: { name: "A", lat: 0, lon: 0 } },
      variants: { v1: { headsign: "", direction: 0, shape: [], stops: ["b", "a"] }, v2: { headsign: "", direction: 0, shape: [], stops: ["c", "a"] } } };
    expect(directionGroups(one as unknown as LineStatic)).toHaveLength(1);
  });
});

describe("isHidden", () => {
  const focus = new Set(["5512", "5535"]);
  const known = new Set(["5512", "5513", "5535"]);
  it("hides vehicles of other known directions only", () => {
    expect(isHidden("5513", focus, known)).toBe(true);
    expect(isHidden("5512", focus, known)).toBe(false);
    expect(isHidden(null, focus, known)).toBe(false);
    expect(isHidden("9999", focus, known)).toBe(false);   // variant not in static data: unknown
    expect(isHidden("5513", undefined, known)).toBe(false);
  });
});

describe("directionGroups labels", () => {
  it("adds the headsign when two directions end at stops with the same name", () => {
    const st = { id: "x", stops: { a: { name: "ΑΦΕΤΗΡΙΑ", lat: 0, lon: 0 }, b: { name: "ΑΦΕΤΗΡΙΑ", lat: 0, lon: 0 } },
      variants: { v1: { headsign: "ΔΕΞΙΟΣΤΡΟΦΗ", direction: 0, shape: [], stops: ["b", "a"] },
                  v2: { headsign: "ΑΡΙΣΤΕΡΟΣΤΡΟΦΗ", direction: 0, shape: [], stops: ["a", "b"] },
                  v3: { headsign: "", direction: 0, shape: [], stops: [] } } };
    expect(directionGroups(st as unknown as LineStatic).map(g => g.to)).toEqual(["ΑΦΕΤΗΡΙΑ (ΔΕΞΙΟΣΤΡΟΦΗ)", "ΑΦΕΤΗΡΙΑ (ΑΡΙΣΤΕΡΟΣΤΡΟΦΗ)"]);
  });
});

describe("groupOf and otherDirection", () => {
  const g = [{ to: "A", variants: ["1", "2"] }, { to: "B", variants: ["3"] }];
  it("finds a variant's direction", () => {
    expect(groupOf(g, "2")?.to).toBe("A");
    expect(groupOf(g, "9")).toBeUndefined();
    expect(groupOf(g, null)).toBeUndefined();
  });
  it("swaps between the two directions only", () => {
    expect(otherDirection(g, ["1", "2"])?.to).toBe("B");
    expect(otherDirection(g, ["3"])?.to).toBe("A");
    expect(otherDirection(g, undefined)).toBeNull();
    expect(otherDirection(g, ["9"])).toBeNull();
    expect(otherDirection([...g, { to: "C", variants: ["4"] }], ["3"])).toBeNull();
  });
  it("names the direction of a part of a group, in any order (a trip's variants)", () => {
    expect(focusGroup(g, ["2"])?.to).toBe("A");
    expect(focusGroup(g, ["2", "1"])?.to).toBe("A");
    expect(focusGroup(g, ["1", "3"])).toBeUndefined();   // both directions
    expect(otherDirection(g, ["2"])?.to).toBe("B");
  });
});

// 831 (static 2026-11): an alternative route ends at ΠΑΝΕΠΙΣΤΗΜΙΟ ΔΥΤΙΚΗΣ ΑΤΤΙΚΗΣ, ~400 m from ΑΙΓΑΛΕΩ.
describe("directionGroups: a terminus near another joins it", () => {
  const v = (headsign: string, stops: string[]) => ({ headsign, direction: 0, shape: [], stops });
  const s831 = { id: "831",
    stops: { pir: { name: "ΠΕΙΡΑΙΑΣ", lat: 37.93843, lon: 23.63188 }, aig: { name: "ΑΙΓΑΛΕΩ", lat: 38.00245, lon: 23.66935 },
             uni: { name: "ΠΑΝΕΠΙΣΤΗΜΙΟ ΔΥΤΙΚΗΣ ΑΤΤΙΚΗΣ", lat: 38.00116, lon: 23.67369 } },
    variants: { "1886": v("ΠΕΙΡΑΙΑΣ - ΑΙΓΑΛΕΩ", ["pir", "aig"]), "2805": v("ΠΕΙΡΑΙΑΣ - ΑΙΓΑΛΕΩ (ΕΝΑΛΛΑΚΤΙΚΗ)", ["pir", "uni"]),
                "3636": v("ΑΙΓΑΛΕΩ - ΠΕΙΡΑΙΑΣ (ΕΝΑΛΛΑΚΤΙΚΗ)", ["uni", "pir"]), "3637": v("ΑΙΓΑΛΕΩ - ΠΕΙΡΑΙΑΣ", ["aig", "pir"]),
                "4527": v("ΠΕΙΡΑΙΑΣ - ΑΙΓΑΛΕΩ (ΕΝΑΛΛΑΚΤΙΚΗ)", ["pir", "aig"]) } };
  it("gives 831 its two directions", () => {
    const g = directionGroups(s831 as unknown as LineStatic);
    expect(g.map(x => x.to)).toEqual(["ΑΙΓΑΛΕΩ", "ΠΕΙΡΑΙΑΣ"]);
    expect(g[0].variants.sort()).toEqual(["1886", "2805", "4527"]);
    expect(g[1].variants.sort()).toEqual(["3636", "3637"]);
  });
  it("keeps termini more than 1 km apart", () => {
    const far = structuredClone(s831);
    far.stops.uni = { ...far.stops.uni, lat: 38.02, lon: 23.70 };   // ~3.5 km from ΑΙΓΑΛΕΩ
    expect(directionGroups(far as unknown as LineStatic)).toHaveLength(3);
  });
  it("never joins the two directions of a line (both ends at one place)", () => {
    const st = { id: "x", stops: { a: { name: "Α", lat: 38, lon: 23.7 }, b: { name: "Β", lat: 38.001, lon: 23.7 } },
      variants: { v1: v("", ["a", "b"]), v2: v("", ["b", "a"]) } };
    expect(directionGroups(st as unknown as LineStatic)).toHaveLength(2);
  });
  it("breaks ties in variant order: the first of the smallest ends joins its nearest (as the app)", () => {
    const st = { id: "x", variants: { x: v("", ["s", "c"]), "10": v("", ["s", "b"]), "2": v("", ["s", "a"]) },
      stops: { a: { name: "A", lat: 38, lon: 23.7 }, b: { name: "B", lat: 38, lon: 23.71 }, c: { name: "C", lat: 38, lon: 23.705 },
               s: { name: "S", lat: 37.9, lon: 23.7 } } };
    expect(directionGroups(st as unknown as LineStatic)).toEqual([{ to: "B", variants: ["10"] }, { to: "C", variants: ["x", "2"] }]);
  });
});
