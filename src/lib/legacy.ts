// The bridge between the card stack (/v2 ids, cards.ts) and the cards of today, which still read /v1
// data: the card for what the map taps, and the /v1 thing a card shows. It goes with the /v2 cards (web#11).

import { busId, isBusId } from "./busNs";
import type { Card } from "./cards";
import type { MetroData } from "./metro";
import { fold } from "./search";
import type { TrainSel } from "./trains";

export type RailLine = { kind: "metro" | "suburban"; id: string };

const native = (id: string) => id.slice(id.indexOf(":") + 1);

export const busVehicleCard = (line: string, id: string): Card =>
  ({ kind: "vehicle", id: busId(id), line: busId(line), title: `${line} · ${id}` });
export const routeCard = (line: string, variant: string): Card =>
  ({ kind: "line", id: busId(line), pattern: busId(variant), title: line });
export const busStopCard = (code: string, name: string): Card => ({ kind: "stop", id: busId(code), title: name });
// A STASY stop id is its folded name and its mode (the backend's rail.Fold: lower case, no accents).
// The map adds nearby transfer lines to a station. Five transfer labels are not the STASY
// timetable's canonical name, so deriving a metro id from the presence of an M line would
// produce a permanent 404 (for example Φιξ → Συγγρού-Φιξ). Keep these aliases here until
// the static station data carries the backend id explicitly.
const STASY_CANONICAL: Record<string, string> = {
  "γηπεδο καραισκακη": "stasy:γηπεδο-καραισκακη-tram",
  "δημαρχειο": "stasy:δημαρχειο-tram",
  "νεοσ κοσμοσ": "stasy:νεοσ-κοσμοσ-tram",
  "φιξ": "stasy:φιξ-tram",
  "συνταγμα (κεντρο)": "stasy:συνταγμα-(κεντρο)-tram",
  "σεφ (νεο φαληρο)": "stasy:σεφ-(νεο-φαληρο)-tram",
};

// Canonical STASY stop id matching backend v2_stasy.go: folded words joined by '-'.
export const stasyKey = (name: string, mode: "metro" | "tram"): string =>
  `stasy:${fold(name).split(/[\s/-]+/).filter(Boolean).join("-")}-${mode}`;

export const stationCard = (name: string, lines: string[]): Card => {
  const folded = fold(name).replace(/\s+/g, " ").trim();
  const mode = lines.some(l => l.startsWith("M")) ? "metro" : "tram";
  return {
    kind: "stop", ref: name, title: name,
    id: STASY_CANONICAL[folded] ?? stasyKey(name, mode),
  };
};
export const railStationCard = (id: string, name: string): Card => ({ kind: "stop", id: `proastiakos:${id}`, title: name });
// The card of a stop or station a planner step names: a bus stop, a STASY station (its name from the map data,
// so the pin and highlight match it) or a Proastiakos station.
export function stopCardOf(stopId: string | null, name: string, metro?: MetroData | null): Card | null {
  if (!stopId) return null;
  if (stopId.startsWith("stasy:")) {
    const s = metro?.stations.find(x => stationCard(x.name, x.lines).id === stopId);
    if (s) return stationCard(s.name, s.lines);
    return stationCard(name, [stopId.endsWith("-tram") ? "T1" : "M1"]);
  }
  if (stopId.startsWith("proastiakos:")) return railStationCard(native(stopId), name);
  if (isBusId(stopId)) return busStopCard(native(stopId), name);
  return null;
}
// A metro train's Vehicle id is its Run id (the /v2 rail feed gives it; without it, the trip alone).
export const trainCard = (sel: TrainSel, line: string, title: string, runId?: string): Card => sel.kind === "metro"
  ? { kind: "vehicle", id: runId ?? `stasy:run:${sel.id}`, line: `stasy:${line}`, ref: sel.id, title }
  : { kind: "vehicle", id: `proastiakos:${sel.id}`, line: `proastiakos:${line}`, title };
export const railLineCard = (l: RailLine, title = l.id): Card =>
  ({ kind: "line", id: `${l.kind === "metro" ? "stasy" : "proastiakos"}:${l.id}`, title });

export type Legacy =
  | { kind: "bus-vehicle"; line: string; id: string }
  | { kind: "route"; line: string; variant?: string; dir?: 0 | 1 }
  | { kind: "bus-stop"; code: string }
  | { kind: "station"; name?: string; folded: string; mode?: "metro" | "tram" }
  | { kind: "rail-station"; id: string }
  | { kind: "train"; sel: TrainSel }
  | { kind: "rail-line"; line: RailLine };

// What today's cards show for a card; null for an id of no known source.
export function legacyOf(c: Card): Legacy | null {
  const ns = c.id.slice(0, c.id.indexOf(":"));
  if (c.kind === "vehicle") {
    if (isBusId(c.id)) return { kind: "bus-vehicle", line: native(c.line), id: native(c.id) };
    if (ns === "stasy") return { kind: "train", sel: { kind: "metro", id: c.ref ?? c.id.split(":")[2] ?? "" } };
    if (ns === "proastiakos") return { kind: "train", sel: { kind: "suburban", id: native(c.id) } };
  } else if (c.kind === "stop") {
    if (isBusId(c.id)) return { kind: "bus-stop", code: native(c.id) };
    if (ns === "stasy") {
      const raw = native(c.id);
      const m = raw.match(/^(.*)-(metro|tram)$/);
      return { kind: "station", name: c.ref, folded: m ? m[1] : raw, ...(m ? { mode: m[2] as "metro" | "tram" } : {}) };
    }
    if (ns === "proastiakos") return { kind: "rail-station", id: native(c.id) };
  } else {
    if (isBusId(c.id)) return { kind: "route", line: native(c.id), ...(c.pattern ? { variant: native(c.pattern) } : {}),
      ...(c.dir !== undefined ? { dir: c.dir } : {}) };
    if (ns === "stasy") return { kind: "rail-line", line: { kind: "metro", id: native(c.id) } };
    if (ns === "proastiakos") return { kind: "rail-line", line: { kind: "suburban", id: native(c.id) } };
  }
  return null;
}

// The generic title of a card that came without one (a deep link).
export const cardTitle = (c: Card) =>
  c.title ?? (c.kind === "vehicle" ? "Όχημα" : c.kind === "stop" ? "Στάση" : native(c.id));
