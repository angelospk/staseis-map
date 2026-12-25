<script lang="ts">
  // Evening «Τελευταία για σπίτι» (web#108): with Home saved and the rider away in the evening, the last rides
  // home tonight from /v2/plan (+ live boards of their first stop), a backup option and a leave reminder.
  // «Κοντά σου» and «Αγαπημένα» mount this card at the top of their sheet. The generic smart card (#107) will
  // sit beside it, so the evening rules live here and stay out of the panels.
  import { untrack } from "svelte";
  import { fetchV2Stop, getJSON } from "../api";
  import { API_BASE } from "../config";
  import { nearestCity } from "../cities";
  import type { Pt } from "../geo";
  import { walkUrl } from "../maps";
  import {
    approxPoint, changesText, parsePlan, planFC, planSteps, planStops, planSummary, planUrl, walkText,
    type PlanResponse, type PlanStep,
  } from "../plan";
  import {
    eveningBackup, eveningHomeActive, eveningOptions, parseBoardings, reminderContext, reminderInContext, walkOnlyS,
    type Boarding, type EveningOption, type LeaveReminder,
  } from "../evening";
  import type { AppState } from "../state.svelte";
  import { clockHM } from "../trains";
  import Bell from "./Bell.svelte";
  import Icon from "./Icon.svelte";

  let { app }: { app: AppState } = $props();

  const POLL_MS = 20_000;
  const LEAVE_NOW = "Φύγε τώρα";
  const TIMETABLE = "βάσει προγράμματος";
  const ALERT_LABEL = "Ειδοποίηση αναχώρησης για το τελευταίο";
  const CANCEL_LABEL = "Ακύρωση ειδοποίησης";
  const CANCEL_OTHER_LABEL = "Ακύρωση ειδοποίησης για άλλη διαδρομή";
  const ALERT_FAILED = "Δεν ορίστηκε ειδοποίηση αναχώρησης.";
  const LOADING = "Ψάχνω διαδρομές με ώρες…";
  const UNAVAILABLE = "Οι ώρες αναχώρησης δεν είναι διαθέσιμες.";
  const NO_TRIPS = "Δεν βρέθηκε άλλη διαδρομή για απόψε.";

  const me = $derived(app.myPos);
  const home = $derived.by((): Pt | null => {
    const p = app.savedPlaces.find(s => s.kind === "home")?.place.pts[0];
    return p ? [p[0], p[1]] : null;
  });
  const inCity = $derived(!!me && nearestCity([me[1], me[0]]) === app.cityId);
  const active = $derived.by(() => app.cityInfo.plan && !!home && !!me && inCity &&
    eveningHomeActive({ nowS: app.serverTick / 1000, me, home }));
  const ends = $derived.by(() => active && me && home ? { from: approxPoint(me), to: approxPoint(home) } : null);
  const endsKey = $derived(ends ? `${app.cityId}|${ends.from.join(",")}|${ends.to.join(",")}` : "");
  // The grid cells of the ends the card plans for, so a reminder armed here is updated here only (web#112).
  const ctx = $derived(ends ? reminderContext(ends.from, ends.to) : "");

  let last = $state.raw<PlanResponse | null>(null);
  let fresh = $state.raw<PlanResponse | null>(null);
  let options = $state.raw<EveningOption[]>([]);
  let recommended = $state<string | null>(null);
  let plannedAt = $state<number | null>(null);
  let needFresh = $state(false);
  let failed = $state(false);
  let expanded = $state(false);
  let selected = $state<string | null>(null);
  let alertFailed = $state(false);
  let alertBusy = false;
  let gen = 0;

  const nowS = $derived(app.serverTick / 1000);
  const clock = () => app.serverMs() / 1000;

  $effect(() => {
    const key = endsKey;
    if (!key) return;
    const e = untrack(() => ends);
    if (!e) return;
    const { from, to } = e;
    const myCtx = reminderContext(from, to);
    const myGen = ++gen;
    let stopped = false;
    let polling = false;

    last = null; fresh = null; options = []; recommended = null; plannedAt = null;
    needFresh = false; failed = false; expanded = false; selected = null; alertFailed = false;

    const current = () => !stopped && myGen === gen;
    const inFront = () => current() && document.visibilityState !== "hidden";

    function useTimetable() {
      plannedAt = null;
      options = eveningOptions([...(last ? [last] : []), ...(fresh ? [fresh] : [])], {}, untrack(() => options));
      failed = true;
    }

    async function optionList(lastPlan: PlanResponse, freshPlan: PlanResponse | null, boards: Record<string, Boarding[] | null>) {
      const plans = [lastPlan, ...(freshPlan ? [freshPlan] : [])];
      const stops = new Set<string>();
      for (const p of plans) for (const it of p.itineraries) {
        const stop = it.legs.find(l => l.kind === "ride")?.from.stop;
        if (stop) stops.add(stop);
      }
      const pending = [...stops].filter(stop => !(stop in boards));
      await Promise.all(pending.map(async stop => {
        const r = await fetchV2Stop(stop);
        boards[stop] = r.status === 200 ? parseBoardings(r.body) : null;
      }));
      return eveningOptions(plans, boards, untrack(() => options));
    }

    function updateAlert(
      saved: LeaveReminder,
      boards: Record<string, Boarding[] | null>,
      freshLookup: PlanResponse | null,
      isCurrent: (cur: LeaveReminder | null) => boolean,
    ) {
      // A reminder armed for another origin or destination is not this card's to shift or to clear.
      if (!reminderInContext(saved, myCtx)) return;
      const trip = untrack(() => options).find(o => o.key === saved.trip);
      if (!trip) {
        // A missing run can still be in the next-rides plan. Only clear it after that lookup succeeds.
        if (freshLookup) app.setEveningReminder(null, isCurrent);
        return;
      }
      if (boards[trip.first.from.stop ?? ""] == null) return;
      if (!trip.canCatch(clock())) {
        if (freshLookup) app.setEveningReminder(null, isCurrent);
      } else if (trip.live && trip.leaveAt !== saved.at) {
        // A live delay moves the saved time, but the reminder keeps the ends it was armed for.
        app.setEveningReminder({ trip: trip.key, at: trip.leaveAt, ...(saved.from == null ? {} : { from: saved.from }) }, isCurrent);
      }
    }

    async function poll() {
      if (polling || !inFront()) return;
      polling = true;
      const now = clock();
      const savedReminder = app.eveningReminder;
      const choice = app.eveningReminderRev;
      const currentAlert = (cur?: LeaveReminder | null) =>
        inFront() && choice === app.eveningReminderRev &&
        (cur === undefined || (cur?.trip === savedReminder?.trip && cur?.at === savedReminder?.at));
      try {
        // The stop boards are live. The last itineraries are scheduled and cache for a minute.
        const replan = plannedAt == null || now - plannedAt >= 60;
        let nextLast = last;
        if (replan) {
          const res = await getJSON(planUrl(API_BASE, from, to, Math.floor(now), true));
          if (!inFront()) return;
          const parsed = res.status === 200 ? parsePlan(res.body) : null;
          if (!parsed) { useTimetable(); return; }
          nextLast = parsed;
        }
        if (!nextLast) { useTimetable(); return; }
        const boards: Record<string, Boarding[] | null> = {};
        let nextFresh = fresh;
        let next = await optionList(nextLast, nextFresh, boards);
        if (!inFront()) return;
        const prevRecommended = untrack(() => recommended);
        const catchable = next.filter(o => o.canCatch(clock()));
        const lostRecommendation = prevRecommended != null && !catchable.some(o => o.key === prevRecommended);
        const lostReminder = currentAlert() && savedReminder != null && savedReminder.at > clock() &&
          reminderInContext(savedReminder, myCtx) &&
          !catchable.some(o => o.key === savedReminder.trip);
        let freshLookup: PlanResponse | null = null;
        let freshFailed = false;
        if (needFresh || lostRecommendation || lostReminder) {
          // Check the next rides as well as the final rides of the night.
          const res = await getJSON(planUrl(API_BASE, from, to, Math.floor(clock()), false));
          if (!inFront()) return;
          freshLookup = res.status === 200 ? parsePlan(res.body) : null;
          freshFailed = freshLookup == null;
          if (freshLookup) {
            nextFresh = freshLookup;
            next = await optionList(nextLast, nextFresh, boards);
            if (!inFront()) return;
          }
        }
        last = nextLast;
        if (replan) plannedAt = now;
        needFresh = freshFailed;
        fresh = nextFresh;
        options = next;
        failed = false;
        recommended = next.filter(o => o.canCatch(clock()))[0]?.key ?? null;
        if (savedReminder != null && savedReminder.at > clock() && currentAlert()) {
          updateAlert(savedReminder, boards, freshLookup, currentAlert);
        }
      } catch {
        if (inFront()) useTimetable();
      } finally {
        if (current()) polling = false;
      }
    }

    const tick = () => { untrack(() => void poll()); };
    const onVisible = () => { if (document.visibilityState === "visible") tick(); };
    document.addEventListener("visibilitychange", onVisible);
    tick();
    const timer = setInterval(tick, POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  });

  const catchable = $derived(options.filter(o => o.canCatch(nowS)));
  const best = $derived(catchable[0] ?? null);
  const walk = $derived((last ? walkOnlyS(last) : null) ?? (fresh ? walkOnlyS(fresh) : null));
  const status = $derived(failed ? UNAVAILABLE : last == null ? LOADING : NO_TRIPS);
  const lastTrip = $derived.by(() => {
    let latest: EveningOption | null = null;
    for (const o of catchable) {
      if (o.plan !== last) continue;
      if (!latest || o.trip.depart_at > latest.trip.depart_at) latest = o;
    }
    return latest;
  });
  const bestMin = $derived(best ? Math.floor((best.leaveAt - nowS) / 60) : 0);

  function linesText(o: EveningOption): string {
    return planSummary(o.trip, o.plan, nowS).rides.map(r => r.label).join(" → ");
  }

  function leaveLabel(o: EveningOption): string {
    const min = Math.floor((o.leaveAt - nowS) / 60);
    return min > 0 ? `Φύγε σε ${min}′` : LEAVE_NOW;
  }

  function armed(o: EveningOption): boolean {
    const r = app.eveningReminder;
    return r != null && r.at >= nowS && r.trip === o.key && !!ctx && reminderInContext(r, ctx);
  }

  // A future reminder armed for other ends: the card keeps it, says when it is, and lets the rider clear it.
  const otherReminder = $derived.by(() => {
    const r = app.eveningReminder;
    return r != null && r.at >= nowS && !!ctx && !reminderInContext(r, ctx) ? r : null;
  });

  function stepsOf(o: EveningOption): PlanStep[] {
    return planSteps(o.adjusted, o.plan);
  }

  function stationLabel(st: Extract<PlanStep, { kind: "station" }>): string {
    if (st.entry) return `Στην αποβάθρα · σταθμός ${st.station}`;
    if (st.exit) return `Έξοδος από τον σταθμό ${st.station}`;
    return st.line ? `Αλλαγή στη ${st.line} · ${st.station}` : `Αλλαγή · ${st.station}`;
  }

  function selectOption(o: EveningOption) {
    const latest = options.find(x => x.key === o.key);
    if (!latest || !latest.canCatch(nowS)) return;
    if (selected === latest.key) { selected = null; app.clearTrip(); return; }
    selected = latest.key;
    const it = latest.adjusted, r = latest.plan;
    const fc = planFC(it, r);
    app.showPlan(fc);
    app.tripStops = planStops(it, r);
    if (me && home) app.tripEnds = { from: [me[0], me[1]], to: [home[0], home[1]] };
    app.fitPoints(fc.features.flatMap(f => f.geometry.coordinates as [number, number][]));
  }

  async function toggleReminder(o: EveningOption) {
    alertFailed = false;
    if (alertBusy) return;
    if (armed(o)) {
      alertBusy = true;
      try {
        app.setEveningReminder(null);
      } finally {
        alertBusy = false;
      }
      return;
    }
    alertBusy = true;
    try {
      const N = (globalThis as { Notification?: typeof Notification }).Notification;
      if (typeof N !== "function" || typeof N.requestPermission !== "function") {
        alertFailed = true;
        return;
      }
      if (N.permission !== "granted") {
        let permission: NotificationPermission = "denied";
        try { permission = await N.requestPermission(); } catch { permission = "denied"; }
        if (permission !== "granted") { alertFailed = true; return; }
      }
      if (!active) return;
      const here = ends;
      if (!here) return;
      const latest = options.find(x => x.key === o.key);
      if (!latest || !latest.canCatch(clock())) return;
      app.setEveningReminder({ trip: latest.key, at: latest.leaveAt, from: reminderContext(here.from, here.to) });
    } finally {
      alertBusy = false;
    }
  }

  // An explicit choice: clear a reminder armed for another start point.
  function cancelOtherReminder() {
    alertFailed = false;
    app.setEveningReminder(null);
  }

  function expand() {
    expanded = true;
    alertFailed = false;
  }

  function collapse() {
    expanded = false;
    if (selected != null) { selected = null; app.clearTrip(); }
  }
  $effect(() => {
    if (!active && selected != null) { selected = null; app.clearTrip(); }
  });
  // «Διαγραφή διαδρομής» on the map: no row stays pressed.
  $effect(() => {
    if (!app.tripPlan) selected = null;
  });
</script>

{#if active}
  <section class="eve" aria-label="Τελευταία για σπίτι">
    {#if !expanded}
      {#if !best && walk != null && me && home}
        <a class="eve-sum" href={walkUrl(home)} target="_blank" rel="noopener">
          <span class="eve-head"><span class="eve-title">Τελευταία για σπίτι</span></span>
          <span class="eve-lines"><span class="eve-chain"><Icon name="walk" size={15} /> Περπάτημα {Math.ceil(walk / 60)}′ · Google Maps</span></span>
        </a>
      {:else}
        <button type="button" class="eve-sum" onclick={expand}>
          <span class="eve-head">
            <span class="eve-title">Τελευταία για σπίτι</span>
            {#if best && bestMin > 0}
              <span class="eve-min"><small>φύγε σε</small><b class="tnum">{bestMin}′</b></span>
            {/if}
          </span>
          {#if best}
            <span class="eve-lines">
              {#if bestMin <= 0}<b class="eve-now">{LEAVE_NOW}</b>{/if}
              <span class="eve-chain">{linesText(best)}</span>
              {#if !best.live}<span class="eve-sched">{TIMETABLE}</span>{/if}
            </span>
          {:else}
            <span class="eve-lines"><span class="muted">{status}</span></span>
          {/if}
        </button>
      {/if}
    {:else}
      <div class="eve-top">
        <h3 class="eve-title">Τελευταία για σπίτι</h3>
        <button type="button" class="eve-icon" aria-label="Σύμπτυξη" title="Σύμπτυξη" onclick={collapse}>
          <svg viewBox="0 0 12 8" width="14" height="10" aria-hidden="true"><path d="M1 6.5l5-5 5 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>
        </button>
      </div>

      {#if walk != null && me && home}
        <a class="eve-walk" href={walkUrl(home)} target="_blank" rel="noopener">
          <Icon name="walk" size={16} /> Περπάτημα {Math.ceil(walk / 60)}′ · Google Maps
        </a>
      {/if}

      {#if !catchable.length && walk == null}
        <p class="eve-status">{status}</p>
      {/if}

      {#each catchable as o (o.key)}
        {@const summary = planSummary(o.adjusted, o.plan, nowS)}
        {@const backup = eveningBackup(o, catchable)}
        {@const isArmed = armed(o)}
        {@const showReminder = (lastTrip != null && o.key === lastTrip.key) || isArmed}
        <div class="eve-opt">
          <p class="eve-leave">
            <span>{leaveLabel(o)}</span>
            {#if !o.live}<span class="eve-sched"> · {TIMETABLE}</span>{/if}
          </p>
          <button type="button" class="triprow" aria-pressed={selected === o.key} onclick={() => selectOption(o)}>
            <span class="tr-top">
              <b class="tr-times tnum">{summary.depart} → {summary.arrive}</b>
              <span class="tr-dur tnum">{summary.mins}′</span>
            </span>
            <span class="tr-chain">
              {#each summary.rides as r, j (j)}
                {#if j}<span class="sep" aria-hidden="true">→</span>{/if}
                <span class="lbadge" style:--c={r.color} style:--t={r.text}>{r.label}</span>
              {/each}
            </span>
            <small class="tr-meta">
              {#if summary.rides.length}<span class="tr-names">{summary.rides[0].from} → {summary.rides.at(-1)!.to}</span> · {/if}{changesText(summary.transfers)} · {walkText(summary.walk_m)}
            </small>
          </button>
          {#if backup}
            <button type="button" class="eve-link planb" onclick={() => selectOption(backup)}>
              Αν το χάσεις, πάρε {linesText(backup)} · φύγε στις {clockHM(backup.leaveAt)}
            </button>
          {/if}
          {#if showReminder}
            <button type="button" class="eve-link reminder" onclick={() => toggleReminder(o)}>
              <Bell /> {isArmed ? CANCEL_LABEL : ALERT_LABEL}
            </button>
          {/if}
          {#if selected === o.key}
            <ol class="eve-steps" aria-label="Βήματα">
              {#each stepsOf(o) as st, k (k)}
                {#if st.kind === "walk"}
                  <li class="st walk">
                    <span class="st-badge"><Icon name="walk" size={14} /></span>
                    <span class="st-body">
                      <span>Περπάτημα {Math.round(st.m / 10) * 10} μ. · {st.min}′</span>
                      <small>{st.toName ? `ως ${st.toName}` : "ως το σπίτι"}</small>
                    </span>
                  </li>
                {:else if st.kind === "station"}
                  <li class="st station">
                    <span class="st-badge"><Icon name="stairs" size={14} /></span>
                    <span class="st-body">
                      <span>{stationLabel(st)}</span>
                      <small>{st.min}′</small>
                    </span>
                  </li>
                {:else}
                  <li class="st ride" style:--c={st.ride.color}>
                    <span class="st-badge lbadge" style:--c={st.ride.color} style:--t={st.ride.text}>{st.ride.label}</span>
                    <span class="st-body">
                      <span class="st-ride"><b>{st.ride.from} → {st.ride.to}</b></span>
                      <small class="tnum">{st.depart} → {st.arrive}{st.hops ? ` · ${st.hops} ${st.hops === 1 ? "στάση" : "στάσεις"}` : ""} · {st.min}′{#if st.ride.headsign} · προς {st.ride.headsign}{/if}</small>
                    </span>
                  </li>
                {/if}
              {/each}
            </ol>
          {/if}
        </div>
      {/each}

      {#if failed && (catchable.length || walk != null)}
        <p class="eve-status">{UNAVAILABLE}</p>
      {/if}
      {#if alertFailed}
        <p class="eve-status err" role="status">{ALERT_FAILED}</p>
      {/if}
    {/if}

    {#if otherReminder}
      <p class="eve-other">
        <span><Bell /> Ειδοποίηση για άλλη διαδρομή · φύγε στις <b class="tnum">{clockHM(otherReminder.at)}</b></span>
        <button type="button" class="eve-icon cancel" aria-label={CANCEL_OTHER_LABEL} title={CANCEL_OTHER_LABEL}
          onclick={cancelOtherReminder}>
          <Icon name="close" size={14} />
        </button>
      </p>
    {/if}
  </section>
{/if}

<style>
  .eve { margin: 0 0 10px; padding: 12px 14px; border: 1px solid var(--border); border-radius: var(--r-lg);
    background: var(--surface); color: var(--fg); }
  .eve:last-child { margin-bottom: 2px; }
  .tnum { font-variant-numeric: tabular-nums; }
  .muted { color: var(--muted); }
  .eve-title { color: var(--fg); font-size: 15px; font-weight: 700; letter-spacing: -0.01em; margin: 0; }
  .eve-sum { display: flex; flex-direction: column; gap: 4px; width: 100%; min-height: 48px; padding: 0; border: 0;
    border-radius: 8px; background: none; color: inherit; font: inherit; text-align: left; text-decoration: none; cursor: pointer; }
  .eve-sum:focus-visible, .eve-icon:focus-visible, .triprow:focus-visible, .eve-link:focus-visible, .eve-walk:focus-visible {
    outline: 2px solid var(--accent); outline-offset: 2px; }
  .eve-head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; }
  .eve-min { display: flex; flex-direction: column; align-items: flex-end; line-height: 1.05; }
  .eve-min small { color: var(--muted); font-size: 11px; }
  .eve-min b { color: var(--accent); font-size: 24px; font-weight: 800; letter-spacing: -0.02em; }
  .eve-lines { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; font-size: 13px; }
  .eve-chain { display: inline-flex; align-items: center; gap: 4px; font-weight: 600; color: var(--fg); }
  .eve-now { color: var(--accent); font-weight: 700; }
  .eve-sched { color: var(--muted); font-size: 12px; font-weight: 500; }
  .eve-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 0 0 2px; }
  .eve-icon { display: grid; place-items: center; flex: none; width: 44px; height: 44px; margin: -10px -10px -10px 0;
    border: 0; border-radius: 10px; background: none; color: var(--muted); cursor: pointer; }
  .eve-icon:hover { background: var(--control); color: var(--fg); }
  .eve-walk { display: flex; align-items: center; gap: 6px; min-height: 44px; margin: 2px 0 6px; padding: 0 12px;
    border: 1px solid var(--border); border-radius: 12px; background: var(--control); color: var(--accent);
    font-size: 13px; font-weight: 600; text-decoration: none; }
  .eve-walk:hover { background: var(--control-hover); }
  .eve-opt { padding: 10px 0 2px; border-top: 1px solid var(--border); }
  .eve-leave { margin: 0 0 2px; color: var(--accent); font-size: 12.5px; font-weight: 700; font-variant-numeric: tabular-nums; }
  .eve-leave .eve-sched { font-weight: 500; }
  .triprow { display: flex; flex-direction: column; gap: 5px; width: 100%; min-height: 56px; padding: 6px 4px;
    border: 0; border-radius: 10px; background: none; color: var(--fg); font: inherit; text-align: left; cursor: pointer; }
  .triprow:hover { background: var(--control); }
  .tr-top { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
  .tr-times { font-size: 14px; font-weight: 700; }
  .tr-dur { font-size: 15px; font-weight: 800; }
  .tr-chain { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
  .sep { color: var(--muted); font-size: 12px; }
  .lbadge { display: inline-flex; align-items: center; justify-content: center; min-height: 22px; padding: 0 7px;
    border-radius: 6px; background: var(--c, var(--accent)); color: var(--t, var(--on-accent));
    font-size: 12px; font-weight: 700; white-space: nowrap; }
  .tr-meta { color: var(--muted); font-size: 12px; line-height: 1.35; }
  .tr-names { color: var(--fg); }
  .eve-link { display: inline-flex; align-items: center; gap: 6px; min-height: 44px; padding: 0 4px; border: 0;
    border-radius: 8px; background: none; color: var(--accent); font: inherit; font-size: 13px; font-weight: 600;
    text-align: left; cursor: pointer; }
  .eve-link:hover { text-decoration: underline; text-underline-offset: 3px; }
  .eve-link.reminder { margin-left: -4px; }
  .eve-other { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 8px 0 0;
    padding-top: 6px; border-top: 1px solid var(--border); color: var(--muted); font-size: 12.5px; }
  .eve-other span { display: inline-flex; align-items: center; gap: 5px; }
  .eve-other b { color: var(--fg); font-weight: 700; }
  .eve-icon.cancel { width: 36px; height: 36px; margin: 0; }
  .eve-status { margin: 8px 0 0; color: var(--muted); font-size: 13px; }
  .eve-status.err { color: var(--bad-text); }
  .eve-steps { margin: 6px 0 6px; padding: 6px 0 0; list-style: none; border-top: 1px solid var(--border); }
  .st { display: flex; align-items: flex-start; gap: 10px; padding: 7px 0; }
  .st + .st { border-top: 1px solid color-mix(in srgb, var(--border) 60%, transparent); }
  .st-badge { flex: none; display: grid; place-items: center; min-width: 38px; min-height: 24px; color: var(--muted); }
  .st-badge.lbadge { color: var(--t, var(--on-accent)); }
  .st-body { min-width: 0; display: flex; flex-direction: column; gap: 2px; font-size: 13px; }
  .st-body small { color: var(--muted); font-size: 12px; }
  .st-ride b { font-weight: 600; }
  @media (prefers-reduced-motion: reduce) { .eve * { transition: none !important; animation: none !important; } }
</style>
