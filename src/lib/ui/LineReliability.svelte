<script lang="ts">
  import { onMount } from "svelte";
  import { lineReliability, storedDays, type LineReliability as Reliability } from "../stats";

  let { line }: { line: string } = $props();
  let data = $state<Reliability | null>(null);
  onMount(() => { void storedDays().then(s => (data = s ? lineReliability(s.days, line) : null)); });
  const pct = (p: { missed: number; measured: number }) => Math.round((p.missed / p.measured) * 100);
</script>

{#if data && (data.weekday || data.weekend)}
  <div class="reliability" aria-label="Αξιοπιστία γραμμής, τελευταίες 28 ημέρες">
    <span class="label">Δεν φάνηκε</span>
    {#if data.weekday}<span>καθημερινές <b>{pct(data.weekday)}%</b> ({data.weekday.missed}/{data.weekday.measured})</span>{/if}
    {#if data.weekend}<span>Σαββατοκύριακα <b>{pct(data.weekend)}%</b> ({data.weekend.missed}/{data.weekend.measured})</span>{/if}
    <small>Σε πλήρεις μέρες με το ημερήσιο πρόγραμμα ΟΑΣΑ. Μπορεί να έλειπε μόνο το GPS.</small>
  </div>
{/if}

<style>
  .reliability { flex-basis: 100%; display: flex; flex-wrap: wrap; gap: 4px 10px; align-items: baseline; margin: 0 0 4px; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
  .label { color: var(--fg); font-weight: 600; }
  b { color: var(--fg); font-weight: 650; }
  small { flex-basis: 100%; font-size: 11px; }
</style>
