# Static assets contract (`staseis.gr`)

`athens-transit-map` owns the static JSON assets served from `https://staseis.gr`. The web map and the
Flutter app (`athens-transit-app`) both fetch these files directly, so their paths, filenames and top-level
fields are a public cross-client contract.

`docs/CONTRACT.md` mirrors the backend-owned `athens-transit-rt/docs/CONTRACT.md` and covers the `/v1` and
`/v2` API only; it does not cover the web-owned assets below.

## Compatibility rule

**These paths and top-level fields are a public cross-client contract with `athens-transit-app`.** Changes
must be additive (new optional fields, new assets), or coordinated with an `athens-transit-app` release
before any field or file is removed or renamed, a type is changed, or a required meaning changes. Every
city present in `src/lib/cities.ts` (`CITIES`) must keep its `trips.json` / `trips-<slug>.json` file under
`public/`. Do not rename or move `metro.json` or the generated `/municipal-times.json`.

## Shared assets

| Asset | Hosted URL | Producer | Web consumer | App consumer | Top-level JSON |
| --- | --- | --- | --- | --- | --- |
| `trips.json` (Athens) | `https://staseis.gr/trips.json` | `scripts/trips.ts` → `public/trips.json` (with `scripts/stop-corrections.json`) | `src/lib/geo.ts` (`tripsFile`, `loadTripIndex`), `src/lib/cities.ts` (`CITIES`) | `athens-transit-app/lib/core/city.dart:14` (`tripsUrl`), `lib/data/api.dart` (`trips()`), `lib/core/models.dart` (`TripIndex.fromJson`) | `{ v, s, l, d? }` |
| `trips-<slug>.json` (Thessaloniki + 28 citybus.gr cities) | `https://staseis.gr/trips-<slug>.json` (e.g. `trips-thessaloniki.json`, `trips-patras.json`) | `scripts/trips.ts` via `TRIPS_OUT=public/trips-<slug>.json` and `VITE_STATIC_BASE=<instance>/static/v1`; rebuilt by `.github/workflows/thess-stops.yml` and `citybus-stops.yml` | `src/lib/geo.ts` (`tripsFile`, `loadTripIndex`), `src/lib/cities.ts` (`CITIES`) | `athens-transit-app/lib/core/city.dart:67` (citybus `https://staseis.gr/trips-$slug.json`), `city.dart:112` (`trips-thessaloniki.json`), `lib/data/api.dart` (`trips()`) | `{ v, s, l, d? }` |
| `metro.json` (Athens metro, ISAP, tram) | `https://staseis.gr/metro.json` | `scripts/metro.ts` (STASY GTFS, data.gov.gr), then `scripts/metro-osm.ts` (OSM tracks) → `public/metro.json` | `src/lib/metro.ts` (`loadMetro`, `MetroData`), metro layer | `athens-transit-app/lib/data/api.dart:76` (`metroUrl`), `lib/core/map_geo.dart` (`metroGeo`) | `{ source, lines, stations }` |
| `municipal-times.json` | `https://staseis.gr/municipal-times.json` | `vite.config.ts` plugin `municipalTimes` (`buildMunicipalTimesJson`) from `data/municipal/*.json` via `parseTimetable`; emitted to `dist/municipal-times.json` at build time (and served at `/municipal-times.json` in dev) | `src/lib/muniTables.ts` (`loadTimetables`), `src/lib/muniTimes.ts` (`parseTimetable`) | `athens-transit-app/lib/data/api.dart:85` (`muniTimesUrl`), `lib/core/muni.dart` (`parseMuniTimes`) | `{ v: 1, tables }` |

`municipal-times.json` is intentionally **not** committed as `public/municipal-times.json`: it is generated
from `data/municipal/*.json` during the Vite build (and on demand by the dev server). The source data files
are the committed source of truth for the emitted asset.

## Schemas

### Stop indexes: `trips.json`, `trips-<id>.json`

Produced by `scripts/trips.ts`. Validated in depth by `tests/stop-index-files.test.ts`.

```ts
{
  v: string;                                  // GTFS version string, non-empty
  s: [string, number, number, string?][];     // [name, lat, lon, GTFS stop_id?] per stop; current files carry the id
  l: { [lineId: string]: { [variantId: string]: number[] } }; // stop indexes into s
  d?: {                                       // direction data (older files lack it; current files include it)
    n: string[];                              // cleaned terminus names
    s: (number | null)[][];                   // per stop: [] or [bearingDeg or null, ...indexes into n]
    h?: { [lineId: string]: { [variantId: string]: number } }; // variant end → index into n
  };
}
```

The web loader (`loadTripIndex`) rejects a file without an `s` array or `l` object. The app's
`TripIndex.fromJson` reads `v`, stop tuples from `s` (4th element as the stop id when present), `l` stop
index arrays, and optional `d.n` / `d.s`. Keep `v`, `s` and `l` present and their types unchanged; extra
optional fields are additive.

### Metro: `metro.json`

Produced by `scripts/metro.ts` and `scripts/metro-osm.ts`; `MetroData` in `src/lib/metro.ts`.

```ts
{
  source: string;                             // attribution/source text
  lines: {
    id: string;                               // e.g. "M1", "M2", "M3", "T6", "T7" (T* = tram)
    name: string;
    color: string;                            // hex colour
    paths: [number, number][][];              // one [lon, lat] path per direction/track shape
  }[];
  stations: {
    name: string;
    lat: number;
    lon: number;
    lines: string[];                          // line ids serving the station, non-empty
  }[];
}
```

`lines` and `stations` are non-empty arrays, each line has at least one path of at least two points, and
each station's `lines` entries refer to ids present in `lines`. The web's `metroFC`/`termini` and the
app's `metroGeo` rely on these field names and types. Station coordinates are `lat`/`lon` (not a single
pair); path coordinates are GeoJSON order `[lon, lat]`.

### Municipal timetables: `municipal-times.json`

Generated at build time by `vite.config.ts` (`buildMunicipalTimesJson`) from `data/municipal/*.json`
(the generated `dist/municipal-times.json` is not tracked). Every data file must pass `parseTimetable`
(`src/lib/muniTimes.ts`), and the `watch` list is stripped from each emitted table.

```ts
{
  v: 1;                                       // integer 1; app rejects any other version
  tables: {
    municipality: string;
    checked: string;                          // "YYYY-MM-DD"
    valid: string | null;                     // free-text validity note, or null
    source: string;                           // source URL
    lines: {
      routes: string[];                       // OSM route ids, non-empty
      ref: string | null;
      name: string;
      services: {
        days: number[];                       // ISO weekdays 1..7, non-empty
        season?: { from: string; to: string }; // "MM-DD" inclusive
        label?: string;
        at?: string;                          // stop the times are timed at
        times?: string[];                     // "HH:MM", strictly ascending
        every?: number; first?: string; last?: string; // or frequency: every N min from first to last
      }[];
      group?: string;
      note?: string;
    }[];
  }[];
}
```

`v` must be integer `1` and `tables` a non-empty array. Each table must retain the fields above and remain
parseable by `parseTimetable` after adding an empty `watch` list (the web loader's compatibility path);
lines must be non-empty, and exactly one of `times` or `every`/`first`/`last` must be present per service.
The app's `parseMuniTimes` reads `v === 1` and `tables`, and requires each table's `municipality`,
`checked`, `source` and non-empty `lines`.

## Guards

- `tests/static-assets-contract.test.ts` guards asset presence and the top-level schemas in this document
  (all `tripsFile(city)` files for `CITIES`, `metro.json`, and the generated `municipal-times.json` payload).
- `tests/stop-index-files.test.ts` validates trip-index stop tuples and variant references in depth.
- `tests/muniData.test.ts` validates every `data/municipal/*.json` file and the combined bundle loader.
