// «Στάσεις και οχήματα στην περιοχή»: the stops and live vehicles inside the map view, as a plain list
// beside the map (AreaPanel). Pure functions: the view is a plain {north, south, east, west} rectangle.

import type { Card } from "./cards";
import { delayClass, isGonePos, passes, type Only } from "./format";
import { distanceM } from "./glide";
import { busStopCard, busVehicleCard, trainCard } from "./legacy";
import type { MetroData } from "./metro";
import { nearbyRail, type NearKind } from "./nearby";
import { linesAt } from "./stops";
import type { SuburbanData } from "./suburban";
import type { View } from "./tiles";
import type { SuburbanTrain } from "./trains";
import type { TripIndex } from "./trip";

export const AREA_MAX = 8;

// A bus as the list sees it: the live feed of a picked line or the city layer, both with a line id.
export interface AreaBus {
  line: string;
  id: string;
  lat: number;
  lon: number;
  position_at: number;
  delay_s: number | null;
  to?: string;
}

export interface AreaStop {
  key: string;          // "s:<stop id>" or "r:<card id>"
  kind: NearKind;
  name: string;
  m: number;
  lines: string[];
  card: Card;
}

export interface AreaVehicle {
  key: string;          // "v:<line>/<id>" or "t:<train>"
  kind: "bus" | "suburban";
  line: string;
  id: string;
  lat: number;
  lon: number;
  m: number;
  delay_s: number | null;
  age_s: number;        // seconds since the GPS fix
  to: string;
  card: Card;
}

const between = (a: [number, number], b: [number, number]) => distanceM([a[1], a[0]], [b[1], b[0]]);
const inside = (view: View, lat: number, lon: number) =>
  lat >= view.south && lat <= view.north && lon >= view.west && lon <= view.east;
const centreOf = (view: View): [number, number] => [(view.north + view.south) / 2, (view.east + view.west) / 2];

// The bus stops of the index and the rail stations near the centre, both only inside the view, nearest first,
// cut to max. Lines are looked up only for the rows kept.
export function areaStops(view: View, ix: TripIndex, metro: MetroData | null | undefined, suburban: SuburbanData | null | undefined,
  max: number = AREA_MAX): AreaStop[] {
  const centre = centreOf(view);
  const corners: [number, number][] = [
    [view.north, view.west], [view.north, view.east], [view.south, view.west], [view.south, view.east],
  ];
  const radius = Math.max(...corners.map(c => between(centre, c)));
  type Candidate = { d: number; order: number; key: string; kind: NearKind; name: string; card: Card; lines: string[]; idx: number | null };
  const all: Candidate[] = [];
  let order = 0;
  for (let k = 0; k < ix.s.length; k++) {
    const x = ix.s[k];
    const id = x[3];
    if (!id || !inside(view, x[1], x[2])) continue;
    all.push({ d: between(centre, [x[1], x[2]]), order: order++, key: `s:${id}`, kind: "bus", name: x[0],
      card: busStopCard(id, x[0]), lines: [], idx: k });
  }
  for (const r of nearbyRail(centre, metro, suburban, radius)) {
    if (!inside(view, r.lat, r.lon)) continue;
    all.push({ d: between(centre, [r.lat, r.lon]), order: order++, key: `r:${r.card.id}`, kind: r.kind, name: r.name,
      card: r.card, lines: r.lines, idx: null });
  }
  all.sort((a, b) => a.d - b.d || a.order - b.order);
  return all.slice(0, max).map(c => ({
    key: c.key, kind: c.kind, name: c.name, m: Math.round(c.d),
    lines: c.idx != null ? linesAt(ix, c.idx).map(l => l.line) : c.lines,
    card: c.card,
  }));
}

// The live vehicles inside the view: picked lines, the city layer and the suburban GPS trains, obeying the
// map's filters (GONE_POS_S and passes). One row per line/id or train — the first wins — nearest first, no
// limit here (AreaPanel cuts and keeps the order steady).
export function areaVehicles(view: View, o: {
  buses: readonly AreaBus[];
  trains: readonly SuburbanTrain[];
  nowS: number;
  only: Only;
}): AreaVehicle[] {
  const centre = centreOf(view);
  const out: { d: number; order: number; row: AreaVehicle }[] = [];
  const seen = new Set<string>();
  let order = 0;
  for (const b of o.buses) {
    if (!inside(view, b.lat, b.lon)) continue;
    const age = o.nowS - b.position_at;
    if (isGonePos(age) || !passes(o.only, delayClass(b.delay_s), age)) continue;
    const key = `v:${b.line}/${b.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const d = between(centre, [b.lat, b.lon]);
    out.push({ d, order: order++, row: {
      key, kind: "bus", line: b.line, id: b.id, lat: b.lat, lon: b.lon, m: Math.round(d), delay_s: b.delay_s,
      age_s: age, to: b.to ?? "", card: busVehicleCard(b.line, b.id),
    } });
  }
  for (const t of o.trains) {
    if (!inside(view, t.lat, t.lon)) continue;
    const age = o.nowS - t.position_at;
    const delay_s = t.delay_min == null ? null : t.delay_min * 60;
    if (isGonePos(age) || !passes(o.only, delayClass(delay_s), age)) continue;
    const key = `t:${t.train}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const d = between(centre, [t.lat, t.lon]);
    out.push({ d, order: order++, row: {
      key, kind: "suburban", line: `proastiakos:${t.corridor}`, id: t.train, lat: t.lat, lon: t.lon,
      m: Math.round(d), delay_s, age_s: age, to: t.to, card: trainCard({ kind: "suburban", id: t.train }, t.corridor, `Προαστιακός ${t.train}`),
    } });
  }
  out.sort((a, b) => a.d - b.d || a.order - b.order);
  return out.map(x => x.row);
}

// Keeps the rows still present in their previous order, appends new ones and cuts to max. The DOM keeps
// its focus when a list is not sorted under the user.
export function stableTop<T extends { key: string }>(prevKeys: readonly string[], next: readonly T[], max: number): T[] {
  const byKey = new Map(next.map(r => [r.key, r]));
  const out: T[] = [];
  const used = new Set<string>();
  for (const k of prevKeys) {
    if (used.has(k)) continue;
    const r = byKey.get(k);
    if (r) { out.push(r); used.add(k); }
  }
  for (const r of next) if (!used.has(r.key)) { out.push(r); used.add(r.key); }
  return out.slice(0, max);
}

// The name of the nearest stop to a point within maxM metres, or null past it.
export function nearestStopName(ix: TripIndex, lat: number, lon: number, maxM = 400): string | null {
  let best: string | null = null, bestD = Infinity;
  for (const x of ix.s) {
    const d = between([lat, lon], [x[1], x[2]]);
    if (d <= maxM && d < bestD) { bestD = d; best = x[0]; }
  }
  return best;
}
