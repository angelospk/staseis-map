import { describe, expect, it } from "vitest";
import { damerauLevenshtein, parseSearchTokens } from "../src/lib/search";
import { findStops } from "../src/lib/finder";
import { arrivalDelayTone } from "../src/lib/format";
import { cityCapabilities } from "../src/lib/service";

describe("Wave 2 helpers", () => {
  it("parses mode and direction tokens", () => {
    expect(parseSearchTokens("μετρό προς πειραιά")).toEqual({ text: "", mode: "metro", direction: "πειραιά" });
  });
  it("accepts one transposition", () => expect(damerauLevenshtein("συνταγμα", "συντγαμα")).toBe(1));
  it("uses position as a tie breaker and typo fallback", () => {
    const stops = [["a", "Σύνταγμα", 37.975, 23.735, ["bus"], []], ["b", "Σύνταγμ", 37.98, 23.74, ["bus"], []]] as const;
    expect(findStops(stops as never, "Συνταγμ", [], { position: [37.975, 23.735] })[0][0]).toBe("a");
  });
  it("uses the shared delay thresholds", () => {
    expect(arrivalDelayTone(120)).toBe("late");
    expect(arrivalDelayTone(-60)).toBe("early");
  });
  it("reports city capabilities", () => {
    expect(cityCapabilities({ rail: true, service: "live" })).toEqual(["Live GPS", "Μετρό"]);
    expect(cityCapabilities({ rail: false, service: "timetable" })).toEqual(["Μόνο Πρόγραμμα"]);
  });
});
