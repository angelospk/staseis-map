export type LatLon = [number, number];

const R = 6371008.8;
const rad = Math.PI / 180;
export const distanceM = (a: LatLon, b: LatLon) => {
  const dLat = (b[0] - a[0]) * rad, dLon = (b[1] - a[1]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
};

function segmentDistance(p: LatLon, a: LatLon, b: LatLon): number {
  const k = Math.cos(p[0] * rad), x = (p[1] - a[1]) * k, y = p[0] - a[0];
  const dx = (b[1] - a[1]) * k, dy = b[0] - a[0];
  const d = dx * dx + dy * dy;
  const t = d ? Math.max(0, Math.min(1, -(x * dx + y * dy) / d)) : 0;
  return Math.hypot(x + t * dx, y + t * dy) * R * rad;
}

export const corridorDistanceM = (p: LatLon, corridor: LatLon[]) =>
  corridor.length < 2 ? Infinity : Math.min(...corridor.slice(1).map((b, i) => segmentDistance(p, corridor[i], b)));

export function offRouteUpdate(distance: number, farFixes: number, offRoute: boolean, nearFixes = 0): { farFixes: number; nearFixes: number; offRoute: boolean; trigger: boolean } {
  if (offRoute) {
    const near = distance < 80 ? nearFixes + 1 : 0;
    return { farFixes, nearFixes: near, offRoute: near < 2, trigger: false };
  }
  const next = distance > 250 ? 2 : distance > 200 ? farFixes + 1 : 0;
  return next >= 2 ? { farFixes: 0, nearFixes: 0, offRoute: true, trigger: true } : { farFixes: next, nearFixes: 0, offRoute: false, trigger: false };
}
