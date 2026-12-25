// A trip as a link (the Telegram share, «Άνοιξε τη διαδρομή»): ?from=lat,lon&to=lat,lon&fn=name&tn=name on the
// city's page. Opening it sets the planner's two ends.
import type { Place, Pt } from "./geo";

export const TRIP_PARAMS = ["from", "to", "fn", "tn"];
const SOMEWHERE = "Σημείο στον χάρτη";

export function tripQuery(from: Place, to: Place): string {
  const q = new URLSearchParams();
  for (const [key, name, p] of [["from", "fn", from], ["to", "tn", to]] as const) {
    q.set(key, p.pts[0].map(x => Math.round(x * 1e5) / 1e5).join(","));
    // «Η θέση μου» is the sender's: for whoever opens the link it is just a point.
    q.set(name, p.kind === "me" ? SOMEWHERE : p.label.slice(0, 80));
  }
  return `?${q}`;
}

function end(q: URLSearchParams, key: string, name: string): Place | null {
  const at = (q.get(key) ?? "").split(",").map(Number);
  const [lat, lon] = at;
  if (at.length !== 2 || !(lat > 34 && lat < 42 && lon > 19 && lon < 30)) return null;   // Greece
  return { label: (q.get(name) ?? "").slice(0, 80) || SOMEWHERE, pts: [[lat, lon] as Pt], lines: [] };
}

export function tripFromUrl(search: string): { from: Place; to: Place } | null {
  const q = new URLSearchParams(search);
  const from = end(q, "from", "fn"), to = end(q, "to", "tn");
  return from && to ? { from, to } : null;
}
