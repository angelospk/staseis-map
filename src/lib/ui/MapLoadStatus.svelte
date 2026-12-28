<script lang="ts">
  // The first map vehicle load notice, in the foot bar: plain text only, no decorations. It latches after the
  // first success (or when the city has no live layer) so later polls never show it again.
  import { untrack } from "svelte";
  import { MAP_LOAD_REVEAL_MS, mapLoadKind } from "../mapLoad";
  import type { AppState } from "../state.svelte";

  let { app }: { app: AppState } = $props();

  const permanentOff = $derived(!app.cityInfo.ready || app.cityInfo.service === "timetable");
  const eligible = $derived(app.cityOn && !permanentOff);
  const kind = $derived(mapLoadKind({ eligible, city: app.city, cityState: app.cityState }));

  let revealed = $state(false);
  let finished = $state(false);
  let revealTimer: ReturnType<typeof setTimeout> | undefined;

  // Start the 400 ms threshold once; a fast first answer never flashes the notice. Turning the city layer
  // off temporarily hides it without latching, so the first load after enabling it still gets the notice.
  $effect(() => {
    const started = eligible && !app.city;
    const done = !!app.city || app.cityState === "unknown" || permanentOff;
    untrack(() => {
      if (finished) return;
      if (done) {
        clearTimeout(revealTimer);
        revealTimer = undefined;
        finished = true;
        return;
      }
      if (started) {
        if (revealTimer === undefined && !revealed)
          revealTimer = setTimeout(() => { revealed = true; revealTimer = undefined; }, MAP_LOAD_REVEAL_MS);
      } else {
        clearTimeout(revealTimer);
        revealTimer = undefined;
        revealed = false;
      }
    });
  });

  $effect(() => () => clearTimeout(revealTimer));
</script>

{#if !finished && revealed}
  <div class="load" role="status" aria-live="polite" aria-atomic="true">
    {#if kind === "error"}
      <span class="text">Δεν φορτώθηκαν τα οχήματα · <button type="button" class="retry" onclick={() => app.retryCityLoad()}>Ξανά</button></span>
    {:else}
      <span class="text">Φορτώνουμε τα οχήματα…</span>
    {/if}
  </div>
{/if}

<style>
  .load { width: 100%; min-height: 44px; display: flex; align-items: center; justify-content: center; padding: 0 12px;
    border-radius: 999px; background: var(--panel); border: 1px solid var(--border); box-shadow: var(--shadow);
    -webkit-backdrop-filter: blur(16px) saturate(160%); backdrop-filter: blur(16px) saturate(160%);
    color: var(--fg); pointer-events: none; }
  .text { min-width: 0; font-size: 12.5px; font-weight: 600; line-height: 1.3; text-align: center;
    overflow-wrap: anywhere; }
  .retry { pointer-events: auto; min-height: 40px; padding: 0 4px; border: 0; background: none; color: var(--accent);
    font: inherit; text-decoration: underline; cursor: pointer; }
  .retry:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 4px; }
</style>
