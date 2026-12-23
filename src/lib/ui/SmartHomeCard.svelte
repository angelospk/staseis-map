<script lang="ts">
  // The smart card at the top of «Κοντά σου» and «Αγαπημένα» (smartHome.ts pickSmart, app go_home_card.dart):
  // «Πάμε δουλειά» on a weekday morning at home with saved Work, «Γυρνάς σπίτι» away from home (the evening
  // card is #108), else the next bus of a favourite stop, else it asks where home is. A trip card shows the
  // next trip from /v2/plan and taps through to the planner; a tap on a favourite opens its stop.
  import { untrack } from "svelte";
  import { fetchStop, fetchV2Stop, getJSON } from "../api";
  import { BUS_NS, busNative, isBusId } from "../busNs";
  import { API_BASE } from "../config";
  import { nearestCity } from "../cities";
  import { favBusRows, type FavStop } from "../favs";
  import { distM, type Place, type Pt } from "../geo";
  import { elsewhere, titleCase } from "../nearby";
  import { parsePlan, planKey, planSummary, planUrl, type PlanResponse, type PlanSummary } from "../plan";
  import { catchableArrivals, pickFavStop, pickSmart, walkMinutes, type SmartKind } from "../smartHome";
  import type { AppState } from "../state.svelte";
  import { toward, type StopBoard } from "../stops";
  import { stopRows, type StopRow, type V2Arrival } from "../v2";
  import { whenText } from "./CardSheet.svelte";

  let { app }: { app: AppState } = $props();

  const POLL_MS = 30_000;
  const native = (id: string) => id.slice(id.indexOf(":") + 1);

  const home = $derived(app.savedPlaces.find(s => s.kind === "home")?.place ?? null);
  const work = $derived(app.savedPlaces.find(s => s.kind === "work")?.place ?? null);
  const here = $derived<Pt | null>(app.myPos ? [app.myPos[0], app.myPos[1]] : null);
  const fixCity = $derived(app.myPos ? nearestCity([app.myPos[1], app.myPos[0]]) : null);
  const away = $derived(elsewhere({ fixCity, cityId: app.cityId, hasPos: !!app.myPos, locked: app.cityLocked }));
  const hasFav = $derived(app.favs.stops.length + app.favs.lines.length > 0);
  const nowS = $derived(Math.floor(app.serverTick / 1000));
  const kind = $derived<SmartKind>(away || !app.cityInfo.ready ? "none" : pickSmart({
    nowS, me: here, home: home?.pts[0] ?? null, work: work?.pts[0] ?? null, hasFav,
  }));
  const target = $derived(kind === "toWork" ? work : kind === "goHome" ? home : null);
  const fav = $derived(kind === "nextFav" ? pickFavStop(app.favs.stops, {
    nowS, home: home?.pts[0] ?? null, work: work?.pts[0] ?? null, me: here,
  }) : null);
  // Named so the trip request starts again only when the user moves to another grid cell (the same snap planUrl sends).
  const meKey = $derived(here ? planKey(here) : "");

  let plan = $state.raw<PlanResponse | null>(null);
  let planFailed = $state(false);
  $effect(() => {
    const k = kind, key = meKey, to = target?.pts[0] ?? null;
    plan = null;
    planFailed = false;
    if ((k !== "toWork" && k !== "goHome") || !key || !to) return;
    const me = untrack(() => here)!;
    const from: Pt = [me[0], me[1]], dest: Pt = [to[0], to[1]];
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      if (document.visibilityState !== "hidden") {
        const now = Math.floor(app.serverMs() / 1000);
        const r = await getJSON(planUrl(API_BASE, from, dest, now), AbortSignal.any([ac.signal, AbortSignal.timeout(10_000)]));
        if (ac.signal.aborted) return;
        const p = r.status === 200 ? parsePlan(r.body) : null;
        if (p) { plan = p; planFailed = false; }
        else planFailed = true;
      }
      if (!ac.signal.aborted) timer = setTimeout(load, POLL_MS);
    };
    void load();
    return () => { ac.abort(); clearTimeout(timer); };
  });
  const trip = $derived.by((): PlanSummary | null => {
    if (!plan) return null;
    const now = app.serverTick / 1000;
    const it = plan.itineraries.find(x => x.depart_at > now - 60);
    return it ? planSummary(it, plan, now) : null;
  });
  const walkMin = $derived(plan?.walk_only ? Math.max(1, Math.round(plan.walk_only.duration_s / 60)) : null);

  let board = $state.raw<{ bus: StopBoard } | { v2: V2Arrival[] } | null>(null);
  let boardFailed = $state(false);
  $effect(() => {
    const k = kind, f = fav;
    board = null;
    boardFailed = false;
    if (k !== "nextFav" || !f) return;
    const id = f.id;
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      if (document.visibilityState !== "hidden") {
        if (isBusId(id)) {
          const r = await fetchStop(busNative(id));
          if (ac.signal.aborted) return;
          const b = r.body as StopBoard | null;
          const ok = r.status === 200 && !!b?.stop && Array.isArray(b.arrivals) && Array.isArray(b.lines);
          if (ok) board = { bus: b! };
          boardFailed = !ok;
        } else {
          const r = await fetchV2Stop(id);
          if (ac.signal.aborted) return;
          const b = r.body as { arrivals?: V2Arrival[] } | null;
          const ok = r.status === 200 && !!b;
          if (ok) board = { v2: b!.arrivals ?? [] };
          boardFailed = !ok;
        }
      }
      if (!ac.signal.aborted) timer = setTimeout(load, POLL_MS);
    };
    void load();
    return () => { ac.abort(); clearTimeout(timer); };
  });
  // Derived from the board and the server clock, as FavsPanel: an old arrival goes when its time passes, with no new answer.
  const walkS = $derived(fav && here ? (walkMinutes(distM(here, [fav.lat, fav.lon])) + 1) * 60 : 0);
  // Filter the full arrival list to reachable ones before stopRows keeps only 3 per row, so a catchable
  // departure beyond the 3-limit is not lost and rows[0] is the earliest reachable row across all lines.
  const reachable = $derived.by(() => {
    if (!board || !walkS) return board;
    const now = app.serverNow / 1000;
    return "bus" in board
      ? { bus: { ...board.bus, arrivals: catchableArrivals(board.bus.arrivals, now, walkS) } }
      : { v2: catchableArrivals(board.v2, now, walkS) };
  });
  const rows = $derived<StopRow[] | null>(reachable
    ? "bus" in reachable ? favBusRows(reachable.bus, app.serverTick, BUS_NS) : stopRows(reachable.v2, app.serverTick / 1000)
    : null);
  const catchable = $derived(rows?.[0] ?? null);

  function tripTitle(s: PlanSummary) {
    if (!s.rides.length) return "Με τα πόδια";
    const first = s.rides[0];
    return s.rides.length === 1 ? `Με το ${first.label} από ${first.from}`
      : `Με το ${first.label} → ${s.rides.slice(1).map(r => r.label).join(" → ")} από ${first.from}`;
  }

  // A tap plans the trip: the current fix as the start, the saved place as the end.
  function openTrip(k: "toWork" | "goHome") {
    const place = k === "toWork" ? work : home;
    if (!here || !place?.pts.length) return;
    app.nearOpen = false;
    app.favsOpen = false;
    app.tripFrom = { label: "Η θέση μου", pts: [[here[0], here[1]]], lines: [], kind: "me" };
    app.tripTo = { label: k === "toWork" ? "Δουλειά" : "Σπίτι", pts: [[place.pts[0][0], place.pts[0][1]]], lines: [] } satisfies Place;
  }

  function openFav(f: FavStop) {
    app.push({ kind: "stop", id: f.id, title: f.name });
  }
</script>

{#if kind === "toWork" || kind === "goHome"}
  {@const s = trip}
  <button type="button" class="smart" data-kind={kind} onclick={() => openTrip(kind)}>
    <span class="body">
      <span class="kick">{kind === "toWork" ? "ΠΑΜΕ ΔΟΥΛΕΙΑ" : "ΓΥΡΝΑΣ ΣΠΙΤΙ"}</span>
      {#if s}
        <span class="title">{tripTitle(s)}</span>
        <span class="sub">φτάνεις {s.arrive} · {s.mins}′</span>
      {:else if planFailed}
        <span class="title">Δεν φόρτωσε η διαδρομή</span>
        <span class="sub">Δοκιμάζω ξανά.</span>
      {:else if walkMin != null}
        <span class="title">Με τα πόδια</span>
        <span class="sub">~{walkMin}′</span>
      {:else if plan}
        <span class="title">Καμία διαδρομή τώρα</span>
        <span class="sub">Πάτα για αναζήτηση.</span>
      {:else}
        <span class="title">Αναζήτηση…</span>
      {/if}
    </span>
    {#if s}
      <span class="right">
        <span class="mlab">φύγε σε</span>
        <span class="mins">{s.leaveIn === 0 ? "τώρα" : `${s.leaveIn}′`}</span>
      </span>
    {/if}
  </button>
{:else if kind === "askHome"}
  <button type="button" class="smart" data-kind="askHome" onclick={() => (app.finder = "saveHome")}>
    <span class="body">
      <span class="kick">ΓΥΡΝΑΣ ΣΠΙΤΙ</span>
      <span class="title">Πού είναι το σπίτι σου;</span>
      <span class="sub">Αρκεί μια περιοχή. Μένει μόνο στη συσκευή σου.</span>
    </span>
  </button>
{:else if kind === "nextFav" && fav && (rows === null || boardFailed || catchable !== null)}
  {@const r = catchable}
  <button type="button" class="smart" data-kind="nextFav" onclick={() => openFav(fav)}>
    <span class="body">
      <span class="kick">ΑΠΟ {fav.name.toLocaleUpperCase("el")}</span>
      {#if r}
        <span class="title">Το {native(r.line)} → {titleCase(toward(r.headsign))}</span>
        {#if boardFailed}<span class="sub">παλιά δεδομένα</span>{/if}
      {:else if boardFailed}
        <span class="title">Δεν φόρτωσε. Δοκιμάζω ξανά.</span>
      {:else if board}
        <span class="title">Καμία άφιξη τώρα.</span>
      {:else}
        <span class="title">Αναζήτηση…</span>
      {/if}
    </span>
    {#if r}
      <span class="right"><span class="mins">{whenText(r.times[0].at, app.serverTick)}</span></span>
    {/if}
  </button>
{/if}

<style>
  /* A card as the stop cards of the sheets (docs/design-unify-2026-11.md): surface on the panel, 1px rule, radius 16. */
  .smart { display: flex; align-items: flex-start; gap: 12px; width: 100%; margin: 0 0 10px; padding: 12px 14px;
    border: 1px solid var(--border); border-radius: var(--r-lg); background: var(--surface); color: var(--fg);
    font: inherit; text-align: left; cursor: pointer; }
  .body { flex: 1; min-width: 0; display: flex; flex-direction: column; align-items: flex-start; gap: 2px; }
  .kick { color: var(--accent); font-size: var(--fs-eyebrow); font-weight: 700; letter-spacing: .06em; line-height: 1.3; }
  .title { font-size: 16px; font-weight: 700; line-height: 1.25; letter-spacing: -0.01em; overflow-wrap: anywhere; }
  .sub { color: var(--muted); font-size: var(--fs-note); line-height: 1.35; }
  .right { flex: none; display: flex; flex-direction: column; align-items: flex-end; }
  .mlab { color: var(--muted); font-size: 11px; line-height: 1.3; }
  .mins { color: var(--accent); font-size: 26px; font-weight: 800; line-height: 1.1; font-variant-numeric: tabular-nums; }
  @media (hover: hover) { .smart:hover { background: var(--control); } }
  .smart:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  @media (pointer: coarse) { .smart { min-height: 48px; } }
</style>
