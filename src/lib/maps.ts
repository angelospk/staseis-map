// Walking navigation in Google Maps to a stop, an exit or a place. No origin on purpose: Maps then starts
// from where the phone is, and only so does it open turn-by-turn navigation instead of a route preview.
import type { Pt } from "./trip";

const coord = (p: Pt) => `${Number(p[0].toFixed(6))},${Number(p[1].toFixed(6))}`;

export function walkUrl(to: Pt): string {
  const params = new URLSearchParams({ destination: coord(to), travelmode: "walking", dir_action: "navigate" });
  return `https://www.google.com/maps/dir/?api=1&${params}`;
}

/// Walking directions to the middle of a place's points (a street or area may hold several).
export function walkPlaceUrl(pts: Pt[]): string {
  if (!pts.length) return "";
  const lat = pts.reduce((sum, p) => sum + p[0], 0) / pts.length;
  const lon = pts.reduce((sum, p) => sum + p[1], 0) / pts.length;
  return walkUrl([lat, lon]);
}
