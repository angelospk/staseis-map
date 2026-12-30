// The one store: chosen lines, live/static data, selection. Components read it; pollers write it.

import { directionGroups, isHidden } from "./directions";
import { ageModeOf, type AgeMode, type Only } from "./format";
import { fetchSchedule, fetchV2Alerts, fetchCity, fetchLine, fetchLines, fetchLineStatic, fetchStatus, fetchTile, fetchTrains, getJSON, invalidateLineStatics } from "./api";
import type { Schedule } from "./timetable";
import { API_BASE } from "./config";
import { cityKey, isCityLive } from "./city";
import { loadMetro, type MetroData } from "./metro";
import { loadSuburban, type SuburbanData } from "./suburban";
import type { MunicipalData, MunicipalRoute } from "./municipal";
import type { MuniLine, MuniTimetable } from "./muniTimes";
import type { MuniCard, SimVehicle } from "./muniLine";
import { railMotions, runIds, stasyFromV2, suburbanFromV2, type RailMotion, type StasyVehicle, type SuburbanTrain, type TrainSel } from "./trains";
import { forgetTrip } from "./tripMemo";
import { tripFromUrl } from "./tripUrl";
import { ALL_MODES, filterModes, loadModes, modesParam } from "./planModes";
import { loadTripIndex, type Place, type TripIndex } from "./geo";
import type { FeatureCollection, LineString } from "geojson";
import { LinePoller, type PollState } from "./poller";
import { BACKOFF_MS, ClockOffset } from "./schedule";
import { CityTiles, loadTiles, viewTiles, type Tile, type View } from "./tiles";
import { isTheme, type Theme } from "./theme";
import { displayFromUrl, isDisplayMode, type DisplayMode } from "./simple";
import { MAX_LINES, selectionIds, splitKnown, toggle } from "./selection";
import { alertHitWording, hitText, leaveEstimateForAlert, type AlertHit, type AlertSpec } from "./alerts";
import type { Rep } from "./tglink";
import { assignSlots, badgeTextColor, colorOf, type LineColor } from "./lineColors";
import { retryStops, stopPush, type TripShareSpec } from "./push";
import { parsePlan, planSteps, planUrl, rankPlans, type Itinerary, type PlanResponse, type PlanStep } from "./plan";
import { approxPoint } from "./plan";
import { corridorDistanceM, offRouteUpdate } from "./reroute";
import type { CityLive, CityVehicle, LineInfo, LineLive, LineStatic, LinesIndex, Status, Vehicle } from "./types";
import { CardNav, railStepsAside, sameCard, type Card } from "./cards";
import { busId, busNative, isBusId } from "./busNs";
import { isWarmingBody } from "./held";
import { busVehicleCard, cardTitle, legacyOf, routeCard, stasyKey, stationCard, trainCard } from "./legacy";
import { stopIndex } from "./stops";
import { busFavIds, loadFavs, toggleLine as toggleFavLineIn, toggleStop, type FavLine, type FavStop, type Favs } from "./favs";
import { fold } from "./search";
import { parseAlerts, type Disruption } from "./disruptions";
import { focusLines, loadAccents, nearbyGroups } from "./nearby";
import type { Fix, LocState } from "./locate";
import { estimateRiderProgress, type RiderProgress } from "./riderProgress";
import { CITIES, type CityId } from "./cities";
import { confirmAddressPin as confirmPlacePin } from "./geo";
import { loadSavedPlaces, placeKey, savePlace, savedPlacesKey, type PlaceKind } from "./savedPlaces";
import { cityUrl, favKey } from "./cityBases";
import { cardFromUrl, cityInUrl, pageCityOf, pageUrl, withPageExtras } from "./paths";
import { eveningReminderKey, loadLeaveReminder, type LeaveReminder } from "./evening";

export const STALE_S = 120;
// A picked line whose feed has no vehicles for this many updates in a row is taken off the map.
const EMPTY_DROPS = 2;
const STATUS_EVERY_MS = 60_000;
const DISRUPTIONS_EVERY_MS = 5 * 60_000;   // the server caches /v2/alerts for 5 min
const TILE_TIMEOUT_MS = 15_000;

export type RailLine = { kind: "metro" | "suburban"; id: string };

export type Selection =
  | { kind: "vehicle"; line: string; id: string }
  | { kind: "route"; line: string; variant: string };

// What the city layer does with the other vehicles while one is selected.
export type Others = "normal" | "dim" | "hide";

// Settings kept in localStorage; a broken or blocked storage just means defaults.
function stored<T>(key: string, fallback: T, ok: (v: unknown) => boolean): T {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "null");
    return ok(v) ? (v as T) : fallback;
  } catch { return fallback; }
}
function store(key: string, v: unknown) {
  try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* private mode */ }
}
const isBool = (v: unknown) => typeof v === "boolean";

// A trip start reminder saved across reloads (TripPlanner): its trip key, the unix second to fire and its text.
export interface TripRemind { key: string; at: number; text: string }
export const isTripRemind = (v: unknown) =>
  typeof v === "object" && v !== null && typeof (v as TripRemind).key === "string" &&
  typeof (v as TripRemind).at === "number" && Number.isFinite((v as TripRemind).at) && typeof (v as TripRemind).text === "string";

// A trip followed on the map («Ακολούθησέ τη»): its itinerary and steps, the active step, the preview step
// (null unless looking at another step) and whether the camera follows it.
export interface TripFollow {
  active: number;
  preview: number | null;
  camera: boolean;
  steps: PlanStep[];
  it: Itinerary;
  r: PlanResponse;
  itKey: string;
  from: string;
  to: string;
  share: TripShareSpec;
  shareText: string;
  remindKey: string;
  remindAt: number;
  remindText: string;
}

// The city of this page load (config.ts computes the same): the path, else ?city=, else the last choice, else Athens.
// Known before the fields below, because the favourites key and the rail features depend on it.
function pageCity(): CityId {
  return typeof location === "undefined" ? "athens" : pageCityOf(location.pathname, location.search, stored<unknown>("city", null, () => true));
}

// A stop alert from the trip planner; label: the boarding stop's name; push: the bot's id for the same
// alert as web push (src/lib/push.ts); rep: its weekly repeat (the bot runs it; until is 0).
export type StopAlert = AlertSpec & { label: string; push?: string; rep?: Rep };
const isPushAlert = (v: unknown) => {
  const a = v as StopAlert | null;
  return !!a && typeof a.push === "string" && typeof a.until === "number" && (!!a.rep || a.until > Date.now() / 1000) &&
    Array.isArray(a.lines) && typeof a.n === "number";
};
// A metro, tram or suburban alert (bot/bot.ts, rail): web push only, so the page keeps what it shows and the id to stop it.
export interface RailAlert { id: string; until: number; stop: string; line: string; label: string; toward: string; name: string; min: number }
const isRailAlert = (v: unknown) => {
  const a = v as RailAlert | null;
  return !!a && typeof a.id === "string" && typeof a.until === "number" && a.until > Date.now() / 1000 && typeof a.label === "string" && typeof a.min === "number";
};
export interface ShownHit { id: number; text: string }

export interface PlacedVehicle { line: string; v: Vehicle; faded: boolean }   // faded: direction unknown under focus

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export class AppState {
  lines = $state.raw<LineInfo[]>([]);
  linesFailed = $state(false);
  selected = $state.raw<string[]>([]);
  live = $state.raw<Record<string, LineLive>>({});
  statics = $state.raw<Record<string, LineStatic>>({});
  pollState = $state.raw<Record<string, PollState>>({});
  status = $state.raw<Status | null>(null);
  statusFailed = $state(false);
  // The GTFS version of the line index in use; a change in /v1/status revalidates the static files.
  private linesVersion = "";
  private staticPending = new Set<string>();
  private reloadingStatics = new Map<string, number>();
  private linesReloading = false;
  // Bumped when a new GTFS version is applied, so MapView reloads its own consumed static route files.
  staticEpoch = $state(0);
  browserOnline = $state(typeof navigator !== "undefined" ? navigator.onLine : true);
  reconnecting = $state(false);
  selection = $state.raw<Selection | null>(null);
  // Per line, the variants of the one direction to show (route card, "μόνο → …").
  focus = $state.raw<Record<string, string[]>>({});
  notice = $state<string | null>(null);
  now = $state(Date.now());
  // City layer (/v1/vehicles/tiles): the live vehicles of the map view; null before data or when the server lacks it.
  city = $state.raw<CityLive | null>(null);
  cityState = $state<PollState | null>(null);
  // The city the map shows (cities.ts): the path (/{city}/), else ?city=, else the last one chosen, else Athens. A location fix inside another
  // city's area switches to it (MapView); «Κοντά σου» lets the user pick one by hand. A switch reloads the page.
  cityId = $state<CityId>(pageCity());
  // Favourite stops and lines of every mode (favs.ts), one list per city; the old `favorites` (bus line ids) move
  // into Athens' list once.
  favs = $state.raw<Favs>(loadFavs(stored<unknown>(favKey(this.cityId), null, () => true),
    this.cityId === "athens" ? stored<unknown>("favorites", null, () => true) : null));
  // The favourites panel (★ in the top bar); it shows while no card is open.
  favsOpen = $state(false);
  // «Ενημερώσεις σήμερα» (AlertsToday, web#124): the active /v2/alerts notices, opened from settings.
  alertsTodayOpen = $state(false);
  // «Κοντά σου» (NearbyPanel): the stops near the user, shown while no card and no favourites are open. myPos: the
  // last location fix ([lat, lon]); locState: the locate button's state. Both written by MapView.
  myPos = $state.raw<[number, number] | null>(null);
  // The latest full device fix (accuracy, time, speed), for device rider progress and onboard fusion.
  myFix = $state.raw<Fix | null>(null);
  private riderAlong = new Map<string, number>();
  private riderCache = new Map<string, { at: number; p: RiderProgress | null }>();
  // Device rider progress on a ride leg, shared by the follow card and the onboard marker fusion. Freshness
  // uses the device clock (the GPS timestamp's clock), not the corrected server clock. Cached per fix so
  // the animation frame does not re-project it, and remembers the previous along_m.
  riderProgress(line: string, variantId: string, fix: Fix, fromIdx: number, toIdx: number): RiderProgress | null {
    const now = Date.now();
    if (!(fix.at <= now + 2000 && now - fix.at <= 30_000)) return null;
    const st = this.statics[line];
    if (!st) return null;
    const key = `${line}|${variantId}|${fromIdx}-${toIdx}`;
    const cached = this.riderCache.get(key);
    if (cached && cached.at === fix.at) return cached.p;
    const p = estimateRiderProgress({
      line: st, variantId, position: fix.pos, accuracyM: fix.acc, fromIdx, toIdx, targetStopIdx: toIdx,
      speedMps: fix.speed, previousAlongM: this.riderAlong.get(key),
    });
    this.riderCache.set(key, { at: fix.at, p });
    if (p) this.riderAlong.set(key, p.alongM);
    return p;
  }
  nearOpen = $state(false);
  choosingCity = $state(false);
  nearPin = $state.raw<{ at: [number, number]; label: string } | null>(null);
  nearAt = $derived(this.nearPin?.at ?? this.myPos);
  pinNearby(at: [number, number], label = "Σημείο στον χάρτη") {
    this.selectedPlace = null;
    this.closeCards();
    this.favsOpen = this.choosingCity = false;
    this.areaOpen = false;
    this.nearPin = { at, label };
    this.nearOpen = true;
  }
  locState = $state<LocState>("off");
  // The page opened on a link to a card or to lines: it shows that, not «Κοντά σου».
  linked = false;
  // The URL named the city (a hand pick or a shared link): a location fix does not switch away from it until the
  // user taps locate. The URL always carries the city in its path (paths.ts).
  cityLocked = false;
  // the page loaded right after a hand pick of the city (setCity with fly): no «Κοντά σου» on open
  cityPicked = false;
  // The search modal (B8): closed, or open on a kind filter.
  finder = $state<"all" | "lines" | "stops" | "places" | "saveHome" | "saveWork" | null>(null);
  // A trip start reminder (TripPlanner): armed at a unix second, announced once then cleared. Kept in localStorage.
  tripRemind = $state.raw<TripRemind | null>(null);
  tripReminded = $state.raw<{ key: string; text: string } | null>(null);
  private tripRemindTimer: ReturnType<typeof setTimeout> | undefined;
  // The trip being followed on the map («Ακολούθησέ τη»), and a timed trip the planner should open again.
  tripFollow = $state.raw<TripFollow | null>(null);
  // Whether the planner page is open (Panel), and how the map's empty tap closes it.
  plannerOpen = $state(false);
  closePlanner: () => void = () => {};
  openPanel: (p: "trip" | "layers") => void = () => {};
  tripRerouteBusy = $state(false);
  tripRerouteError = $state<string | null>(null);
  tripRerouteUndo = $state.raw<TripFollow | null>(null);
  private tripRerouteTimer: ReturnType<typeof setTimeout> | undefined;
  private tripOffFixes = 0;
  private tripOff = false;
  private tripOffNear = 0;
  private tripOffAt = -Infinity;
  private followStarted = new Set<string>();
  tripPlannerDetail = $state.raw<string | null>(null);
  // A place from the search modal to plan a trip to: the panel opens the trip planner, which takes it as its end.
  tripTo = $state.raw<Place | null>(null);
  // The same from a stop card's «Ταξίδι από εδώ»: the planner takes it as its start.
  tripFrom = $state.raw<Place | null>(null);
  // Both ends at once, from a trip link (tripUrl.ts).
  tripBoth = $state.raw<{ from: Place; to: Place } | null>(null);
  // A searched place opened on the map (PlaceCard): pinned and centred, with «Διαδρομή προς εδώ» and nearby stops.
  selectedPlace = $state.raw<Place | null>(null);
  // Map-pin confirmation for an unconfirmed number or ambiguous address (PlaceCard): the place and the chosen point [lat, lon].
  addressPin = $state.raw<{ place: Place; at: [number, number] } | null>(null);
  // Set only by the direct «save home» / «save work» search flow. The confirmed map point is saved after the user picks it.
  savePlaceAfterPin = $state<"home" | "work" | null>(null);
  startAddressPin(place: Place) {
    if (place.pts.length) this.addressPin = { place, at: place.pts[0] };
  }
  moveAddressPin(at: [number, number]) {
    if (this.addressPin) this.addressPin = { ...this.addressPin, at };
  }
  cancelAddressPin() { this.addressPin = null; this.savePlaceAfterPin = null; }
  confirmAddressPin() {
    const pin = this.addressPin;
    if (!pin) return;
    this.addressPin = null;
    const confirmed = confirmPlacePin(pin.place, pin.at);
    this.selectedPlace = confirmed;
    if (this.savePlaceAfterPin) {
      const kind = this.savePlaceAfterPin;
      this.savePlace(confirmed, kind, undefined, kind === "home" ? "🏠" : "💼");
      this.savePlaceAfterPin = null;
    }
  }
  savedPlaces = $state.raw(loadSavedPlaces(stored(savedPlacesKey(this.cityId), [], Array.isArray)));
  // The evening card's leave reminder (evening.ts): one trip and its leave time, in this city's storage.
  eveningReminder = $state.raw<LeaveReminder | null>(loadLeaveReminder(stored(eveningReminderKey(this.cityId), null, () => true)));
  eveningReminderRev = 0;
  private eveningReminderTimer: ReturnType<typeof setTimeout> | undefined;
  savePlace(place: Place, kind: PlaceKind, name?: string, emoji?: string) {
    this.savedPlaces = savePlace(this.savedPlaces, place, kind, name, emoji);
    store(savedPlacesKey(this.cityId), this.savedPlaces);
  }
  removePlace(place: Place) {
    this.savedPlaces = this.savedPlaces.filter(s => placeKey(s.place) !== placeKey(place));
    store(savedPlacesKey(this.cityId), this.savedPlaces);
  }
  // Favourites only (B7): the map shows the favourite bus lines and not the city layer. The user's own cityOn
  // choice is kept in localStorage and comes back when this is off.
  favOnly = $state(stored("favOnly", true, isBool));
  favHintSeen = $state(stored("favHintSeen", false, isBool));
  cityOn = $state(stored("cityOn", true, isBool) && !(this.favOnly && busFavIds(this.favs).length > 0));
  others = $state<Others>(stored("others", "dim", v => v === "normal" || v === "dim" || v === "hide"));
  // «Ηλικία θέσης» for every GPS vehicle (B4); the old bus-only `showAges` checkbox moves over once.
  ageMode = $state<AgeMode>(ageModeOf(stored("ageMode", null, () => true), stored("showAges", null, () => true)));
  // Off: every vehicle stays at its last GPS fix (no motion in between); its age is always shown.
  motion = $state(stored("motion", true, isBool));
  // Typical bus speed per road segment (public/speed/segments.geojson, lab/segspeed).
  speedOn = $state(stored("speedOn", false, isBool));
  // «Δημοτικά»: the municipal bus routes (municipal.ts). Off at first; the switch shows only once the data
  // is there (loaded when the map menu opens, or at start when the switch was left on).
  municipalOn = $state(stored("municipalOn", false, isBool));
  municipal = $state.raw<MunicipalData | null>(null);
  private municipalLoading = false;
  // Their timetables, as we transcribed them (muniTables.ts): scheduled, never live. Loaded with the routes.
  muniTimes = $state.raw<MuniTimetable[]>([]);
  private muniTimesLoading = false;
  // «Κάτι δεν ισχύει;» on a municipal route or stop: the report sheet (MuniReport) for its lines, with the times shown.
  // One card per municipal line (muniLine.ts); the open one's direction and its estimated buses go on the map.
  muniCards = $state.raw<MuniCard[]>([]);
  private muniCardsFn: ((d: MunicipalData, t: MuniTimetable[]) => MuniCard[]) | null = null;
  muniStop = $state.raw<[number, number] | null>(null);   // the open municipal stop, [lon, lat] (MuniStopCard)
  muniFocus = $state.raw<{ route: MunicipalRoute; vehicles: SimVehicle[] } | null>(null);
  muniReport = $state.raw<{ stop: string | null; items: { table: MuniTimetable; line: MuniLine; shown: string[] }[] } | null>(null);
  // Whether the current selection/card should auto-frame the camera: false for direct map taps
  // (keeps the user's zoom/pan while exploring), true for search, favourites, planner, links and in-card taps.
  frameSelection = true;
  // «Όλη η γραμμή» as a stored toggle: when on, opening cards frames the map as before; off keeps the view.
  autoFrame = $state(stored("autoFrame", false, isBool));
  setAutoFrame(on: boolean) { this.autoFrame = on; store("autoFrame", on); }
  // Map filters; the selected vehicle is always shown.
  only = $state.raw<Only>(stored("only", { fresh: false, onTime: false },
    v => !!v && isBool((v as Only).fresh) && isBool((v as Only).onTime)));
  // A line shown in detail because its vehicle was clicked on the city layer; not one of the picks.
  tempLine = $state<string | null>(null);
  // Light, dark, or the device's setting.
  theme = $state<Theme>(stored("theme", "system", isTheme));
  // Simple or Advanced display (simple.ts): Simple starts from the rider's stop, not from the map.
  displayMode = $state<DisplayMode>(stored("displayMode", "advanced", isDisplayMode));
  // On the Simple map tab (or when the map is needed by picking, following, fixing or an address pin).
  simpleMap = $state(false);
  // The page loaded into a mode change from the settings (MapView must not start GPS at its first mount).
  skipStartup = false;
  get simple() { return this.displayMode === "simple"; }
  get mapNeeded() { return !this.simple || this.simpleMap || !!this.mapPick || !!this.tripFollow || !!this.stopFix || !!this.addressPin; }
  get simplePage() { return this.simple && !this.mapNeeded; }
  // Metro, ISAP and tram (static): every station, and each line's tracks. metroStation: the tapped station.
  metro = $state.raw<MetroData | null>(null);
  metroStation = $state<string | null>(null);
  // Suburban rail (Προαστιακός): its corridors and stations. railStation: the id of the tapped station,
  // whose card shows its live board.
  suburban = $state.raw<SuburbanData | null>(null);
  railStation = $state<string | null>(null);
  // Trains on the map (metro and tram from the timetable, Proastiakos by GPS) and the stations of all
  // three, while trainsOn ("Τρένα" in the map menu). train: the tapped one, whose card shows its run and
  // whose line is drawn. railLine: a metro/tram line or a suburban corridor shown on its own, as a bus
  // route is: its track drawn, its card listing its trains.
  trainsOn = $state(stored("trainsOn", true, isBool));
  railTracks = $state(stored("railTracks", false, isBool));
  setRailTracks(on: boolean) { this.railTracks = on; store("railTracks", on); }
  railLine = $state.raw<RailLine | null>(null);
  stasyTrains = $state.raw<StasyVehicle[]>([]);
  // Each metro/tram trip's /v2 track and knots, by trip number: the client moves the train between polls.
  stasyMotion = $state.raw<Record<string, RailMotion>>({});
  suburbanTrains = $state.raw<SuburbanTrain[]>([]);
  // Each metro/tram trip's /v2 Vehicle id (its Run id, with the service day), for its card.
  private stasyRunIds: Record<string, string> = {};
  train = $state.raw<TrainSel | null>(null);
  // Bus and trolley stops (stops.ts), drawn from zoom 15 once the map has loaded their index. busStop: the
  // tapped one (an index into stopIx.s), whose card shows its lines and live arrivals.
  stopIx = $state.raw<TripIndex | null>(null);
  busStop = $state<number | null>(null);
  // «Λάθος θέση;» of the stop card (stopfix.ts): the stop being placed and where the user's pin is now [lat, lon].
  stopFix = $state.raw<{ id: string; name: string; from: [number, number] } | null>(null);
  stopFixAt = $state.raw<[number, number] | null>(null);
  // Starred bus lines (native ids): a chip row under the search, to show several at once.
  favorites = $derived(busFavIds(this.favs));
  // Stop alert: the planner's lines that are still picked (a line taken off the map stops alerting; put
  // back, it alerts again until the alert ends); null once over. hits: arrivals shown until dismissed.
  // A push alert keeps all its lines (the bot watches them) and is kept through a reload.
  private alertSpec = $state.raw<StopAlert | null>(stored("pushAlert", null, isPushAlert));
  alert = $derived.by((): StopAlert | null => {
    const a = this.alertSpec;
    const lines = a?.push ? a.lines : a?.lines.filter(l => this.selected.includes(l.line)) ?? [];
    if (!a || !lines.length || (!a.rep && this.serverNow / 1000 > a.until)) return null;
    return lines.length === a.lines.length ? a : { ...a, lines };
  });
  // Today's timetable of a leave alert's lines, the fallback for its countdown when no bus has a GPS fix.
  private alertSchedules = $state.raw<Record<string, Schedule | null>>({});
  // The live leave estimate of the alert (alerts.ts), for «Φύγε σε …′» / «Φύγε τώρα» in its state.
  alertLeave = $derived.by(() => {
    const a = this.alert;
    return a?.kind === "leave"
      ? leaveEstimateForAlert(a, this.live, this.statics, this.serverTick / 1000, this.alertSchedules)
      : null;
  });
  hits = $state.raw<ShownHit[]>([]);
  private railSpec = $state.raw<RailAlert | null>(stored("railAlert", null, isRailAlert));
  get railAlert(): RailAlert | null { return this.railSpec && this.serverNow / 1000 <= this.railSpec.until ? this.railSpec : null; }
  private hitId = 0;
  private alertsStarted = false;
  // The trip planner's start and end ([lat, lon]), marked on the map while the planner is open.
  tripEnds = $state.raw<{ from: [number, number]; to: [number, number] } | null>(null);
  // The stops of the trip picked in the planner: where to get on, change and get off ([lat, lon]).
  tripStops = $state.raw<{ at: [number, number]; name: string }[]>([]);
  // The planner's timed trip (/v2/plan, plan.ts) on the map: rides in their line's colour, walks dotted.
  tripPlan = $state.raw<FeatureCollection<LineString> | null>(null);
  // Previewed planner step, used to dim other trip legs before Follow mode starts.
  tripPreviewLeg = $state<number | null>(null);
  setTripPreviewLeg(n: number | null) { this.tripPreviewLeg = n; }

  // Set by MapView: frame the given lines once their shapes are loaded; bring a point ([lon, lat]) into view.
  fit: (ids: string[]) => void = () => {};
  flyTo: (at: [number, number]) => void = () => {};
  // Set by MapView: find me (the browser asks for the permission when it must) and follow.
  locate: () => void = () => {};
  // MapView: moves the view to a city's centre.
  showCity: (c: CityId) => void = () => {};
  fitPoints: (pts: [number, number][]) => void = () => {};

  private clock = new ClockOffset();
  private pollers = new Map<string, LinePoller>();
  // The lines the planner put on the map (showTrip): they leave with the trip when it is closed or cleared.
  private tripPicked: string[] = [];
  markTripPick(id: string) { if (!this.tripPicked.includes(id)) this.tripPicked.push(id); }
  private cityPoller: LinePoller<CityLive> | null = null;
  private cityTiles = new CityTiles();
  private tileSeq = 0;               // only the last view change publishes
  private tileCtrl: AbortController | null = null;   // the view change in flight
  private tileRetryAt = -Infinity;    // after a failed view change, the poller does the retrying
  private mapMoving = false;          // between the map's movestart and the view it reports once it rests
  private refreshHeld = new Set<() => void>();   // scheduled refreshes that wait for the map to rest
  private noticeTimer: ReturnType<typeof setTimeout> | undefined;

  lineInfo = $derived(new Map(this.lines.map(l => [l.id, l])));

  // The cards open over the map (cards.ts): the top one shows. A map tap starts a new stack, a tap in a
  // card pushes, and the browser's Back pops one. Today's cards still read /v1 data: show() sets the
  // field each one reads (legacy.ts) from the top card.
  stack = $state.raw<Card[]>([]);
  // «Στάσεις και οχήματα στην περιοχή» (AreaPanel): the stops and live vehicles of the map view, as a list
  // alongside the map. Hidden while a card or a place is open; kept, so closing the card brings the list back.
  areaOpen = $state(false);
  areaShown = $derived(this.areaOpen && this.stack.length === 0 && !this.selectedPlace);
  // The last view the map reported (tiles.View); also set by AreaPanel around the city centre when there is no
  // map (no WebGL, or still loading), so the list works without one.
  mapView = $state.raw<View | null>(null);
  // The row pressed in the area list (focused again when the list returns) and whether the next card takes the
  // keyboard focus (cardFocus.ts). Both are one-shot plain fields.
  areaRow: string | null = null;
  focusCard = false;
  openArea() {
    this.closeCards();
    this.selectedPlace = null;
    this.favsOpen = this.nearOpen = false;
    this.areaRow = null;
    this.areaOpen = true;
  }
  // Focus set by a card is temporary. Keep the previous focus so a trip's focus survives
  // while a card is open and is restored when the card closes.
  private cardFocus = new Map<string, string[] | null>();
  // Trains and stations on the map: the rider's choice, but not while a bus or a bus line is open.
  railAside = $derived(railStepsAside(this.stack.at(-1), isBusId));
  railShown = $derived(this.trainsOn && !this.railAside);
  // Studying a route on the map (a planned trip or one being followed): it reads alone. The rider's
  // switches (city, trains, rail tracks, municipal, speed) are kept and come back when the trip is left.
  tripFocus = $derived(this.tripPlan != null || this.tripFollow != null);
  // A line-built trip from the planner (its lines are the picks): the planner's route keeps its lines
  // and stops, while the other traffic steps aside.
  tripLineFocus = $derived(this.tripEnds != null && this.tripPlan == null && this.selected.length > 0);
  private nav: CardNav | null = null;
  private baseTitle = "";

  // The followed trip's bus lines: their live data supplies their markers; only the active ride bus is fused.
  private followBusLines = $derived.by(() => {
    const f = this.tripFollow, out: string[] = [];
    if (f) for (const l of f.it.legs) {
      if (l.kind !== "ride" || !l.line || !isBusId(l.line)) continue;
      const id = busNative(l.line);
      if (!out.includes(id)) out.push(id);
    }
    return out;
  });
  // Lines drawn in detail (routes, DOM markers): the picks plus the temporary one, or the followed bus lines.
  detailLines = $derived.by(() => {
    const base = this.tempLine && !this.selected.includes(this.tempLine) ? [...this.selected, this.tempLine] : this.selected;
    const extra = this.followBusLines.filter(id => !base.includes(id));
    return extra.length ? [...base, ...extra] : base;
  });

  // Each detail line's colour slot (lineColors.ts); a line keeps its slot while it stays.
  private slotMemo = new Map<string, number>();
  lineSlots = $derived.by(() => (this.slotMemo = assignSlots(this.detailLines, this.slotMemo)));

  // A detail line's own colour; any other line keeps its operator colour.
  lineColor(id: string): LineColor {
    const info = this.lineInfo.get(id);
    const bg = info?.color || "#3b5bdb";
    return colorOf(this.lineSlots, id) ?? { bg, fg: badgeTextColor(bg, info?.text_color) };
  }

  // The selected vehicle stays (not faded) when its trip leaves the focused direction, e.g. it turned at the
  // terminus: its open card must not say it is gone. Only a direction picked by the user lets go of it (setFocus).
  vehicles: PlacedVehicle[] = $derived(this.detailLines.flatMap(line => {
    const f = this.focus[line] ? new Set(this.focus[line]) : undefined;
    const known = new Set(Object.keys(this.statics[line]?.variants ?? {}));
    const s = this.selection, keep = s?.kind === "vehicle" && s.line === line ? s.id : null;
    return (this.live[line]?.vehicles ?? []).flatMap(v => v.id === keep ? [{ line, v, faded: false }]
      : isHidden(v.variant, f, known) ? [] : [{ line, v, faded: !!f && !(v.variant && f.has(v.variant)) }]);
  }));

  // Build the city lookup map only while a vehicle is selected, avoiding O(N) Map rebuilds on every poll.
  cityByKey = $derived(this.selection?.kind === "vehicle"
    ? new Map((this.city?.vehicles ?? []).map(v => [cityKey(v), v]))
    : null);

  // Picked lines when there are any, else the whole city.
  stats = $derived.by(() => {
    const vs: { delay_s: number | null }[] = this.selected.length || !this.cityOn ? this.vehicles.map(p => p.v) : this.city?.vehicles ?? [];
    return {
      vehicles: vs.length,
      matched: vs.filter(v => v.delay_s != null).length,
      median: median(vs.flatMap(v => (v.delay_s == null ? [] : [v.delay_s]))),
    };
  });

  // Server time in ms, corrected for client clock skew; ticks every second while tab is visible.
  serverNow = $derived(this.now + this.clock.ms);
  // Coarser clocks so minute-granularity UI (timetables, disruptions, ETA rows) does not recompute every second.
  serverTick = $derived(Math.floor(this.serverNow / 15_000) * 15_000);
  serverMinute = $derived(Math.floor(this.serverNow / 60_000) * 60_000);
  // The same, read continuously (animation frames).
  serverMs = () => Date.now() + this.clock.ms;

  // Detail lines with data are drawn as DOM markers, so the city layer leaves them out. Until a
  // line's data arrives its vehicles stay on the city layer. Memoized by key so a normal live poll
  // never produces a fresh Set reference and triggers a full-city fleet rebuild.
  private cityExcludeKey = $derived(this.detailLines.filter(l => this.live[l]).join("|"));
  cityExclude = $derived(new Set(this.cityExcludeKey ? this.cityExcludeKey.split("|") : []));

  // Seconds since the oldest selected line was updated; null before any data.
  oldestAge = $derived.by(() => {
    const ts = this.selected.flatMap(l => (this.live[l] ? [this.live[l].updated_at] : []));
    return ts.length ? this.serverNow / 1000 - Math.min(...ts) : null;
  });

  newestUpdate = $derived.by(() => {
    const ts = this.selected.flatMap(l => (this.live[l] ? [this.live[l].updated_at] : []));
    return ts.length ? Math.max(...ts) : null;
  });

  selectedVehicle = $derived.by(() => {
    const s = this.selection;
    if (s?.kind !== "vehicle") return null;
    // From the visible vehicles: one hidden by a direction focus has no card or highlight.
    return this.vehicles.find(p => p.line === s.line && p.v.id === s.id) ?? null;
  });

  // The selected vehicle on the city layer: the info card uses it until its line's data arrives.
  selectedCity = $derived.by((): CityVehicle | null => {
    const s = this.selection;
    return s?.kind === "vehicle" ? this.cityByKey?.get(cityKey(s)) ?? null : null;
  });

  // The variant to emphasise on the map, from a clicked vehicle or route.
  highlight = $derived.by((): { line: string; variant: string } | null => {
    const s = this.selection;
    if (s?.kind === "route") return s;
    const sv = this.selectedVehicle;
    if (sv) return sv.v.variant ? { line: sv.line, variant: sv.v.variant } : null;
    const c = this.selectedCity;   // its line's data is still loading
    return c?.variant ? { line: c.line, variant: c.variant } : null;
  });

  init() {
    const ids = selectionIds(location.search);
    const linkedCard = cardFromUrl(location.pathname, location.search);
    this.tripBoth = tripFromUrl(location.search);
    this.linked = ids.length > 0 || !!linkedCard || !!this.tripBoth;
    this.cityLocked = cityInUrl(location.pathname, location.search);
    // A hand pick set this just before the reload; one-shot.
    try {
      this.cityPicked = sessionStorage.getItem("cityPicked") === "1";
      sessionStorage.removeItem("cityPicked");
      // A city chosen from the search suggestions brings search back in the new city.
      if (sessionStorage.getItem("searchResume") === "1") {
        sessionStorage.removeItem("searchResume");
        this.finder = "all";
      }
    } catch { this.cityPicked = false; }
    this.cityId = pageCityOf(location.pathname, location.search, stored<unknown>("city", null, () => true));
    store("city", this.cityId);
    this.selected = ids.slice(0, MAX_LINES);
    this.linkedLines = ids.length > 0;
    if (ids.length > MAX_LINES)
      this.say(`Ο σύνδεσμος είχε ${ids.length} γραμμές. Έως ${MAX_LINES} ταυτόχρονα: έμεινε έξω ${ids.slice(MAX_LINES).join(", ")}.`);
    // Not document.title: a prerendered stop or line page (scripts/seo.ts) has the card in its title already.
    this.baseTitle = `Στάσεις · ${CITIES[this.cityId].name}`;
    this.nav = new CardNav(history, s => {
      const previous = this.stack.at(-1);
      const next = s[s.length - 1];
      if (previous && (!next || this.cardLine(previous) !== this.cardLine(next))) this.clearCardFocusFor(previous);
      this.stack = s;
      this.show(next ?? null);
    },
      s => withPageExtras(pageUrl(this.cityId, s[s.length - 1] ?? null, this.selected), location.search, location.hash));
    addEventListener("popstate", e => this.nav?.popped(e.state));
    addEventListener("online", () => this.backOnline());
    addEventListener("offline", () => { this.browserOnline = false; this.reconnecting = false; });
    document.addEventListener("keydown", e => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest?.("input, textarea, select, [contenteditable=true]") || this.finder || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      this.finder = "all";
    });
    const display = displayFromUrl(location.search);
    if (display) { this.displayMode = display; store("displayMode", display); }
    this.simpleMap = ids.length > 0;
    this.nav.start(linkedCard);
    for (const id of this.selected) this.startLine(id);
    void Promise.allSettled(this.selected.map(id => fetchLineStatic(id))).then(() => { if (!this.stack.length) this.fit(this.selected); });   // a linked card frames its own
    this.loadLines();
    void this.refreshStatus();
    if (this.cityOn) this.startCity();
    this.loadMetro();
    if (this.municipalOn) this.loadMunicipal();
    this.startTrains();
    void this.loadDisruptions();
    setInterval(() => { if (!document.hidden) void this.loadDisruptions(); }, DISRUPTIONS_EVERY_MS);
    setInterval(() => { if (!document.hidden) this.now = Date.now(); }, 1000);
    setInterval(() => { if (!document.hidden) void this.refreshStatus(); }, STATUS_EVERY_MS);
    document.addEventListener("visibilitychange", () => {
      this.now = Date.now();
      for (const p of this.pollers.values()) p.visibilityChanged();
      this.cityPoller?.visibilityChanged();
      if (!document.hidden) {
        this.catchUpTripRemind();
        if (Date.now() - this.lastTrainStartAt >= 15_000) this.startTrains();
        void this.loadDisruptions();
      }
    });
  }

  toggleLine(id: string) {
    this.tripPicked = this.tripPicked.filter(x => x !== id);   // toggled by hand: the rider's line now
    if (id === this.tempLine) {
      // Picking the line shown from the city layer: it stays, now as a pick.
      const next = toggle(this.selected, id);
      if (next === this.selected) return this.say("Έως 5 γραμμές ταυτόχρονα. Αφαίρεσε μία για να προσθέσεις άλλη.");
      this.tempLine = null;
      this.selected = next;
      this.writeUrl();
      return;
    }
    const next = toggle(this.selected, id);
    if (next === this.selected) {
      this.say("Έως 5 γραμμές ταυτόχρονα. Αφαίρεσε μία για να προσθέσεις άλλη.");
      return;
    }
    this.selected = next;
    this.writeUrl();
    if (next.includes(id)) {
      this.frameSelection = true;
      this.startLine(id);
      void fetchLineStatic(id).then(() => this.fit([id]), () => {});
    } else {
      if (this.selection?.line === id) this.selection = null;
      this.closeLine(id);
    }
  }

  // Stop a line and forget its data: reopened, it must not show (or hide city vehicles behind)
  // an old copy. The poller is kept, so its pacing survives. A followed trip's bus line stays polled
  // and keeps its live data so its onboard marker remains available while the card is closed.
  private closeLine(id: string) {
    this.setFocus(id, null);
    if (!this.followStarted.has(id)) {
      this.pollers.get(id)?.stop();
      this.empty.delete(id);
      const { [id]: _, ...rest } = this.live;
      this.live = rest;
    }
    if (!this.selected.includes(id) && this.tempLine !== id && !this.followStarted.has(id)
      && !this.alert?.lines.some(l => l.line === id)) this.dropStatic(id);
  }

  private dropStatic(id: string) {
    if (!(id in this.statics)) return;
    const { [id]: _, ...rest } = this.statics;
    this.statics = rest;
  }

  // Keep the static route files of the lines on the map (and alert lines); free the rest after a trip or a close.
  private pruneStatics() {
    const keep = new Set<string>([...this.selected, ...(this.tempLine ? [this.tempLine] : []), ...this.followStarted,
      ...(this.alert?.lines.map(l => l.line) ?? [])]);
    for (const id of Object.keys(this.statics)) if (!keep.has(id)) this.dropStatic(id);
  }

  setCityOn(on: boolean) {
    store("cityOn", on);
    this.applyCity(on);
    if (on && this.favOnlyActive) this.setFavOnly(false);   // the layer asked for: not favourites only any more
  }

  private applyCity(on: boolean) {
    this.cityOn = on;
    if (on) this.startCity();
    else {
      this.cityPoller?.stop();
      this.tileSeq++;   // a late answer must not show
      this.tileCtrl?.abort();
      if (this.tempLine && this.selection?.line === this.tempLine) this.clearSelection();
    }
  }

  // A map tap: a new stack with this card. A tap in a card: the card goes on top.
  open(c: Card, opts?: { frame?: boolean }) {
    this.frameSelection = this.autoFrame || (opts?.frame ?? true);
    this.nav?.open(c);
  }
  push(c: Card, opts?: { frame?: boolean }) { this.frameSelection = this.autoFrame || (opts?.frame ?? false); this.nav?.push(c); }
  back() { this.frameSelection = this.autoFrame; this.nav?.back(); }
  closeCards() {
    this.tripPreviewLeg = null;
    this.frameSelection = this.autoFrame;
    for (const line of [...this.cardFocus.keys()]) this.clearCardFocus(line);
    this.nav?.close();
  }
  // Swaps the top card for another in the same history entry (a line card's direction).
  replaceTop(c: Card, opts?: { frame?: boolean }) { this.frameSelection = this.autoFrame || (opts?.frame ?? false); this.nav?.replaceTop(c); }

  // A train's card, from what its feed says about it.
  cardOfTrain(sel: TrainSel): Card {
    if (sel.kind === "metro") {
      const v = this.stasyTrains.find(t => t.trip === sel.id);
      return trainCard(sel, v?.line ?? "", v ? `${v.line} → ${v.headsign}` : "Συρμός", this.stasyRunIds[sel.id]);
    }
    return trainCard(sel, this.suburbanTrains.find(t => t.train === sel.id)?.corridor ?? "", `Προαστιακός ${sel.id}`);
  }

  // Names the top card (the back button and the page title) once its data is in.
  retitle(title: string) {
    if (!this.nav) return;
    this.nav.retitle(title);
    this.stack = this.nav.stack;
    document.title = `${title} · ${this.baseTitle}`;
  }

  private isTop = (c: Card) => { const t = this.stack[this.stack.length - 1]; return !!t && sameCard(t, c); };

  // Shows the top card through the field its card reads; null: no card.
  private show(c: Card | null) {
    if (typeof document !== "undefined") document.title = c ? `${cardTitle(c)} · ${this.baseTitle}` : this.baseTitle;
    const l = c && legacyOf(c);
    this.metroStation = this.railStation = this.train = this.busStop = this.railLine = null;
    if (c) { this.selectedPlace = null; this.addressPin = null; }
    this.pendingStation = null;
    if (l?.kind !== "bus-vehicle" && l?.kind !== "route") this.clearSelection();
    if (!c || !l) return;
    switch (l.kind) {
      case "bus-vehicle": {
        if (!c.title) this.retitle(`${l.line} · ${l.id}`);
        // A direction shown from another card must not hide the vehicle (Back from its other direction).
        const f = this.focus[l.line], k = cityKey(l), v = this.live[l.line]?.vehicles.find(x => x.id === l.id)
          ?? (this.cityByKey ? this.cityByKey.get(k) : this.city?.vehicles.find(x => cityKey(x) === k));
        if (f && v?.variant && !f.includes(v.variant)) this.setFocus(l.line, null);
        return this.selectCityVehicle(l.line, l.id);
      }
      case "route": return this.showRoute(c, l.line, l.variant, l.dir);
      case "bus-stop":
        void this.loadStops().then(ix => {
          // No index (offline): the card shows from the stop's board alone.
          if (!ix || !this.isTop(c)) return;
          const i = stopIndex(ix, l.code);
          if (i < 0) return this.notFound("Η στάση δεν βρέθηκε.");
          this.busStop = i;
          if (!c.title) this.retitle(ix.s[i][0]);
        });
        return;
      case "station":
        if (l.name) this.metroStation = l.name;
        else { this.pendingStation = { folded: l.folded, mode: l.mode }; this.findStation(); }
        return;
      case "rail-station": {
        this.railStation = l.id;
        this.loadSuburban();   // its pin needs the stations, also with the trains off
        const name = this.suburban?.stations.find(s => s.id === l.id)?.name;
        if (!c.title && name) this.retitle(name);
        return;
      }
      case "train": this.train = l.sel; return;
      case "rail-line": this.railLine = l.line; return;
    }
  }

  // A station from a link knows only its folded id (and mode): found once the metro data is in.
  private pendingStation = $state<{ folded: string; mode?: "metro" | "tram" } | null>(null);
  // Shared station links carry the canonical hyphenated STASY id and mode; resolve them through stationCard.
  private findStation() {
    const want = this.pendingStation;
    if (!want || !this.metro) return;
    const wantKey = fold(want.folded).split(/[\s/-]+/).filter(Boolean).join("-");
    const wantId = want.mode ? `stasy:${wantKey}-${want.mode}` : null;
    const s = this.metro.stations.find(st => {
      const id = stationCard(st.name, st.lines).id;
      if (wantId) return id === wantId;
      return id === `stasy:${wantKey}-metro` || id === `stasy:${wantKey}-tram`;
    }) ?? (want.mode ? this.metro.stations.find(st => {
      const servesMode = want.mode === "tram"
        ? st.lines.some(l => l.startsWith("T"))
        : st.lines.some(l => l.startsWith("M"));
      return servesMode && stasyKey(st.name, want.mode!) === wantId;
    }) : undefined);
    this.pendingStation = null;
    if (s) { this.metroStation = s.name; this.retitle(s.name); }
    else this.notFound("Ο σταθμός δεν βρέθηκε.");   // pending: its card is still the top one (show() clears it)
  }

  // A bus line's card: one direction drawn, the line shown for a while if it is not a pick. Without a
  // variant (a link), the line's first one.
  private showRoute(c: Card, line: string, variant?: string, dir?: 0 | 1) {
    if (this.tempLine !== line) {
      this.dropTemp();
      if (!this.selected.includes(line)) { this.tempLine = line; this.startLine(line); }
    }
    if (variant) {
      // From a vehicle's card too: the map steps back to the whole line, with its other vehicles.
      this.selection = { kind: "route", line, variant };
      void fetchLineStatic(line).then(() => { if (this.isTop(c) && this.frameSelection) this.fit([line]); }, () => {});
      return;
    }
    void fetchLineStatic(line).then(st => {
      const v = directionGroups(st)[dir ?? 0]?.variants[0] ?? Object.keys(st.variants)[0];
      if (v && this.isTop(c)) { this.selection = { kind: "route", line, variant: v }; if (this.frameSelection) this.fit([line]); }
    }, (e: { status?: number }) => { if (e?.status === 404 && this.isTop(c)) this.notFound(`Άγνωστη γραμμή: ${line}.`); });
  }

  // A station tapped on the map (null: none). Its card replaces a vehicle's or route's.
  selectStation(name: string | null) {
    if (name) { this.clearSelection(); this.railStation = this.train = this.busStop = this.railLine = null; }
    this.metroStation = name;
  }

  // A suburban station tapped on the map (its id; null: none). Its card replaces any other.
  selectRailStation(id: string | null) {
    if (id) { this.clearSelection(); this.metroStation = this.train = this.busStop = this.railLine = null; }
    this.railStation = id;
  }

  // A bus stop tapped on the map (its index in stopIx; null: none). Its card replaces any other.
  selectBusStop(i: number | null) {
    if (i != null) { this.clearSelection(); this.metroStation = this.railStation = this.train = this.railLine = null; }
    this.busStop = i;
  }

  // The stop index (public/trips.json, shared with the planner), loaded once it is needed; null after a
  // failure (the next call tries again).
  loadStops(): Promise<TripIndex | null> {
    if (this.stopIx) return Promise.resolve(this.stopIx);
    // The accents of the names (nearby.ts titleCase) come with it, so the «Κοντά σου» list shows them from the start.
    return Promise.all([loadTripIndex(), loadAccents()]).then(([ix]) => (this.stopIx = ix), () => null);
  }

  // A line tapped on a stop's card: shown for a while (as a city vehicle's line is) on its variants
  // through the stop, with the given bus selected, or else the route of the first variant.
  // Goes on the stack: the bus's card, else the line's.
  openLineAt(line: string, variants: string[], vehicle?: string) {
    if (variants.length) this.setCardFocus(line, variants);
    this.push(vehicle ? busVehicleCard(line, vehicle) : variants.length ? routeCard(line, variants[0]) : { kind: "line", id: busId(line), title: line });
  }

  setTheme(t: Theme) {
    this.theme = t;
    store("theme", t);
  }
  setDisplayMode(m: DisplayMode) {
    this.displayMode = m;
    store("displayMode", m);
    this.skipStartup = true;
    this.simpleMap = false;
    this.nearOpen = false;
    this.choosingCity = false;
    this.favsOpen = false;
    this.areaOpen = false;
  }

  private setFavs(f: Favs) {
    this.favs = f;
    store(favKey(this.cityId), f);
  }
  toggleFavorite(id: string) { this.toggleFavLine({ id: busId(id), label: id }); }
  toggleFavStop(s: FavStop) { this.setFavs(toggleStop(this.favs, s)); }
  toggleFavLine(l: FavLine) { this.setFavs(toggleFavLineIn(this.favs, l)); }
  isFavStop = (id: string) => this.favs.stops.some(s => s.id === id);
  isFavLine = (id: string) => this.favs.lines.some(l => l.id === id);

  // Service disruptions (/v2/alerts); a failed load keeps the last list. The strikes closed by the user, by alert id.
  disruptions = $state.raw<Disruption[]>([]);
  closedStrikes = $state.raw<string[]>(stored<string[]>("strikesClosed", [], v => Array.isArray(v) && v.every(x => typeof x === "string")));
  async loadDisruptions() {
    if (!this.rail) return;
    const r = await fetchV2Alerts();
    if (r.status === 200) this.disruptions = parseAlerts(r.body);
  }
  closeStrike(id: string) {
    // Only the ids still listed are kept, so the list does not grow.
    this.closedStrikes = [...this.closedStrikes.filter(x => this.disruptions.some(a => a.id === x)), id];
    store("strikesClosed", this.closedStrikes);
  }
  // ★ shows the panel: over an open card it closes the cards (the panel shows when none is open), else it toggles.
  toggleFavs() {
    this.nearOpen = false;
    this.areaOpen = false;
    this.selectedPlace = null;
    this.addressPin = null;
    if (this.stack.length) { this.closeCards(); this.favsOpen = true; return; }
    this.favsOpen = !this.favsOpen;
  }

  // Opens a searched place on the map: centres and pins it (stopPin), loads the stop index for nearby stops.
  openPlace(p: Place, opts?: { frame?: boolean }) {
    if (this.stack.length) this.closeCards();
    this.frameSelection = opts?.frame ?? true;
    this.favsOpen = false;
    this.nearOpen = false;
    this.addressPin = null;
    this.savePlaceAfterPin = null;
    // Search suggestions add the category to the hint; retain the stored address itself.
    this.selectedPlace = this.savedPlaces.find(s => placeKey(s.place) === placeKey(p))?.place ?? p;
    void this.loadStops();
  }

  // fly: also move the map there (a hand pick); a location fix moves the map itself.
  // A new city is a new page: every cache and the API base belong to one city, so reload on the city's URL.
  setCity(c: CityId, fly = true) {
    if (c !== this.cityId) {
      store("city", c);
      if (fly) { try { sessionStorage.setItem("cityPicked", "1"); } catch { /* private mode */ } }
      if (this.finder) { try { sessionStorage.setItem("searchResume", "1"); } catch { /* private mode */ } }
      if (typeof location !== "undefined") location.replace(cityUrl(c));
      return;
    }
    if (fly) this.showCity(c);
  }
  get cityInfo() { return CITIES[this.cityId]; }
  // Metro, tram, Proastiakos, municipal buses and OASA alerts: Athens only.
  private get rail() { return CITIES[this.cityId].rail; }

  // «Αλλαγή πόλης» (desktop panel icon, phone Settings row): the city picker sheet over the map.
  openCityPicker() {
    this.closeCards();
    this.selectedPlace = null;
    this.finder = null;
    this.favsOpen = false;
    this.areaOpen = false;
    this.nearOpen = true;
    this.choosingCity = true;
  }
  // «Κοντά σου» opens over the bare map only: an open card stays as it is.
  showNear(chooseCity = false) {
    this.choosingCity = chooseCity;
    this.areaOpen = false;
    if (this.stack.length) return;
    this.favsOpen = false;
    this.nearOpen = true;
  }
  nearShown = $derived(this.nearOpen && !this.favsOpen && this.stack.length === 0 && !this.selectedPlace);
  // The stop groups near the user, nearest first; the city layer keeps the lines of the nearest ones and dims the rest.
  nearGroups = $derived(this.stopIx && this.nearAt ? nearbyGroups(this.stopIx, this.nearAt, { radiusM: 600, max: 8 }) : []);
  nearFocus = $derived(this.nearShown && !this.choosingCity && this.nearGroups.length ? focusLines(this.nearGroups) : null);

  setFavOnly(on: boolean) {
    if (on && !this.favOnly) this.favAsked = true;
    this.favOnly = on;
    store("favOnly", on);
  }
  dismissFavHint() {
    this.favHintSeen = true;
    store("favHintSeen", true);
  }

  // Favourites only is in force: it is on and there is a favourite bus line to show.
  get favOnlyActive(): boolean { return this.favOnly && this.favorites.length > 0; }

  // The page opened on a ?l= link: at start its lines win over the stored favourites (init sets it, the first
  // applyFavOnly with the lines loaded clears it).
  linkedLines = false;
  // The favourite bus lines as last applied while favourites only was in force; null while it was not.
  private favShown: string[] | null = null;
  // The user turned favourites only on by hand (setFavOnly): the picks become the favourite lines only.
  private favAsked = false;

  // Puts the map in line with favOnly: the city layer off and the favourite bus lines picked, or the layer back as
  // the user left it. The App calls it at start, once the lines are loaded, and when favOnly or the favourites change.
  // A ★ adds its line and an unstar removes it; the other picks (from a link, a search) stay. Only a hand switch
  // to «Αγαπημένα», or a start without picks, makes the picks the favourites only.
  applyFavOnly() {
    if (!this.favOnlyActive) {
      // The last ★ removed: its line leaves the map like any other unstarred one.
      const gone = (this.favShown ?? []).filter(id => !this.favorites.includes(id) && this.selected.includes(id));
      for (const id of gone) this.dropPick(id);
      if (gone.length) {
        this.selected = this.selected.filter(id => !gone.includes(id));
        this.writeUrl();
      }
      this.favShown = null;
      this.favAsked = false;
      if (this.lines.length) this.linkedLines = false;   // the link's moment is over: a later ★ adds its line
      const want = stored("cityOn", true, isBool);
      if (want !== this.cityOn) this.applyCity(want);
      return;
    }
    if (this.cityOn) this.applyCity(false);
    if (!this.lines.length) return;   // the favourites are known once the lines are loaded
    const known = this.favorites.filter(id => this.lineInfo.has(id));
    const prev = this.favShown, linked = this.linkedLines, asked = this.favAsked;
    this.favShown = known;
    this.linkedLines = false;
    this.favAsked = false;
    if (asked || (prev === null && !linked && !this.selected.length)) return this.pickFavsOnly(known);
    // A link at start: its lines stay as they are, the favourites are not added on top.
    const before = prev ?? (linked ? known : []);
    const drop = before.filter(id => !known.includes(id) && this.selected.includes(id));
    for (const id of drop) this.dropPick(id);
    const kept = this.selected.filter(id => !drop.includes(id));
    const add = known.filter(id => !before.includes(id) && !kept.includes(id));
    const fit = add.slice(0, Math.max(0, MAX_LINES - kept.length));
    if (this.tempLine && fit.includes(this.tempLine)) this.tempLine = null;   // now a pick
    if (fit.length || drop.length) {
      this.selected = [...kept, ...fit];
      this.writeUrl();
    }
    for (const id of fit) this.startLine(id);
    if (fit.length) void Promise.allSettled(fit.map(id => fetchLineStatic(id))).then(() => this.fit(fit));
    if (fit.length < add.length) this.say("Έως 5 γραμμές ταυτόχρονα. Αφαίρεσε μία για να προσθέσεις άλλη.");
  }

  // A pick leaves the map; the line of an open card stays on it as the card's own line until the card closes.
  private dropPick(id: string) {
    if (this.stack.length && this.selection?.line === id && !this.tempLine) this.tempLine = id;
    else { if (this.selection?.line === id) this.selection = null; this.closeLine(id); }
  }

  // The picks become the favourite bus lines only (the first MAX_LINES); a line shown from a card stays while it is open.
  private pickFavsOnly(known: string[]) {
    const want = known.slice(0, MAX_LINES);
    for (const id of this.selected) if (!want.includes(id)) this.dropPick(id);
    if (this.tempLine && want.includes(this.tempLine)) this.tempLine = null;   // now a pick
    else if (this.tempLine && !this.stack.length) this.clearSelection();
    const kept = this.selected.filter(id => want.includes(id)), add = want.filter(id => !kept.includes(id));
    this.selected = [...kept, ...add];
    this.writeUrl();
    for (const id of add) this.startLine(id);
    if (add.length) void Promise.allSettled(add.map(id => fetchLineStatic(id))).then(() => this.fit(add));
    if (known.length > want.length)
      this.say(`Έως ${MAX_LINES} γραμμές ταυτόχρονα: έδειξα ${want.length} από τις ${known.length} αγαπημένες.`);
  }

  // Add every starred line to the picks, as many as fit, and frame them together.
  showFavorites() {
    const add = this.favorites.filter(id => this.lineInfo.has(id) && !this.selected.includes(id));
    const fit = add.slice(0, MAX_LINES - this.selected.length);
    if (fit.length) {
      if (this.tempLine && fit.includes(this.tempLine)) this.tempLine = null;   // now a pick
      this.selected = [...this.selected, ...fit];
      this.writeUrl();
      for (const id of fit) this.startLine(id);
      void Promise.allSettled(fit.map(id => fetchLineStatic(id))).then(() => this.fit(fit));
    }
    if (fit.length < add.length)
      this.say(`Έως ${MAX_LINES} γραμμές ταυτόχρονα: έδειξα ${fit.length} από τις ${add.length} αγαπημένες.`);
  }

  // A trip from the planner replaces the picks: its first 5 lines, each shown only on the variants
  // that make the trip. Returns the lines left out. An empty trip changes nothing.
  private tripGen = 0;
  // keepAlert: the same trip shown otherwise (one of its lines, all again); the alert stays while its lines stay.
  showTrip(lines: { id: string; variants: string[] }[], keepAlert = false): string[] {
    if (!lines.length) return [];
    this.tripPlan = null;
    const keep = lines.slice(0, MAX_LINES), ids = keep.map(l => l.id), left = lines.slice(MAX_LINES).map(l => l.id);
    if (!keepAlert || this.alert?.lines.some(l => !ids.includes(l.line))) this.setAlert(null);   // a new trip: the old alert no longer fits
    this.closeCards();   // the trip replaces any card (its fields clear once the move lands)
    this.metroStation = this.railStation = this.train = this.busStop = this.railLine = null;
    this.selectedPlace = null;
    this.addressPin = null;
    this.selection = null;
    if (this.tempLine && ids.includes(this.tempLine)) this.tempLine = null;   // now a pick
    this.dropTemp();
    for (const id of this.selected) if (!ids.includes(id)) this.closeLine(id);
    const added = ids.filter(id => !this.selected.includes(id));
    this.selected = ids;
    this.tripPicked = ids;
    this.pruneStatics();
    this.writeUrl();
    for (const id of added) this.startLine(id);
    for (const l of keep) this.setFocus(l.id, l.variants);
    const gen = ++this.tripGen;
    void Promise.allSettled(ids.map(id => fetchLineStatic(id))).then(() => { if (gen === this.tripGen) this.fit(ids); });
    if (left.length) this.say(`Έως ${MAX_LINES} γραμμές ταυτόχρονα. Εκτός: ${left.join(", ")}.`);
    return left;
  }

  // A timed trip from the planner replaces the picks: no line in detail, only the trip's own path.
  showPlan(fc: FeatureCollection<LineString>) {
    this.tripPreviewLeg = null;
    this.setAlert(null);
    this.closeCards();
    this.metroStation = this.railStation = this.train = this.busStop = this.railLine = null;
    this.selectedPlace = null;
    this.addressPin = null;
    this.selection = null;
    this.dropTemp();
    for (const id of this.selected) this.closeLine(id);
    this.selected = [];
    this.tripPicked = [];
    this.pruneStatics();
    this.writeUrl();
    ++this.tripGen;   // a fit still waiting for the lines of an older trip must not move the map
    this.tripPlan = fc;
  }

  // Leave a planned or followed trip: its path, stop pins, ends and any planner-chosen lines leave the map.
  clearTrip() {
    this.tripPreviewLeg = null;
    this.tripStops = [];
    this.tripPlan = null;
    this.tripEnds = null;
    if (this.tripFollow) {
      this.tripFollow = null;
      this.tripRerouteUndo = null;
      this.syncFollowLines(null);
    }
    this.dropTripLines();
  }

  // The lines the planner put on the map leave it; the rider's own picks stay.
  dropTripLines() {
    const picked = this.tripPicked;
    this.tripPicked = [];
    const drop = picked.filter(id => this.selected.includes(id));
    if (drop.length) {
      this.selected = this.selected.filter(id => !drop.includes(id));
      for (const id of drop) this.closeLine(id);
      this.writeUrl();
      this.pruneStatics();
    }
  }

  constructor() {
    if (this.alertSpec) this.setAlert(this.alertSpec);   // a push alert from before the reload
    void retryStops();   // stops of push alerts the server did not confirm
    this.restoreEveningReminder();
    this.restoreTripRemind();
  }

  // A newer explicit reminder choice bumps the revision; a poll's automatic update checks it first.
  setEveningReminder(r: LeaveReminder | null, ifCurrent?: (cur: LeaveReminder | null) => boolean): boolean {
    if (ifCurrent && !ifCurrent(this.eveningReminder)) return false;
    if (!ifCurrent) this.eveningReminderRev++;
    this.eveningReminder = r;
    if (r) store(eveningReminderKey(this.cityId), r);
    else { try { localStorage.removeItem(eveningReminderKey(this.cityId)); } catch { /* private mode */ } }
    this.scheduleEveningReminder();
    return true;
  }

  // «Πες μου πότε να ξεκινήσω»: one armed reminder for the trip; it fires at `at` (unix seconds).
  setTripRemind(r: TripRemind | null) {
    clearTimeout(this.tripRemindTimer);
    this.tripRemindTimer = undefined;
    this.tripRemind = r;
    if (r) store("tripRemind", r);
    else { try { localStorage.removeItem("tripRemind"); } catch { /* private mode */ } }
    if (r) this.armTripRemind(r);
  }
  private armTripRemind(r: TripRemind) {
    const wait = Math.max(0, r.at * 1000 - this.serverMs());
    if (wait <= 0) this.fireTripRemind(r);
    else this.tripRemindTimer = setTimeout(() => this.fireTripRemind(r), wait);
  }
  private fireTripRemind(r: TripRemind) {
    if (this.tripRemind?.key !== r.key) return;
    clearTimeout(this.tripRemindTimer);
    this.tripRemindTimer = undefined;
    this.tripRemind = null;
    try { localStorage.removeItem("tripRemind"); } catch { /* private mode */ }
    this.tripReminded = { key: r.key, text: r.text };
    this.say(`Ώρα να ξεκινήσεις! ${r.text}`);
    try {
      if (typeof Notification !== "undefined" && Notification.permission === "granted")
        new Notification("Ώρα να ξεκινήσεις", { body: r.text });
    } catch { /* no notifications */ }
  }
  // A reminder whose time passed while the tab was hidden fires as soon as it shows again.
  catchUpTripRemind() {
    const r = this.tripRemind;
    if (r && this.serverMs() >= r.at * 1000) this.fireTripRemind(r);
  }
  private restoreTripRemind() {
    const r = stored<unknown>("tripRemind", null, isTripRemind);
    if (!r) return;
    this.tripRemind = r as TripRemind;
    this.armTripRemind(r as TripRemind);
  }
  clearTripReminded() { this.tripReminded = null; }

  // Keep the followed trip's bus lines polled (live vehicles for the onboard marker) and their static files loaded.
  private syncFollowLines(f: TripFollow | null) {
    const want = new Set<string>();
    if (f) for (const l of f.it.legs) if (l.kind === "ride" && l.line && isBusId(l.line)) want.add(busNative(l.line));
    for (const id of [...this.followStarted]) {
      if (want.has(id)) continue;
      this.followStarted.delete(id);
      if (!this.selected.includes(id) && this.tempLine !== id) this.closeLine(id);
    }
    for (const id of want) {
      if (!this.statics[id]) this.loadStatic(id);
      if (!this.followStarted.has(id)) {
        this.followStarted.add(id);
        if (!this.selected.includes(id) && this.tempLine !== id) this.startLine(id);
      }
    }
  }
  // «Ακολούθησέ τη»: the trip on the map, followed step by step. The planner closes, its map path and stops stay.
  startTripFollow(f: Omit<TripFollow, "active" | "preview" | "camera">) {
    this.tripPlannerDetail = null;
    this.riderAlong.clear();
    this.riderCache.clear();
    this.tripFollow = { ...f, active: 0, preview: null, camera: true };
    this.syncFollowLines(this.tripFollow);
  }
  async rerouteTrip(from = this.myPos ? [this.myPos[1], this.myPos[0]] as [number, number] : null): Promise<boolean> {
    const old = this.tripFollow;
    if (!old || !from || this.tripRerouteBusy || !this.browserOnline) return false;
    this.tripRerouteBusy = true;
    this.tripRerouteError = null;
    try {
      const to = old.it.legs.at(-1)?.to;
      if (!to) throw new Error("destination");
      const modes = this.cityId === "athens" ? loadModes() : ALL_MODES;
      const result = await getJSON(planUrl(API_BASE, approxPoint(from), approxPoint([to.lat, to.lon]), Math.floor(Date.now() / 1000)) + modesParam(modes));
      const answer = result.status === 200 ? parsePlan(result.body) : null;
      const filtered = answer && filterModes(answer, modes);
      const plan = filtered && { ...filtered, itineraries: rankPlans(filtered.itineraries) };
      const it = plan?.itineraries[0];
      if (!plan || !it) throw new Error("no route");
      this.tripRerouteUndo = old;
      this.riderAlong.clear();
      this.riderCache.clear();
      this.tripFollow = { ...old, it, r: plan, steps: planSteps(it, plan), from: "Η θέση μου", active: 0, preview: null, camera: true };
      this.syncFollowLines(this.tripFollow);
      clearTimeout(this.tripRerouteTimer);
      this.tripRerouteTimer = setTimeout(() => (this.tripRerouteUndo = null), 10_000);
      return true;
    } catch {
      this.tripRerouteError = "Δεν βρέθηκε νέα διαδρομή";
      return false;
    } finally {
      this.tripRerouteBusy = false;
    }
  }
  undoTripReroute() {
    if (!this.tripRerouteUndo) return;
    this.tripFollow = this.tripRerouteUndo;
    this.syncFollowLines(this.tripFollow);
    this.tripRerouteUndo = null;
    clearTimeout(this.tripRerouteTimer);
  }
  checkTripOffRoute() {
    const f = this.tripFollow, p = this.myPos;
    if (!f || !p || !this.browserOnline || Date.now() / 1000 - this.tripOffAt < 60) return;
    const step = f.steps[f.active];
    const leg = f.it.legs.find(l => l.kind === "ride" && step?.kind === "ride" && l.from.stop === step.fromStop && l.to.stop === step.toStop)
      ?? f.it.legs[Math.min(f.active, f.it.legs.length - 1)];
    const corridor = leg?.shape ?? [];
    const d = corridorDistanceM(p, corridor);   // myPos is [lat, lon], as are leg shapes
    const state = offRouteUpdate(d, this.tripOffFixes, this.tripOff, this.tripOffNear);
    this.tripOffFixes = state.farFixes;
    this.tripOffNear = state.nearFixes;
    this.tripOff = state.offRoute;
    if (state.trigger) { this.tripOffAt = Date.now() / 1000; void this.rerouteTrip(); }
  }
  setTripFollowActive(n: number) {
    const f = this.tripFollow;
    if (!f) return;
    this.tripFollow = { ...f, active: Math.max(0, Math.min(f.steps.length, n)), preview: null };
  }
  setTripFollowPreview(n: number | null) {
    const f = this.tripFollow;
    if (!f) return;
    this.tripFollow = { ...f, preview: n == null ? null : Math.max(0, Math.min(f.steps.length - 1, n)) };
  }
  setTripFollowCamera(on: boolean) {
    const f = this.tripFollow;
    if (!f || f.camera === on) return;
    this.tripFollow = { ...f, camera: on };
  }
  stopTripFollow() {
    this.deleteTrip();
  }
  // «Διάλεξε στον χάρτη»: the planner waits for a tap on the map; the point goes back to it as that end.
  mapPick = $state.raw<"from" | "to" | null>(null);
  mapPicked = $state.raw<{ field: "from" | "to"; at: [number, number] } | null>(null);
  mapPickOther = $state.raw<[number, number] | null>(null);   // the other end, pinned while this one is picked
  pickOnMap(at: [number, number]) {
    const field = this.mapPick;
    if (!field) return;
    this.mapPick = null;
    this.mapPicked = { field, at };
  }
  // «Διαγραφή διαδρομής»: the drawn route and the ends the planner remembers. The count tells an open planner.
  tripWiped = $state(0);
  deleteTrip() {
    forgetTrip();
    this.tripWiped++;
    this.clearTrip();
  }
  // «Όλα τα βήματα» (TripFocusOverlay): back to the planner with this trip's steps open.
  openTripSteps() {
    const f = this.tripFollow;
    if (!f) return;
    this.tripPlannerDetail = f.itKey;
    this.tripFollow = null;
    this.syncFollowLines(null);
  }

  private restoreEveningReminder() {
    const r = this.eveningReminder;
    if (!r) return;
    if (r.at <= this.serverMs() / 1000) {
      this.eveningReminder = null;
      try { localStorage.removeItem(eveningReminderKey(this.cityId)); } catch { /* private mode */ }
      return;
    }
    this.scheduleEveningReminder();
  }

  private scheduleEveningReminder() {
    clearTimeout(this.eveningReminderTimer);
    this.eveningReminderTimer = undefined;
    const r = this.eveningReminder;
    if (!r) return;
    const delay = Math.max(0, r.at * 1000 - this.serverMs());
    this.eveningReminderTimer = setTimeout(() => this.fireEveningReminder(r), delay);
  }

  private fireEveningReminder(r: LeaveReminder) {
    this.eveningReminderTimer = undefined;
    if (this.eveningReminder !== r) return;
    const N = globalThis.Notification;
    if (typeof N === "function" && N.permission === "granted") {
      try { new N("Φύγε τώρα", { body: "Τελευταία για σπίτι", tag: "evening-leave" }); } catch { /* refused by the browser */ }
    }
    this.eveningReminder = null;
    try { localStorage.removeItem(eveningReminderKey(this.cityId)); } catch { /* private mode */ }
  }

  private async loadAlertSchedules(lines: string[]) {
    const res = await Promise.all(lines.map(async line => {
      try {
        const r = await fetchSchedule(line);
        const s = r.status === 200 ? (r.body as Schedule | null) : null;
        return [line, s && Array.isArray(s.directions) ? s : null] as const;
      } catch { return [line, null] as const; }
    }));
    const next = { ...this.alertSchedules };
    for (const [line, s] of res) next[line] = s;
    this.alertSchedules = next;
  }

  // The watcher loads with the first alert and then follows app.alert.
  setAlert(a: StopAlert | null) {
    const old = this.alertSpec;
    if (old?.push && old.push !== a?.push) void stopPush(old.push, !!old.rep);
    this.alertSpec = a;
    store("pushAlert", a?.push ? a : null);
    if (a?.kind === "leave") void this.loadAlertSchedules(a.lines.map(l => l.line));
    if (!a || this.alertsStarted) return;
    this.alertsStarted = true;
    import("./alertWatch.svelte").then(m => m.watchAlerts(this), () => {
      this.alertsStarted = false;
      this.say("Η ειδοποίηση δεν φόρτωσε. Δοκίμασε ξανά.");
    });
  }

  // One rail alert at a time: a new one, or none, stops the old one at the server.
  setRailAlert(a: RailAlert | null) {
    const old = this.railSpec;
    if (old && old.id !== a?.id) void stopPush(old.id);
    this.railSpec = a;
    store("railAlert", a);
  }

  alertHit(h: AlertHit, stop: string) {
    const text = h.leaveNow || h.leaveDelayS != null ? (() => { const w = alertHitWording(h, stop); return `${w.title} · ${w.body}`; })() : hitText(h, stop);
    this.hits = [...this.hits, { id: ++this.hitId, text }].slice(-3);
    return text;
  }

  dismissHit(id: number) {
    this.hits = this.hits.filter(h => h.id !== id);
  }

  // A train tapped on the map (null: none). Its card replaces any other.
  selectTrain(t: TrainSel | null) {
    if (t) { this.clearSelection(); this.metroStation = this.railStation = this.busStop = this.railLine = null; }
    this.train = t;
  }

  // A rail line shown on its own (null: none). Its card replaces any other.
  selectRailLine(l: RailLine | null) {
    if (l) { this.clearSelection(); this.metroStation = this.railStation = this.busStop = this.train = null; }
    this.railLine = l;
  }

  setTrainsOn(on: boolean) {
    this.trainsOn = on;
    store("trainsOn", on);
    this.startTrains();
    if (!on) {
      const top = this.stack[this.stack.length - 1];
      if (top && !isBusId(top.id) && !top.id.startsWith("muni:")) this.closeCards();   // a rail card has nothing to show now
      this.selectTrain(null); this.selectRailLine(null); this.selectStation(null); this.selectRailStation(null);
      this.stasyTrains = this.suburbanTrains = [];
      this.stasyMotion = {};
      this.stasyRunIds = {};
    }
  }

  // Polls both /v2 rail groups while trainsOn and the tab is visible: metro/tram every 15 s with their
  // knots (the client moves the trains between polls), the Proastiakos's GPS every 10 s. A failed poll
  // keeps the last trains.
  // Each start ends the loops of the one before (trainGen).
  private trainGen = 0;
  private lastTrainStartAt = 0;
  private startTrains() {
    const gen = ++this.trainGen;
    this.lastTrainStartAt = Date.now();
    if (!this.trainsOn || !this.rail) return;
    this.loadSuburban();   // the corridors' colours and paths
    const poll = async (kind: "metro" | "suburban", every: number) => {
      if (gen !== this.trainGen) return;
      if (!document.hidden) {
        const r = await fetchTrains(kind, AbortSignal.timeout(10_000));
        if (gen !== this.trainGen) return;
        const b = r.body as { vehicles?: unknown } | null;
        const list = b?.vehicles;
        if (r.status === 200 && Array.isArray(list) && !isWarmingBody(b)) {
          if (kind === "metro") {
            const colors = Object.fromEntries((this.metro?.lines ?? []).map(l => [l.id, l.color]));
            const trains = stasyFromV2(b, colors);
            if (list.length === 0 || trains.length > 0) {
              const motions = railMotions(b);
              const ids = runIds(b);
              this.stasyTrains = trains;
              this.stasyMotion = motions;
              this.stasyRunIds = ids;
            }
          } else {
            const trains = suburbanFromV2(b);
            if (list.length === 0 || trains.length > 0) this.suburbanTrains = trains;
          }
        }
      }
      setTimeout(() => void poll(kind, every), every);
    };
    void poll("metro", 15_000);
    void poll("suburban", 10_000);
  }

  // Loads the suburban data once, with the trains; after a failure, the next start tries again.
  private suburbanLoading = false;
  loadSuburban() {
    if (!this.rail || this.suburban || this.suburbanLoading) return;
    this.suburbanLoading = true;
    loadSuburban().then(d => (this.suburban = d), () => this.say("Δεν φόρτωσε ο Προαστιακός."))
      .finally(() => (this.suburbanLoading = false));
  }

  // Loads the metro data once; after a failure, the next call tries again (the layers menu calls it).
  private metroLoading = false;
  loadMetro() {
    if (!this.rail || this.metro || this.metroLoading) return;
    this.metroLoading = true;
    loadMetro().then(d => { this.metro = d; this.findStation(); }, () => this.say("Δεν φόρτωσαν οι γραμμές του μετρό."))
      .finally(() => (this.metroLoading = false));
  }

  setOthers(o: Others) {
    this.others = o;
    store("others", o);
  }

  setAgeMode(m: AgeMode) {
    this.ageMode = m;
    store("ageMode", m);
  }

  setMunicipalOn(on: boolean) {
    this.municipalOn = on;
    store("municipalOn", on);
    if (on) this.loadMunicipal();
  }

  // Once; again after a failure or an empty answer (the backend may not have the data yet).
  private syncMuniCards() {
    this.muniCards = this.municipal && this.muniCardsFn ? this.muniCardsFn(this.municipal, this.muniTimes) : [];
  }

  loadMunicipal() {
    if (!this.rail) return;
    if (!this.muniCardsFn) {
      void import("./muniLine").then(m => { this.muniCardsFn = m.muniCards; this.syncMuniCards(); }, () => {});
    }
    if (!this.muniTimes.length && !this.muniTimesLoading) {
      this.muniTimesLoading = true;
      void import("./muniTables").then(m => m.loadTimetables())
        .then(t => { this.muniTimes = t; this.syncMuniCards(); }, () => {})
        .finally(() => (this.muniTimesLoading = false));
    }
    if (this.municipal || this.municipalLoading) return;
    this.municipalLoading = true;
    void import("./municipal").then(m => m.loadMunicipal())
      .then(d => { this.municipal = d; this.syncMuniCards(); }, () => {})
      .finally(() => (this.municipalLoading = false));
  }

  setSpeedOn(on: boolean) {
    this.speedOn = on;
    store("speedOn", on);
  }

  setMotion(on: boolean) {
    this.motion = on;
    store("motion", on);
  }

  setOnly(o: Partial<Only>) {
    this.only = { ...this.only, ...o };
    store("only", this.only);
  }

  // A vehicle clicked on the city layer: select it and show its line in detail for a while.
  selectCityVehicle(line: string, id: string) {
    this.metroStation = this.railStation = this.train = this.busStop = this.railLine = null;
    this.selectedPlace = null;
    this.addressPin = null;
    if (this.tempLine !== line) {
      this.dropTemp();
      if (!this.selected.includes(line)) {
        this.tempLine = line;
        this.startLine(line);
      }
    }
    this.selection = { kind: "vehicle", line, id };
  }

  // Show one direction of a line (variants), or all (null). Keeps the selection consistent.
  setCardFocus(line: string, variants: string[]) {
    if (!this.cardFocus.has(line)) this.cardFocus.set(line, this.focus[line] ?? null);
    this.setFocus(line, variants);
  }

  private cardLine(c: Card): string | null {
    const l = legacyOf(c);
    return l?.kind === "bus-vehicle" || l?.kind === "route" ? l.line : null;
  }

  private clearCardFocusFor(c: Card) {
    const line = this.cardLine(c);
    if (line) this.clearCardFocus(line);
  }

  private clearCardFocus(line: string) {
    if (!this.cardFocus.has(line)) return;
    const previous = this.cardFocus.get(line) ?? null;
    this.cardFocus.delete(line);
    this.setFocus(line, previous);
  }

  setFocus(line: string, variants: string[] | null) {
    const { [line]: _, ...rest } = this.focus;
    this.focus = variants ? { ...rest, [line]: variants } : rest;
    const s = this.selection;
    if (!variants || s?.line !== line) return;
    if (s.kind === "route" && !variants.includes(s.variant)) this.selection = { kind: "route", line, variant: variants[0] };
    if (s.kind === "vehicle") {
      const v = this.live[line]?.vehicles.find(x => x.id === s.id);
      if (!v || isHidden(v.variant, new Set(variants), new Set(Object.keys(this.statics[line]?.variants ?? {})))) this.selection = null;
    }
  }

  selectVehicle(line: string, id: string) {
    this.metroStation = this.railStation = this.train = this.busStop = this.railLine = null;
    this.selectedPlace = null;
    this.addressPin = null;
    if (line !== this.tempLine) this.dropTemp();
    this.selection = { kind: "vehicle", line, id };
  }

  selectRoute(line: string, variant: string) {
    this.metroStation = this.railStation = this.train = this.busStop = this.railLine = null;
    this.selectedPlace = null;
    this.addressPin = null;
    if (line !== this.tempLine) this.dropTemp();
    this.selection = { kind: "route", line, variant };
  }

  clearSelection() {
    this.selection = null;
    this.dropTemp();
  }

  private dropTemp() {
    const t = this.tempLine;
    if (!t) return;
    this.tempLine = null;
    if (!this.selected.includes(t)) this.closeLine(t);
  }

  // The map reports its view when it loads and after every move. No tiles are fetched before the first view.
  setCityView(view: View, zoom: number) {
    this.mapView = view;
    this.mapMoving = false;
    const missing = this.cityTiles.want(viewTiles(view, zoom));
    const held = [...this.refreshHeld];
    this.refreshHeld.clear();
    if (held.length) {   // the refresh that waited loads every tile of the view: the load of the last view is not needed
      this.tileSeq++;
      this.tileCtrl?.abort();
      for (const go of held) go();
    }
    if (!this.cityOn) return;
    if (!this.cityPoller) return this.startCity();   // its first fetch loads the whole set
    if (!held.length) this.loadMissing(missing);
  }

  // The map started to move: no tile is asked for until it reports its view again.
  setCityMoving() {
    this.mapMoving = true;
  }

  // The poller's fetch: a refresh that falls due while the map moves waits until it rests.
  private async cityFetch(line: string, signal: AbortSignal) {
    if (this.mapMoving) {
      await new Promise<void>(go => {
        this.refreshHeld.add(go);
        signal.addEventListener("abort", () => { this.refreshHeld.delete(go); go(); }, { once: true });
      });
      if (signal.aborted) return { status: 0, body: null };
    }
    return fetchCity(this.cityTiles)(line, signal);
  }

  private loadMissing(missing: Tile[]) {
    const seq = ++this.tileSeq;
    this.tileCtrl?.abort();   // its tiles are asked for again below, unless they left the view
    // After a failure the poller's backoff rules: it asks for all tiles again, so moving does not hammer the API.
    if (missing.length && performance.now() < this.tileRetryAt) return this.publishCity();
    if (!missing.length) return this.publishCity();   // tiles only left
    const ctrl = this.tileCtrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TILE_TIMEOUT_MS);
    void loadTiles(this.cityTiles, missing, fetchTile, ctrl.signal).then(r => {
      clearTimeout(timer);
      if (seq !== this.tileSeq) return;   // a newer view change, or the layer was turned off
      if (r.status !== 200) this.tileRetryAt = performance.now() + BACKOFF_MS;
      this.publishCity();   // after a failure: only when the dropped tiles complete the set
    });
  }

  // Stale copies are held back per tile (CityTiles.put); a part of the view is not shown (snapshot is null).
  private publishCity() {
    const c = this.cityTiles.snapshot(), old = this.city;
    // A move that changed no tile gives the same vehicles: leave the map alone.
    if (c && !(old && c.updated_at === old.updated_at && c.vehicles.length === old.vehicles.length
      && c.vehicles.every((v, i) => v === old.vehicles[i]))) this.city = c;
  }

  private startCity() {
    if (!this.cityTiles.tiles.length) return;
    this.cityPoller ??= new LinePoller<CityLive>({
      line: "*",
      fetchLine: (l, signal) => this.cityFetch(l, signal),
      validate: isCityLive,
      clock: this.clock,
      onData: () => { this.reached(); this.publishCity(); },
      onState: s => (this.cityState = s),
    });
    this.cityPoller.start();
  }

  // The first-load notice's «Ξανά»: restart the city poller now instead of waiting out its backoff.
  retryCityLoad() {
    if (!this.cityOn || this.cityInfo.service === "timetable") return;
    this.cityPoller?.stop();
    this.cityPoller = null;
    this.cityState = null;
    this.startCity();
  }

  notify(text: string) {
    this.say(text);
  }

  // A card from a link whose stop, station or line does not exist: a notice, and Back, so no empty card stays
  // and the URL does not keep pointing at it.
  private notFound(text: string) {
    this.say(text);
    if (!this.nav?.busy) this.back();   // a move in flight replaces the card anyway; a Back queued after it would close the next one
  }

  private say(text: string) {
    // Notices that arrive together (e.g. from one shared link) are shown together.
    this.notice = !this.notice ? text : this.notice.includes(text) ? this.notice : `${this.notice} ${text}`;
    clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => (this.notice = null), 4000);
  }

  private writeUrl() {
    const top = this.stack[this.stack.length - 1] ?? null;
    history.replaceState(history.state, "", withPageExtras(pageUrl(this.cityId, top, this.selected), location.search, location.hash));
  }

  private startLine(id: string) {
    let p = this.pollers.get(id);
    if (!p) {
      p = new LinePoller({
        line: id,
        fetchLine,
        clock: this.clock,
        onData: d => this.onData(id, d),
        onState: s => this.onPollState(id, s),
      });
      this.pollers.set(id, p);
    }
    if (!this.live[id]) this.pollState = { ...this.pollState, [id]: "loading" };
    p.start();
    this.loadStatic(id);
  }

  // A failed load is not memoized (api.ts once): a later call asks again; one in flight is shared.
  private loadStatic(id: string, fresh = false) {
    if (!fresh && this.staticPending.has(id)) fresh = true;   // pending means the network, not the old fallback, decides
    const epoch = this.staticEpoch;
    if (fresh) {
      if (this.reloadingStatics.get(id) === epoch) return;
      this.reloadingStatics.set(id, epoch);
    }
    fetchLineStatic(id, fresh).then(s => {
      if (epoch !== this.staticEpoch) return;
      this.statics = { ...this.statics, [id]: s };
      this.staticPending.delete(id);
      this.reconcileStatic(id, s);
      // It failed before (offline): a route card of the line opened meanwhile drew no direction. Now it does.
      if (!this.staticFailed.delete(id)) return;
      const top = this.stack.at(-1), l = top && legacyOf(top);
      if (l?.kind === "route" && l.line === id) this.showRoute(top!, id, l.variant, l.dir);
    }, (e: { status?: number }) => {
      if (epoch !== this.staticEpoch) return;
      if (fresh && this.statics[id]) {
        if (e?.status === 404 && !this.lines.some(l => l.id === id)) { this.dropStatic(id); this.staticPending.delete(id); }
        else this.staticPending.add(id);   // keep the old file and retry on the next status check
      } else this.staticFailed.add(id);
    }).finally(() => { if (fresh && this.reloadingStatics.get(id) === epoch) this.reloadingStatics.delete(id); });
  }

  // A replacement static file can drop old variant ids: clear invalid direction filters and move an open
  // route card/selection to a valid variant of the new file.
  private reconcileStatic(id: string, s: LineStatic) {
    const valid = new Set(Object.keys(s.variants));
    const focus = this.focus[id];
    if (focus) {
      const kept = focus.filter(v => valid.has(v));
      if (!kept.length) {
        const { [id]: _, ...rest } = this.focus;
        this.focus = rest;
      } else if (kept.length !== focus.length) this.setFocus(id, kept);
    }
    const top = this.stack.at(-1), l = top && legacyOf(top);
    const routeTop = l?.kind === "route" && l.line === id && top?.kind === "line" ? { top, l } : null;
    const sel = this.selection;
    const badSel = sel?.kind === "route" && sel.line === id && !valid.has(sel.variant);
    const badPattern = !!routeTop?.l.variant && !valid.has(routeTop.l.variant);
    if (!badSel && !badPattern) return;
    const groups = directionGroups(s);
    const dir = routeTop?.l.dir ?? 0;
    const next = groups[dir]?.variants[0] ?? Object.keys(s.variants)[0];
    if (next && (badSel || routeTop)) this.selection = { kind: "route", line: id, variant: next };
    if (routeTop && badPattern) {
      const chosen = groups.findIndex(g => g.variants.includes(next)) === 1 ? 1 : 0;
      this.replaceTop({ ...routeTop.top, pattern: undefined, dir: chosen }, { frame: false });
    }
  }
  private staticFailed = new Set<string>();

  // The browser is online again: what failed to load is asked again, also the route files of the lines on the
  // map (the live API may still fail while the static host answers, so no data arrival would retry them).
  private backOnline() {
    this.browserOnline = true;
    this.reconnecting = true;
    if (this.linesFailed) this.loadLines();
    for (const id of new Set([...this.selected, this.tempLine])) if (id && !this.statics[id]) this.loadStatic(id);
    void this.refreshStatus();
  }

  // Data came, or the browser is online again: the server is reached (the status call runs only every
  // 60 s), and what failed to load meanwhile is asked again.
  private reachedN = 0;   // counts data arrivals: a status call sent before one of them is old news
  private reached() {
    this.reachedN++;
    this.browserOnline = true;
    this.reconnecting = false;
    this.statusFailed = false;
    if (this.linesFailed) this.loadLines();
  }

  private onData(id: string, d: LineLive) {
    this.reached();
    if (!this.statics[id]) this.loadStatic(id);   // its route file failed (offline): again
    this.live = { ...this.live, [id]: d };
    const s = this.selection;
    if (s?.kind === "vehicle" && s.line === id && !d.vehicles.some(v => v.id === s.id)) {
      // Its card becomes its line's (spec B9): a link to a run that ended still shows the line.
      const top = this.stack[this.stack.length - 1];
      if (top?.kind === "vehicle" && isBusId(top.id) && busNative(top.id) === s.id) {
        this.say("Το όχημα δεν είναι πια σε δρομολόγιο.");
        this.nav?.replaceTop({ kind: "line", id: busId(id), title: id });
      } else this.clearSelection();
    }
    this.countEmpty(id, d);
  }

  // Updates in a row with no vehicles, per picked line. An update counts once, by its time: the same
  // data again, or an older cached copy arriving late, is ignored (also when it has vehicles).
  private empty = new Map<string, { n: number; at: number }>();
  private countEmpty(id: string, d: LineLive) {
    if (!this.selected.includes(id)) return;   // not picked: the line shown from the city layer, or a late answer
    const e = this.empty.get(id) ?? { n: 0, at: -Infinity };
    if (!(d.updated_at > e.at)) return;
    const n = d.vehicles.length ? 0 : e.n + 1;
    this.empty.set(id, { n, at: d.updated_at });
    if (n >= EMPTY_DROPS) {
      this.dropLine(id);
      this.say(`Η γραμμή ${id} δεν έχει οχήματα τώρα: αφαιρέθηκε.`);
    }
  }

  // Take a picked line off the map by itself (not a tap of the user): its stop alert, if any, follows
  // because the alert only counts picked lines.
  private dropLine(id: string) {
    this.selected = this.selected.filter(l => l !== id);
    if (this.selection?.line === id) this.selection = null;
    this.closeLine(id);
    this.writeUrl();
  }

  private onPollState(id: string, s: PollState) {
    this.pollState = { ...this.pollState, [id]: s };
    if (s === "unknown" && id === this.tempLine) this.clearSelection();
    if (s === "unknown" && this.selected.includes(id)) {
      this.dropLine(id);
      this.say(`Η γραμμή ${id} δεν υπάρχει.`);
    }
  }

  private loadLines() {
    this.linesFailed = false;   // set again if this load fails: no second load while this one runs
    fetchLines().then(
      ix => this.applyLines(ix),
      () => (this.linesFailed = true),
    );
  }

  private applyLines(ix: LinesIndex, revalidated = false) {
    this.lines = ix.lines;
    this.linesFailed = false;
    // Drop ids from an old or hand-edited link that are not lines.
    const { dropped } = splitKnown(this.selected, new Set(this.lineInfo.keys()));
    for (const id of dropped) this.toggleLine(id);
    if (dropped.length) this.say(`Άγνωστη γραμμή: ${dropped.join(", ")}. Αφαιρέθηκε από την επιλογή.`);
    const changed = !!this.linesVersion && ix.gtfs_version !== this.linesVersion;
    this.linesVersion = ix.gtfs_version;
    if (changed) {
      // Revalidate the line files already consumed: the cached LRU entries and the loaded route files.
      invalidateLineStatics();
      this.staticEpoch++;
      const ids = new Set([...Object.keys(this.statics), ...this.selected, ...(this.tempLine ? [this.tempLine] : [])]);
      for (const id of ids) this.loadStatic(id, true);
    }
    const version = this.status?.gtfs_version;
    if (!revalidated && version && version !== this.linesVersion) this.revalidateLines();
  }

  // A new GTFS is live: reload the line index online. A failed reload keeps the current one and retries on
  // the next status call (offline use is unchanged).
  private revalidateLines() {
    if (this.linesReloading) return;
    this.linesReloading = true;
    fetchLines(true).then(ix => {
      this.linesReloading = false;
      this.applyLines(ix, true);   // the next status check retries while ix is still the old GTFS version
    }, () => { this.linesReloading = false; });
  }

  private retryPendingStatics() {
    const ids = [...this.staticPending];
    this.staticPending.clear();
    for (const id of ids) if (this.statics[id] || this.selected.includes(id) || this.tempLine === id) this.loadStatic(id, true);
  }

  private async refreshStatus() {
    const n = this.reachedN;
    const s = await fetchStatus();
    if (!s && n !== this.reachedN) return;   // it failed, but data came meanwhile: the server is reached
    this.statusFailed = !s;
    this.reconnecting = false;
    if (s) {
      this.status = s;
      if (s.gtfs_version && this.linesVersion) {
        if (s.gtfs_version !== this.linesVersion) this.revalidateLines();
        else if (this.staticPending.size) this.retryPendingStatics();
      }
    }
  }
}
