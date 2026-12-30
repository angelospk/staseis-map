<script lang="ts">
  // The card of a metro, tram or suburban stop, from /v2: the next arrivals per line and direction,
  // asked again every 20 s while it is open (cached 15 s). A tap on a row opens its train, else its line;
  // its bell opens the alert sheet for that line and direction (web push, bot/bot.ts).
  import { untrack } from "svelte";
  import { fetchV2Line, fetchV2Stop } from "../api";
  import { clock } from "../format";
  import { badgeTextColor } from "../lineColors";
  import { railHeads, type RailSpec } from "../railAlerts";
  import { dirOf, headsignName, stopRows, timesNote, type LineDetail, type StopRow, type V2Arrival, type V2Line, type V2Pattern, type V2Stop } from "../v2";
  import type { AppState } from "../state.svelte";
  import Bell from "./Bell.svelte";
  import CardSheet, { whenText } from "./CardSheet.svelte";
  import Icon from "./Icon.svelte";
  import { firstEta, landedOn } from "../etaPing";
  import { walkUrl } from "../maps";
  import { cachedMetroExits, loadMetroExits, type MetroExits } from "../metroExits";
  import { stopEnglishName } from "../translit";

  let { app }: { app: AppState } = $props();

  const top = $derived(app.stack.at(-1));
  const card = $derived(top?.kind === "stop" && (top.id.startsWith("stasy:") || top.id.startsWith("proastiakos:")) ? top : null);

  type Board = { stop: V2Stop; lines: V2Line[]; arrivals: V2Arrival[] };
  let board = $state.raw<Board | null>(null);
  let details = $state.raw<Record<string, LineDetail>>({});
  let failed = $state(false);

  $effect(() => {
    if (!card) return;
    const id = card.id;
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    untrack(() => { board = null; details = {}; failed = false; });
    const load = async () => {
      if (document.visibilityState !== "hidden") {
        const r = await fetchV2Stop(id);
        if (ac.signal.aborted) return;
        if (r.status === 200 && r.body) {
          const b = r.body as Board;
          board = { stop: b.stop, lines: b.lines ?? [], arrivals: b.arrivals ?? [] };
          failed = false;
          const want = [...new Set([...board.lines.map(l => l.id), ...board.arrivals.map(a => a.line)])].filter(l => !details[l]);
          const got = await Promise.all(want.map(async l => [l, await fetchV2Line(l)] as const));
          if (ac.signal.aborted) return;
          const add: Record<string, LineDetail> = {};
          for (const [l, lr] of got) if (lr.status === 200 && lr.body) add[l] = lr.body as LineDetail;
          if (Object.keys(add).length) details = { ...details, ...add };
        } else if (!board) failed = true;
      }
      timer = setTimeout(load, 20_000);
    };
    void load();
    return () => { ac.abort(); clearTimeout(timer); };
  });

  const MODES: Record<string, string> = { metro: "Μετρό", tram: "Τραμ", suburban: "Προαστιακός" };
  const modeText = $derived([...new Set(board?.stop.modes ?? [])].map(m => MODES[m] ?? m).join(" · "));
  const enName = $derived.by(() => {
    const stop = board?.stop, raw = stop?.name_en?.trim();
    if (!stop || !raw) return "";
    return stopEnglishName(stop.name, raw) === raw ? raw : "";
  });
  const patterns = $derived(Object.fromEntries(Object.entries(details).map(([l, d]) => [l, d.patterns])) as Record<string, V2Pattern[]>);
  const stops = $derived(Object.assign({}, ...Object.values(details).map(d => d.stops)) as Record<string, V2Stop>);
  const rows = $derived(board ? stopRows(board.arrivals, app.serverTick / 1000, patterns, stops) : []);
  const note = $derived(timesNote(rows.flatMap(r => r.times)));
  // The first arrival time on screen (etaPing.ts).
  $effect(() => { if (card && rows.length) firstEta(landedOn(card.id) ? "link" : "card"); });
  const lineOf = (id: string) => board?.lines.find(l => l.id === id) ?? details[id]?.line;

  $effect(() => { if (board) untrack(() => app.retitle(board!.stop.name)); });

  // «Πώς πάω εκεί» / «Ταξίδι από εδώ»: stations start and end trips just like bus stops do.
  function plan(end: "to" | "from") {
    const stop = board?.stop;
    if (!stop) return;
    const p = {
      label: stop.name, pts: [[stop.lat, stop.lon] as [number, number]],
      lines: board!.lines.map(l => l.label ?? l.name), kind: "metro" as const,
    };
    app.closeCards();
    if (end === "to") app.tripTo = p; else app.tripFrom = p;
  }

  // The station's exits (OSM, offline): loaded once, showed for a metro station only (not a tram or suburban stop).
  let exits = $state.raw<MetroExits | null>(cachedMetroExits());
  let allExits = $state(false);
  $effect(() => {
    if (!card) return;
    let live = true;
    if (!exits) void loadMetroExits().then(() => { if (live) exits = cachedMetroExits(); });
    return () => { live = false; };
  });
  $effect(() => { void card?.id; allExits = false; });
  const stationExits = $derived(
    board && exits && board.stop.modes.includes("metro")
      ? exits.namedExitsOf(board.stop.name, [board.stop.lat, board.stop.lon])
      : [],
  );
  const shownExits = $derived(allExits || stationExits.length <= 4 ? stationExits : stationExits.slice(0, 4));

  // The alert sheet for one row: its line, and every headsign of its direction (the bot matches those).
  let alertFor = $state.raw<{ rail: Omit<RailSpec, "min" | "until">; color: { bg: string; fg: string } } | null>(null);
  $effect(() => { void card?.id; alertFor = null; });
  const labelOf = (id: string) => { const ln = lineOf(id); return ln?.label ?? ln?.name ?? id.slice(id.indexOf(":") + 1); };
  function bell(r: StopRow) {
    if (!board) return;
    const pats = patterns[r.line] ?? [];
    const raw = board.arrivals.find(a => a.line === r.line &&
      (r.dir != null ? dirOf(pats, a.headsign) === r.dir : headsignName(a.headsign, stops) === r.headsign))?.headsign ?? r.headsign;
    const ln = lineOf(r.line);
    const bg = ln?.color ?? "#3b5bdb";
    alertFor = {
      rail: { stop: board.stop.id, name: board.stop.name, line: r.line, label: labelOf(r.line), toward: r.headsign, heads: railHeads(pats, r.dir, raw) },
      color: { bg, fg: badgeTextColor(bg, ln?.text_color) },
    };
  }
</script>

{#if card}
  {@const st = board?.stop}
  <CardSheet {app} key={card.id} closeOnEscape={!alertFor} starred={!!st && app.isFavStop(st.id)} starLabel={st && app.isFavStop(st.id) ? "Αφαίρεση από τις αγαπημένες" : "Προσθήκη στις αγαπημένες"}
    onstar={st ? () => app.toggleFavStop({ id: st.id, name: st.name, lat: st.lat, lon: st.lon }) : undefined}>
    {#snippet header()}
      <div class="ht">
        <h2 class="stopname">{board?.stop.name ?? card.title ?? ""}</h2>
        {#if enName}<p class="enname">{enName}</p>{/if}
      </div>
      {#if modeText}<span class="fresh">{modeText}</span>{/if}
    {/snippet}
    {#if st && app.cityInfo.plan}
      <div class="acts">
        <button type="button" onclick={() => plan("to")}><Icon name="route" size={16} />Πώς πάω εκεί</button>
        <button type="button" onclick={() => plan("from")}><Icon name="area" size={16} />Ταξίδι από εδώ</button>
      </div>
    {/if}
    {#if app.railAlert && app.railAlert.stop === card.id}
      {@const a = app.railAlert}
      <p class="armed"><Bell /> Ειδοποίηση: {a.label} προς {a.toward}, {a.min}′ πριν, έως {clock(a.until).slice(0, 5)}.
        <button type="button" class="link" onclick={() => app.setRailAlert(null)}>Ακύρωση</button></p>
    {/if}
    {#if failed}
      <p class="muted">Δεν φόρτωσε η στάση. Δοκίμασε ξανά.</p>
    {:else if !board}
      <p class="muted">Φόρτωση…</p>
    {:else if !rows.length}
      <p class="muted">Καμία άφιξη τώρα.</p>
    {:else}
      {#if note}<p class="note">{note}</p>{/if}
      <ul class="rows" aria-live="polite" aria-label="Αφίξεις">
        {#each rows as r (r.line + "|" + (r.dir ?? r.headsign))}
          {@const ln = lineOf(r.line)}
          {@const bg = ln?.color ?? "#3b5bdb"}
          {@const plat = r.times.find(t => t.platform)?.platform}
          <li><button type="button" class="go"
            onclick={() => app.push(r.vehicle ? { kind: "vehicle", id: r.vehicle, line: r.line } : { kind: "line", id: r.line, dir: r.dir ?? undefined })}>
            <span class="pill" style:--c={bg} style:--t={badgeTextColor(bg, ln?.text_color)}>{ln?.label ?? ln?.name ?? r.line.slice(r.line.indexOf(":") + 1)}</span>
            <span class="head">→ {r.headsign}</span>
            {#if plat}<span class="plat">Αποβ. {plat}</span>{/if}
            <span class="times">
              {#each r.times as t, k (k)}<span class:first={k === 0} class:live={t.live} class:sched={!t.live}>{whenText(t.at, app.serverTick)}</span>{/each}
            </span>
          </button><button type="button" class="bell" class:on={alertFor?.rail.line === r.line && alertFor.rail.toward === r.headsign}
            title="Ειδοποίηση άφιξης" aria-label="Ειδοποίηση άφιξης του {labelOf(r.line)} προς {r.headsign}" onclick={() => bell(r)}><Bell /></button></li>
        {/each}
      </ul>
    {/if}
    {#if board?.lines.length}
      <div class="lines" role="group" aria-label="Οι γραμμές του σταθμού">
        {#each board.lines as l (l.id)}
          {@const bg = l.color ?? "#3b5bdb"}
          <button type="button" class="pill" style:--c={bg} style:--t={badgeTextColor(bg, l.text_color)} aria-label="Γραμμή {l.label ?? l.name}"
            onclick={() => app.push({ kind: "line", id: l.id, title: l.label ?? l.name })}>{l.label ?? l.name}</button>
        {/each}
      </div>
    {/if}
    {#if stationExits.length}
      <section class="exits" aria-labelledby="station-exits-h">
        <div class="exits-head">
          <h3 id="station-exits-h">Έξοδοι σταθμού</h3>
          {#if stationExits.length > 4}
            <button type="button" class="link more" aria-expanded={allExits} onclick={() => (allExits = !allExits)}>{allExits ? "Λιγότερες" : `Όλες (${stationExits.length})`}</button>
          {/if}
        </div>
        <ul aria-label="Έξοδοι σταθμού">
          {#each shownExits as e (e.name)}
            <li>
              <Icon name="exit" size={16} />
              <span class="exit-name">{e.name}</span>
              {#if e.wheelchair}<span class="lift" role="img" aria-label="Ανελκυστήρας" title="Ανελκυστήρας"><Icon name="lift" size={16} /></span>{/if}
              <a class="walk" href={walkUrl([e.lat, e.lon])} target="_blank" rel="noopener" title="Οδηγίες με τα πόδια στο Google Maps"
                aria-label="Οδηγίες με τα πόδια στο Google Maps για {e.name}"><Icon name="walk" size={16} /></a>
            </li>
          {/each}
        </ul>
        <p class="credit">Έξοδοι: <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors (ODbL)</a></p>
      </section>
    {/if}
  </CardSheet>
  {#if alertFor}
    {@const a = alertFor}
    {#await import("./AlertSheet.svelte") then m}
      <m.default {app} rail={a.rail} color={a.color} label={a.rail.name} line={a.rail.label} toward={a.rail.toward} onclose={() => (alertFor = null)} />
    {/await}
  {/if}
{/if}

<style>
  .muted { margin: 4px 0; color: var(--muted); font-size: 12px; }
  .acts { display: flex; gap: 8px; min-height: 36px; margin: 0 0 6px; }
  .acts button { flex: 1; min-width: 0; display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 38px;
    padding: 0 10px; border: 0; border-radius: 10px; background: var(--control); color: var(--fg); font: inherit; font-size: 13px;
    font-weight: 600; cursor: pointer; white-space: nowrap; }
  .acts button:hover { background: var(--control-hover); }
  .note { margin: 4px 0 2px; font-size: 11px; color: var(--muted); }
  .ht { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .stopname { flex: none; width: 100%; color: var(--fg); font-size: 15px; font-weight: 700; }
  .enname { margin: 1px 0 0; color: var(--muted); font-size: 12px; font-weight: 400; line-height: 1.2;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .rows { list-style: none; margin: 0; padding: 0; }
  .rows li { display: flex; align-items: center; gap: 2px; }
  .rows .go { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; width: 100%; min-height: 44px; padding: 0 4px; margin: 0 0 0 -4px; border: 0;
    border-radius: 8px; background: none; color: inherit; font: inherit; font-size: 13px; text-align: left; cursor: pointer; }
  .rows .go:hover { background: var(--control); }
  .bell { flex: none; display: grid; place-items: center; width: 44px; height: 44px; border: 0; border-radius: 8px; background: none;
    color: var(--muted); cursor: pointer; }
  .bell:hover, .bell.on { background: var(--control); color: var(--accent); }
  .armed { margin: 0 0 6px; font-size: 12px; }
  .link { border: 0; padding: 0; background: none; color: var(--accent); font: inherit; text-decoration: underline; cursor: pointer; }
  .pill { flex: none; padding: 2px 8px; border-radius: 10px; background: var(--c); color: var(--t); font-weight: 700; }
  .head { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .lines { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
  .lines .pill { min-height: 36px; min-width: 44px; border: 0; font: inherit; font-weight: 700; cursor: pointer; }
  .plat { flex: none; padding: 1px 8px; border-radius: 10px; background: var(--control); font-size: 11px; }
  .times { flex: none; display: flex; gap: 8px; font-variant-numeric: tabular-nums; color: var(--muted); }
  .times .first { color: var(--fg); }
  .times .live { color: var(--fg); font-weight: 700; }
  .times .sched { font-style: italic; }
  .exits { margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--border); }
  .exits-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .exits h3 { margin: 0; color: var(--muted); font-size: 13px; font-weight: 700; }
  .exits .more { min-height: 36px; padding: 0 6px; margin-right: -6px; font-size: 12.5px; font-weight: 600; }
  .exits ul { list-style: none; margin: 2px 0 0; padding: 0; }
  .exits li { display: flex; align-items: center; gap: 8px; min-height: 40px; color: var(--fg); font-size: 13px; }
  .exits li > :global(.icon) { color: var(--muted); }
  .exit-name { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .lift { flex: none; display: grid; place-items: center; width: 28px; height: 28px; color: var(--muted); }
  .walk { flex: none; display: grid; place-items: center; width: 36px; height: 36px; margin-right: -6px; border-radius: 8px; color: var(--muted); }
  .walk:hover { background: var(--control); color: var(--fg); }
  .credit { margin: 4px 0 0; color: var(--muted); font-size: 11px; }
  .credit a { color: inherit; }
</style>
