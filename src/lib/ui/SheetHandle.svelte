<script lang="ts">
  // Shared drag/tap handle for mobile bottom sheets (CardSheet, StopCard).
  // Keeps a 40x5px visual grab bar centered inside a >=24px hit target (WCAG 2.2 SC 2.5.8).
  let { expanded, label, controls }: {
    expanded: boolean;
    label: string;
    controls?: string;
  } = $props();
</script>

<button type="button" class="grab" aria-expanded={expanded} aria-controls={controls} aria-label={label}>
  <span aria-hidden="true"></span>
</button>

<style>
  .grab {
    display: none;
    width: 100%;
    min-width: var(--target-min, 24px);
    min-height: var(--target-min, 24px);
    margin: -10px 0 0;
    padding: 0;
    border: 0;
    background: none;
    cursor: grab;
    align-items: center;
    justify-content: center;
  }
  .grab span {
    display: block;
    width: 40px;
    height: 5px;
    border-radius: 3px;
    background: var(--border-control);
  }
  .grab:focus-visible {
    outline: 2px solid var(--accent);
    border-radius: 6px;
  }
  @media (max-width: 719px) {
    .grab { display: flex; }
  }
</style>
