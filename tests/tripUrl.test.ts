import { describe, expect, it } from "vitest";
import { tripFromUrl, tripQuery } from "../src/lib/tripUrl";
import type { Place } from "../src/lib/geo";

const place = (label: string, lat: number, lon: number, kind?: Place["kind"]): Place => ({ label, pts: [[lat, lon]], lines: [], kind });

describe("trip links", () => {
  it("carries both ends and their names there and back", () => {
    const q = tripQuery(place("Σύνταγμα", 37.9755123, 23.7348), place("Κηφισιά", 38.0737, 23.808));
    expect(tripFromUrl(q)).toEqual({ from: place("Σύνταγμα", 37.97551, 23.7348), to: place("Κηφισιά", 38.0737, 23.808) });
  });
  it("does not call the sender's location «Η θέση μου» for whoever opens it", () => {
    expect(tripFromUrl(tripQuery(place("Η θέση μου", 37.9, 23.7, "me"), place("Β", 37.8, 23.7)))!.from.label).toBe("Σημείο στον χάρτη");
  });
  it("is null without two points in Greece", () => {
    for (const q of ["", "?from=37.9,23.7", "?from=a,b&to=37.9,23.7", "?from=0,0&to=37.9,23.7", "?from=37.9,23.7,5&to=37.9,23.7"]) expect(tripFromUrl(q)).toBeNull();
  });
});
