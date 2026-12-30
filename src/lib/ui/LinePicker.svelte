<script lang="ts">
  import type { Snippet } from "svelte";
  import { busId } from "../busNs";
  import { badgeTextColor } from "../lineColors";
  import type { AppState } from "../state.svelte";
  import Icon from "./Icon.svelte";

  // The picked lines (chips), and under them, while the panel's dropdown is open (expanded), the button that opens
  // the search modal (onsearch) and the quick picks (favourites, popular).
  // tail: buttons of the panel, at the right of the first row (the chips, or the search with no chips).
  let { app, expanded = true, onsearch, tail }:
    { app: AppState; expanded?: boolean; onsearch?: () => void; tail?: Snippet } = $props();

  const QUICK = ["040", "550", "Α1", "Χ95", "2"];

  const quick = $derived(QUICK.filter(id => app.lineInfo.has(id) && !app.selected.includes(id)));
  const favs = $derived(app.favorites.filter(id => app.lineInfo.has(id)));
  // Only the starred lines not on the map: the chips above already show the others.
  const favsOff = $derived(favs.filter(id => !app.selected.includes(id)));

  const openCard = (id: string) => app.open({ kind: "line", id: busId(id), title: id });
  // A quick pick puts the line on the map and opens its card (not when the 5-line limit refused it).
  function add(id: string) {
    app.toggleLine(id);
    if (app.selected.includes(id)) openCard(id);
  }

  function chipState(id: string) {
    const s = app.pollState[id];
    const age = app.live[id] ? app.serverNow / 1000 - app.live[id].updated_at : 0;
    if (s === "backoff") return { icon: "!", title: "Σφάλμα σύνδεσης, νέα προσπάθεια σε λίγο" };
    if (s === "warming" || s === "loading") return { icon: "…", title: "Φόρτωση" };
    if (age > 120) return { icon: "!", title: "Η γραμμή δεν ανανεώνεται" };
    return null;
  }
</script>

<div class="picker" class:chipped={app.selected.length > 0} class:folded={!expanded}>
  {#if app.selected.length}
    <ul class="chips" aria-label="Επιλεγμένες γραμμές">
      {#each app.selected as id (id)}
        {@const info = app.lineInfo.get(id)}
        {@const st = chipState(id)}
        <!-- A tap on the chip opens the line's card; only its × takes the line off the map. -->
        <li class="chip" style:--c={app.lineColor(id).bg} style:--t={app.lineColor(id).fg}>
          <button type="button" class="open" title={st?.title ?? info?.name} aria-label="Γραμμή {id}: πληροφορίες"
            onclick={() => openCard(id)}>{id}{#if st}<span class="st">{st.icon}</span>{/if}</button>
          <button type="button" class="x" title="Αφαίρεση" aria-label="Αφαίρεση γραμμής {id}"
            onclick={() => app.toggleLine(id)}>×</button>
        </li>
      {/each}
    </ul>
  {/if}
  {#if tail}<div class="tail">{@render tail()}</div>{/if}

  {#if expanded || !app.selected.length}
    <button type="button" class="find" onclick={onsearch}>
      <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round">
        <circle cx="8.5" cy="8.5" r="5.5" /><path d="M12.6 12.6L17 17" />
      </svg><span class="lbl long">Στάση, γραμμή ή μέρος</span><span class="lbl short">Αναζήτηση</span><kbd>/</kbd>
    </button>
  {/if}

  {#if expanded && favsOff.length}
    <!-- Starred lines off the map: a tap each puts one on it. -->
    <div class="quick" role="group" aria-label="Αγαπημένες γραμμές εκτός χάρτη">
      <Icon name="star-filled" size={14} />
      {#each favsOff as id (id)}
        <button type="button" class="fav" style:--c={app.lineColor(id).bg} style:--t={app.lineColor(id).fg}
          aria-label="Εμφάνιση γραμμής {id}" onclick={() => add(id)}>{id}</button>
      {/each}
      {#if favsOff.length > 1}
        <button type="button" class="all" onclick={() => app.showFavorites()}>Όλες</button>
      {/if}
    </div>
  {:else if expanded && !app.selected.length && quick.length}
    <div class="quick">
      <span>Δημοφιλείς:</span>
      {#each quick as id (id)}
        {@const info = app.lineInfo.get(id)}
        {@const bg = info?.color ?? "#3b5bdb"}
        <button type="button" class="q" style:--c={bg} style:--t={badgeTextColor(bg, info?.text_color)} onclick={() => add(id)}>{id}</button>
      {/each}
    </div>
    <div class="tip">Πάτα <Icon name="star" size={12} label="το αστέρι" /> σε μια γραμμή ή στάση για να μπει στα αγαπημένα.</div>
  {/if}

</div>

<style>
  .picker { position: relative; display: grid; grid-template-columns: minmax(0, 1fr) auto; column-gap: 4px; align-items: start; }
  .chips { grid-column: 1; grid-row: 1; display: flex; flex-wrap: wrap; gap: 6px; margin: 0 0 8px; padding: 0; list-style: none; }
  .folded .chips { margin-bottom: 0; }   /* nothing under them */
  /* The panel's buttons: beside the chips, or, with no chips, beside the search. */
  .tail { grid-column: 2; grid-row: 1; display: flex; align-items: center; gap: 2px; margin: -2px -4px -2px 0; }
  .picker:not(.chipped) .find { grid-column: 1; grid-row: 1; }
  .chipped .find { grid-column: 1 / -1; grid-row: 2; }
  .find { display: inline-flex; align-items: center; justify-self: start; gap: 6px; min-height: 36px; padding: 0 12px;
    border: 0; border-radius: 999px; background: var(--control); color: var(--muted); font-size: .875rem; cursor: pointer; }
  .find { max-width: 100%; }
  .find .lbl { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }   /* one line, even in a wide fallback font */
  .find:hover { background: var(--control-hover); }
  .find kbd { display: inline-grid; place-items: center; min-width: 18px; height: 18px; border: 1px solid var(--border); border-radius: 4px; color: var(--muted); font: 600 .75rem var(--mono, monospace); }
  @media (max-width: 719px), (pointer: coarse) { .find kbd { display: none; } }
  /* On a phone the long label does not fit beside the panel's buttons (about 185 px for 165): a shorter one. Only one
     shows, so the button's name is the shown text. */
  .find .short { display: none; }
  @container app (max-width: 20rem) { .find .long { display: none; } .find .short { display: inline; } }
  @media (pointer: coarse) { .find { min-height: 44px; } }
  .quick, .tip { grid-column: 1 / -1; }
  .chip { display: inline-flex; align-items: stretch; min-height: 32px; border-radius: 16px; background: var(--c); color: var(--t); }
  .chip button { display: inline-flex; align-items: center; gap: 4px; border: 0; background: none; color: inherit; cursor: pointer; }
  .chip .open { padding: 0 4px 0 10px; font-weight: 700; }
  .chip .x { min-width: 28px; justify-content: center; padding: 0 8px 0 2px; opacity: .8; font-size: .9375rem; }
  .chip .x:hover { opacity: 1; }
  .chip .st { display: inline-grid; place-items: center; width: 16px; height: 16px; border-radius: 50%;
    background: rgba(0, 0, 0, .3); font-size: .6875rem; }
  .quick { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 8px; color: var(--muted); font-size: .75rem; }
  .q { min-height: 32px; padding: 0 10px; border: 0; border-radius: 16px; background: var(--c, #3b5bdb); color: var(--t, #fff);
    font-weight: 700; cursor: pointer; }
  .fav { min-height: 32px; padding: 0 10px; border: 2px solid var(--c, #3b5bdb); border-radius: 16px; background: none;
    color: var(--fg); font-weight: 700; cursor: pointer; }
  .all { min-height: 32px; padding: 0 10px; border: 1px solid var(--border); border-radius: 16px; background: var(--control);
    font-size: .75rem; cursor: pointer; }
  .tip { margin-top: 6px; color: var(--muted); font-size: .6875rem; }
  @container app (max-width: 16rem) {
    .picker { row-gap: 6px; }
    .picker:not(.chipped) .find { grid-column: 1 / -1; grid-row: 2; justify-self: stretch; }
    .find { gap: 4px; padding: 0 10px; min-height: 44px; }
  }
</style>
