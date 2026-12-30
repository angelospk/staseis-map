<script lang="ts">
  // Simple mode shell: wordmark + «Απλή / Πλήρης», the strike/hits/banner that may never disappear,
  // the page (SimpleHome) and the foot tabs. Hidden while picking on the map, following a trip,
  // fixing a stop or confirming an address pin, which have their own controls.
  import { tick } from "svelte";
  import { deriveConnState } from "../conn";
  import { strikes } from "../disruptions";
  import type { DisplayMode } from "../simple";
  import { STALE_S, type AppState } from "../state.svelte";
  import ConnIndicator from "./ConnIndicator.svelte";
  import Icon from "./Icon.svelte";
  import RadioGroup from "./RadioGroup.svelte";
  import SimpleHome from "./SimpleHome.svelte";
  import StatusBanner from "./StatusBanner.svelte";

  let { app }: { app: AppState } = $props();

  const MODES = [
    { value: "simple", label: "Απλή" },
    { value: "advanced", label: "Πλήρης" },
  ] as const;

  const shellShown = $derived(!app.mapPick && !app.tripFollow && !app.stopFix && !app.addressPin);
  const homeHidden = $derived(!!app.stack.length || !!app.selectedPlace || app.plannerOpen || app.simpleMap);
  const tab = $derived<"stops" | "trip" | "map">(app.plannerOpen ? "trip" : app.simpleMap ? "map" : "stops");

  const staleCount = $derived(app.selected.filter(l => app.live[l] && app.serverTick / 1000 - app.live[l].updated_at > STALE_S).length);
  const conn = $derived(deriveConnState({
    browserOnline: app.browserOnline,
    statusFailed: app.statusFailed,
    reconnecting: app.reconnecting,
    staleCount,
  }));

  const strike = $derived(strikes(app.disruptions, app.serverMinute, app.closedStrikes)[0]);

  let headH = $state(0);
  let footH = $state(0);
  // Measure the header and foot into --simple-top / --simple-bottom on main, so pages, cards and the
  // planner fill exactly the space between them (and the map fills it on the map tab).
  $effect(() => {
    const main = document.querySelector<HTMLElement>("main.app-main");
    if (!main) return;
    if (shellShown && headH > 0 && footH > 0) {
      main.style.setProperty("--simple-top", `${headH}px`);
      main.style.setProperty("--simple-bottom", `${footH}px`);
    } else {
      main.style.removeProperty("--simple-top");
      main.style.removeProperty("--simple-bottom");
    }
    return () => {
      main.style.removeProperty("--simple-top");
      main.style.removeProperty("--simple-bottom");
    };
  });

  function changeMode(m: DisplayMode) {
    if (m === app.displayMode) return;
    app.setDisplayMode(m);
    if (m === "advanced") {
      void tick().then(() => document.querySelector<HTMLButtonElement>('.rail .tool[aria-label="Ρυθμίσεις"]')?.focus());
    }
  }

  function goStops() {
    app.simpleMap = false;
    app.closePlanner();
    app.closeCards();
    app.selectedPlace = null;
  }
  function goTrip() {
    app.simpleMap = false;
    app.openPanel("trip");
  }
  function goMap() {
    app.closePlanner();
    app.simpleMap = true;
  }

  const TABS = [
    { id: "stops", label: "Στάσεις", icon: "stop" },
    { id: "trip", label: "Διαδρομή", icon: "route" },
    { id: "map", label: "Χάρτης", icon: "map" },
  ] as const;
</script>

<div class="simple-shell" hidden={!shellShown} inert={!shellShown}>
  <header class="simple-head" bind:clientHeight={headH}>
    <div class="head-inner">
      <strong class="wordmark">Στάσεις</strong>
      <RadioGroup
        class="mode-seg"
        label="Προβολή"
        value={app.displayMode}
        options={MODES}
        onchange={v => changeMode(v as DisplayMode)}
      />
    </div>
    <div class="head-extra">
      {#if strike}
        <div class="strike" role="note">
          <a href={strike.url} target="_blank" rel="noopener" title={strike.title} aria-label="{strike.title}. Ανοίγει σε νέα καρτέλα">
            <Icon name="warn" size={14} /> {strike.title} <span aria-hidden="true">›</span>
          </a>
          <button type="button" aria-label="Κλείσιμο ειδοποίησης απεργίας" onclick={() => app.closeStrike(strike.id)}><Icon name="close" size={14} /></button>
        </div>
      {/if}
      {#each app.hits as h (h.id)}
        <div class="hit" role="alert">
          <span><Icon name="bus" /> {h.text}</span>
          <button type="button" aria-label="Κλείσιμο" onclick={() => app.dismissHit(h.id)}>×</button>
        </div>
      {/each}
      <StatusBanner {app} />
    </div>
  </header>

  <SimpleHome {app} hidden={homeHidden} />

  <div class="simple-foot" bind:clientHeight={footH}>
    <div class="connwrap"><ConnIndicator state={conn} compact /></div>
    <nav class="tabs" aria-label="Κύρια">
      {#each TABS as t (t.id)}
        <button type="button" class="tab" aria-current={tab === t.id ? "page" : undefined}
          onclick={() => (t.id === "stops" ? goStops() : t.id === "trip" ? goTrip() : goMap())}>
          <Icon name={t.icon} size={24} /><span>{t.label}</span>
        </button>
      {/each}
    </nav>
  </div>
</div>

<style>
  .simple-shell { position: absolute; inset: 0; z-index: 4; display: flex; flex-direction: column; pointer-events: none; }
  .simple-shell[hidden] { display: none !important; }
  .simple-head, .simple-foot { pointer-events: auto; flex: none; background: var(--bg); }
  .simple-head { padding: calc(.5rem + env(safe-area-inset-top)) .875rem .5rem; border-bottom: 1px solid var(--border); }
  .head-inner { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .5rem .8rem;
    width: 100%; max-width: 40rem; margin: 0 auto; box-sizing: border-box; }
  .wordmark { font-size: 1rem; font-weight: 700; letter-spacing: -.01em; white-space: nowrap; }
  .head-inner :global(.mode-seg) { flex: none; display: flex; width: min(8.5rem, 100%); padding: 0; border: 1px solid var(--border-control);
    border-radius: .6rem; overflow: hidden; background: var(--surface); box-shadow: none; box-sizing: border-box; }
  .head-inner :global(.mode-seg button) { flex: 1; min-width: 0; min-height: 2.4rem; padding: 0 .5rem; border: 0; border-radius: 0;
    background: none; color: var(--fg); font: inherit; font-size: .8125rem; font-weight: 600; cursor: pointer;
    transition: background-color 160ms cubic-bezier(.22, 1, .36, 1), color 160ms cubic-bezier(.22, 1, .36, 1); }
  .head-inner :global(.mode-seg button + button) { border-left: 1px solid var(--border-control); }
  .head-inner :global(.mode-seg button[aria-checked="true"]) { background: var(--accent-soft); color: var(--accent); box-shadow: none; }
  .head-inner :global(.mode-seg button:focus-visible) { outline: 2px solid var(--accent); outline-offset: -3px; }
  .head-extra { width: 100%; max-width: 40rem; margin: 0 auto; box-sizing: border-box; }
  .strike { display: flex; align-items: center; gap: .1rem; min-height: 2.4rem; margin-top: .45rem; padding: 0 .1rem 0 .5rem; border-radius: .6rem;
    background: var(--late3); color: #fff; font-size: .8125rem; font-weight: 600; }
  .strike a { flex: 1; min-width: 0; display: flex; align-items: center; gap: .15rem; min-height: 2.4rem; overflow: hidden; color: inherit;
    text-decoration: none; white-space: nowrap; text-overflow: ellipsis; }
  .strike a:hover { text-decoration: underline; text-underline-offset: 3px; }
  .strike button { flex: none; display: grid; place-items: center; width: 2.4rem; height: 2.4rem; border: 0; border-radius: .5rem; background: none;
    color: inherit; font-size: 1rem; cursor: pointer; }
  .hit { display: flex; align-items: flex-start; gap: .3rem; margin-top: .45rem; padding: .5rem .2rem .5rem .5rem; border-radius: .6rem;
    background: var(--accent); color: var(--on-accent); font-size: .8125rem; font-weight: 600; }
  .hit span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .hit button { flex: none; width: 2.4rem; height: 2.4rem; border: 0; border-radius: .5rem; background: none; color: inherit; font-size: 1.15rem; cursor: pointer; }
  .simple-foot { margin-top: auto; padding: .2rem .375rem calc(.4rem + env(safe-area-inset-bottom)); border-top: 1px solid var(--border); }
  .connwrap { display: flex; justify-content: center; padding: .2rem 0; }
  .connwrap:empty { display: none; }
  .tabs { display: flex; gap: .2rem; width: 100%; max-width: 40rem; margin: 0 auto; box-sizing: border-box; }
  .tab { flex: 1; min-width: 0; display: grid; justify-items: center; align-content: center; gap: .1rem; min-height: 2.8rem; padding: .3rem .15rem;
    border: 0; border-radius: .6rem; background: none; color: var(--muted); font: inherit; font-size: .8125rem; font-weight: 600; cursor: pointer;
    transition: background-color 160ms cubic-bezier(.22, 1, .36, 1), color 160ms cubic-bezier(.22, 1, .36, 1); }
  .tab span { max-width: 100%; text-align: center; line-height: 1.1; overflow-wrap: anywhere; }
  .tab[aria-current="page"] { color: var(--accent); background: var(--accent-soft); }
  .tab :global(svg) { flex: none; }
  .tab:hover:not([aria-current="page"]) { background: var(--control); }
  .tab:focus-visible, .strike button:focus-visible, .hit button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  @media (prefers-reduced-motion: reduce) {
    .head-inner :global(.mode-seg button), .tab { transition: none; }
  }
  @container app (max-width: 16rem) {
    .head-inner { justify-content: center; }
    .head-inner :global(.mode-seg) { width: 100%; }
  }
  @container app (max-width: 12.5rem) {
    .tab { gap: .05rem; padding-inline: .1rem; }
    .tab span { font-size: .5625rem; letter-spacing: -.02em; white-space: nowrap; }
  }
</style>
