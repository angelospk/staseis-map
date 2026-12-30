<script lang="ts">
  // The favourites panel (★ in the top bar, B6): the favourite stops first, in the order they were added, each with
  // the user's lines there and what else passes; then the favourite lines.
  // Shown while no card is open (a card pushed from here covers it). Bus boards from /v1 as in StopCard, other modes from /v2, asked again every 30 s
  // while it is open, at most 8 requests at a time.
  import { untrack } from "svelte";
  import { boardPending, fetchStop, fetchV2LineVehicles, fetchV2Stop } from "../api";
  import { favBusRows, lineSummary, type FavStop } from "../favs";
  import { forLine } from "../disruptions";
  import { BUS_NS, isBusId } from "../busNs";
  import { busVehicleCard } from "../legacy";
  import { badgeTextColor } from "../lineColors";
  import { stopRows, type StopRow, type V2Arrival, type V2Line, type V2Stop, type V2Vehicle } from "../v2";
  import type { AppState } from "../state.svelte";
  import { loadAccents } from "../nearby";
  import CardSheet, { whenText } from "./CardSheet.svelte";
  import Icon from "./Icon.svelte";
  import Toward from "./Toward.svelte";
  import { towardsOfId } from "../towards";
  import { boardFallback, type StopBoard } from "../stops";
  import { firstEta } from "../etaPing";
  import { routineFavStop, routineFreshLive, routineLive, routineSubtitle } from "../routines";
  import EveningCard from "./EveningCard.svelte";
  import SmartHomeCard from "./SmartHomeCard.svelte";

  let { app }: { app: AppState } = $props();
  // The stop index, for which way each starred bus stop goes (Toward).
  $effect(() => { if (app.favs.stops.some(s => isBusId(s.id))) void app.loadStops(); });
  // The accents of stop names (titleCase) come in their own chunk: the routines are drawn again when it lands.
  let accents = $state(false);
  void loadAccents().then(() => { accents = true; });

  const POLL_MS = 30_000, PARALLEL = 8, OTHERS = 3;
  const open = $derived(app.favsOpen && app.stack.length === 0);
  const native = (id: string) => id.slice(id.indexOf(":") + 1);

  type Board = { stop: Pick<V2Stop, "lines">; lines: (Pick<V2Line, "id"> & Partial<V2Line>)[]; arrivals: V2Arrival[]; bus?: StopBoard };
  let boards = $state.raw<Record<string, Board>>({});
  let vehicles = $state.raw<Record<string, V2Vehicle[]>>({});

  const stopKey = $derived(app.favs.stops.map(s => s.id).join("|"));
  const lineKey = $derived(app.favs.lines.map(l => l.id).join("|"));

  // Failed requests, by "s:<stop id>" / "l:<line id>": with no data yet the row says so; with old data it says that.
  let failed = $state.raw<Record<string, boolean>>({});
  const setFailed = (k: string, f: boolean) => { if (!!failed[k] !== f) failed = { ...failed, [k]: f }; };

  $effect(() => {
    if (!open) return;
    void stopKey; void lineKey;   // a change restarts the polling
    const stops = untrack(() => app.favs.stops.map(s => s.id)), lines = untrack(() => app.favs.lines.map(l => l.id));
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let busy = false;
    const load = async () => {
      if (busy) return;
      clearTimeout(timer);
      if (document.visibilityState !== "hidden") {
        busy = true;
        const nextBoards: Record<string, Board> = {};
        const nextVehicles: Record<string, V2Vehicle[]> = {};
        const nextFailed: Record<string, boolean> = {};
        let next = 0;
        const batchJobs: (() => Promise<void>)[] = [
          ...stops.map(id => async () => {
            if (isBusId(id)) {
              const r = await fetchStop(native(id));
              if (ac.signal.aborted) return;
              const b = r.body as StopBoard | null;
              const ok = r.status === 200 && !!b?.stop && Array.isArray(b.arrivals) && Array.isArray(b.lines);
              if (ok) nextBoards[id] = { stop: { lines: b.lines.map(l => `${BUS_NS}:${l}`) },
                lines: b.lines.map(l => ({ id: `${BUS_NS}:${l}`, label: l })), arrivals: [], bus: b };
              nextFailed["s:" + id] = !ok;
              return;
            }
            const r = await fetchV2Stop(id);
            if (ac.signal.aborted) return;
            const b = r.body as (Partial<Board> & { stop?: V2Stop }) | null;
            if (r.status === 200 && b?.stop) nextBoards[id] = { stop: b.stop, lines: b.lines ?? [], arrivals: b.arrivals ?? [] };
            nextFailed["s:" + id] = !(r.status === 200 && b?.stop);
          }),
          ...lines.map(id => async () => {
            const r = await fetchV2LineVehicles(id);
            if (ac.signal.aborted) return;
            const ok = r.status === 200 && !!r.body;
            if (ok) nextVehicles[id] = (r.body as { vehicles?: V2Vehicle[] }).vehicles ?? [];
            nextFailed["l:" + id] = !ok;
          }),
        ];
        const worker = async () => { while (next < batchJobs.length && !ac.signal.aborted && document.visibilityState !== "hidden") await batchJobs[next++](); };
        await Promise.all(Array.from({ length: Math.min(PARALLEL, batchJobs.length) }, worker));
        busy = false;
        if (!ac.signal.aborted) {
          if (Object.keys(nextBoards).length) boards = { ...boards, ...nextBoards };
          if (Object.keys(nextVehicles).length) vehicles = { ...vehicles, ...nextVehicles };
          for (const [k, v] of Object.entries(nextFailed)) setFailed(k, v);
        }
      }
      if (!ac.signal.aborted) timer = setTimeout(load, POLL_MS);
    };
    void load();
    window.addEventListener("online", load);
    return () => { ac.abort(); clearTimeout(timer); window.removeEventListener("online", load); };
  });

  const favLines = $derived(new Set(app.favs.lines.map(l => l.id)));
  // Every line any board knows, for the badge colours of the other modes.
  const known = $derived(new Map(Object.values(boards).flatMap(b => b.lines.map(l => [l.id, l] as const))));

  function badge(id: string) {
    if (isBusId(id)) { const c = app.lineColor(native(id)); return { label: native(id), bg: c.bg, fg: c.fg }; }
    const l = known.get(id);
    const bg = l?.color ?? "#6b7280";
    return { label: l?.label ?? l?.name ?? native(id), bg, fg: badgeTextColor(bg, l?.text_color) };
  }
  const label = (id: string) => app.favs.lines.find(l => l.id === id)?.label ?? native(id);

  const rowsByStop = $derived.by(() => {
    const nowS = app.serverTick / 1000;
    const m: Record<string, StopRow[]> = {};
    for (const s of app.favs.stops) {
      const b = boards[s.id];
      m[s.id] = b?.bus ? favBusRows(b.bus, app.serverTick, BUS_NS) : b ? stopRows(b.arrivals, nowS) : [];
    }
    return m;
  });
  const rowsOf = (s: FavStop): StopRow[] => rowsByStop[s.id] ?? [];
  const timetableOnly = $derived(app.cityInfo.service === "timetable");
  // Whether the board's next shown arrival is fresh live: the exact departure stopRows() displays (not a
  // hidden schedule or expired row), with its fix age (the app's hasFreshLive).
  function nextFresh(b: Board | undefined, nowS: number): boolean {
    if (!b) return false;
    if (b.bus) {
      const a = b.bus.arrivals.filter(x => x.source !== "schedule" && x.at >= nowS - 60).sort((x, y) => x.at - y.at)[0];
      return !!a && routineFreshLive(a.position_at, nowS, timetableOnly);
    }
    const a = b.arrivals.filter(x => x.at >= nowS - 60).sort((x, y) => x.at - y.at)[0];
    // V2 arrivals carry no GPS fix timestamp: without a real age the badge stays conservative (Πρόγραμμα).
    return !!a && a.source === "live" && routineFreshLive(null, nowS, timetableOnly);
  }

  // Pinned Home and Work routines (routines.ts, app favs_screen.dart): the nearest favourite stop within 350 m
  // with its next departure, a saved address, or a prompt to set one.
  const routines = $derived.by(() => (["home", "work"] as const).map(place => {
    void accents;
    const saved = app.savedPlaces.find(s => s.kind === place) ?? null;
    const favStop = routineFavStop(app.favs.stops, saved?.place.pts[0] ?? null);
    const first = favStop ? rowsOf(favStop)[0] ?? null : null;
    const hasFreshLive = !!first && nextFresh(favStop ? boards[favStop.id] : undefined, app.serverTick / 1000);
    return {
      place, title: place === "home" ? "Σπίτι" : "Δουλειά", saved, favStop, first,
      subtitle: routineSubtitle({ stopName: favStop?.name, line: first ? badge(first.line).label : undefined, headsign: first?.headsign, savedPlace: saved }),
      live: routineLive(favStop, hasFreshLive, timetableOnly),
      set: !!favStop || !!saved,
    };
  }));

  function openRoutine(r: (typeof routines)[number]) {
    if (r.favStop) { app.push({ kind: "stop", id: r.favStop.id, title: r.favStop.name }, { frame: true }); return; }
    if (r.saved && app.cityInfo.plan) {
      app.favsOpen = false;
      app.nearOpen = false;
      app.tripTo = { ...r.saved.place, label: r.title, pts: r.saved.place.pts.map(p => [p[0], p[1]] as [number, number]), lines: [] };
      return;
    }
    if (r.saved) { app.openPlace(r.saved.place); return; }
    app.finder = r.place === "home" ? "saveHome" : "saveWork";
  }

  // The first arrival time on screen (etaPing.ts): a row under a starred stop.
  $effect(() => { if (open && app.favs.stops.some(s => (rowsByStop[s.id]?.length ?? 0) > 0)) firstEta("fav"); });

  function openRow(r: StopRow) {
    if (r.vehicle && isBusId(r.line)) app.push(busVehicleCard(native(r.line), native(r.vehicle)), { frame: true });
    else if (r.vehicle) app.push({ kind: "vehicle", id: r.vehicle, line: r.line }, { frame: true });
    else app.push({ kind: "line", id: r.line, dir: r.dir ?? undefined }, { frame: true });
  }
</script>

{#if open}
  <CardSheet {app} key="favs" bar onclose={() => (app.favsOpen = false)}>
    {#snippet header()}
      <h2 class="title">Αγαπημένα</h2>
    {/snippet}
    <h3 class="sub">Ρουτίνες</h3>
    {#each routines as r (r.place)}
      <button type="button" class="routine" data-place={r.place} onclick={() => openRoutine(r)}>
        <span class="ribox" class:set={r.set}><Icon name={r.place === "home" ? "home" : "work"} size={19} /></span>
        <span class="rtxt"><span class="rtitle">{r.title}</span><span class="rsub">{r.subtitle}</span></span>
        {#if r.set}
          <span class="rright">
            {#if r.first}
              <b class="etachip" class:live={r.first.times[0].live}>{#if r.first.times[0].live}<span class="sr">ζωντανά: </span>{/if}{whenText(r.first.times[0].at, app.serverTick)}</b>
            {/if}
            <span class="conf" class:live={r.live}>{r.live ? "Live" : "Πρόγραμμα"}</span>
          </span>
        {:else}<span class="chev" aria-hidden="true">›</span>{/if}
      </button>
    {/each}
    <!-- Smart card slot: evening «Τελευταία για σπίτι» (web#108); the generic home card (#107) goes beside it. -->
    <EveningCard {app} />
    <SmartHomeCard {app} />
    {#if !app.favs.stops.length && !app.favs.lines.length}
      <p class="muted">Πάτα <Icon name="star" size={13} label="το αστέρι" /> σε μια στάση ή γραμμή για να μπει εδώ.</p>
    {/if}

    {#if app.favs.stops.length}
      <h3 class="sub">Στάσεις</h3>
      {#each app.favs.stops as s (s.id)}
        {@const rows = rowsOf(s)}
        {@const mine = rows.filter(r => favLines.has(r.line))}
        {@const others = rows.filter(r => !favLines.has(r.line)).slice(0, OTHERS)}
        {@const bus = boards[s.id]?.bus}
        {@const coverageKnown = !failed["s:" + s.id] && !boardPending(bus)}
        {@const fallback = bus ? boardFallback(bus, app.cityInfo.gtfsHost === "citybus.gr", app.serverTick) : []}
        {@const quiet = (boards[s.id]?.lines ?? []).filter(l => favLines.has(l.id) && !rows.some(r => r.line === l.id) && !fallback.some(f => `${BUS_NS}:${f.line}` === l.id))}
        <section class="stop" aria-label="Στάση {s.name}">
          <div class="shead">
            <button type="button" class="name" onclick={() => app.push({ kind: "stop", id: s.id, title: s.name }, { frame: true })}>{s.name}<Toward dir={towardsOfId(app.stopIx, s.id)} sep /></button>
            <button type="button" class="unstar" title="Αφαίρεση από τα αγαπημένα" aria-label="Αφαίρεση της στάσης {s.name} από τα αγαπημένα"
              onclick={() => app.toggleFavStop(s)}><Icon name="star-filled" size={20} /></button>
          </div>
          {#if !boards[s.id]}
            {#if failed["s:" + s.id]}<p class="muted">Δεν φόρτωσε. Δοκιμάζω ξανά.</p>{:else}<div role="status" aria-label="Φόρτωση"><div class="skel"><i></i><span><i></i><i></i></span><i></i></div></div>{/if}
          {:else}
            {#if failed["s:" + s.id]}<p class="muted">παλιά δεδομένα</p>{/if}
            {#each mine as r (r.line + "|" + (r.dir ?? r.headsign))}
              {@const bd = badge(r.line)}
              <button type="button" class="row" onclick={() => openRow(r)}>
                <span class="pill" style:--c={bd.bg} style:--t={bd.fg}>{bd.label}</span>
                <span class="head">→ {r.headsign}</span>
                <span class="when"><b class="etachip" class:live={r.times[0].live}>{#if r.times[0].live}<span class="sr">ζωντανά: </span>{/if}{whenText(r.times[0].at, app.serverTick)}</b>{#if r.times[1]}<small>μετά {whenText(r.times[1].at, app.serverTick)}</small>{/if}</span>
              </button>
            {/each}
            {#each others as r (r.line + "|" + (r.dir ?? r.headsign))}
              {@const bd = badge(r.line)}
              <button type="button" class="row other" onclick={() => openRow(r)}>
                <span class="pill" style:--c={bd.bg} style:--t={bd.fg}>{bd.label}</span>
                <span class="head">→ {r.headsign} {whenText(r.times[0].at, app.serverTick)}</span>
              </button>
            {/each}
            {#each fallback as f}
              <button type="button" class="row other" onclick={() => app.push({ kind: "line", id: `${BUS_NS}:${f.line}` }, { frame: true })}>
                <span class="head">{f.line} → {f.headsign}<br />{f.text}</span>
              </button>
            {/each}
            {#if !rows.length && !fallback.length}<p class="muted">{coverageKnown ? "Καμία άφιξη τώρα." : "Δεν υπάρχουν στοιχεία αφίξεων."}</p>{/if}
            {#if quiet.length}<p class="muted">{coverageKnown ? "Χωρίς λεωφορείο κοντά τώρα" : "Γραμμές της στάσης"}: {quiet.map(l => l.label ?? l.name ?? native(l.id)).join(", ")}</p>{/if}
            <button type="button" class="all" onclick={() => app.push({ kind: "stop", id: s.id, title: s.name, ...(isBusId(s.id) ? { ref: "all" } : {}) }, { frame: true })}>Όλες οι γραμμές εδώ ({boards[s.id].stop.lines.length}) ›</button>
          {/if}
        </section>
      {/each}
    {/if}

    {#if app.favs.lines.length}
      <h3 class="sub">Γραμμές</h3>
      {#each app.favs.lines as l (l.id)}
        {@const bd = badge(l.id)}
        {@const vs = vehicles[l.id]}
        <button type="button" class="row" onclick={() => app.push({ kind: "line", id: l.id, title: label(l.id) }, { frame: true })}>
          <span class="pill" style:--c={bd.bg} style:--t={bd.fg}>{label(l.id)}</span>
          {#if forLine(app.disruptions, l.id, app.serverMinute).length}<span class="warn" role="img" aria-label="Ανακοίνωση για τη γραμμή"
            title="Ανακοίνωση για τη γραμμή: δες την κάρτα της"><Icon name="warn" size={14} /></span>{/if}
          <span class="head muted">{vs ? lineSummary(vs) + (failed["l:" + l.id] ? " · παλιά δεδομένα" : "") : failed["l:" + l.id] ? "Δεν φόρτωσε. Δοκιμάζω ξανά." : "Φόρτωση…"}</span>
          <span aria-hidden="true" class="chev">›</span>
        </button>
      {/each}
    {/if}
  </CardSheet>
{/if}

<style>
  .sr { position: absolute; width: 1px; height: 1px; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .title { color: var(--fg); font-size: var(--fs-title); font-weight: 800; letter-spacing: -0.01em; }
  .muted { margin: 4px 0; color: var(--muted); font-size: 12px; }
  .sub { margin: 10px 0 6px; font-size: var(--fs-eyebrow); font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); }
  /* A stop is a card, as in «Κοντά σου» and the app (docs/design-unify-2026-11.md). */
  .stop { margin: 0 0 10px; padding: 6px 14px 4px; border: 1px solid var(--border); border-radius: var(--r-lg); background: var(--surface); }
  .shead { display: flex; align-items: center; gap: 8px; }
  .name { flex: 1; min-width: 0; min-height: 36px; padding: 0; border: 0; background: none; color: var(--fg); font: inherit; font-size: var(--fs-title);
    font-weight: 700; letter-spacing: -0.01em; text-align: left; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .name:hover { text-decoration: underline; text-underline-offset: 3px; }
  .unstar { flex: none; width: 36px; height: 36px; border: 0; border-radius: 8px; background: none; color: var(--star); font-size: 18px; cursor: pointer; }
  .unstar:hover { background: var(--control); }
  .row { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 40px; padding: 0 4px; margin: 0 -4px; border: 0; border-radius: 8px;
    background: none; color: inherit; font: inherit; font-size: 14px; text-align: left; cursor: pointer; }
  .row:hover { background: var(--control); }
  .row.other { min-height: 32px; color: var(--muted); font-size: 12px; }
  /* The compact line badge: min 34 × 24, radius 6. */
  .pill { flex: none; display: inline-flex; align-items: center; justify-content: center; min-width: 38px; height: 24px; padding: 0 7px;
    border-radius: var(--r-xs); background: var(--c); color: var(--t); font-size: 13px; font-weight: 800; font-variant-numeric: tabular-nums; }
  .head { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .head.muted { margin: 0; }
  .when { flex: none; display: flex; align-items: baseline; gap: 6px; font-variant-numeric: tabular-nums; }
  /* The compact ETA chip: a timetable time on surface-2, a live one on the board plate (dark, amber digits). */
  .etachip { display: inline-flex; align-items: center; height: 24px; padding: 0 9px; border-radius: 999px; background: var(--control);
    color: var(--muted); font-size: 14px; font-weight: 800; }
  .etachip.live { background: var(--board); color: var(--board-digit); box-shadow: 0 0 0 1px var(--board-edge); }
  .when small { color: var(--muted); font-size: 11px; white-space: nowrap; }
  .chev { flex: none; color: var(--muted); }
  .warn { flex: none; display: inline-flex; color: var(--bad-text); }
  /* «Ρουτίνες»: one row per saved place at the top of Αγαπημένα (app favs_screen.dart). */
  .routine { display: flex; align-items: center; gap: 10px; width: 100%; min-height: 56px; margin: 0 0 8px; padding: 8px 12px 8px 10px;
    border: 1px solid var(--border); border-radius: var(--r-lg); background: var(--surface); color: inherit; font: inherit; text-align: left; cursor: pointer; }
  .routine:hover { background: var(--control); }
  .ribox { flex: none; display: grid; place-items: center; width: 36px; height: 36px; border-radius: var(--r-md); background: var(--control); color: var(--muted); }
  .ribox.set { background: var(--accent-soft); color: var(--accent); }
  .rtxt { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .rtitle { font-size: 14.5px; font-weight: 700; }
  .rsub { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); font-size: 12.5px; }
  .rright { flex: none; display: flex; flex-direction: column; align-items: flex-end; gap: 3px; }
  .conf { display: inline-flex; align-items: center; height: 18px; padding: 0 6px; border: 1px solid var(--border); border-radius: var(--r-xs);
    background: var(--surface); color: var(--muted); font-size: 10.5px; font-weight: 700; }
  .conf.live { border-color: var(--board-edge); background: var(--board); color: var(--board-digit); }
  @media (pointer: coarse) { .routine { min-height: 60px; } }
  .all { display: block; width: 100%; min-height: 36px; padding: 0; border: 0; background: none; color: var(--accent); font: inherit; font-size: 13px;
    font-weight: 600; cursor: pointer; }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  @media (pointer: coarse) { .name, .unstar { min-height: 44px; } .row { min-height: 44px; } .all { min-height: 44px; } }
</style>
