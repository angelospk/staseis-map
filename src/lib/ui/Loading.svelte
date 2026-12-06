<script lang="ts">
  // Skeleton rows while a list loads (docs/design-unify-2026-11.md, «Empty and loading states»): a badge
  // block and two bars per row, styled by .skel in app.css. The label is what a screen reader hears.
  let { rows = 2, label = "Φόρτωση…" }: { rows?: number; label?: string } = $props();
</script>

<div class="loading" role="status" aria-label={label}>
  {#each { length: rows } as _, k (k)}
    <div class="skel" aria-hidden="true"><i></i><span><i></i><i></i></span><i></i></div>
  {/each}
</div>
