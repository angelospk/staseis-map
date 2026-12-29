import { describe, expect, it } from "vitest";
import { assignSlots, badgeTextColor, colorOf, contrastRatio, PALETTE, relativeLuminance } from "../src/lib/lineColors";
import { SPEED_STOPS } from "../src/lib/speed";

const contrast = (a: string, b: string) => contrastRatio(a, b)!;

describe("PALETTE", () => {
  it("has a distinct colour for 5 picks and the line shown from the city layer", () => {
    expect(PALETTE.length).toBeGreaterThanOrEqual(6);
    expect(new Set(PALETTE.map(c => c.bg.toLowerCase())).size).toBe(PALETTE.length);
  });
  it("keeps the line number readable (WCAG AA, 4.5:1)", () => {
    for (const c of PALETTE) expect(contrast(c.bg, c.fg)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("assignSlots", () => {
  it("gives lines the first free slots in order", () => {
    expect([...assignSlots(["040", "Α1", "550"], new Map())]).toEqual([["040", 0], ["Α1", 1], ["550", 2]]);
  });
  it("keeps the colour of a line while it stays", () => {
    const a = assignSlots(["040", "Α1", "550"], new Map());
    const b = assignSlots(["040", "550"], a);
    expect(b.get("550")).toBe(2);
    const c = assignSlots(["040", "550", "Χ95"], b);
    expect(c.get("Χ95")).toBe(1);   // the freed slot
    expect(c.get("550")).toBe(2);
  });
  it("drops lines that left", () => {
    expect(assignSlots(["040"], new Map([["Α1", 0]])).has("Α1")).toBe(false);
  });
  it("never gives two lines the same slot", () => {
    const ids = ["1", "2", "3", "4", "5", "6"];
    expect(new Set(assignSlots(ids, new Map()).values()).size).toBe(6);
  });
  it("wraps when there are more lines than colours", () => {
    const ids = Array.from({ length: PALETTE.length + 1 }, (_, i) => String(i));
    expect(assignSlots(ids, new Map()).get(String(PALETTE.length))).toBe(0);
  });
});

describe("colorOf", () => {
  it("is the palette colour of the slot", () => {
    expect(colorOf(new Map([["040", 1]]), "040")).toEqual(PALETTE[1]);
  });
  it("is undefined for a line without a slot", () => {
    expect(colorOf(new Map(), "040")).toBeUndefined();
  });
});

describe("badgeTextColor", () => {
  it("picks dark ink on bright STASY and Proastiakos fills and white ink on dark ones", () => {
    expect(badgeTextColor("#00a651")).toBe("#000000"); // M1
    expect(badgeTextColor("#f39200")).toBe("#000000"); // T6 / T7
    expect(badgeTextColor("#D9822B")).toBe("#000000"); // Kiato
    expect(badgeTextColor("#00897B")).toBe("#000000"); // Chalkida
    expect(badgeTextColor("#e30613")).toBe("#ffffff"); // M2
    expect(badgeTextColor("#0072bc")).toBe("#ffffff"); // M3
    expect(badgeTextColor("#7E57C2")).toBe("#ffffff"); // Pirair
  });
  it("achieves at least 4.5:1 contrast for all SPEED_STOPS", () => {
    for (const [, bg] of SPEED_STOPS) {
      expect(contrast(badgeTextColor(bg), bg)).toBeGreaterThanOrEqual(4.5);
    }
  });
  it("preserves a valid feed text_color when it already passes WCAG AA contrast", () => {
    // Dark badge with accessible light feed foreground
    expect(contrast("#ffd54f", "#1a237e")).toBeGreaterThanOrEqual(4.5);
    expect(badgeTextColor("#1a237e", "#ffd54f")).toBe("#ffd54f");
    // Light badge with accessible dark feed foreground
    expect(contrast("#1a237e", "#ffeb3b")).toBeGreaterThanOrEqual(4.5);
    expect(badgeTextColor("#ffeb3b", "#1a237e")).toBe("#1a237e");
    // Preserves accessible 3-digit hex and normalizes missing leading #
    expect(badgeTextColor("#1a237e", "#ff0")).toBe("#ff0");
    expect(badgeTextColor("#1a237e", "ffd54f")).toBe("#ffd54f");
  });
  it("falls back to computed black/white when feed text_color fails contrast or is invalid", () => {
    expect(badgeTextColor("#00a651", "#ffffff")).toBe("#000000"); // M1: white is 3.19:1
    expect(badgeTextColor("#f39200", "#ffffff")).toBe("#000000"); // T6: white is 2.35:1
    expect(badgeTextColor("#D9822B", "#ffffff")).toBe("#000000"); // Kiato: white is 2.92:1
    expect(badgeTextColor("#00897B", "#ffffff")).toBe("#000000"); // Chalkida: white is 4.32:1
    expect(badgeTextColor("#1a237e", "#333333")).toBe("#ffffff"); // dark-on-dark fails
    expect(badgeTextColor("#1a237e", "")).toBe("#ffffff");
    expect(badgeTextColor("#1a237e", "not-a-color")).toBe("#ffffff");
    expect(badgeTextColor("#1a237e", null)).toBe("#ffffff");
    expect(badgeTextColor("#1a237e", undefined)).toBe("#ffffff");
  });
  it("handles 3-digit hex and falls back to white for invalid or missing values", () => {
    expect(badgeTextColor("#fff")).toBe("#000000");
    expect(badgeTextColor("#000")).toBe("#ffffff");
    expect(relativeLuminance("not-a-color")).toBeNull();
    expect(relativeLuminance(undefined)).toBeNull();
    expect(relativeLuminance(null)).toBeNull();
    expect(badgeTextColor("not-a-color")).toBe("#ffffff");
    expect(badgeTextColor(undefined)).toBe("#ffffff");
    expect(badgeTextColor(null)).toBe("#ffffff");
  });
});
