<script lang="ts">
  import { untrack, type Component } from "svelte";
  import { AppState } from "./lib/state.svelte";
  import { isBusId } from "./lib/busNs";
  import MapView from "./lib/map/MapView.svelte";
  import Panel from "./lib/ui/Panel.svelte";
  import AppPromo from "./lib/ui/AppPromo.svelte";
  import { applyTheme } from "./lib/theme";
  import { applyDisplayMode } from "./lib/simple";
  import SimpleShell from "./lib/ui/SimpleShell.svelte";

  const app = new AppState();
  app.init();
  $effect(() => applyTheme(app.theme));
  $effect(() => applyDisplayMode(app.displayMode));
  // Warm the cards and modals most taps open, after the map has settled, so their first open is instant.
  $effect(() => {
    let idle: number | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let done = false;
    const warm = () => {
      if (done) return;
      done = true;
      for (const load of [
        () => import("./lib/ui/StopCard.svelte"),
        () => import("./lib/ui/VehicleCard.svelte"),
        () => import("./lib/ui/LineCard.svelte"),
        () => import("./lib/ui/RailStopCard.svelte"),
        () => import("./lib/ui/PlaceCard.svelte"),
        () => import("./lib/ui/SearchModal.svelte"),
        () => import("./lib/ui/TripPlanner.svelte"),
      ]) void load().catch(() => {});
    };
    const ric = (globalThis as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
    if (ric) idle = ric(warm, { timeout: 2500 });
    else timer = setTimeout(warm, 1200);
    return () => {
      if (ric && idle != null) (globalThis as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback?.(idle);
      if (timer !== undefined) clearTimeout(timer);
    };
  });
  // Favourites only: at start (once the lines are loaded) and when it or the favourite bus lines change.
  $effect(() => {
    void app.favOnly; void app.favorites.join("|"); void app.lines;
    untrack(() => app.applyFavOnly());
  });
  if (import.meta.env.DEV) Object.assign(window, { __app: app });

  type AppComp = Component<{ app: AppState }>;
  // Lazy-loaded on-demand cards & modals: each chunk downloads on first open and stays cached in memory.
  let StopCard = $state.raw<AppComp | null>(null);
  let VehicleCard = $state.raw<AppComp | null>(null);
  let LineCard = $state.raw<AppComp | null>(null);
  let MuniLineCard = $state.raw<AppComp | null>(null);
  let MuniStopCard = $state.raw<AppComp | null>(null);
  let RailStopCard = $state.raw<AppComp | null>(null);
  let FavsPanel = $state.raw<AppComp | null>(null);
  let NearbyPanel = $state.raw<AppComp | null>(null);
  let AreaPanel = $state.raw<AppComp | null>(null);
  let PlaceCard = $state.raw<AppComp | null>(null);
  let SearchModal = $state.raw<AppComp | null>(null);
  let MuniReport = $state.raw<AppComp | null>(null);
  let TripFocusOverlay = $state.raw<AppComp | null>(null);
  let AlertsToday = $state.raw<AppComp | null>(null);

  const top = $derived(app.stack.at(-1));
  const wantStop = $derived(app.busStop != null || (top?.kind === "stop" && isBusId(top.id)));
  const wantVehicle = $derived(top?.kind === "vehicle");
  const wantLine = $derived(top?.kind === "line" && !top.id.startsWith("muni:"));
  const wantMuniLine = $derived(top?.kind === "line" && top.id.startsWith("muni:"));
  const wantMuniStop = $derived(top?.kind === "stop" && top.id.startsWith("muni:"));
  const wantRailStop = $derived(top?.kind === "stop" && (top.id.startsWith("stasy:") || top.id.startsWith("proastiakos:")));

  $effect(() => { if (wantStop && !StopCard) void import("./lib/ui/StopCard.svelte").then(m => (StopCard = m.default)); });
  $effect(() => { if (wantVehicle && !VehicleCard) void import("./lib/ui/VehicleCard.svelte").then(m => (VehicleCard = m.default)); });
  $effect(() => { if (wantLine && !LineCard) void import("./lib/ui/LineCard.svelte").then(m => (LineCard = m.default)); });
  $effect(() => { if (wantMuniLine && !MuniLineCard) void import("./lib/ui/MuniLineCard.svelte").then(m => (MuniLineCard = m.default)); });
  $effect(() => { if (wantMuniStop && !MuniStopCard) void import("./lib/ui/MuniStopCard.svelte").then(m => (MuniStopCard = m.default)); });
  $effect(() => { if (wantRailStop && !RailStopCard) void import("./lib/ui/RailStopCard.svelte").then(m => (RailStopCard = m.default)); });
  $effect(() => { if (app.favsOpen && !FavsPanel) void import("./lib/ui/FavsPanel.svelte").then(m => (FavsPanel = m.default)); });
  $effect(() => { if (app.nearShown && !NearbyPanel) void import("./lib/ui/NearbyPanel.svelte").then(m => (NearbyPanel = m.default)); });
  $effect(() => { if (app.areaShown && !AreaPanel) void import("./lib/ui/AreaPanel.svelte").then(m => (AreaPanel = m.default)); });
  $effect(() => { if (app.selectedPlace && !PlaceCard) void import("./lib/ui/PlaceCard.svelte").then(m => (PlaceCard = m.default)); });
  $effect(() => { if (app.finder && !SearchModal) void import("./lib/ui/SearchModal.svelte").then(m => (SearchModal = m.default)); });
  $effect(() => { if (app.muniReport && !MuniReport) void import("./lib/ui/MuniReport.svelte").then(m => (MuniReport = m.default)); });
  $effect(() => { if (app.tripFollow && !TripFocusOverlay) void import("./lib/ui/TripFocusOverlay.svelte").then(m => (TripFocusOverlay = m.default)); });
  $effect(() => { if (app.alertsTodayOpen && !AlertsToday) void import("./lib/ui/AlertsToday.svelte").then(m => (AlertsToday = m.default)); });
</script>

<main class="app-main">
  <h1 class="sr">Στάσεις: συγκοινωνίες live</h1>
  {#if !app.mapPick && !app.tripFollow && !app.stopFix && !app.addressPin}
    {#if !app.simplePage}<button type="button" class="area-skip" onclick={() => app.openArea()}>Στάσεις και οχήματα στην περιοχή</button>{/if}
  {/if}
  {#if app.mapNeeded}<MapView {app} />{/if}
  <Panel {app} />
  {#if app.simple}<SimpleShell {app} />{/if}
  {#if StopCard && wantStop}<StopCard {app} />{/if}
  {#if VehicleCard && wantVehicle}<VehicleCard {app} />{/if}
  {#if LineCard && wantLine}<LineCard {app} />{/if}
  {#if MuniLineCard && wantMuniLine}<MuniLineCard {app} />{/if}
  {#if MuniStopCard && wantMuniStop}<MuniStopCard {app} />{/if}
  {#if RailStopCard && wantRailStop}<RailStopCard {app} />{/if}
  {#if FavsPanel && app.favsOpen}<FavsPanel {app} />{/if}
  {#if NearbyPanel && app.nearShown}<NearbyPanel {app} />{/if}
  {#if AreaPanel && app.areaShown}<AreaPanel {app} />{/if}
  {#if PlaceCard && app.selectedPlace}<PlaceCard {app} />{/if}
  {#if SearchModal && app.finder}<SearchModal {app} />{/if}
  {#if MuniReport && app.muniReport}<MuniReport {app} />{/if}
  {#if TripFocusOverlay && app.tripFollow}<TripFocusOverlay {app} />{/if}
  {#if AlertsToday && app.alertsTodayOpen}<AlertsToday {app} />{/if}
  {#if !app.simple}<AppPromo {app} />{/if}
</main>
