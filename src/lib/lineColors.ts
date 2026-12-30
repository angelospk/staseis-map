// Each line drawn in detail gets its own colour while it stays on the map: route, vehicles, card and chip.
// Okabe-Ito, a categorical palette that colourblind readers can tell apart; fg keeps the number readable.

export interface LineColor { bg: string; fg: string }

export const PALETTE: readonly LineColor[] = [
  { bg: "#0072B2", fg: "#ffffff" },   // blue
  { bg: "#E69F00", fg: "#000000" },   // orange
  { bg: "#009E73", fg: "#000000" },   // bluish green
  { bg: "#CC79A7", fg: "#000000" },   // reddish purple
  { bg: "#56B4E9", fg: "#000000" },   // sky blue
  { bg: "#D55E00", fg: "#000000" },   // vermillion
];

// A line keeps its slot while it stays; a new line takes the first free slot (wrapping past the palette).
export function assignSlots(lines: readonly string[], prev: ReadonlyMap<string, number>): Map<string, number> {
  const out = new Map<string, number>();
  for (const id of lines) if (prev.has(id)) out.set(id, prev.get(id)!);
  const used = new Set(out.values());
  for (const id of lines) {
    if (out.has(id)) continue;
    let s = 0;
    while (used.has(s)) s++;
    out.set(id, s % PALETTE.length);
    used.add(s);
  }
  return new Map(lines.map(id => [id, out.get(id)!]));
}

export const colorOf = (slots: ReadonlyMap<string, number>, id: string): LineColor | undefined => {
  const s = slots.get(id);
  return s == null ? undefined : PALETTE[s];
};

// WCAG 2.2 relative luminance of a #RGB or #RRGGBB colour, or null if invalid.
export function relativeLuminance(hex: string | null | undefined): number | null {
  if (typeof hex !== "string") return null;
  const raw = hex.trim().replace(/^#/, "");
  const full = raw.length === 3 && /^[0-9a-f]{3}$/i.test(raw)
    ? raw[0] + raw[0] + raw[1] + raw[1] + raw[2] + raw[2]
    : raw.length === 6 && /^[0-9a-f]{6}$/i.test(raw)
      ? raw
      : null;
  if (!full) return null;
  const [r, g, b] = [0, 2, 4].map(i => {
    const s = parseInt(full.slice(i, i + 2), 16) / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// WCAG 2.2 contrast ratio between two hex colours, or null if either is invalid.
export function contrastRatio(a: string | null | undefined, b: string | null | undefined): number | null {
  const la = relativeLuminance(a), lb = relativeLuminance(b);
  if (la == null || lb == null) return null;
  const hi = Math.max(la, lb), lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

// Badge text: the feed's text_color when it reads on bg (WCAG 2.2 AA, 4.5:1), else black or white,
// whichever contrasts more.
export function badgeTextColor(bg: string | null | undefined, preferred?: string | null): string {
  const l = relativeLuminance(bg);
  if (l == null) return "#ffffff";
  if (preferred && (contrastRatio(preferred, bg) ?? 0) >= 4.5) return `#${preferred.trim().replace(/^#/, "")}`;
  const onBlack = (l + 0.05) / 0.05;
  const onWhite = 1.05 / (l + 0.05);
  return onBlack > onWhite ? "#000000" : "#ffffff";
}
