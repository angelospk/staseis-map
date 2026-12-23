<script lang="ts">
  // «Ενημερώσεις σήμερα» (app lib/ui/alerts_screen.dart, web#124): the active notices of /v2/alerts,
  // favourite lines and stops first, with short impact labels, a date, and a tap to unfold the source link.
  // A modal <dialog>: focus stays in it, Escape or a tap outside closes it.
  import { fetchV2Alerts } from "../api";
  import {
    alertAffects, alertDateText, alertImpact, alertImpactLabel, alertSafeUrl, isActive, parseAlerts,
    sortAlertsForUser, type Disruption,
  } from "../disruptions";
  import type { AppState } from "../state.svelte";
  import Icon from "./Icon.svelte";

  let { app }: { app: AppState } = $props();
  let dlg = $state<HTMLDialogElement>();
  let status = $state<"loading" | "ready" | "error">("loading");
  let rows = $state.raw<Disruption[]>([]);
  let expanded = $state.raw<Record<string, boolean>>({});
  let seq = 0;

  async function load() {
    const mine = ++seq;
    status = "loading";
    try {
      const r = await fetchV2Alerts();
      if (mine !== seq) return;
      if (r.status !== 200) { status = "error"; return; }
      rows = parseAlerts(r.body);
      status = "ready";
    } catch {
      if (mine === seq) status = "error";
    }
  }

  $effect(() => {
    const d = dlg;
    if (!d || !app.alertsTodayOpen) return;
    if (!d.open) d.showModal();
    void load();
    return () => { if (d.open) d.close(); };
  });

  const close = () => (app.alertsTodayOpen = false);
  const toggle = (id: string) => { expanded = { ...expanded, [id]: !expanded[id] }; };
  const native = (id: string) => id.slice(id.indexOf(":") + 1);
  const badge = (id: string) => {
    if (!id.includes(":")) { const c = app.lineColor(id); return { label: id, bg: c.bg, fg: c.fg }; }
    const n = native(id);
    const c = app.lineColor(n);
    return { label: n, bg: c.bg, fg: c.fg };
  };

  const favLines = $derived([...new Set([...app.favorites, ...app.favs.lines.map(l => l.id)])]);
  const favStops = $derived(app.favs.stops.map(s => s.id));
  const active = $derived(rows.filter(a => isActive(a, app.serverNow)));
  const yours = $derived(sortAlertsForUser(active.filter(a => alertAffects(a, favLines, favStops)), favLines, favStops));
  const rest = $derived(sortAlertsForUser(active.filter(a => !alertAffects(a, favLines, favStops)), favLines, favStops));
  const hasFavs = $derived(favLines.length + favStops.length > 0);
</script>

<dialog bind:this={dlg} class="sheet" aria-labelledby="alerts-today-title" onclose={close}
  onclick={e => { if (e.target === dlg) dlg?.close(); }}
  onkeydown={e => { if (e.key === "Escape") e.stopPropagation(); }}>
  <div class="body">
    <header>
      <h2 id="alerts-today-title">Ενημερώσεις σήμερα</h2>
      <button type="button" class="close" aria-label="Κλείσιμο" onclick={() => dlg?.close()}>
        <Icon name="close" size={16} />
      </button>
    </header>

    {#if status === "loading"}
      <div role="status" aria-label="Φόρτωση ενημερώσεων">
        {#each { length: 4 } as _, k (k)}
          <div class="skel" aria-hidden="true"><i></i><span><i></i><i></i></span><i></i></div>
        {/each}
      </div>
    {:else if status === "error"}
      <div class="state" role="alert">
        <p>Δεν φορτώθηκαν οι ενημερώσεις.</p>
        <button type="button" class="retry" onclick={() => void load()}>Δοκίμασε ξανά</button>
      </div>
    {:else if !active.length}
      <div class="state empty" role="status">
        <Icon name="clock" size={28} />
        <p>Δεν υπάρχουν ενεργές ενημερώσεις σήμερα.</p>
      </div>
    {:else}
      {#if yours.length}
        <h3 class="sec">Για τις γραμμές και στάσεις σου</h3>
        {#each yours as a (a.id)}
          {@render card(a, true)}
        {/each}
      {/if}
      {#if rest.length}
        {#if hasFavs && yours.length}<h3 class="sec">Όλες οι ενημερώσεις</h3>{/if}
        {#each rest as a (a.id)}
          {@render card(a, false)}
        {/each}
      {/if}
    {/if}
  </div>
</dialog>

{#snippet card(a: Disruption, mine: boolean)}
  {@const impact = alertImpact(a)}
  {@const when = alertDateText(a, app.serverNow)}
  {@const open = !!expanded[a.id]}
  {@const lines = [...new Set(a.lines.map(native))]}
  {@const href = alertSafeUrl(a.url)}
  <article class="card" class:mine aria-label={alertImpactLabel(impact)}>
    <button type="button" class="toggle" aria-expanded={open} onclick={() => toggle(a.id)}>
      <span class="top">
        <span class="impact {impact}">{alertImpactLabel(impact)}</span>
        {#if when}<span class="when">{when}</span>{/if}
        <span class="chev" aria-hidden="true">›</span>
      </span>
      <span class="title" class:clamp={!open}>{a.title}</span>
      {#if lines.length}
        <span class="lines">
          {#each (open ? lines : lines.slice(0, 5)) as l (l)}
            {@const bd = badge(l)}
            <span class="pill" style:--c={bd.bg} style:--t={bd.fg}>{bd.label}</span>
          {/each}
          {#if !open && lines.length > 5}<span class="more">+{lines.length - 5}</span>{/if}
        </span>
      {/if}
    </button>
    {#if open && href}
      <div class="more-row">
        <a href={href} target="_blank" rel="noopener">Άνοιγμα ανακοίνωσης ›</a>
      </div>
    {/if}
  </article>
{/snippet}

<style>
  .sheet { width: min(560px, calc(100% - 32px)); max-height: calc(100% - 48px); padding: 0; border: 1px solid var(--border);
    border-radius: 16px; background: var(--bg); color: var(--fg); box-shadow: var(--shadow); overscroll-behavior: contain; }
  .sheet::backdrop { background: rgba(0, 0, 0, .4); }
  .body { padding: 16px 20px 20px; }
  header { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
  h2 { flex: 1; margin: 0; font-size: 17px; }
  .close { display: grid; place-items: center; width: 36px; height: 36px; margin: -6px -8px -6px 0; border: 0;
    border-radius: 8px; background: none; color: var(--muted); cursor: pointer; }
  .close:hover { background: var(--control); color: var(--fg); }
  .sec { margin: 12px 4px 8px; color: var(--muted); font-size: 13px; font-weight: 700; }
  .card { margin: 0 0 10px; border: 1px solid var(--border); border-radius: var(--r-lg); background: var(--surface); }
  .card.mine { border: 1.5px solid var(--accent); }
  .toggle { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; width: 100%; padding: 12px 12px 12px 14px;
    border: 0; border-radius: var(--r-lg); background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }
  .top { display: flex; align-items: center; gap: 8px; width: 100%; }
  .impact { flex: none; padding: 3px 8px; border: 1px solid transparent; border-radius: 999px; font-size: 11.5px; font-weight: 700; }
  .impact.strike { background: var(--warn-bg); color: var(--late-text); }
  .impact.stopSkipped, .impact.diversion { background: var(--control); color: var(--late-text); }
  .impact.general { background: var(--control); color: var(--muted); }
  .when { flex: 1; min-width: 0; color: var(--muted); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .chev { flex: none; margin-left: auto; color: var(--muted); font-size: 16px; transition: transform .15s; }
  .toggle[aria-expanded="true"] .chev { transform: rotate(90deg); }
  .title { font-size: 14.5px; font-weight: 650; line-height: 1.3; overflow-wrap: anywhere; }
  .title.clamp { display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .lines { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  .pill { display: inline-flex; align-items: center; justify-content: center; min-width: 34px; height: 24px; padding: 0 7px;
    border-radius: var(--r-xs); background: var(--c); color: var(--t); font-size: 12px; font-weight: 800; font-variant-numeric: tabular-nums; }
  .more { padding: 0 2px; color: var(--muted); font-size: 13px; }
  .more-row { padding: 0 14px 10px; }
  .more-row a { display: inline-flex; align-items: center; min-height: 36px; color: var(--accent); font-size: 13px; font-weight: 600; text-decoration: none; }
  .more-row a:hover { text-decoration: underline; }
  .state { display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 28px 12px; color: var(--muted); text-align: center; }
  .state p { margin: 0; font-size: 14px; }
  .retry { min-height: 40px; padding: 0 16px; border: 1px solid var(--border); border-radius: 20px; background: var(--surface);
    color: var(--fg); font: inherit; font-size: 14px; font-weight: 600; cursor: pointer; }
  .retry:hover { background: var(--control); }
  button:focus-visible, a:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  @media (max-width: 719px) {
    .sheet { width: 100%; max-width: none; height: 100%; max-height: none; margin: 0; border: 0; border-radius: 0; }
    .body { padding: calc(12px + env(safe-area-inset-top)) 16px calc(20px + env(safe-area-inset-bottom)); }
  }
</style>
