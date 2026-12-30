<script lang="ts">
  // The floating bar at the foot of the map (as the app's, iOS Find My style): «Κοντά σου» and «Αγαπημένα».
  // A tab opens its sheet over the map; the open one, tapped again, folds back to the bare map. Only over the bare map
  // or a home sheet: a card, a place, the search or a map menu take its place (Panel.svelte hides it).
  import { deriveConnState } from "../conn";
  import { STALE_S, type AppState } from "../state.svelte";
  import ConnIndicator from "./ConnIndicator.svelte";
  import Icon from "./Icon.svelte";
  import MapLoadStatus from "./MapLoadStatus.svelte";

  let { app }: { app: AppState } = $props();
  const near = $derived(app.nearShown && !app.choosingCity);
  const favs = $derived(app.favsOpen);
  const staleCount = $derived(app.selected.filter(l => app.live[l] && app.serverTick / 1000 - app.live[l].updated_at > STALE_S).length);
  const conn = $derived(deriveConnState({
    browserOnline: app.browserOnline,
    statusFailed: app.statusFailed,
    reconnecting: app.reconnecting,
    staleCount,
  }));
</script>

<div class="foot">
  <MapLoadStatus {app} />
  <div class="connwrap"><ConnIndicator state={conn} compact /></div>
  <nav class="bar" aria-label="Κύρια">
    <button type="button" class="tab" class:on={near} aria-pressed={near}
      onclick={() => { if (near) app.nearOpen = false; else app.showNear(); }}>
      <Icon name="near" size={22} /><span>Κοντά σου</span>
    </button>
    <button type="button" class="tab" class:on={favs} aria-pressed={favs} onclick={() => app.toggleFavs()}>
      <Icon name={favs ? "star-filled" : "star"} size={22} /><span>Αγαπημένα</span>
    </button>
  </nav>
</div>

<style>
  /* Over the sheets (z-index 6: a half-open sheet reaches the screen's foot, its rows scroll behind the glass), at the
     planner's level (7, never both: Panel hides the bar while a map menu is open), under the menus (8). */
  .foot { position: fixed; z-index: 7; left: 50%; bottom: calc(16px + env(safe-area-inset-bottom)); translate: -50% 0;
    display: flex; flex-direction: column; align-items: center; gap: 6px; width: min(300px, calc(100% - 32px));
    pointer-events: none; }
  .connwrap { pointer-events: auto; }
  .connwrap:empty { display: none; }
  .bar { pointer-events: auto; display: flex; gap: 4px; width: 100%; padding: 5px; box-sizing: border-box; border-radius: 999px;
    background: var(--panel); -webkit-backdrop-filter: blur(16px) saturate(160%); backdrop-filter: blur(16px) saturate(160%);
    box-shadow: var(--shadow), inset 0 0 0 1px var(--border); }
  .tab { flex: 1; display: grid; justify-items: center; align-content: center; gap: 2px; min-height: 56px; padding: 0;
    border: 0; border-radius: 999px; background: none; color: var(--fg); font: inherit; font-size: .78125rem; font-weight: 600;
    cursor: pointer; -webkit-tap-highlight-color: transparent; }
  .tab { min-width: 0; }
  .tab span { max-width: 100%; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  @media (min-width: 720px) {
    .foot { left: calc(50% + 190px); width: min(20rem, calc(100% - 410px)); bottom: 32px; }
    .tab { display: flex; justify-content: center; align-items: center; gap: 5px; min-height: 38px; }
    .tab :global(svg) { flex: none; width: 17px; height: 17px; }
    .tab span { min-width: 0; }
  }
  .tab.on { color: var(--accent); background: color-mix(in srgb, var(--accent) 14%, transparent); }
  .tab:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  @media (hover: hover) { .tab:not(.on):hover { background: var(--control); } }
  @container app (max-width: 16rem) {
    .foot { width: calc(100% - 16px); }
    .bar { gap: 2px; padding: 4px; border-radius: 28px; }
    .tab { flex: 1 1 0; padding: 6px 4px; font-size: .72rem; line-height: 1.15; }
    .tab span { white-space: normal; overflow: visible; text-overflow: clip; text-align: center; overflow-wrap: anywhere; }
  }
</style>
