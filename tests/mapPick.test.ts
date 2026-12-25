import { beforeAll, describe, expect, it } from "vitest";
import { mapPlace } from "../src/lib/mapPick";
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
