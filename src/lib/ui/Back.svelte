<script lang="ts">
  // «‹ <the card below>» in a card's header, while there is a card below; Back in the browser does the same.
  import { cardTitle } from "../legacy";
  import type { AppState } from "../state.svelte";

  let { app }: { app: AppState } = $props();
  const below = $derived(app.stack.length > 1 ? app.stack[app.stack.length - 2] : null);
</script>

{#if below}
  <button type="button" class="back" title="Πίσω: {cardTitle(below)}" aria-label="Πίσω στο {cardTitle(below)}"
    onclick={() => app.back()}><span aria-hidden="true">‹</span></button>
{/if}

<style>
  .back {
    flex: none; display: inline-flex; align-items: center; justify-content: center; width: 40px; height: 40px; min-height: 40px; padding: 0;
    border: 0; border-radius: 8px; background: var(--control); color: var(--fg); font: inherit; font-size: .8125rem; cursor: pointer;
  }
  .back span[aria-hidden] { font-size: 1.5rem; line-height: 1; }
  .back:hover { background: var(--control-hover); }
</style>
