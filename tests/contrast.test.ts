import { describe, expect, it } from "vitest";
import { badgeColors, contrastRatio, parseHex, relativeLuminance } from "../src/lib/contrast";

describe("WCAG relative-luminance contrast helper", () => {
  it("parses 3- and 6-digit hex colors with or without #", () => {
    expect(parseHex("#fff")).toEqual([255, 255, 255]);
    expect(parseHex("#00a651")).toEqual([0, 166, 81]);
    expect(parseHex("f39200")).toEqual([243, 146, 0]);
    expect(parseHex("")).toBeNull();
    expect(parseHex("not-a-color")).toBeNull();
  });

  it("computes WCAG relative luminance and contrast ratio accurately", () => {
    expect(relativeLuminance([0, 0, 0])).toBe(0);
    expect(relativeLuminance([255, 255, 255])).toBe(1);
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
    // Athens M1 (#00a651) and T6/T7 (#f39200) against white match the live axe-core ratios.
    expect(contrastRatio("#ffffff", "#00a651")).toBeCloseTo(3.195, 2);
    expect(contrastRatio("#ffffff", "#f39200")).toBeCloseTo(2.354, 2);
  });

  it("preserves already-compliant badge pairs", () => {
    expect(badgeColors("#153ce0", "#ffffff")).toEqual({ bg: "#153ce0", fg: "#ffffff" });
    expect(badgeColors("#e30613", "#ffffff")).toEqual({ bg: "#e30613", fg: "#ffffff" });
    expect(badgeColors("#0072bc", "#ffffff")).toEqual({ bg: "#0072bc", fg: "#ffffff" });
  });

  it("switches low-contrast Athens rail badges to high-contrast text (>= 4.5:1)", () => {
    const cases: [string, string][] = [
      ["#00a651", "#ffffff"], // M1 (3.19:1)
      ["#f39200", "#ffffff"], // T6 / T7 (2.35:1)
      ["#3b9c5c", "#ffffff"], // proastiakos-like green
      ["#e6b800", "#ffffff"], // yellow
      ["#787878", "#ffffff"], // mid-gray
    ];
    for (const [bg, fg] of cases) {
      const out = badgeColors(bg, fg);
      expect(contrastRatio(out.fg, out.bg)).toBeGreaterThanOrEqual(4.5);
    }
    expect(badgeColors("#00a651", "#ffffff")).toEqual({ bg: "#00a651", fg: "#000000" });
    expect(badgeColors("#f39200", "#ffffff")).toEqual({ bg: "#f39200", fg: "#000000" });
  });

  it("darkens bg while preserving hue when neither black nor white reaches a higher target", () => {
    const out = badgeColors("#00a651", "#ffffff", 7);
    expect(out.fg).toBe("#ffffff");
    expect(contrastRatio(out.fg, out.bg)).toBeGreaterThanOrEqual(7);
  });

  it("falls back to a compliant default when bg is missing or invalid", () => {
    const out = badgeColors("", "");
    expect(contrastRatio(out.fg, out.bg)).toBeGreaterThanOrEqual(4.5);
  });
});
