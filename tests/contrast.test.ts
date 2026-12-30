import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { badgeColors, contrastRatio, parseHex, relativeLuminance } from "../src/lib/contrast";
import { badgeTextColor, contrastRatio as lineContrastRatio, PALETTE } from "../src/lib/lineColors";
import { SPEED_STOPS } from "../src/lib/speed";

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

const ROOT = join(__dirname, "..");
const css = readFileSync(join(ROOT, "src/app.css"), "utf8");

function parseTokens(block: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of block.matchAll(/(--[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{3,6})\b/g)) {
    out[m[1]] = m[2];
  }
  return out;
}

const lightBlock = css.match(/:root\s*\{([\s\S]*?)\}/)?.[1] ?? "";
const darkMediaBlock = css.match(/@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root:not\(\[data-theme="light"\]\)\s*\{([\s\S]*?)\}/)?.[1] ?? "";
const darkAttrBlock = css.match(/:root\[data-theme="dark"\]\s*\{([\s\S]*?)\}/)?.[1] ?? "";

const light = parseTokens(lightBlock);
const dark = { ...light, ...parseTokens(darkAttrBlock) };
const darkMedia = { ...light, ...parseTokens(darkMediaBlock) };

describe("WCAG 2.2 token contrast audit", () => {
  it("keeps @media prefers-color-scheme:dark and [data-theme=dark] token blocks in sync", () => {
    expect(darkMedia).toEqual(dark);
  });

  it("defines forced-colors: active system color mappings", () => {
    expect(css).toContain("@media (forced-colors: active)");
    expect(css).toContain("ButtonBorder");
    expect(css).toContain("HighlightText");
  });

  it("passes WCAG 2.2 SC 1.4.3 (4.5:1) for all semantic text pairs in light and dark themes", () => {
    for (const [themeName, t] of [["light", light], ["dark", dark]] as const) {
      const textPairs: [string, string, string][] = [
        ["--fg on --bg", t["--fg"], t["--bg"]],
        ["--fg on --surface", t["--fg"], t["--surface"]],
        ["--fg on --control", t["--fg"], t["--control"]],
        ["--muted on --bg", t["--muted"], t["--bg"]],
        ["--muted on --surface", t["--muted"], t["--surface"]],
        ["--muted on --control", t["--muted"], t["--control"]],
        ["--accent on --bg", t["--accent"], t["--bg"]],
        ["--accent on --surface", t["--accent"], t["--surface"]],
        ["--accent on --control", t["--accent"], t["--control"]],
        ["--accent on --accent-soft", t["--accent"], t["--accent-soft"]],
        ["--on-accent on --accent", t["--on-accent"], t["--accent"]],
        ["--on-late on --late-text", t["--on-late"], t["--late-text"]],
        ["--on-bad on --bad-text", t["--on-bad"], t["--bad-text"]],
        ["--ok-text on --bg", t["--ok-text"], t["--bg"]],
        ["--late-text on --bg", t["--late-text"], t["--bg"]],
        ["--late-text on --warn-bg", t["--late-text"], t["--warn-bg"]],
        ["--bad-text on --bg", t["--bad-text"], t["--bg"]],
        ["--danger on --bg", t["--danger"], t["--bg"]],
        ["--danger on --control", t["--danger"], t["--control"]],
        ["--late2 on --bg", t["--late2"], t["--bg"]],
        ["--late2 on --control", t["--late2"], t["--control"]],
        ["--lvt-normal on --bg", t["--lvt-normal"], t["--bg"]],
        ["--lvt-normal on --control", t["--lvt-normal"], t["--control"]],
        ["--lvt-worse on --bg", t["--lvt-worse"], t["--bg"]],
        ["--lvt-worse on --control", t["--lvt-worse"], t["--control"]],
        ["--lvt-much on --bg", t["--lvt-much"], t["--bg"]],
        ["--lvt-much on --control", t["--lvt-much"], t["--control"]],
        ["--board-digit on --board", t["--board-digit"], t["--board"]],
      ];
      for (const [label, fg, bg] of textPairs) {
        const ratio = lineContrastRatio(fg, bg);
        expect(ratio, `${themeName} ${label} (${fg} on ${bg})`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("passes WCAG 2.2 SC 1.4.11 (3.0:1) for UI control boundaries, switches, stars, and quality bars", () => {
    for (const [themeName, t] of [["light", light], ["dark", dark]] as const) {
      const nonTextPairs: [string, string, string][] = [
        ["--border-control on --bg", t["--border-control"], t["--bg"]],
        ["--border-control on --surface", t["--border-control"], t["--surface"]],
        ["--border-control on --control", t["--border-control"], t["--control"]],
        ["switch thumb #fff on --border-control", "#ffffff", t["--border-control"]],
        ["--star on --bg", t["--star"], t["--bg"]],
        ["--star on --surface", t["--star"], t["--surface"]],
        ["--star on --control", t["--star"], t["--control"]],
        ["--qbar-normal on --control", t["--qbar-normal"], t["--control"]],
        ["--qbar-worse on --control", t["--qbar-worse"], t["--control"]],
        ["--qbar-much on --control", t["--qbar-much"], t["--control"]],
        ["--lvt-normal bar on --control", t["--lvt-normal"], t["--control"]],
        ["--lvt-worse bar on --control", t["--lvt-worse"], t["--control"]],
        ["--lvt-much bar on --control", t["--lvt-much"], t["--control"]],
      ];
      for (const [label, fg, bg] of nonTextPairs) {
        const ratio = lineContrastRatio(fg, bg);
        expect(ratio, `${themeName} ${label} (${fg} on ${bg})`).toBeGreaterThanOrEqual(3.0);
      }
    }
  });

  it("passes WCAG 2.2 SC 1.4.3 (4.5:1) for all rail badges, speed stops, and categorical line palette", () => {
    const metro = JSON.parse(readFileSync(join(ROOT, "public/metro.json"), "utf8")) as { lines: { id: string; color: string }[] };
    const suburban = JSON.parse(readFileSync(join(ROOT, "public/suburban.json"), "utf8")) as { corridors: Record<string, { color: string }> };

    for (const l of metro.lines) {
      const fg = badgeTextColor(l.color);
      expect(lineContrastRatio(fg, l.color), `metro ${l.id} (${fg} on ${l.color})`).toBeGreaterThanOrEqual(4.5);
    }
    for (const [id, c] of Object.entries(suburban.corridors)) {
      const fg = badgeTextColor(c.color);
      expect(lineContrastRatio(fg, c.color), `suburban ${id} (${fg} on ${c.color})`).toBeGreaterThanOrEqual(4.5);
    }
    for (const [v, bg] of SPEED_STOPS) {
      const fg = badgeTextColor(bg);
      expect(lineContrastRatio(fg, bg), `speed ${v} (${fg} on ${bg})`).toBeGreaterThanOrEqual(4.5);
    }
    for (const c of PALETTE) {
      expect(lineContrastRatio(c.fg, c.bg), `palette ${c.bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
