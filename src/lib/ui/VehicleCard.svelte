<script lang="ts">
  // The card of a tapped vehicle. A bus: from the line's live data (every stop of its route: the passed ones
  // muted, the ones ahead with their estimated minutes and a bell on each). A train, metro or tram: from /v2
  // (its run's stops ahead, a bell on each: web push when this train nears that stop), asked again every 20 s.
  import { untrack } from "svelte";
  import { isBusId } from "../busNs";
  import { fetchV2Line, fetchV2LineVehicles, fetchV2Run } from "../api";
  import { upcomingStops } from "../eta";
  import { minutesText, passedStops, runText } from "../busRun";
  import { CITYBUS } from "../citybus";
  import { PAGE_CITY } from "../config";
  import { ageLabel, delayText, fmtDelay } from "../format";
  import { busStopCard, routeCard } from "../legacy";
  import { badgeTextColor } from "../lineColors";
  import { stopIndex, toward } from "../stops";
  import { titleCase } from "../nearby";
  import { railHeads, type RailSpec } from "../railAlerts";
  import { freshness, headsignName, timesNote, nextStops, vehicleDir, type LineDetail, type V2Run, type V2Vehicle } from "../v2";
  import type { AppState } from "../state.svelte";
  import Bell from "./Bell.svelte";
  import CardSheet, { whenText } from "./CardSheet.svelte";

  let { app }: { app: AppState } = $props();

  const top = $derived(app.stack.at(-1));
  const card = $derived(top?.kind === "vehicle" ? top : null);
  const isBus = $derived(!!card && isBusId(card.id));
  const isRail = $derived(!!card && !isBus && (card.id.startsWith("stasy:") || card.id.startsWith("proastiakos:")));
  const native = (id: string) => id.slice(id.indexOf(":") + 1);

  // ---- Bus: a city vehicle whose line is still loading is what the city layer knows, until the line's data arrives.
  const bus = $derived.by(() => {
    if (!isBus) return null;
    const c = app.selectedCity;
    const sv = app.selectedVehicle ?? (c && { line: c.line, faded: false, v: { ...c, route_code: "", trip_id: null, trip_label: null, next_stop_id: null } });
    if (!sv) return null;
    const st = app.statics[sv.line];
    const variant = sv.v.variant ? st?.variants[sv.v.variant] : undefined;
    return { line: sv.line, v: sv.v, variant, st };
  });
  // A citybus.gr city sends no path_speeds; its vehicle speed comes from citybus.gr's own time to the next stop.
  const citybus = CITYBUS.some(c => c.slug === PAGE_CITY);
  const ahead = $derived(bus?.st && bus.variant ? upcomingStops(bus.variant, bus.st.stops, bus.v, citybus) : []);
  const passed = $derived(bus?.st && bus.variant && ahead.length ? passedStops(bus.variant, bus.st.stops, ahead[0].i) : []);
  // A citybus.gr vehicle id is a trip slot, not a bus number: the card names the run («Δρομολόγιο 17:20»), not the id.
  const busMeta = $derived.by(() => {
    if (!bus) return "";
    if (!citybus) return delayText(bus.v.delay_s); // the bus number follows, quieter (busNo)
    const run = runText(bus.v);
    return run ? [run, bus.v.delay_s != null ? fmtDelay(bus.v.delay_s) : ""].filter(Boolean).join(" · ") : delayText(bus.v.delay_s);
  });
  const busHead = $derived(bus?.variant?.headsign ? toward(bus.variant.headsign) : "");
  // Names with accents (titleCase), as on the line card: drawn again when the stop index lands.
  const tc = $derived.by(() => { void app.stopIx; return (x: string) => titleCase(x); });
  const busDest = $derived(busHead ? tc(busHead).replace(/\s+/g, " ") : "");
  const busAge = $derived(bus ? app.serverNow / 1000 - bus.v.position_at : 0);
  // An old position (the server got nothing new for 2 min): a time it puts in the past is not «τώρα» but unknown.
  const busStale = $derived(busAge > 120);

  // The stop list is a window of up to 8 rows over the whole route, so the card is no taller than with the
  // stops ahead alone. It opens with the next stop on top and stays there while the bus moves on, until the
  // list is scrolled away from that place (by a finger, the wheel, the keyboard, the scrollbar or the
  // arrows) and again once it is scrolled back there; the two arrows page it and count the stops hidden
  // each way.
  const ROW = 36;
  const rows = $derived(Math.min(8, ahead.length));
  let hidden = $state.raw({ above: 0, below: 0 });
  let follow = true, followKey = "";
  // The scroll place that shows the next stop on top (near the route's end, as far down as the list goes).
  const nextTop = (el: HTMLElement) => Math.min(el.querySelector<HTMLElement>("li.next")?.offsetTop ?? 0, el.scrollHeight - el.clientHeight);
  function scrolled(el: HTMLElement) {
    follow = Math.abs(el.scrollTop - nextTop(el)) < 2;
    const above = Math.round(el.scrollTop / ROW);
    const below = Math.max(0, Math.round((el.scrollHeight - el.scrollTop - el.clientHeight) / ROW));
    const h = untrack(() => hidden);
    if (h.above !== above || h.below !== below) hidden = { above, below };
  }
  function stopList(el: HTMLElement) {
    void passed.length; void ahead.length;   // run again when the bus passes a stop
    if (key !== followKey) { followKey = key; follow = true; }
    if (follow) el.scrollTop = nextTop(el);
    scrolled(el);
  }
  function page(e: MouseEvent, dir: -1 | 1) {
    const el = (e.currentTarget as HTMLElement).closest(".stops")?.querySelector<HTMLElement>(".ahead");
    if (!el) return;
    el.scrollBy({ top: dir * Math.max(ROW, el.clientHeight - ROW), behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }

  // The alert form at one of those stops (AlertForm, loaded on the first bell): the stop's id and its place.
  let alertAt = $state.raw<{ id: string; i: number; from: number | null; name: string; line: string; variant: string; etaAt?: number | null } | null>(null);
  $effect(() => { void card?.id; alertAt = null; });
  async function bellAt(a: { id: string; i: number; name: string; at: number }) {
    const variant = bus?.v.variant;
    if (!bus || !variant || (alertAt?.id === a.id && alertAt.i === a.i)) { alertAt = null; return; }
    const at = { id: a.id, i: a.i, name: a.name, line: bus.line, variant, etaAt: a.at };
    alertAt = { ...at, from: null };
    const ix = await app.loadStops();
    if (alertAt?.id !== a.id || alertAt.i !== a.i) return;
    alertAt = { ...at, from: ix ? stopIndex(ix, a.id) : -1 };
  }
  const alertEtaAt = $derived.by(() => {
    const a = alertAt;
    if (!a) return null;
    const cur = ahead.find(x => x.i === a.i);
    return cur ? cur.at : a.etaAt ?? null;
  });
  const sheetHs = $derived(alertAt ? app.statics[alertAt.line]?.variants[alertAt.variant]?.headsign : undefined);

  // ---- Rail
  type Ahead = { stop: string; at: number; live: boolean; platform: string | null };
  let rail = $state.raw<{ detail: LineDetail | null; vehicle: V2Vehicle | null; ahead: Ahead[]; state: "loading" | "ok" | "gone" | "error" }>(
    { detail: null, vehicle: null, ahead: [], state: "loading" });

  $effect(() => {
    if (!isRail || !card) return;
    const id = card.id, line = card.line;
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    untrack(() => { rail = { detail: null, vehicle: null, ahead: [], state: "loading" }; });
    const load = async () => {
      if (document.visibilityState !== "hidden") {
        const [lr, vr] = await Promise.all([fetchV2Line(line), fetchV2LineVehicles(line)]);
        if (ac.signal.aborted) return;
        const detail = lr.status === 200 && lr.body ? (lr.body as LineDetail) : rail.detail;
        if (vr.status !== 200 || !vr.body) {
          rail = { ...rail, detail, state: rail.state === "ok" ? "ok" : "error" };
        } else {
          const vehicle = ((vr.body as { vehicles?: V2Vehicle[] }).vehicles ?? []).find(x => x.id === id) ?? null;
          let ahead: Ahead[] = [];
          if (vehicle) {
            const rr = await fetchV2Run(vehicle.run ?? id);
            if (ac.signal.aborted) return;
            ahead = rr.status === 200 && rr.body ? nextStops((rr.body as { run: V2Run }).run) : rail.ahead;
          }
          rail = { detail, vehicle, ahead, state: vehicle ? "ok" : "gone" };
        }
      }
      timer = setTimeout(load, 20_000);
    };
    void load();
    return () => { ac.abort(); clearTimeout(timer); };
  });

  const railLabel = $derived(rail.detail?.line.label ?? rail.detail?.line.name ?? (card ? native(card.line) : ""));
  const railHead = $derived(rail.vehicle ? headsignName(rail.vehicle.headsign, rail.detail?.stops) : "");
  const railFresh = $derived(rail.vehicle ? freshness(rail.vehicle, app.serverNow / 1000) : null);
  const note = $derived(timesNote(rail.ahead));

  // The rail alert sheet at one of the stops ahead: this train when it has a run, else its line and direction.
  let railAt = $state.raw<Omit<RailSpec, "min" | "until"> | null>(null);
  $effect(() => { void card?.id; railAt = null; });
  function railBell(stop: string, name: string) {
    const v = rail.vehicle;
    if (!v || !card || railAt?.stop === stop) { railAt = null; return; }
    const pats = rail.detail?.patterns ?? [];
    railAt = { stop, name, line: card.line, label: railLabel, toward: railHead, heads: railHeads(pats, vehicleDir(v, pats), v.headsign), ...(v.run ? { run: v.run } : {}) };
  }

  // The title of the card (the back button and the page title) once the data names it.
  $effect(() => {
    const label = isBus ? card && native(card.line) : isRail ? railLabel : "";
    const head = isBus ? busHead : railHead;
    if (label && head) untrack(() => app.retitle(`${label} → ${head}`));
  });

  const key = $derived(card ? `${card.id}` : "");
</script>

<!-- The line's number opens the line, in this vehicle's direction (as on the app, 74ae4c0). -->
{#snippet label(text: string, bg: string, fg: string, open: () => void)}
  <button type="button" class="pill go" style:--c={bg} style:--t={fg} title="Η γραμμή {text}" aria-label="Η γραμμή {text}" onclick={open}>{text}<span aria-hidden="true">›</span></button>
{/snippet}

{#if card && isBus}
  {@const line = native(card.line)}
  <CardSheet {app} {key} closeOnEscape={!alertAt}>
    {#snippet header()}
      {@render label(line, app.lineColor(line).bg, app.lineColor(line).fg, () => app.push(bus?.v.variant ? routeCard(line, bus.v.variant) : { kind: "line", id: card.line, title: line }, { frame: false }))}
      <h2 class="wrap">{busDest ? `→ ${busDest}` : tc(app.lineInfo.get(line)?.name ?? "")}</h2>
      {#if bus && busAge > 90}<span class="fresh warn">{ageLabel(busAge)}</span>{/if}
    {/snippet}
    {#if bus}
      <p class="meta">{busMeta}</p>
      <details class="vehicle-details"><summary>Λεπτομέρειες οχήματος</summary>
        <p class="meta">{#if !citybus}<span class="no">#{bus.v.id}</span> · {/if}{ageLabel(busAge)} · θέση GPS</p>
      </details>
      {#if ahead.length}
        <div class="stops">
        <div class="bar">
          <p class="note" class:warn={busStale}>{busStale ? `Καμία νέα θέση εδώ και ${Math.round(busAge / 60)}′· τα λεπτά μπορεί να μην ισχύουν` : "λεπτά κατά προσέγγιση"}</p>
          {#if passed.length + ahead.length > rows}
            <button type="button" class="pg" disabled={!hidden.above} title="Προηγούμενες στάσεις" aria-label="Προηγούμενες στάσεις: {hidden.above}"
              onclick={e => page(e, -1)}>▲{#if hidden.above}<span>{hidden.above}</span>{/if}</button>
            <button type="button" class="pg" disabled={!hidden.below} title="Επόμενες στάσεις" aria-label="Επόμενες στάσεις: {hidden.below}"
              onclick={e => page(e, 1)}>▼{#if hidden.below}<span>{hidden.below}</span>{/if}</button>
          {/if}
        </div>
        <ol class="ahead" aria-live="polite" aria-label="Στάσεις της διαδρομής" style:--rows={rows} {@attach stopList}
          onscroll={e => scrolled(e.currentTarget)}>
          {#each passed as a (a.id + "/" + a.i)}
            <li class="passed">
              <span class="t"></span><button type="button" class="name" title="Η στάση {tc(a.name)}" onclick={() => app.push(busStopCard(a.id, a.name), { frame: false })}>{tc(a.name)}</button>
            </li>
          {/each}
          {#each ahead as a, k (a.id + "/" + a.i)}
            <li class:next={k === 0}>
              <span class="t">{busStale && a.at * 1000 <= app.serverNow ? "—" : minutesText(a.at, app.serverNow)}</span><button type="button" class="name" title="Η στάση {tc(a.name)}" onclick={() => app.push(busStopCard(a.id, a.name), { frame: false })}>{tc(a.name)}</button>
              {#if app.cityInfo.alerts}<button type="button" class="bell" class:on={alertAt?.id === a.id && alertAt.i === a.i} aria-expanded={alertAt?.id === a.id && alertAt.i === a.i}
                title="Ειδοποίηση άφιξης σε αυτή τη στάση" aria-label="Ειδοποίηση άφιξης του {line} στη στάση {a.name}"
                onclick={() => bellAt(a)}><Bell /></button>{/if}
            </li>
            {#if alertAt?.id === a.id && alertAt.i === a.i && (alertAt.from == null || alertAt.from < 0)}
              <li class="alert"><p class="muted">{alertAt.from == null ? "Φόρτωση…" : "Αυτή η στάση δεν είναι στα δεδομένα στάσεων."}</p></li>
            {/if}
          {/each}
        </ol>
        </div>
      {:else if !bus.variant}
        <p class="muted">Φόρτωση δρομολογίου…</p>
      {/if}
    {:else if !app.live[line]}
      <!-- The line's data is not in yet (with the city layer off, nothing else knows the vehicle): not gone. -->
      <p class="muted">Φόρτωση…</p>
    {:else}
      <p class="muted">Το όχημα δεν είναι πια στον χάρτη.</p>
    {/if}
  </CardSheet>
{:else if card && isRail}
  <CardSheet {app} {key} closeOnEscape={!railAt}>
    {#snippet header()}
      {@const bg = rail.detail?.line.color ?? "#3b5bdb"}
      {@render label(railLabel, bg, badgeTextColor(bg, rail.detail?.line.text_color), () => app.push({ kind: "line", id: card.line, title: railLabel }, { frame: false }))}
      <h2>{railHead ? `→ ${railHead}` : ""}</h2>
      {#if railFresh}<span class="fresh" class:warn={railFresh.warn}>{railFresh.text}</span>{/if}
    {/snippet}
    {#if rail.state === "loading"}
      <p class="muted">Φόρτωση…</p>
    {:else if rail.state === "error"}
      <p class="muted">Δεν φόρτωσαν τα στοιχεία. Δοκίμασε ξανά.</p>
    {:else if rail.state === "gone"}
      <p class="muted">Το όχημα δεν είναι πια σε δρομολόγιο.</p>
    {:else}
      {#if rail.vehicle && (rail.vehicle.delay_s !== null || rail.vehicle.label)}
        <p class="meta">{[rail.vehicle.delay_s !== null ? fmtDelay(rail.vehicle.delay_s) : "", rail.vehicle.label ? `#${rail.vehicle.label}` : ""].filter(Boolean).join(" · ")}</p>
      {/if}
      {#if rail.ahead.length}
        {#if note}<p class="note">{note}</p>{/if}
        <ol class="ahead" aria-live="polite" aria-label="Επόμενες στάσεις">
          {#each rail.ahead as a, k (a.stop + "/" + k)}
            {@const nm = rail.detail?.stops[a.stop]?.name ?? a.stop}
            <li class:next={k === 0} class:sched={!a.live}>
              <span class="t">{whenText(a.at, app.serverNow)}</span><button type="button" class="name" title="Η στάση {nm}" onclick={() => app.push({ kind: "stop", id: a.stop, title: nm }, { frame: false })}>{nm}</button>
              {#if a.platform}<span class="plat">Αποβ. {a.platform}</span>{/if}
              <button type="button" class="bell" class:on={railAt?.stop === a.stop} aria-expanded={railAt?.stop === a.stop}
                title="Ειδοποίηση άφιξης σε αυτή τη στάση" aria-label="Ειδοποίηση άφιξης του {railLabel} στη στάση {nm}"
                onclick={() => railBell(a.stop, nm)}><Bell /></button>
            </li>
          {/each}
        </ol>
      {/if}
    {/if}
  </CardSheet>
{/if}

{#if alertAt && alertAt.from != null && alertAt.from >= 0}
  {@const a = alertAt}
  {@const from = alertAt.from}
  {#await import("./AlertSheet.svelte") then m}
    <m.default {app} label={a.name} line={a.line} toward={sheetHs ? toward(sheetHs) : undefined} etaAt={alertEtaAt} onclose={() => (alertAt = null)}
      lines={[{ line: a.line, variants: [{ id: a.variant, i: a.i, from }] }]} />
  {/await}
{/if}

{#if railAt}
  {@const a = railAt}
  {@const bg = rail.detail?.line.color ?? "#3b5bdb"}
  {#await import("./AlertSheet.svelte") then m}
    <m.default {app} rail={a} color={{ bg, fg: badgeTextColor(bg, rail.detail?.line.text_color) }}
      label={a.name} line={a.label} toward={a.toward} onclose={() => (railAt = null)} />
  {/await}
{/if}

<style>
  .muted { margin: 4px 0; color: var(--muted); font-size: 12px; }
  /* The bus in one line under the header (its run, how late): readable, as on the app; its number quieter. */
  .meta { margin: 0 0 4px; font-size: 13px; font-weight: 600; color: var(--fg); font-variant-numeric: tabular-nums; }
  .meta .no { font-weight: 400; color: var(--muted); }
  .note { margin: 8px 0 2px; font-size: 11px; color: var(--muted); }
  .note.warn { color: var(--bad-text); }
  .ahead { list-style: none; margin: 0; padding: 0; }
  /* The bus's list: a window of --rows rows over every stop of the route (the rail list has no --rows). */
  .stops .ahead { position: relative; max-height: min(calc(var(--rows) * 36px), 36dvh); overflow-y: auto; overscroll-behavior: contain; }
  /* The bar takes the room the note alone took (the arrows reach 2 px into the line above, at its empty right end), so the card keeps its height. */
  .stops .bar { display: flex; align-items: flex-end; gap: 4px; margin-top: -6px; }
  .stops .bar .note { flex: 1; min-width: 0; margin: 0 0 4px; }
  .pg { flex: none; display: inline-flex; align-items: center; justify-content: center; gap: 3px; min-width: 40px; height: 28px; padding: 0 8px;
    border: 0; border-radius: 8px; background: var(--control); color: var(--fg); font: inherit; font-size: 11px; font-variant-numeric: tabular-nums; cursor: pointer; }
  .pg:hover:not(:disabled) { background: var(--control-hover); }
  .pg:disabled { color: var(--muted); opacity: .45; cursor: default; }
  .ahead li.passed { color: var(--muted); }
  .ahead li { display: flex; align-items: center; gap: 10px; min-height: 36px; font-size: 13px; }
  .ahead li.next .name { font-weight: 700; }
  .ahead li:not(.sched) .t { font-weight: 700; }
  .ahead li.sched { font-style: italic; }
  .ahead .t { flex: none; min-width: 48px; font-variant-numeric: tabular-nums; }
  .ahead .name { flex: 1; min-width: 0; min-height: 36px; padding: 0; border: 0; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ahead .name:hover { text-decoration: underline; }
  .ahead .plat { flex: none; padding: 1px 8px; border-radius: 10px; background: var(--control); font-size: 11px; font-style: normal; font-weight: 400; }
  .ahead li.alert { display: block; margin: 2px 0 6px; padding: 8px 10px; border-radius: 10px; background: var(--control); font-weight: 400; }
  .bell { flex: none; display: grid; place-items: center; width: 36px; height: 36px; border: 0; border-radius: 8px; background: none;
    color: var(--muted); cursor: pointer; }
  .bell:hover, .bell.on { background: var(--control); color: var(--accent); }
  /* The number is a button: its chevron says it opens; 32 px tall at least, for a finger. */
  .go { display: inline-flex; align-items: center; gap: 2px; min-height: 32px; border: 0; font: inherit; font-weight: 700; cursor: pointer; }
  .go span { opacity: .8; font-weight: 400; }
  .go:hover { filter: brightness(1.08); }
</style>
