<script lang="ts">
  import { badgeTextColor } from "../lineColors";
  import { SPEED_STOPS, speedNote, type SpeedMeta } from "../speed";

  // The speed layer's legend: colours, where the numbers come from, and a × that turns the layer off.
  type Mode = "kmh" | "peak" | "off";
  type SpeedFeature = { properties?: Record<string, unknown> | null; geometry?: { type?: string; coordinates?: unknown } | null };
  let { meta, mode, features, onclose, onmode, onfocus }: {
    meta: SpeedMeta | null; mode: Mode; features: SpeedFeature[]; onclose: () => void;
    onmode: (mode: Mode) => void; onfocus: (feature: SpeedFeature) => void;
  } = $props();
  const note = $derived(meta && speedNote(meta));
  const modeName = $derived(mode === "kmh" ? "όλη μέρα" : mode === "peak" ? "αιχμή" : "εκτός αιχμής");
  const slowest = $derived(features
    .filter(feature => feature.properties?.[mode] != null)
    .map(feature => ({ feature, speed: Number(feature.properties?.[mode]) }))
    .filter(x => Number.isFinite(x.speed))
    .sort((a, b) => a.speed - b.speed)
    .slice(0, 3));
</script>

<section class="legend" aria-label="Ταχύτητα λεωφορείων">
  <header>
    <b>Ταχύτητα λεωφορείων</b>
    <span class="scale" aria-label="από αργά (κόκκινο) σε γρήγορα (μπλε), km/h">
      {#each SPEED_STOPS as [v, c] (v)}<i style:background={c} style:color={badgeTextColor(c)}>{v}</i>{/each}<small>km/h</small>
    </span>
    <button type="button" class="close" aria-label="Κλείσιμο ταχυτήτων" title="Κλείσιμο ταχυτήτων" onclick={onclose}>×</button>
  </header>
  <div class="modes" role="group" aria-label="Περίοδος μέτρησης">
    <button class:chosen={mode === "kmh"} type="button" aria-pressed={mode === "kmh"} onclick={() => onmode("kmh")}>Όλη μέρα</button>
    <button class:chosen={mode === "peak"} type="button" aria-pressed={mode === "peak"} onclick={() => onmode("peak")}>Αιχμή</button>
    <button class:chosen={mode === "off"} type="button" aria-pressed={mode === "off"} onclick={() => onmode("off")}>Εκτός αιχμής</button>
  </div>
  {#if slowest.length}
    <div class="slow"><b>Πιο αργά · {modeName}</b>
      {#each slowest as row (row.feature)}
        <button type="button" onclick={() => onfocus(row.feature)}>
          <span>{row.feature.properties?.from} → {row.feature.properties?.to}</span><strong>{Math.round(row.speed)} km/h</strong>
        </button>
      {/each}
    </div>
  {/if}
  <details>
    <summary>{#if note}{note.period} · {note.samples} μετρήσεις · μαζί με τις στάσεις{:else}Φόρτωση…{/if}</summary>
    <p>
      Διάμεση ταχύτητα ανά κομμάτι από στάση σε στάση{#if note}, από τις θέσεις GPS {note.period} ({note.samples} μετρήσεις,
      τουλάχιστον {note.min} ανά κομμάτι){/if}. Μετράει και την ώρα στις στάσεις: είναι ταχύτητα λεωφορείου, όχι κίνηση
      αυτοκινήτων. Πάτα ένα κομμάτι για km/h.
    </p>
  </details>
</section>

<style>
  .legend { position: absolute; z-index: 1; right: 10px; bottom: 40px; width: 300px; max-width: calc(100% - 20px);
    padding: 4px 10px 6px; border-radius: 10px; background: var(--panel); color: var(--fg); box-shadow: var(--shadow); font-size: 12px; }
  header { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  b { font-size: 12px; }
  .scale { display: inline-flex; align-items: center; gap: 2px; }
  .scale i { min-width: 22px; padding: 1px 0; border-radius: 3px; font: 600 11px/14px system-ui, sans-serif;
    font-style: normal; text-align: center; }
  .scale small { margin-left: 3px; color: var(--muted); }
  .close { width: 32px; height: 32px; margin: -6px -8px -6px auto; border: 0; border-radius: 8px; background: none; color: var(--muted);
    font-size: 20px; cursor: pointer; }
  .close:hover { background: var(--control); color: var(--fg); }
  .modes { display: flex; gap: 4px; margin: 4px 0 2px; }
  .modes button, .slow button { border: 1px solid var(--border-control); border-radius: 6px; background: var(--control); color: var(--fg); font: inherit; cursor: pointer; }
  .modes button { padding: 3px 6px; font-size: 11px; }
  .modes button.chosen { background: var(--accent); border-color: var(--accent); color: var(--on-accent); }
  .slow { margin-top: 5px; border-top: 1px solid var(--border); padding-top: 4px; }
  .slow > b { display: block; color: var(--muted); font-size: 11px; margin-bottom: 2px; }
  .slow button { display: flex; justify-content: space-between; gap: 8px; width: 100%; padding: 3px 5px; margin-top: 2px; text-align: left; font-size: 11px; }
  .slow button:hover { border-color: var(--accent); }
  .slow strong { white-space: nowrap; }
  summary { margin-top: 2px; color: var(--muted); font-size: 11px; cursor: pointer; }
  p { margin: 4px 0 0; color: var(--muted); font-size: 11px; line-height: 1.35; }
</style>
