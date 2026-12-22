<script lang="ts">
  // Compact, anti-slop animated signal-arc indicator for Online <-> Reconnecting <-> Offline/Held transitions.
  // Uses stroke-only SVG arcs (no dots, no glowing capsules, no emoji) and respects prefers-reduced-motion.
  import { untrack } from "svelte";
  import { connLabel, shouldShowConn, type ConnState } from "../conn";

  let { state: conn, compact = false, announce = true }: { state: ConnState; compact?: boolean; announce?: boolean } = $props();

  let prev: ConnState | null = null;
  let recovered = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;

  $effect(() => {
    const next = conn;
    untrack(() => {
      if (prev && prev !== "online" && next === "online") {
        recovered = true;
        clearTimeout(timer);
        timer = setTimeout(() => { recovered = false; }, 2400);
      } else if (next !== "online") {
        recovered = false;
        clearTimeout(timer);
      }
      prev = next;
    });
    return () => clearTimeout(timer);
  });

  const visible = $derived(shouldShowConn(conn, recovered));
  const label = $derived(connLabel(conn, recovered));
</script>

{#if visible}
  <span class="conn {conn}" class:compact class:recovered role={announce ? "status" : undefined} aria-live={announce ? "polite" : undefined}>
    <svg class="sig" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">
      {#if conn === "offline"}
        <path d="M2.2 6.2a9 9 0 0 1 11.6 0" opacity=".4" />
        <path d="M4.8 9a5.2 5.2 0 0 1 6.4 0" opacity=".4" />
        <path d="M8 12.2h.01" stroke-width="2" />
        <path d="M2.5 2.5l11 11" />
      {:else if conn === "held"}
        <path class="arc a2" d="M2.2 6.2a9 9 0 0 1 11.6 0" opacity=".32" />
        <path class="arc a1" d="M4.8 9a5.2 5.2 0 0 1 6.4 0" />
        <path class="arc a0" d="M8 12.2h.01" stroke-width="2" />
      {:else}
        <path class="arc a2" d="M2.2 6.2a9 9 0 0 1 11.6 0" />
        <path class="arc a1" d="M4.8 9a5.2 5.2 0 0 1 6.4 0" />
        <path class="arc a0" d="M8 12.2h.01" stroke-width="2" />
      {/if}
    </svg>
    <span class="lbl">{label}</span>
  </span>
{/if}

<style>
  .conn { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 600; line-height: 1.2;
    color: var(--fg); transition: color .2s ease, opacity .2s ease; }
  .conn.compact { padding: 3px 10px; border-radius: 999px; background: var(--panel); border: 1px solid var(--border);
    box-shadow: 0 2px 10px rgba(0, 0, 0, .14); font-size: 11.5px; }
  .conn.online { color: var(--ok-text); }
  .conn.reconnecting { color: var(--accent); }
  .conn.offline { color: var(--bad-text); }
  .conn.held { color: var(--late-text); }
  .sig { flex: none; display: block; }
  .lbl { white-space: nowrap; }
  .conn.reconnecting .arc { animation: conn-wave 1.4s ease-in-out infinite; }
  .conn.reconnecting .a1 { animation-delay: .18s; }
  .conn.reconnecting .a2 { animation-delay: .36s; }
  .conn.recovered .sig { animation: conn-settle .35s ease-out both; }
  @keyframes conn-wave {
    0%, 100% { opacity: .28; }
    45% { opacity: 1; }
  }
  @keyframes conn-settle {
    from { opacity: .4; transform: scale(.88); }
    to { opacity: 1; transform: scale(1); }
  }
  @media (prefers-reduced-motion: reduce) {
    .conn, .conn.reconnecting .arc, .conn.recovered .sig { transition: none; animation: none; }
  }
</style>
