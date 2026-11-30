// A line's directions: its variants grouped by last stop ("→ ΣΥΝΤΑΓΜΑ").
// The contract's `direction` field is 0 for every variant of some lines, so it is not used.

import type { LineStatic } from "./types";
import { distM, type LatLon as Pt } from "./stopfix";

export interface DirectionGroup { to: string; variants: string[] }

export function directionGroups(st: LineStatic): DirectionGroup[] {
  const groups = new Map<string, DirectionGroup & { headsign: string }>();
  for (const [id, v] of Object.entries(st.variants)) {
    const last = v.stops[v.stops.length - 1];
    if (!last) continue;
    const g = groups.get(last) ?? { to: st.stops[last]?.name ?? last, headsign: v.headsign, variants: [] };
    g.variants.push(id);
    groups.set(last, g);
  }
  // An alternative route can end at another stop near a terminus (831: ΠΑΝΕΠΙΣΤΗΜΙΟ ΔΥΤΙΚΗΣ ΑΤΤΙΚΗΣ, ~400 m
  // from ΑΙΓΑΛΕΩ). With more than two ends, the end with the fewest variants joins the nearest end within
  // 1 km, until two ends are left or none is near. The app does the same (lib/core/directions.dart).
  const ends = [...groups.keys()];
  const at = (id: string): Pt | null => st.stops[id] ? [st.stops[id].lat, st.stops[id].lon] : null;
  while (ends.length > 2) {
    let best: { from: string; to: string; d: number } | null = null;
    for (const a of [...ends].sort((x, y) => groups.get(x)!.variants.length - groups.get(y)!.variants.length)) {
      const pa = at(a);
      if (!pa) continue;
      for (const b of ends) {
        const pb = b === a ? null : at(b);
        const d = pb ? distM(pa, pb) : Infinity;
        if (d <= 1000 && (!best || d < best.d)) best = { from: a, to: b, d };
      }
      if (best) break;
    }
    if (!best) break;
    groups.get(best.to)!.variants.push(...groups.get(best.from)!.variants);
    groups.delete(best.from);
    ends.splice(ends.indexOf(best.from), 1);
  }
  const all = [...groups.values()];
  // Loops in both directions can end at stops with the same name: tell them apart.
  return all.map(({ to, headsign, variants }) => ({
    to: headsign && all.some(o => o.to === to && o.variants !== variants) ? `${to} (${headsign})` : to,
    variants,
  }));
}

// A vehicle is hidden when its line is focused on other variants. Vehicles with no variant, or one
// missing from the static data (`known`), stay visible.
export const isHidden = (variant: string | null, focus: Set<string> | undefined, known: Set<string>) =>
  !!focus && variant != null && known.has(variant) && !focus.has(variant);

// The direction group a variant belongs to, and the other one of a two-direction line.
export const groupOf = (groups: DirectionGroup[], variant: string | null | undefined) =>
  variant ? groups.find(g => g.variants.includes(variant)) : undefined;

// The direction group holding every focused variant: the whole group, or a trip's part of it.
export const focusGroup = (groups: DirectionGroup[], focus: string[]) =>
  focus.length ? groups.find(g => focus.every(v => g.variants.includes(v))) : undefined;

export function otherDirection(groups: DirectionGroup[], focus: string[] | undefined): DirectionGroup | null {
  if (groups.length !== 2 || !focus) return null;
  const g = focusGroup(groups, focus);
  return g ? groups[1 - groups.indexOf(g)] : null;
}
