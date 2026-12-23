<script lang="ts">
  // An arrival time in the shared ETA style (docs/design-unify-2026-11.md, app.css .eta): a time from a vehicle's GPS
  // sits on the board plate (dark plate, amber digits, like a smart bus stop's LED board); a timetable time is a
  // muted number with no plate. The digits flip once when the number changes (a new GPS fix).
  import { fly } from "svelte/transition";
  import { prefersReducedMotion } from "svelte/motion";
  let { text, live, tier, low, high, xl = false }: { text: string; live?: boolean; tier?: "live" | "estimate" | "scheduled"; low?: number; high?: number; xl?: boolean } = $props();
  const resolvedTier = $derived(tier ?? (live ? "live" : "scheduled"));
  const now = $derived(text === "τώρα");
  const prime = $derived(text.endsWith("′"));
  const range = $derived(low != null && high != null && high >= low ? `${low}–${high}′` : null);
  const shown = $derived(range ?? text);
  const digits = $derived(prime ? shown.slice(0, -1) : shown);
</script>

<b class="eta" class:xl class:now class:sched={resolvedTier === "scheduled"} class:estimate={resolvedTier === "estimate"} class:plate={resolvedTier === "live"}>
  {#if resolvedTier === "live"}<span class="sr">ζωντανά: </span>{/if}
  {#key shown}<span class="digits" in:fly={{ y: prefersReducedMotion.current ? 0 : 8, duration: prefersReducedMotion.current ? 0 : 150 }}>{digits}{#if prime && !range}<i class="min">′</i>{/if}</span>{/key}
</b>

<style>
  .sr { position: absolute; width: 1px; height: 1px; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
</style>
