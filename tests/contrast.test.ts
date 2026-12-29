import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { badgeTextColor, contrastRatio, PALETTE } from "../src/lib/lineColors";
import { SPEED_STOPS } from "../src/lib/speed";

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
        const ratio = contrastRatio(fg, bg);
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
        const ratio = contrastRatio(fg, bg);
        expect(ratio, `${themeName} ${label} (${fg} on ${bg})`).toBeGreaterThanOrEqual(3.0);
      }
    }
  });

  it("passes WCAG 2.2 SC 1.4.3 (4.5:1) for all rail badges, speed stops, and categorical line palette", () => {
    const metro = JSON.parse(readFileSync(join(ROOT, "public/metro.json"), "utf8")) as { lines: { id: string; color: string }[] };
    const suburban = JSON.parse(readFileSync(join(ROOT, "public/suburban.json"), "utf8")) as { corridors: Record<string, { color: string }> };

    for (const l of metro.lines) {
      const fg = badgeTextColor(l.color);
      expect(contrastRatio(fg, l.color), `metro ${l.id} (${fg} on ${l.color})`).toBeGreaterThanOrEqual(4.5);
    }
    for (const [id, c] of Object.entries(suburban.corridors)) {
      const fg = badgeTextColor(c.color);
      expect(contrastRatio(fg, c.color), `suburban ${id} (${fg} on ${c.color})`).toBeGreaterThanOrEqual(4.5);
    }
    for (const [v, bg] of SPEED_STOPS) {
      const fg = badgeTextColor(bg);
      expect(contrastRatio(fg, bg), `speed ${v} (${fg} on ${bg})`).toBeGreaterThanOrEqual(4.5);
    }
    for (const c of PALETTE) {
      expect(contrastRatio(c.fg, c.bg), `palette ${c.bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
