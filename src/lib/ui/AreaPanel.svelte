<script lang="ts">
  // «Στάσεις και οχήματα στην περιοχή»: the stops and live vehicles inside the current map view, as a
  // keyboard and screen-reader friendly list beside the map. Each row opens the same card as a tap on the map.
  import { onMount, tick } from "svelte";
  import type { AppState } from "../state.svelte";
  import type { View } from "../tiles";
  import { AREA_MAX, areaStops, areaVehicles, nearestStopName, stableTop, type AreaBus, type AreaStop, type AreaVehicle } from "../area";
  import { ageLabel, isStalePos } from "../format";
  import { distText, nearKindLabel, rowNote, titleCase } from "../nearby";
  import { toward } from "../stops";
  import { towardsOfId } from "../towards";
  import CardSheet from "./CardSheet.svelte";
  import Icon from "./Icon.svelte";
  import LineChip from "./LineChip.svelte";
  import Toward from "./Toward.svelte";

  let { app }: { app: AppState } = $props();
  let h2: HTMLHeadingElement | undefined = $state();
  let body: HTMLDivElement | undefined = $state();

  const view = $derived(app.mapView);
  const stops = $derived(view && app.stopIx ? areaStops(view, app.stopIx, app.metro, app.suburban, AREA_MAX) : []);

  // Picked lines' live vehicles first, then the city layer: a vehicle of both appears once, the picked copy.
  const buses = $derived.by((): AreaBus[] => {
    const out: AreaBus[] = [];
    for (const line of app.selected) {
      const live = app.live[line];
      if (!live) continue;
      const st = app.statics[line];
      for (const v of live.vehicles) {
        const head = v.variant ? st?.variants[v.variant]?.headsign : undefined;
        out.push({ line, id: v.id, lat: v.lat, lon: v.lon, position_at: v.position_at, delay_s: v.delay_s, to: head ? toward(head) : "" });
      }
    }
    if (app.cityOn) {
      for (const v of app.city?.vehicles ?? []) {
        const st = app.statics[v.line];
        const head = v.variant ? st?.variants[v.variant]?.headsign : undefined;
        out.push({ line: v.line, id: v.id, lat: v.lat, lon: v.lon, position_at: v.position_at, delay_s: v.delay_s, to: head ? toward(head) : "" });
      }
    }
    return out;
  });
  const trains = $derived(app.trainsOn ? app.suburbanTrains : []);
  const nowS = $derived(app.serverTick / 1000);

  // A row that moves in the DOM loses the focus: while the view is the same object the previous order is
  // kept (new rows appended), and a new view starts the order again.
  let lastView: View | null = null;
  let kept: AreaVehicle[] = [];
  const vehicles = $derived.by((): AreaVehicle[] => {
    const vw = view;
    const next = vw ? areaVehicles(vw, { buses, trains, nowS, only: app.only }) : [];
    if (vw !== lastView) {
      lastView = vw;
      kept = next.slice(0, AREA_MAX);
      return kept;
    }
    kept = stableTop(kept.map(r => r.key), next, AREA_MAX);
    return kept;
  });

  function stopMeta(r: AreaStop): string {
    const lines = r.lines.slice(0, 6).join(" · ") + (r.lines.length > 6 ? " …" : "");
    return [nearKindLabel(r.kind), distText(r.m), lines].filter(Boolean).join(" · ");
  }
  function nearOf(v: AreaVehicle): string {
    const name = app.stopIx ? nearestStopName(app.stopIx, v.lat, v.lon) : null;
    return name ? ` · κοντά στη στάση ${titleCase(name)}` : "";
  }
  function openRow(r: AreaStop | AreaVehicle) {
    app.areaRow = r.key;
    app.focusCard = true;
    if (r.key.startsWith("t:")) {
      const v = r as AreaVehicle;
      app.open(app.cardOfTrain({ kind: "suburban", id: v.id }), { frame: false });
    }
    else app.open(r.card, { frame: false });
  }
  function close() {
    app.areaOpen = false;
    void tick().then(() => document.querySelector<HTMLButtonElement>(".area-skip")?.focus());
  }

  onMount(() => {
    void app.loadStops();
    app.loadMetro();
    app.loadSuburban();
    // No map (no WebGL, or still loading): a view around the city centre, so the list works without one.
    if (!app.mapView) {
      const [lon, lat] = app.cityInfo.center;
      app.setCityView({ north: lat + .009, south: lat - .009, east: lon + .011, west: lon - .011 }, 14);
    }
    void tick().then(() => {
      const key = app.areaRow;
      let target: HTMLElement | null = null;
      if (key && body) {
        target = [...body.querySelectorAll<HTMLElement>("[data-key]")].find(el => el.dataset.key === key) ?? null;
      }
      (target ?? h2)?.focus();
      app.areaRow = null;
    });
  });
</script>

<CardSheet {app} key="area" bar label="Στάσεις και οχήματα στην περιοχή" onclose={close}>
  {#snippet header()}
    <h2 class="wrap" tabindex="-1" bind:this={h2}>Στάσεις και οχήματα στην περιοχή</h2>
  {/snippet}
  <div class="area" bind:this={body}>
    <p class="lead">Τα πιο κοντινά στο κέντρο του χάρτη.</p>

    <h3 id="area-stops">Στάσεις</h3>
    {#if !app.stopIx}
      <p class="empty" role="status">Φορτώνω τις στάσεις…</p>
    {:else if !stops.length}
      <p class="empty" role="status">Καμία στάση σε αυτό το σημείο του χάρτη.</p>
    {:else}
      <ul aria-labelledby="area-stops">
        {#each stops as r (r.key)}
          <li>
            <button type="button" class="row has-ico" data-key={r.key} onclick={() => openRow(r)}>
              <span class="ico"><Icon name={r.kind === "bus" ? "stop" : r.kind} size={18} /></span>
              <span class="txt">
                <span class="name">{titleCase(r.name)}{#if r.kind === "bus"}<Toward dir={towardsOfId(app.stopIx, r.card.id)} sep />{/if}</span>
                <small>{stopMeta(r)}</small>
              </span>
            </button>
          </li>
        {/each}
      </ul>
    {/if}

    <h3 id="area-vehicles">Οχήματα τώρα</h3>
    {#if !vehicles.length}
      <p class="empty" role="status">Κανένα όχημα σε αυτό το σημείο του χάρτη τώρα.</p>
    {:else}
      <ul aria-labelledby="area-vehicles">
        {#each vehicles as r (r.key)}
          {@const note = isStalePos(r.age_s)
            ? { text: `Θέση πριν ${ageLabel(r.age_s)}`, tone: "muted" as const }
            : rowNote({ live: true, delay_s: r.delay_s })}
          <li>
            <button type="button" class="row" class:has-ico={r.kind === "suburban"} data-key={r.key} onclick={() => openRow(r)}>
              {#if r.kind === "suburban"}
                <span class="ico"><Icon name="suburban" size={18} /></span>
              {:else}
                {@const c = app.lineColor(r.line)}
                <LineChip label={r.line} bg={c.bg} fg={c.fg} />
              {/if}
              <span class="txt">
                <span class="name">{#if r.kind === "suburban"}{r.to ? `Προαστιακός προς ${titleCase(r.to)}` : "Προαστιακός"}{:else}{app.lineInfo.get(r.line)?.name ?? r.line}{/if}</span>
                <small><span class={note.tone}>{note.text}</span>{nearOf(r)}</small>
              </span>
            </button>
          </li>
        {/each}
      </ul>
    {/if}

    <button type="button" class="other" onclick={() => (app.finder = "places")}>Άλλη περιοχή</button>
  </div>
</CardSheet>

<style>
  .area { display: flex; flex-direction: column; min-width: 0; }
  .lead { margin: 0 0 2px; color: var(--muted); font-size: var(--fs-meta); }
  h3 { margin: 12px 0 2px; color: var(--muted); font-size: var(--fs-body); font-weight: 600; }
  ul { list-style: none; margin: 0; padding: 0; }
  li + li { border-top: 1px solid var(--border); }
  .row { display: flex; align-items: center; gap: 10px; width: 100%; min-height: 52px; padding: 6px 0; border: 0;
    background: none; color: inherit; font: inherit; font-size: var(--fs-meta); text-align: left; cursor: pointer; }
  .row:hover { background: var(--control); }
  .ico { flex: none; display: inline-grid; place-items: center; color: var(--muted); }
  .txt { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
  .name { display: block; font-size: var(--fs-body); font-weight: 600; line-height: 1.3; overflow-wrap: anywhere; }
  .txt small { color: var(--muted); font-size: var(--fs-meta); font-weight: 500; line-height: 1.3; overflow-wrap: anywhere; }
  .txt small span { font-weight: 600; }
  .ok { color: var(--ok-text); }
  .late { color: var(--late-text); }
  .muted { color: var(--muted); }
  .empty { margin: 4px 0; color: var(--muted); font-size: var(--fs-meta); }
  .other { width: 100%; min-height: 44px; margin-top: 8px; padding: 0; border: 0; border-top: 1px solid var(--border);
    background: none; color: var(--accent); font: inherit; font-size: var(--fs-meta); font-weight: 600; text-align: left; cursor: pointer; }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  @container app (max-width: 16rem) {
    .row { flex-wrap: wrap; padding-block: 10px; }
    .txt { flex-basis: 100%; }
    .row.has-ico { flex-wrap: nowrap; }
    .row.has-ico .txt { flex-basis: 0; }
    .row.has-ico .ico { min-width: 0; }
  }
</style>
