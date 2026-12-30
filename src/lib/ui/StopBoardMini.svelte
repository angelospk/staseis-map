<script lang="ts">
  // A stop's next lines and minutes, inline under a trip step (the dropdown the rider asked for): a bus stop
  // reads its /v1 board as the stop card and the app's inline board do (asked again every 20 s, 2 s while
  // warming/refreshing); a rail stop reads /v2, as it has no /v1 board (every 15 s). A button opens the full
  // stop card.
  import { untrack } from "svelte";
  import { boardPending, fetchStop, fetchV2Stop, peekStop, peekV2Stop, stopDelay } from "../api";
  import { busId, busNative, isBusId } from "../busNs";
  import { clock } from "../format";
  import { isWarmingBody } from "../held";
  import { titleCase } from "../nearby";
  import type { AppState } from "../state.svelte";
  import type { StopBoard } from "../stops";
  import { stopRows, type StopRow, type V2Arrival, type V2Stop } from "../v2";

  let { app, stopId, name, line, oncard }: { app: AppState; stopId: string; name: string; line?: string; oncard: () => void } = $props();

  const POLL_MS = 15_000, BUS_POLL_MS = 20_000;
  const v2Id = $derived(stopId.includes(":") ? stopId : busId(stopId));
  const isBus = $derived(isBusId(v2Id));
  const labelOf = (line: string) => (line.includes(":") ? line.slice(line.indexOf(":") + 1) : line);
  const colorOf = (line: string) => (isBusId(line) ? app.lineColor(labelOf(line)) : { bg: "#3b5bdb", fg: "#ffffff" });

  let rows = $state.raw<StopRow[]>([]);
  let lineNames = $state.raw<string[]>([]);
  let status = $state<"loading" | "ok" | "error">("loading");
  let gen = 0;
  let busy = false;   // one request at a time
  let busyGen = 0;
  let retryFn: () => void = () => {};

  type BoardBody = { stop?: V2Stop; lines?: { id: string; label?: string | null }[]; arrivals?: V2Arrival[] };
  function applyBoard(body: unknown, now: number): boolean {
    const b = body && typeof body === "object" ? body as BoardBody : null;
    if (isWarmingBody(body) || !b || !b.stop || (b.lines != null && !Array.isArray(b.lines))) return false;
    const arrivals = Array.isArray(b.arrivals) ? b.arrivals : [];
    rows = stopRows(arrivals, now);
    lineNames = (Array.isArray(b.lines) ? b.lines : []).map(l => l.label || l.id).filter((x): x is string => !!x);
    status = "ok";
    return true;
  }

  function applyBusBoard(body: unknown, nowMs: number): boolean {
    const b = body && typeof body === "object" ? body as StopBoard : null;
    if (!b || typeof b.stop !== "object" || !b.stop || !Array.isArray(b.arrivals)) return false;
    rows = stopRows(b.arrivals
      .map((a): V2Arrival => ({
        line: busId(a.line), stop: v2Id, headsign: a.headsign, at: a.at,
        scheduled_at: a.source === "schedule" ? a.at : null,
        delay_s: a.delay_s ?? null, source: a.source === "schedule" ? "timetable" : "live", run: a.trip_id ?? null,
        vehicle: a.vehicle || null, vehicle_label: null, platform: null, status: "",
      })), nowMs / 1000);
    lineNames = Array.isArray(b.lines) ? b.lines.filter((l): l is string => typeof l === "string") : [];
    status = boardPending(b) && !rows.length ? "loading" : "ok";
    return true;
  }

  function reload() {
    status = "loading";
    retryFn();
  }

  $effect(() => {
    const id = v2Id;
    const bus = isBusId(id);
    const g = ++gen;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let quick = 0;
    let wait = bus ? BUS_POLL_MS : POLL_MS;
    untrack(() => {
      busy = false;
      rows = [];
      lineNames = [];
      status = "loading";
      if (bus) {
        const cached = peekStop(busNative(id));
        if (cached?.body) applyBusBoard(cached.body, app.serverTick);
      } else {
        const cached = peekV2Stop(id);
        if (cached?.body) applyBoard(cached.body, app.serverTick / 1000);
      }
    });
    const load = async () => {
      if (busy && busyGen === g) return;
      clearTimeout(timer);
      if (document.hidden) { timer = setTimeout(() => { void load(); }, wait); return; }
      busy = true;
      busyGen = g;
      try {
        if (bus) {
          const r = await fetchStop(busNative(id));
          if (g !== gen) return;
          let pending = false;
          if (r.status === 200 && applyBusBoard(r.body, untrack(() => app.serverTick))) pending = boardPending(r.body);
          else if (!rows.length) status = "error";
          const d = stopDelay(pending, quick);
          quick = d.quick;
          wait = d.ms;
        } else {
          const r = await fetchV2Stop(id);
          if (g !== gen) return;
          if (r.status !== 200 || !applyBoard(r.body, untrack(() => app.serverTick / 1000))) {
            if (!rows.length) status = "error";
          }
          wait = POLL_MS;
        }
      } finally {
        if (busyGen === g) busy = false;
      }
      if (g !== gen) return;
      timer = setTimeout(() => { void load(); }, wait);
    };
    retryFn = () => { quick = 0; void load(); };
    void load();
    const wake = () => { if (!document.hidden) void load(); };
    document.addEventListener("visibilitychange", wake);
    addEventListener("online", wake);
    return () => {
      gen++;
      busy = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
      removeEventListener("online", wake);
    };
  });

  const when = (at: number) => {
    const m = Math.round((at * 1000 - app.serverTick) / 60_000);
    return m <= 0 ? "τώρα" : m < 60 ? `${m}′` : clock(at).slice(0, 5);
  };
  const soon = (at: number) => {
    const m = Math.round((at * 1000 - app.serverTick) / 60_000);
    return m <= 0 ? "τώρα" : m < 60 ? `σε ${m}′` : `στις ${clock(at).slice(0, 5)}`;
  };
  // The other lines at the same stop and when the next one comes. They do not all go the rider's way.
  const routeLabel = $derived(line ? labelOf(line) : null);
  const ownRows = $derived(routeLabel ? rows.filter(r => labelOf(r.line) === routeLabel) : rows);
  const also = $derived.by(() => {
    if (!routeLabel) return [];
    const seen = new Set<string>();
    const out: { label: string; at: number }[] = [];
    for (const r of rows) {
      const lb = labelOf(r.line);
      if (lb === routeLabel || seen.has(lb)) continue;
      seen.add(lb);
      out.push({ label: lb, at: r.times[0].at });
    }
    return out.slice(0, 4);
  });
  const shown = $derived((ownRows.length ? ownRows : rows).slice(0, 3));
</script>

<div class="mini" role="region" aria-label="Επόμενες αφίξεις · {name}">
  <div class="minihead">
    <b>Επόμενες αφίξεις</b>
    <button type="button" class="cardlink" onclick={oncard} title="Η κάρτα της στάσης {name}" aria-label="Πλήρης κάρτα στάσης: {name}">Κάρτα στάσης ›</button>
  </div>
  {#if status === "loading" && !rows.length}
    <p class="muted">Φόρτωση αφίξεων…</p>
  {:else if status === "error"}
    <p class="muted">Δεν φόρτωσαν οι αφίξεις. <button type="button" class="retry" onclick={reload}>Ξανά</button></p>
  {:else if rows.length}
    <ul class="minirows">
      {#each shown as r (r.line + "|" + (r.dir ?? r.headsign))}
        {@const c = colorOf(r.line)}
        {@const t = r.times[0]}
        <li>
          <span class="pill" style:--c={c.bg} style:--t={c.fg}>{labelOf(r.line)}</span>
          <span class="dest">→ {titleCase(r.headsign)}{#if r.times.length > 1}<small>μετά {r.times.slice(1).map(x => when(x.at)).join(", ")}</small>{/if}</span>
          <span class="when" class:live={t.live}>{when(t.at)}</span>
        </li>
      {/each}
    </ul>
    {#if also.length}
      <p class="also"><b>Άλλες γραμμές εδώ:</b> {#each also as a, i (a.label)}{#if i > 0} · {/if}{a.label} <span>{soon(a.at)}</span>{/each}</p>
    {/if}
  {:else if lineNames.length}
    <p class="muted">Περνούν: {lineNames.slice(0, 8).join(" · ")}{lineNames.length > 8 ? " …" : ""}. Καμία άφιξη τώρα.</p>
  {:else}
    <p class="muted">Καμία άφιξη τώρα.</p>
  {/if}
  <small class="poll">Ενημέρωση κάθε {isBus ? "20″" : "15″"}</small>
</div>

<style>
  .mini { margin: 6px 0 4px; padding: 8px 10px; border: 1px solid var(--border); border-radius: 12px; background: var(--surface);
    box-sizing: border-box; max-width: 100%; }
  .minihead { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 8px; margin-bottom: 4px; }
  .minihead b { font-size: 12.5px; }
  .cardlink { flex: none; min-height: 28px; padding: 0 4px; border: 0; background: none; color: var(--accent); font: inherit; font-size: 12px;
    font-weight: 600; cursor: pointer; white-space: nowrap; }
  .cardlink:hover { text-decoration: underline; }
  .muted { margin: 4px 0; color: var(--muted); font-size: 12px; }
  .retry { padding: 2px 6px; border: 0; border-radius: 6px; background: var(--control); color: var(--accent); font: inherit; font-weight: 600; cursor: pointer; }
  .minirows { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 4px; }
  .minirows li { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .pill { flex: none; min-width: 42px; padding: 2px 7px; border-radius: 9px; background: var(--c); color: var(--t); font-size: 12px;
    font-weight: 700; text-align: center; }
  .dest { flex: 1; min-width: 0; display: flex; flex-direction: column; font-size: 12.5px; overflow-wrap: anywhere; }
  .dest small { color: var(--muted); font-size: 11px; overflow-wrap: anywhere; }
  .when { flex: none; font-size: 14px; font-weight: 700; font-variant-numeric: tabular-nums; }
  .when.live { color: var(--accent); }
  .also { margin: 6px 0 0; padding-top: 6px; border-top: 1px solid var(--border); color: var(--muted); font-size: 12px; line-height: 1.4; }
  .also b { color: var(--fg); font-weight: 700; }
  .also span { color: var(--accent); font-weight: 600; }
  .poll { display: block; margin-top: 4px; color: var(--muted); font-size: 10.5px; }
</style>
