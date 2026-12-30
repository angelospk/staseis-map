<script lang="ts">
  import { tripMemo as memo, type TripEnd as End } from "../tripMemo";
  import { mapPlace } from "../mapPick";
  import { tripQuery } from "../tripUrl";
  import { ALL_MODES, PLAN_MODES, filterModes, loadModes, modesParam, saveModes, toggleMode } from "../planModes";
  import type { Place } from "../trip";
  import { savedPlaceEmoji, savedPlaceOf, savedSuggestions } from "../savedPlaces";
  import { tick, untrack } from "svelte";
  import { fetchLines, fetchV2Stop, getJSON } from "../api";
  import { API_BASE } from "../config";
  import { loadAccents, titleCase } from "../nearby";
  import { boardStops, liveAdjust, planItKey as itKey, rankLive, type Arrival, type LiveItinerary } from "../liveFirst";
  import { PLAN_RETRY_MS, changesText, departAfter, firstRideLeg, hasRail, laterAfter, leaveText, mergePlan, otherRoutes, parsePlan, planAlternative, planFC, planRetry, planShareText,
    planChangeWait, planSteps, planStops, planSummary, planTight, plannerBoardInfo, planUrl, timeBreakdown, timeBreakdownText, walkText, type Itinerary, type PlanResponse, type PlanRide, type PlanStep, type RideKind, hhmm } from "../plan";
  import { stopCardOf } from "../legacy";
  import { MAX_LINES } from "../selection";
  import { bestPlusOne } from "../simple";
  import { needsAddressPin } from "../geo";
  import { shareTripTelegram, type TripShareSpec } from "../push";
  import type { AppState } from "../state.svelte";
  import AlertForm from "./AlertForm.svelte";
  import Bell from "./Bell.svelte";
  import Icon, { type IconName } from "./Icon.svelte";
  import ModalSheet from "./ModalSheet.svelte";
  import RadioGroup from "./RadioGroup.svelte";
  import StopBoardMini from "./StopBoardMini.svelte";
  import { MediaQuery } from "svelte/reactivity";
  import { walkUrl } from "../maps";
  import { repText } from "../tglink";
  import { leaveCountdownText } from "../leave";
  import { cachedMetroExits, loadMetroExits, stepExit, type MetroExits, type NamedMetroExit } from "../metroExits";
  import { alertTargets, anyMetro, boardings, centre, endsGapM, endsRelation, findTransfers, findTrips, geocode, legTrip, loadTripIndex, metroDirect, metroPlaces, nearestStation, places, searchPlaces,
    staleIndex, suggest, termini, toggleTripLine, walkEstimate, type Pt, type TripIndex, type TripLine, type TripTransfer } from "../trip";

  let { app, onclose }: { app: AppState; onclose: () => void } = $props();

  type Field = "from" | "to";
  const FIELDS = ["from", "to"] as const;
  const RADII = [300, 500, 800, 1000, 1500];
  const ME = "Η θέση μου";
  const phone = () => matchMedia("(max-width: 719px)").matches;

  let ends = $state.raw<Record<Field, End>>({ from: memo.from, to: memo.to });
  let radius = $state(memo.radius);
  let data = $state.raw<{ ix: TripIndex; places: Place[]; known: Set<string>; stale: string | null } | null>(null);
  let failed = $state(false);
  let folded = $state(false);
  let more = $state(false);
  let openField = $state<Field | null>(null);
  let activeKey = $state<string | null>(null);
  const narrow = new MediaQuery("(max-width: 719px)");
  // An inline stop dropdown in the steps (key = step index + which stop), not the map card.
  let openInline = $state<string | null>(null);
  // Telegram sharing: sending, opened, and whether Telegram's plain share link was used (the bot was not ready).
  let tgBusy = $state(false);
  let tgSent = $state(false);
  let tgFallback = $state(false);
  // Notification permission when the reminder was armed (null: no Notification API).
  let notifyPerm = $state<NotificationPermission | null>(typeof Notification !== "undefined" ? Notification.permission : null);
  // Geocoder answers for the open field's text, and the request in flight (one per field).
  let geo = $state.raw<{ text: string; places: Place[] } | null>(null);
  let geoBusy = $state(false);
  let locating = $state<Field | null>(null);
  let err = $state<string | null>(null);
  const inputs: Record<Field, HTMLInputElement | undefined> = { from: undefined, to: undefined };
  let ctl: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let gen = 0;   // geocoder answers to an older edit are dropped
  const locGen = { from: 0, to: 0 };   // the same for each field's location request
  let closed = false;
  let handedOff = false;   // «Ακολούθησέ τη» keeps the trip on the map after the planner closes
  // The accents of stop names (titleCase) come in their own chunk: names are drawn again when it lands.
  let accents = $state(false);
  void loadAccents().then(() => { accents = true; });

  $effect(() => { memo.from = ends.from; memo.to = ends.to; memo.radius = radius; });
  $effect(() => () => {
    ctl?.abort(); clearTimeout(timer); gen++; locGen.from++; locGen.to++; closed = true;
    // Closing by the toolbar, Escape, empty map tap or leaving the page must not leave its route on the map.
    if (!handedOff) {
      app.clearTrip();
      memo.plan = null;
      memo.applied = "";
    }
  });

  async function load() {
    failed = false;
    app.loadMetro();   // stations to start or end at (once; again after a failure)
    try {
      const [ix, lines] = await Promise.all([loadTripIndex(), fetchLines()]);
      data = { ix, places: places(ix), known: new Set(lines.lines.map(l => l.id)), stale: staleIndex(ix.v, lines.gtfs_version) ? ix.v : null };
    } catch {
      failed = true;
    }
  }
  load();

  // Suggestions: my location for an empty field (and, for the end, the nearest metro station); else one
  // short list (areas, stations and stops, streets, shops).
  type Opt = { key: string; me?: true; map?: true; place?: Place };
  const keyOf = (p: Place) => `${p.kind}|${p.label}|${p.pts[0].join()}`;
  const stations = $derived(app.metro ? metroPlaces(app.metro) : []);
  const anyM = $derived(app.metro ? anyMetro(app.metro) : null);
  const opts = $derived.by((): Opt[] => {
    if (!openField) return [];
    const text = ends[openField].text.trim();
    if (!text || text === ME || text === anyM?.label)
      return [...savedSuggestions(app.savedPlaces, "").map(place => ({ key: keyOf(place), place })), { key: "me", me: true }, { key: "map", map: true }, ...(openField === "to" && anyM ? [{ key: keyOf(anyM), place: anyM }] : [])];
    const own = [...savedSuggestions(app.savedPlaces, text), ...(data ? searchPlaces([...stations, ...data.places], text, 6) : [])];
    return [...suggest(own, geo?.text === text ? geo.places : [], 7, text).map(place => ({ key: keyOf(place), place })), { key: "map", map: true }];
  });
  const active = $derived(Math.max(0, opts.findIndex(o => o.key === activeKey)));

  function stopSearch() {
    gen++;
    ctl?.abort();
    clearTimeout(timer);
    geoBusy = false;
  }

  // Typing forgets the chosen place and asks the geocoder after a pause.
  function edit(f: Field, text: string) {
    stopSearch();
    locGen[f]++;
    if (locating === f) locating = null;
    ends = { ...ends, [f]: { text, place: null } };
    openField = f;
    activeKey = null;
    err = null;
    const q = text.trim();
    if (q.length < 3) return;
    const g = gen;
    const other = ends[f === "from" ? "to" : "from"].place;
    const near = other && other.kind !== "metro-any" ? centre(other.pts) : undefined;   // the nearest shop of a chain
    geoBusy = true;
    timer = setTimeout(() => {
      ctl = new AbortController();
      geocode(q, ctl.signal, near).then(
        r => { if (g === gen) geo = { text: q, places: r }; },
        () => {},   // offline or busy: the stops still answer
      ).finally(() => { if (g === gen) geoBusy = false; });
    }, 350);
  }

  // A chosen place by its name, not in capitals as the stop index writes it («ΣΥΝΤΑΓΜΑ» → «Σύνταγμα»).
  const named = (p: Place): Place => ({ ...p, label: titleCase(p.label) });

  function choose(f: Field, o: Opt) {
    if (needsAddressPin(o.place)) {
      stopSearch();
      openField = null;
      const why = o.place!.hint?.split(" · ")[0] ?? (o.place!.address === "ambiguous" ? "Βρέθηκαν διαφορετικά σημεία" : "Δεν επιβεβαιώθηκε ο αριθμός");
      err = `${why}. Άνοιξε την αναζήτηση και επίλεξε σημείο στον χάρτη.`;
      return;
    }
    stopSearch();
    openField = null;
    if (o.me) return locate(f);
    if (o.map) return pickOnMap(f);
    const place = named(o.place!);
    ends = { ...ends, [f]: { text: place.label, place } };
    next(f);
  }

  // After a choice: on to the other field while it is empty, else close the keyboard.
  function next(f: Field) {
    const other: Field = f === "from" ? "to" : "from";
    if (!ends[other].place && !ends[other].text.trim()) inputs[other]?.focus();
    else inputs[f]?.blur();
  }

  // A place from the search modal (app.tripTo) is the end; the start is asked for next.
  $effect(() => {
    const p = app.tripTo;
    if (!p) return;
    untrack(() => {
      app.tripTo = null;
      stopSearch();
      openField = null;
      locGen.to++;
      if (locating === "to") locating = null;
      const place = named(p);
      const autoFrom = !ends.from.place && !ends.from.text.trim() && app.myPos
        ? { text: ME, place: { label: ME, pts: [app.myPos], lines: [], kind: "me" as const } }
        : ends.from;
      ends = { ...ends, from: autoFrom, to: { text: place.label, place } };
      if (!autoFrom.place && place.pts.length) app.flyTo([place.pts[0][1], place.pts[0][0]]);
      next("to");
    });
  });
  // A trip link: both ends at once.
  $effect(() => {
    const both = app.tripBoth;
    if (!both) return;
    untrack(() => {
      app.tripBoth = null;
      stopSearch();
      openField = null;
      locGen.from++; locGen.to++;
      locating = null;
      ends = { from: { text: both.from.label, place: both.from }, to: { text: both.to.label, place: both.to } };
    });
  });
  // From a stop card's «Ταξίδι από εδώ» (app.tripFrom): the start; the end is asked for next.
  $effect(() => {
    const p = app.tripFrom;
    if (!p) return;
    untrack(() => {
      app.tripFrom = null;
      stopSearch();
      openField = null;
      locGen.from++;
      if (locating === "from") locating = null;
      const place = named(p);
      ends = { ...ends, from: { text: place.label, place } };
      next("from");
    });
  });

  function locate(f: Field) {
    const g = ++locGen[f];
    ends = { ...ends, [f]: { text: ME, place: null } };
    locating = f;
    navigator.geolocation.getCurrentPosition(
      p => {
        if (g !== locGen[f]) return;
        locating = null;
        const place: Place = { label: ME, hint: `±${Math.round(p.coords.accuracy)} μ.`, pts: [[p.coords.latitude, p.coords.longitude]], lines: [], kind: "me" };
        ends = { ...ends, [f]: { text: ME, place } };
        next(f);
      },
      e => {
        if (g !== locGen[f]) return;
        locating = null;
        ends = { ...ends, [f]: { text: "", place: null } };
        err = e.code === 1 ? "Ο browser δεν επιτρέπει πρόσβαση στην τοποθεσία." : "Δεν βρέθηκε η τοποθεσία σου. Δοκίμασε ξανά ή γράψε μια περιοχή.";
      },
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 },
    );
  }

  function pickOnMap(f: Field) {
    stopSearch();
    locGen[f]++;
    if (locating === f) locating = null;
    openField = null;
    err = null;
    inputs[f]?.blur();
    const other = ends[f === "from" ? "to" : "from"].place;
    app.mapPickOther = other && other.kind !== "metro-any" ? other.pts[0] : null;
    app.mapPick = f;
  }
  $effect(() => {
    const p = app.mapPicked;
    if (!p) return;
    untrack(() => {
      app.mapPicked = null;
      const place = mapPlace(p.at, data?.ix);
      ends = { ...ends, [p.field]: { text: place.label, place } };
      folded = false;
    });
  });

  function swap() {
    stopSearch();
    locGen.from++; locGen.to++;
    locating = null;
    ends = { from: ends.to, to: ends.from };
  }

  // The quick choices under the ends, while one is empty: my location, and in Athens the nearest metro station.
  const emptyField = $derived<Field | null>(!ends.from.text.trim() ? "from" : !ends.to.text.trim() ? "to" : null);
  const quickMetro = $derived(anyM && !ends.to.text.trim() ? anyM : null);

  // «Διαγραφή διαδρομής», here or on the map: both ends go, and the route with them.
  let wiped = untrack(() => app.tripWiped);
  $effect(() => {
    if (app.tripWiped === wiped) return;
    wiped = app.tripWiped;
    untrack(() => {
      stopSearch();
      locGen.from++; locGen.to++;
      locating = null;
      openField = null;
      folded = false;
      detail = null;
      picked = null;
      planSel = null;
      departAt = departure = null;
      last = false;
      ends = { from: { text: "", place: null }, to: { text: "", place: null } };
      err = null;
    });
  });

  let chosen = $state.raw(loadModes());
  const modes = $derived(app.cityId === "athens" ? chosen : ALL_MODES);
  function setModes(m: RideKind[]) { chosen = m; saveModes(m); }
  const busOn = $derived(modes.includes("bus"));

  // Both ends set: the lines, applied to the map at once (a new trip replaces the picks).
  const from = $derived(ends.from.place), to = $derived(ends.to.place);
  const relation = $derived(from && to ? endsRelation(from, to) : null);
  const samePoint = $derived(relation === "same");
  const pairKey = $derived(from && to ? JSON.stringify([from.pts, to.pts]) : null);
  let transitFor = $state<string | null>(null);
  const walkFirst = $derived(relation === "close" && transitFor !== pairKey);
  let morePair = untrack(() => pairKey);
  $effect(() => {
    if (pairKey !== morePair) { morePair = pairKey; more = false; }
  });
  const trips = $derived(busOn && data && from && to && relation === "far" ? findTrips(data.ix, from.pts, to.pts, radius, data.known) : null);
  // With one change: when no line goes without, or a change saves 10 minutes.
  const xfers = $derived.by((): TripTransfer[] => {
    if (!data || !from || !to || !trips) return [];
    const best = trips[0]?.min ?? Infinity;
    return findTransfers(data.ix, from.pts, to.pts, radius, data.known).filter(x => x.min + 10 < best);
  });

  // The metro station of a stop ("any metro station" as the end), and where it is.
  const ptOf = (k: number): Pt => [data!.ix.s[k][1], data!.ix.s[k][2]];
  const stationAt = (p: Pt) => {
    const st = app.metro && nearestStation(app.metro, p);
    const s = st && app.metro!.stations.find(x => x.name === st.name && x.lines.some(l => l.startsWith("M")));
    return s ? { name: s.name, d: st.d, pt: [s.lat, s.lon] as Pt } : null;
  };
  const anyEnd = $derived(to?.kind === "metro-any");
  const anyFrom = $derived(from?.kind === "metro-any");
  // Google Maps, on foot to the first stop, from where the phone is.
  const mapsTo = (k: number) => walkUrl(ptOf(k));
  const walkTo = $derived(anyEnd && from ? stationAt(centre(from.pts)) : null);
  // Both ends near one metro or tram line: said before the buses.
  const byMetro = $derived(app.metro && from && to && !anyEnd && relation === "far" ? metroDirect(app.metro, from.pts, to.pts, radius) : null);

  // A and B on the map whenever both ends are set (again after a reopen); "any metro station" is the
  // station of the best trip.
  const toPt = $derived.by((): Pt | null => {
    if (!to) return null;
    if (!anyEnd) return centre(to.pts);
    const t = trips?.find(x => x.line === picked) ?? trips?.[0], x = xfers.find(y => xkey(y) === picked);
    const k = x ? x.legs[1].to : t?.variants[0].to ?? xfers[0]?.legs[1].to;
    return k == null || !data ? null : stationAt(ptOf(k))?.pt ?? null;
  });
  $effect(() => { app.tripEnds = from && toPt && !samePoint ? { from: centre(from.pts), to: toPt } : null; });

  // When to leave: now (null), or «Αναχώρηση στις HH:MM» (/v2/plan?after=).
  let departAt = $state<string | null>(null);
  const nowS = $derived(app.serverMinute / 1000);
  let departure = $state<number | null>(null);
  let last = $state(false);
  function setDeparture(time: string | null) {
    last = false;
    departAt = time;
    departure = time ? departAfter(time, nowS) : null;
  }
  function setLast() {
    last = true;
    departAt = null;
    departure = null;
  }
  // A hidden filter must never change results silently: a time, «Τελευταίο» or a turned-off mode opens the full planner.
  const filtersOn = $derived(departAt != null || last || modes.length < ALL_MODES.length);
  const full = $derived(!app.simple || more || filtersOn);
  const departureDay = $derived.by(() => {
    const at = departure;
    if (at == null) return null;
    const date = (s: number) => new Date(s * 1000).toLocaleDateString("el-GR", { timeZone: "Europe/Athens" });
    return date(at) === date(nowS) ? "Σήμερα" : "Αύριο";
  });
  const soonHHMM = () => {   // the time picker's first value: the next quarter of an hour
    const t = new Date((Math.ceil(nowS / 900) * 900 + 900) * 1000).toLocaleTimeString("el-GR", { timeZone: "Europe/Athens", hourCycle: "h23" });
    return t.slice(0, 5);
  };

  // Timed trips from the backend (/v2/plan): asked once per pair of ends and departure, and again when every
  // option has left. Only when the backend has no trip, fails or is offline do the lines from the stop index show.
  let plan = $state.raw<{ key: string; r: PlanResponse } | null>(null);
  let planFail = $state<string | null>(null);   // the key whose request failed
  let planGen = $state(0);
  let planTry = { key: "", n: 0 };   // retries of a failed request for these ends (not reactive)
  // The timed trip on the map (its ends and departure), kept across close and reopen like the ends.
  let planSel = $state.raw(memo.plan);
  $effect(() => { memo.plan = planSel; });
  // The rider's modes (Athens): the plan is asked, and kept, for them.
  // The trip whose steps show (its key); null: the list.
  let detail = $state<string | null>(null);
  const planKey = $derived(from && to && !anyEnd && !samePoint && !walkFirst ? JSON.stringify([centre(from.pts), centre(to.pts), departure, modesParam(modes), last]) : null);
  // A line instead of the timed trip on the map: planSel stays, so the first trip does not come back as a preview.
  function leavePlan() {
    if (app.tripPlan) { app.tripPlan = null; app.tripStops = []; }
  }
  function dropPlan() {
    if (app.tripPlan) { app.tripPlan = null; app.tripStops = []; }
    planSel = null;
  }
  $effect(() => {
    const key = planKey;
    void planGen;
    untrack(() => {
      if (planSel && planSel.key !== key) dropPlan();   // new ends: the old trip goes
      if (plan?.key !== key) { plan = null; detail = null; later = { busy: false, failed: false }; }
    });
    if (!key) return;
    const [a, b, at, only, isLast] = JSON.parse(key) as [Pt, Pt, number | null, string, boolean];
    const after = at ?? undefined;
    const ctl = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;
    if (planTry.key !== key) planTry = { key, n: 0 };
    getJSON(planUrl(API_BASE, a, b, after, isLast) + only, ctl.signal).then(res => {
      if (ctl.signal.aborted) return;
      const r = res.status === 200 ? parsePlan(res.body) : null;
      if (r) { plan = { key, r }; planFail = null; return; }
      planFail = key;   // the lines from the stop index show meanwhile
      // Opened offline, or the server was busy: asked again a little later.
      if (planRetry(res.status, planTry.n)) retry = setTimeout(() => { planTry.n++; planGen++; }, PLAN_RETRY_MS);
    }, () => {});
    return () => { ctl.abort(); clearTimeout(retry); };
  });
  // One end cleared or replaced, or the same point: the old route leaves the map at once (also a line-built trip).
  $effect(() => {
    if (from && to && !samePoint) return;
    untrack(() => {
      picked = null;
      detail = null;
      openInline = null;
      if (planSel) { planSel = null; memo.plan = null; }
      memo.applied = "";
      app.clearTrip();
    });
  });
  // Live first (liveFirst.ts): the arrivals of the boarding stops move each trip to the buses that are tracked,
  // and tracked trips come first. The order is settled when the first arrivals are in, so no card jumps later.
  // A stop slower than BOARD_WAIT_MS does not hold the cards back: they show with what is in.
  const BOARD_POLL_MS = 30_000, BOARD_STOPS = 16, BOARD_WAIT_MS = 2500;
  let boards = $state.raw<{ key: string; by: Record<string, Arrival[]> } | null>(null);
  let order = $state.raw<{ key: string; n: number; its: string[] } | null>(null);
  const live = $derived(departure == null && !last);
  const ridden = $derived(plan ? filterModes(plan.r, modes).itineraries : []);
  const stopsKey = $derived(plan && live ? JSON.stringify([plan.key, boardStops(ridden).slice(0, BOARD_STOPS)]) : null);
  // The arrivals are in (or none are asked for): only then is a first trip drawn and ranked.
  const ready = $derived(!!plan && (!live || boards?.key === plan.key));
  $effect(() => {
    if (!stopsKey) { untrack(() => { boards = null; order = null; }); return; }
    const [key, stops] = JSON.parse(stopsKey) as [string, string[]];
    let gone = false;
    const by: Record<string, Arrival[]> = {};
    let cap: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      return Promise.all(stops.map(async stop => {
        const res = await fetchV2Stop(stop);
        const list = res.status === 200 ? (res.body as { arrivals?: unknown } | null)?.arrivals : null;
        by[stop] = Array.isArray(list) ? (list as Arrival[]) : [];
      })).then(() => { clearTimeout(cap); if (!gone) boards = { key, by: { ...by } }; });
    };
    cap = setTimeout(() => { if (!gone && untrack(() => boards?.key) !== key) boards = { key, by: { ...by } }; }, BOARD_WAIT_MS);
    void load();
    const poll = setInterval(() => { if (!document.hidden) void load(); }, BOARD_POLL_MS);
    return () => { gone = true; clearInterval(poll); clearTimeout(cap); };
  });
  const adjusted = $derived.by((): LiveItinerary[] => {
    if (!plan) return [];
    if (live && boards?.key === plan.key) return liveAdjust(ridden, boards.by, nowS);
    return ridden.map(it => ({ ...it, key: itKey(it) }));
  });
  $effect(() => {
    if (!plan || !ready || (order?.key === plan.key && order.n === plan.r.itineraries.length)) return;
    const key = plan.key, n = plan.r.itineraries.length;
    // A later page is merged by departure (mergePlan): that order then holds for the whole list.
    untrack(() => { order = { key, n, its: (live && order?.key !== key ? rankLive(adjusted) : adjusted).map(itKey) }; });
  });
  const planIts = $derived.by(() => {
    if (!order || order.key !== plan?.key) return adjusted;
    const at = new Map(order.its.map((k, n) => [k, n]));
    return [...adjusted].sort((a, b) => (at.get(a.key) ?? at.size) - (at.get(b.key) ?? at.size));
  });
  // Options that left over a minute ago are dropped; with none left, a list asked for long ago is asked again.
  const planRows = $derived.by(() => {
    void accents;
    if (!plan) return [];
    const its = planIts.filter(it => it.depart_at > nowS - 60);
    // «Αργότερα» merges pages sorted by departure; the badge stays on the ranked best trip, not the first card.
    const bestAt = relation === "far" && its.length > 1 ? itKey((live ? rankLive(its) : its)[0]) : null;
    return its.map(it => {
      const s = planSummary(it, plan!.r, nowS);
      const at = itKey(it);
      const legs = it.legs.filter(l => l.kind === "ride");
      const rides = s.rides.map((ride, j) => ({
        ...ride, quiet: live && ride.kind === "bus" && legs[j].source !== "live",
      }));
      const firstBus = rides.find(ride => ride.kind === "bus");
      const walkMin = s.chain.reduce((n, c) => n + (c.kind === "walk" ? c.min : 0), 0);
      const times = timeBreakdown(it);
      return { at, ...s, rides, tight: planTight(it, s), best: at === bestAt, quiet: firstBus?.quiet ?? false, walkMin,
        times: times ? timeBreakdownText(times, s.mins) : null };
    });
  });
  const boardInfo = $derived.by(() => {
    void nowS;
    if (!plan || !live) return {} as Record<string, ReturnType<typeof plannerBoardInfo>>;
    const next: Record<string, ReturnType<typeof plannerBoardInfo>> = {};
    for (const it of planIts) {
      const first = firstRideLeg(it);
      const arrivals = first?.from.stop ? boards?.by[first.from.stop] ?? [] : [];
      const info = plannerBoardInfo(it, plan.r, nowS, arrivals);
      if (info) next[itKey(it)] = info;
    }
    return next;
  });
  $effect(() => {
    if (departure == null && !last && plan && !planRows.length && !detail && plan.r.itineraries.length && plan.r.after < nowS - 60) untrack(() => { plan = null; planGen++; });   // one request, not one a second
  });
  // loading: asked, no answer yet; ok: timed trips to show; none: the backend has none (or failed): the lines show.
  const planState = $derived<"off" | "loading" | "ok" | "none">(
    !planKey ? "off" : plan?.key === planKey ? (!planRows.length ? "none" : ready ? "ok" : "loading") : planFail === planKey ? "none" : "loading");
  const walkCard = $derived.by((): { m: number; min: number } | null => {
    if (anyEnd || !from || !to) return null;
    if (plan?.r.walk_only) {
      const w = plan.r.walk_only;
      return { m: w.distance_m, min: Math.max(1, Math.round(w.duration_s / 60)) };
    }
    if (relation === "close") {
      const w = walkEstimate(endsGapM(from, to));
      return { m: w.m, min: w.min };
    }
    return null;
  });
  // Under the timed trips, the lines that go there too (the stop index), without those a timed trip already rides.
  // The lines from the stop index are all buses.
  const others = $derived(planState === "ok" && trips ? otherRoutes(planRows, trips, xfers) : null);
  const fallback = $derived(planState === "off" || planState === "none");
  // Simple with no route to show (empty or failed): the full controls (time, modes, radius) stay one tap away.
  const moreRecovery = $derived(
    !!from && !!to && !walkFirst && !full && !samePoint
    && planState !== "loading" && planState !== "ok"
    && (!!data || failed)
    && !(trips && (trips.length > 0 || xfers.length > 0)),
  );

  // The key of the timed trip on the map; null once a line replaced it (app.showTrip clears app.tripPlan).
  const planOn = $derived(app.tripPlan && planSel && planSel.key === planKey ? planSel.at : null);
  const planShown = $derived.by(() => {
    void accents;
    const it = planOn == null ? null : planIts.find(x => itKey(x) === planOn);
    return it && plan ? planSummary(it, plan.r, nowS) : null;
  });
  function showPlanOnMap(at: string) {
    const first = !app.tripPlan;
    const r = plan!.r, it = planIts.find(x => itKey(x) === at)!, fc = planFC(it, r, { steps: planSteps(it, r), active: -1 });
    app.showPlan(fc);
    app.tripStops = planStops(it, r);
    planSel = { key: plan!.key, at };
    picked = null;
    // Frame the route when it first appears; looking at another leg or option only highlights it (no camera jump).
    if (first) app.fitPoints(fc.features.flatMap(f => f.geometry.coordinates as [number, number][]));
  }
  // A trip tapped: on the map, and its steps in the planner.
  function openDetail(at: string) {
    showPlanOnMap(at);
    detail = at;
    alertOpen = false;
    planAlert = null;
    openInline = null;
    tgBusy = false;
    tgSent = false;
    tgFallback = false;
  }
  function backToList() {
    detail = null;
    alertOpen = false;
    planAlert = null;
    openInline = null;
  }
  // New timed trips with none of them on the map: the first one shows there, as a preview.
  $effect(() => {
    if (planState !== "ok" || !plan || !ready || order?.key !== plan.key) return;
    const key = plan.key, first = planRows[0]?.at;
    untrack(() => { if (first && planSel?.key !== key && !app.tripPlan) showPlanOnMap(first); });
  });
  // «Όλα τα βήματα» from the follow overlay: open this trip's steps once its plan is loaded.
  $effect(() => {
    const want = app.tripPlannerDetail;
    if (!want || planState !== "ok" || !planRows.some(row => row.at === want)) return;
    untrack(() => {
      app.tripPlannerDetail = null;
      openDetail(want);
    });
  });

  // «Αργότερα»: the next page of trips, after the last one shown.
  let later = $state({ busy: false, failed: false });
  function loadLater() {
    const p = plan, after = p && laterAfter(p.r);
    if (!p || after == null || later.busy || last) return;
    const [a, b, , only] = JSON.parse(p.key) as [Pt, Pt, number | null, string];
    later = { busy: true, failed: false };
    getJSON(planUrl(API_BASE, a, b, after) + only).then(res => {
      if (plan !== p) return;
      const r = res.status === 200 ? parsePlan(res.body) : null;
      if (r) plan = { key: p.key, r: mergePlan(p.r, r) };
      later = { busy: false, failed: !r };
    }, () => { if (plan === p) later = { busy: false, failed: true }; });
  }

  // The steps of the open trip.
  const detailIt = $derived(detail && plan ? planIts.find(x => itKey(x) === detail) ?? null : null);
  const detailSum = $derived.by(() => { void accents; return detailIt && plan ? planSummary(detailIt, plan.r, nowS) : null; });
  const steps = $derived.by((): PlanStep[] => { void accents; return detailIt && plan ? planSteps(detailIt, plan.r) : []; });
  const detailTight = $derived(detailIt && detailSum ? planTight(detailIt, detailSum) : null);
  const changeWait = $derived(detailIt ? planChangeWait(detailIt) : null);
  const detailAlt = $derived.by(() => {
    if (!detail || !detailTight || !detailSum) return null;
    const alt = planAlternative(planRows, detail);
    return alt ? { ...alt, diff: alt.mins - detailSum.mins } : null;
  });
  const remindKey = $derived(detail && detailIt ? detail : "");
  const remindOn = $derived(!!app.tripRemind && app.tripRemind.key === remindKey);
  const reminded = $derived(!!app.tripReminded && app.tripReminded.key === remindKey);
  const remindCopy = $derived.by(() => {
    if (!detailSum) return "";
    if (!remindOn) return "Υπενθύμιση όταν έρθει η ώρα.";
    const at = `Θα σου πω στις ${detailSum.depart}${detailSum.leaveIn > 0 ? ` (σε ${detailSum.leaveIn}′)` : ""}.`;
    if (typeof Notification === "undefined") return `${at} Μόνο μέσα στη σελίδα: ο browser δεν στέλνει ειδοποιήσεις.`;
    if (notifyPerm === "granted") return `${at} Με ειδοποίηση και μέσα στη σελίδα.`;
    if (notifyPerm === "denied") return `${at} Μόνο μέσα στη σελίδα: οι ειδοποιήσεις είναι κλειστές στον browser.`;
    return `${at} Μόνο μέσα στη σελίδα: δεν δόθηκε άδεια ειδοποιήσεων.`;
  });
  function toggleRemind(on: boolean) {
    if (!detailIt || !detailSum) return;
    if (!on) { if (remindOn) app.setTripRemind(null); return; }
    // The permission prompt must open right in the click, before any await.
    if (typeof Notification === "undefined") notifyPerm = null;
    else {
      notifyPerm = Notification.permission;
      if (Notification.permission === "default") {
        try {
          const asked = Notification.requestPermission(p => { notifyPerm = p; });
          if (asked && typeof asked.then === "function") void asked.then(p => { notifyPerm = p; });
        } catch { /* no prompt in this browser */ }
      }
    }
    app.setTripRemind({ key: remindKey, at: detailIt.depart_at, text: `${from?.label ?? ""} → ${to?.label ?? ""} · ξεκίνα στις ${detailSum.depart}` });
  }
  // A tracked bus moved: the armed reminder moves with it, also with its steps closed.
  $effect(() => {
    const r = app.tripRemind;
    const it = r && planIts.find(x => itKey(x) === r.key);
    if (!r || !it || !plan || Math.abs(r.at - it.depart_at) < 60) return;
    untrack(() => app.setTripRemind({ key: r.key, at: it.depart_at, text: `${from?.label ?? ""} → ${to?.label ?? ""} · ξεκίνα στις ${planSummary(it, plan!.r, nowS).depart}` }));
  });
  // The trip as the bot checks it (push.ts) and the message Telegram shows when the bot has no link yet.
  const detailShare = $derived(from && to && detailSum ? planShareText(from.label, to.label, detailSum) : "");
  function tripSpec(): TripShareSpec | null {
    if (!from || !to || !detailIt || !detailSum) return null;
    const boards = detailIt.legs.filter(l => l.kind === "ride");
    return {
      from: from.label, to: to.label, depart: detailSum.depart, arrive: detailSum.arrive, mins: detailSum.mins,
      transfers: detailSum.transfers,
      rides: detailSum.rides.map((r, i) => ({ line: r.line, from: r.from, to: r.to, headsign: r.headsign, at: hhmm(boards[i].depart_at) })),
      url: `${location.origin}/${app.cityId}/${tripQuery(from, to)}`, city: app.cityId,
    };
  }
  function changeKind(k: number): string {
    const prev = steps[k - 1];
    if (prev?.kind === "station" && prev.change) return `αλλαγή γραμμής στον σταθμό ${prev.station}`;
    if (prev?.kind === "station" && prev.exit) return `αλλαγή μετά την έξοδο από ${prev.station}`;
    if (prev?.kind === "walk") return `αλλαγή σε άλλη στάση · περπάτημα ${prev.min}′`;
    return "αλλαγή στην ίδια στάση";
  }
  function nextRideStop(k: number): string | null {
    const next = steps[k + 1];
    return next?.kind === "ride" ? next.fromStop : null;
  }
  function nextRideLine(k: number): string | undefined {
    const r = steps.slice(k).find(x => x.kind === "ride");
    return r?.kind === "ride" ? r.ride.line : undefined;
  }
  function toggleStepStop(key: string, stopId: string | null, name: string, at?: [number, number]) {
    if (!stopId) { openStopCard(null, name, at); return; }
    openInline = openInline === key ? null : key;
  }
  const stepIcon = (r: PlanRide): IconName => r.kind;
  // The station exits (OSM, offline): loaded once, named on the entry/exit steps.
  let metroExits = $state.raw<MetroExits | null>(cachedMetroExits());
  $effect(() => {
    if (!detailIt) return;
    let live = true;
    if (!metroExits) void loadMetroExits().then(() => { if (live) metroExits = cachedMetroExits(); });
    return () => { live = false; };
  });
  const exitFor = (k: number) => metroExits && from && to ? stepExit(metroExits, steps, k, from.pts[0], to.pts[0]) : null;
  type StationStep = Extract<PlanStep, { kind: "station" }>;
  function stationTitle(st: StationStep): string {
    if (st.entry) return `Στην αποβάθρα · σταθμός ${st.station}`;
    if (st.exit) return `Έξοδος από τον σταθμό ${st.station}`;
    return st.line ? `Αλλαγή στη ${st.line} · ${st.station}` : `Αλλαγή · ${st.station}`;
  }
  function stationColor(k: number): string {
    const st = steps[k];
    if (st?.kind !== "station") return "var(--muted)";
    if (st.exit) {
      for (let i = k - 1; i >= 0; i--) {
        const p = steps[i];
        if (p.kind === "ride") return p.ride.color;
        if (p.kind === "station") break;
      }
      return "var(--muted)";
    }
    for (let i = k + 1; i < steps.length; i++) {
      const p = steps[i];
      if (p.kind === "ride") return p.ride.color;
      if (p.kind === "station") break;
    }
    return "var(--muted)";
  }
  // A stop or station of a step tapped: its card opens over the map and the planner folds to its summary (unfolded,
  // the steps are back). Without a card id the map just goes to its point.
  function openStopCard(stopId: string | null, name: string, at?: [number, number]) {
    const card = stopCardOf(stopId, name, app.metro);
    const onPage = app.simplePage;
    if (card) {
      if (onPage) close();
      app.push(card, { frame: true });
    }
    else if (at) app.flyTo([at[1], at[0]]);
    if (!onPage) {
      folded = true;
      (document.activeElement as HTMLElement | null)?.blur?.();
    }
  }

  // The stop or station id of a station step: the ride before it (its get-off) or after it (its boarding).
  function stationStopId(k: number): string | null {
    const st = steps[k];
    if (st?.kind !== "station") return null;
    if (st.exit) {
      for (let i = k - 1; i >= 0; i--) { const p = steps[i]; if (p.kind === "ride") return p.toStop; if (p.kind === "station") break; }
    }
    for (let i = k + 1; i < steps.length; i++) { const p = steps[i]; if (p.kind === "ride") return p.fromStop; if (p.kind === "station") break; }
    for (let i = k - 1; i >= 0; i--) { const p = steps[i]; if (p.kind === "ride") return p.toStop; }
    return null;
  }

  // The stop a walk step ends at (the next ride's boarding stop), when there is one.
  function walkStopId(k: number): string | null {
    for (let i = k + 1; i < steps.length; i++) {
      const p = steps[i];
      if (p.kind === "ride") return p.fromStop;
      if (p.kind !== "station") break;
    }
    return null;
  }

  // «Στείλε το στο Telegram»: the bot's start link with the trip when the server takes it, else the plain share
  // link. The window is opened synchronously in the click so popup blockers let it through.
  async function sendTelegram() {
    const trip = tripSpec();
    if (!trip || !detailShare || tgBusy) return;
    tgBusy = true;
    tgSent = false;
    const pre = window.open("about:blank", "_blank");
    try {
      tgFallback = !(await shareTripTelegram(trip, detailShare, trip.url!, pre));
    } catch {
      tgFallback = true;
    } finally {
      tgBusy = false;
      tgSent = true;
    }
  }
  // «Ακολούθησέ τη»: the map follows this trip; the planner closes but its map path and stops stay.
  function startFollow() {
    if (!detailIt || !detailSum || !plan || !detail || !from || !to) return;
    const share = tripSpec();
    if (!share || !detailShare) return;
    handedOff = true;
    planSel = null;
    memo.plan = null;
    app.startTripFollow({
      steps, it: detailIt, r: plan.r, itKey: detail, from: from.label, to: to.label,
      share, shareText: detailShare,
      remindKey, remindAt: detailIt.depart_at, remindText: `${from.label} → ${to.label} · ξεκίνα στις ${detailSum.depart}`,
    });
    onclose();
  }

  // The result shown alone (a line, or "l1>l2" for a change), with its stops on the map.
  let picked = $state<string | null>(null);
  const stopAt = (k: number) => ({ at: ptOf(k), name: stop(k) });
  const xkey = (x: TripTransfer) => `${x.legs[0].line}>${x.legs[1].line}`;
  function solo(t: TripLine) {   // shown alone (showTrip takes a timed trip off the map; planSel stays, so no preview comes back)
    const v = t.variants[0];
    app.showTrip([{ id: t.line, variants: t.variants.map(x => x.id) }], true);
    app.tripStops = [stopAt(v.from), stopAt(v.to)];
    picked = t.line;
  }
  function pickXfer(x: TripTransfer) {   // another trip than the alert's: the alert ends
    const [a, b] = x.legs;
    app.showTrip([{ id: a.line, variants: [a.id] }, { id: b.line, variants: [b.id] }]);
    app.tripStops = [stopAt(a.from), stopAt(a.to), ...(stop(b.from) === stop(a.to) ? [] : [stopAt(b.from)]), stopAt(b.to)];
    picked = xkey(x);
  }
  // A picked result whose lines were closed meanwhile is no longer shown alone.
  $effect(() => {
    if (!picked) return;
    const lines = picked.split(">");
    if (lines.some(l => !app.selected.includes(l))) untrack(() => { picked = null; app.tripStops = []; });
  });
  function showAll() {
    if (trips?.length) app.showTrip(trips.map(t => ({ id: t.line, variants: t.variants.map(v => v.id) })), true);
    app.tripStops = [];
    picked = null;
  }

  // Once per trip, only when the lines are the answer (no timed trips): reopening the planner must not undo
  // picks changed since. On a phone, each new trip folds the planner so the map shows. With no line without
  // a change, the best change is shown.
  $effect(() => {
    if (!busOn) {   // buses turned off: the lines this put on the map leave it, and come back with them
      if (memo.applied) untrack(() => { memo.applied = ""; picked = null; app.tripStops = []; app.dropTripLines(); });
      return;
    }
    if (!trips || !from || !to || !fallback) return;
    const key = JSON.stringify([from.pts, to.pts, radius]);
    if (key === memo.applied) return;
    memo.applied = key;
    untrack(() => {
      if (app.tripPlan) return;   // a timed trip picked before the stops loaded stays
      picked = null;
      app.tripStops = [];
      if (trips.length) app.showTrip(trips.map(t => ({ id: t.line, variants: t.variants.map(v => v.id) })));
      else if (xfers.length) pickXfer(xfers[0]);
    });
    // Not right after a time or a mode was picked: the rider is still in the planner.
    if ((trips.length || xfers.length) && phone() && !app.simplePage && !untrack(() => departAt || modes.length < ALL_MODES.length)) {
      folded = true;
      (document.activeElement as HTMLElement | null)?.blur?.();
    }
  });

  function close() {
    stopSearch();
    app.clearTrip();
    planSel = null;
    memo.plan = null;
    memo.applied = "";
    onclose();
  }

  // The lines of the trip that are on the map, for the folded summary and the alert: which, and where each goes.
  const onMap = $derived((trips ?? []).filter(t => app.selected.includes(t.line)));
  const xferLines = $derived(app.selected.filter(l => !onMap.some(t => t.line === l) && xfers.some(x => x.legs.some(g => g.line === l))));

  // Alert settings, folded until asked for (AlertForm): the stop to wait at (each line's own, or one of the
  // stops nearest the start) and the trip's lines on the map. A new trip resets the stop.
  // A picked change: the alert watches its first line, up to the change stop. A timed trip: its first bus.
  let alertOpen = $state(false);
  let boardName = $state("");
  const xPicked = $derived(xfers.find(x => xkey(x) === picked) ?? null);
  const aTrips = $derived(xPicked ? [legTrip(xPicked.legs[0])] : trips);
  const aOnMap = $derived((aTrips ?? []).filter(t => app.selected.includes(t.line)));
  $effect(() => { void trips; void xPicked; boardName = ""; });
  // Another stop to wait at: not for a change, whose first line is boarded where the change was planned.
  const near = $derived(data && from && to && !xPicked && aOnMap.length ? boardings(data.ix, from.pts, to.pts, radius, aOnMap.map(t => t.line)) : []);
  const board = $derived(near.find(b => b.name === boardName) ?? null);
  const targets = $derived(aTrips ? alertTargets(aTrips, app.selected, board, []) : []);
  // The first bus of the open timed trip, as the stop index knows it (its line between the two stops).
  let planAlert = $state.raw<{ trip: TripLine; from: string } | null>(null);
  const planBus = $derived.by(() => {
    if (!data || !app.cityInfo.alerts) return null;
    const st = steps.find(s => s.kind === "ride" && s.ride.kind === "bus");
    if (!st || st.kind !== "ride") return null;
    const trip = findTrips(data.ix, [st.fromAt], [st.toAt], 150, data.known).find(t => t.line === st.ride.label);
    return trip ? { trip, from: st.ride.from } : null;
  });
  const planTargets = $derived(planAlert ? [{ line: planAlert.trip.line, variants: planAlert.trip.variants.map(({ id, i, from }) => ({ id, i, from })) }] : []);

  const tc = (x: string) => { void accents; return titleCase(x); };   // drawn again when the accents land
  const stop = (k: number) => tc(data?.ix.s[k][0] ?? "");
  const metres = (m: number) => (m < 50 ? "δίπλα" : `≈ ${Math.round(m / 50) * 50} μ.`);
  const icon = (p: Place): IconName => ({ area: "area", stop: "stop", me: "pin", street: "street", poi: "dot", metro: "metro", "metro-any": "metro" } as const)[p.kind ?? "street"];
  const mins = (m: number) => `≈ ${Math.max(1, Math.round(m))}′`;
  // Where a trip gets off: the stop, and for "any metro station" the station there.
  const offAt = (k: number) => { const st = anyEnd && data ? stationAt(ptOf(k)) : null; return st ? `${stop(k)} (σταθμός ${st.name})` : stop(k); };
  const shown = $derived(aTrips ? Math.min(aTrips.length, MAX_LINES) : 0);
  // Where a result goes: the variants that make the trip. The summary follows the direction shown on the map.
  const going = (t: TripLine) => (data ? termini(data.ix, t.line, t.variants.map(v => v.id)).map(titleCase).join(" · ") : "");
  const goingNow = (line: string, variants: string[] = []) => (data ? termini(data.ix, line, app.focus[line] ?? variants).map(titleCase).join(" · ") : "");

  // New results, or the planner opened again: bring the list into view (not while a suggestion list is open).
  let resultsEl: HTMLElement | undefined = $state();
  $effect(() => {
    if (!trips?.length || !fallback || folded || openField) return;
    void tick().then(() => resultsEl?.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }));
  });

  function onkeydown(f: Field, e: KeyboardEvent) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      openField = f;
      const k = Math.max(0, Math.min(opts.length - 1, active + (e.key === "ArrowDown" ? 1 : -1)));
      activeKey = opts[k]?.key ?? null;
    } else if (e.key === "Enter") {
      e.preventDefault();
      const o = openField === f ? opts[active] : undefined;
      if (o) choose(f, o);
    } else if (e.key === "Escape" && openField) {
      e.preventDefault();
      e.stopPropagation();
      openField = null;
    }
  }

  // The metro is in the hint only where the planner knows it (Athens).
  const hint = $derived(app.cityInfo.rail
    ? { from: "Από πού; Στάση, μετρό, διεύθυνση", to: "Προς τα πού; Στάση, μετρό, μαγαζί" }
    : { from: "Από πού; Στάση, διεύθυνση", to: "Προς τα πού; Στάση, διεύθυνση, μαγαζί" });

  const isFolded = $derived(!!(folded && from && to && (planShown || detailSum || trips || planRows.length)));

  function focusTrip(dlg: HTMLDialogElement) {
    untrack(() => {
      if (!phone() || !ends.from.place) dlg.querySelector<HTMLInputElement>("input")?.focus();
    });
  }

  function onTripCancel() {
    if (openField) openField = null;
    else if (detail) backToList();
    else close();
  }
  const canFold = $derived(planState === "ok" || !!trips?.length || xfers.length > 0);
</script>

<!-- A line from the stop index, and a change of two: the rows of the list without times and of «Άλλες διαδρομές». -->
{#snippet tripRow(t: TripLine, k: number)}
  {@const info = app.lineInfo.get(t.line)}
  {@const v = t.variants[0]}
  <li class:out={k >= MAX_LINES} class:picked={picked === t.line}>
    <button type="button" class="chip" style:--c={app.lineColor(t.line).bg} style:--t={app.lineColor(t.line).fg}
      aria-pressed={app.selected.includes(t.line)} title={info?.name}
      onclick={() => { leavePlan(); toggleTripLine(app, t); }}>{t.line}</button>
    <button type="button" class="pick" aria-pressed={picked === t.line} title="Μόνο αυτή στον χάρτη, με τις στάσεις της" onclick={() => solo(t)}>
      <span><b>{mins(t.min)}</b> {stop(v.from)} → {offAt(v.to)}</span>
      <small>{going(t) ? `προς ${going(t)} · ` : ""}{t.stops} {t.stops === 1 ? "στάση" : "στάσεις"} · περπάτημα {metres(t.walk)}{#if k >= MAX_LINES} · εκτός χάρτη (έως {MAX_LINES}){/if}</small>
    </button>
    <a class="maps" href={mapsTo(v.from)} target="_blank" rel="noopener" title="Με τα πόδια ως τη στάση {stop(v.from)}, στο Google Maps"
      aria-label="Με τα πόδια ως τη στάση {stop(v.from)}, στο Google Maps"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <path d="M12 21s-6.5-6.2-6.5-11a6.5 6.5 0 0 1 13 0c0 4.8-6.5 11-6.5 11z" /><circle cx="12" cy="10" r="2.3" /></svg></a>
  </li>
{/snippet}

{#snippet xferRow(x: TripTransfer)}
  {@const [a, b] = x.legs}
  <li class:picked={picked === xkey(x)}>
    <span class="pair">
      <b class="chip on" style:--c={app.lineColor(a.line).bg} style:--t={app.lineColor(a.line).fg}>{a.line}</b>
      <b class="chip on" style:--c={app.lineColor(b.line).bg} style:--t={app.lineColor(b.line).fg}>{b.line}</b>
    </span>
    <button type="button" class="pick" aria-pressed={picked === xkey(x)} title="Αυτές οι δύο στον χάρτη, με τις στάσεις" onclick={() => pickXfer(x)}>
      <span><b>{mins(x.min)}</b> {stop(a.from)} → {stop(a.to)}, αλλαγή: {stop(b.from)} → {offAt(b.to)}</span>
      <small>{a.stops + b.stops} στάσεις · περπάτημα {metres(x.walk)}{#if x.xfer >= 50} και {metres(x.xfer)} στην αλλαγή{/if} · με ~5′ αναμονή</small>
    </button>
    <a class="maps" href={mapsTo(a.from)} target="_blank" rel="noopener" title="Με τα πόδια ως τη στάση {stop(a.from)}, στο Google Maps"
      aria-label="Με τα πόδια ως τη στάση {stop(a.from)}, στο Google Maps"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <path d="M12 21s-6.5-6.2-6.5-11a6.5 6.5 0 0 1 13 0c0 4.8-6.5 11-6.5 11z" /><circle cx="12" cy="10" r="2.3" /></svg></a>
  </li>
{/snippet}

<svelte:document onpointerdown={e => { if (openField && !(e.target as Element).closest?.(".ends")) openField = null; }} />

{#snippet ride(r: PlanRide, quiet = false)}
  <span class="mode" class:quiet style:--c={r.color} style:--t={r.text}><Icon name={stepIcon(r)} size={14} />{r.label}</span>{#if r.altLines?.length}{#each r.altLines.slice(0, 2) as alt (alt.label)}<span class="mode alt" class:quiet style:--c={alt.bg} style:--t={alt.fg}>{alt.label}</span>{/each}{/if}
{/snippet}

{#snippet via(ex: { exit: NamedMetroExit; entry: boolean }, label: string)}
  <span class="via">
    <Icon name="exit" size={14} />
    <span>{label}: {ex.exit.name}</span>
    {#if ex.exit.wheelchair}<span class="lift" role="img" aria-label="Ανελκυστήρας" title="Ανελκυστήρας"><Icon name="lift" size={14} /></span>{/if}
  </span>
{/snippet}

<ModalSheet
  modal={!isFolded && !app.mapPick && !app.simple}
  hidden={narrow.current && !!app.mapPick}
  labelledby="trip-h"
  initialFocus={focusTrip}
  onclose={close}
  oncancel={onTripCancel}
>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="trip" class:folded={isFolded} class:simple={app.simple}
    onkeydown={e => { if (e.key === "Escape" && !openField) { e.preventDefault(); e.stopPropagation(); if (detail) backToList(); else close(); } }}>
  {#if folded && from && to && (planShown || detailSum || trips || planRows.length)}
    {@const p = planShown ?? detailSum}
    <span id="trip-h" class="sr">Διαδρομή</span>
    <div class="row">
      <button type="button" class="summary" aria-expanded="false" onclick={() => (folded = false)}>
        <b>{from.label} → {to.label}</b>
        {#if p}
          <span class="sline"><span class="tnum">{p.depart} → {p.arrive} · {p.mins}′</span>{#each p.rides as r, j (j)}{@render ride(r)}{/each}</span>
        {:else if trips}
        <small>{#if trips.length}{trips.length} {trips.length === 1 ? "γραμμή" : "γραμμές"}{#if trips.length > MAX_LINES} · {MAX_LINES} στον χάρτη{/if}{:else if xfers.length}με μία αλλαγή{/if}{#if app.alert} · <Bell label="ειδοποίηση" />{/if}</small>
        {/if}
        {#if !p && (onMap.length || xferLines.length)}
          <span class="lines">
            {#each onMap as t (t.line)}
              <span class="ln" style:--c={app.lineColor(t.line).bg}><b>{t.line}</b>{#if goingNow(t.line, t.variants.map(v => v.id))}<i>→ {goingNow(t.line, t.variants.map(v => v.id))}</i>{/if}</span>
            {/each}
            {#each xferLines as l (l)}
              <span class="ln" style:--c={app.lineColor(l).bg}><b>{l}</b>{#if goingNow(l)}<i>→ {goingNow(l)}</i>{/if}</span>
            {/each}
          </span>
        {/if}
      </button>
      <button type="button" class="icon" aria-label="Κλείσιμο διαδρομής" title="Κλείσιμο" onclick={close}><Icon name="close" size={18} /></button>
    </div>
  {:else if detailIt && detailSum}
    {@const s = detailSum}
    {@const leave = leaveText(s.leaveIn)}
    <div class="row">
      <button type="button" class="back" onclick={backToList}><span aria-hidden="true">←</span> Όλες οι διαδρομές</button>
      <h2 id="trip-h" class="sr">Η διαδρομή βήμα βήμα</h2>
      {#if !app.simplePage}
        <button type="button" class="icon" aria-label="Σύμπτυξη" title="Σύμπτυξη" onclick={() => (folded = true)}>
          <svg viewBox="0 0 12 8" width="14" height="10" aria-hidden="true"><path d="M1 6.5l5-5 5 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>
        </button>
      {/if}
      <button type="button" class="icon" aria-label="Κλείσιμο διαδρομής" title="Κλείσιμο" onclick={close}><Icon name="close" size={18} /></button>
    </div>
    <div class="dsum">
      <span class="top"><b class="dur">{s.mins}′</b><span class="span tnum">{s.depart} → {s.arrive}</span>{#if leave}<span class="leave" class:now={!s.leaveIn}>{leave}</span>{/if}</span>
      <small>{changesText(s.transfers)} · {walkText(s.walk_m)}</small>
      <small class="feas" class:tight={!!detailTight}>{detailTight ? "Οριακά" : (changeWait != null ? `Προλαβαίνεις · φτάνεις ${changeWait}′ πριν την αλλαγή` : "Προλαβαίνεις")}</small>
    </div>
    {#if detailTight}
      <div class="tightbox" role="status">
        <span>
          <b>{detailTight}</b>
          {#if detailAlt}
            <small>Πιο άνετη επιλογή: {detailAlt.depart} → {detailAlt.arrive} · {detailAlt.mins}′{detailAlt.diff === 0 ? " · ίδια διάρκεια" : ` (${detailAlt.diff > 0 ? "+" : ""}${detailAlt.diff}′)`}</small>
          {/if}
        </span>
        {#if detailAlt}<button type="button" class="altshow" onclick={() => openDetail(detailAlt.at)}>Δες την</button>{/if}
      </div>
    {/if}
    {#if reminded && app.tripReminded}
      <div class="reminded" role="alert">
        <span><Bell /> Ώρα να ξεκινήσεις! {app.tripReminded.text}</span>
        <button type="button" class="link" onclick={() => app.clearTripReminded()}>Εντάξει</button>
      </div>
    {/if}
    <div class="acts">
      <button type="button" class="share followstart" onclick={startFollow}>{s.leaveIn > 0 ? `Ξεκίνα στις ${s.depart} · Ακολούθησέ τη` : "Ακολούθησέ τη"}</button>
    </div>
    <div class="remind">
      <label class="rrow">
        <span class="txt"><b><Bell label="Υπενθύμιση" /> Πες μου πότε να ξεκινήσω</b><small>{remindCopy}</small></span>
        <input type="checkbox" class="tog" checked={remindOn} aria-label="Πες μου πότε να ξεκινήσω" onchange={e => toggleRemind(e.currentTarget.checked)} />
      </label>
      <div class="rrow tg">
        <span class="txt"><b>Στείλε το στο Telegram</b><small>{tgBusy ? "Άνοιγμα Telegram…" : tgSent ? `Άνοιξε το Telegram · Ξεκίνα στις ${s.depart}` : "Η διαδρομή και η ώρα έναρξης."}</small></span>
        <button type="button" class="share tgbtn" disabled={tgBusy} data-via={tgSent ? (tgFallback ? "share" : "bot") : undefined} onclick={sendTelegram}>Στείλε το στο Telegram</button>
      </div>
    </div>
    <ol class="steps" aria-label="Βήματα">
      <li class="st end start"><span class="t tnum">{s.depart}</span><i class="node" aria-hidden="true"></i><b>{from?.label}</b></li>
      {#each steps as st, k (k)}
        {#if st.kind === "station"}
          {@const ex = st.entry || st.exit ? exitFor(k) : null}
          {#if st.exit}
            <!-- Leaving the station is not a boarding stop: no station board/card reopens from here. -->
            <li class="st station exit" class:preview={app.tripPreviewLeg === k} style:--c={stationColor(k)}>
              <span class="body">
                <button type="button" class="step-preview step-exit" aria-pressed={app.tripPreviewLeg === k} onclick={() => app.setTripPreviewLeg(k)}>
                  <span class="stile static"><Icon name="stairs" size={15} /><span>{stationTitle(st)}</span><span class="tnum">{st.min}′</span></span>
                </button>
                {#if ex}
                  {@render via(ex, "Έξοδος")}
                  <a class="exitdir" href={walkUrl([ex.exit.lat, ex.exit.lon])} target="_blank" rel="noopener"
                    aria-label="Οδηγίες με τα πόδια στο Google Maps για {ex.exit.name}">Οδηγίες</a>
                {/if}
              </span>
            </li>
          {:else}
            <li class="st station" class:preview={app.tripPreviewLeg === k} style:--c={stationColor(k)}>
              <span class="body">
                <button type="button" class="stile" title="Γραμμές που περνούν από τον σταθμό" aria-expanded={openInline === `${k}:station`} onclick={() => toggleStepStop(`${k}:station`, stationStopId(k), st.station, st.at)}>
                  <Icon name="stairs" size={15} /><span>{stationTitle(st)}</span><span class="tnum">{st.min}′</span><span class="caret" class:open={openInline === `${k}:station`} aria-hidden="true"></span>
                </button>
                {#if ex}{@render via(ex, st.entry ? "Είσοδος" : "Έξοδος")}{/if}
                <button type="button" class="step-preview legbtn" aria-pressed={app.tripPreviewLeg === k} aria-label="Προβολή στον χάρτη: {stationTitle(st)}" onclick={() => app.setTripPreviewLeg(k)}>
                  <Icon name="map" size={13} /><span>Στον χάρτη</span>
                </button>
              </span>
              {#if openInline === `${k}:station` && stationStopId(k)}
                <div class="inline-board"><StopBoardMini {app} stopId={stationStopId(k)!} name={st.station} oncard={() => openStopCard(stationStopId(k), st.station, st.at)} /></div>
              {/if}
            </li>
          {/if}
        {:else if st.kind === "walk"}
          <li class="st walk" class:preview={app.tripPreviewLeg === k}>
            <span class="body">
              <button type="button" class="wline step-preview" aria-pressed={app.tripPreviewLeg === k} onclick={() => app.setTripPreviewLeg(k)}><Icon name="walk" size={15} /> Περπάτημα {Math.round(st.m / 10) * 10} μ. · {st.min}′</button>
              {#if st.toName && walkStopId(k) && walkStopId(k) !== nextRideStop(k)}
                <button type="button" class="sname inline" title="Γραμμές που περνούν από τη στάση" aria-expanded={openInline === `${k}:walk`} onclick={() => toggleStepStop(`${k}:walk`, walkStopId(k), st.toName!, st.to)}>ως {st.toName} <span class="caret" class:open={openInline === `${k}:walk`} aria-hidden="true"></span></button>
              {:else}
                <small>{st.toName ? `ως ${st.toName}` : `ως ${to?.label ?? "τον προορισμό"}`}</small>
              {/if}
              <a class="dir" href={walkUrl(st.to)} target="_blank" rel="noopener"
                aria-label="Οδηγίες με τα πόδια {st.toName ? `ως ${st.toName}` : "ως τον προορισμό"}, στο Google Maps">Οδηγίες</a>
            </span>
            {#if openInline === `${k}:walk` && walkStopId(k) && st.toName && walkStopId(k) !== nextRideStop(k)}
              <div class="inline-board"><StopBoardMini {app} stopId={walkStopId(k)!} name={st.toName} line={nextRideLine(k)} oncard={() => openStopCard(walkStopId(k), st.toName!, st.to)} /></div>
            {/if}
          </li>
        {:else}
          {@const ex = exitFor(k)}
          {#if st.change}<li class="st xfer"><span class="body"><Icon name="swap" size={14} /> {changeKind(k)} · αναμονή {st.wait}′</span></li>{/if}
          <li class="st ride" class:preview={app.tripPreviewLeg === k} style:--c={st.ride.color}>
            <span class="sl"><span class="t tnum">{st.depart}</span><i class="node" aria-hidden="true"></i>
              <button type="button" class="sname" title="Γραμμές που περνούν από τη στάση" aria-expanded={openInline === `${k}:from`} onclick={() => toggleStepStop(`${k}:from`, st.fromStop, st.ride.from, st.fromAt)}>{st.ride.from} <span class="caret" class:open={openInline === `${k}:from`} aria-hidden="true"></span></button></span>
            <button type="button" class="body step-preview" aria-pressed={app.tripPreviewLeg === k} onclick={() => app.setTripPreviewLeg(k)}>
              <span class="rline">{@render ride(st.ride)}{#if st.ride.headsign}<span class="hs">προς {st.ride.headsign}</span>{/if}</span>
              <small>{st.hops ? `${st.hops} ${st.hops === 1 ? "στάση" : "στάσεις"} · ` : ""}{st.min}′{#if st.ride.altLines?.length} · όποιο έρθει πρώτο{/if}{#if st.live} <span class="arrival live-departure">ζωντανά</span>{:else if st.missed} <span class="arrival">μάλλον χάνεται · ώρα κατ’ εκτίμηση</span>{:else if st.ride.kind === "bus"} <span class="arrival">πρόγραμμα</span>{/if}</small>
              {#if ex}{@render via(ex, "Έξοδος")}{/if}
            </button>
            <span class="sl"><span class="t tnum">{st.arrive}</span><i class="node" aria-hidden="true"></i>
              <button type="button" class="sname" title="Γραμμές που περνούν από τη στάση" aria-expanded={openInline === `${k}:to`} onclick={() => toggleStepStop(`${k}:to`, st.toStop, st.ride.to, st.toAt)}>Αποβίβαση: {st.ride.to} <span class="caret" class:open={openInline === `${k}:to`} aria-hidden="true"></span></button></span>
            {#if openInline === `${k}:from` && st.fromStop}
              <div class="inline-board"><StopBoardMini {app} stopId={st.fromStop} name={st.ride.from} line={st.ride.line} oncard={() => openStopCard(st.fromStop, st.ride.from, st.fromAt)} /></div>
            {/if}
            {#if openInline === `${k}:to` && st.toStop}
              <div class="inline-board"><StopBoardMini {app} stopId={st.toStop} name={st.ride.to} line={st.ride.line} oncard={() => openStopCard(st.toStop, st.ride.to, st.toAt)} /></div>
            {/if}
          </li>
        {/if}
      {/each}
      <li class="st end"><span class="t tnum">{s.arrive}</span><i class="node fin" aria-hidden="true"></i><b>{to?.label}</b></li>
    </ol>
    {#if app.cityInfo.alerts && (planBus || app.alert)}
      <div class="alert">
        {#if app.alert}
          {@const a = app.alert}
          <span><Bell /> {a.lines.map(l => l.line).join(", ")}: {#if a.kind === "leave"}{app.alertLeave ? leaveCountdownText(app.alertLeave) : "Φύγε εγκαίρως"} για τη στάση {a.label}{:else}έως {a.n} {a.n === 1 ? "στάση" : "στάσεις"} πριν από {a.label}{/if}{a.push ? ", και με κλειστή σελίδα" : ""}{a.rep ? ` · ${repText(a.rep)}` : ""}.</span>
          <button type="button" class="link" onclick={() => app.setAlert(null)}>Ακύρωση</button>
        {:else if planBus}
          <button type="button" class="lead" aria-expanded={alertOpen} aria-controls="trip-alert"
            onclick={() => { planAlert = planBus; alertOpen = !alertOpen; }}>
            <Bell /> Ειδοποίηση για το {planBus.trip.line}
            <svg viewBox="0 0 12 8" width="12" height="8" aria-hidden="true" class:up={alertOpen}><path d="M1 1.5l5 5 5-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>
          </button>
        {/if}
      </div>
      {#if alertOpen && !app.alert && planAlert}
        <div id="trip-alert">
          <AlertForm {app} lines={planTargets} label={planAlert.from} onstarted={() => (alertOpen = false)} />
        </div>
      {/if}
    {/if}
  {:else}
    <div class="row">
      {#if narrow.current}<button type="button" class="tripback" aria-label="Πίσω στον χάρτη" title="Πίσω στον χάρτη" onclick={close}>‹</button>{/if}
      <h2 id="trip-h">Διαδρομή</h2>
      {#if ends.from.text || ends.to.text}<button type="button" class="wipe" onclick={() => app.deleteTrip()}>Καθαρισμός</button>{/if}
      {#if canFold && !app.simplePage}
        <button type="button" class="icon" aria-label="Σύμπτυξη" title="Σύμπτυξη" onclick={() => (folded = true)}>
          <svg viewBox="0 0 12 8" width="14" height="10" aria-hidden="true"><path d="M1 6.5l5-5 5 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>
        </button>
      {/if}
      <button type="button" class="icon" aria-label="Κλείσιμο διαδρομής" title="Κλείσιμο" onclick={close}><Icon name="close" size={18} /></button>
    </div>

    <div class="ends" class:listing={!!openField}>
      {#each FIELDS as f (f)}
        {@const e = ends[f]}
        <div class="field {f}">
          <i class="mark {f}" aria-hidden="true"></i>
          <input id="trip-{f}" bind:this={inputs[f]} type="search" autocomplete="off" spellcheck="false" enterkeyhint="search"
            aria-label={f === "from" ? "Από" : "Προς"} placeholder={hint[f]}
            value={e.text} class:set={!!e.place}
            role="combobox" aria-expanded={openField === f} aria-controls="trip-{f}-list" aria-autocomplete="list"
            aria-activedescendant={openField === f && opts[active] ? `trip-${f}-${active}` : undefined}
            onfocus={() => { openField = f; }} oninput={ev => edit(f, ev.currentTarget.value)} onkeydown={ev => onkeydown(f, ev)} />
        </div>
        <!-- In the flow, not floating: a floating list is cut off by the planner's own scroll box. -->
        {#if openField === f}
            <ul id="trip-{f}-list" class="list" role="listbox" aria-label={f === "from" ? "Αφετηρία" : "Προορισμός"}>
              {#each opts as o, k (o.key)}
                <!-- svelte-ignore a11y_click_events_have_key_events (keyboard goes through the combobox input) -->
                <li id="trip-{f}-{k}" role="option" aria-selected={k === active} class:active={k === active}
                  onpointerdown={ev => ev.preventDefault()} onclick={() => choose(f, o)}>
                  {#if o.me}<span><Icon name="pin" /> {ME}</span>
                  {:else if o.map}<span><Icon name="map" /> Διάλεξε στον χάρτη</span>
                  {:else if o.place}
                    {@const saved = savedPlaceOf(app.savedPlaces, o.place)}
                    <span>{#if saved}<span class="saved-emoji" aria-hidden="true">{savedPlaceEmoji(saved)}</span>{:else}<Icon name={icon(o.place)} />{/if} {tc(o.place.label)}</span>
                    <small>{o.place.kind === "metro-any" ? "η γραμμή που σε πάει πιο γρήγορα σε σταθμό" : o.place.lines.length ? o.place.lines.slice(0, 6).join(" · ") + (o.place.lines.length > 6 ? " …" : "") : o.place.hint ?? ""}</small>
                  {/if}
                </li>
              {:else}
                <li class="empty">{geoBusy ? "Αναζήτηση…" : "Δεν βρέθηκε στάση ή περιοχή με αυτό το όνομα."}</li>
              {/each}
              {#if geoBusy && opts.length}<li class="empty" aria-hidden="true">Αναζήτηση περιοχών…</li>{/if}
            </ul>
          {/if}
      {/each}
      <button type="button" class="swap" hidden={!!openField} aria-label="Αντιστροφή αφετηρίας και προορισμού" title="Αντιστροφή" onclick={swap}><Icon name="swap" size={18} /></button>
    </div>
    {#if !openField && !locating && (emptyField || quickMetro)}
      <div class="quick">
        {#if emptyField}<button type="button" class="qchip" onclick={() => locate(emptyField!)}><Icon name="pin" size={14} /> {ME}</button>{/if}
        {#if emptyField}<button type="button" class="qchip" onclick={() => pickOnMap(emptyField!)}><Icon name="map" size={14} /> Διάλεξε στον χάρτη</button>{/if}
        {#if quickMetro}<button type="button" class="qchip" onclick={() => choose("to", { key: keyOf(quickMetro), place: quickMetro })}><Icon name="metro" size={14} /> Κοντινότερο μετρό</button>{/if}
      </div>
    {/if}
    {#if locating}<p class="note">Εντοπισμός…</p>{/if}
    {#if err}<p class="warn" role="status">{err}</p>{/if}

    {#if samePoint}
      <div class="tightbox same" role="alert">
        <span>Αφετηρία και προορισμός είναι το ίδιο σημείο.</span>
        <button type="button" class="altshow" onclick={() => { edit("to", ""); inputs.to?.focus(); }}>Άλλαξε προορισμό</button>
      </div>
    {:else}
    {#if from && to && !walkFirst && full}
      <div class="when">
        {#snippet departTimeInput()}
          <input type="time" aria-label="Ώρα αναχώρησης" value={departAt ?? soonHHMM()} step="300"
            onchange={ev => { setDeparture(ev.currentTarget.value || null); }} />
        {/snippet}
        <RadioGroup
          class="depart-seg"
          label="Πότε φεύγεις"
          value={last ? "last" : departAt ? "at" : "now"}
          options={[
            { value: "now", label: "Τώρα" },
            { value: "at", label: "Αναχώρηση στις", extra: departTimeInput },
            { value: "last", label: "Τελευταίο" },
          ]}
          onchange={v => {
            if (v === "now") setDeparture(null);
            else if (v === "last") setLast();
            else if (!departAt) setDeparture(soonHHMM());
          }}
        />
        {#if departureDay}<span class="note" aria-live="polite">{departureDay}</span>{/if}
        {#if app.cityId === "athens"}
          <div class="modes" role="group" aria-label="Μέσα">
            {#each PLAN_MODES as m (m.id)}<button type="button" aria-pressed={modes.includes(m.id)} onclick={() => setModes(toggleMode(modes, m.id))}>{m.label}</button>{/each}
          </div>
        {/if}
        {#if fallback && relation === "far"}
          <label class="radius" title="Πόσο περπάτημα ως τη στάση">Περπάτημα ≤
            <select bind:value={radius}>{#each RADII as r (r)}<option value={r}>{r} μ.</option>{/each}</select>
          </label>
        {/if}
      </div>
    {/if}

    <!-- A timed trip by metro or tram already holds it (the backend plans it): the estimate shows until one does. -->
    {#if byMetro && modes.includes(byMetro.line.startsWith("T") ? "tram" : "metro") && !hasRail(planRows) && planState !== "loading"}<p class="metro"><Icon name="metro" /> Με {byMetro.line}: {byMetro.from} → {byMetro.to}{#if byMetro.walk >= 50} · περπάτημα {metres(byMetro.walk)}{/if}. Συνήθως πιο γρήγορα από το λεωφορείο.</p>{/if}

    {#if walkCard && to}
      {@const w = walkCard}
      <a class="walkonly" href={walkUrl(centre(to.pts))} target="_blank" rel="noopener"
        aria-label="Με τα πόδια ως {to.label}, στο Google Maps">
        <span class="wl-icon"><Icon name="walk" size={18} /></span>
        <span class="mid"><b>Με τα πόδια</b><small>{metres(w.m)} · περίπου {w.min}′</small></span>
        <span class="when-end"><b class="tnum">{w.min}′</b></span>
      </a>
    {/if}
    {#if walkFirst && !anyEnd && !anyFrom}
      <button type="button" class="later" onclick={() => { transitFor = pairKey; }}>Δείξε και συγκοινωνία</button>
    {/if}

    {#if planState === "loading"}
      <h3 class="sub">Επόμενες διαδρομές</h3>
      <ol class="cards" aria-busy="true" aria-label="Αναζήτηση διαδρομών">
        {#each [0, 1, 2] as k (k)}<li class="skel"><i></i><i></i><i></i></li>{/each}
      </ol>
    {:else if planState === "ok"}
      <h3 class="sub">Επόμενες διαδρομές</h3>
      <ol class="cards">
        {#each (full ? planRows : bestPlusOne(planRows)) as p (p.at)}
          {@const board = boardInfo[p.at]}
          {@const inMin = board?.kind === "live" && board.arrivalAt != null ? Math.max(0, Math.round((board.arrivalAt - nowS) / 60)) : null}
          <li>
            <button type="button" class="card" class:on={planOn === p.at} class:quiet={p.quiet} aria-pressed={planOn === p.at} onclick={() => openDetail(p.at)}>
              <span class="go" class:live={departure == null && inMin != null}>
                {#if departure != null || p.leaveIn >= 60}<small>στις</small><b class="clock">{p.depart}</b>
                {:else if p.leaveIn}<small>φύγε σε</small><b>{p.leaveIn}′</b>
                {:else}<small>φύγε</small><b>τώρα</b>{/if}
              </span>
              <span class="mid">
                <span class="chain">
                  {#each p.rides as r, j (j)}
                    {#if j}<span class="sep" aria-hidden="true">›</span>{/if}
                    {@render ride(r, r.quiet)}
                  {:else}<span class="walk"><Icon name="walk" size={14} />περπάτημα</span>{/each}
                  {#if p.tight}<span class="warnbadge" title={p.tight}>Οριακά</span>
                  {:else if p.best}<span class="bestbadge">Καλύτερη επιλογή</span>{/if}
                </span>
                <small class="meta">
                  {#if departure == null && inMin != null}<span class="departure live-departure">σε {inMin}′ · live</span>{/if}
                  {#if p.rides.length}<span class="names">{p.rides[0].from} → {p.rides.at(-1)!.to}</span>{/if}
                  {#if p.quiet}<span class="timetable">· πρόγραμμα</span>{/if}
                </small>
                {#if departure == null && board?.warning}<small class="walking-warning">{board.warning}</small>{/if}
              </span>
              <span class="when-end">
                <span class="span tnum"><span class="sr-only">{p.depart}</span> → <b>{p.arrive}</b></span>
                <small class="tnum"><b class="dur">{p.mins}′</b>{#if p.walkMin} · <Icon name="walk" size={12} />{p.walkMin}′{/if}</small>
              </span>
              {#if p.times}<span class="times tnum">{p.times}</span>{/if}
              <span class="sr-only">{changesText(p.transfers)}. {[...new Set(p.rides.map(r => r.headsign).filter(Boolean))].map(h => `προς ${h}`).join(", ")}</span>
            </button>
          </li>
        {/each}
      </ol>
      {#if !full}
        <button type="button" class="morebtn" aria-expanded={more} onclick={() => (more = true)}>Περισσότερα</button>
      {/if}
      {#if full && !plan?.r.last && !last}
        <button type="button" class="later" disabled={later.busy} onclick={loadLater}>{later.busy ? "Αναζήτηση…" : later.failed ? "Αργότερα · δοκίμασε ξανά" : "Αργότερα"}</button>
      {/if}
      {#if full && others && (others.trips.length || others.xfers.length)}
        <h3 class="sub">Άλλες διαδρομές</h3>
        <ol class="results other">
          {#each others.trips as t (t.line)}{@render tripRow(t, 0)}{/each}
          {#each others.xfers as x (xkey(x))}{@render xferRow(x)}{/each}
        </ol>
      {/if}
    {:else if relation === "close"}
      {#if anyEnd}
        <p class="note">{#if walkTo}Ο σταθμός {walkTo.name} είναι {metres(walkTo.d)}: καλύτερα με τα πόδια.{:else}Είναι πολύ κοντά: καλύτερα με τα πόδια.{/if}</p>
      {:else if !walkFirst}
        <p class="note" role="status">{planFail === planKey ? "Δεν φόρτωσαν τα δρομολόγια αυτή τη στιγμή." : "Δεν βρέθηκε συγκοινωνία για τόσο κοντά."}</p>
      {/if}
    {:else if failed}
      <p class="warn">Δεν φόρτωσαν οι στάσεις. <button type="button" class="link" onclick={load}>Ξανά</button></p>
    {:else if !data}
      <p class="note">Φόρτωση στάσεων…</p>
    {:else if !busOn}
      <p class="note">Καμία διαδρομή με αυτά τα μέσα.</p>
    {:else if trips && !trips.length && !xfers.length}
      <p class="note">Καμία γραμμή δεν πάει, ούτε με μία αλλαγή. Δοκίμασε περισσότερο περπάτημα ή κοντινή περιοχή.</p>
    {:else if trips}
      {#if planState === "none"}<p class="note">Χωρίς ώρες αυτή τη στιγμή: οι γραμμές που σε πάνε.</p>{/if}
      {#if !trips.length}<p class="note">Καμία γραμμή λεωφορείου δεν πάει χωρίς αλλαγή.</p>{/if}
      <ol class="results" bind:this={resultsEl}>
        {#each (full ? trips : trips.slice(0, 2)) as t, k (t.line)}{@render tripRow(t, k)}{/each}
      </ol>
      {#if full ? xfers.length > 0 : (trips.length < 2 && xfers.length > 0)}
        <h3 class="sub">Με μία αλλαγή</h3>
        <ol class="results">
          {#each (full ? xfers : xfers.slice(0, 2 - trips.length)) as x (xkey(x))}{@render xferRow(x)}{/each}
        </ol>
      {/if}
      {#if !full}
        <button type="button" class="morebtn" aria-expanded={more} onclick={() => (more = true)}>Περισσότερα</button>
      {/if}
      {#if picked && trips.length}<button type="button" class="link all" onclick={showAll}>Όλες οι γραμμές στον χάρτη</button>{/if}
      {#if shown && app.cityInfo.alerts}
        <div class="alert">
          {#if app.alert}
            {@const a = app.alert}
            <span><Bell /> {a.lines.map(l => l.line).join(", ")}: {#if a.kind === "leave"}{app.alertLeave ? leaveCountdownText(app.alertLeave) : "Φύγε εγκαίρως"} για τη στάση {a.label}{:else}έως {a.n} {a.n === 1 ? "στάση" : "στάσεις"} πριν από {a.label}{/if}{a.push ? ", και με κλειστή σελίδα" : ""}{a.rep ? ` · ${repText(a.rep)}` : ""}.</span>
            <button type="button" class="link" onclick={() => app.setAlert(null)}>Ακύρωση</button>
          {:else}
            <button type="button" class="lead" aria-expanded={alertOpen} aria-controls="trip-alert" onclick={() => (alertOpen = !alertOpen)}>
              <Bell /> Ειδοποίηση
              <svg viewBox="0 0 12 8" width="12" height="8" aria-hidden="true" class:up={alertOpen}><path d="M1 1.5l5 5 5-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>
            </button>
          {/if}
        </div>
        {#if alertOpen && !app.alert && from}
          <div id="trip-alert">
            {#if !targets.length}
              <p class="note">{aOnMap.length ? "Διάλεξε τουλάχιστον μία γραμμή." : "Καμία γραμμή της διαδρομής δεν είναι στον χάρτη: πάτα μία για να τη δείξεις."}</p>
            {/if}
            <AlertForm {app} lines={targets} label={board ? titleCase(board.name) : from.label} onstarted={() => (alertOpen = false)}>
              {#snippet extra()}
                {#if xPicked}<p class="note">Για την πρώτη γραμμή, {xPicked.legs[0].line}, ως την αλλαγή στη στάση {stop(xPicked.legs[0].to)}.</p>{/if}
                {#if near.length > 1}
                  <label class="board">Στάση
                    <select bind:value={boardName}>
                      <option value="">η κοντινότερη κάθε γραμμής</option>
                      {#each near as b (b.name)}<option value={b.name}>{titleCase(b.name)} · {metres(b.walk)} · {b.lines.map(l => l.line).join(", ")}</option>{/each}
                    </select>
                  </label>
                {/if}
              {/snippet}
            </AlertForm>
          </div>
        {/if}
      {/if}
    {:else if !from || !to}
      <p class="note">Διάλεξε από πού και προς τα πού: οι διαδρομές φαίνονται εδώ και στον χάρτη.</p>
    {/if}

    {#if moreRecovery}
      <button type="button" class="morebtn" aria-expanded={more} onclick={() => (more = true)}>Περισσότερα</button>
    {/if}

    {#if data?.stale && fallback && relation !== "close"}<p class="note">Στάσεις από {data.stale.slice(0, 10).split("-").reverse().join("/")}· μπορεί να έχουν αλλάξει.</p>{/if}
    {/if}
  {/if}
  </div>
</ModalSheet>

<style>
  .trip { min-height: 0; padding: 10px 12px 12px; font-size: .8125rem;
    background: var(--panel); border: 1px solid var(--border); border-radius: var(--r-lg); box-shadow: var(--shadow);
    backdrop-filter: blur(8px); box-sizing: border-box; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; }
  /* A phone: the planner is a page of its own, under the map's buttons (Panel.svelte .popwrap.page). */
  @media (max-width: 719px) {
    .trip { flex: 1; border: 0; border-radius: 0; box-shadow: none; background: var(--bg); backdrop-filter: none;
      padding: calc(10px + env(safe-area-inset-top)) 14px calc(20px + env(safe-area-inset-bottom)); }
    /* Folded it is only its summary, a card at the top: the map under it is the point. */
    .trip.folded { flex: none; width: 100%; box-sizing: border-box; padding: 8px 10px; border: 1px solid var(--border);
      border-radius: var(--r-lg); background: var(--panel); box-shadow: var(--shadow); }
    .trip.folded .summary b { white-space: normal; }
  }
  .sr { position: absolute; width: 1px; height: 1px; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .tnum { font-variant-numeric: tabular-nums; }
  .row { display: flex; align-items: center; gap: 4px; }
  h2 { flex: 1; margin: 0; font-size: var(--fs-title); }
  .wipe { flex: none; min-height: 34px; padding: 0 8px; border: 0; border-radius: 8px; background: none; color: var(--accent);
    font: inherit; font-size: .8125rem; font-weight: 600; cursor: pointer; }
  .wipe:hover { background: var(--control); }
  @media (pointer: coarse) { .wipe { min-height: 44px; } }
  .icon { display: grid; place-items: center; flex: none; width: 34px; height: 34px; border: 0; border-radius: 8px; background: none;
    color: var(--muted); font-size: 1.25rem; cursor: pointer; }
  .icon:hover { background: var(--control); color: var(--fg); }
  .share { display: inline-flex; align-items: center; justify-content: center; min-height: 34px; padding: 0 12px; margin: 2px 0 2px;
    border: 1px solid var(--border); border-radius: 10px; background: var(--control); color: var(--fg); font: inherit; font-size: .8125rem;
    font-weight: 600; cursor: pointer; }
  .share:hover { background: var(--control-hover); }
  .acts { display: flex; flex-wrap: wrap; gap: 6px; margin: 4px 0 2px; }
  @media (max-width: 719px) { .acts { flex-direction: column; } .share { width: 100%; box-sizing: border-box; min-height: 40px; } }
  .tripback { flex: none; width: 36px; height: 36px; margin-left: -8px; border: 0; border-radius: 10px; background: none; color: var(--fg);
    font-size: 1.75rem; line-height: 1; cursor: pointer; }
  .tripback:hover { background: var(--control); }
  .feas { font-weight: 600; }
  .feas.tight { color: var(--late-text); }
  .bestbadge { color: var(--ok-text); font-size: .71875rem; font-weight: 600; white-space: nowrap; }
  .warnbadge { padding: 2px 8px; border-radius: var(--r-xs); background: var(--late-text); color: var(--on-late); font-size: .71875rem; font-weight: 700; }
  .tightbox { display: flex; align-items: center; gap: 8px; margin: 4px 0; padding: 8px 10px; border: 1px solid var(--late-text);
    border-radius: 12px; background: var(--warn-bg); font-size: .78125rem; }
  .tightbox.same { margin-top: 8px; font-size: .8125rem; }
  @media (pointer: coarse) { .tightbox.same .altshow { min-height: 44px; } }
  .tightbox span { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .tightbox b { color: var(--late-text); }
  .tightbox small { color: var(--muted); }
  .altshow { flex: none; min-height: 34px; padding: 0 12px; border: 0; border-radius: 10px; background: var(--accent); color: var(--on-accent);
    font: inherit; font-size: .8125rem; font-weight: 700; cursor: pointer; }
  .reminded { display: flex; align-items: center; gap: 8px; margin: 4px 0; padding: 8px 10px; border-radius: 12px;
    background: var(--accent); color: var(--on-accent); font-size: .8125rem; font-weight: 600; }
  .reminded span { flex: 1; display: inline-flex; align-items: center; gap: 5px; }
  .reminded .link { color: inherit; }
  .remind { display: flex; flex-direction: column; margin: 6px 0 2px; border: 1px solid var(--border); border-radius: 12px;
    background: var(--surface); overflow: hidden; }
  .rrow { display: flex; align-items: center; gap: 10px; min-height: 48px; padding: 6px 10px; box-sizing: border-box; cursor: pointer; }
  .rrow + .rrow { border-top: 1px solid var(--border); }
  .rrow.tg { cursor: default; }
  .tgbtn { flex: none; width: auto; min-height: 34px; margin: 0; padding: 0 10px; white-space: nowrap; }
  .tgbtn:disabled { opacity: .5; cursor: default; }
  .rrow .txt { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
  .rrow b { font-size: .8125rem; }
  .rrow small { color: var(--muted); font-size: .71875rem; }
  .tog { appearance: none; flex: none; position: relative; width: 44px; height: 26px; margin: 0; border-radius: 13px;
    background: var(--border-control); cursor: pointer; transition: background .15s; }
  .tog::after { content: ""; position: absolute; top: 3px; left: 3px; width: 20px; height: 20px; border-radius: 50%; background: #fff;
    box-shadow: 0 1px 2px rgba(0, 0, 0, .3); transition: transform .15s; }
  .tog:checked { background: var(--accent); }
  .tog:checked::after { transform: translateX(18px); }
  .tog:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  @media (prefers-reduced-motion: reduce) { .tog, .tog::after { transition: none; } }
  /* Above the step's vertical rail line: an open stop board/card must not have the colored line drawn through it. */
  .inline-board { position: relative; z-index: 2; padding: 0 0 8px; }
  .arrival { display: inline-block; margin-left: 4px; color: var(--muted); font-variant-numeric: tabular-nums; }
  .caret { display: inline-block; width: 0; height: 0; border-left: 4px solid transparent; border-right: 4px solid transparent;
    border-top: 5px solid var(--accent); vertical-align: middle; transition: transform .15s; }
  .caret.open { transform: rotate(180deg); }
  @media (prefers-reduced-motion: reduce) { .caret { transition: none; } }
  .st.preview { background: var(--accent-soft); }
  .st.following { box-shadow: inset 0 0 0 2px var(--accent); border-radius: 10px; background: var(--accent-soft); }
  .st.end.following { background: none; }
  .back { flex: 1; display: inline-flex; align-items: center; gap: 6px; min-height: 34px; padding: 0 8px; margin-left: -6px; border: 0;
    border-radius: 8px; background: none; color: var(--accent); font-size: .875rem; font-weight: 600; text-align: left; cursor: pointer; }
  .back:hover { background: var(--control); }

  /* Folded: one line over the map. */
  .summary { flex: 1; min-width: 0; display: flex; flex-direction: column; align-items: flex-start; gap: 2px; padding: 4px 8px; border: 0;
    border-radius: 8px; background: none; color: var(--fg); text-align: left; cursor: pointer; }
  .summary b { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: .875rem; }
  .summary small { color: var(--muted); }
  .summary:hover { background: var(--control); }
  .sline { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; color: var(--muted); font-size: .75rem; }
  .lines { display: flex; flex-wrap: wrap; gap: 4px; max-width: 100%; margin-top: 4px; }
  .ln { display: inline-flex; align-items: center; gap: 4px; max-width: 100%; padding: 0 8px; border: 2px solid var(--c);
    border-radius: 12px; font-size: .75rem; line-height: 20px; }
  .ln i { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-style: normal; color: var(--muted); }

  /* A and B: one card, a rail from the start's ring to the end's dot, the swap button on the right. */
  .ends { position: relative; display: flex; flex-direction: column; margin-top: 6px; padding: 2px 44px 2px 12px;
    background: var(--surface); border: 1px solid var(--border); border-radius: 14px; }
  .ends:not(.listing)::before { content: ""; position: absolute; left: 17px; top: 27px; height: 32px;
    border-left: 2px dotted var(--muted); opacity: .7; }
  .field { display: flex; align-items: center; gap: 10px; }
  .field.from { border-bottom: 1px solid var(--border); }
  .listing .field.from { border-bottom: 0; }
  .mark { flex: none; width: 12px; height: 12px; box-sizing: border-box; border-radius: 50%; }
  .mark.from { border: 3px solid var(--accent); background: var(--surface); }
  .mark.to { border-radius: 3px; background: var(--fg); }
  /* 16px: iOS zooms into smaller inputs on focus. */
  .field input { flex: 1; min-width: 0; min-height: 42px; padding: 0 6px; border: 0; border-radius: 8px; background: none;
    color: var(--fg); font-size: max(16px, 1rem); }
  .field input:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .field input:focus:not(:focus-visible) { outline: none; }
  .field input::placeholder { color: var(--muted); }
  .field input.set { font-weight: 600; }
  .field:focus-within .mark { box-shadow: 0 0 0 3px var(--accent-soft); }
  .swap { position: absolute; right: 4px; top: calc(50% - 18px); display: grid; place-items: center; width: 36px; height: 36px;
    border: 1px solid var(--border); border-radius: 50%; background: var(--surface); color: var(--muted); cursor: pointer; }
  .swap[hidden] { display: none; }
  .swap:hover { background: var(--control); color: var(--fg); }
  .list { margin: 2px -36px 6px 0; max-height: min(320px, 45dvh); overflow-y: auto; padding: 4px; list-style: none;
    background: var(--control); border-radius: 10px; }
  .list li { display: flex; flex-direction: column; padding: 8px; border-radius: 7px; cursor: pointer; }
  .saved-emoji { display: inline-block; width: 20px; text-align: center; font-size: 1.0625rem; vertical-align: -1px; }
  .list li small { padding-left: 1.6em; color: var(--muted); font-size: .6875rem; }
  .list li.active, .list li:hover { background: var(--panel); }
  .list li.empty { cursor: default; color: var(--muted); font-size: .75rem; background: none; }

  .quick { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
  .qchip { display: inline-flex; align-items: center; gap: 5px; min-height: 32px; padding: 0 12px; border: 1px solid var(--border);
    border-radius: 16px; background: var(--surface); color: var(--fg); font-size: .8125rem; font-weight: 600; cursor: pointer; }
  .qchip:hover { background: var(--control); }

  /* When: «Τώρα» or «Αναχώρηση στις», then the walk radius (only for the lines without times). */
  .when { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; margin-top: 8px; }
  .when :global(.seg.depart-seg) { display: inline-flex; flex-wrap: wrap; align-items: center; max-width: 100%; padding: 2px; border-radius: 18px; background: var(--control); }
  .when :global(.seg.depart-seg button) { flex: none; min-height: 30px; padding: 0 10px; border: 0; border-radius: 16px; background: none; color: var(--muted);
    font-size: .8125rem; font-weight: 600; cursor: pointer; white-space: nowrap; }
  .when :global(.seg.depart-seg > button[aria-checked="true"]), .when :global(.seg.depart-seg .seg-item.on) { background: var(--surface); color: var(--fg); box-shadow: 0 1px 3px rgba(0, 0, 0, .12); }
  .when :global(.seg.depart-seg .seg-item) { display: inline-flex; align-items: center; min-width: 0; max-width: 100%; border-radius: 16px; }
  .when :global(.seg.depart-seg .seg-item button) { padding-right: 4px; background: none; box-shadow: none; }
  .when :global(.seg.depart-seg .seg-item.on button) { color: var(--fg); }
  .when :global(.seg.depart-seg .seg-item input) { width: auto; min-width: 0; max-width: 100%; min-height: 30px; padding: 0 4px 0 0; border: 0; background: none; color: var(--muted); font: inherit;
    font-size: .8125rem; font-weight: 700; font-variant-numeric: tabular-nums; }
  .when :global(.seg.depart-seg .seg-item.on input) { color: var(--fg); }
  .radius { display: inline-flex; align-items: center; gap: 2px; min-height: 30px; padding: 0 4px 0 12px; border: 1px solid var(--border);
    border-radius: 16px; color: var(--muted); font-size: .8125rem; }
  .radius select { min-height: 28px; padding: 0 2px; border: 0; background: none; color: var(--fg); font-size: .8125rem; font-weight: 600; }
  @media (pointer: coarse) { .when :global(.seg.depart-seg .seg-item input), .radius select { font-size: max(16px, 1rem); } }

  .sub { margin: 16px 0 0; font-size: .75rem; color: var(--muted); font-weight: 600; }

  /* A walking-only option from /v2/plan (≤ 1 km): one quiet row above the timed trips. */
  .walkonly { display: grid; grid-template-columns: 44px minmax(0, 1fr) auto; align-items: center; column-gap: 10px; margin-top: 8px; padding: 8px;
    border: 1px solid var(--border); border-radius: var(--r-lg); background: var(--surface); color: var(--fg); text-decoration: none; }
  .walkonly:hover { border-color: var(--muted); }
  .walkonly:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .wl-icon { display: grid; place-items: center; min-height: 44px; border-radius: var(--r-sm); background: var(--control); color: var(--muted); }
  .walkonly .mid b { font-size: .8125rem; }
  .walkonly .mid small { color: var(--muted); font-size: .75rem; }
  .walkonly .when-end b { font-size: .9375rem; }

  /* The timed trips: one compact row each — when to leave, what to ride, when you arrive. */
  .cards { display: flex; flex-direction: column; gap: 8px; margin: 8px 0 0; padding: 0; list-style: none; }
  .card { display: grid; grid-template-columns: 58px minmax(0, 1fr) auto; align-items: center; column-gap: 10px; row-gap: 4px; width: 100%; min-height: 72px;
    padding: 8px; border: 1px solid var(--border); border-radius: var(--r-lg); background: var(--surface); color: var(--fg);
    font-size: .8125rem; text-align: left; cursor: pointer; }
  .card:hover { border-color: var(--muted); }
  .card.on { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
  .go { grid-row: 1 / span 2; align-self: stretch; display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 52px;
    border-radius: var(--r-sm); background: var(--control); font-variant-numeric: tabular-nums; }
  .go small { font-size: .6875rem; font-weight: 600; color: var(--muted); }
  .go b { font-size: 1.25rem; font-weight: 800; line-height: 1.1; }
  .go b.clock { font-size: .9375rem; }
  /* A tracked bus sits on the board plate, as every live time does (app.css). */
  .go.live { background: var(--board); color: var(--board-digit); box-shadow: 0 0 0 1px var(--board-edge); }
  .go.live small { color: inherit; }
  .mid { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  .chain { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
  .sep { color: var(--muted); font-size: .875rem; }
  .chain .walk { display: inline-flex; align-items: center; gap: 1px; color: var(--muted); font-size: .75rem; font-weight: 600; }
  .mode { display: inline-flex; align-items: center; gap: 3px; min-height: 22px; padding: 0 6px; border-radius: 6px;
    background: var(--c); color: var(--t); font-size: .75rem; font-weight: 700; white-space: nowrap; }
  .meta { display: flex; align-items: center; gap: 4px; min-width: 0; color: var(--muted); font-size: .75rem; }
  .names { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .timetable { flex: none; }
  .when-end { display: flex; flex-direction: column; align-items: flex-end; gap: 2px; white-space: nowrap; }
  .when-end .span { font-size: .78125rem; color: var(--muted); }
  .when-end .span b { font-size: .9375rem; color: var(--fg); }
  .when-end small { display: inline-flex; align-items: center; gap: 3px; font-size: .75rem; color: var(--muted); }
  .times { grid-column: 2 / -1; grid-row: 2; font-size: .71875rem; line-height: 1.4; color: var(--muted); }
  .dur { font-weight: 700; }
  /* Timetable-only buses read quieter: outlined lines, no filled block to pull the eye. */
  .card.quiet { background: transparent; }
  .mode.quiet { background: transparent; color: var(--fg); box-shadow: inset 0 0 0 1.5px var(--c); }
  .card.quiet .go b, .card.quiet .when-end .span b { color: var(--muted); }
  .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .modes { display: flex; flex-basis: 100%; gap: 2px; padding: 2px; border-radius: 12px; background: var(--control); }
  .modes button { flex: 1 1 auto; min-height: 30px; padding: 0 6px; border: 0; border-radius: 10px; background: none; color: var(--muted);
    font: inherit; font-size: .78125rem; font-weight: 600; cursor: pointer; white-space: nowrap; text-decoration: line-through; }
  .modes button[aria-pressed="true"] { background: var(--accent-soft); color: var(--accent); text-decoration: none; }
  @media (pointer: coarse) { .modes button { min-height: 40px; } }
  .later { display: block; width: 100%; min-height: 44px; margin-top: 8px; border: 0; border-radius: var(--r-md);
    background: var(--control); color: var(--accent); font-size: .8125rem; font-weight: 600; cursor: pointer; }
  .later:hover:not(:disabled) { background: var(--control-hover); }
  .later:disabled { color: var(--muted); cursor: default; }
  .skel { display: flex; flex-direction: column; gap: 8px; padding: 12px; border: 1px solid var(--border); border-radius: 14px; background: var(--surface); }
  .skel i { display: block; height: 12px; border-radius: 6px; background: var(--control); animation: pulse 1.2s ease-in-out infinite; }
  .skel i:nth-child(1) { width: 55%; height: 16px; }
  .skel i:nth-child(2) { width: 75%; }
  .skel i:nth-child(3) { width: 40%; }
  @keyframes pulse { 50% { opacity: .45; } }
  @media (prefers-reduced-motion: reduce) { .skel i { animation: none; } }

  /* The route, step by step: a rail down the left, dotted on foot, in the line's colour on board. */
  .dsum { display: flex; flex-direction: column; gap: 2px; margin: 6px 0 4px; padding: 10px 12px; border-radius: 14px; background: var(--surface);
    border: 1px solid var(--border); }
  .dsum .top { display: flex; flex-wrap: wrap; gap: 0 8px; }
  .dsum small { color: var(--muted); font-size: .75rem; }
  .steps { margin: 8px 0 0; padding: 0; list-style: none; --tw: 42px; --rx: calc(var(--tw) + 18px); }   /* the rail: through the middle of the node column */
  .st { position: relative; }
  .st::before { content: ""; position: absolute; left: calc(var(--rx) - 1px); top: 0; bottom: 0; border-left: 3px dotted var(--muted); opacity: .6; }
  .st.start::before { top: 50%; }
  .st.end:not(.start)::before { bottom: 50%; }
  .st.ride::before { left: calc(var(--rx) - 2px); top: 14px; bottom: 14px; border-left: 0; width: 5px; border-radius: 3px; background: var(--c); opacity: 1; }
  .st.station::before { left: calc(var(--rx) - 2px); top: 14px; bottom: 14px; border-left: 0; width: 5px; border-radius: 3px; background: var(--c); opacity: 1; }
  .st.station .body { padding-top: 8px; padding-bottom: 8px; }
  .stile { position: relative; z-index: 2; display: inline-flex; align-items: center; gap: 7px; align-self: flex-start; max-width: 100%; padding: 6px 10px; border-radius: 10px;
    background: var(--surface); border: 1px solid var(--border); color: var(--fg); font: inherit; font-size: .875rem; font-weight: 600; line-height: 1.3;
    text-align: left; cursor: pointer; }
  .stile:hover { color: var(--accent); border-color: var(--accent); }
  .stile:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .stile.static { z-index: 1; cursor: pointer; }
  .stile.static:hover { color: var(--fg); border-color: var(--border); }
  .stile .tnum { margin-left: 4px; color: var(--muted); font-weight: 600; font-size: .8125rem; }
  .step-preview::after { content: ""; position: absolute; inset: 0; z-index: 0; }
  .step-preview:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 6px; }
  .step-exit { display: inline-flex; align-self: flex-start; max-width: 100%; padding: 0; border: 0; border-radius: 10px;
    background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }
  .step-exit:focus-visible { border-radius: 10px; }
  .legbtn { display: inline-flex; align-items: center; gap: 4px; align-self: flex-start; margin-top: 2px; padding: 2px 0; border: 0;
    background: none; color: var(--muted); font: inherit; font-size: .75rem; font-weight: 600; cursor: pointer; }
  .legbtn:hover, .legbtn[aria-pressed="true"] { color: var(--accent); }
  .via { display: inline-flex; align-items: center; gap: 5px; margin-top: 5px; color: var(--muted); font-size: .78125rem; font-weight: 600; }
  .via .lift { display: inline-grid; place-items: center; color: var(--muted); }
  .exitdir { position: relative; z-index: 2; align-self: flex-start; margin-top: 2px; color: var(--accent); font-size: .78125rem; font-weight: 600; }
  .exitdir:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 4px; }
  .st.end, .sl { display: grid; grid-template-columns: var(--tw) 20px 1fr; align-items: center; column-gap: 8px; min-height: 30px; }
  .t { justify-self: end; font-size: .78125rem; font-weight: 700; }
  .node { position: relative; z-index: 1; justify-self: center; width: 12px; height: 12px; box-sizing: border-box; border-radius: 50%;
    border: 3px solid var(--c, var(--accent)); background: var(--surface); }
  .start .node { border-color: var(--accent); }
  .node.fin { border-radius: 3px; border: 0; background: var(--fg); }
  .st.end b { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: .84375rem; }
  .sname { position: relative; z-index: 2; min-width: 0; padding: 4px 0; border: 0; background: none; color: var(--fg); font-size: .84375rem; font-weight: 600;
    text-align: left; cursor: pointer; overflow-wrap: anywhere; }
  .sname:hover { color: var(--accent); text-decoration: underline; }
  .sname:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 6px; }
  .sname.inline { align-self: flex-start; padding: 0; font-size: .75rem; font-weight: 400; color: var(--muted); }
  .body { display: flex; flex-direction: column; gap: 3px; padding: 6px 0 6px calc(var(--tw) + 36px); }
  button.body { width: 100%; border: 0; border-radius: 8px; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }
  button.body:focus-visible { outline-offset: -2px; border-radius: 8px; }
  .body small { color: var(--muted); font-size: .75rem; }
  .ride .body { padding-top: 4px; padding-bottom: 4px; }
  .rline { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  .hs { font-size: .8125rem; overflow-wrap: anywhere; }
  .wline { display: inline-flex; align-items: center; gap: 4px; align-self: flex-start; padding: 0; border: 0; background: none; color: var(--fg); font: inherit; font-size: .8125rem; text-align: left; cursor: pointer; }
  .st.walk .body { padding-top: 10px; padding-bottom: 10px; }
  .dir { position: relative; z-index: 2; align-self: flex-start; color: var(--accent); font-size: .78125rem; font-weight: 600; }
  .dir:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 4px; }
  .xfer .body { flex-direction: row; align-items: center; gap: 5px; color: var(--muted); font-size: .75rem; font-weight: 600; }

  /* The lines without times (no timed trip, the server failed, or «Κοντινότερος σταθμός μετρό»). */
  .results { margin: 8px 0 0; padding: 0; list-style: none; }
  .results li { display: flex; align-items: flex-start; gap: 8px; padding: 4px 0; }
  .results li.out { opacity: .6; }
  .results small { color: var(--muted); }
  .chip { flex: none; min-width: 46px; min-height: 28px; padding: 0 8px; border: 2px solid var(--c); border-radius: 14px;
    background: none; color: var(--fg); font-weight: 700; cursor: pointer; }
  .chip[aria-pressed="true"], .chip.on { background: var(--c); color: var(--t); }
  .chip.on { display: inline-grid; place-items: center; min-width: 0; cursor: default; }
  .pair { flex: none; display: flex; flex-direction: column; gap: 2px; }
  .pick { flex: 1; min-width: 0; display: flex; flex-direction: column; align-items: flex-start; gap: 1px; padding: 2px 6px; margin: -2px 0;
    border: 0; border-radius: 8px; background: none; color: var(--fg); font-size: .8125rem; text-align: left; cursor: pointer; }
  .pick:hover, .picked .pick { background: var(--control); }
  .pick b { font-variant-numeric: tabular-nums; }
  .departure { display: inline-flex; align-items: center; gap: 4px; width: fit-content; margin-top: 2px; font-size: .75rem; font-variant-numeric: tabular-nums; }
  .live-departure { padding: 2px 7px; border-radius: 7px; background: var(--board); color: var(--board-digit); font-weight: 750; }
  .estimate-departure, .scheduled-departure { color: var(--muted); }
  .walking-warning { display: block; color: var(--late-text, var(--muted)); font-size: .71875rem; font-weight: 650; }
  .maps { flex: none; display: grid; place-items: center; width: 34px; height: 34px; margin: -3px -4px 0 0; border-radius: 8px; color: var(--muted); }
  .maps:hover { background: var(--control); color: var(--fg); }
  .maps svg { fill: none; stroke: currentColor; stroke-width: 2; stroke-linejoin: round; }
  .metro { margin: 8px 0 0; padding: 6px 8px; border-radius: 8px; background: var(--control); font-size: .8125rem; }
  .all { margin-top: 6px; font-size: .75rem; padding: 0; }
  .alert { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 10px; padding-top: 8px; border-top: 1px solid var(--border); }
  .alert span { flex: 1; }
  .alert .lead { display: inline-flex; align-items: center; gap: 6px; min-height: 34px; padding: 0 8px; margin-left: -8px; border: 0;
    border-radius: 8px; background: none; color: var(--fg); font-weight: 600; font-size: .8125rem; cursor: pointer; }
  .alert .lead:hover { background: var(--control); }
  .alert .lead svg.up { transform: rotate(180deg); }
  .board { display: flex; align-items: center; gap: 8px; color: var(--muted); }
  .board select { flex: 1; min-width: 0; min-height: 34px; padding: 0 6px; border: 1px solid var(--border-control); border-radius: 8px;
    background: var(--control); color: var(--fg); font-size: max(16px, 1rem); }
  .note { display: block; margin: 8px 0 0; color: var(--muted); font-size: .75rem; }
  .warn { margin: 8px 0 0; color: var(--late-text); }
  .link { display: inline-flex; align-items: center; min-width: var(--target-min); min-height: var(--target-min); padding: 0 4px; border: 0; background: none; color: var(--accent); text-decoration: underline; cursor: pointer; font-size: inherit; }
  @media (pointer: coarse) {
    .icon, .maps { width: 44px; height: 44px; margin: -5px; }
    .tripback, .swap { width: 44px; height: 44px; }
    .swap { right: 0; top: calc(50% - 22px); }
    .field input, .modes button, .share, .tgbtn, .results .chip, .altshow, .back,
    .when :global(.seg.depart-seg button), .when :global(.seg.depart-seg .seg-item input) { min-height: 44px; }
  }
  @container app (max-width: 16rem) {
    .trip > .row { flex-wrap: wrap; }
    .wipe { order: 1; margin-left: auto; }
    .modes { flex-wrap: wrap; }
    .when :global(.seg.depart-seg) { border-radius: var(--r-md); }
    .when :global(.seg.depart-seg .seg-item) { flex-wrap: wrap; }
    .walkonly, .card { grid-template-columns: minmax(0, 1fr); row-gap: 8px; }
    .card > * { grid-column: 1; grid-row: auto; }
    .go { flex-direction: row; gap: 8px; min-height: 44px; }
    .when-end { align-items: flex-start; white-space: normal; }
    .names, .summary b, .st.end b { white-space: normal; overflow-wrap: anywhere; }
    .meta { flex-wrap: wrap; }
    .rrow, .tightbox, .reminded { flex-wrap: wrap; }
    .rrow .txt, .tightbox span { flex-basis: 100%; }
    .rrow .tgbtn { flex: 1 1 100%; white-space: normal; padding-block: 8px; }
    .steps { --tw: 0px; --rx: 10px; }
    .st.end, .sl { grid-template-columns: 20px minmax(0, 1fr); }
    .body { padding-left: 28px; }
    .st.end > .t, .sl > .t { grid-column: 2; grid-row: 1; justify-self: start; }
    .st.end > .node, .sl > .node { grid-column: 1; grid-row: 1; }
    .st.end > :not(.t, .node), .sl > :not(.t, .node) { grid-column: 2; }
  }

  /* Simple: the planner is a page between the shell's header and foot (Panel positions it), with larger type. */
  .trip.simple { flex: 1; min-height: 0; width: 100%; border: 0; border-radius: 0; box-shadow: none; background: var(--bg);
    -webkit-backdrop-filter: none; backdrop-filter: none; padding: 1rem 1.125rem 1.5rem; overflow-y: auto; font-size: 1rem; }
  .trip.simple h2 { font-size: 1.375rem; }
  .trip.simple .sub { margin-top: 1rem; font-size: .8125rem; }
  .trip.simple button { min-height: 2.4rem; min-width: 2.4rem; }
  .trip.simple .when button, .trip.simple .when :global(.seg button) { min-height: 2.4rem; min-width: 2.4rem; }
  .trip.simple .morebtn { display: block; width: 100%; min-height: 2.8rem; margin-top: .5rem; padding: 0 .7rem; border: 0;
    border-radius: .6rem; background: var(--control); color: var(--fg); font: inherit; font-size: .8125rem; font-weight: 600; cursor: pointer; }
  .trip.simple .morebtn:hover { background: var(--control-hover); }
  .trip.simple .card { font-size: .8125rem; }
  @media (prefers-reduced-motion: reduce) {
    .trip.simple .morebtn { transition: none; }
  }
</style>
