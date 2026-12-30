<script lang="ts">
  import { cityVehicleWork, publishDelay } from "../publish";
  import { LngLatBounds, Map as MlMap, Marker, NavigationControl, Popup, setWorkerUrl, type ExpressionSpecification, type FilterSpecification, type GeoJSONSource,
    type MapGeoJSONFeature, type PaddingOptions } from "maplibre-gl";
  import "maplibre-gl/dist/maplibre-gl.css";
  import workerUrl from "virtual:maplibre-worker";
  import { debounce, throttle } from "../debounce";
  import { ageLabel, dayMonth, gtfsEnded, isGonePos, isStalePos, passes, type AgeMode } from "../format";
  import { tick, untrack } from "svelte";
  import { MediaQuery } from "svelte/reactivity";
  import { nudgePinByKey } from "../stopfix";
  import { mapPickPanDelta } from "../mapPick";
  import type { LngLat } from "../glide";
  import { vehicleHeading } from "../heading";
  import { metroFC } from "../metro";
  import { suburbanFC } from "../suburban";
  import { trainsFC } from "../trains";
  import { RailGlide, trackStops, type Track } from "../rails";
  import { Locator, userPlan, type Fix, type LocState } from "../locate";
  import { CITIES, nearestCity as cityAt } from "../cities";
  import { onOpen, type Perm } from "../nearby";
  import { distanceM } from "../glide";
  import { cumulativeLL, Mover, planOnto, project } from "../motion";
  import { shapeLength, stopOffsets } from "../predict";
  import { fuseOnboardBusPosition, rideLegForStep, resolveRideVariant, variantLegRoute } from "../riderProgress";
  import { loadSpeed, SPEED_STOPS, type SpeedData } from "../speed";
  import { lruGet, lruSet } from "../swr";
  import type { MunicipalData } from "../municipal";
  import { resolveDark } from "../theme";
  import { fetchLineStatic, fetchV2LineVehicles } from "../api";
  import { refreshHeld, type Held } from "../held";
  import { busId, busNative } from "../busNs";
  import { titleCase } from "../nearby";
  import { haloFC, hasLiveQuality, levelClass, levelsByKey, segmentText, type QualityLevel, type Segment, type VehicleQuality } from "../liveQuality";
  import type { LineStatic, Variant } from "../types";
  import type { Itinerary, PlanLeg, PlanResponse, PlanStep } from "../plan";
  import type { AppState, TripFollow } from "../state.svelte";
  import SpeedLegend from "../ui/SpeedLegend.svelte";
  import { baseGuard, boldFont, lightenDark, styleUrl, type Provider } from "./basemap";
  import { Turners } from "../turn";
  import { metroGlyph, metroLogo, stopSign, tramGlyph, tramLogo } from "./mapIcons";
  import { Fleet, routeGeom, type FleetEntry, type RouteGeom } from "./fleet";
  import { bounds, routesFC, stopsFC, variantFC, type DrawnLine } from "./layers";
  import { STOPS_ZOOM, busStopsFC, type StopBox } from "../stops";
  import { STOP_ZOOM, VEHICLE_ZOOM, focusZoom, sheetReserve, stopPin } from "../focus";
  import { emptyMapAction, type Card } from "../cards";
  import { busStopCard, busVehicleCard, railStationCard, routeCard, stationCard } from "../legacy";
  import { savedPlaceEmoji, savedPlaceLabel } from "../savedPlaces";
  // Rail stations show from these zooms, small like the bus stops (from STOPS_ZOOM); there are fewer of them.
  const RAIL_ZOOM = 13, SUBURBAN_ZOOM = 12;
  const TRACK_SHIFT = 3;   // a moving train off its line's centre, in its image's pixels (B5)
  const POINTER_K = 0.68;  // a train's heading pointer, against its square
  import type { TripIndex } from "../trip";

  setWorkerUrl(workerUrl);

  let { app }: { app: AppState } = $props();

  const FOLLOW_VIEW_MS = 2000;   // following the user: the view is reported this often
  const VIEW_SETTLE_MS = 300;   // the map must rest this long before the city layer asks for tiles
  const DELAY_CLASSES = ["ontime", "late1", "late2", "late3", "none"];
  const EMPTY = { type: "FeatureCollection" as const, features: [] };
  const COS_LAT = Math.cos((37.98 * Math.PI) / 180);
  const M_PER_PX_Z0 = 156_543.03 * COS_LAT;   // metres per pixel at zoom 0, at Athens

  let map = $state.raw<MlMap>();
  // The map has its style and our layers; false while a new style (the other theme) loads.
  let loaded = $state(false);
  // Signatures of the last GeoJSON written to each source: unchanged frames skip the worker round-trip and repaint.
  let lastCitySig = "", lastTrailSig = "", lastTrainSig = "";
  // Moves the map to a tapped stop or vehicle (set once the map is up).
  let focusOn: (at: LngLat, min: number) => void = () => {};
  let noWebGL = $state(false);
  let baseFailure = $state(false);

  // The base map follows the theme. A new style drops our sources, layers and images: they are added again
  // (addAll) once it has loaded, and `loaded` going false then true makes the effects below send their data again.
  const systemDark = new MediaQuery("(prefers-color-scheme: dark)");
  const dark = $derived(resolveDark(app.theme, systemDark.current));
  let styleDark = untrack(() => dark);   // the theme of the style on the map
  let provider: Provider = "openfreemap";   // the base map's host; VersaTiles once OpenFreeMap fails (setup)

  // Every vehicle's motion, shared by the city layer and the detailed lines (fleet.ts).
  const fleet = new Fleet();
  // DOM markers of the detailed lines. They live outside Svelte's reactivity: moved every frame.
  interface Dom {
    marker: Marker; wrap: HTMLDivElement; el: HTMLButtonElement; dir: HTMLElement; age: HTMLElement;
    width: number; heading: number | null; lon: number; lat: number;
  }
  const doms = new Map<string, Dom>();
  let owned = new Set<string>();       // detailed lines with data: drawn as DOM markers
  let fadedKeys = new Set<string>();   // vehicles of an unknown direction under a direction focus
  // Live quality (Athens, Thessaloniki; lib/liveQuality.ts): the detailed lines' vehicle levels by fleet key, and
  // their slow segments, from /v2/lines/{id}/vehicles (the line card shares its cache).
  const liveQ = $derived(hasLiveQuality(app.cityId));
  let qLevels = new Map<string, QualityLevel>();
  let qSegs = $state.raw(new Map<string, Segment[]>());
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const STILL_TRAIL_S = 1;   // motion off: the trail of a move to a new fix fades over this

  // City layer (contract rev 20): the static files of the lines of vehicles in view with along_m,
  // loaded once each (the HTTP cache keeps them across loads), so those vehicles drive on along
  // their whole shape. A failed file is asked again after a minute.
  // At least the lines on screen: under that, each new city answer re-asks for the files it has just dropped
  // (profiled zoomed in on Athens: 106 lines, a cap of 60, four requests a second).
  const CITY_STATICS_MIN = 60;
  let cityStaticsMax = CITY_STATICS_MIN;
  const cityStatics = new Map<string, LineStatic>();            // loaded static files (LRU capped)
  const cityStale = new Set<string>();                          // cached files needing a fresh fetch after a GTFS change
  const cityFailedAt = new Map<string, number>();               // last failure time per line
  const cityPending = new Set<string>();                        // queued or in-flight lines (never evicted)
  const CITY_RETRY_MS = 60_000;
  const CITY_MAX_INFLIGHT = 6;
  const cityQueue: string[] = [];
  let cityInflight = 0;
  // A new GTFS version (app.staticEpoch) marks consumed city route files stale: reload each, keeping the
  // previous geometry until its replacement arrives (offline keeps drawing it).
  let cityStaticEpoch = -1;
  $effect(() => {
    const epoch = app.staticEpoch;
    if (epoch === cityStaticEpoch) return;
    cityStaticEpoch = epoch;
    for (const line of cityStatics.keys()) cityStale.add(line);
    cityFailedAt.clear();
    if (loaded) wakeFrame();
  });
  function pumpCityStatics() {
    while (cityInflight < CITY_MAX_INFLIGHT && cityQueue.length) {
      const line = cityQueue.shift()!;
      if (app.statics[line] || (cityStatics.has(line) && !cityStale.has(line))) { cityPending.delete(line); continue; }
      cityInflight++;
      const epoch = app.staticEpoch;
      fetchLineStatic(line, cityStale.has(line))
        .then(st => {
          if (epoch !== app.staticEpoch) return;
          cityStale.delete(line);
          cityFailedAt.delete(line);
          lruSet(cityStatics, line, st, cityStaticsMax);
          if (loaded) wakeFrame();
        },
          () => { if (epoch !== app.staticEpoch) return; cityFailedAt.set(line, Date.now()); })
        .finally(() => { cityPending.delete(line); cityInflight--; pumpCityStatics(); });
    }
  }
  function cityRoute(line: string, variant: string | null): RouteGeom | null {
    if (!variant) return null;
    const got = lruGet(cityStatics, line);
    const stale = !got || cityStale.has(line);
    const failedAt = cityFailedAt.get(line);
    if (!app.statics[line] && stale && !cityPending.has(line) && (failedAt === undefined || Date.now() - failedAt > CITY_RETRY_MS)) {
      cityPending.add(line);
      cityQueue.push(line);
      pumpCityStatics();
    }
    return routeFor(line, variant);
  }

  // Route geometry per variant, built once per static file.
  const routes = new WeakMap<Variant, RouteGeom>();
  function routeFor(line: string, variant: string | null): RouteGeom | null {
    const st = variant ? app.statics[line] ?? cityStatics.get(line) : undefined;
    const v = variant ? st?.variants[variant] : undefined;
    if (!st || !v || v.shape.length < 2) return null;
    let r = routes.get(v);
    if (!r) {
      const known = v.stops.filter(id => st.stops[id]);
      r = routeGeom({ shape: v.shape, stopIds: known, endS: shapeLength(v.shape), lengthM: v.length_m,
        stopS: stopOffsets(v.shape, known.map(id => [st.stops[id].lon, st.stops[id].lat] as LngLat)) });
      routes.set(v, r);
    }
    return r;
  }

  function setHeading(d: Dom, h: number | null) {
    if (h != null && d.heading != null && Math.abs(((h - d.heading + 540) % 360) - 180) < 0.5) return;
    d.heading = h;
    d.dir.hidden = h == null;
    if (h == null) return;
    // Around the disc, pointing outwards.
    const rx = d.width / 2 + 5, ry = rx, a = (h * Math.PI) / 180;
    d.dir.style.transform = `translate(${Math.sin(a) * rx}px, ${-Math.cos(a) * ry}px) rotate(${h}deg)`;
  }

  const CREDITS_MS = 5000;   // the map's credits show this long, then fold to the ©
  const LANE_PX = 3;   // each direction drawn to the right of its travel direction (two lanes)
  const key = (line: string, id: string) => `${line}/${id}`;

  const drawn: DrawnLine[] = $derived(
    app.detailLines.flatMap(id => {
      const data = app.statics[id];
      const focus = app.focus[id];
      return data ? [{ id, color: app.lineColor(id).bg, data, visible: focus && new Set(focus) }] : [];
    }),
  );

  // Keep framed content clear of the panel: beside it on wide screens, below it on phones.
  function padding() {
    const panel = document.querySelector(".panel")?.getBoundingClientRect();
    if (!panel) return 40;
    return innerWidth >= 720
      ? { top: 40, bottom: 40, left: panel.right + 24, right: 60 }
      : { top: panel.bottom + 16, bottom: 24, left: 24, right: 24 };
  }

  function fitTo(ids: string[]) {
    const b = bounds(drawn.filter(d => ids.includes(d.id)));
    if (!b || !map) return;
    // With a card open, clear of the sheet too, at its usual height on a phone (a loading card grows), as focusOn.
    const pad = app.stack.length ? padNow() : padding();
    if (app.stack.length && innerWidth < 720 && typeof pad !== "number") pad.bottom = Math.max(pad.bottom ?? 0, sheetReserve(innerHeight));
    map.fitBounds(b, { padding: pad, maxZoom: 15, duration: 600 });
  }

  // A right-pointing chevron; symbol layers turn it along each line in travel direction.
  function arrowImage(): ImageData {
    const r = 2, c = document.createElement("canvas");
    c.width = c.height = 12 * r;
    const g = c.getContext("2d")!;
    g.scale(r, r);
    g.lineJoin = g.lineCap = "round";
    g.beginPath(); g.moveTo(3.5, 2.5); g.lineTo(8.5, 6); g.lineTo(3.5, 9.5);
    g.strokeStyle = "rgba(0,0,0,.55)"; g.lineWidth = 4; g.stroke();
    g.strokeStyle = "#fff"; g.lineWidth = 2; g.stroke();
    return g.getImageData(0, 0, c.width, c.height);
  }

  // A pointer for a city vehicle: the tip is up and sits outside the disc; the symbol layer turns
  // the whole image about its centre (the vehicle) by the heading.
  function pointerImage(): ImageData {
    const r = 2, c = document.createElement("canvas");
    c.width = c.height = 48 * r;
    const g = c.getContext("2d")!;
    g.scale(r, r);
    g.lineJoin = "round";
    g.beginPath(); g.moveTo(24, 2); g.lineTo(29, 11); g.lineTo(19, 11); g.closePath();
    g.strokeStyle = "#fff"; g.lineWidth = 3; g.stroke();
    g.fillStyle = "#222"; g.fill();
    return g.getImageData(0, 0, c.width, c.height);
  }

  // A disc of diameter k × 28 px, white on a 48 px transparent canvas, tinted by each layer (sdf): the marker
  // of every train (B3). One canvas size for every part, so one icon-size and one icon-offset move them together.
  const GLYPH_K = 1.1;   // the trains' glyph's icon-size, over the disc's
  function discImage(k: number): ImageData {
    const c = document.createElement("canvas");
    c.width = c.height = 48;
    const g = c.getContext("2d")!;
    g.fillStyle = "#fff";
    g.beginPath(); g.arc(24, 24, 14 * k, 0, Math.PI * 2); g.fill();
    return g.getImageData(0, 0, 48, 48);
  }

  // Trains (metro and tram from the timetable, Proastiakos by GPS), over everything else, the size of a bus dot
  // (B3): a disc in the line's colour with its mode's glyph (metro, tram; Proastiakos as metro), GreekCaptain's fork.
  // A moving train sits on the right-hand track of its line (`side`, B5). A GPS fix too old is faded, and its age
  // shows per «Ηλικία θέσης». Under them, the tapped train's line.
  function addTrainLayers(m: MlMap) {
    const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#3b5bdb";
    const byZoom = (stops: unknown[]) => ["interpolate", ["linear"], ["zoom"], ...stops] as ExpressionSpecification;
    const vis = app.railShown ? "visible" : "none";
    const fade = ["case", ["get", "stale"], 0.45, 1] as ExpressionSpecification;
    // The bus dot's diameter (5, 9, 20, 26 px at z10, 13, 14, 17) over the 16 px square (k = 1), times k.
    const size = (k: number) => byZoom([10, 0.31 * k, 13, 0.56 * k, 14, 1.25 * k, 17, 1.63 * k]);
    // A disc of k × 28 px in a 48 px image, as the rail squares were: one icon-size and one icon-offset for every part.
    const disc = (id: string, k: number, color: unknown, filter?: unknown) => {
      if (!m.hasImage(`disc-${k}`)) m.addImage(`disc-${k}`, discImage(k), { pixelRatio: 2, sdf: true });
      m.addLayer({
      id, type: "symbol", source: "trains", ...(filter ? { filter: filter as ExpressionSpecification } : {}),
      layout: { "icon-image": `disc-${k}`, "icon-size": size(1), "icon-offset": ["get", "off"] as ExpressionSpecification,
        "icon-allow-overlap": true, "icon-ignore-placement": true, visibility: vis },
      paint: { "icon-color": color as ExpressionSpecification, "icon-opacity": fade } });
    };
    if (!m.hasImage("mode-glyph-metro")) m.addImage("mode-glyph-metro", metroGlyph(), { pixelRatio: 128 / 24 });
    if (!m.hasImage("mode-glyph-tram")) m.addImage("mode-glyph-tram", tramGlyph(), { pixelRatio: 128 / 24 });
    m.addSource("train-route", { type: "geojson", data: EMPTY });
    m.addSource("trains", { type: "geojson", data: EMPTY });
    m.addLayer({ id: "train-route-casing", type: "line", source: "train-route", layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": "#ffffff", "line-width": byZoom([9, 5, 14, 8, 17, 11]), "line-opacity": 0.9 } }, "metro-station");
    // Two parallel tracks (B5), one each side of the line's shape: a moving train sits on its right-hand one.
    for (const [id, k] of [["train-route", 1], ["train-route-2", -1]] as const)
      m.addLayer({ id, type: "line", source: "train-route", layout: { "line-join": "round", "line-cap": "round" },
        paint: { "line-color": ["get", "color"], "line-width": byZoom([9, 1.5, 14, 2.5, 17, 3.5]),
          // The trains' own shift (TRACK_SHIFT × their icon-size), so each one sits on its track at every zoom.
          "line-offset": byZoom([10, 0.31 * TRACK_SHIFT * k, 13, 0.56 * TRACK_SHIFT * k, 14, 1.25 * TRACK_SHIFT * k, 17, 1.63 * TRACK_SHIFT * k]) } },
        "metro-station");
    disc("train-sel", 1.45, accent, ["get", "sel"]);
    disc("train-edge", 1.15, "#ffffff");
    disc("train-dot", 1, ["get", "color"]);
    // The glyph (train-hole keeps its old id), GLYPH_K the disc's icon-size: about ¾ of the disc across; its offset
    // (goff) is the disc's divided by GLYPH_K, so both land on the same track.
    m.addLayer({ id: "train-hole", type: "symbol", source: "trains",
      layout: { "icon-image": ["concat", "mode-glyph-", ["get", "glyph"]] as ExpressionSpecification, "icon-size": size(GLYPH_K),
        "icon-offset": ["get", "goff"] as ExpressionSpecification, "icon-allow-overlap": true, "icon-ignore-placement": true, visibility: vis },
      paint: { "icon-opacity": fade } });
    // The pointer turns with the heading, and its offset with it: in its own frame the right-hand track is +x.
    // Sized with the square (POINTER_K of it), so TRACK_SHIFT / POINTER_K of its pixels is the square's shift.
    m.addLayer({ id: "train-heading", type: "symbol", source: "trains", minzoom: 13, filter: ["has", "h"],
      layout: { "icon-image": "city-pointer", "icon-rotate": ["get", "h"], "icon-rotation-alignment": "map",
        "icon-size": size(POINTER_K), "icon-offset": ["literal", [TRACK_SHIFT / POINTER_K, 0]],
        "icon-allow-overlap": true, "icon-ignore-placement": true, visibility: vis },
      paint: { "icon-opacity": fade } });
    m.addLayer({ id: "train-age", type: "symbol", source: "trains", minzoom: 12, filter: ageFilter(app.ageMode),
      layout: { "text-field": ["get", "age"], "text-font": boldFont(provider), "text-size": 10, "text-anchor": "top",
        "text-offset": [0, 1], "text-allow-overlap": true, "text-ignore-placement": true, visibility: vis },
      paint: { "text-color": ["case", ["get", "stale"], "#d9480f", "#333333"], "text-halo-color": "#ffffff", "text-halo-width": 1.5 } });
  }
  // The GPS trains whose age shows, per «Ηλικία θέσης» (B4); a timetable train has none.
  const ageFilter = (mode: AgeMode): FilterSpecification =>
    mode === "always" ? ["has", "age"] : mode === "old" ? ["all", ["has", "age"], ["get", "stale"]] : ["boolean", false];

  // The map's icons (GreekCaptain's fork): a pictogram per vehicle mode (public/icons), the metro's and the tram's
  // marks for their stations, the bus stop's sign (mapIcons.ts). The pictograms start loading with the module.
  const ICONS = { "mode-bus": "bus", "mode-trolley": "trolley" } as const;
  const iconImages = Object.fromEntries(Object.entries(ICONS).map(([name, file]) => {
    const img = new Image();
    img.src = `${import.meta.env.BASE_URL}icons/${file}.png`;
    return [name, img.decode().then(() => img, () => null)];
  })) as Record<keyof typeof ICONS, Promise<HTMLImageElement | null>>;
  function addIcons(m: MlMap) {
    for (const name of Object.keys(ICONS) as (keyof typeof ICONS)[])
      void iconImages[name].then(img => { if (img && !m.hasImage(name)) { m.addImage(name, img, { pixelRatio: 2 }); m.triggerRepaint(); } });
    if (!m.hasImage("mode-glyph-logo")) m.addImage("mode-glyph-logo", metroLogo(), { pixelRatio: 128 / 24 });
    if (!m.hasImage("mode-glyph-tramlogo")) m.addImage("mode-glyph-tramlogo", tramLogo(), { pixelRatio: 128 / 24 });
    if (!m.hasImage("mode-stop")) m.addImage("mode-stop", stopSign(), { pixelRatio: 128 / 48 });
  }

  // City layer: every live vehicle, drawn by the GPU (DOM markers would not cope with ~1500).
  // Each is its mode's pictogram (bus blue, trolley orange), its delay a small dot on its shoulder (from zoom 12,
  // where it can be told apart), its line under it from zoom 14. Colours from app.css.
  function addCityLayers(m: MlMap) {
    const css = getComputedStyle(document.documentElement);
    const color = (c: string) => css.getPropertyValue(`--${c}`).trim() || "#6c757d";
    m.addSource("city", { type: "geojson", data: EMPTY });
    m.addLayer({ id: "city-dot", type: "symbol", source: "city",
      layout: { "icon-image": ["match", ["get", "mode"], "trolley", "mode-trolley", "mode-bus"] as ExpressionSpecification,
        "icon-size": ["interpolate", ["linear"], ["zoom"], 10, 0.2, 13, 0.3, 14, 0.45, 17, 0.58],
        "icon-allow-overlap": true, "icon-ignore-placement": true },
      paint: { "icon-opacity-transition": { duration: 300 } } as never });
    m.addLayer({ id: "city-delay", type: "circle", source: "city", minzoom: 12,
      paint: {
        "circle-color": ["match", ["get", "cls"], ...DELAY_CLASSES.slice(0, 4).flatMap(c => [c, color(c)]), color("none")],
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 12, 2.5, 14, 3.5, 17, 4.5],
        "circle-translate": ["interpolate", ["linear"], ["zoom"], 12, ["literal", [5, -5]], 14, ["literal", [8, -8]], 17, ["literal", [10, -10]]],
        "circle-stroke-color": color("bg"), "circle-stroke-width": 1.5,
        "circle-opacity-transition": { duration: 300 }, "circle-stroke-opacity-transition": { duration: 300 },
      } as never });
    m.addLayer({ id: "city-label", type: "symbol", source: "city", minzoom: 14,
      layout: { "text-field": ["get", "line"], "text-font": boldFont(provider), "text-size": 10, "text-offset": [0, 1.7],
        "text-allow-overlap": true, "text-ignore-placement": true },
      paint: { "text-color": color("fg"), "text-halo-color": color("bg"), "text-halo-width": 1.5,
        "text-opacity-transition": { duration: 300 } } as never });
    // A pointer on each moving vehicle (heading `h`), from zoom 13, where the dots are big enough.
    m.addImage("city-pointer", pointerImage(), { pixelRatio: 2 });
    m.addLayer({ id: "city-heading", type: "symbol", source: "city", minzoom: 13, filter: ["has", "h"],
      layout: { "icon-image": "city-pointer", "icon-rotate": ["get", "h"], "icon-rotation-alignment": "map",
        "icon-size": ["interpolate", ["linear"], ["zoom"], 13, 0.45, 14, 0.8, 17, 1],
        "icon-allow-overlap": true, "icon-ignore-placement": true },
      paint: { "icon-opacity-transition": { duration: 300 } } as never });
    // Ring round the selected vehicle while it is still on the city layer.
    m.addLayer({ id: "city-selected", type: "circle", source: "city", filter: ["boolean", false],
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 10, 7, 14, 14, 17, 17], "circle-opacity": 0,
        "circle-stroke-color": color("accent"), "circle-stroke-width": 3 } });
  }

  // Metro, ISAP and tram: every station, small and from RAIL_ZOOM like the bus stops (moved over the city
  // vehicles in addLayers, so they always show). A line's track is drawn when it is picked (train-route).
  function addMetroLayers(m: MlMap) {
    const sel = (a: unknown, b: unknown) => ["case", ["get", "sel"], a, b] as ExpressionSpecification;
    const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#3b5bdb";
    const ring = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim() || "#ffffff";
    const byZoom = (stops: unknown[]) => ["interpolate", ["linear"], ["zoom"], ...stops] as ExpressionSpecification;
    m.addSource("metro", { type: "geojson", data: EMPTY });
    m.addLayer({ id: "metro-line", type: "line", source: "metro", filter: ["==", ["get", "kind"], "line"],
      layout: { "line-join": "round", "line-cap": "round", visibility: app.railTracks && !app.railAside ? "visible" : "none" },
      paint: { "line-color": ["get", "color"], "line-width": byZoom([10, 2, 14, 4, 17, 6]), "line-opacity": 0.85 } });
    const stationVis = app.trainsOn ? "visible" : "none";
    m.addLayer({ id: "metro-station", type: "circle", source: "metro", filter: ["==", ["get", "kind"], "station"], minzoom: RAIL_ZOOM,
      layout: { visibility: stationVis },
      paint: { "circle-opacity": app.railAside ? 0.5 : 1,
        "circle-radius": byZoom([RAIL_ZOOM, sel(6, ["case", ["get", "hub"], 4, 3.5]), 14, sel(10, 9), 17, sel(16, 15)]),
        "circle-color": ["case", ["get", "hub"], "#2b2f36", ["get", "color"]], "circle-stroke-color": sel(accent, ring),
        "circle-stroke-width": byZoom([RAIL_ZOOM, sel(3, 1), 17, sel(3.5, 1.5)]) } });
    // Close in, the station shows its mode's mark (metro or tram) on its disc.
    m.addLayer({ id: "metro-station-glyph", type: "symbol", source: "metro", filter: ["==", ["get", "kind"], "station"], minzoom: 14,
      layout: { visibility: stationVis, "icon-image": ["concat", "mode-glyph-", ["get", "glyph"]] as ExpressionSpecification,
        "icon-size": byZoom([14, 0.8, 17, 1.25]), "icon-allow-overlap": true, "icon-ignore-placement": true } });
    m.addLayer({ id: "metro-label", type: "symbol", source: "metro", minzoom: RAIL_ZOOM + 1,
      filter: ["==", ["get", "kind"], "station"],
      layout: { "text-field": ["get", "name"], "text-font": boldFont(provider), "text-size": 10,
        "text-offset": [0, 0.9], "text-anchor": "top", "text-optional": true, visibility: stationVis },
      paint: { "text-opacity": app.railAside ? 0.5 : 1, "text-color": "#333333", "text-halo-color": "#ffffff", "text-halo-width": 1.5 } });
  }

  // Suburban rail: its stations as small dots filled with their corridor's colour, from SUBURBAN_ZOOM (moved
  // over the city vehicles in addLayers, like the metro's). A corridor is drawn when it is picked (train-route).
  function addSuburbanLayers(m: MlMap) {
    const sel = (a: unknown, b: unknown) => ["case", ["get", "sel"], a, b] as ExpressionSpecification;
    const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#3b5bdb";
    const byZoom = (stops: unknown[]) => ["interpolate", ["linear"], ["zoom"], ...stops] as ExpressionSpecification;
    const vis = app.trainsOn ? "visible" : "none";
    m.addSource("suburban", { type: "geojson", data: EMPTY });
    m.addLayer({ id: "suburban-line", type: "line", source: "suburban", filter: ["==", ["get", "kind"], "line"],
      layout: { "line-join": "round", "line-cap": "round", visibility: app.railTracks && !app.railAside ? "visible" : "none" },
      paint: { "line-color": ["get", "color"], "line-width": byZoom([10, 2, 14, 4, 17, 6]), "line-opacity": 0.85 } });
    m.addLayer({ id: "suburban-station", type: "circle", source: "suburban", filter: ["==", ["get", "kind"], "station"], minzoom: SUBURBAN_ZOOM,
      layout: { visibility: vis },
      paint: { "circle-opacity": app.railAside ? 0.5 : 1, "circle-radius": byZoom([SUBURBAN_ZOOM, sel(5, 3), 17, sel(8, 6)]), "circle-color": ["get", "color"],
        "circle-stroke-color": sel(accent, "#ffffff"), "circle-stroke-width": byZoom([SUBURBAN_ZOOM, sel(3, 1.5), 17, sel(3.5, 2)]) } });
    m.addLayer({ id: "suburban-label", type: "symbol", source: "suburban", minzoom: RAIL_ZOOM + 1,
      filter: ["==", ["get", "kind"], "station"],
      layout: { "text-field": ["get", "name"], "text-font": boldFont(provider), "text-size": 10,
        "text-offset": [0, 0.9], "text-anchor": "top", "text-optional": true, visibility: vis },
      paint: { "text-opacity": app.railAside ? 0.5 : 1, "text-color": "#333333", "text-halo-color": "#ffffff", "text-halo-width": 1.5 } });
  }

  // My location's accuracy circle: a circle in map metres, px = metres · 2^zoom / metres-per-pixel at zoom 0.
  function addMeAcc(m: MlMap) {
    m.addSource("me-acc", { type: "geojson", data: EMPTY });
    m.addLayer({ id: "me-acc", type: "circle", source: "me-acc",
      paint: { "circle-radius": ["interpolate", ["exponential", 2], ["zoom"],
        0, ["/", ["get", "acc"], M_PER_PX_Z0], 22, ["/", ["*", ["get", "acc"], 2 ** 22], M_PER_PX_Z0]],
      "circle-color": "#1a73e8", "circle-opacity": 0.12, "circle-stroke-color": "#1a73e8", "circle-stroke-opacity": 0.35,
      "circle-stroke-width": 1 } }, "city-dot");
  }

  function showAcc(m: MlMap, f: Fix) {
    (m.getSource("me-acc") as GeoJSONSource | undefined)?.setData({ type: "FeatureCollection",
      features: [{ type: "Feature", properties: { acc: f.acc }, geometry: { type: "Point", coordinates: f.pos } }] });
  }

  function addAll(m: MlMap) {
    addLayers(m);
    addMeAcc(m);
    if (me) showAcc(m, me.fix);
    lastCitySig = lastTrailSig = lastTrainSig = "";
    nextCityAt = nextTrainsAt = 0;
    stopsKey = "";
    nextDue = 0;   // the city layer and the trails start empty: draw them now
    cityWasEmpty = trailsWereEmpty = true;
    loaded = true;
  }

  // The other theme: the base map's style is swapped. diff: false builds the style anew, so `style.load` fires.
  function restyle(m: MlMap, d: boolean) {
    // Offline the new style cannot load, and setStyle drops the old one first: the map would stay blank, with no
    // layers to tap. It keeps its look; the online event (setup) switches it then.
    if (!navigator.onLine) return;
    styleDark = d;
    loaded = false;
    guardReset();
    m.setStyle(styleUrl(provider, d), { diff: false });
  }
  let guardReset = () => {};   // set in setup: the base-map watch starts anew with each style

  // Typical bus speed per stop-to-stop segment (speed.ts): thin and translucent, under every other layer of ours.
  // Its data loads the first time the switch is on (effect below).
  type SpeedMode = "kmh" | "peak" | "off";
  let speedMode = $state<SpeedMode>("kmh");
  function addSpeed(m: MlMap) {
    m.addSource("speed", { type: "geojson", data: EMPTY });
    m.addLayer({ id: "speed", type: "line", source: "speed",
      layout: { "line-join": "round", "line-cap": "round", visibility: app.speedOn ? "visible" : "none" },
      paint: { "line-color": ["interpolate", ["linear"], ["get", speedMode], ...SPEED_STOPS.flat()] as ExpressionSpecification,
        "line-width": ["interpolate", ["linear"], ["zoom"], 10, 1, 13, 2, 16, 4], "line-opacity": speedOpacity() } });
  }
  let speedData = $state.raw<SpeedData | null>(null);
  // Fainter while a line is followed: the line and its vehicles come first.
  const speedOpacity = () => (app.detailLines.length ? 0.3 : 0.6);

  function focusSpeed(feature: { geometry?: { coordinates?: unknown } | null }) {
    const raw = feature.geometry?.coordinates;
    if (!Array.isArray(raw)) return;
    const points = raw.filter((p): p is [number, number] => Array.isArray(p) && p.length >= 2 && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])))
      .map(p => [Number(p[0]), Number(p[1])] as [number, number]);
    if (points.length < 2 || !map) return;
    const b = new LngLatBounds(points[0], points[0]);
    for (const p of points) b.extend(p);
    follow = false;
    map.fitBounds(b, { padding: 80, maxZoom: 15, duration: 450 });
  }

  // «Δημοτικά» (municipal.ts): the municipal bus routes, thin, dashed and muted, under every other layer of ours
  // but the speeds; their stops from zoom 14. Hidden while the switch is off; empty until the data loads.
  const MUNI = "#8c7fa6";
  const MUNI_FOCUS = "#4f3d7a";
  function addMunicipal(m: MlMap) {
    const vis = app.municipalOn ? "visible" : "none";
    m.addSource("municipal", { type: "geojson", data: EMPTY });
    m.addLayer({ id: "municipal-line", type: "line", source: "municipal", filter: ["==", ["get", "kind"], "line"],
      layout: { "line-join": "round", "line-cap": "round", visibility: vis },
      paint: { "line-color": MUNI, "line-opacity": 0.75, "line-dasharray": [2, 1.5],
        "line-width": ["interpolate", ["linear"], ["zoom"], 11, 1.2, 14, 2.5, 17, 4] } });
    m.addLayer({ id: "municipal-hit", type: "line", source: "municipal", filter: ["==", ["get", "kind"], "line"],
      layout: { visibility: vis }, paint: { "line-width": 14, "line-opacity": 0 } });
    m.addLayer({ id: "municipal-stop", type: "circle", source: "municipal", filter: ["==", ["get", "kind"], "stop"], minzoom: 14,
      layout: { visibility: vis },
      paint: { "circle-radius": 3.5, "circle-color": "#fff", "circle-stroke-color": MUNI, "circle-stroke-width": 1.5 } });
    // The open municipal card (MuniLineCard): its direction, solid, and its buses as the timetable implies them,
    // hollow, so they never pass for live ones. Shown with the layer switch off too.
    // Darker than the dashed lines and on a white casing, as a picked OASA line, so it never blends with them;
    // the other municipal lines fade while it is open (the effect on app.muniFocus).
    m.addSource("muni-focus", { type: "geojson", data: EMPTY });
    m.addLayer({ id: "muni-focus-casing", type: "line", source: "muni-focus", filter: ["==", ["get", "kind"], "line"],
      layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": "#fff", "line-width": ["interpolate", ["linear"], ["zoom"], 11, 6, 14, 9, 17, 12] } });
    m.addLayer({ id: "muni-focus-line", type: "line", source: "muni-focus", filter: ["==", ["get", "kind"], "line"],
      layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": MUNI_FOCUS, "line-width": ["interpolate", ["linear"], ["zoom"], 11, 3.5, 14, 5.5, 17, 7.5] } });
    m.addLayer({ id: "muni-focus-bus", type: "circle", source: "muni-focus", filter: ["==", ["get", "kind"], "bus"],
      paint: { "circle-radius": 7, "circle-color": "#fff", "circle-stroke-color": MUNI_FOCUS, "circle-stroke-width": 3 } });
  }
  // Optional modules loaded lazily only when their feature is used on the map.
  let municipalFCFn = $state.raw<((d: MunicipalData) => GeoJSON.FeatureCollection) | null>(null);
  let stitchFn = $state.raw<((s: [number, number][][]) => [number, number][]) | null>(null);
  let planFCFn = $state.raw<((it: Itinerary, r: PlanResponse, o?: { steps: PlanStep[]; active: number }) => GeoJSON.FeatureCollection<GeoJSON.LineString>) | null>(null);
  let municipalFCLoading = false;
  let stitchLoading = false;
  let planFCLoading = false;

  function muniFocusFC(): GeoJSON.FeatureCollection {
    const f = app.muniFocus;
    if (!f || !stitchFn) return EMPTY as GeoJSON.FeatureCollection;
    return { type: "FeatureCollection", features: [
      { type: "Feature", properties: { kind: "line" },
        geometry: { type: "LineString", coordinates: stitchFn(f.route.shape).map(([lat, lon]) => [lon, lat]) } },
      ...f.vehicles.map(v => ({ type: "Feature" as const, properties: { kind: "bus" }, geometry: { type: "Point" as const, coordinates: [v.lon, v.lat] } })),
    ] };
  }
  const MUNI_LAYERS = ["municipal-line", "municipal-hit", "municipal-stop"];

  // The card of a municipal route (MuniLineCard), with the route's direction chosen.
  function muniCardOf(rid: string): Card | null {
    const c = app.muniCards.find(x => x.routes.some(r => r.id === rid));
    if (!c) return null;
    const d = c.routes.findIndex(r => r.id === rid);
    return { kind: "line", id: c.id, title: c.ref ? `${c.ref} · ${c.name}` : c.name, ...(d === 1 ? { dir: 1 as const } : {}) };
  }

  function addLayers(m: MlMap) {
    addIcons(m);
    addSpeed(m);
    addMunicipal(m);
    addMetroLayers(m);
    addSuburbanLayers(m);
    addCityLayers(m);
    for (const id of ["metro-station", "metro-station-glyph", "metro-label", "suburban-station", "suburban-label"]) m.moveLayer(id);
    addTrainLayers(m);
    // Trails of corrections (the route a vehicle glided along) and, with motion off, of moves to a
    // new fix. Always under the vehicle: city dots' trails under the dots, detailed lines' trails
    // over the route lines (their vehicles are DOM markers, above the map).
    m.addSource("trails", { type: "geojson", data: EMPTY });
    const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#0071e3";
    const trail = (id: string, dom: boolean, before?: string) => {
      m.addLayer({ id, type: "line", source: "trails",
        filter: ["==", ["get", "dom"], dom], layout: { "line-join": "round", "line-cap": "round" },
        paint: { "line-color": accent, "line-width": 8, "line-opacity": ["*", 0.55, ["get", "alpha"]] } }, before);
    };
    trail("trails-city", false, "city-dot");
    m.addImage("route-arrow", arrowImage(), { pixelRatio: 2 });
    // The detailed lines' routes go under the city vehicles: a city vehicle just selected is still drawn
    // by the city layer while its line loads, and the highlighted route must not cover it.
    const under = "city-dot";
    m.addSource("routes", { type: "geojson", data: EMPTY });
    m.addSource("highlight", { type: "geojson", data: EMPTY });
    m.addSource("stops", { type: "geojson", data: EMPTY });
    // Slow segments (live quality): a wide halo under the route, yellow or red; the route keeps its colour.
    m.addSource("halos", { type: "geojson", data: EMPTY });
    const css = getComputedStyle(document.documentElement);
    const tone = (c: string) => css.getPropertyValue(`--${c}`).trim();
    m.addLayer({ id: "route-halo", type: "line", source: "halos",
      layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": ["match", ["get", "level"], "much_worse", tone("late3") || "#c92a2a", tone("late1") || "#a87c00"],
        "line-width": 13, "line-opacity": 0.85, "line-offset": LANE_PX } }, under);
    m.addLayer({ id: "routes", type: "line", source: "routes",
      layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": ["get", "color"], "line-width": 4, "line-opacity": 0.6, "line-offset": LANE_PX } }, under);
    m.addLayer({ id: "route-arrows", type: "symbol", source: "routes",
      layout: { "symbol-placement": "line", "symbol-spacing": 120, "icon-image": "route-arrow",
        "icon-rotation-alignment": "map", "icon-keep-upright": false, "icon-offset": [0, LANE_PX],
        "icon-allow-overlap": false, "icon-ignore-placement": true } }, under);
    // Invisible, wide copy so thin lines are easy to hit with a finger.
    m.addLayer({ id: "routes-hit", type: "line", source: "routes", paint: { "line-width": 18, "line-opacity": 0 } }, under);
    m.addLayer({ id: "highlight-casing", type: "line", source: "highlight",
      layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": "#ffffff", "line-width": 10, "line-opacity": 0.9, "line-offset": LANE_PX } }, under);
    m.addLayer({ id: "highlight", type: "line", source: "highlight",
      layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": ["get", "color"], "line-width": 6, "line-offset": LANE_PX } }, under);
    m.addLayer({ id: "highlight-arrows", type: "symbol", source: "highlight",
      layout: { "symbol-placement": "line", "symbol-spacing": 80, "icon-image": "route-arrow",
        "icon-rotation-alignment": "map", "icon-keep-upright": false, "icon-offset": [0, LANE_PX],
        "icon-allow-overlap": true, "icon-ignore-placement": true } }, under);
    trail("trails-line", true, under);
    // Every bus and trolley stop, from STOPS_ZOOM: over the routes, under the vehicles. The tapped one ringed.
    m.addSource("bus-stops", { type: "geojson", data: EMPTY });
    m.addLayer({ id: "bus-stop", type: "symbol", source: "bus-stops", minzoom: STOPS_ZOOM,
      layout: { "icon-image": "mode-stop", "icon-size": ["interpolate", ["linear"], ["zoom"], STOPS_ZOOM, 0.3, 17, 0.46],
        "icon-allow-overlap": true, "icon-ignore-placement": true } }, under);
    m.addLayer({ id: "bus-stop-selected", type: "circle", source: "bus-stops", filter: ["==", ["get", "i"], app.busStop ?? -1],
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 12, 6, 17, 11], "circle-opacity": 0,
        "circle-stroke-color": accent, "circle-stroke-width": 3 } });
    m.addLayer({ id: "stops", type: "circle", source: "stops",
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, 3, 16, 6], "circle-color": "#ffffff",
        "circle-stroke-color": ["get", "color"], "circle-stroke-width": 2 } });
    // The planner's timed trip (app.tripPlan): rides in their line's colour on a white casing, walks dotted.
    m.addSource("trip-plan", { type: "geojson", data: EMPTY });
    const ride = ["==", ["get", "kind"], "ride"] as ["==", ["get", string], string];
    m.addLayer({ id: "trip-plan-casing", type: "line", source: "trip-plan", filter: ride,
      layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": "#ffffff", "line-width": 9 } }, under);
    m.addLayer({ id: "trip-plan-ride", type: "line", source: "trip-plan", filter: ride,
      layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": ["get", "color"], "line-width": 5 } }, under);
    const walkColor = dark ? "#B8C4D4" : "#4A5568";
    const walkCasing = dark ? "#1B1D21" : "#FFFFFF";
    const walkDash = [2.2, 1.6];
    m.addLayer({ id: "trip-plan-walk-casing", type: "line", source: "trip-plan", filter: ["==", ["get", "kind"], "walk"],
      layout: { "line-join": "round", "line-cap": "butt" },
      paint: { "line-color": walkCasing, "line-width": 6.5, "line-dasharray": walkDash } }, under);
    m.addLayer({ id: "trip-plan-walk", type: "line", source: "trip-plan", filter: ["==", ["get", "kind"], "walk"],
      layout: { "line-join": "round", "line-cap": "butt" },
      paint: { "line-color": walkColor, "line-width": 4.5, "line-dasharray": walkDash } }, under);
    // While following («Ακολούθησέ τη»): the active step is brighter and wider; its properties come from planFC.
    const on = ["==", ["get", "active"], true] as ["==", ["get", string], boolean];
    const walk = ["==", ["get", "kind"], "walk"] as ["==", ["get", string], string];
    m.addLayer({ id: "trip-plan-active-casing", type: "line", source: "trip-plan", filter: ["all", ride, on] as FilterSpecification,
      layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": "#ffffff", "line-width": 11 } }, under);
    m.addLayer({ id: "trip-plan-active-ride", type: "line", source: "trip-plan", filter: ["all", ride, on] as FilterSpecification,
      layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": ["get", "color"], "line-width": 7 } }, under);
    m.addLayer({ id: "trip-plan-active-walk-casing", type: "line", source: "trip-plan", filter: ["all", walk, on] as FilterSpecification,
      layout: { "line-join": "round", "line-cap": "butt" },
      paint: { "line-color": walkCasing, "line-width": 9, "line-dasharray": walkDash } }, under);
    m.addLayer({ id: "trip-plan-active-walk", type: "line", source: "trip-plan", filter: ["all", walk, on] as FilterSpecification,
      layout: { "line-join": "round", "line-cap": "butt" },
      paint: { "line-color": walkColor, "line-width": 7, "line-dasharray": walkDash } }, under);
    // Invisible, wide copy of the trip path: hovering or tapping a leg previews its step without moving the camera.
    m.addLayer({ id: "trip-plan-hit", type: "line", source: "trip-plan",
      layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-width": 24, "line-opacity": 0 } }, under);
  }

  const layerShown = (m: MlMap, id: string) => {
    if (!m.getLayer(id)) return false;
    const v = m.getLayoutProperty(id, "visibility");
    return v == null || v === "visible";
  };

  // The train under a click (finger margin r), the nearest if several.
  function nearestTrain(m: MlMap, p: { x: number; y: number }, r: number) {
    if (!app.railShown || !layerShown(m, "train-dot")) return null;
    const hits = m.queryRenderedFeatures([[p.x - r, p.y - r], [p.x + r, p.y + r]], { layers: ["train-dot"] });
    const d = (f: (typeof hits)[number]) => {
      const q = m.project((f.geometry as GeoJSON.Point).coordinates as [number, number]);
      return Math.hypot(q.x - p.x, q.y - p.y);
    };
    return hits.sort((a, b) => d(a) - d(b))[0] ?? null;
  }
  const openMapCard = (card: Card) => {
    if (app.stack.length) app.push(card, { frame: false });
    else app.open(card, { frame: false });
  };
  const openTrain = (f: MapGeoJSONFeature) =>
    openMapCard(app.cardOfTrain({ kind: f.properties.kind === "metro" ? "metro" : "suburban", id: String(f.properties.id) }));

  // The metro or suburban station under a click, with a finger-sized margin r; the nearest if several.
  function nearestStation(m: MlMap, p: { x: number; y: number }, r = 10) {
    const layers = ["metro-station", "suburban-station"].filter(id => layerShown(m, id));
    if (!layers.length) return null;
    const hits = m.queryRenderedFeatures([[p.x - r, p.y - r], [p.x + r, p.y + r]], { layers });
    const d = (f: (typeof hits)[number]) => {
      const q = m.project((f.geometry as GeoJSON.Point).coordinates as [number, number]);
      return Math.hypot(q.x - p.x, q.y - p.y);
    };
    return hits.reduce<(typeof hits)[number] | null>((b, f) => (!b || d(f) < d(b) ? f : b), null);
  }
  const openStation = (f: MapGeoJSONFeature) =>
    openMapCard(f.layer.id === "suburban-station" ? railStationCard(String(f.properties.id), String(f.properties.name))
      : stationCard(String(f.properties.name), String(f.properties.lines ?? "").split(" ")));


  // The bus stop under a click, with a finger-sized margin; the nearest if several.
  function nearestBusStop(m: MlMap, p: { x: number; y: number }, r = 10) {
    if (!layerShown(m, "bus-stop") || m.getZoom() < STOPS_ZOOM) return null;
    const hits = m.queryRenderedFeatures([[p.x - r, p.y - r], [p.x + r, p.y + r]], { layers: ["bus-stop"] });
    const d = (f: (typeof hits)[number]) => {
      const q = m.project((f.geometry as GeoJSON.Point).coordinates as [number, number]);
      return Math.hypot(q.x - p.x, q.y - p.y);
    };
    return hits.reduce<(typeof hits)[number] | null>((b, f) => (!b || d(f) < d(b) ? f : b), null);
  }

  // The stop index (public/trips.json, shared with the planner), loaded the first time the map comes
  // close enough to show stops; a failed load is tried again at the next rest.
  const loadStops = (): Promise<TripIndex | null> => app.loadStops();

  // The city vehicle under a click, with a finger-sized margin; the nearest if several.
  function nearestCity(m: MlMap, p: { x: number; y: number }) {
    if (!layerShown(m, "city-dot")) return null;
    const r = 12;
    const hits = m.queryRenderedFeatures([[p.x - r, p.y - r], [p.x + r, p.y + r]], { layers: ["city-dot"] });
    let best = null, bestD = Infinity;
    for (const f of hits) {
      const q = m.project((f.geometry as GeoJSON.Point).coordinates as [number, number]);
      const d = Math.hypot(q.x - p.x, q.y - p.y);
      if (d < bestD) { best = f; bestD = d; }
    }
    return best;
  }

  // My location: polled by Locator, drawn as a DOM marker plus an accuracy circle (map metres).
  let locState = $state<LocState>("off");
  let follow = $state(false);
  // The view's padding around the open sheet (set once the map loads).
  let padNow: () => PaddingOptions = () => ({ top: 0, bottom: 0, left: 0, right: 0 });
  let flyOnFix = false;
  let automaticFollow = false;
  let locationChosen = false;
  // The first fix after locateMe (the page's own locate on open, or a tap) may switch the city; a city named in the URL
  // (app.cityLocked) stops it until the user taps locate. The quiet restart of the dot (a link, a hand pick, the ★ panel)
  // never does: it would reload the page away from what it opened on.
  let cityOnFix = false;
  let me: { marker: Marker; el: HTMLElement; mover: Mover; fix: Fix } | null = null;
  const locator = new Locator({
    geo: navigator.geolocation,
    onState: s => {
      locState = app.locState = s;
      if (s === "denied") {
        follow = false;
        store("locOn", false);
        app.notify("Ο browser δεν επιτρέπει πρόσβαση στην τοποθεσία. Άλλαξέ το από τις ρυθμίσεις του.");
      } else if (s === "unavailable") app.notify("Δεν βρέθηκε η τοποθεσία σου. Νέα προσπάθεια σε λίγο.");
    },
    onFix: (f, speed) => onMyFix(f, speed),
  });
  function store(k: string, v: unknown) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } }

  function onMyFix(f: Fix, speed: number | null) {
    const m = map;
    if (!m) return;
    const now = Date.now() / 1000, plan = userPlan(f, speed);
    if (!me) {
      const el = document.createElement("div");
      el.className = "me";
      el.innerHTML = '<i class="cone"></i><b></b>';
      const wrap = document.createElement("div");
      wrap.append(el);
      const marker = new Marker({ element: wrap, anchor: "center", subpixelPositioning: true }).setLngLat(f.pos).addTo(m);
      me = { marker, el, mover: new Mover(f.pos), fix: f };
      me.mover.setPlan(plan, plan.target(now), now);
    } else {
      const h = planOnto(me.mover.pos, plan, now);
      me.mover.apply(h, now);
    }
    me.fix = f;
    app.myFix = f;
    wakeFrame();   // the onboard marker follows a new device fix even when the onboard bus's own fix is stale
    // The first fix of the page or after a locate tap, in another city's area: the app switches to it. Later fixes
    // leave the city alone, so a hand pick in «Κοντά σου» stays.
    const near = cityOnFix && !app.cityLocked ? cityAt(f.pos) : null;
    cityOnFix = false;
    if (near && near !== app.cityId) app.setCity(near, false);
    // «Κοντά σου» follows the user, but not every few metres of GPS noise.
    const at = app.myPos;
    if (!at || distanceM([at[1], at[0]], f.pos) > 25) app.myPos = [f.pos[1], f.pos[0]];
    me.el.classList.toggle("moving", plan.geom.length > 1);
    if (f.heading != null && Number.isFinite(f.heading)) me.el.style.setProperty("--h", `${f.heading}deg`);
    showAcc(m, f);
    if (flyOnFix) {
      flyOnFix = false;
      // A city the user chose stays on the map: no fly-to and no follow to a fix in another city.
      const away = app.cityLocked && cityAt(f.pos) !== app.cityId;
      if (away) follow = false;
      else {
        // Above «Κοντά σου», which may still be loading: keep the lower half free on a phone.
        const pad = padNow();
        if (innerWidth < 720) pad.bottom = Math.max(pad.bottom ?? 0, innerHeight * 0.5);
        m.flyTo({ center: f.pos, zoom: Math.max(m.getZoom(), 15.5), padding: pad, duration: 1200 });
      }
    }
  }

  function dropMe() {
    me?.marker.remove();
    me = null;
    app.myPos = null;
    app.myFix = null;
    (map?.getSource("me-acc") as GeoJSONSource | undefined)?.setData(EMPTY);
  }

  // The locate button: off → find me and follow; following → off; not following → follow again.
  // Each tap that leaves the location on also opens «Κοντά σου»; turning it off closes it.
  function locateClick() {
    app.choosingCity = false;
    if (app.nearPin && !me && locState !== "off" && locState !== "denied") {
      app.nearPin = null;
      app.cityLocked = false;
      app.showNear();
      flyOnFix = cityOnFix = follow = true;
      return;
    }
    if (app.nearPin) {
      app.nearPin = null;
      follow = false;
    }
    locationChosen = true;
    automaticFollow = false;
    if (locState === "off" || locState === "denied") {
      app.cityLocked = false;   // a tap asks for the city the user is in
      locateMe();
    } else if (me && cityAt(me.fix.pos) && cityAt(me.fix.pos) !== app.cityId) {
      // On, in another city than the chosen one: a tap goes to the user's city (its stops are what is near).
      app.setCity(cityAt(me.fix.pos)!, false);
    } else if (!app.nearShown && !app.stack.length) {
      // On, with «Κοντά σου» closed: open it again (also while the first fix is still on its way).
      follow = true;
      app.showNear();
      if (me) map?.easeTo({ center: me.mover.pos, zoom: Math.max(map.getZoom(), 15), padding: padNow(), duration: 600 });
    } else if (!follow && me) {
      follow = true;
      map?.easeTo({ center: me.mover.pos, zoom: Math.max(map.getZoom(), 15), padding: padNow(), duration: 600 });
    } else {
      follow = false;
      app.nearOpen = false;
      store("locOn", false);
      locator.stop();
      dropMe();
    }
  }
  function locateMe(automatic = false) {
    automaticFollow = automatic;
    follow = true;
    flyOnFix = true;
    cityOnFix = true;
    store("locOn", true);
    app.showNear();
    locator.start();
  }

  // One frame loop for every moving dot (buses and trains). It runs as often as needed for steps of under half a
  // pixel at 20 m/s (zoomed out: once a second), faster during corrections and trails; nothing while
  // the tab is hidden. Off-screen city vehicles are not stepped: they snap when they come back.
  // With motion off, every vehicle is drawn at its last fix; a move to a new fix leaves a trail.
  let raf = 0, frameTimer: ReturnType<typeof setTimeout> | undefined, mapAlive = false;
  let nextDue = 0, nextCityAt = 0, nextTrainsAt = 0, cityWasEmpty = true, trailsWereEmpty = true;
  // Every vehicle's drawn heading turns toward its true one (turn.ts): no pointer or arrow snaps round.
  const turners = new Turners();
  const turnersTrain = new Set<string>();
  function wakeFrame() {
    nextDue = 0;
    if (!mapAlive || document.hidden || raf) return;
    if (frameTimer !== undefined) { clearTimeout(frameTimer); frameTimer = undefined; }
    raf = requestAnimationFrame(frame);
  }
  function scheduleNext(delayMs: number) {
    if (!mapAlive || document.hidden) return;
    if (delayMs > 80) {
      if (frameTimer === undefined) {
        frameTimer = setTimeout(() => { frameTimer = undefined; if (mapAlive && !document.hidden) raf = requestAnimationFrame(frame); }, delayMs);
      }
    } else {
      raf = requestAnimationFrame(frame);
    }
  }
  // The followed trip's active ride on a bus line, with the static variant that matches its leg.
  // The heavy route resolution is cached per step/static file: the frame loop runs many times per second.
  type FollowRide = {
    line: string; variantId: string; fromIdx: number; toIdx: number;
    route: LngLat[]; startM: number; leg: PlanLeg; cum: number[];
  };
  let followRideCache: { key: string; st: LineStatic | undefined; val: FollowRide | null } | null = null;
  function activeFollowRide(f: TripFollow | null): FollowRide | null {
    const step = f?.steps[f.active];
    if (!f || !step || step.kind !== "ride" || step.ride.kind !== "bus") return null;
    const line = busNative(step.ride.line);
    const st = app.statics[line];
    const key = `${f.itKey}|${f.active}|${line}`;
    if (followRideCache && followRideCache.key === key && followRideCache.st === st) return followRideCache.val;
    let val: FollowRide | null = null;
    if (st) {
      const leg = rideLegForStep(f.it, step);
      if (leg) {
        const rv = resolveRideVariant(st, leg);
        if (rv) {
          const legRoute = variantLegRoute(st, rv.variantId, rv.fromIdx, rv.toIdx);
          if (legRoute) val = { line, ...rv, route: legRoute.route, startM: legRoute.startM, leg, cum: cumulativeLL(legRoute.route) };
        }
      }
    }
    followRideCache = { key, st, val };
    return val;
  }
  type Onboard = { key: string; route: LngLat[]; routeCum: number[]; riderAlongM: number; offRouteM: number };
  let onboardCache: { fix: Fix; key: string; live: unknown; route: LngLat[]; val: Onboard | null } | null = null;
  function frame() {
    raf = 0;
    const m = map;
    const t = performance.now();
    if (!m || !loaded || document.hidden) return;
    if (t < nextDue) { scheduleNext(nextDue - t); return; }
    const now = app.serverMs() / 1000, z = m.getZoom(), mpp = M_PER_PX_Z0 / 2 ** z;
    // City dots and trains are GeoJSON: each publish re-tiles the source in the worker and repaints the whole
    // map (profiled: most of the idle CPU and ~140 MB). See publishDelay.
    const mapDelay = publishDelay(z, mpp, app.tripFocus || app.tripLineFocus);
    const mapDue = t >= nextCityAt;
    const reduced = reducedMotion.matches;
    // Onboard bus marker fusion (#128): under a followed active ride with a fresh device fix, the
    // closest bus of that line and variant moves forward with the rider when its backend fix lags.
    let onboard: Onboard | null = null;
    const fr = app.myFix ? activeFollowRide(app.tripFollow) : null;
    if (fr && app.myFix) {
      const live = app.live[fr.line];
      const key = `${fr.line}|${fr.variantId}|${fr.fromIdx}|${fr.toIdx}|${app.tripFollow?.itKey}:${app.tripFollow?.active}`;
      if (!onboardCache || onboardCache.fix !== app.myFix || onboardCache.key !== key || onboardCache.live !== live || onboardCache.route !== fr.route) {
        let val: Onboard | null = null;
        const prog = app.riderProgress(fr.line, fr.variantId, app.myFix, fr.fromIdx, fr.toIdx);
        if (prog) {
          const riderAlongM = prog.alongM - fr.startM;
          const liveMap = new Map((live?.vehicles ?? []).map(v => [v.id, v]));
          let bestKey = "", bestGap = Infinity;
          for (const e of fleet.entries.values()) {
            if (e.line !== fr.line) continue;
            // A live vehicle can name a temporary pattern id; the static variant is its route_code.
            const routeCode = liveMap.get(e.id)?.route_code;
            if (e.variant !== fr.variantId && routeCode !== fr.variantId) continue;
            const base = project(fr.route, fr.cum, e.pos);
            if (base.off > 120) continue;
            const gap = Math.abs(base.s - riderAlongM);
            if (gap < bestGap) { bestGap = gap; bestKey = e.key; }
          }
          if (bestKey) val = { key: bestKey, route: fr.route, routeCum: fr.cum, riderAlongM, offRouteM: prog.offRouteM };
        }
        onboardCache = { fix: app.myFix, key, live, route: fr.route, val };
      }
      onboard = onboardCache.val;
    }
    let cull: ((p: LngLat) => boolean) | null = null;
    if (z >= 12) {
      const b = m.getBounds(), w = b.getEast() - b.getWest(), h = b.getNorth() - b.getSouth();
      const W = b.getWest() - w * 0.2, E = b.getEast() + w * 0.2, S = b.getSouth() - h * 0.2, N = b.getNorth() + h * 0.2;
      cull = p => p[0] < W || p[0] > E || p[1] < S || p[1] > N;
    }
    let fixing = false;
    turners.busy = false;
    const turnNow = t / 1000;
    const features: GeoJSON.Feature<GeoJSON.Point>[] = [];
    const trails: GeoJSON.Feature<GeoJSON.LineString>[] = [];
    let citySig = "", trailSig = "";
    const s = app.selection, selKey = s?.kind === "vehicle" ? `${s.line}/${s.id}` : null, only = app.only;
    const hideOthers = !!s && app.others === "hide";
    const still = !app.motion;
    if (!still) fleet.spacing(now);
    for (const e of fleet.entries.values()) {
      const dom = owned.has(e.line);
      const keepSel = e.key === selKey || (!!s && s.kind === "route" && e.line === s.line);
      if (!dom && hideOthers && !keepSel) continue;
      const shown = e.key === selKey || (!isGonePos(now - e.at) && passes(only, e.cls, now - e.at));
      if (!shown && !dom) continue;
      const moved = still && !reduced && e.moved && now - e.moved.at < STILL_TRAIL_S ? e.moved : null;
      const hasTrail = still ? !!moved : e.mover.fixing;
      const cityWork = dom ? null : cityVehicleWork(app.cityOn, mapDue, hasTrail);
      if (cityWork && (!cityWork.step || (cull && !hasTrail && (still
        ? cull(e.pos)
        : cull(e.mover.pos) && cull(e.mover.targetPos(now) ?? e.mover.pos))))) continue;
      let pos: LngLat, trail: { geom: LngLat[]; alpha: number } | null, alpha = 1;
      if (still) {
        pos = e.pos;
        trail = moved && { geom: [moved.from, e.pos], alpha: 1 - (now - moved.at) / STILL_TRAIL_S };
      } else {
        e.mover.reduced = reduced;
        const r = e.mover.step(now);
        pos = r.pos;
        trail = r.trail;
        alpha = r.alpha;   // under 1 while it fades over to a place it cannot drive to (motion.ts)
        if (e.mover.fixing) fixing = true;
      }
      if (onboard && e.key === onboard.key) {
        const raw = pos;
        pos = fuseOnboardBusPosition({
          backendPosition: raw, route: onboard.route, routeCum: onboard.routeCum, riderAlongM: onboard.riderAlongM,
          backendAgeS: Math.max(0, now - e.at), riderOffRouteM: onboard.offRouteM,
        });
        const shown = doms.get(e.key);
        if (!shown || shown.lon !== pos[0] || shown.lat !== pos[1]) fixing = true;
      }
      if (moved) fixing = true;
      // A trail is drawn like its vehicle: not for one filtered out, hidden or dimmed by a selection.
      const o = dom || !s || app.others === "normal" || e.key === selKey || (s.kind === "route" && e.line === s.line) ? 1 : app.others === "dim" ? 0.22 : 0;
      if (trail && shown && o && trail.geom.length > 1) {
        const alphaOut = trail.alpha * o;
        trails.push({ type: "Feature", geometry: { type: "LineString", coordinates: trail.geom }, properties: { alpha: alphaOut, dom } });
        trailSig += `${e.key}|${trail.geom.map(p => `${p[0].toFixed(6)},${p[1].toFixed(6)}`).join(";")}|${alphaOut.toFixed(2)}|${dom ? 1 : 0}\n`;
      }
      if (dom) {
        const d = drawDom(e, pos, still, now, turnNow);
        d.wrap.classList.toggle("filtered", !shown);
        const fade = alpha < 1 ? String(Math.round(alpha * 100) / 100) : "";
        if (d.el.style.opacity !== fade) d.el.style.opacity = fade;
      }
      else if (cityWork!.geojson) {
        // The city pointer layer only shows from zoom 13: no need to turn headings it does not draw.
        const h = z >= 13 ? turners.toward(e.key, headingOf(e, still, now), turnNow) : null;
        const stale = isStalePos(now - e.at);
        const fade = alpha < 1 ? Math.round(alpha * 100) / 100 : 1;
        features.push({ type: "Feature", geometry: { type: "Point", coordinates: pos },
          properties: { line: e.line, id: e.id, cls: e.cls, mode: app.lineInfo.get(e.line)?.kind ?? "bus", stale, ...(h != null && { h }), ...(fade < 1 && { fade }) } });
        citySig += `${e.key}|${pos[0].toFixed(6)},${pos[1].toFixed(6)}|${e.cls}|${stale ? 1 : 0}|${h == null ? "" : h.toFixed(1)}|${fade}\n`;
      }
    }
    for (const [k, d] of doms) {
      const e = fleet.entries.get(k);
      if (!e || !owned.has(e.line)) { d.marker.remove(); doms.delete(k); }
    }
    if (app.cityOn) {
      if (mapDue) {
        if (citySig !== lastCitySig) {
          (m.getSource("city") as GeoJSONSource).setData({ type: "FeatureCollection", features });
          lastCitySig = citySig;
        }
        cityWasEmpty = !features.length;
        nextCityAt = t + mapDelay;
      }
    } else {
      lastCitySig = "";
      nextCityAt = 0;
      if (!cityWasEmpty) {
        (m.getSource("city") as GeoJSONSource).setData(EMPTY);
        cityWasEmpty = true;
      }
    }
    // The trains go out with the city, so the map repaints once for both.
    const noTrains = !app.stasyTrains.length && !app.suburbanTrains.length;
    if ((!noTrains || !trainsWereEmpty) && (t >= nextTrainsAt || noTrains)) {
      drawTrains();
      nextTrainsAt = app.cityOn && nextCityAt > t ? nextCityAt : t + mapDelay;
      trainsWereEmpty = noTrains;
    }
    if (trailSig !== lastTrailSig) {
      (m.getSource("trails") as GeoJSONSource).setData({ type: "FeatureCollection", features: trails });
      lastTrailSig = trailSig;
    }
    trailsWereEmpty = !trails.length;
    if (me) {
      me.mover.reduced = reduced;
      const r = me.mover.step(Date.now() / 1000);
      me.marker.setLngLat(r.pos);
      if (me.mover.fixing) fixing = true;
      if (follow && !m.isMoving()) m.setCenter(r.pos, { follow: true });   // not during the fly-to or a gesture
    }
    // Corrections and trails: 20 fps close up; zoomed out, where they are a few pixels and every frame
    // steps the whole city, 4 fps. Turning headings only asks for a modest cadence: hundreds of vehicles
    // turning somewhere in the city must not hold the whole map at 30 fps.
    // With motion off nothing steps: between fixes (a new one leaves a trail, fast again) once a second is enough.
    if (fleet.entries.size + 200 < turners.size) turners.keep([...fleet.entries.keys(), ...turnersTrain]);
    const idle = still ? 1000 : Math.min(1000, Math.max(16, (0.5 * mpp / 20) * 1000));
    const turnCap = z >= 13 ? 150 : 400;
    const delay = fixing ? Math.min(idle, z >= 13 ? 50 : 250)
      : turners.busy ? Math.min(idle, turnCap) : idle;
    nextDue = t + delay;
    scheduleNext(delay);
  }

  // Heading: along the route while moving on it, else from the bearing or the last fixes; none
  // for a vehicle that stands and did not move over its last two fixes.
  function headingOf(e: FleetEntry, still: boolean, now: number): number | null {
    const held = !still && e.mover.cap != null && e.mover.s >= e.mover.cap - 0.5;   // behind another on its line
    const moving = !still && !held && e.mover.plan && e.mover.plan.geom.length > 1
      && e.mover.plan.target(now + 1) > e.mover.s + 0.5;
    if (moving) return e.mover.heading();
    if (held || e.standing >= 2) return null;
    if (e.headingCache && e.headingCache.at === e.at) return e.headingCache.val;
    const val = vehicleHeading({ lon: e.pos[0], lat: e.pos[1], bearing: e.bearing }, e.route?.route.shape, e.prev);
    e.headingCache = { at: e.at, val };
    return val;
  }

  function drawDom(e: FleetEntry, pos: LngLat, still: boolean, now: number, turnNow: number): Dom {
    let d = doms.get(e.key);
    if (!d) d = makeDom(e, pos);
    if (d.lon !== pos[0] || d.lat !== pos[1]) {
      d.lon = pos[0]; d.lat = pos[1];
      d.marker.setLngLat(pos);
    }
    const cls = liveQ ? levelClass(qLevels.get(e.key)) : e.cls;
    d.el.classList.toggle("ring", liveQ);
    if (!d.el.classList.contains(cls)) {
      d.el.classList.remove(...DELAY_CLASSES);
      d.el.classList.add(cls);
    }
    d.el.classList.toggle("faded", fadedKeys.has(e.key));
    setHeading(d, turners.toward(e.key, headingOf(e, still, now), turnNow));
    return d;
  }

  function makeDom(e: FleetEntry, pos: LngLat): Dom {
    const el = document.createElement("button");
    el.type = "button";
    el.className = "bus";
    el.onclick = ev => {
      if (app.stopFix || app.addressPin) return;   // the map dispatcher puts the pin under the finger
      ev.stopPropagation();
      openMapCard(busVehicleCard(e.line, e.id));
    };
    // The same shape as a city vehicle (its mode's pictogram, the delay a dot on its shoulder), in the line's colour,
    // its line under it. In Athens and Thessaloniki the live level is a ring round it instead of the dot (app.css).
    const glyph = document.createElement("i");
    glyph.className = app.lineInfo.get(e.line)?.kind === "trolley" ? "glyph trolley" : "glyph";
    const num = document.createElement("span");
    num.className = "num";
    num.textContent = e.line;
    const dir = document.createElement("i");
    dir.className = "dir";
    const age = document.createElement("span");
    age.className = "age";
    el.append(glyph, num, dir);
    el.setAttribute("aria-label", `Γραμμή ${e.line}, όχημα ${e.id}`);
    // The marker element only positions; the visible pill is the child. The age label is beside the
    // pill, not in it: a stale pill is faint, its age stays readable.
    const wrap = document.createElement("div");
    wrap.className = "vm";
    wrap.append(el, age);
    wrap.inert = !!untrack(() => app.mapPick);
    const marker = new Marker({ element: wrap, anchor: "center", subpixelPositioning: true }).setLngLat(pos).addTo(map!);
    paint(el, e.line);
    // Avoid synchronous layout reflow (el.offsetWidth) inside marker creation loops; .bus has fixed 30px width.
    const d: Dom = { marker, wrap, el, dir, age, width: 30, heading: null, lon: pos[0], lat: pos[1] };
    doms.set(e.key, d);
    const s = app.selection;
    if (s?.kind === "vehicle" && s.line === e.line && s.id === e.id) { el.classList.add("selected"); wrap.classList.add("sel"); }
    updateAge(d, e, app.serverNow / 1000);
    return d;
  }

  // A detail line's vehicle wears the line's colour; its delay is the dot (app.css).
  function paint(el: HTMLElement, line: string) {
    const c = app.lineColor(line);
    el.style.setProperty("--c", c.bg);
    el.style.setProperty("--t", c.fg);
  }

  function updateAge(d: Dom, e: FleetEntry, now: number) {
    const age = now - e.at, label = ageLabel(age);
    if (d.age.textContent !== label) d.age.textContent = label;
    const stale = isStalePos(age);
    d.el.classList.toggle("stale", stale);
    d.wrap.classList.toggle("stale", stale);
  }

  const BASE_LOAD_MS = 6000;

  function setup(node: HTMLDivElement) {
    // The creation error does not bubble. Capture it even while MapLibre is creating the canvas.
    const onNoWebGL = () => { noWebGL = true; };
    node.addEventListener("webglcontextcreationerror", onNoWebGL, true);
    let m: MlMap;
    try {
      m = new MlMap({
        container: node,
        style: styleUrl(provider, styleDark),
        center: CITIES[untrack(() => app.cityId)].center,   // untracked: a city change moves this map, it does not rebuild it
        zoom: CITIES[untrack(() => app.cityId)].zoom,
        attributionControl: { compact: true },
        // Greek names for the map's own controls (a screen reader read them in English).
        locale: { "Map.Title": "Χάρτης", "NavigationControl.ZoomIn": "Μεγέθυνση", "NavigationControl.ZoomOut": "Σμίκρυνση",
          "AttributionControl.ToggleAttribution": "Πηγές του χάρτη" },
        dragRotate: false,
        pitchWithRotate: false,
        // A phone at 3× draws over twice the pixels of 2× for no visible gain, and holds the buffers.
        ...(devicePixelRatio > 2 && { pixelRatio: 2 }),
      });
    } catch {
      node.removeEventListener("webglcontextcreationerror", onNoWebGL, true);
      noWebGL = true;   // GPUInitializationError: no WebGL2
      return;
    }
    // The base map's tiles do not load (basemap.ts baseWatch: an outage, or a filter list that blocks the host): the
    // map moves to the fallback host, once. Our layers stay, on top of the new base map (restyle).
    const watch = baseGuard();
    let timer: ReturnType<typeof setTimeout>;
    function unavailable() {
      clearTimeout(timer);
      if (noWebGL) return;
      if (provider === "openfreemap" && navigator.onLine) {
        provider = "versatiles";
        restyle(m, untrack(() => dark));
      } else {
        baseFailure = true;
      }
    }
    guardReset = () => {
      watch.reset();
      clearTimeout(timer);
      timer = setTimeout(unavailable, BASE_LOAD_MS);
    };
    guardReset();
    // Our layers only need the style. Waiting for map load would block the stop pin on one slow tile.
    m.on("style.load", () => {
      if (styleDark && provider === "openfreemap") lightenDark(m);
      watch.styleLoaded(Object.keys(m.getStyle().sources));   // before adding our own
      addAll(m);
      wakeFrame();
    });
    // MapLibre fires load even for empty or errored tiles. Only a street tile confirms recovery.
    m.on("sourcedata", e => {
      if (watch.loaded(e)) {
        clearTimeout(timer);
        baseFailure = false;
      }
    });
    m.on("error", e => {
      if (watch.failed(e as { sourceId?: string })) unavailable();
      else console.error(e.error);   // a listener stops MapLibre's own log
    });
    m.touchZoomRotate.disableRotation();
    m.addControl(new NavigationControl({ showCompass: false }), "top-right");
    m.addControl({ onAdd: () => locateCtl, onRemove: () => locateCtl.remove() }, "top-right");
    // MapLibre shows the credits open until the first drag: on a phone they cover the map. They fold after a few
    // seconds instead, to a © mark (app.css); a tap on the © opens them again (#34: they must be seen first).
    // A tap on the © before then is the user's choice: the timer stops.
    m.once("load", () => {
      const t = setTimeout(() =>
        node.querySelector(".maplibregl-ctrl-attrib.maplibregl-compact-show")?.classList.remove("maplibregl-compact-show"), CREDITS_MS);
      node.querySelector(".maplibregl-ctrl-attrib-button")?.addEventListener("click", () => clearTimeout(t), { once: true });
    });
    const EMPTY_TAP_DELAY_MS = 300;
    let pendingPinTimer: ReturnType<typeof setTimeout> | undefined;
    let lastDblClickAt = -Infinity;
    let lastMultiTouchAt = -Infinity;
    const cancelPendingPin = () => {
      if (pendingPinTimer !== undefined) {
        clearTimeout(pendingPinTimer);
        pendingPinTimer = undefined;
      }
    };
    const onTouchStart = (ev: TouchEvent) => {
      cancelPendingPin();
      if (ev.touches.length > 1) lastMultiTouchAt = performance.now();
    };
    node.addEventListener("touchstart", onTouchStart, { passive: true, capture: true });
    m.on("dblclick", () => {
      lastDblClickAt = performance.now();
      cancelPendingPin();
    });
    m.on("dragstart", () => { cancelPendingPin(); follow = false; app.setTripFollowCamera(false); });   // only user gestures fire it
    // Without a pointer: the arrows move the map and Enter or Space takes its centre.
    m.getCanvas().addEventListener("keydown", e => {
      if ((e.key !== "Enter" && e.key !== " ") || !app.mapPick) return;
      e.preventDefault();
      const c = m.getCenter();
      app.pickOnMap([c.lat, c.lng]);
    });
    // The city layer loads the tiles of the view: at first, and 300 ms after the map stops moving (never during a move).
    const reportView = () => {
      if (m.getZoom() >= STOPS_ZOOM - 0.5 && !app.stopIx) loadStops();
      const b = m.getBounds();
      app.setCityView({ north: b.getNorth(), south: b.getSouth(), east: b.getEast(), west: b.getWest() }, m.getZoom());
    };
    const reportSoon = debounce(reportView, VIEW_SETTLE_MS);
    m.on("load", reportView);
    // Follow mode moves the map every frame: it never rests, so its view is reported on a clock instead.
    const reportFollow = throttle(reportView, FOLLOW_VIEW_MS);
    const ticked = (e: object) => "follow" in e;
    m.on("movestart", e => {
      if (ticked(e)) return;
      reportSoon.cancel(); reportFollow.cancel(); app.setCityMoving();
    });
    m.on("moveend", e => { drawStops(); if (ticked(e)) reportFollow(); else reportSoon(); });

    const popup = new Popup({ closeButton: false, offset: 10, maxWidth: "240px" });
    mapAlive = true;
    wakeFrame();
    const onVisible = () => {
      locator.visibilityChanged();
      if (document.hidden) {
        if (raf) { cancelAnimationFrame(raf); raf = 0; }
        if (frameTimer !== undefined) { clearTimeout(frameTimer); frameTimer = undefined; }
        return;
      }
      for (const e of fleet.entries.values()) e.mover.snap();
      me?.mover.snap();
      wakeFrame();
    };
    document.addEventListener("visibilitychange", onVisible);
    const onOnline = () => { const d = untrack(() => dark); if (loaded && d !== styleDark) restyle(m, d); };   // a theme chosen offline
    addEventListener("online", onOnline);
    let disposed = false, interacted = false;
    const interruptStartupFocus = (event: Event) => {
      if ((event.target as Element | null)?.closest?.("button.locate")) return;
      interacted = true;
      if (!automaticFollow) return;
      automaticFollow = follow = flyOnFix = cityOnFix = false;
      m.stop();
    };
    document.addEventListener("pointerdown", interruptStartupFocus, true);
    document.addEventListener("keydown", interruptStartupFocus, true);
    document.addEventListener("wheel", interruptStartupFocus, { capture: true, passive: true });

    const perm: Promise<Perm> = Promise.resolve()
      .then(() => navigator.permissions?.query({ name: "geolocation" }))
      .then(r => r?.state ?? "unknown", () => "unknown");
    void perm.then(p => {
      if (disposed || locationChosen) return;
      if (app.simple || app.skipStartup) return;
      if (interacted) {
        if (p === "granted") locator.start();
        return;
      }
      const favs = app.favs.stops.length + app.favs.lines.length > 0;
      const what = onOpen({ linked: app.linked, perm: p, picked: app.cityPicked, favs });
      if (what === "favs") app.favsOpen = true;
      if (what === "load") locateMe(true);
      else if (what === "button") app.showNear();
      else if (p === "granted") {
        try {
          if (localStorage.getItem("locOn") === "true") locator.start();
        } catch { /* private mode */ }
      }
    });
    // One dispatcher: DOM marker (its own handler) → train right under the finger → station right under the finger (drawn over the city
    // vehicles, under a picked line's stops) → city vehicle → stop → station near the finger → route → municipal route or
    // stop → speed segment → empty map.
    m.on("click", e => {
      cancelPendingPin();
      if (!loaded) return;   // the style is being replaced: our layers are not there to hit
      if (app.tripFollow != null) {
        // While following, only a vehicle opens its card; an empty tap leaves the trip as it is.
        if ((e.originalEvent.target as Element | null)?.closest?.(".bus")) return;
        let train = nearestTrain(m, e.point, 4);
        const city = train ? null : nearestCity(m, e.point);
        if (!train && !city) train = nearestTrain(m, e.point, 12);
        if (train) openTrain(train);
        else if (city) openMapCard(busVehicleCard(String(city.properties.line), String(city.properties.id)));
        return;
      }
      // «Διάλεξε στον χάρτη»: the tap is a trip end, whatever is under it.
      if (app.mapPick) return app.pickOnMap([e.lngLat.lat, e.lngLat.lng]);
      // «Λάθος θέση;»: a tap puts the blue pin there (a tap on the pin itself does nothing); nothing else opens.
      if (app.stopFix) {
        if (!(e.originalEvent.target as Element | null)?.closest?.(".fix-pin")) {
          fixPin.setLngLat(e.lngLat);
          app.stopFixAt = [e.lngLat.lat, e.lngLat.lng];
        }
        return;
      }
      // Address confirmation: a tap places the blue pin there; nothing else opens.
      if (app.addressPin) {
        if (!(e.originalEvent.target as Element | null)?.closest?.(".address-pin")) {
          addrPin.setLngLat(e.lngLat);
          app.moveAddressPin([e.lngLat.lat, e.lngLat.lng]);
        }
        return;
      }
      if ((e.originalEvent.target as Element | null)?.closest?.(".bus")) return;
      // A planned trip's leg: highlight its step in the planner, never move the camera.
      const planLeg = app.tripPlan && app.tripFollow == null && layerShown(m, "trip-plan-hit")
        ? m.queryRenderedFeatures(e.point, { layers: ["trip-plan-hit"] }).find(f => f.properties.step != null) : null;
      if (planLeg) {
        popup.remove();
        app.setTripPreviewLeg(Number(planLeg.properties.step));
        return;
      }
      const onTrain = nearestTrain(m, e.point, 4);
      if (onTrain) {
        popup.remove();
        return openTrain(onTrain);
      }
      const stopsShown = layerShown(m, "stops");
      const onStation = nearestStation(m, e.point, 3);
      if (onStation && !(stopsShown && m.queryRenderedFeatures(e.point, { layers: ["stops"] }).length)) {   // a line's stop is drawn over it
        popup.remove();
        return openStation(onStation);
      }
      const city = nearestCity(m, e.point);
      if (city) {
        popup.remove();
        openMapCard(busVehicleCard(String(city.properties.line), String(city.properties.id)));
        return;
      }
      const stop = stopsShown ? m.queryRenderedFeatures(e.point, { layers: ["stops"] })[0] : undefined;
      if (stop) {
        // Its card at once: it shows from the stop's board until the stop index loads (AppState.show, which also
        // drops a late index answer once another card is on top).
        popup.remove();
        openMapCard(busStopCard(String(stop.properties.id), String(stop.properties.name)));
        return;
      }
      const bus = nearestBusStop(m, e.point);
      if (bus) {
        popup.remove();
        const i = Number(bus.properties.i), s = app.stopIx?.s[i];
        if (s?.[3]) return openMapCard(busStopCard(s[3], s[0]));
        return;
      }
      const station = nearestStation(m, e.point);
      if (station) {
        popup.remove();
        openStation(station);
        return;
      }
      const train = onTrain ? null : nearestTrain(m, e.point, 12);
      if (train) {
        popup.remove();
        return openTrain(train);
      }
      const halo = layerShown(m, "route-halo")
        ? m.queryRenderedFeatures([[e.point.x - 6, e.point.y - 6], [e.point.x + 6, e.point.y + 6]], { layers: ["route-halo"] })[0] : undefined;
      if (halo) {
        const p = halo.properties, el = document.createElement("div");
        el.className = "segpop q";
        const lv = p.level === "much_worse" ? "much_worse" : "worse";
        // «Καλλιθέα → Φιξ · πιο αργά από συνήθως: 14 km/h (συνήθως 19)»: the stops bold, the level's words in its colour.
        const t = segmentText({ level: lv, from: titleCase(String(p.from)), to: titleCase(String(p.to)), speed: Number(p.speed),
          usual: p.usual == null ? null : Number(p.usual) });
        const dot = t.indexOf(" · "), colon = t.indexOf(":", dot);
        el.append(Object.assign(document.createElement("b"), { textContent: t.slice(0, dot) }), " · ",
          Object.assign(document.createElement("span"), { className: `lvt-${lv}`, textContent: t.slice(dot + 3, colon) }), t.slice(colon));
        popup.setLngLat(e.lngLat).setDOMContent(el).addTo(m);
        return;
      }
      const route = layerShown(m, "routes-hit") ? m.queryRenderedFeatures(e.point, { layers: ["routes-hit"] })[0] : undefined;
      if (route) return openMapCard(routeCard(String(route.properties.line), String(route.properties.variant)));
      if (app.municipalOn && (layerShown(m, "municipal-stop") || layerShown(m, "municipal-hit"))) {
        const near = (r: number) => m.queryRenderedFeatures([[e.point.x - r, e.point.y - r], [e.point.x + r, e.point.y + r]],
          { layers: ["municipal-stop", "municipal-hit"] });
        const hits = near(10), muni = hits.find(f => f.properties.kind === "stop") ?? hits[0];
        // A stop or a line opens its card, as the bus stops and lines do (MuniStopCard, MuniLineCard).
        const c = muni?.properties.kind === "stop"
          ? { kind: "stop" as const, id: `muni:${String(muni.properties.sid).replace(/^osm:/, "")}`, title: String(muni.properties.name) }
          : muni ? muniCardOf(String(muni.properties.rid)) : null;
        if (c) { popup.remove(); return openMapCard(c); }
      }
      const box: [[number, number], [number, number]] = [[e.point.x - 8, e.point.y - 8], [e.point.x + 8, e.point.y + 8]];
      const seg = app.speedOn && layerShown(m, "speed") ? m.queryRenderedFeatures(box, { layers: ["speed"] })[0] : undefined;
      if (seg) {
        const p = seg.properties;
        const kmh = (v: unknown) => (v == null ? "–" : `${Math.round(Number(v))}`);
        popup.setLngLat(e.lngLat).setDOMContent(segInfo(p, kmh)).addTo(m);
        return;
      }
      const ev = e.originalEvent as PointerEvent;
      const now = performance.now();
      if (ev?.detail >= 2 || now - lastDblClickAt < 350 || now - lastMultiTouchAt < 350) return;
      const at: [number, number] = [e.lngLat.lat, e.lngLat.lng];
      const runEmpty = () => {
        if (disposed || app.stopFix || app.addressPin || Boolean(app.finder)) return;
        if (emptyMapAction(app.stack.length, !!document.querySelector(".popwrap.planner")) === "close") {
          app.closeCards();
          if (app.plannerOpen) app.closePlanner();
        }
        else app.pinNearby(at);
      };
      pendingPinTimer = setTimeout(() => {
        pendingPinTimer = undefined;
        runEmpty();
      }, EMPTY_TAP_DELAY_MS);
    });
    for (const layer of ["route-halo", "routes-hit", "stops", "city-dot", "metro-station", "suburban-station", "speed", "train-dot", "municipal-hit", "municipal-stop"]) {
      m.on("mouseenter", layer, () => (m.getCanvas().style.cursor = "pointer"));
      m.on("mouseleave", layer, () => (m.getCanvas().style.cursor = ""));
    }
    // Hovering a leg of the planned trip previews its step; leaving clears it, with no camera move.
    let hoverPlanLeg: number | null = null;
    let lastMoveAt = -Infinity;
    const clearHoverPlanLeg = () => {
      if (hoverPlanLeg == null) return;
      const k = hoverPlanLeg;
      hoverPlanLeg = null;
      if (app.tripPlan && app.tripPreviewLeg === k) app.setTripPreviewLeg(null);
    };
    m.on("mousemove", e => {
      if (!loaded || app.tripFollow != null || !app.tripPlan || (e.originalEvent as MouseEvent).buttons) { clearHoverPlanLeg(); return; }
      const now = performance.now();
      if (now - lastMoveAt < 50) return;
      lastMoveAt = now;
      const hit = m.queryRenderedFeatures(e.point, { layers: ["trip-plan-hit"] }).find(f => f.properties.step != null);
      const k = hit ? Number(hit.properties.step) : null;
      if (k === hoverPlanLeg) return;
      const had = hoverPlanLeg;
      hoverPlanLeg = k;
      if (had != null && app.tripPreviewLeg === had) app.setTripPreviewLeg(null);
      if (k != null) {
        app.setTripPreviewLeg(k);
        m.getCanvas().style.cursor = "pointer";
      } else if (m.getCanvas().style.cursor === "pointer") m.getCanvas().style.cursor = "";
    });
    m.on("mouseout", clearHoverPlanLeg);

    map = m;
    app.fit = fitTo;
    // «Χρήση της θέσης μου» (NearbyPanel): a tap, so the user's city wins over a ?city= in the URL.
    app.locate = locateClick;
    app.showCity = c => {
      follow = false;
      m.flyTo({ center: CITIES[c].center, zoom: CITIES[c].zoom, duration: reducedMotion.matches ? 0 : 1200 });
    };
    // The view's padding with the bottom sheet on a phone. A card that is still loading (opened from the
    // search) is not in the page yet: assume the sheet's usual half screen.
    const followReserve = () => {
      const card = document.querySelector(".follow-card")?.getBoundingClientRect();
      return card ? Math.max(0, innerHeight - card.top + 16) : 300;   // fallback before the overlay chunk mounts
    };
    const sheetPad = () => {
      const pp = padding(), card = document.querySelector("section.card")?.getBoundingClientRect();
      const pad = typeof pp === "number" ? { top: pp, bottom: pp, left: pp, right: pp } : { ...pp };
      if (app.tripFollow) pad.bottom = Math.max(pad.bottom, followReserve());
      else if (innerWidth < 720) {
        if (card) pad.bottom = Math.max(pad.bottom, innerHeight - card.top + 16);
        // A card opened from the search is not in the page yet: assume the sheet's usual half screen.
        else if (app.stack.length || app.selectedPlace || app.nearShown) pad.bottom = Math.max(pad.bottom, innerHeight * 0.45);
      }
      return pad;
    };
    padNow = sheetPad;
    // Into view, closer when far out; not when it is already well inside the view.
    app.flyTo = at => {
      const pad = sheetPad();
      const p = m.project(at), c = m.getCanvas();
      const inside = p.x > pad.left && p.x < c.clientWidth - pad.right && p.y > pad.top && p.y < c.clientHeight - pad.bottom;
      if (inside && m.getZoom() >= 13) return;
      m.easeTo({ center: at, zoom: Math.max(m.getZoom(), 14), padding: pad, duration: reducedMotion.matches ? 0 : 600 });
    };
    focusOn = (at, min) => {
      follow = false;   // the tapped thing, not the user, is what to look at
      const pad = sheetPad();
      if (innerWidth < 720) pad.bottom = Math.max(pad.bottom, sheetReserve(innerHeight));   // a loading card grows
      if (app.nearShown && app.nearPin) {
        if (innerWidth < 720) {
          // The pinned list can grow after the camera moves. Leave its first half and the bar clear.
          pad.bottom = Math.min(innerHeight * 0.74, innerHeight - pad.top - 70);
        } else pad.left = Math.max(pad.left, 400);
      }
      const p = m.project(at), c = m.getCanvas();
      const inside = p.x > pad.left && p.x < c.clientWidth - pad.right && p.y > pad.top && p.y < c.clientHeight - pad.bottom;
      const zoom = focusZoom(m.getZoom(), inside, min);
      if (zoom != null) m.easeTo({ center: at, zoom, padding: pad, duration: reducedMotion.matches ? 0 : 600 });
    };
    // Frames a set of points (a line's stops), at most as close as a street.
    app.fitPoints = pts => {
      if (pts.length < 2) { if (pts.length) app.flyTo(pts[0]); return; }
      const b = pts.reduce((b, p) => b.extend(p), new LngLatBounds(pts[0], pts[0]));
      m.fitBounds(b, { padding: sheetPad(), maxZoom: 15, duration: reducedMotion.matches ? 0 : 600 });
    };
    if (import.meta.env.DEV) Object.assign(window, { __map: m, __fleet: fleet, __doms: doms });
    return () => {
      app.fit = () => {};
      app.locate = () => {};
      app.showCity = () => {};
      app.flyTo = () => {};
      app.fitPoints = () => {};
      focusOn = () => {};
      pin.remove();
      fixPin.remove();
      addrPin.remove();
      disposed = true;
      cancelPendingPin();
      node.removeEventListener("touchstart", onTouchStart, true);
      clearTimeout(timer);
      node.removeEventListener("webglcontextcreationerror", onNoWebGL, true);
      mapAlive = false;
      cancelAnimationFrame(raf);
      if (frameTimer !== undefined) clearTimeout(frameTimer);
      reportSoon.cancel();
      reportFollow.cancel();
      document.removeEventListener("visibilitychange", onVisible);
      document.removeEventListener("pointerdown", interruptStartupFocus, true);
      document.removeEventListener("keydown", interruptStartupFocus, true);
      document.removeEventListener("wheel", interruptStartupFocus, true);
      removeEventListener("online", onOnline);
      locator.stop();
      dropMe();
      for (const d of doms.values()) d.marker.remove();
      doms.clear();
      fleet.entries.clear();
      m.remove();
      map = undefined;
      loaded = false;
    };
  }

  // The popup for a speed segment; built from text nodes (stop names come from data).
  function segInfo(p: Record<string, unknown>, kmh: (v: unknown) => string) {
    const el = document.createElement("div");
    el.className = "segpop";
    const line = (text: string, tag = "div") => el.appendChild(Object.assign(document.createElement(tag), { textContent: text }));
    line(`${kmh(p.kmh)} km/h`, "b");
    line(`${p.from} → ${p.to}`);
    line(`Αιχμή καθημερινής ${kmh(p.peak)} · εκτός ${kmh(p.off)} km/h`);
    line(`${p.n} μετρήσεις · γραμμές ${p.lines}`);
    line("Με τον χρόνο στις στάσεις.");
    return el;
  }


  $effect(() => {
    if (!loaded) return;
    if (app.railTracks) app.loadSuburban(); // tracks also work with train vehicles switched off
    const data = app.suburban;
    (map!.getSource("suburban") as GeoJSONSource).setData(data ? suburbanFC(data, app.railStation) : EMPTY);
  });

  $effect(() => {
    const vis = app.railShown ? "visible" : "none";
    if (loaded) for (const id of ["train-sel", "train-edge", "train-dot", "train-hole", "train-heading", "train-age", "train-route", "train-route-2", "train-route-casing", "metro-station", "metro-station-glyph", "metro-label",
      "suburban-station", "suburban-label"]) map!.setLayoutProperty(id, "visibility", vis);
    // Tracks have their own opt-in. Stations, vehicles and selected routes keep their current visibility.
    if (loaded) for (const id of ["metro-line", "suburban-line"])
      map!.setLayoutProperty(id, "visibility", app.railTracks && !app.railAside && !app.tripFocus && !app.tripLineFocus ? "visible" : "none");
    if (loaded) {
      const stationVis = app.trainsOn ? "visible" : "none";
      for (const id of ["metro-station", "metro-station-glyph", "metro-label", "suburban-station", "suburban-label"])
        map!.setLayoutProperty(id, "visibility", stationVis);
      map!.setPaintProperty("metro-station", "circle-opacity", app.railAside ? 0.5 : 1);
      map!.setPaintProperty("metro-station-glyph", "icon-opacity", app.railAside ? 0.5 : 1);
      map!.setPaintProperty("metro-label", "text-opacity", app.railAside ? 0.5 : 1);
      map!.setPaintProperty("suburban-station", "circle-opacity", app.railAside ? 0.5 : 1);
      map!.setPaintProperty("suburban-label", "text-opacity", app.railAside ? 0.5 : 1);
      map!.getContainer().dataset.railLayer = layerShown(map!, "train-dot") ? "on" : "off";
    }
  });

  $effect(() => { const f = ageFilter(app.ageMode); if (loaded) map!.setFilter("train-age", f); });

  // Each metro/tram line's tracks as [lat, lon] shapes (rails.ts), and the Proastiakos trains snapped
  // onto their corridor, run on along it at their speed between fixes (server time: fixes carry it).
  const tracks = $derived(Object.fromEntries((app.metro?.lines ?? []).map(l =>
    [l.id, l.paths.map(p => p.map(([lon, lat]) => [lat, lon] as [number, number]))])) as Record<string, Track[]>);
  const glide = new RailGlide(2_000);
  // Each corridor's stations along it: a train runs on no farther than the next one.
  const corridorStops = $derived.by(() => {
    const d = app.suburban;
    if (!d) return {} as Record<string, number[]>;
    const at = new Map(d.stations.map(st => [st.id, [st.lon, st.lat] as [number, number]]));
    return Object.fromEntries(Object.entries(d.corridors).map(([id, c]) => [id, trackStops(c.path, c.stations.flatMap(x => { const q = at.get(x); return q ? [q] : []; }))]));
  });
  $effect(() => {
    const corridors = app.suburban?.corridors, stops = corridorStops, now = app.serverMs();
    for (const t of app.suburbanTrains)
      glide.update(t.train, corridors?.[t.corridor]?.path ?? null, [t.lon, t.lat], now,
        { kmh: t.speed_kmh, course: t.course, at: t.position_at * 1000 }, stops[t.corridor]);
    glide.keep(new Set(app.suburbanTrains.map(t => t.train)));
  });

  // The trains, stepped in the frame loop as the buses are, and at once on new data or a tap: the
  // metro's by their run's knots (else along their track by their two stops' times).
  function drawTrains() {
    const now = app.serverMs();
    const fc = trainsFC({ stasy: app.stasyTrains, suburban: app.suburbanTrains, corridors: app.suburban?.corridors ?? {},
      nowS: now / 1000, sel: app.train, tracks, motions: app.stasyMotion, glide: t => glide.at(t.train, now) });
    const tNow = performance.now() / 1000;
    const turn = (map?.getZoom() ?? 0) >= 13;
    turnersTrain.clear();
    for (const f of fc.features) {
      const pr = f.properties!, key = `train/${pr.id}`;
      turnersTrain.add(key);
      const h = turn ? turners.toward(key, (pr.h as number | undefined) ?? null, tNow) : (pr.h as number | undefined) ?? null;
      if (h != null) pr.h = h;
    }
    // icon-offset is in the image's pixels, times icon-size: TRACK_SHIFT of them land on the track's line-offset.
    for (const f of fc.features) {
      const [x, y] = f.properties!.side as number[];
      f.properties!.off = [x * TRACK_SHIFT, y * TRACK_SHIFT];
      f.properties!.goff = [(x * TRACK_SHIFT) / GLYPH_K, (y * TRACK_SHIFT) / GLYPH_K];
    }
    const sig = JSON.stringify(fc.features.map(f => [(f.geometry as GeoJSON.Point).coordinates, f.properties]));
    if (sig === lastTrainSig) return;
    lastTrainSig = sig;
    (map!.getSource("trains") as GeoJSONSource).setData(fc);
  }
  let trainsWereEmpty = true;
  // A tapped train, the corridors or the tracks: drawn at once. New positions wait for the frame loop's next
  // publish (they arrive every few seconds from three feeds; each would repaint the whole map).
  $effect(() => {
    void app.train; void app.suburban; void tracks;
    if (loaded) untrack(drawTrains);
  });
  $effect(() => {
    void app.stasyTrains; void app.suburbanTrains; void app.stasyMotion;
    if (loaded && trainsWereEmpty) { nextTrainsAt = 0; untrack(wakeFrame); }   // the first trains do not wait their turn
  });

  // The picked rail line, or the tapped train's: the metro line's track, or the suburban corridor.
  const trainRoute = $derived.by((): GeoJSON.FeatureCollection => {
    const t = app.train, l = app.railLine;
    if (!t && !l) return EMPTY;
    if ((l ?? t)!.kind === "metro") {
      const id = l?.id ?? app.stasyTrains.find(v => v.trip === t!.id)?.line;
      const line = app.metro?.lines.find(x => x.id === id);
      return line ? { type: "FeatureCollection", features: [{ type: "Feature", properties: { color: line.color },
        geometry: { type: "MultiLineString", coordinates: line.paths } }] } : EMPTY;
    }
    const c = app.suburban?.corridors[l?.id ?? app.suburbanTrains.find(v => v.train === t!.id)?.corridor ?? ""];
    return c ? { type: "FeatureCollection", features: [{ type: "Feature", properties: { color: c.color },
      geometry: { type: "LineString", coordinates: c.path.map(([lat, lon]) => [lon, lat]) } }] } : EMPTY;
  });

  $effect(() => {
    const fc = trainRoute;
    if (loaded) (map!.getSource("train-route") as GeoJSONSource).setData(fc);
  });


  $effect(() => {
    const want = app.speedOn, on = want && !app.tripFocus && !app.tripLineFocus;
    if (on && !speedData) loadSpeed().then(d => (speedData = d), () => {
      app.notify("Δεν φόρτωσαν οι ταχύτητες. Δοκίμασε ξανά.");
      app.setSpeedOn(false);
    });
    if (loaded) map!.setLayoutProperty("speed", "visibility", on ? "visible" : "none");
  });

  $effect(() => {
    const vis = app.municipalOn && !app.tripFocus && !app.tripLineFocus ? "visible" : "none";
    if (loaded) for (const id of MUNI_LAYERS) map!.setLayoutProperty(id, "visibility", vis);
  });
  // Studying a route: the trip path and its stops/ends read first. The other route lines, highlights, trails and
  // municipal focus step aside; live buses, trains, stations and ready stops stay so the city is still readable.
  const TRIP_FOCUS_HIDDEN = ["routes", "routes-hit", "route-halo", "route-arrows",
    "highlight", "highlight-casing", "highlight-arrows", "trails-city", "trails-line", "muni-focus-casing", "muni-focus-line", "muni-focus-bus"];
  $effect(() => {
    const focus = app.tripFocus;
    if (!loaded) return;
    for (const id of TRIP_FOCUS_HIDDEN)
      if (map!.getLayer(id)) map!.setLayoutProperty(id, "visibility", focus ? "none" : "visible");
  });
  // Entering/leaving a studied route changes the background cadence: publish the city and trains right away.
  $effect(() => {
    if (!loaded) return;
    void (app.tripFocus || app.tripLineFocus);
    untrack(() => { nextCityAt = 0; wakeFrame(); });
  });

  $effect(() => {
    const d = app.municipal;
    if (!loaded) return;
    if (!d) { (map!.getSource("municipal") as GeoJSONSource).setData(EMPTY); return; }
    if (!municipalFCFn) {
      if (!municipalFCLoading) {
        municipalFCLoading = true;
        void import("../municipal").then(m => { municipalFCFn = m.municipalFC; }, () => {}).finally(() => { municipalFCLoading = false; });
      }
      return;
    }
    (map!.getSource("municipal") as GeoJSONSource).setData(municipalFCFn(d));
  });

  $effect(() => {
    const focus = app.muniFocus;
    if (!loaded) return;
    if (focus && !stitchFn) {
      if (!stitchLoading) {
        stitchLoading = true;
        void import("../muniLine").then(m => { stitchFn = m.stitch; }, () => {}).finally(() => { stitchLoading = false; });
      }
      return;
    }
    (map!.getSource("muni-focus") as GeoJSONSource).setData(muniFocusFC());
    map!.setPaintProperty("municipal-line", "line-opacity", focus ? 0.2 : 0.75);
  });

  $effect(() => {
    const d = speedData;
    if (loaded && d) (map!.getSource("speed") as GeoJSONSource).setData(d);
  });

  $effect(() => {
    const mode = speedMode;
    if (loaded) map!.setPaintProperty("speed", "line-color", ["interpolate", ["linear"], ["get", mode], ...SPEED_STOPS.flat()] as ExpressionSpecification);
  });

  $effect(() => {
    const o = speedOpacity();
    if (loaded) map!.setPaintProperty("speed", "line-opacity", o);
  });

  $effect(() => {
    const m = map, d = dark;
    if (m && loaded && d !== styleDark) restyle(m, d);
  });

  $effect(() => {
    if (loaded) (map!.getSource("routes") as GeoJSONSource).setData(routesFC(drawn));
  });

  $effect(() => {
    if (loaded) (map!.getSource("halos") as GeoJSONSource).setData(liveQ ? haloFC(drawn, qSegs) : EMPTY);
  });

  // A line whose refresh fails keeps its last levels for up to HELD_MAX_MS (held.ts), not an empty ring. Kept
  // across the effect below, which restarts whenever the set of detailed lines changes.
  const parseQ = (b: unknown) => {
    const o = b as { vehicles?: { id: string; quality?: VehicleQuality | null }[]; segments?: Segment[] } | null;
    return o && Array.isArray(o.vehicles) ? { vehicles: o.vehicles, segments: Array.isArray(o.segments) ? o.segments : null } : null;
  };
  const heldQ = new Map<string, Held<NonNullable<ReturnType<typeof parseQ>>>>();
  // The detailed lines' live levels, every 20 s while the page is shown (Athens, Thessaloniki).
  $effect(() => {
    const lines = app.detailLines;
    if (!liveQ || !lines.length) { qLevels = new Map(); qSegs = new Map(); return; }
    let live = true, timer: ReturnType<typeof setTimeout> | undefined;
    for (const l of heldQ.keys()) if (!lines.includes(l)) heldQ.delete(l);   // a line taken off the map
    const load = async () => {
      if (document.visibilityState !== "hidden") {
        const got = await Promise.all(lines.map(l => fetchV2LineVehicles(busId(l)).then(r => ({ l, r }))));
        if (!live) return;
        const levels = new Map<string, QualityLevel>(), segs = new Map<string, Segment[]>();
        for (const { l, r } of got) {
          const h = refreshHeld(heldQ.get(l) ?? null, r, parseQ, r.at ?? Date.now());
          if (h) heldQ.set(l, h); else heldQ.delete(l);
          if (!h) continue;
          for (const [k, v] of levelsByKey(l, h.value.vehicles)) levels.set(k, v);
          if (h.value.segments) segs.set(l, h.value.segments);
        }
        qLevels = levels;
        qSegs = segs;
        nextDue = 0;
      }
      if (live) timer = setTimeout(load, 20_000);
    };
    void load();
    return () => { live = false; clearTimeout(timer); };
  });

  $effect(() => {
    if (!loaded) return;
    const data = app.metro;
    (map!.getSource("metro") as GeoJSONSource).setData(data ? metroFC(data, app.railTracks ? data.lines.map(l => l.id) : [], app.metroStation) : EMPTY);
  });

  // The trip planner's start (A) and end (B); while one is picked on the map, the other one stands on it.
  $effect(() => {
    const m = map, field = app.mapPick, other = app.mapPickOther;
    const ends = app.tripEnds ?? (field && other ? { [field === "from" ? "to" : "from"]: other } : null);
    if (!ends || !m) return;
    const pins = ([["from", "A"], ["to", "B"]] as const).flatMap(([k, label]) => {
      const at = (ends as Partial<Record<"from" | "to", [number, number]>>)[k];
      if (!at) return [];
      const el = document.createElement("div");
      el.className = "trip-end";
      el.innerHTML = `<i><b>${label}</b></i>`;
      return [new Marker({ element: el, anchor: "bottom" }).setLngLat([at[1], at[0]]).addTo(m)];
    });
    return () => pins.forEach(p => p.remove());
  });

  // The timed trip on the map: the planner's planFC, or while following the same route with its active step.
  let lastFollowMode: boolean | null = null;
  let lastPlanKey = "";
  let lastPlanData: unknown = null;
  $effect(() => {
    if (!loaded) return;
    const m = map!, src = m.getSource("trip-plan") as GeoJSONSource | undefined;
    if (!src) return;
    const f = app.tripFollow;
    const following = !!f;
    const previewing = !following && app.tripPreviewLeg != null;
    const activeMode = following || previewing;
    if (lastFollowMode !== activeMode) {
      const dim: ExpressionSpecification = ["case", ["==", ["get", "active"], true], 1, 0.25];
      for (const id of ["trip-plan-casing", "trip-plan-ride", "trip-plan-walk"])
        if (m.getLayer(id)) m.setPaintProperty(id, "line-opacity", activeMode ? dim : 1);
      lastFollowMode = activeMode;
    }
    const shown = f ? f.preview ?? Math.min(f.active, Math.max(0, f.steps.length - 1)) : -1;
    const plan = app.tripPlan ?? EMPTY;
    const previewPlan = !f && app.tripPreviewLeg != null ? { ...plan, features: plan.features.map(feature => ({ ...feature, properties: { ...feature.properties, active: feature.properties?.step === app.tripPreviewLeg } })) } : plan;
    if (f && !planFCFn) {
      if (!planFCLoading) {
        planFCLoading = true;
        void import("../plan").then(m => { planFCFn = m.planFC; }, () => {}).finally(() => { planFCLoading = false; });
      }
      return;
    }
    const key = f ? `follow:${f.itKey}:${shown}` : `preview:${app.tripPreviewLeg ?? "none"}`;
    if (key === lastPlanKey && (!f || plan === lastPlanData)) return;
    src.setData(f && planFCFn ? planFCFn(f.it, f.r, { steps: f.steps, active: shown }) : previewPlan);
    lastPlanKey = key;
    lastPlanData = plan;
  });

  // While following: the point of the active (or previewed) step, and where the trip ends on arrival.
  function followPoint(f: TripFollow): LngLat | null {
    if (f.preview == null && f.active >= f.steps.length) {
      const leg = f.it.legs.at(-1);
      return leg ? [leg.to.lon, leg.to.lat] : [f.r.to.lon, f.r.to.lat];
    }
    const k = f.preview ?? Math.min(f.active, Math.max(0, f.steps.length - 1));
    const st = f.steps[k];
    if (!st) return null;
    const at = st.kind === "walk" ? st.to : st.kind === "station" ? st.at : st.fromAt;
    return [at[1], at[0]];
  }
  let followMarker: Marker | null = null;
  let followEl: HTMLElement | null = null;
  $effect(() => {
    if (!loaded) return;
    const f = app.tripFollow, m = map!;
    if (!f) {
      followMarker?.remove();
      followMarker = null;
      followEl = null;
      return;
    }
    const at = followPoint(f);
    if (!at) {
      followMarker?.remove();
      followMarker = null;
      followEl = null;
      return;
    }
    if (!followMarker || !followEl) {
      followEl = document.createElement("div");
      followEl.className = "trip-now";
      followEl.innerHTML = "<i></i>";
      followMarker = new Marker({ element: followEl, anchor: "center" }).setLngLat(at).addTo(m);
    } else followMarker.setLngLat(at);
    const arrived = f.preview == null && f.active >= f.steps.length;
    const k = f.preview ?? Math.min(f.active, Math.max(0, f.steps.length - 1));
    followEl.dataset.at = `${at[1]},${at[0]}`;
    followEl.dataset.step = arrived ? "arrived" : String(k + 1);
    followEl.dataset.preview = f.preview == null ? "0" : "1";
    followEl.dataset.camera = f.camera ? "on" : "off";
  });
  // The camera follows the step now; a preview step also pans there. Drag cancels camera follow, not the trip.
  let followCameraKey = "";
  $effect(() => {
    if (!loaded) return;
    const f = app.tripFollow;
    if (!f) { followCameraKey = ""; return; }
    const target = f.preview != null ? `p${f.preview}` : f.camera ? `a${f.active}` : "";
    if (!target) { followCameraKey = ""; return; }
    const key = `${f.itKey}:${target}`;
    if (key === followCameraKey) return;
    const at = followPoint(f);
    if (!at) return;
    followCameraKey = key;
    untrack(() => {
      const m = map!, pad = padNow();
      m.easeTo({ center: at, zoom: Math.max(m.getZoom(), 15), padding: pad, duration: reducedMotion.matches ? 0 : 450 });
    });
  });

  // The picked trip's stops: get on, change, get off.
  $effect(() => {
    const stops = app.tripStops, m = map;
    if (!stops.length || !m) return;
    const pins = stops.map(st => {
      const el = document.createElement("div");
      el.className = "trip-stop";
      el.textContent = st.name;
      return new Marker({ element: el, anchor: "bottom", offset: [0, -6] }).setLngLat([st.at[1], st.at[0]]).addTo(m);
    });
    return () => pins.forEach(p => p.remove());
  });

  // Saved places stay visible as small emoji pins. They are DOM markers so a tap opens the
  // same PlaceCard as a searched place, while the base map remains fully interactive around them.
  $effect(() => {
    if (!loaded || !map || app.tripFocus || app.tripLineFocus) return;
    const markers = app.savedPlaces.map(sp => {
      const el = document.createElement("button");
      el.type = "button";
      el.className = "saved-place-marker";
      el.textContent = savedPlaceEmoji(sp);
      el.title = savedPlaceLabel(sp);
      el.setAttribute("aria-label", savedPlaceLabel(sp));
      el.inert = !!untrack(() => app.mapPick);
      el.addEventListener("click", e => { e.stopPropagation(); if (!app.stopFix) app.openPlace(sp.place, { frame: false }); });
      const at = sp.place.pts[0];
      return new Marker({ element: el, anchor: "center", subpixelPositioning: true })
        .setLngLat([at[1], at[0]]).addTo(map!);
    });
    return () => markers.forEach(marker => marker.remove());
  });

  // Picking a trip end: the markers leave the tab order too (a new vehicle marker is born inert).
  $effect(() => {
    const on = !!app.mapPick;
    map?.getContainer().querySelectorAll<HTMLElement>(".maplibregl-marker").forEach(e => { e.inert = on; });
    if (on) map?.getCanvas().focus({ preventScroll: true });
  });

  // New city data, or a change of the lines drawn in detail: hand the vehicles to the fleet.
  $effect(() => {
    const city = app.city, on = app.cityOn, own = app.cityExclude;
    untrack(() => {
      owned = own;
      if (on && city) cityStaticsMax = Math.max(CITY_STATICS_MIN, new Set(city.vehicles.map(v => v.line)).size);
      fleet.city(on && city ? city.vehicles : [], own, app.serverMs() / 1000, cityRoute);
      wakeFrame();   // draw new fixes (and their trails) now
      if (loaded && !on) {
        (map!.getSource("city") as GeoJSONSource).setData(EMPTY);
        lastCitySig = "";
      }
    });
  });

  // While a vehicle or route is selected, the other city vehicles are normal, dimmed or hidden;
  // the selected one stays as it is.
  $effect(() => {
    if (!loaded) return;
    const m = map!, s = app.selection;
    // A route keeps its own line's vehicles: one still on the city layer (its line's data loading, or
    // failing) must not vanish when its route is tapped.
    const sel: ExpressionSpecification = s?.kind === "vehicle"
      ? ["all", ["==", ["get", "line"], s.line], ["==", ["get", "id"], s.id]]
      : s?.kind === "route" ? ["==", ["get", "line"], s.line] : ["boolean", false];
    const o = !s || app.others === "normal" ? 1 : app.others === "dim" ? 0.22 : 1;
    // «Κοντά σου» with nothing selected: the lines of the nearest stops stay, the others dim.
    const near = !s && app.nearFocus ? app.nearFocus : null;
    const opacity: ExpressionSpecification = ["*", ["case", sel, 1, o], near ? ["case", ["in", ["get", "line"], ["literal", near]], 1, 0.22] : 1, ["case", ["get", "stale"], 0.3, 1], ["coalesce", ["get", "fade"], 1]];
    m.setPaintProperty("city-dot", "icon-opacity", opacity);
    m.setPaintProperty("city-delay", "circle-opacity", opacity);
    m.setPaintProperty("city-delay", "circle-stroke-opacity", opacity);
    m.setPaintProperty("city-label", "text-opacity", opacity);
    m.setPaintProperty("city-heading", "icon-opacity", opacity);
    const filter = s && app.others === "hide" ? sel : null;
    m.setFilter("city-dot", filter);
    m.setFilter("city-delay", filter);
    m.setFilter("city-heading", filter ? ["all", ["has", "h"], filter] : ["has", "h"]);
    m.setFilter("city-label", filter);
    m.setFilter("city-selected", s?.kind === "vehicle" ? sel : ["boolean", false]);
    const vis = app.cityOn ? "visible" : "none";
    for (const id of ["city-dot", "city-label", "city-heading", "city-selected"]) m.setLayoutProperty(id, "visibility", vis);
    m.getContainer().dataset.cityLayer = layerShown(m, "city-dot") ? "on" : "off";
    // Athens, Thessaloniki: colour on a vehicle means its live level (the ring), and the tiles carry no level, so the
    // city layer shows no delay dot there (rt issue for a level in the tiles).
    m.setLayoutProperty("city-delay", "visibility", app.cityOn && !liveQ ? "visible" : "none");
  });

  // The stops around the view, only from the zoom that draws them: a new set when the view leaves the last one.
  let stopsBox: StopBox | null = null, stopsKey = "";
  function drawStops() {
    const m = map, ix = app.stopIx;
    if (!m || !loaded || !ix) return;
    const keep = app.busStop, b = m.getZoom() >= STOPS_ZOOM - 0.5 ? m.getBounds() : null;
    const view: StopBox | null = b && [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
    const held = view && stopsBox && view[0] >= stopsBox[0] && view[1] >= stopsBox[1] && view[2] <= stopsBox[2] && view[3] <= stopsBox[3];
    const key = `${ix.v}|${keep ?? ""}`;
    if (key === stopsKey && (view ? held : !stopsBox)) return;
    // One view of margin on each side, so a short pan needs no new set.
    const w = view ? view[2] - view[0] : 0, h = view ? view[3] - view[1] : 0;
    stopsBox = view && [view[0] - w, view[1] - h, view[2] + w, view[3] + h];
    stopsKey = key;
    (m.getSource("bus-stops") as GeoJSONSource | undefined)?.setData(busStopsFC(ix, stopsBox, keep));
  }
  $effect(() => {
    void app.stopIx; void app.busStop;
    if (loaded) untrack(drawStops);
  });
  $effect(() => {
    if (loaded) map!.setFilter("bus-stop-selected", ["==", ["get", "i"], app.busStop ?? -1]);
  });

  // A red pin on the open stop (bus, metro, tram or suburban); the map moves to it once, when it opens.
  const pinEl = document.createElement("div");
  pinEl.className = "stop-pin";
  pinEl.innerHTML = `<svg viewBox="0 0 24 32" width="28" height="37" aria-hidden="true"><path d="M12 31s10-11.2 10-19A10 10 0 0 0 2 12c0 7.8 10 19 10 19z" fill="#e5383b" stroke="#fff" stroke-width="2"/><circle cx="12" cy="12" r="3.6" fill="#fff"/></svg>`;
  const pin = new Marker({ element: pinEl, anchor: "bottom" });
  let pinKey = "";
  $effect(() => {
    if (!loaded) return;
    const point = app.nearShown && !app.choosingCity ? app.nearPin : null;
    const at: LngLat | null = point ? [point.at[1], point.at[0]] : app.addressPin ? null : stopPin(app);
    if (point) {
      locationChosen = true;
      automaticFollow = follow = flyOnFix = cityOnFix = false;
    }
    const key = at ? at.join(",") : "";
    if (key === pinKey) return;
    pinKey = key;
    if (!at) { pin.remove(); return; }
    pin.setLngLat(at).addTo(map!);
    pinEl.classList.remove("drop");
    void pinEl.offsetWidth;   // restart the drop animation
    pinEl.classList.add("drop");
    const isSelectionPin = !point;
    untrack(() => { if (!isSelectionPin || app.frameSelection) focusOn(at, STOP_ZOOM); });
  });

  // «Λάθος θέση;»: a blue pin the user drags to where the pole stands, from the stop's map position (the red
  // pin stays as the reference). The view comes close, above the bar of the stop card.
  const fixEl = document.createElement("div");
  fixEl.className = "fix-pin";
  fixEl.tabIndex = 0;
  fixEl.setAttribute("role", "application");
  fixEl.setAttribute("aria-label", "Μπλε πινέζα θέσης στάσης — μετακίνηση με τα βελάκια (Shift για 10 μ)");
  fixEl.innerHTML = `<svg viewBox="0 0 24 32" width="34" height="45" aria-hidden="true"><path d="M12 31s10-11.2 10-19A10 10 0 0 0 2 12c0 7.8 10 19 10 19z" fill="#1c7ed6" stroke="#fff" stroke-width="2"/><circle cx="12" cy="12" r="3.6" fill="#fff"/></svg>`;
  const fixPin = new Marker({ element: fixEl, anchor: "bottom", draggable: true });
  fixPin.on("drag", () => { const p = fixPin.getLngLat(); app.stopFixAt = [p.lat, p.lng]; });
  fixEl.addEventListener("keydown", e => {
    if (!app.stopFix || e.ctrlKey || e.metaKey || e.altKey) return;
    const cur = fixPin.getLngLat();
    const next = nudgePinByKey([cur.lat, cur.lng], e.key, e.shiftKey);
    if (!next) return;
    e.preventDefault();
    e.stopPropagation();
    fixPin.setLngLat([next[1], next[0]]);
    app.stopFixAt = next;
  });
  let fixKey = "";
  $effect(() => {
    if (!loaded) return;
    const f = app.stopFix, key = f?.id ?? "";
    if (key === fixKey) return;
    fixKey = key;
    if (!f) { fixPin.remove(); return; }
    const at: LngLat = [f.from[1], f.from[0]];
    fixPin.setLngLat(at).addTo(map!);
    const bar = document.querySelector(".fixbar")?.getBoundingClientRect();
    const pad = { top: 70, left: 16, right: 16, bottom: bar && innerWidth < 720 ? innerHeight - bar.top + 24 : 70 };
    untrack(() => map!.easeTo({ center: at, zoom: Math.max(map!.getZoom(), 18), padding: pad, duration: reducedMotion.matches ? 0 : 600 }));
  });

  // Address confirmation (PlaceCard): a blue pin the user drags or taps onto the chosen point. The view comes
  // close, above the card, once when the pin starts; only a confirmed point goes to the planner.
  const addrEl = document.createElement("div");
  addrEl.className = "address-pin";
  addrEl.tabIndex = 0;
  addrEl.setAttribute("role", "application");
  addrEl.setAttribute("aria-label", "Πινέζα διεύθυνσης — μετακίνηση με τα βελάκια (Shift για 10 μ)");
  addrEl.innerHTML = `<svg viewBox="0 0 24 32" width="34" height="45" aria-hidden="true"><path d="M12 31s10-11.2 10-19A10 10 0 0 0 2 12c0 7.8 10 19 10 19z" fill="#1c7ed6" stroke="#fff" stroke-width="2"/><circle cx="12" cy="12" r="3.6" fill="#fff"/></svg>`;
  const addrPin = new Marker({ element: addrEl, anchor: "bottom", draggable: true });
  addrPin.on("drag", () => { const p = addrPin.getLngLat(); app.moveAddressPin([p.lat, p.lng]); });
  addrEl.addEventListener("keydown", e => {
    if (!app.addressPin || e.ctrlKey || e.metaKey || e.altKey) return;
    const cur = addrPin.getLngLat();
    const next = nudgePinByKey([cur.lat, cur.lng], e.key, e.shiftKey);
    if (!next) return;
    e.preventDefault();
    e.stopPropagation();
    addrPin.setLngLat([next[1], next[0]]);
    app.moveAddressPin(next);
  });
  let addrKey = "";
  $effect(() => {
    if (!loaded) return;
    const a = app.addressPin;
    const key = a ? `${a.place.label}:${a.place.pts[0]?.join(",") ?? ""}` : "";
    addrEl.dataset.at = a ? `${a.at[0]},${a.at[1]}` : "";
    if (key === addrKey) {
      if (a && addrPin.getLngLat() && (addrPin.getLngLat()!.lat !== a.at[0] || addrPin.getLngLat()!.lng !== a.at[1]))
        addrPin.setLngLat([a.at[1], a.at[0]]);
      return;
    }
    addrKey = key;
    if (!a) { addrPin.remove(); return; }
    const at: LngLat = [a.at[1], a.at[0]];
    addrPin.setLngLat(at).addTo(map!);
    const pad = padNow();
    if (innerWidth < 720) pad.bottom = Math.max(pad.bottom ?? 0, sheetReserve(innerHeight));
    untrack(() => map!.easeTo({ center: at, zoom: Math.max(map!.getZoom(), 17), padding: pad, duration: reducedMotion.matches ? 0 : 600 }));
  });

  // A tapped vehicle: the map moves to it once, when it is selected (or once its position is in, from a link).
  let focusKey = "";
  $effect(() => {
    if (!loaded) return;
    const s = app.selection, key = s?.kind === "vehicle" ? `${s.line}/${s.id}` : "";
    if (key === focusKey) return;
    if (!key) { focusKey = ""; return; }
    const c = app.selectedCity ?? app.selectedVehicle?.v, e = untrack(() => fleet.entries.get(key));
    const at: LngLat | null = e ? e.mover.pos ?? e.pos : c ? [c.lon, c.lat] : null;
    if (!at) return;
    focusKey = key;
    untrack(() => { if (app.frameSelection) focusOn(at, VEHICLE_ZOOM); });
  });

  $effect(() => {
    if (!loaded) return;
    const h = app.highlight;
    const line = h ? drawn.find(d => d.id === h.line) : undefined;
    (map!.getSource("highlight") as GeoJSONSource).setData(variantFC(line, h?.variant));
    // No direction focused ("Όλες"): the stops of every direction, not only of the one clicked.
    (map!.getSource("stops") as GeoJSONSource).setData(stopsFC(line, h?.variant, !!h && !app.focus[h.line]));
  });

  // New data of the detailed lines (or a direction focus): hand it to the fleet, line by line.
  $effect(() => {
    const vs = app.vehicles, own = app.cityExclude;
    void app.statics;
    untrack(() => {
      owned = own;
      fadedKeys = new Set(vs.filter(p => p.faded).map(p => `${p.line}/${p.v.id}`));
      const now = app.serverMs() / 1000;
      const byLine = new Map<string, typeof vs>();
      for (const p of vs) {
        let arr = byLine.get(p.line);
        if (!arr) byLine.set(p.line, (arr = []));
        arr.push(p);
      }
      for (const line of own) fleet.line(line, (byLine.get(line) ?? []).map(p => ({ v: p.v, route: routeFor(line, p.v.variant) })), now);
      wakeFrame();
    });
  });

  // Motion back on: every dot goes straight to where its motion says (no glide from the last fix).
  $effect(() => {
    const on = app.motion;
    untrack(() => {
      if (on) for (const e of fleet.entries.values()) e.mover.snap();
      wakeFrame();
    });
  });

  // Every second: the GPS age on each marker.
  $effect(() => {
    const now = app.serverNow / 1000;
    if (document.hidden) return;
    for (const [k, d] of doms) {
      const e = fleet.entries.get(k);
      if (e) updateAge(d, e, now);
    }
  });

  $effect(() => {
    const s = app.selection;
    const sel = s?.kind === "vehicle" ? `${s.line}/${s.id}` : null;
    for (const [k, d] of doms) {
      d.el.classList.toggle("selected", k === sel);
      d.wrap.classList.toggle("sel", k === sel);
    }
  });

  // The locate button (a MapLibre control under the zoom buttons).
  const locateCtl = document.createElement("div");
  locateCtl.className = "maplibregl-ctrl maplibregl-ctrl-group";
  const locateBtn = document.createElement("button");
  locateBtn.type = "button";
  locateBtn.className = "locate";
  locateBtn.innerHTML = '<svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="10" cy="10" r="5.2"/><circle class="core" cx="10" cy="10" r="2"/><path d="M10 1.5v2.8M10 15.7v2.8M1.5 10h2.8M15.7 10h2.8"/></svg>';
  locateBtn.onclick = locateClick;
  locateCtl.append(locateBtn);
  $effect(() => {
    const s = locState, f = follow;
    locateBtn.dataset.state = s === "on" && f ? "follow" : s;
    const label = s === "off" || s === "denied" ? "Η θέση μου" : f ? "Σταμάτα να δείχνεις τη θέση μου" : "Ακολούθησε τη θέση μου";
    locateBtn.title = label;
    locateBtn.setAttribute("aria-label", label);
    locateBtn.setAttribute("aria-pressed", String(s !== "off" && s !== "denied"));
  });

  let infoOpen = $state(false);
  let infoTab = $state<"sources" | "stats" | "feedback" | "news" | "terms">("sources");
  let Info = $state.raw<typeof import("../ui/InfoDialog.svelte").default | null>(null);
  let infoLoad: Promise<typeof import("../ui/InfoDialog.svelte").default> | null = null;
  async function openInfo(tab?: "feedback" | "news" | "sources") {
    if (tab) infoTab = tab;
    infoLoad ??= import("../ui/InfoDialog.svelte").then(m => m.default);
    try {
      Info = await infoLoad;
      infoOpen = true;
    } catch {
      infoLoad = null;
      app.notify("Δεν φόρτωσαν οι πληροφορίες. Δοκίμασε ξανά.");
    }
  }
  const ended = $derived(gtfsEnded(app.status?.gtfs_expires));
  // «Δώσε feedback» in the ? pop (Panel) opens the ⓘ sheet on its feedback tab.
  $effect(() => {
    const on = () => void openInfo("feedback");
    addEventListener("openfeedback", on);
    return () => removeEventListener("openfeedback", on);
  });
  // «Τι νέο» and «Από πού έρχονται τα δεδομένα» in «Ρυθμίσεις» (Panel) open the ⓘ sheet on that tab; the ⓘ map button
  // (Panel, under the ?) sends no tab and opens it where it was last.
  $effect(() => {
    const on = (e: Event) => {
      const t = (e as CustomEvent).detail;
      void openInfo(t === "news" || t === "sources" || t === "stats" ? t : undefined);
    };
    addEventListener("openinfo", on);
    return () => removeEventListener("openinfo", on);
  });
  let pickCrosshair = $state<HTMLDivElement | null>(null);
  $effect(() => {
    if (!app.mapPick) return;
    void tick().then(() => pickCrosshair?.focus({ preventScroll: true }));
  });
  function onMapPickKeydown(e: KeyboardEvent) {
    if (!app.mapPick || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      app.mapPick = null;
      return;
    }
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      e.stopPropagation();
      const c = map?.getCenter();
      if (c) app.pickOnMap([c.lat, c.lng]);
      return;
    }
    const delta = mapPickPanDelta(e.key, e.shiftKey);
    if (!delta) return;
    e.preventDefault();
    e.stopPropagation();
    map?.panBy(delta, { animate: false });
  }
</script>

<!-- data-rail: whether the trains show (an open bus or bus line hides them); data-trip-focus: a studied route is
     "on" (other lines step aside, live city/rail vehicles stay) or a line-built trip keeps only its lines ("line"). -->
<div class="map ages-{app.ageMode}" class:picking={!!app.mapPick} data-rail={app.railShown ? "on" : "off"}
  data-trip-focus={app.tripFocus ? "on" : app.tripLineFocus ? "line" : "off"} {@attach setup}></div>
{#if app.mapPick}
  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
  <div class="map-pick-crosshair" bind:this={pickCrosshair} tabindex="0" role="application"
    aria-label={app.mapPick === "from"
      ? "Επιλογή αφετηρίας στον χάρτη — μετακίνηση με τα βελάκια, Enter ή Space για επιβεβαίωση, Escape για ακύρωση"
      : "Επιλογή προορισμού στον χάρτη — μετακίνηση με τα βελάκια, Enter ή Space για επιβεβαίωση, Escape για ακύρωση"}
    onkeydown={onMapPickKeydown}>
    <svg viewBox="0 0 36 36" width="36" height="36" aria-hidden="true" fill="none">
      <circle cx="18" cy="18" r="10" stroke="#fff" stroke-width="4" />
      <path d="M18 3v6M18 27v6M3 18h6M27 18h6" stroke="#fff" stroke-width="4" stroke-linecap="round" />
      <circle cx="18" cy="18" r="10" stroke="var(--accent)" stroke-width="2" />
      <path d="M18 3v6M18 27v6M3 18h6M27 18h6" stroke="var(--accent)" stroke-width="2" stroke-linecap="round" />
      <circle cx="18" cy="18" r="2.5" fill="var(--accent)" stroke="#fff" stroke-width="1.2" />
    </svg>
  </div>
{/if}
{#if app.speedOn}<SpeedLegend meta={speedData?.meta ?? null} mode={speedMode} features={speedData?.features ?? []}
  onmode={(mode) => (speedMode = mode)} onfocus={focusSpeed} onclose={() => app.setSpeedOn(false)} />{/if}
{#if Info}<Info bind:open={infoOpen} bind:tab={infoTab} motion={app.motion} {ended} />{/if}
{#if noWebGL || baseFailure}
  <div class="map-error" role="alert">
    {noWebGL ? "Ο χάρτης δεν φορτώθηκε σε αυτόν τον browser" : "Ο χάρτης δεν φορτώθηκε"}
  </div>
{/if}

<style>
  .map { position: absolute; inset: 0; }
  /* Picking a trip end: the tap goes to the map, not to a marker over it. */
  .map.picking :global(.maplibregl-marker) { pointer-events: none; }
  .map.picking :global(canvas) { cursor: crosshair !important; }
  .map-pick-crosshair { position: absolute; z-index: 4; left: 50%; top: 50%; transform: translate(-50%, -50%);
    display: grid; place-items: center; width: 40px; height: 40px; border-radius: 50%; pointer-events: none;
    filter: drop-shadow(0 1px 3px rgb(0 0 0 / 0.35)); }
  .map-pick-crosshair:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
  :global(.fix-pin), :global(.address-pin) { cursor: grab; touch-action: none; filter: drop-shadow(0 3px 4px rgb(0 0 0 / 0.4)); }
  :global(.stop-pin) { pointer-events: none; filter: drop-shadow(0 2px 3px rgb(0 0 0 / 0.35)); }
  :global(.saved-place-marker) { display: grid; place-items: center; width: 36px; height: 36px; padding: 0; border: 2px solid var(--surface, #fff);
    border-radius: 50%; background: var(--surface, #fff); color: var(--fg, #111); font: inherit; font-size: 21px; line-height: 1;
    box-shadow: 0 2px 7px rgb(0 0 0 / 0.28); cursor: pointer; }
  :global(.saved-place-marker:hover) { transform: scale(1.08); }
  :global(.saved-place-marker:focus-visible) { outline: 2px solid var(--accent, #06c); outline-offset: 2px; }
  @media (pointer: coarse) { :global(.saved-place-marker) { width: 44px; height: 44px; } }
  :global(.stop-pin.drop svg) { animation: pin-drop 0.45s cubic-bezier(0.3, 1.6, 0.5, 1) both; transform-origin: 50% 100%; }
  @keyframes pin-drop { from { transform: translateY(-18px) scale(0.6); opacity: 0; } to { transform: none; opacity: 1; } }
  @media (prefers-reduced-motion: reduce) { :global(.stop-pin.drop svg) { animation: none; } }
  :global(.segpop b) { font-size: 15px; }
  :global(.segpop.q b) { font-size: inherit; }
  :global(.segpop div) { font-size: 12px; }
  :global(.trip-now) { pointer-events: none; }
  :global(.trip-now i) { display: block; width: 18px; height: 18px; border-radius: 50%; background: var(--accent, #0071e3);
    border: 3px solid #fff; box-shadow: 0 0 0 3px rgba(0, 113, 227, .3), 0 2px 6px rgba(0, 0, 0, .4); }
  .map-error { position: absolute; top: 32%; left: 50%; transform: translateX(-50%); pointer-events: none;
    width: max-content; max-width: calc(100% - 16px); padding: 8px 12px; border-radius: 12px;
    background: var(--warn-bg); box-shadow: var(--shadow); font-size: 13px; text-align: center; }
  /* Leave room for the map tools on short phones and the stop sheet below. */
  @media (max-width: 440px) {
    .map-error { top: max(32%, calc(288px + env(safe-area-inset-top))); font-size: clamp(12px, 3.75vw, 13px); padding-inline: 6px; }
  }
</style>
