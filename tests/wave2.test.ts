import { describe, expect, it } from "vitest";
import { damerauLevenshtein, parseSearchTokens } from "../src/lib/search";
import { findLines, findStops, type StopEntry } from "../src/lib/finder";
import { arrivalDelayTone } from "../src/lib/format";
import { cityCapabilities } from "../src/lib/service";
import type { V2Line } from "../src/lib/v2";

describe("Wave 2 helpers", () => {
  it("parses mode and direction tokens", () => {
    expect(parseSearchTokens("μετρό προς πειραιά")).toEqual({ text: "", mode: "metro", direction: "πειραιά" });
  });

  it("matches mode + line number and direction-only queries in findLines", () => {
    const lines: V2Line[] = [
      { id: "oasa:040", label: "040", mode: "bus", name: "Πειραιάς - Σύνταγμα", name_en: null, color: "#153ce0", text_color: "#fff", source: "oasa" },
      { id: "stasy:M1", label: "M1", mode: "metro", name: "Πειραιάς - Κηφισιά", name_en: null, color: "#00843d", text_color: "#fff", source: "stasy" },
      { id: "stasy:M2", label: "M2", mode: "metro", name: "Ανθούπολη - Ελληνικό", name_en: null, color: "#e30613", text_color: "#fff", source: "stasy" },
    ];
    expect(findLines(lines, "bus 040", []).map(l => l.label)).toEqual(["040"]);
    expect(findLines(lines, "μετρό προς πειραιά", []).map(l => l.label)).toEqual(["M1"]);
    expect(findLines(lines, "040 προς σύνταγμα", []).map(l => l.label)).toEqual(["040"]);
  });

  it("accepts one transposition in damerauLevenshtein and typo fallback in findStops", () => {
    expect(damerauLevenshtein("συνταγμα", "συντγαμα")).toBe(1);
    const stops: StopEntry[] = [
      ["a", "Σύνταγμα", 37.975, 23.735, ["bus"], []],
      ["b", "Ομόνοια", 37.984, 23.728, ["bus"], []],
    ];
    // "Συντγαμα" is NOT a prefix/substring of "Σύνταγμα", exercising the 1-edit typo fallback.
    expect(findStops(stops, "Συντγαμα", []).map(s => s[0])).toEqual(["a"]);
  });

  it("breaks equal-rank ties by distance without overriding stronger name ranks", () => {
    // Far equal-rank stop listed FIRST, near equal-rank stop listed SECOND.
    const equalRank: StopEntry[] = [
      ["far", "Ακαδημία (Άνω)", 38.05, 23.80, ["bus"], []],
      ["near", "Ακαδημία (Κάτω)", 37.978, 23.736, ["bus"], []],
    ];
    expect(findStops(equalRank, "Ακαδημ", [], { position: [37.978, 23.736] }).map(s => s[0])).toEqual(["near", "far"]);

    // Stronger prefix match (farther) must stay above weaker substring match (closer).
    const mixedRank: StopEntry[] = [
      ["sub_near", "Πλατεία Συντάγματος", 37.975, 23.735, ["bus"], []],
      ["prefix_far", "Σύνταγμα", 38.05, 23.80, ["bus"], []],
    ];
    expect(findStops(mixedRank, "Σύνταγμα", [], { position: [37.975, 23.735] }).map(s => s[0])).toEqual(["prefix_far", "sub_near"]);
  });

  it("uses the shared delay thresholds", () => {
    expect(arrivalDelayTone(120)).toBe("late");
    expect(arrivalDelayTone(119)).toBe("on-time");
    expect(arrivalDelayTone(-60)).toBe("early");
    expect(arrivalDelayTone(-59)).toBe("on-time");
  });

  it("reports city capabilities", () => {
    expect(cityCapabilities({ rail: true, service: "live" })).toEqual(["Live GPS", "Μετρό"]);
    expect(cityCapabilities({ rail: false, service: "timetable" })).toEqual(["Μόνο Πρόγραμμα"]);
  });
});
