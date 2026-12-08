// Shapes from docs/CONTRACT.md (v1).

export interface Vehicle {
  id: string;
  lat: number;
  lon: number;
  bearing: number | null;
  position_at: number;
  route_code: string;
  variant: string | null;
  trip_id: string | null;
  trip_label: string | null;
  trip_guess?: boolean;                // rev 27, citybus.gr: the trip is a timetable match (a device id)
  delay_s: number | null;
  next_stop_id: string | null;
  // Contract rev 3, optional: older servers omit them.
  speed?: number | null;               // smoothed along-route speed, m/s
  path?: [number, number][] | null;    // route ahead of the vehicle, [lat, lon]
  path_beyond?: [number, number][] | null;   // rev 4: on from path's end to the third stop
  path_stops?: number[] | null;              // rev 4: metres along path + path_beyond of each stop
  path_speeds?: (number | null)[] | null;    // rev 6: typical m/s per 200 m step ahead
  along_m?: number | null;                   // rev 20: metres along the variant's static shape
}

export interface LineLive {
  line: string;
  updated_at: number;
  next_update_at: number;
  vehicles: Vehicle[];
}

// GET /v1/vehicles: every live vehicle of the city (contract rev 3).
export interface CityVehicle {
  line: string;
  id: string;
  lat: number;
  lon: number;
  bearing: number | null;
  position_at: number;
  variant: string | null;
  delay_s: number | null;
  speed: number | null;
  path: [number, number][] | null;
  path_beyond?: [number, number][] | null;   // rev 4
  path_stops?: number[] | null;              // rev 4
  path_speeds?: (number | null)[] | null;    // rev 6: typical m/s per 200 m step ahead
  along_m?: number | null;                   // rev 20: metres along the variant's static shape (z 13 only)
}

export interface CityLive {
  updated_at: number;
  next_update_at: number;
  vehicles: CityVehicle[];
}

export interface Status {
  ok: boolean;
  gtfs_version: string;
  gtfs_expires: string;
  updated_at: number;
  lines_active: number;
  budget_rps: number;
}

export interface LineInfo {
  id: string;
  name: string;
  name_en: string;
  color: string;
  text_color: string;
  kind: "bus" | "trolley";
}

export interface LinesIndex {
  gtfs_version: string;
  lines: LineInfo[];
}

export interface Variant {
  headsign: string;
  direction: number;
  shape: [number, number][];
  length_m?: number;   // rev 20: the shape's length in the server's metres (along_m's unit)
  stops: string[];
}

export interface Stop {
  name: string;
  lat: number;
  lon: number;
}

export interface LineStatic {
  id: string;
  variants: Record<string, Variant>;
  stops: Record<string, Stop>;
}
