<script lang="ts">
  // The trips of the line that no bus was seen on, under the quality pill (web#149). Nothing while it loads or
  // when there is no figure: a trip not seen may only have lost its GPS, so it is never called cancelled.
  import { loadReliability, reliabilityNote, reliabilityParts, type ReliabilityReport } from "../stats";

  let { line }: { line: string } = $props();
  let data = $state.raw<ReliabilityReport | null>(null);
  $effect(() => {
    let alive = true;
    data = null;
    void loadReliability(line).then(r => { if (alive) data = r; });
    return () => { alive = false; };
  });
</script>

{#if data}
  <div class="reliability" role="group" aria-label="Αξιοπιστία γραμμής">
    <span class="label">Δεν φάνηκαν</span>
    {#each reliabilityParts(data) as p, k (p.name)}
      {#if k}{" · "}{/if}<span>{p.name} <b>{p.pct}</b> {p.of}</span>
    {/each}
    <small>{reliabilityNote(data.window)}</small>
  </div>
{/if}

<style>
  .reliability { flex-basis: 100%; margin: 0 0 4px; color: var(--muted); font-size: 12px; line-height: 1.5; font-variant-numeric: tabular-nums; }
  .label { color: var(--fg); font-weight: 600; }
  b { color: var(--fg); font-weight: 650; }
  span { white-space: nowrap; }
  small { display: block; font-size: 11px; }
</style>
