// The planner's modes (Athens): which of bus (with the trolley), metro, tram and suburban a trip may ride.
import { rideKind, type PlanResponse, type RideKind } from "./plan";

export const PLAN_MODES: { id: RideKind; label: string }[] = [
  { id: "bus", label: "Λεωφορείο" }, { id: "metro", label: "Μετρό" }, { id: "tram", label: "Τραμ" }, { id: "suburban", label: "Προαστιακός" },
];
export const ALL_MODES: RideKind[] = PLAN_MODES.map(m => m.id);
const KEY = "planModes";
let held: RideKind[] | undefined;   // the choice, when storage did not take it

export function loadModes(): RideKind[] {
  if (held) return held;
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    const on = Array.isArray(v) ? ALL_MODES.filter(m => v.includes(m)) : [];
    return on.length ? on : ALL_MODES;
  } catch { return ALL_MODES; }
}
export function saveModes(modes: RideKind[]) {
  try { localStorage.setItem(KEY, JSON.stringify(modes)); held = undefined; } catch { held = modes; }
}

// The last mode stays on: a trip needs something to ride.
export function toggleMode(modes: RideKind[], id: RideKind): RideKind[] {
  const next = ALL_MODES.filter(m => (m === id ? !modes.includes(m) : modes.includes(m)));
  return next.length ? next : modes;
}

export const modesParam = (modes: RideKind[]) => (modes.length === ALL_MODES.length ? "" : `&modes=${modes.join(",")}`);

// Also for a server that does not know `modes` yet.
export function filterModes(r: PlanResponse, modes: RideKind[]): PlanResponse {
  if (modes.length === ALL_MODES.length) return r;
  return { ...r, itineraries: r.itineraries.filter(it =>
    it.legs.every(l => l.kind !== "ride" || modes.includes(rideKind(l.mode ?? r.lines[l.line ?? ""]?.mode ?? "")))) };
}
