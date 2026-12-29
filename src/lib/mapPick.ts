// «Διάλεξε στον χάρτη» (TripPlanner): a tapped point as a trip end. The point itself is the end; the nearest stop
// only names it, so no request goes out to say where it is.
import { distM, type Place, type Pt, type TripIndex } from "./geo";
import { titleCase } from "./nearby";

export const MAP_PICK_PAN_PX = 60;
export const MAP_PICK_PAN_SHIFT_PX = 180;

/** Pixel pan delta [dx, dy] for Arrow keys during keyboard map picking; null for other keys. */
export function mapPickPanDelta(key: string, shiftKey = false): [number, number] | null {
  const step = shiftKey ? MAP_PICK_PAN_SHIFT_PX : MAP_PICK_PAN_PX;
  if (key === "ArrowUp") return [0, -step];
  if (key === "ArrowDown") return [0, step];
  if (key === "ArrowLeft") return [-step, 0];
  if (key === "ArrowRight") return [step, 0];
  return null;
}

export function mapPlace(at: Pt, ix: TripIndex | undefined): Place {
  let name = "", best = 200;
  for (const [stop, lat, lon] of ix?.s ?? []) {
    const d = distM(at, [lat, lon]);
    if (d < best) { best = d; name = stop; }
  }
  return { label: name ? `Κοντά σε ${titleCase(name)}` : "Σημείο στον χάρτη", pts: [at], lines: [] };
}
