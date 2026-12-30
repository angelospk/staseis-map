// Simple display mode (item 6): one saved displayMode, the URL link that can set it, and the pure helpers
// of the first-run steps (pole choices and the best-one-plus-one planner list).
import { distanceM } from "./glide";
import { fold } from "./search";
import { linesAt, twins } from "./stops";
import { towardsOf } from "./towards";
import type { TripIndex } from "./trip";

export type DisplayMode = "simple" | "advanced";

export const isDisplayMode = (v: unknown): v is DisplayMode => v === "simple" || v === "advanced";

export function displayFromUrl(search: string): DisplayMode | null {
  const v = new URLSearchParams(search).get("display");
  return isDisplayMode(v) ? v : null;
}

// Simple sets data-mode="simple" (app.css scales the root and the shell/panels read it); Advanced leaves none.
export function applyDisplayMode(m: DisplayMode, root: HTMLElement = document.documentElement) {
  if (m === "simple") root.dataset.mode = "simple";
  else root.removeAttribute("data-mode");
}

export interface Pole {
  i: number;
  id: string;
  towards: string[];
  next: string | null;
  lines: string[];
  opposite: boolean;
}

const circ = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

// The most common next stop over every variant through k, or null at a terminus.
function nextStop(ix: TripIndex, k: number): string | null {
  const counts = new Map<number, number>();
  for (const line of Object.keys(ix.l).sort((a, b) => a.localeCompare(b, "el", { numeric: true }))) {
    for (const seq of Object.values(ix.l[line])) {
      for (let p = 0; p < seq.length; p++) {
        if (seq[p] !== k) continue;
        const nx = seq[p + 1];
        if (nx != null && nx !== k) counts.set(nx, (counts.get(nx) ?? 0) + 1);
      }
    }
  }
  if (!counts.size) return null;
  let best = -1, bestCount = -1;
  for (const [idx, n] of counts) {
    if (n > bestCount || (n === bestCount && idx >= 0 && best >= 0 && (ix.s[idx]?.[0] ?? "").localeCompare(ix.s[best]?.[0] ?? "", "el") < 0)) {
      best = idx;
      bestCount = n;
    }
  }
  return best >= 0 ? ix.s[best]?.[0] ?? null : null;
}

// The poles a rider can choose between for a group of stops: the group's stops plus their same-name twins
// across the street, no duplicates, stops without an id skipped. First pole given stays first; then similar
// bearings; then the opposite side of the road (>=135 deg apart and within 90 m).
export function poleChoices(ix: TripIndex, idx: number[]): Pole[] {
  const seen = new Set<number>();
  const order: number[] = [];
  const add = (k: number) => {
    const s = ix.s[k];
    if (!s || !s[3] || seen.has(k)) return;
    seen.add(k);
    order.push(k);
  };
  for (const k of idx) add(k);
  for (const k of idx) {
    const s = ix.s[k];
    if (!s) continue;
    const key = fold(s[0]);
    for (const t of twins(ix, k)) {
      const ts = ix.s[t.i];
      if (ts && ts[3] && fold(ts[0]) === key) add(t.i);
    }
  }
  if (!order.length) return [];
  const first = order[0];
  const firstS = ix.s[first];
  const firstBearing = towardsOf(ix, first).bearing;
  const poles: Pole[] = order.map(k => {
    const s = ix.s[k];
    const info = towardsOf(ix, k);
    const opposite = k !== first && firstBearing != null && info.bearing != null
      && circ(info.bearing, firstBearing) >= 135
      && distanceM([firstS[2], firstS[1]], [s[2], s[1]]) <= 90;
    return {
      i: k,
      id: s[3]!,
      towards: info.towards,
      next: nextStop(ix, k),
      lines: linesAt(ix, k).map(l => l.line),
      opposite,
    };
  });
  const [head, ...rest] = poles;
  rest.sort((a, b) => Number(a.opposite) - Number(b.opposite));
  return [head, ...rest];
}

// At most two rows: the .best row (else the first), then the first other row; the input is left alone.
export function bestPlusOne<T extends { best?: boolean }>(rows: readonly T[]): T[] {
  if (rows.length <= 2) return [...rows];
  const best = rows.findIndex(r => r.best);
  const first = best >= 0 ? best : 0;
  const other = rows.findIndex((_, i) => i !== first);
  return [rows[first], rows[other]].filter((r): r is T => r !== undefined);
}
