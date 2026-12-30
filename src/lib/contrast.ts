// WCAG 2.x relative-luminance and contrast-ratio helpers for build-time badge verification.

export type Rgb = readonly [number, number, number];

const FALLBACK_BG = "#1a56c4";
const WHITE = "#ffffff";
const BLACK = "#000000";

export function parseHex(color: string | null | undefined): Rgb | null {
  if (!color) return null;
  const raw = color.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{3}$/.test(raw)) {
    return [
      parseInt(raw[0] + raw[0], 16),
      parseInt(raw[1] + raw[1], 16),
      parseInt(raw[2] + raw[2], 16),
    ];
  }
  if (/^[0-9a-fA-F]{6}$/.test(raw)) {
    return [
      parseInt(raw.slice(0, 2), 16),
      parseInt(raw.slice(2, 4), 16),
      parseInt(raw.slice(4, 6), 16),
    ];
  }
  return null;
}

export function formatHex([r, g, b]: Rgb): string {
  const hex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

// WCAG 2.2 relative luminance: https://www.w3.org/TR/WCAG22/#dfn-relative-luminance
export function relativeLuminance([r, g, b]: Rgb): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export function contrastRatioRgb(a: Rgb, b: Rgb): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

export function contrastRatio(fgHex: string, bgHex: string): number {
  const fg = parseHex(fgHex);
  const bg = parseHex(bgHex);
  if (!fg || !bg) return 0;
  return contrastRatioRgb(fg, bg);
}

// Darken an RGB color proportionally toward black (preserving hue) until white text achieves minContrast.
function darkenForWhite(rgb: Rgb, minContrast: number): Rgb {
  let lo = 0;
  let hi = 1;
  let best: Rgb = [0, 0, 0];
  for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) / 2;
    const candidate: Rgb = [Math.floor(rgb[0] * mid), Math.floor(rgb[1] * mid), Math.floor(rgb[2] * mid)];
    if (contrastRatioRgb([255, 255, 255], candidate) >= minContrast) {
      best = candidate;
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return best;
}

// Guarantees every emitted badge meets at least minContrast (4.5:1 for WCAG 2.2 AA normal text).
// Preserves the feed's bg/fg when already compliant; otherwise picks #ffffff or #000000 (or darkens bg if needed).
export function badgeColors(
  bg: string | null | undefined,
  fg: string | null | undefined,
  minContrast = 4.5,
): { bg: string; fg: string } {
  const bgRgb = parseHex(bg) ?? parseHex(FALLBACK_BG)!;
  const bgHex = formatHex(bgRgb);
  const fgRgb = parseHex(fg);
  if (fgRgb && contrastRatioRgb(fgRgb, bgRgb) >= minContrast) {
    return { bg: bgHex, fg: formatHex(fgRgb) };
  }
  const whiteRatio = contrastRatioRgb([255, 255, 255], bgRgb);
  const blackRatio = contrastRatioRgb([0, 0, 0], bgRgb);
  if (whiteRatio >= blackRatio && whiteRatio >= minContrast) {
    return { bg: bgHex, fg: WHITE };
  }
  if (blackRatio >= minContrast) {
    return { bg: bgHex, fg: BLACK };
  }
  return { bg: formatHex(darkenForWhite(bgRgb, minContrast)), fg: WHITE };
}
