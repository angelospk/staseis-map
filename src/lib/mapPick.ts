// «Διάλεξε στον χάρτη» (TripPlanner): a tapped point as a trip end. The point itself is the end; the nearest stop
// only names it, so no request goes out to say where it is.
import { distM, type Place, type Pt, type TripIndex } from "./geo";
import { titleCase } from "./nearby";

export function mapPlace(at: Pt, ix: TripIndex | undefined): Place {
  let name = "", best = 200;
  for (const [stop, lat, lon] of ix?.s ?? []) {
    const d = distM(at, [lat, lon]);
    if (d < best) { best = d; name = stop; }
  }
  return { label: name ? `Κοντά σε ${titleCase(name)}` : "Σημείο στον χάρτη", pts: [at], lines: [] };
}
