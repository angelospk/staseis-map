<script lang="ts">
  import { untrack } from "svelte";
  import { MediaQuery } from "svelte/reactivity";
  import { bottomSheet, type Place } from "../sheetDrag";
  import { boardPending, fetchLineStatic, fetchStop, peekStop, stopDelay, type CachedStopResult } from "../api";
  import { alertLinesAt, arrivalGroups, arrivalNote, boardLines, boardState, BOARD_LABEL, etaView, isAged, headTo, lineTowardAt, linesAt, linesToWarm, mineFirst, timeText, toward, twins, boardFallback, signCode, type ArrivalGroup, type ArrivalTime, type StopBoard } from "../stops";
  import Bell from "./Bell.svelte";
  import type { AppState } from "../state.svelte";
  import type { FetchResult } from "../poller";
  import Back from "./Back.svelte";
  import Toward from "./Toward.svelte";
  import { towardsOf } from "../towards";
  import Icon from "./Icon.svelte";
  import DisruptionRows from "./DisruptionRows.svelte";
  import { forStop } from "../disruptions";
  import { busId } from "../busNs";
  import { busStopCard, legacyOf } from "../legacy";
  import { reportedStops } from "../stopfix";
  import StopFixBar from "./StopFixBar.svelte";
  import { stopSource } from "../service";
  import { titleCase } from "../nearby";
  import { repText } from "../tglink";
  import { leaveCountdownText } from "../leave";
  import { firstEta, landedOn } from "../etaPing";
  import { hhmmss, stopPlace } from "../lineStop";
  import LineChip from "./LineChip.svelte";
  import Loading from "./Loading.svelte";
  import Eta from "./Eta.svelte";
  import SheetHandle from "./SheetHandle.svelte";
  import { cardFocus } from "./cardFocus";
  // On a phone the card is a bottom sheet with three places (its header, half the screen, all of it): sheetDrag.ts.
  const narrowSheet = new MediaQuery("(max-width: 719px)");
  let sheetPlace = $state<Place>("half");

  // The tapped bus stop, laid out as the phone app's: the user's lines first («Οι γραμμές μου | Όλες»), each
  // line and headsign with its next bus in big minutes, where it is and whether it runs late, the next ones,
  // and a bell (the alert sheet for that line and direction); the other lines short below («Περνούν επίσης»)
  // and the ones with no bus near. Arrivals: backend, from GPS; asked again every 20 s while open and the tab
  // visible (cached 15 s). The stop of the same name across the street is a tap away.
  let { app }: { app: AppState } = $props();
  let board = $state.raw<StopBoard | null>(null);

  const ix = $derived(app.stopIx);
  const i = $derived(app.busStop);
  const stop = $derived(ix && i != null ? ix.s[i] : undefined);
  // Until the stop index (trips.json, slow on a phone) loads, the card shows from the board alone.
  const top = $derived(app.stack.at(-1));
  const early = $derived.by(() => {
    const l = !ix && top ? legacyOf(top) : null;
    return l?.kind === "bus-stop" ? l.code : null;
  });
  const id = $derived(stop ? stop[3] : early);
  const name = $derived(titleCase(stop?.[0] ?? board?.stop.name ?? top?.title ?? "Στάση"));
  const lines = $derived(ix && i != null ? linesAt(ix, i) : board ? boardLines(board) : []);
  // The star: the stop's /v2 id is <bus namespace>:<GTFS id>; an index from before the ids has none.
  const favId = $derived(id ? busId(id) : null);
  const starred = $derived(!!favId && app.isFavStop(favId));
  // The OASA notices about the stop or its lines (/v2 ids: oasa:<GTFS stop id>, oasa:<line> in Athens).
  const lineIds = $derived(lines.map(l => busId(l.line)));
  const disruptions = $derived(favId ? forStop(app.disruptions, favId, lineIds, app.serverMinute) : []);
  const dir = $derived(ix && i != null ? towardsOf(ix, i) : null);   // which way the buses leave
  const across = $derived(ix && i != null ? twins(ix, i)[0] : undefined);
  // The code on the stop sign, bottom right, so a rider can find the stop (rev 21).
  const code = $derived(signCode(board?.stop.code, id, app.cityId === "athens"));

  // «Λάθος θέση;»: the card gives way to a short bar while the user drags a pin (StopFixBar, MapView).
  // sent: this device already reported this stop (one report per device per stop).
  const fixing = $derived(!!id && app.stopFix?.id === id);
  let sent = $state(false);
  $effect(() => {
    const sid = id;
    sent = !!sid && reportedStops().includes(sid);
    untrack(() => { if (app.stopFix && app.stopFix.id !== sid) { app.stopFix = null; app.stopFixAt = null; } });
  });
  const at = $derived<[number, number] | null>(stop ? [stop[1], stop[2]] : board ? [board.stop.lat, board.stop.lon] : null);
  function startFix() {
    if (!id || !at) return;
    app.stopFix = { id, name, from: at };
    app.stopFixAt = at;
  }
  const endFix = () => { app.stopFix = null; app.stopFixAt = null; };

  // «Οι γραμμές μου»: the stop's lines among the favourites and the lines on the map.
  let all = $state(false);
  const mine = $derived(lines.map(l => l.line).filter(l => app.favorites.includes(l) || app.selected.includes(l)));
  const showAll = $derived(all || !mine.length || mine.length === lines.length);

  // The alert sheet (AlertSheet, loaded on the first bell) for one line, in the tapped row's direction.
  // From the header: every line of the stop (one with no bus near too), the user's lines ticked.
  let alertFor = $state.raw<{ line?: string; headsign?: string; toward?: string; lines: ReturnType<typeof alertLinesAt>; ticked?: string[]; etaAt?: number | null } | null>(null);
  // «Όλες οι γραμμές εδώ» of the favourites panel opens the stop with all its lines (ref "all").
  $effect(() => { void i; alertFor = null; const t = untrack(() => app.stack.at(-1)); all = t?.kind === "stop" && t.ref === "all"; });
  const alertLines = $derived(app.cityInfo.alerts && ix && i != null ? alertLinesAt(ix, i) : []);   // the bot watches only some cities
  function bell(g: { line: string; headsign: string; variant?: string; times?: ArrivalTime[] }) {
    const l = alertLines.find(x => x.line === g.line);
    if (!l) return;
    const same = l.variants.filter(v => v.id === g.variant);
    const first = board?.arrivals.filter(x => x.line === g.line && x.headsign === g.headsign)
      .sort((x, y) => x.at - y.at)[0];
    const etaAt = first?.at ?? (g.times?.[0] ? app.serverNow / 1000 + (g.times[0].here ? 0 : g.times[0].min * 60) : null);
    alertFor = { line: g.line, headsign: g.headsign, toward: dest(g).to, lines: [{ line: g.line, variants: same.length ? same : l.variants }], etaAt };
  }
  // The opened sheet's arrival time: the refreshed board's next same-direction bus while it is fresh, else the first one.
  const alertEtaAt = $derived.by(() => {
    const a = alertFor;
    if (!a?.line) return null;
    const cur = board?.arrivals
      .filter(x => x.line === a.line && x.headsign === a.headsign && x.at >= app.serverNow / 1000 - 60)
      .sort((x, y) => x.at - y.at)[0];
    return cur ? cur.at : a.etaAt ?? null;
  });
  const REFRESH_MS = 20_000, QUICK_RETRY_MS = 2_000;
  let failed = $state(false);
  let fromCache = $state(false);
  let updated = $state<number | null>(null);   // server time of the last board that loaded: «τελ. ενημέρωση: 23:08:40»
  let now = $state(Date.now());   // set from app.serverMs() when a stop opens
  const citybus = $derived(app.cityInfo.gtfsHost === "citybus.gr");
  const groups = $derived(board ? arrivalGroups(board.arrivals, now, !citybus) : []);   // citybus.gr: no GPS time
  const offline = $derived(!app.browserOnline);
  const old = $derived(offline || fromCache || failed);   // the board is not the latest: no live time on it
  const coverageKnown = $derived(!!board && !old && !boardPending(board));
  const hhmm = (ms: number) => new Intl.DateTimeFormat("el-GR", { timeZone: "Europe/Athens", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(ms));
  const split = $derived(mineFirst(groups, mine));
  const shown = $derived(showAll ? groups : split.mine);
  const also = $derived(showAll ? [] : split.also.slice(0, 4));

  // The lines shown with no bus on its way: upcoming scheduled runs for every city, then the usual
  // headway/time (backend rev 18, map#24), grey, never mixed with the live rows; the rest as chips.
  const fallback = $derived(board ? boardFallback(board, citybus, now)
    .filter(u => showAll || mine.includes(u.line)) : []);
  // The first arrival time on screen (etaPing.ts): a live row, or a timetable time where the city has only those.
  $effect(() => {
    const times = shown.length + also.length || (citybus && fallback.length);
    if (times && top) firstEta(landedOn(top.id) ? "link" : "card");
  });
  const fresh = $derived(boardState({ offline, failed, loading: !!board?.warming || (!!board?.refreshing && !groups.length), first: groups.map(g => g.times[0]),
    cached: fromCache, tripless: citybus, scheduled: !!board?.arrivals.some(a => a.source === "schedule" && a.at * 1000 >= now) }));
  const quiet = $derived(lines.filter(l => (showAll || mine.includes(l.line)) && !groups.some(g => g.line === l.line) && !fallback.some(u => u.line === l.line)));
  const big = (t: ArrivalTime) => (t.here ? "τώρα" : timeText(t));
  // Where a row's bus runs to: its variant's end from the map data (trips*.json d.h); on a loop, after the turn,
  // back to the start (headTo). A row with no variant: the end of the line's variants here, else the headsign.
  const dest = (g: { line: string; headsign: string; variant?: string }) =>
    (ix && i != null && g.variant ? headTo(ix, g.line, g.variant, i, g.headsign)
      : { to: (ix && i != null ? lineTowardAt(ix, g.line, i) : null) ?? toward(g.headsign), back: false });
  const destOf = (g: { line: string; headsign: string; variant?: string }) => { const d = dest(g); return { ...d, to: titleCase(d.to) }; };
  // «Πώς πάω εκεί» / «Ταξίδι από εδώ»: the trip planner with this stop as its end or its start.
  function plan(end: "to" | "from") {
    if (!ix || i == null) return;
    const p = stopPlace(ix, i, name);
    app.closeCards();
    if (end === "to") app.tripTo = p; else app.tripFrom = p;
  }
  const variantsOf = (line: string) => lines.find(l => l.line === line)?.variants ?? [];

  const boardOf = (r: CachedStopResult | FetchResult | undefined) => {
    const b = r?.body as StopBoard | null | undefined;
    return r?.status === 200 && b && typeof b.stop === "object" && b.stop && Array.isArray(b.arrivals) ? b : null;
  };
  const boardTime = (b: StopBoard, r: CachedStopResult | undefined, fallbackMs: number) =>
    b.updated_at > 0 ? b.updated_at * 1000 : (r?.at ?? fallbackMs);

  $effect(() => {
    const sid = id;
    board = null;
    updated = null;
    fromCache = false;
    failed = !sid;   // an index from before the ids: no live arrivals
    if (!sid) return;
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let busy = false, misses = 0, soon = 0;
    now = app.serverMs();
    const peeked = peekStop(sid);
    const pb = boardOf(peeked);
    board = pb;
    if (pb && peeked?.cached) {
      fromCache = true;
      updated = boardTime(pb, peeked, now);
    }
    const load = async () => {
      if (busy) return;
      clearTimeout(timer);
      let quick = false, again = REFRESH_MS;
      if (document.visibilityState !== "hidden") {
        busy = true;
        const r = await fetchStop(sid);
        busy = false;
        if (ac.signal.aborted) return;
        now = app.serverMs();
        const b = boardOf(r);
        if (b) {
          board = b;
          fromCache = !!r.cached;
          updated = r.cached ? boardTime(b, r, now) : now;
          // Loaded once per page (api.ts): a tapped bus then shows its stops ahead with no wait.
          for (const l of linesToWarm(b.arrivals)) void fetchLineStatic(l).catch(() => {});
        }
        // Nothing shown yet and the first try lost on the network (a weak phone network): once more in 2 s, still «Φόρτωση».
        const okLive = !!b && !r.cached;
        misses = okLive ? 0 : misses + 1;
        quick = !board && misses === 1 && r?.status === 0;   // a 429 or 5xx keeps the long wait
        failed = !okLive && !quick;
        const d = stopDelay(boardPending(b), soon);
        soon = d.quick;
        again = d.ms;
      }
      timer = setTimeout(load, quick ? QUICK_RETRY_MS : again);
    };
    const shown = () => { if (document.visibilityState === "visible") load(); };
    load();
    const tick = setInterval(() => (now = app.serverMs()), 10_000);
    document.addEventListener("visibilitychange", shown);
    window.addEventListener("online", shown);
    return () => { ac.abort(); clearTimeout(timer); clearInterval(tick); document.removeEventListener("visibilitychange", shown); window.removeEventListener("online", shown); };
  });
</script>

<svelte:window onkeydown={e => {
  if (e.key !== "Escape") return;
  if (fixing) endFix();
  else if ((stop || early) && !alertFor) { if (app.stack.length > 1) app.back(); else app.closeCards(); }
}} />

{#snippet check()}
  <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true" class="tick"><path d="M2 6.5l2.5 2.5L10 3.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>
{/snippet}
{#snippet chip(line: string)}
  {@const c = app.lineColor(line)}
  <LineChip label={line} bg={c.bg} fg={c.fg} />
{/snippet}

{#if fixing}
  <StopFixBar {app} ondone={() => (sent = !!id && reportedStops().includes(id))} />
{:else if stop || early}
  <section class="card" class:peek={narrowSheet.current && sheetPlace === "peek"} aria-label="Στάση {name}"
    use:bottomSheet={{ handle: "header", on: narrowSheet.current, key: id ?? name, onplace: p => (sheetPlace = p) }}
    use:cardFocus={app}>
    <SheetHandle expanded={!(narrowSheet.current && sheetPlace === "peek")}
      label={narrowSheet.current && sheetPlace !== "full" ? "Ανάπτυξη στάσης" : "Σύμπτυξη στάσης"} />
    <header>
      <Back {app} />
      <div class="t">
        <h2>{name}</h2>
        {#if (dir && (dir.towards.length || dir.bearing != null)) || across}
          <div class="dirline">
            {#if dir && (dir.towards.length || dir.bearing != null)}<p class="dir"><Toward {dir} /></p>{/if}
            {#if across}<p class="sub"><button type="button" class="across"
              onclick={() => { const s = ix?.s[across.i]; if (s?.[3]) app.push(busStopCard(s[3], s[0]), { frame: false }); }}>Αντίθετη κατεύθυνση · {across.m} μ</button></p>{/if}
          </div>
        {/if}
      </div>
      {#if alertLines.length}
        <button type="button" class="bell" class:on={!!alertFor && !alertFor.line} title="Ειδοποίηση άφιξης σε αυτή τη στάση"
          aria-label="Ειδοποίηση άφιξης στη στάση {name}"
          onclick={() => (alertFor = { lines: alertLines, ticked: mine.length ? mine : undefined })}><Bell /></button>
      {/if}
      {#if favId && (stop || board)}
        <button type="button" class="starbtn" class:starred aria-pressed={starred} title={starred ? "Αφαίρεση από τις αγαπημένες" : "Προσθήκη στις αγαπημένες"}
          aria-label={starred ? "Αφαίρεση από τις αγαπημένες" : "Προσθήκη στις αγαπημένες"}
          onclick={() => app.toggleFavStop({ id: favId, name, lat: stop?.[1] ?? board!.stop.lat, lon: stop?.[2] ?? board!.stop.lon })}><Icon name={starred ? "star-filled" : "star"} size={20} /></button>
      {/if}
      <button type="button" class="close" aria-label="Κλείσιμο" onclick={() => app.closeCards()}><Icon name="close" size={18} /></button>
    </header>
    {#if ix && i != null && app.cityInfo.plan}
      <div class="acts">
        <button type="button" onclick={() => plan("to")}><Icon name="route" size={16} />Πώς πάω εκεί</button>
        <button type="button" onclick={() => plan("from")}><Icon name="area" size={16} />Ταξίδι από εδώ</button>
      </div>
    {/if}
    <DisruptionRows alerts={disruptions} lines={lineIds} />
    {#if app.alert}
      {@const a = app.alert}
      <p class="on"><Bell /> Ειδοποίηση: {a.lines.map(l => l.line).join(", ")}{#if a.kind === "leave"}, {app.alertLeave ? leaveCountdownText(app.alertLeave) : "Φύγε εγκαίρως"} για τη στάση {a.label}{:else}, {a.n === 1 ? "στην προηγούμενη στάση" : `${a.n} στάσεις πριν`} από {a.label}{/if}{a.rep ? ` (${repText(a.rep)})` : ""}.
        <button type="button" class="link" onclick={() => app.setAlert(null)}>Ακύρωση</button></p>
    {/if}
    {#if mine.length && mine.length < lines.length}
      <div class="seg" role="group" aria-label="Ποιες γραμμές">
        <button type="button" aria-pressed={!all} onclick={() => (all = false)}>{#if !all}{@render check()}{/if}Οι γραμμές μου · {mine.length}</button>
        <button type="button" aria-pressed={all} onclick={() => (all = true)}>{#if all}{@render check()}{/if}Όλες · {lines.length}</button>
      </div>
    {/if}
    {#if board}
      <!-- Only the label is a live region: the time changes every 20″. -->
      <p class="fresh {fresh}"><b role="status">{BOARD_LABEL[fresh]}</b>{#if updated}<span>{" · "}{old ? `στοιχεία από ${hhmm(updated)}` : hhmmss(updated)}</span>{/if}</p>
      <!-- The live region stays mounted: the list and its empty state both speak when they change. -->
      <div aria-live="polite">
      {#if shown.length}
        <ul class="arr" aria-label="Επόμενα λεωφορεία">
          {#each shown as g (g.line + g.headsign)}
            {@const t = g.times[0]}
            {@const note = arrivalNote(t, citybus, old)}
            <!-- «αργεί 17′ · 11 στάσεις πριν»: how it runs comes first and alone has the colour, so a narrow card never cuts it. -->
            {@const parts = note.text.split(" · ")}
            {@const d = destOf(g)}
            <!-- The server's range is already wider for an older fix: it keeps the plate, as in the app. -->
            {@const tier = old || (isAged(t) && t.low == null) ? "estimate" : t.est && !citybus ? "scheduled" : "live"}
            {@const eta = etaView(t, tier === "estimate", app.cityId === "athens")}
            <li><button type="button" class="row" class:wide={eta.low != null || eta.text.startsWith("~")} onclick={() => app.openLineAt(g.line, g.variant ? [g.variant] : variantsOf(g.line), t.vehicle)}>
              {@render chip(g.line)}
              <span class="mid"><span class="to" title={g.headsign}>→ {d.to}{#if d.back}{" "}<span class="back">(επιστροφή)</span>{/if}</span><small><span class={note.tone}>{parts.at(-1)}</span>{#if parts.length > 1}{" · "}{parts[0]}{/if}</small></span>
              <span class="when"><Eta text={t.here ? big(t) : eta.text} {tier} low={eta.low} high={eta.high} xl />{#if g.times.length > 1}<small>μετά {g.times.slice(1).map(timeText).join(", ")}</small>{/if}</span>
            </button>{#if alertLines.some(l => l.line === g.line)}<button type="button" class="bell" class:on={alertFor?.line === g.line}
              title="Ειδοποίηση για το {g.line}" aria-label="Ειδοποίηση άφιξης για το {g.line} στη στάση {name}" onclick={() => bell(g)}><Bell /></button>{/if}</li>
          {/each}
        </ul>
      {:else if board.warming}
        <!-- After a backend restart a line has no poll yet: its buses may still come (staseis-rt#130). -->
        <Loading label="Φόρτωση αφίξεων" />
      {:else if !coverageKnown}
        <p class="empty">Δεν υπάρχουν στοιχεία αφίξεων.</p>
      {:else}
        <p class="empty">{showAll ? "Κανένα λεωφορείο καθ’ οδόν τώρα." : "Κανένα λεωφορείο των γραμμών σου καθ’ οδόν τώρα."}</p>
      {/if}
      </div>
      {#if !showAll}
        <h3>Περνούν επίσης · {lines.length - mine.length} {lines.length - mine.length === 1 ? "γραμμή" : "γραμμές"}</h3>
        <ul class="also">
          {#each also as g (g.line + g.headsign)}
            {@const t = g.times[0]}
            {@const d = destOf(g)}
            <li><button type="button" class="row" onclick={() => app.openLineAt(g.line, g.variant ? [g.variant] : variantsOf(g.line), t.vehicle)}>
              {@render chip(g.line)}
              <span class="to" title={g.headsign}>→ {d.to}{#if d.back}{" (επιστροφή)"}{/if}{#if t.away}{` · ${t.away} στάσεις`}{/if}</span>
              <b class="w">{t.here ? big(t) : etaView(t, old || isAged(t), false).text}</b>
            </button></li>
          {/each}
          <li><button type="button" class="row all" onclick={() => (all = true)}>Όλες οι γραμμές της στάσης ({lines.length}) ›</button></li>
        </ul>
      {/if}
      {#if fallback.length}
        <ul class="usual" aria-label={coverageKnown ? "Χωρίς λεωφορείο κοντά τώρα" : "Πρόγραμμα"}>
          {#each fallback as u (u.line + u.headsign)}
            {@const d = destOf(u)}
            <li>
              <button type="button" class="row" onclick={() => app.openLineAt(u.line, u.variant ? [u.variant] : variantsOf(u.line))}>
                {@render chip(u.line)}
                <span class="mid"><span class="to" title={u.headsign}>→ {d.to}{#if d.back}{" (επιστροφή)"}{/if}</span><small>{u.text}</small></span>
              </button>
              {#if alertLines.some(l => l.line === u.line)}<button type="button" class="bell" class:on={alertFor?.line === u.line}
                title="Ειδοποίηση για το {u.line}" aria-label="Ειδοποίηση άφιξης για το {u.line} στη στάση {name}" onclick={() => bell(u)}><Bell /></button>{/if}
            </li>
          {/each}
        </ul>
      {/if}
      {#if quiet.length}
        {@const label = coverageKnown ? "Χωρίς λεωφορείο κοντά τώρα" : "Γραμμές της στάσης"}
        <div class="quiet" role="group" aria-label={label}>
          <h3>{label}</h3>
          {#each quiet as l (l.line)}
            {@const c = app.lineColor(l.line)}
            {@const to = ix && i != null ? lineTowardAt(ix, l.line, i) : null}
            <button type="button" class="q"
              onclick={() => app.openLineAt(l.line, l.variants)}><LineChip label={l.line} bg={c.bg} fg={c.fg} />{#if to}<span class="qto"><span aria-hidden="true">→</span> {titleCase(to)}</span>{/if}</button>
          {/each}
        </div>
      {/if}
      {#if citybus}<p class="src">{stopSource(app.cityInfo.gtfsHost, app.cityInfo.service)}</p>{/if}
    {:else if failed}
      <p>{id && offline ? "Χωρίς σύνδεση. Οι αφίξεις θα φορτώσουν μόλις συνδεθείς." : id ? "Δεν φόρτωσαν οι αφίξεις. Ξαναδοκιμάζω σε 20″." : "Οι αφίξεις δεν είναι διαθέσιμες."}
        <button type="button" class="link" onclick={() => location.reload()}>Ξαναδοκίμασε</button></p>
    {:else}
      <Loading label="Φόρτωση αφίξεων" />
    {/if}
    {#if (id && at) || code}
      <div class="foot">
        {#if id && at}<p class="fix">{#if sent}Έστειλες τη θέση αυτής της στάσης. Ευχαριστούμε!{:else}<button type="button" class="fixbtn" onclick={startFix}><Icon name="pin" size={15} />Λάθος θέση;</button>{/if}</p>{/if}
        {#if code}<p class="code">Κωδ. στάσης <b>{code}</b></p>{/if}
      </div>
    {/if}
  </section>
  {#if alertFor}
    {@const a = alertFor}
    {#await import("./AlertSheet.svelte") then m}
      <m.default {app} lines={a.lines} label={name} line={a.line} toward={a.toward} ticked={a.ticked} etaAt={alertEtaAt} onclose={() => (alertFor = null)} />
    {/await}
  {/if}
{/if}

<style>
  .card { position: absolute; z-index: 6; left: 12px; bottom: 28px; width: clamp(360px, 22.5rem, 40vw); padding: 12px 16px;
    background: var(--panel); border: 1px solid var(--border); border-radius: var(--r-lg); box-shadow: var(--shadow);
    backdrop-filter: blur(8px); max-height: calc(100dvh - 140px); overflow-y: auto; overscroll-behavior: contain; box-sizing: border-box; }
  .card:focus { outline: none; }
  header { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 8px; margin-bottom: 10px; }
  .t { flex: 1; min-width: 0; }
  /* The stop title and its actions share one compact header row. */
  header:has(> :global(.back)) > :global(.back) { margin-right: auto; }
  h2 { margin: 0; font-size: var(--fs-title-lg); font-weight: 700; letter-spacing: -0.015em; line-height: 1.2; overflow: hidden; overflow-wrap: break-word;
    display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; }
  p { margin: 0 0 10px; color: var(--muted); font-size: .75rem; }
  .sub { margin: 2px 0 0; font-size: .8125rem; }
  .dirline { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 10px; }
  .dirline p { margin: 0; }
  .dir { font-size: 1rem; }
  .across { padding: 0; border: 0; background: none; color: var(--accent); font: inherit; font-weight: 600; cursor: pointer; white-space: nowrap; text-underline-offset: 3px; }
  .back { font-weight: 500; color: var(--muted); }
  .across:hover { text-decoration: underline; }
  /* A finger-sized hit area (about 39 px high) around the one-line link, the look unchanged. */
  .across { position: relative; }
  .across::after { content: ""; position: absolute; inset: -10px -4px; }
  .seg { display: flex; margin: 0 0 4px; border: 1px solid var(--border); border-radius: 20px; overflow: hidden; }
  .seg button { flex: 1; min-height: 38px; padding: 0 8px; border: 0; background: none; color: var(--fg); font: inherit; font-size: .8125rem;
    font-weight: 600; cursor: pointer; white-space: nowrap; }
  .seg button + button { border-left: 1px solid var(--border); }
  .seg button[aria-pressed="true"] { background: var(--accent-soft); color: var(--accent); }
  ul { list-style: none; margin: 0; padding: 0; }
  .arr li { display: flex; align-items: center; gap: 4px; border-bottom: 1px solid var(--border); }
  .arr .row { min-height: 56px; gap: 8px; }
  .arr .row .when :global(.eta.xl.wide) { font-size: 1.5625rem; padding-inline: 6px; }
  .arr .row.wide .mid small { white-space: normal; overflow: visible; text-overflow: clip; line-height: 1.25; }
  .row { flex: 1; min-width: 0; display: flex; align-items: center; gap: 10px; min-height: 56px; padding: 6px 0; border: 0; background: none;
    color: inherit; font: inherit; text-align: left; cursor: pointer; }
  @media (hover: hover) { .row:hover .to { text-decoration: underline; text-underline-offset: 3px; } }
  .mid { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .to { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs-body); font-weight: 600; }
  .mid small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs-note); font-weight: 500; color: var(--muted); }
  .mid small span { font-weight: 600; }
  .ok { color: var(--ok-text); }
  .late { color: var(--late-text); }
  .muted { color: var(--muted); }
  .when { flex: none; display: flex; flex-direction: column; align-items: flex-end; }
  .when small { margin-top: 1px; color: var(--muted); font-size: .75rem; white-space: nowrap; }
  .bell { flex: none; display: grid; place-items: center; width: 40px; height: 40px; border: 0; border-radius: var(--r-md);
    background: none; color: var(--muted); cursor: pointer; }
  .bell:hover { background: var(--control); color: var(--fg); }
  .bell.on { background: var(--accent-soft); color: var(--accent); }
  .arr .bell { margin-right: -10px; }   /* its column is the close button's, above */
  h3 { margin: 10px 0 2px; color: var(--muted); font-size: var(--fs-eyebrow); font-weight: 700; letter-spacing: .06em; text-transform: uppercase; }
  .also .row { width: 100%; min-height: 40px; padding: 3px 0; }
  .also .to { flex: 1; color: var(--muted); font-weight: 400; }
  .also .w { flex: none; font-size: 1rem; font-variant-numeric: tabular-nums; }
  .also .all { justify-content: center; border-top: 1px solid var(--border); color: var(--accent); font-weight: 600; }
  .tick { margin-right: 4px; vertical-align: -1px; }
  .usual { margin-top: 8px; }
  .usual li { display: flex; align-items: center; gap: 4px; border-bottom: 1px solid var(--border); }
  .usual .row { min-height: 48px; }
  .usual .to { color: var(--muted); font-weight: 500; }
  .usual small { color: var(--muted); font-size: .75rem; font-weight: 500; line-height: 1.3; white-space: normal; }
  /* The lines with no bus near: compact badges in columns, so the arrivals above keep the attention. */
  .quiet { display: grid; grid-template-columns: repeat(auto-fill, minmax(136px, 1fr)); gap: 4px 12px; margin: 16px 0 0; }
  .quiet:not(:has(.qto)) { grid-template-columns: repeat(auto-fill, minmax(48px, max-content)); gap: 4px 8px; }
  .quiet h3 { grid-column: 1 / -1; margin: 0; color: var(--muted); font-size: .75rem; font-weight: 600; letter-spacing: normal; text-transform: none; }
  .quiet .q :global(.chip) { min-width: 40px; min-height: 24px; padding: 0 6px; border-radius: var(--r-xs); font-size: .8125rem; }
  .quiet .q { display: flex; align-items: center; gap: 8px; min-width: 0; min-height: 32px; padding: 0; border: 0; background: none;
    color: var(--muted); font: inherit; font-size: .75rem; cursor: pointer; text-align: left; }
  .quiet .qto { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .quiet .q:hover .qto { color: var(--fg); }
  .empty { margin: 12px 0; font-size: .8125rem; }
  .cache-note { margin: 4px 0 6px; font-size: .75rem; color: var(--muted); }
  .fresh { margin: 0 0 4px; font-size: var(--fs-meta); font-variant-numeric: tabular-nums; }
  .fresh b { font-weight: 600; color: var(--fg); }
  .fresh.live b { color: var(--ok-text); }
  .fresh.offline b, .fresh.failed b { color: var(--late-text); }
  .on { margin-bottom: 8px; color: var(--accent); }
  .link { display: inline-flex; align-items: center; min-width: var(--target-min); min-height: var(--target-min); padding: 0 4px; border: 0; background: none; color: var(--accent); text-decoration: underline; cursor: pointer; font: inherit; }
  .src { margin: 12px 0 0; font-size: .75rem; }
  .foot { display: flex; align-items: center; gap: 8px; margin: 8px 0 0; }
  .fix { margin: 0; font-size: .75rem; }
  .code { margin: 0 0 0 auto; font-size: .75rem; color: var(--muted); user-select: all; }
  .code b { font-weight: 600; font-variant-numeric: tabular-nums; }
  .fixbtn { display: inline-flex; align-items: center; gap: 6px; min-height: 34px; padding: 0 12px; border: 1px solid var(--border);
    border-radius: 17px; background: none; color: var(--muted); font: inherit; font-size: .75rem; font-weight: 600; cursor: pointer; }
  .fixbtn:hover { background: var(--control); color: var(--fg); }
  .acts { display: flex; gap: 8px; min-height: 40px; margin: 0 0 8px; }
  .acts button { flex: 1; min-width: 0; display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-height: 40px;
    padding: 0 10px; border: 0; border-radius: var(--r-md); background: var(--control); color: var(--fg); font: inherit; font-size: .8125rem;
    font-weight: 600; cursor: pointer; white-space: nowrap; }
  .acts button:hover { background: var(--control-hover); }
  /* Bell, star and close: one row of equal, quiet buttons on the title's line. */
  header .bell { width: 36px; height: 36px; margin: -4px -4px 0 0; }
  .starbtn { flex: none; display: grid; place-items: center; width: 36px; height: 36px; margin: -4px -4px 0 0; border: 0; background: none; color: var(--muted); font-size: 1.25rem;
    cursor: pointer; border-radius: 8px; }
  .starbtn:hover { background: var(--control); }
  .starbtn.starred { color: var(--star); }
  .close { display: grid; place-items: center; flex: none; width: 36px; height: 36px; margin: -4px -10px 0 0; border: 0; background: none;
    color: var(--muted); cursor: pointer; border-radius: 8px; }
  .close:hover { background: var(--control); }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  @media (pointer: coarse) {
    header .bell, .starbtn, .close { width: 44px; height: 44px; margin: -8px 0 0 -8px; }
    .close { margin-right: -10px; }
    .arr .bell { width: 44px; height: 44px; }
    .acts button, .fixbtn { min-height: 44px; }
  }
  @media (max-width: 719px) {
    /* GreekCaptain's fork: it floats 8 px in, rounded all round; as tall as its content, at most the screen. */
    .card { left: 8px; right: 8px; bottom: calc(8px + env(safe-area-inset-bottom)); width: auto; border-radius: var(--r-xl);
      padding: 14px 16px calc(14px + var(--sheet-room, 0px));
      max-height: calc(100dvh - 16px - env(safe-area-inset-top) - env(safe-area-inset-bottom)); }
    header { touch-action: none; }
    .card.peek > :not(header, :global(.grab)) { visibility: hidden; }
  }
  @container app (max-width: 16rem) {
    /* 200% text on a 320 px phone: tighten vertical gaps so the header, actions and first ETA fit
       inside the card below the top map-controls/credits strip. */
    .card { padding-top: 10px; }
    header { justify-content: flex-end; margin-bottom: 2px; }
    .t { order: 1; flex: 1 0 100%; }
    h2 { -webkit-line-clamp: none; line-clamp: none; }
    .sub { margin-top: 0; }
    .across { white-space: normal; text-align: left; }
    .acts { flex-direction: column; gap: 2px; margin-bottom: 2px; }
    .fresh { margin-bottom: 0; }
    .acts button { white-space: normal; text-align: left; justify-content: flex-start; padding-block: 8px; }
    .seg { flex-direction: column; border-radius: var(--r-md); }
    .seg button { min-height: 44px; }
    .seg button + button { border-left: 0; border-top: 1px solid var(--border); }
    .arr li { align-items: flex-start; }
    .row { flex-wrap: wrap; justify-content: space-between; padding-block: 10px; }
    .row .mid, .also .row .to { order: 1; flex: 1 0 100%; }
    .to, .mid small, .when small { white-space: normal; overflow: visible; overflow-wrap: anywhere; }
    .when { flex-direction: row; flex-wrap: wrap; align-items: baseline; justify-content: flex-end; gap: 0 8px; min-width: 0; }
    .quiet, .quiet:not(:has(.qto)) { grid-template-columns: 1fr; }
    .quiet .q { min-height: 44px; }
    .quiet .qto { white-space: normal; overflow-wrap: anywhere; }
    .foot { flex-wrap: wrap; }
    .code { margin-left: 0; }
  }
</style>
