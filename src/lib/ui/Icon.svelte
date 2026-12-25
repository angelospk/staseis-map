<script lang="ts" module>
  export type IconName = "star" | "star-filled" | "bus" | "metro" | "tram" | "suburban" | "pin" | "stop" | "area" | "street" | "dot" | "walk" | "chevron" | "swap" | "directions" | "route" | "warn" | "close" | "near" | "stairs" | "exit" | "lift" | "sliders" | "clock" | "home" | "work" | "fit" | "map" | "lock" | "lock-open";
</script>

<script lang="ts">
  // The one icon set (UI-SPEC-web-v2 B0): line icons in currentColor on a 20 px grid, hidden from screen readers
  // (a text label beside them, or an aria-label on their button, says what they mean). Inside a sentence, `label`
  // names the icon instead («Πάτα το αστέρι»).
  let { name, size = 16, label }: { name: IconName; size?: number; label?: string } = $props();
</script>

<svg class="icon" viewBox="0 0 20 20" width={size} height={size} aria-hidden={label ? undefined : "true"} role={label ? "img" : undefined}
  aria-label={label} fill="none" stroke="currentColor" stroke-width="1.6"
  stroke-linecap="round" stroke-linejoin="round">
  {#if name === "star" || name === "star-filled"}
    <path d="M10 2.6l2.3 4.7 5.1.7-3.7 3.6.9 5.1L10 14.3l-4.6 2.4.9-5.1L2.6 8l5.1-.7z" fill={name === "star-filled" ? "currentColor" : "none"} />
  {:else if name === "bus"}
    <rect x="4" y="3" width="12" height="12" rx="2" /><path d="M4 10h12M7 15v2M13 15v2" /><circle cx="7.5" cy="12.5" r=".6" /><circle cx="12.5" cy="12.5" r=".6" />
  {:else if name === "metro"}
    <circle cx="10" cy="10" r="7" /><path d="M6.5 13.5V7l3.5 4 3.5-4v6.5" />
  {:else if name === "tram"}
    <rect x="5" y="5" width="10" height="10" rx="2" /><path d="M8 2.5h4M10 2.5V5M7 15l-2 2.5M13 15l2 2.5M5 10h10" />
  {:else if name === "suburban"}
    <rect x="5" y="3" width="10" height="11" rx="3" /><path d="M5 9h10M7.5 14 5.5 17.5M12.5 14l2 3.5" />
  {:else if name === "pin"}
    <path d="M10 18s5.5-5.2 5.5-9.5a5.5 5.5 0 0 0-11 0C4.5 12.8 10 18 10 18z" /><circle cx="10" cy="8.5" r="2" />
  {:else if name === "stop"}
    <path d="M7 18V3" /><rect x="7" y="3" width="9" height="7" rx="1.5" /><path d="M10 6.5h3" />
  {:else if name === "walk"}
    <circle cx="11" cy="3.6" r="1.6" /><path d="M9.6 7.2 7.2 9.4v2.6M9.6 7.2l1.6 4.2 2.6 1.6M9.6 7.2l2.6.4 1.4 2.4M10.4 10l-2 7.5M11.2 11.4l1.2 6.1" />
  {:else if name === "chevron"}
    <path d="M5.5 8l4.5 4.5L14.5 8" />
  {:else if name === "swap"}
    <path d="M6.5 16V4M3.5 7 6.5 4l3 3M13.5 4v12M10.5 13l3 3 3-3" />
  {:else if name === "directions"}
    <path d="M10 2.2 17.8 10 10 17.8 2.2 10z" /><path d="M7.6 12.2V10a1.4 1.4 0 0 1 1.4-1.4h3.6M11 6.9l1.7 1.7L11 10.3" />
  {:else if name === "route"}
    <circle cx="5" cy="15" r="2" /><circle cx="15" cy="5" r="2" /><path d="M7 15h5.5a2.5 2.5 0 0 0 0-5h-5a2.5 2.5 0 0 1 0-5H13" />
  {:else if name === "near"}
    <path d="M2.8 9.2 17 3 10.8 17.2 9 11z" />
  {:else if name === "warn"}
    <path d="M10 2.8 18 16.6H2z" /><path d="M10 8v3.8" /><circle cx="10" cy="14" r=".4" fill="currentColor" />
  {:else if name === "close"}
    <path d="M5 5l10 10M15 5 5 15" />
  {:else if name === "stairs"}
    <path d="M3 16.5h4v-4h4v-4h4v-4h2" />
  {:else if name === "exit"}
    <path d="M8 3.5H4.5v13H8M11.5 6.5l3.5 3.5-3.5 3.5M15 10H8" />
  {:else if name === "lift"}
    <circle cx="11.4" cy="4" r="1.5" /><path d="M11.4 6.3v4.2h3.1M11.4 10.5l1.7 4.1" /><path d="M9.1 9.1a4.2 4.2 0 1 0 5.4 3.5" />
  {:else if name === "sliders"}
    <path d="M3 6h14M3 14h14" /><circle cx="7" cy="6" r="2" fill="var(--bg)"/><circle cx="13" cy="14" r="2" fill="var(--bg)"/>
  {:else if name === "clock"}
    <circle cx="10" cy="10" r="7" /><path d="M10 6v4l2.8 1.8" />
  {:else if name === "home"}
    <path d="M3 9.5 10 3l7 6.5v7H12v-4H8v4H3z" />
  {:else if name === "work"}
    <rect x="3" y="6.5" width="14" height="10" rx="2" /><path d="M7.5 6.5V5a1.5 1.5 0 0 1 1.5-1.5h2A1.5 1.5 0 0 1 12.5 5v1.5M3 11h14" />
  {:else if name === "fit"}
    <path d="M3 7V3h4M13 3h4v4M17 13v4h-4M7 17H3v-4" /><path d="M7 7h6v6H7z" />
  {:else if name === "map"}
    <path d="M3 5.5 7.5 3l5 2.5L17 3v11.5L12.5 17l-5-2.5L3 17z" /><path d="M7.5 3v11.5M12.5 5.5V17" />
  {:else if name === "lock" || name === "lock-open"}
    <rect x="4.2" y="8.6" width="11.6" height="8.2" rx="2" /><path d={name === "lock" ? "M6.8 8.6V6.4a3.2 3.2 0 0 1 6.4 0v2.2" : "M6.8 8.6V6.4a3.2 3.2 0 0 1 6.2-1.1"} />
  {:else if name === "area"}
    <circle cx="10" cy="10" r="7" /><circle cx="10" cy="10" r="3" />
  {:else if name === "street"}
    <circle cx="10" cy="10" r="5" /><path d="M10 2v3M10 15v3M2 10h3M15 10h3" />
  {:else}
    <circle cx="10" cy="10" r="2.5" fill="currentColor" />
  {/if}
</svg>

<style>
  .icon { flex: none; vertical-align: -0.15em; }
</style>
