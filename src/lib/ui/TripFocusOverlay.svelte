<script lang="ts">
  // «Ακολούθησέ τη»: the trip on the map, followed step by step (as the app's TripFocusOverlay). Shows the
  // active or previewed step, lets the rider advance, look at the other steps, share it or arm the start
  // reminder, and opens the planner's steps or stops following. Camera control lives in MapView (app.tripFollow).
  import { untrack } from "svelte";
  import { busNative } from "../busNs";
  import { clock } from "../format";
  import { distanceM } from "../glide";
  import { titleCase } from "../nearby";
  import { shareTripTelegram } from "../push";
  import { rideLegForStep, resolveRideVariant } from "../riderProgress";
  import type { AppState, TripFollow } from "../state.svelte";
  import Bell from "./Bell.svelte";

  let { app }: { app: AppState } = $props();

  let tgBusy = $state(false);
  let tgSent = $state(false);
  let tgFallback = $state(false);
  // The card keeps to the step in hand: everything else is behind «Περισσότερα».
  let more = $state(false);
  let notifyPerm = $state<NotificationPermission | null>(typeof Notification !== "undefined" ? Notification.permission : null);

  const f = $derived(app.tripFollow);
  const n = $derived(f?.steps.length ?? 0);
  const arrived = $derived(!!f && f.preview == null && f.active >= n);
  const shown = $derived(f ? (f.preview ?? Math.min(f.active, Math.max(0, n - 1))) : 0);
  const viewPos = $derived(f ? (f.preview ?? (arrived ? n : Math.min(f.active, Math.max(0, n - 1)))) : 0);
  const showBack = $derived(!!f && (f.preview != null || (!f.camera && !arrived)));
  const remindOn = $derived(!!f && app.tripRemind?.key === f.remindKey);
  const reminded = $derived(!!f && app.tripReminded?.key === f.remindKey);

  function stepTitle(d: TripFollow, k: number): string {
    const st = d.steps[k];
    if (!st) return "";
    if (st.kind === "walk") return `Περπάτημα ${st.min}′${st.toName ? ` ως ${st.toName}` : ""}`;
    if (st.kind === "station") {
      if (st.entry) return `Στην αποβάθρα · σταθμός ${st.station}`;
      if (st.exit) return `Έξοδος από τον σταθμό ${st.station}`;
      return st.line ? `Αλλαγή στη ${st.line} · ${st.station}` : `Αλλαγή · ${st.station}`;
    }
    return `Ανέβα στη ${st.ride.label} προς ${st.ride.headsign || st.ride.to}`;
  }
  const title = $derived.by(() => (!f ? "" : arrived ? `Έφτασες: ${f.to}` : stepTitle(f, shown)));
  const detail = $derived.by(() => {
    if (!f) return "";
    if (arrived) return "Τέλος διαδρομής.";
    const st = f.steps[shown];
    if (!st) return "";
    if (st.kind === "walk") return `${Math.round(st.m / 10) * 10} μ.${st.first ? ` από ${f.from}` : ""}`;
    if (st.kind === "station") return `${st.min}′ · ${st.entry ? "προς αποβάθρα" : st.exit ? "προς έξοδο" : "αλλαγή γραμμής"}`;
    return `${st.ride.from} → ${st.ride.to} · ${st.hops ? `${st.hops} ${st.hops === 1 ? "στάση" : "στάσεις"} · ` : ""}${st.min}′${st.change ? ` · αναμονή ${st.wait}′` : ""}`;
  });
  // Device-GPS rider progress on the active bus ride (#127): next stop, stops left and ETA from the
  // latest fix, and the get-off prompts when the vehicle feed has no stop count.
  const rideNow = $derived.by(() => {
    const d = app.tripFollow;
    if (!d || d.preview != null || arrived) return null;
    const stp = d.steps[d.active];
    if (!stp || stp.kind !== "ride" || stp.ride.kind !== "bus") return null;
    const line = busNative(stp.ride.line);
    const st = app.statics[line], fix = app.myFix;
    if (!st || !fix) return null;
    const leg = rideLegForStep(d.it, stp);
    if (!leg) return null;
    const rv = resolveRideVariant(st, leg);
    if (!rv) return null;
    const nowS = app.serverNow / 1000;
    const p = app.riderProgress(line, rv.variantId, fix, rv.fromIdx, rv.toIdx);
    if (!p) return null;
    const nextId = st.variants[rv.variantId]?.stops[p.nextStopIdx];
    const nextName = titleCase(st.stops[nextId]?.name ?? nextId ?? "");
    const atStop = nowS >= leg.depart_at && distanceM(fix.pos, [leg.to.lon, leg.to.lat]) <= 60;
    return { p, nextName, targetName: stp.ride.to, atStop, etaMin: Math.max(0, Math.ceil(p.etaS / 60)) };
  });
  const nextTitle = $derived.by(() => {
    if (!f || arrived || shown + 1 >= n) return "";
    return stepTitle(f, shown + 1);
  });
  const remindCopy = $derived.by(() => {
    const d = f;
    if (!d) return "";
    if (!remindOn) return "Υπενθύμιση όταν έρθει η ώρα.";
    const time = clock(d.remindAt).slice(0, 5);
    const mins = Math.max(0, Math.round((d.remindAt * 1000 - app.serverMinute) / 60_000));
    const at = `Θα σου πω στις ${time}${mins > 0 ? ` (σε ${mins}′)` : ""}.`;
    if (typeof Notification === "undefined") return `${at} Μόνο μέσα στη σελίδα: ο browser δεν στέλνει ειδοποιήσεις.`;
    if (notifyPerm === "granted") return `${at} Με ειδοποίηση και μέσα στη σελίδα.`;
    if (notifyPerm === "denied") return `${at} Μόνο μέσα στη σελίδα: οι ειδοποιήσεις είναι κλειστές στον browser.`;
    return `${at} Μόνο μέσα στη σελίδα: δεν δόθηκε άδεια ειδοποιήσεων.`;
  });
  $effect(() => {
    app.myPos;
    app.tripFollow;
    app.checkTripOffRoute();
  });

  // Look at another step while the trip runs on; the step now returns to following the camera.
  function browse(k: number) {
    const d = app.tripFollow;
    if (!d || k < 0 || k >= d.steps.length) return;
    if (d.active < d.steps.length && k === d.active) {
      app.setTripFollowPreview(null);
      app.setTripFollowCamera(true);
    } else {
      app.setTripFollowPreview(k);
      app.setTripFollowCamera(false);
    }
  }
  function backToNow() {
    app.setTripFollowPreview(null);
    app.setTripFollowCamera(true);
  }
  function advance() {
    const d = app.tripFollow;
    if (!d) return;
    app.setTripFollowActive(d.active + 1);
  }
  function toggleRemind(on: boolean) {
    const d = app.tripFollow;
    if (!d) return;
    if (!on) { if (remindOn) app.setTripRemind(null); return; }
    // The permission prompt must open right in the click, before any await.
    if (typeof Notification === "undefined") notifyPerm = null;
    else {
      notifyPerm = Notification.permission;
      if (Notification.permission === "default") {
        try {
          const asked = Notification.requestPermission(p => { notifyPerm = p; });
          if (asked && typeof asked.then === "function") void asked.then(p => { notifyPerm = p; });
        } catch { /* no prompt in this browser */ }
      }
    }
    app.setTripRemind({ key: d.remindKey, at: d.remindAt, text: d.remindText });
  }
  async function sendTelegram() {
    const d = app.tripFollow;
    if (!d || tgBusy) return;
    tgBusy = true;
    tgSent = false;
    const pre = window.open("about:blank", "_blank");
    try {
      tgFallback = !(await shareTripTelegram(d.share, d.shareText, d.share.url ?? location.href, pre));
    } catch {
      tgFallback = true;
    } finally {
      tgBusy = false;
      tgSent = true;
    }
  }
  async function reroute() { await app.rerouteTrip(); }
</script>

{#if f}
  <section class="follow-card" class:behind={app.stack.length > 0} aria-label="Ακολουθείς τη διαδρομή" data-camera={f.camera ? "on" : "off"}
    data-step={arrived ? "arrived" : String(shown + 1)} data-preview={f.preview == null ? "0" : "1"}>
    {#if reminded && app.tripReminded}
      <div class="reminded" role="alert">
        <span><Bell /> Ώρα να ξεκινήσεις! {app.tripReminded.text}</span>
        <button type="button" class="link" onclick={() => app.clearTripReminded()}>Εντάξει</button>
      </div>
    {/if}
    <div class="fhead">
      <div class="fwhat">
        <span class="fprog">{n ? `Βήμα ${arrived ? n : shown + 1} από ${n}` : "Τέλος διαδρομής"}{#if f.preview != null}<span class="fbadge">Προεπισκόπηση</span>{/if}</span>
        <b class="ftitle">{title}</b>
      </div>
      {#if n}
        <span class="fnav">
          <button type="button" class="fbtn" aria-label="Δες το προηγούμενο βήμα" title="Προηγούμενο" disabled={viewPos <= 0} onclick={() => browse(viewPos - 1)}>‹</button>
          <button type="button" class="fbtn" aria-label="Δες το επόμενο βήμα" title="Επόμενο" disabled={viewPos + 1 >= n} onclick={() => browse(viewPos + 1)}>›</button>
        </span>
      {/if}
    </div>
    <small class="fdetail">{detail}</small>
    {#if rideNow?.atStop}
      <div class="alight now" role="alert">Κατέβα τώρα: {rideNow.targetName}</div>
    {:else if rideNow && rideNow.p.stopsLeft === 1}
      <div class="alight" role="alert">Επόμενη στάση: {rideNow.targetName}</div>
    {/if}
    {#if rideNow}
      <div class="rprogress" role="status">
        <span>Επόμενη στάση: {rideNow.nextName}</span>
        <span>{rideNow.p.stopsLeft} {rideNow.p.stopsLeft === 1 ? "στάση" : "στάσεις"} ακόμη</span>
        <span>~{rideNow.etaMin}′</span>
      </div>
    {/if}
    {#if app.tripRerouteBusy}<small class="fdetail" role="status">Εκτός διαδρομής · αναζήτηση νέας διαδρομής…</small>{/if}
    {#if app.tripRerouteError}<small class="fdetail" role="alert">{app.tripRerouteError}</small>{/if}
    {#if app.tripRerouteUndo}
      <div class="reroute-undo" role="status"><span>Νέα διαδρομή από τη θέση σου</span><button type="button" class="link" onclick={() => app.undoTripReroute()}>Αναίρεση</button></div>
    {/if}
    {#if showBack}
      <button type="button" class="fpill" onclick={backToNow}>Προεπισκόπηση · Επιστροφή στο τρέχον</button>
    {/if}
    {#if nextTitle}<small class="fnext" title={nextTitle}>Μετά: {nextTitle}</small>{/if}
    {#if remindOn}<small class="fdetail fset"><Bell /> {remindCopy}</small>{/if}
    <div class="fbar">
      {#if !arrived && f.preview == null}
        <button type="button" class="fgo" onclick={advance}>Επόμενο βήμα</button>
      {/if}
      <button type="button" class="fbtn all" aria-expanded={more} onclick={() => (more = !more)}>{more ? "Λιγότερα" : "Περισσότερα"}</button>
      <button type="button" class="fbtn stop" onclick={() => app.stopTripFollow()}>Σταμάτα</button>
    </div>
    {#if more}
      <div class="fmore">
        {#if !arrived && f.preview == null}
          <button type="button" class="fbtn reroute" disabled={app.tripRerouteBusy || !app.myPos || !app.browserOnline} onclick={reroute}>Νέα διαδρομή από εδώ</button>
          <small class="fdetail">{app.myPos ? "Ξαναψάχνει τον δρόμο από εκεί που είσαι τώρα." : "Χρειάζεται τη θέση σου."}</small>
        {/if}
        <button type="button" class="fbtn" onclick={() => app.openTripSteps()}>Όλα τα βήματα</button>
        <div class="factions">
          <label class="fremind">
            <span class="ftxt"><b>Πες μου πότε να ξεκινήσω</b><small>{remindCopy}</small></span>
            <input type="checkbox" class="tog" checked={remindOn} aria-label="Πες μου πότε να ξεκινήσω"
              onchange={e => toggleRemind(e.currentTarget.checked)} />
          </label>
          <div class="ftg">
            <span class="ftxt"><b>Στείλε το στο Telegram</b><small>{tgBusy ? "Άνοιγμα Telegram…" : tgSent ? `Άνοιξε το Telegram · Ξεκίνα στις ${f.share.depart}` : "Η διαδρομή και η ώρα έναρξης."}</small></span>
            <button type="button" class="fbtn" disabled={tgBusy} data-via={tgSent ? (tgFallback ? "share" : "bot") : undefined}
              onclick={sendTelegram}>Στείλε το στο Telegram</button>
          </div>
        </div>
      </div>
    {/if}
  </section>
{/if}

<style>
  .follow-card { position: fixed; z-index: 8; left: 50%; bottom: calc(12px + env(safe-area-inset-bottom)); translate: -50% 0;
    display: flex; flex-direction: column; gap: 5px; width: min(440px, calc(100% - 24px)); max-height: calc(100dvh - 84px);
    overflow-y: auto; box-sizing: border-box; padding: 12px 14px; border: 1px solid var(--border); border-radius: 16px;
    background: var(--panel); -webkit-backdrop-filter: blur(16px); backdrop-filter: blur(16px); box-shadow: var(--shadow);
    color: var(--fg); font-size: 13px; }
  @media (min-width: 720px) { .follow-card { bottom: 24px; } }
  @media (max-width: 719px) { .follow-card { width: calc(100% - 16px); bottom: calc(10px + env(safe-area-inset-bottom)); padding: 8px 10px; } }
  @media (max-width: 719px) { .follow-card.behind { display: none; } }   /* an open card has the foot of the screen */
  .fhead { display: flex; align-items: center; gap: 8px; }
  .fwhat { display: flex; flex-direction: column; min-width: 0; }
  .fprog { color: var(--accent); font-size: 11.5px; font-weight: 700; text-transform: uppercase; letter-spacing: .03em; }
  .fbadge { margin-left: 6px; padding: 1px 7px; border-radius: 999px; background: var(--accent-soft); color: var(--accent); font-size: 11px; font-weight: 700; }
  .ftitle { font-size: 16px; line-height: 1.25; }
  .fdetail { color: var(--muted); font-size: 12px; }
  .rprogress { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; padding: 7px 9px; border: 1px solid var(--border);
    border-radius: 10px; background: var(--surface); font-size: 12.5px; font-weight: 600; font-variant-numeric: tabular-nums; }
  .alight { padding: 7px 10px; border: 1px solid color-mix(in srgb, var(--late-text) 55%, transparent); border-radius: 10px;
    background: color-mix(in srgb, var(--late-text) 12%, transparent); color: var(--late-text); font-size: 13px; font-weight: 700; }
  .alight.now { border-color: var(--bad-text); background: var(--bad-text); color: var(--on-bad); }
  .fpill { align-self: flex-start; min-height: 30px; padding: 0 12px; border: 0; border-radius: 999px; background: var(--accent);
    color: var(--on-accent); font: inherit; font-size: 12px; font-weight: 700; cursor: pointer; }
  .fnext { overflow: hidden; font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
  .fbar { display: flex; gap: 6px; }
  .fbar .fgo { flex: 1; width: auto; }
  .fbar:not(:has(.fgo)) .all { flex: 1; }
  .fnav { display: flex; gap: 4px; margin-left: auto; }
  .fnav .fbtn { width: 40px; padding: 0; font-size: 20px; }
  .fmore { display: flex; flex-direction: column; gap: 5px; padding-top: 5px; border-top: 1px solid var(--border); }
  .fset { display: flex; align-items: center; gap: 5px; }
  .fbtn { display: inline-flex; align-items: center; justify-content: center; flex: none; min-height: 34px; padding: 0 10px;
    border: 1px solid var(--border); border-radius: 10px; background: var(--control); color: var(--fg); font: inherit; font-size: 12.5px;
    font-weight: 600; cursor: pointer; white-space: nowrap; }
  .fbtn:hover:not(:disabled) { background: var(--control-hover); }
  .fbtn:disabled { opacity: .4; cursor: default; }
  .fgo { display: inline-flex; align-items: center; justify-content: center; width: 100%; min-height: 38px; padding: 0 12px;
    border: 0; border-radius: 10px; background: var(--accent); color: var(--on-accent); font: inherit; font-size: 13px; font-weight: 700;
    cursor: pointer; }
  @media (pointer: coarse) { .fbtn, .fgo, .fpill { min-height: 44px; } .fnav .fbtn { width: 44px; } }
  .reroute-undo { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border-radius: 10px; background: var(--accent-soft); }
  .reroute-undo span { flex: 1; }
  .factions { display: flex; flex-direction: column; margin-top: 2px; border: 1px solid var(--border); border-radius: 12px;
    background: var(--surface); overflow: hidden; }
  .fremind, .ftg { display: flex; align-items: center; gap: 10px; min-height: 48px; padding: 5px 10px; box-sizing: border-box; }
  .fremind { cursor: pointer; }
  .ftg { border-top: 1px solid var(--border); cursor: default; }
  .ftxt { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
  .ftxt b { font-size: 12.5px; }
  .ftxt small { color: var(--muted); font-size: 11.5px; }
  .tog { appearance: none; flex: none; position: relative; width: 44px; height: 26px; margin: 0; border-radius: 13px;
    background: var(--border-control); cursor: pointer; transition: background .15s; }
  .tog::after { content: ""; position: absolute; top: 3px; left: 3px; width: 20px; height: 20px; border-radius: 50%;
    background: #fff; box-shadow: 0 1px 2px rgba(0, 0, 0, .3); transition: transform .15s; }
  .tog:checked { background: var(--accent); }
  .tog:checked::after { transform: translateX(18px); }
  .tog:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  @media (prefers-reduced-motion: reduce) { .tog, .tog::after { transition: none; } }
  .ftg .fbtn { width: auto; padding: 0 10px; white-space: nowrap; }
  @media (max-width: 719px) { .ftg { flex-wrap: wrap; } .ftg .fbtn { width: 100%; min-height: 36px; } }
  .reminded { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border-radius: 12px; background: var(--accent);
    color: var(--on-accent); font-size: 12.5px; font-weight: 600; }
  .reminded span { flex: 1; display: inline-flex; align-items: center; gap: 5px; }
  .link { border: 0; background: none; color: inherit; text-decoration: underline; cursor: pointer; font: inherit; }
</style>
