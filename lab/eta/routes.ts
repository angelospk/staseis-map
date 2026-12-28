// The lines' shapes and stops from the server, kept in <data dir>/routes.json so a pass can be
// scored by the bus's place along its route.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stopOffsets } from "../../src/lib/predict";
import type { Pred, Route } from "./eta";

const API = (process.env.ETA_API ?? "https://transit.haroldpoi.dev").replace(/\/+$/, "");
const FRESH_MS = 6 * 86_400_000;   // a new timetable can move a route; the weekly publish reads them again

interface LineFile {
  variants: Record<string, { shape: [number, number][]; stops: string[] }>;
  stops: Record<string, { lat: number; lon: number }>;
}

export function routesOf(f: LineFile): Route[] {
  return Object.values(f.variants).filter(v => v.shape.length > 1).map(v => {
    const ids = v.stops.filter(id => f.stops[id]);
    const s = stopOffsets(v.shape, ids.map(id => [f.stops[id].lon, f.stops[id].lat]));
    return { shape: v.shape, stops: ids.map((id, i) => ({ id, s: s[i] })) };
  });
}

// The routes of every line in the preds. A line we cannot read keeps its old copy, else it is left
// out (its passes then come from the 40 m circle) and named on stderr.
export async function loadRoutes(dir: string, preds: Pred[]): Promise<Record<string, Route[]>> {
  const file = join(dir, "routes.json");
  let kept: Record<string, { at: number; routes: Route[] }> = {};
  try { kept = JSON.parse(readFileSync(file, "utf8")); } catch { /* first run */ }
  const out: Record<string, Route[]> = {};
  let changed = false;
  for (const line of new Set(preds.map(p => p.line))) {
    if (!line) continue;
    if (!kept[line] || Date.now() - kept[line].at > FRESH_MS) {
      try {
        const r = await fetch(`${API}/static/v1/lines/${encodeURIComponent(line)}.json`, {
          headers: { "User-Agent": "athens-transit-eta-lab" }, signal: AbortSignal.timeout(20_000),
        });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        kept[line] = { at: Date.now(), routes: routesOf(await r.json()) };
        changed = true;
      } catch (e) {
        console.error(`route ${line}: ${(e as Error).message}${kept[line] ? ", using the old copy" : ", using the 40 m circle"}`);
      }
    }
    if (kept[line]) out[line] = kept[line].routes;
  }
  if (changed) writeFileSync(file, JSON.stringify(kept) + "\n");
  return out;
}
