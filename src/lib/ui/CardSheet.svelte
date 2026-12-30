<script module lang="ts">
  import { clockHM } from "../trains";

  // The time of an arrival, in the cards' short form: «τώρα», «8′», and the clock from an hour on.
  export function whenText(at: number, nowMs: number): string {
    const m = Math.round((at * 1000 - nowMs) / 60_000);
    return m <= 0 ? "τώρα" : m < 60 ? `${m}′` : clockHM(at);
  }
</script>

<script lang="ts">
  // The shell of the three cards (vehicle, line, rail stop): on a phone a bottom sheet with three places (its header,
  // half the screen, all of it), dragged by its top (sheetDrag.ts); on a desktop a card at the map's left. The header
  // snippet holds the badge, the title and the freshness tag; the shell adds Back, the star and ×.
  import type { Snippet } from "svelte";
  import { MediaQuery } from "svelte/reactivity";
  import { bottomSheet, type Place } from "../sheetDrag";
  import type { AppState } from "../state.svelte";
  import Back from "./Back.svelte";
  import Icon from "./Icon.svelte";
  import SheetHandle from "./SheetHandle.svelte";
  import { cardFocus } from "./cardFocus";

  let { app, key, header, children, starred, onstar, starLabel, closeOnEscape = true, onclose, bar = false, label = "Λεπτομέρειες" }: {
    app: AppState;
    key: string;                       // a new key opens the sheet again
    header: Snippet;
    children: Snippet;
    starred?: boolean;                 // with onstar: the star button
    onstar?: () => void;
    starLabel?: string;
    closeOnEscape?: boolean;
    onclose?: () => void;              // × and Escape; default: close the cards
    bar?: boolean;                     // a home sheet: on a phone it stands above the bar at the foot (BottomBar)
    label?: string;                    // the aria-label of the section
  } = $props();
  const close = () => (onclose ?? (() => app.closeCards()))();

  const narrow = new MediaQuery("(max-width: 719px)");
  let place = $state<Place>("half");
  const peek = $derived(narrow.current && place === "peek");
  const simplePage = $derived(app.simplePage);
  const simpleStop = $derived(app.simple && app.stack.at(-1)?.kind === "stop" && !!onstar);
</script>

<svelte:window onkeydown={e => {
  if (e.key !== "Escape" || !closeOnEscape) return;
  if (app.stack.length > 1) app.back(); else close();
}} />

<section class="card" class:peek class:bar class:simple={app.simple} class:simple-page={simplePage} aria-label={label}
  use:bottomSheet={{ handle: ".top", scroll: ".body", on: narrow.current && !simplePage, key, onplace: p => (place = p) }}
  use:cardFocus={app}>
  <div class="top">
    <!-- Taps and drags are the sheet's (sheetDrag.ts); a click with no pointer (Enter, Space) steps it too. -->
    {#if !simplePage}
      <SheetHandle expanded={!peek} controls="card-body"
        label={narrow.current && place === "full" ? "Σύμπτυξη λεπτομερειών" : "Ανάπτυξη λεπτομερειών"} />
    {/if}
    <header>
      {#if app.simple && simplePage}
        <button type="button" class="sback" onclick={() => { if (app.stack.length > 1) app.back(); else close(); }}>
          <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5l-5 5 5 5" /></svg>
          Πίσω
        </button>
      {:else}
        <Back {app} />
      {/if}
      <div class="hd">{@render header()}</div>
      {#if onstar && !simpleStop}
        <button type="button" class="star" class:on={starred} aria-pressed={starred} title={starLabel} aria-label={starLabel} onclick={onstar}><Icon name={starred ? "star-filled" : "star"} size={20} /></button>
      {/if}
      {#if !(app.simple && simplePage)}
        <button type="button" class="close" aria-label="Κλείσιμο" onclick={close}><Icon name="close" size={18} /></button>
      {/if}
    </header>
  </div>

  <div class="body" id="card-body" inert={peek}>
    {#if simpleStop && onstar}
      {#if starred}
        <p class="kept" role="status"><Icon name="star-filled" size={20} /><span>Στις στάσεις μου</span><button type="button" class="remove" onclick={onstar}>Αφαίρεση</button></p>
      {:else}
        <button type="button" class="cta" onclick={onstar}>Κράτα αυτή τη στάση</button>
      {/if}
    {/if}
    {@render children()}
  </div>
</section>

<style>
  .card { position: absolute; z-index: 6; left: 12px; bottom: 28px; width: clamp(360px, 22.5rem, 40vw); padding: 12px 14px;
    background: var(--panel); border: 1px solid var(--border); border-radius: var(--r-lg); box-shadow: var(--shadow);
    backdrop-filter: blur(8px); }
  .card:focus { outline: none; }
  .top { touch-action: none; }
  .body { max-height: min(55dvh, 420px); overflow-y: auto; overscroll-behavior: contain; transition: opacity .15s; }
  .card.peek .body { opacity: 0; }   /* no sliver of it under the header */
  header { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 6px; }
  .hd { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; }
  /* The header stays one row so the title and actions remain visible together. */
  header:has(> :global(.back)) > :global(.back) { margin-right: auto; }
  header :global(.pill) { flex: none; padding: 2px 8px; border-radius: 10px; background: var(--c); color: var(--t); font-weight: 700; }
  header :global(h2) { flex: 1; min-width: 0; margin: 0; font-size: .8125rem; font-weight: 600; color: var(--muted); overflow: hidden;
    text-overflow: ellipsis; white-space: nowrap; }
  /* A title that must not be cut (where a bus goes): larger, up to two lines. */
  header :global(h2.wrap) { font-size: 1rem; font-weight: 700; color: var(--fg); line-height: 1.25; white-space: normal;
    display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; }
  header :global(.fresh) { flex: none; font-size: .6875rem; color: var(--muted); font-variant-numeric: tabular-nums; }
  header :global(.fresh.warn) { color: var(--bad-text); }
  .close { display: grid; place-items: center; flex: none; width: 36px; height: 36px; margin: -8px -10px -8px 0; border: 0; background: none;
    color: var(--muted); cursor: pointer; border-radius: 8px; }
  .close:hover { background: var(--control); }
  .star { flex: none; width: 36px; height: 36px; margin: -8px -4px -8px 0; border: 0; background: none; color: var(--muted); font-size: 1.25rem;
    cursor: pointer; border-radius: 8px; }
  .star:hover { background: var(--control); }
  .star.on { color: var(--star); }
  @media (pointer: coarse) {
    .close, .star { width: 44px; height: 44px; margin-block: -12px; }
    .close { margin-right: -14px; }
  }
  @media (prefers-reduced-motion: reduce) { .card { transition: none !important; } }
  @media (max-width: 719px) {
    /* GreekCaptain's fork: it floats 8 px in, rounded all round; as tall as its content, at most the screen. */
    .card { left: 8px; right: 8px; bottom: calc(8px + env(safe-area-inset-bottom)); width: auto; border-radius: var(--r-xl);
      padding: 14px 16px 14px; display: flex; flex-direction: column; box-sizing: border-box;
      max-height: calc(100dvh - 16px - env(safe-area-inset-top) - env(safe-area-inset-bottom)); }
    .top { flex: none; }
    .body { flex: 1 1 auto; min-height: 0; max-height: none; padding-bottom: var(--sheet-room, 0px); }
    /* Above the bar: its foot (16 px), its height (66) and 8 px of air. */
    .card.bar { bottom: calc(90px + env(safe-area-inset-bottom));
      max-height: calc(100dvh - 98px - env(safe-area-inset-top) - env(safe-area-inset-bottom)); }
    /* A point is being picked for the planner: the whole map takes the tap. */
    :global(:root:has(.mappick)) .card { display: none; }
    /* The planner folded to its summary shows its route: the home sheet steps out of the way. */
    :global(:root:has(.trip.folded)) .card.bar { display: none; }
    /* Following a trip: its card has the foot of the screen, the home sheet waits. */
    :global(:root:has(.follow-card)) .card.bar { display: none; }
    /* A drawn route: «Διαγραφή διαδρομής» (Panel.svelte) has its own row under the sheet and covers none of it. */
    :global(:root:has(.trip-clear)) .card { bottom: calc(66px + env(safe-area-inset-bottom));
      max-height: calc(100dvh - 74px - env(safe-area-inset-top) - env(safe-area-inset-bottom)); }
    :global(:root:has(.trip-clear)) .card.bar { bottom: calc(138px + env(safe-area-inset-bottom));
      max-height: calc(100dvh - 146px - env(safe-area-inset-top) - env(safe-area-inset-bottom)); }
  }
  @container app (max-width: 16rem) {
    header, .hd { align-items: flex-start; }
    .hd { flex-wrap: wrap; }
    header :global(h2), header :global(h2.wrap) { flex-basis: 8rem; white-space: normal; overflow-wrap: anywhere; -webkit-line-clamp: none; line-clamp: none; }
  }
  /* Simple: the same page layout as the stop card, between the shell's header and foot. */
  .sback { display: inline-flex; align-items: center; gap: .3rem; min-height: 2.4rem; margin: -.35rem 0 .35rem -.35rem;
    padding: 0 .6rem 0 .3rem; border: 0; border-radius: .6rem; background: none; color: var(--accent); font: inherit;
    font-size: .8125rem; font-weight: 600; cursor: pointer; }
  .sback :global(svg) { flex: none; }
  .card.simple button { min-height: 2.4rem; min-width: 2.4rem; }
  .card.simple-page { position: absolute; top: var(--simple-top, 0px); bottom: var(--simple-bottom, 0px); left: 50%; translate: -50% 0;
    width: min(40rem, 100%); max-height: none; padding: 1rem .9rem 1.2rem; border: 0; border-radius: 0; box-shadow: none;
    background: var(--bg); -webkit-backdrop-filter: none; backdrop-filter: none; display: flex; flex-direction: column; overflow: hidden; }
  .card.simple-page .top { flex: none; }
  .card.simple-page .body { flex: 1 1 auto; min-height: 0; max-height: none; padding-bottom: 0; }
  .card.simple:not(.simple-page) { bottom: calc(var(--simple-bottom, 0px) + .4rem);
    max-height: calc(100dvh - var(--simple-top, 0px) - var(--simple-bottom, 0px) - 1rem); }
  .body > .cta { display: block; width: 100%; margin: 0 0 .8rem; padding: 0 .7rem; border: 0; border-radius: .6rem;
    background: var(--accent); color: var(--on-accent); font: inherit; font-size: 1rem; font-weight: 700; cursor: pointer; }
  .body > .kept { display: flex; align-items: center; gap: .4rem; min-height: 2.8rem; margin: 0 0 .8rem; font-size: .8125rem; font-weight: 600; }
  .body > .kept :global(svg) { color: var(--star); }
  .body > .kept .remove { margin-left: auto; padding: 0 .4rem; border: 0; background: none; color: var(--accent); font: inherit;
    font-size: .8125rem; font-weight: 600; cursor: pointer; }
  @media (prefers-reduced-motion: reduce) {
    .sback, .body > .cta { transition: none; }
  }
</style>
