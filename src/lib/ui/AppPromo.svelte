<script lang="ts">
  // «Υπάρχει και εφαρμογή» (appPromo.ts): once per browser, a few seconds after the page opens and only over the map
  // (no card, search or place open), a small dialog with this device's store, or both on a computer.
  import { onMount } from "svelte";
  import { APP_STORE, DELAY_MS, PLAY_STORE, markSeen, seen, storeFor, storesFor } from "../appPromo";
  import type { AppState } from "../state.svelte";
  import Icon from "./Icon.svelte";

  let { app }: { app: AppState } = $props();

  let due = $state(false), open = $state(false), done = false, engaged = $state(false);
  let dlg = $state<HTMLDialogElement>();
  let prevFocus: HTMLElement | null = null;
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
    if (!due || !engaged || done || app.stack.length || app.finder || app.selectedPlace || app.tripFollow || document.querySelector(".popwrap.planner, [role=dialog], dialog[open]")) return;
    done = true;
    open = true;
    markSeen();   // shown once: closed or followed, it does not come back
  });
  $effect(() => {
    const d = dlg;
    if (!d) return;
    if (open && d.isConnected && !d.open) {
      prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      d.showModal();
    } else if (!open && d.open) {
      d.close();
    }
  });
  const close = () => (open = false);
  function handleClose() {
    open = false;
    const target = prevFocus;
    prevFocus = null;
    if (target?.isConnected) target.focus();
  }
  function handleKeydown(e: KeyboardEvent) {
    if (e.key === "Escape") { e.stopPropagation(); return; }
    if (e.key !== "Tab" || !dlg) return;
    const list = [...dlg.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])')]
      .filter(el => el.getClientRects().length > 0);
    if (!list.length) return;
    const first = list[0], last = list[list.length - 1], active = document.activeElement;
    if (e.shiftKey && (active === first || active === dlg || !dlg.contains(active))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (active === last || !dlg.contains(active))) {
      e.preventDefault();
      first.focus();
    }
  }
</script>

<!-- A tap on the backdrop (the dialog element itself, outside .body) closes it, as Escape and × do. -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<dialog bind:this={dlg} class="promo" aria-labelledby="promo-h" aria-describedby="promo-p"
  onclose={handleClose}
  onclick={e => { if (e.target === dlg) close(); }}
  onkeydown={handleKeydown}>
  {#if open}
    <div class="body">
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
</dialog>

<style>
  .promo { width: min(340px, calc(100% - 32px)); max-height: calc(100dvh - 32px); padding: 0; border: 0;
    border-radius: var(--r-xl); background: var(--bg); color: var(--fg);
    box-shadow: var(--shadow), inset 0 0 0 1px var(--border); text-align: center; overscroll-behavior: contain; }
  .promo::backdrop { background: rgba(0, 0, 0, .35); }
  .body { position: relative; box-sizing: border-box; padding: 24px 20px 14px; }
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
