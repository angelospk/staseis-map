// How often the map's moving layers (city dots, trains) are sent to MapLibre. Each send re-tiles a GeoJSON
// source in the worker and repaints the whole map, so it costs the same for one dot as for a thousand.
// Zoomed out a bus moves under 2 px in 5 s; a route studied from there keeps its context calmer still.
const OVERVIEW_ZOOM = 13;
const OVERVIEW_MS = 5_000;
const FOCUS_MS = 12_000;

export function publishDelay(zoom: number, metresPerPx: number, focus: boolean): number {
  if (focus && zoom < 14) return FOCUS_MS;
  if (zoom < OVERVIEW_ZOOM) return OVERVIEW_MS;
  // Close up: about three quarters of a pixel a step at 15 m/s.
  return Math.min(4000, Math.max(33, (0.75 * metresPerPx / 15) * 1000));
}

export interface CityVehicleWork {
  readonly step: boolean;
  readonly geojson: boolean;
}

const CITY_SKIP: CityVehicleWork = { step: false, geojson: false };
const CITY_TRAIL_ONLY: CityVehicleWork = { step: true, geojson: false };
const CITY_PUBLISH: CityVehicleWork = { step: true, geojson: true };

// What a non-DOM city vehicle needs on this animation tick: skip stepping and GeoJSON allocations
// when the city source is not due to publish, unless an active trail still needs updating.
export function cityVehicleWork(cityOn: boolean, mapDue: boolean, hasTrail: boolean): CityVehicleWork {
  if (!cityOn) return CITY_SKIP;
  if (mapDue) return CITY_PUBLISH;
  return hasTrail ? CITY_TRAIL_ONLY : CITY_SKIP;
}
