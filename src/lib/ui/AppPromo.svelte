<script lang="ts">
  // «Υπάρχει και εφαρμογή» (appPromo.ts): once per browser, a few seconds after the page opens and only over the map
  // (no card, search or place open), a small dialog with this device's store, or both on a computer.
  import { onMount } from "svelte";
  import { APP_STORE, DELAY_MS, PLAY_STORE, markSeen, seen, storeFor, storesFor } from "../appPromo";
  import type { AppState } from "../state.svelte";
  import Icon from "./Icon.svelte";

  let { app }: { app: AppState } = $props();

  let due = $state(false), open = $state(false), done = false, engaged = $state(false);
  const stores = storesFor(typeof navigator === "undefined" ? null : storeFor(navigator.userAgent, navigator.maxTouchPoints));
  const LINK = { ios: { href: APP_STORE, label: "App Store", sub: "για iPhone" }, android: { href: PLAY_STORE, label: "Google Play", sub: "για Android" } };

  onMount(() => {
    if (seen()) return;
    const engage = () => (engaged = true);
    window.addEventListener("pointerdown", engage, { passive: true });
    window.addEventListener("keydown", engage);
    const t = setTimeout(() => (due = true), DELAY_MS);
    return () => { clearTimeout(t); window.removeEventListener("pointerdown", engage); window.removeEventListener("keydown", engage); };
  });
  // Due, it waits for the bare map: never over a card, the search or a place the rider is reading.
  $effect(() => {
    if (!due || !engaged || done || app.stack.length || app.finder || app.selectedPlace || app.tripFollow || document.querySelector(".popwrap.planner, [role=dialog]")) return;
    done = true;
    open = true;
    markSeen();   // shown once: closed or followed, it does not come back
  });
  const close = () => (open = false);
</script>

<svelte:window onkeydown={e => { if (open && e.key === "Escape") close(); }} />

{#if open}
  <!-- A tap outside closes it, as the × does. -->
  <div class="scrim" role="presentation" onclick={close}></div>
  <div class="promo" role="dialog" aria-modal="true" aria-labelledby="promo-h" aria-describedby="promo-p">
    <button type="button" class="x" aria-label="Κλείσιμο" onclick={close}><Icon name="close" size={18} /></button>
    <img src="/icon-192.png" alt="" width="64" height="64" />
    <h2 id="promo-h">Υπάρχει και εφαρμογή</h2>
    <p id="promo-p">Οι Στάσεις είναι πλέον και στο κινητό σου: τα λεωφορεία live, οι στάσεις σου και ειδοποίηση πριν φτάσει το λεωφορείο.</p>
    <div class="stores">
      {#each stores as s (s)}
        <a class="store" href={LINK[s].href} target="_blank" rel="noopener" onclick={close}>
          <b>{LINK[s].label}</b><small>{LINK[s].sub}</small>
        </a>
      {/each}
    </div>
    <button type="button" class="later" onclick={close}>Όχι τώρα</button>
  </div>
{/if}

<style>
  .scrim { position: fixed; inset: 0; z-index: 20; background: rgba(0, 0, 0, .35); }
  .promo { position: fixed; z-index: 21; left: 50%; top: 50%; translate: -50% -50%; width: min(340px, calc(100% - 32px));
    box-sizing: border-box; padding: 24px 20px 14px; border-radius: var(--r-xl); background: var(--bg); color: var(--fg);
    box-shadow: var(--shadow), inset 0 0 0 1px var(--border); text-align: center; }
  img { display: block; margin: 0 auto 12px; border-radius: 15px; box-shadow: 0 0 0 1px var(--border); }
  h2 { margin: 0 0 8px; font-size: 19px; }
  p { margin: 0 0 16px; font-size: 14px; line-height: 1.45; color: var(--muted); }
  .stores { display: flex; gap: 8px; }
  .store { flex: 1; display: grid; gap: 1px; min-height: 48px; place-content: center; padding: 6px 10px; border-radius: 12px;
    background: var(--accent); color: var(--on-accent, #fff); text-decoration: none; }
  .store b { font-size: 15px; }
  .store small { font-size: 11.5px; opacity: .85; }
  .later { margin-top: 6px; min-height: 44px; padding: 0 16px; border: 0; border-radius: 10px; background: none; color: var(--muted);
    font: inherit; font-size: 13.5px; cursor: pointer; }
  .later:hover { background: var(--control); }
  .x { position: absolute; top: 8px; right: 8px; display: grid; place-items: center; width: 40px; height: 40px; border: 0;
    border-radius: 10px; background: none; color: var(--muted); cursor: pointer; }
  .x:hover { background: var(--control); }
</style>
