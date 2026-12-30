<script lang="ts" module>
  // Kept across forms: the last choices of how early and how many minutes at the stop.
  const memo = { n: 3, margin: 3 };
</script>

<script lang="ts">
  import type { Snippet } from "svelte";
  import { fetchLines } from "../api";
  import { distM, type Pt } from "../geo";
  import { walkMinutes } from "../leave";
  import { titleCase } from "../nearby";
  import { MAX_LINES } from "../selection";
  import { canPush, startPush, stopPush, type PushRule } from "../push";
  import { stopBack } from "../stops";
  import { encodeAlert, encodeLeave, MAX_N, repDaysLabel, repDaysPhrase, repText, tgStart, tgStartLeave, type Rep } from "../tglink";
  import { loadTripIndex, staleIndex, type BoardAt, type TripIndex } from "../trip";
  import type { AppState } from "../state.svelte";
  import Icon from "./Icon.svelte";

  // A stop alert, set up in one place for the trip planner, a stop's card and a vehicle's next stops: how
  // early (stops before, with the stop that means now), or «Φύγε εγκαίρως» (walk to the stop and a few
  // minutes there before the bus), which lines, then "Ειδοποίησέ με" (web push when the browser has it,
  // else in the page) or "Στο Telegram"; a weekly repeat goes to web push or Telegram. lines: the lines that
  // can be watched, each with its variants and the boarding stop in each (indexes of public/trips.json);
  // ticked: the lines ticked at first (all when not given). label: the boarding stop's name. etaAt: the bus it
  // was opened from, as a Unix time in seconds (for the leave countdown now). extra: fields the caller adds on top.
  let { app, lines, label, ticked, etaAt, extra, onstarted }: {
    app: AppState; lines: { line: string; variants: BoardAt[] }[]; label: string; ticked?: string[];
    etaAt?: number | null; extra?: Snippet; onstarted?: () => void;
  } = $props();

  const ALERT_S = 2 * 3600;
  const NEXT_ALERT_S = 12 * 3600;
  const BOT = "oasa_bus_bot";
  const WALK_KEY = "alertWalkMin";

  // The stop index of the links (the version the bot checks), and whether it is older than the line list.
  let data = $state.raw<{ ix: TripIndex; stale: boolean } | null>(null);
  let failed = $state(false);
  async function load() {
    failed = false;
    try {
      const [ix, ls] = await Promise.all([app.stopIx ? Promise.resolve(app.stopIx) : loadTripIndex(), fetchLines()]);
      data = { ix, stale: staleIndex(ix.v, ls.gtfs_version) };
    } catch { failed = true; }
  }
  load();

  let n = $state(memo.n);
  $effect(() => { memo.n = n; });
  // «Στάσεις πριν» (the old alert) or «Φύγε εγκαίρως» (the app's RuleKind.leave).
  let mode = $state<"stops" | "leave">("stops");
  let margin = $state(memo.margin);
  $effect(() => { memo.margin = margin; });
  let walk = $state<number | null>(null);
  let locating = $state(false);
  let locErr = $state(false);
  const savedWalk = (): number => {
    try {
      const v = Number(localStorage.getItem(WALK_KEY));
      return Number.isInteger(v) && v >= 1 && v <= 60 ? v : 5;
    } catch { return 5; }
  };
  const setWalk = (v: number) => {
    const w = Math.min(60, Math.max(1, Math.round(v)));
    walk = w;
    try { localStorage.setItem(WALK_KEY, String(w)); } catch { /* private mode */ }
  };
  // Όπως στην εφαρμογή: από μια ειδοποίηση, για το πρώτο λεωφορείο· η επιλογή δίνει κάθε λεωφορείο.
  let everyBus = $state(false);
  // The lines left unticked; a new set of lines starts again from `ticked`.
  let off = $state<string[]>([]);
  $effect(() => { const all = lines.map(l => l.line), t = ticked; off = t ? all.filter(l => !t.includes(l)) : []; });
  const targets = $derived(lines.filter(l => !off.includes(l.line)));
  const setTicked = (line: string, on: boolean) => { off = on ? off.filter(l => l !== line) : [...off, line]; };

  // The boarding stop's position [lat, lon], from the first target's variant (`from` is the stop's index).
  const stopPt = $derived.by((): Pt | null => {
    const ix = data?.ix, v = targets[0]?.variants[0];
    const s = ix && v ? ix.s[v.from] : undefined;
    return s ? [s[1], s[2]] : null;
  });

  function locate() {
    if (locating) return;
    const geo = typeof navigator !== "undefined" ? navigator.geolocation : undefined;
    if (!geo) {
      locErr = true;
      setWalk(walk ?? savedWalk());
      return;
    }
    locating = true;
    locErr = false;
    geo.getCurrentPosition(
      p => {
        locating = false;
        const pt = stopPt;
        if (!pt) { setWalk(walk ?? savedWalk()); return; }
        setWalk(walkMinutes(distM([p.coords.latitude, p.coords.longitude], pt)));
      },
      () => {
        locating = false;
        locErr = true;
        if (walk == null) setWalk(savedWalk());
      },
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 60_000 },
    );
  }

  // Where the bus is when the stop alert fires, for one line: the stop n before, when every variant has the same.
  const meaning = $derived.by(() => {
    const t = targets.length === 1 ? targets[0] : undefined, ix = data?.ix;
    if (!t || !ix) return null;
    const names = new Set(t.variants.map(v => stopBack(ix, t.line, v.id, v.i, n)));
    return names.size === 1 ? [...names][0] : null;
  });
  const stopsText = (k: number) => (k === 1 ? "1 στάση πριν" : `${k} στάσεις πριν`);
  // The countdown ticks with the server clock; whole minutes, rounded as the stop row shows them.
  const leftS = $derived(etaAt != null ? etaAt - app.serverNow / 1000 : null);
  const inMin = $derived(walk != null && leftS != null ? Math.round(leftS / 60) - walk - margin : null);
  const clockIn = (mins: number) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Athens", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date(app.serverNow + mins * 60_000)).map(x => [x.type, x.value]));
    return `${p.hour}:${p.minute}`;
  };

  // Athens time, as the bot reads it.
  const nextFive = () => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Athens", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(app.serverNow + 5 * 60_000).map(x => [x.type, x.value]));
    return `${p.hour}:${String(Math.floor(+p.minute / 5) * 5).padStart(2, "0")}`;
  };
  let repDays = $state(0);
  // Hours and minutes as two lists: a time input shows AM/PM on phones set to 12 hours.
  const [h0, m0] = nextFive().split(":").map(Number);
  let repH = $state(h0), repM = $state(m0);
  let repLen = $state(60);
  const rep = $derived.by((): Rep | undefined => (repDays ? { days: repDays, start: repH * 60 + repM, len: repLen } : undefined));
  // The alert payload: one-off or, with a weekly repeat, the "2" link (tglink.ts); leave uses the 5/6 links.
  const payload = $derived(data && !data.stale && (!repDays || rep)
    ? mode === "leave"
      ? walk != null ? encodeLeave(data.ix, walk, margin, targets, repDays ? rep : undefined) : null
      : encodeAlert(data.ix, n, targets, repDays ? rep : undefined)
    : null);
  // The start parameter: the city's prefix (none in Athens) and the payload (tglink.ts).
  const tgPayload = $derived(data && !data.stale && (!repDays || rep)
    ? mode === "leave"
      ? walk != null ? tgStartLeave(app.cityId, data.ix, walk, margin, targets, repDays ? rep : undefined) : null
      : tgStart(app.cityId, data.ix, n, targets, rep)
    : null);
  // Telegram only where the bot reads the city's links (cities.ts).
  const tg = $derived(app.cityInfo.telegram);
  const tgLink = $derived(tg && tgPayload ? `https://t.me/${BOT}?start=${tgPayload}` : null);

  const canNotify = typeof Notification !== "undefined";
  const pushable = canPush();
  // iPhones give web push only to a web app opened from the Home Screen.
  const iosTab = typeof navigator !== "undefined" && (/iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) &&
    !matchMedia("(display-mode: standalone)").matches && !(navigator as { standalone?: boolean }).standalone;

  let err = $state<string | null>(null);
  let closed = false;
  $effect(() => () => { closed = true; });
  // One alert at a time: a second tap while the first waits (permission, server) does nothing.
  let pushing = $state(false);
  async function alertMe() {
    if (pushing) return;
    pushing = true;
    try { await start(); } finally { pushing = false; }
  }
  // The permission prompt comes first, from the tap itself (browsers ignore it later).
  async function start() {
    const d = data, t = targets, p = payload, eb = everyBus, isRep = !!repDays, r = rep;
    const isLeave = mode === "leave";
    const w = walk;
    if (!d || !t.length || (isRep && (!p || !r)) || (isLeave && w == null)) return;
    if (canNotify && Notification.permission === "default") await Notification.requestPermission().catch(() => {});
    // Registered before the alert starts: phones show notifications only through it.
    const reg = await navigator.serviceWorker?.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => null);
    if (closed || t !== targets || mode !== (isLeave ? "leave" : "stops") || w !== walk) return;   // the choice changed while the browser asked
    err = null;
    const rule: PushRule | undefined = isLeave && w != null
      ? { mode: "minutes", n: w + margin, kind: "leave", marginMin: margin, fallbackWalkMin: w, dynamicWalk: true } : undefined;
    let push: { id: string; until: number | null } | null = null;
    if (reg && p && canPush() && Notification.permission === "granted") {
      const ready = await Promise.race([navigator.serviceWorker.ready, new Promise<null>(r => setTimeout(r, 5000, null))]);
      push = ready && (await startPush(ready, p, app.cityInfo.id, eb, rule));
      if (closed || t !== targets || p !== payload || eb !== everyBus || w !== walk) { if (push) void stopPush(push.id, push.until === null); return; }
      if (!push) err = isRep ? "Ο server ειδοποιήσεων δεν απάντησε. Δοκίμασε ξανά σε λίγο."
        : "Η ειδοποίηση δουλεύει μόνο με τη σελίδα ανοιχτή: ο server ειδοποιήσεων δεν απάντησε.";
    }
    // A weekly alert runs on the server: without push it cannot run in the page.
    if (isRep && !push) {
      if (!err) err = "Ο server ειδοποιήσεων δεν απάντησε. Δοκίμασε ξανά σε λίγο.";
      return;
    }
    // In the page the alert follows the lines on the map: put them there, as many as fit.
    if (!push) {
      const add = t.map(l => l.line).filter(l => !app.selected.includes(l)).slice(0, MAX_LINES - app.selected.length);
      for (const l of add) app.toggleLine(l);
      if (!t.some(l => app.selected.includes(l.line))) {
        err = `Έως ${MAX_LINES} γραμμές στον χάρτη: βγάλε μία για να έρθει η ειδοποίηση εδώ${tg ? ", ή διάλεξε Telegram" : ""}.`;
        return;
      }
    }
    const ix = d.ix;
    const until = push ? push.until ?? 0 : Math.floor(app.serverMs() / 1000) + (etaAt == null ? NEXT_ALERT_S : ALERT_S);
    app.setAlert({
      n: isLeave ? w! + margin : n, until, label, everyBus: eb, ...(isRep && r ? { rep: r } : {}),
      ...(isLeave ? { kind: "leave" as const, marginMin: margin, walkMin: w!, ...(stopPt && { at: stopPt }) } : {}),
      lines: t.map(l => ({ line: l.line, variants: l.variants.map(v => ({ id: v.id, i: v.i, name: ix.s[v.from][0] })) })),
      ...(push ? { push: push.id } : {}) });
    onstarted?.();
  }
</script>

<div class="form">
  {@render extra?.()}
  {#if failed}
    <p class="warn">Δεν φόρτωσαν οι στάσεις. <button type="button" class="link" onclick={load}>Ξανά</button></p>
  {:else if !data}
    <p class="note">Φόρτωση…</p>
  {:else if data.stale}
    <p class="note">Ειδοποίηση: όχι με παλιά δεδομένα στάσεων.</p>
  {:else}
    <div class="modes" role="group" aria-label="Τρόπος ειδοποίησης">
      <button type="button" aria-pressed={mode === "stops"} onclick={() => (mode = "stops")}>Στάσεις πριν</button>
      <button type="button" aria-pressed={mode === "leave"} onclick={() => (mode = "leave")}>Φύγε εγκαίρως</button>
    </div>
    {#if mode === "stops"}
      <div class="step" role="group" aria-label="Πόσες στάσεις πριν">
        <button type="button" class="pm" aria-label="Μία στάση λιγότερη" disabled={n <= 1} onclick={() => n--}>−</button>
        <p class="num" aria-live="polite"><b>{n}</b><small>{n === 1 ? "στάση πριν" : "στάσεις πριν"}</small></p>
        <button type="button" class="pm" aria-label="Μία στάση περισσότερη" disabled={n >= MAX_N} onclick={() => n++}>+</button>
      </div>
      {#if meaning}
        <div class="mean"><small>Τώρα αυτό σημαίνει</small>
          <p>όταν είναι στο <b>{meaning}</b>, {stopsText(n)}</p></div>
      {/if}
    {:else}
      {#if walk == null}
        <div class="leave-box">
          <b>Πόσο απέχεις από τη στάση;</b>
          <p>Με τη θέση σου υπολογίζεται πόσο περπατάς ως τη στάση και πότε να ξεκινήσεις, για να είσαι εκεί έγκαιρα. Η θέση μένει στο κινητό.</p>
          <button type="button" class="loc" disabled={locating} onclick={locate}>
            <Icon name="near" size={15} /> {locating ? "Αναζήτηση θέσης…" : "Χρήση της θέσης μου"}
          </button>
        </div>
      {:else}
        {#if inMin != null}
          <p class="countdown" aria-live="polite">{inMin <= 0 ? "Φύγε τώρα" : `Φύγε σε ${inMin}′`}</p>
          <p class="leave-sub">
            {[inMin > 0 ? `στις ${clockIn(inMin)}` : inMin < 0 ? "μάλλον δεν προλαβαίνεις αυτό" : null,
              `περπάτημα ${walk}′ ως ${titleCase(label)}`].filter(Boolean).join(" · ")}
          </p>
        {/if}
        <div class="leave-ctl">
          <span class="lbl">Θέλω να είμαι στη στάση</span>
          <div class="margins" role="group" aria-label="Πόσο πριν φτάσω στη στάση">
            {#each [1, 3, 5, 10] as m (m)}
              <button type="button" class="margin" aria-pressed={margin === m} onclick={() => (margin = m)}>{m}′ πριν</button>
            {/each}
          </div>
          <div class="walkrow">
            <span class="lbl">Περπάτημα</span>
            <button type="button" class="pm sm" aria-label="Ένα λεπτό λιγότερο" disabled={(walk ?? 0) <= 1} onclick={() => setWalk((walk ?? 1) - 1)}>−</button>
            <b class="walkval" aria-live="polite">{walk}′</b>
            <button type="button" class="pm sm" aria-label="Ένα λεπτό περισσότερο" disabled={(walk ?? 0) >= 60} onclick={() => setWalk((walk ?? 0) + 1)}>+</button>
          </div>
        </div>
        <p class="note">Αν το λεωφορείο αργήσει, σου λέμε να φύγεις αργότερα: ο χρόνος διορθώνεται με κάθε νέα θέση του λεωφορείου.</p>
      {/if}
      {#if locErr}<p class="warn" role="status">Δεν βρέθηκε η θέση σου (άδεια ή GPS). Βάλε τον χρόνο περπατήματος με το χέρι.</p>{/if}
    {/if}
    {#if lines.length > 1 || off.length}
      <fieldset>
        <legend>Γραμμές</legend>
        {#each lines as l (l.line)}
          <label class="ln" style:--c={app.lineColor(l.line).bg}>
            <input type="checkbox" checked={!off.includes(l.line)} onchange={e => setTicked(l.line, e.currentTarget.checked)} /><b>{l.line}</b>
          </label>
        {/each}
      </fieldset>
    {/if}
    <label class="every">
      <input type="checkbox" bind:checked={everyBus} />
      <span><b>Για κάθε λεωφορείο</b><small>Σε σελίδα και push. Στο Telegram έρχονται όλα· αλλιώς μία ειδοποίηση, για το πρώτο.</small></span>
    </label>
    {#if tg || pushable}<button type="button" class="rep" aria-expanded={!!repDays} onclick={() => (repDays = repDays ? 0 : 31)}>
      <span aria-hidden="true">⟳</span> Επανάληψη<span class="chev" aria-hidden="true">{repDays ? "▾" : "›"}</span></button>{/if}
    {#if repDays}
      <label>Μέρες
        <select bind:value={repDays}>
          <option value={31}>{repDaysLabel(31)}</option>
          <option value={127}>{repDaysLabel(127)}</option>
          <option value={96}>{repDaysLabel(96)}</option>
        </select>
      </label>
      <fieldset class="rep-time">
        <legend>Από</legend>
        <select class="hm" bind:value={repH} aria-label="Ώρα">{#each { length: 24 }, h (h)}<option value={h}>{String(h).padStart(2, "0")}</option>{/each}</select><span aria-hidden="true">:</span><select
          class="hm" bind:value={repM} aria-label="Λεπτά">{#each { length: 12 }, k (k)}<option value={k * 5}>{String(k * 5).padStart(2, "0")}</option>{/each}</select>
        <span aria-hidden="true">για</span>
        <select bind:value={repLen} aria-label="Διάρκεια">{#each [[30, "½ ώρα"], [60, "1 ώρα"], [90, "1½ ώρα"], [120, "2 ώρες"]] as const as [m, t] (m)}<option value={m}>{t}</option>{/each}</select>
      </fieldset>
    {/if}
    <div class="go">
      {#if !repDays}
        <button type="button" class="main" disabled={!targets.length || (mode === "leave" && walk == null) || pushing} onclick={alertMe}>
          {pushing ? "…" : mode === "leave" ? "Πες μου πότε να φύγω" : `Ειδοποίησέ με ${stopsText(n)}`}</button>
        {#if tgLink}<a class="tg" href={tgLink} target="_blank" rel="noopener">ή στο Telegram</a>{/if}
      {:else}
        {#if pushable}
          <button type="button" class="main" disabled={!targets.length || !payload || (mode === "leave" && walk == null) || pushing} onclick={alertMe}>{pushing ? "…" : `Ειδοποίησέ με ${repDaysPhrase(repDays)}`}</button>
        {/if}
        {#if tgLink}
          <a class={pushable ? "tg" : "main"} href={tgLink} target="_blank" rel="noopener">Στο Telegram, {repDaysPhrase(repDays)}</a>
        {/if}
        {#if !payload && targets.length && !(mode === "leave" && walk == null)}<small class="warn">Διάλεξε ώρα έναρξης, ώστε να τελειώνει ως τα μεσάνυχτα.</small>
        {:else if !pushable && !tgLink && targets.length}<small class="warn">Η επανάληψη θέλει ειδοποιήσεις ή Telegram.</small>{/if}
      {/if}
    </div>
    {#if err}<p class="warn" role="status">{err}</p>{/if}
    {#if repDays}
      <p class="note">{#if rep && rep.start + rep.len <= 1440}{repText(rep)}.{/if}
        {#if pushable}Με ειδοποίηση: και με κλειστή σελίδα.{/if}
        {#if tg}Στο Telegram (@{BOT}): σου γράφει μόνο σε αυτές τις ώρες· /list δείχνει τις ειδοποιήσεις σου και τις σταματάει.{/if}</p>
    {:else if etaAt == null}
      <p class="note">Θα ειδοποιηθείς μόλις πλησιάσει το επόμενο δρομολόγιο · ισχύει έως 12 ώρες.
        {#if canPush()}Και με κλειστή σελίδα ή κλειδωμένη οθόνη.
        {:else}Όσο η σελίδα είναι ανοιχτή{canNotify ? "" : ", μόνο μέσα στη σελίδα"}.{tg ? " Στο Telegram και με κλειδωμένη οθόνη." : ""}{/if}</p>
    {:else}
      <p class="note">Ισχύει για 2 ώρες,
        {#if canPush()}και με κλειστή σελίδα ή κλειδωμένη οθόνη.
        {:else}όσο η σελίδα είναι ανοιχτή{canNotify ? "" : ", μόνο μέσα στη σελίδα"}.{tg ? " Στο Telegram και με κλειδωμένη οθόνη." : ""}{/if}</p>
    {/if}
    {#if iosTab && !repDays}
      <p class="note">iPhone, για ειδοποίηση εδώ με κλειδωμένη οθόνη: Κοινοποίηση → «Προσθήκη στην οθόνη Αφετηρίας», και άνοιξε τον χάρτη από το εικονίδιο.</p>
    {/if}
  {/if}
</div>

<style>
  .form { display: flex; flex-direction: column; gap: 8px; margin-top: 4px; font-size: 13px; }
  .form > label { display: flex; align-items: center; gap: 8px; color: var(--muted); }
  .form > label.every { align-items: flex-start; color: var(--fg); cursor: pointer; }
  .every input { margin: 2px 0 0; accent-color: var(--accent); }
  .every span { display: flex; flex-direction: column; }
  .every small { color: var(--muted); font-size: 12px; }
  .form > label select { flex: 1; min-width: 0; }
  fieldset { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 0; padding: 0; border: 0; }
  legend { float: left; margin-right: 2px; color: var(--muted); }
  .rep-time { flex-wrap: nowrap; gap: 8px; color: var(--muted); }
  .rep-time legend { margin-right: 0; }
  .rep-time select { flex: 1; min-width: 0; }
  .rep-time select.hm { flex: none; font-variant-numeric: tabular-nums; }
  .ln { display: inline-flex; align-items: center; gap: 4px; min-height: 30px; padding: 0 8px; border: 2px solid var(--c);
    border-radius: 12px; font-size: 12px; cursor: pointer; }
  .ln input { margin: 0; accent-color: var(--c); }
  .modes { display: flex; padding: 2px; border-radius: 9px; background: var(--control); }
  .modes button { flex: 1; min-height: 34px; padding: 0 8px; border: 0; border-radius: 7px; background: none; color: var(--fg);
    font: inherit; font-size: 13px; cursor: pointer; }
  .modes button[aria-pressed="true"] { background: var(--bg); font-weight: 600; box-shadow: 0 1px 3px rgba(0, 0, 0, .18); }
  .step { display: flex; align-items: center; justify-content: center; gap: 24px; margin: 4px 0 0; }
  .pm { width: 48px; height: 48px; border: 0; border-radius: 50%; background: var(--control); color: var(--fg);
    font-size: 24px; line-height: 1; cursor: pointer; }
  .pm.sm { width: 36px; height: 36px; font-size: 20px; }
  .pm:disabled { opacity: .35; cursor: default; }
  .num { display: flex; flex-direction: column; align-items: center; min-width: 96px; margin: 0; }
  .num b { font-size: 44px; line-height: 1; font-weight: 700; font-variant-numeric: tabular-nums; }
  .num small { color: var(--muted); font-size: 13px; }
  .mean { padding: 10px 12px; border-radius: 12px; background: var(--control); }
  .mean small { display: block; color: var(--muted); font-size: 12px; font-weight: 600; }
  .mean p { margin: 2px 0 0; font-size: 14px; }
  .leave-box { padding: 12px; border-radius: 12px; background: var(--control); }
  .leave-box b { font-size: 15px; }
  .leave-box p { margin: 4px 0 10px; font-size: 13px; line-height: 1.35; color: var(--muted); }
  .loc { display: inline-flex; align-items: center; gap: 6px; min-height: 38px; padding: 0 14px; border: 0; border-radius: 19px;
    background: var(--accent-soft); color: var(--accent); font: inherit; font-size: 13px; font-weight: 600; cursor: pointer; }
  .loc:disabled { opacity: .6; cursor: default; }
  .countdown { margin: 4px 0 0; font-size: 38px; font-weight: 700; line-height: 1.05; }
  .leave-sub { margin: 2px 0 0; font-size: 14px; color: var(--muted); }
  .leave-ctl { display: flex; flex-direction: column; gap: 6px; margin-top: 8px; }
  .lbl { color: var(--muted); font-size: 13px; font-weight: 600; }
  .margins { display: flex; gap: 6px; }
  .margin { flex: 1; min-height: 34px; padding: 0 4px; border: 1px solid var(--border); border-radius: 17px; background: var(--surface);
    color: var(--fg); font: inherit; font-size: 12.5px; cursor: pointer; }
  .margin[aria-pressed="true"] { border-color: var(--accent); background: var(--accent); color: var(--on-accent); font-weight: 600; }
  .walkrow { display: flex; align-items: center; gap: 8px; }
  .walkrow .lbl { flex: 1; }
  .walkval { min-width: 34px; text-align: center; font-size: 16px; font-variant-numeric: tabular-nums; }
  .rep { display: flex; align-items: center; gap: 8px; min-height: 40px; padding: 0 2px; border: 0; background: none; color: var(--fg);
    font: inherit; font-size: 14px; font-weight: 600; text-align: left; cursor: pointer; }
  .rep .chev { margin-left: auto; color: var(--muted); }
  .go { display: flex; flex-direction: column; align-items: stretch; gap: 6px; }
  .main { display: grid; place-items: center; min-height: 46px; padding: 0 16px; border: 0; border-radius: 23px; background: var(--fg);
    color: var(--bg); font: inherit; font-size: 15px; font-weight: 600; text-decoration: none; cursor: pointer; }
  .main:disabled { opacity: .5; cursor: default; }
  .tg { align-self: center; color: var(--accent); font-size: 13px; font-weight: 600; }
  select { min-height: 34px; padding: 0 6px; border: 1px solid var(--border-control); border-radius: 8px; background: var(--control);
    color: var(--fg); font-size: 16px; }
  .note { display: block; margin: 0; color: var(--muted); font-size: 12px; }
  .warn { margin: 0; color: var(--late-text); }
  .link { border: 0; background: none; color: var(--accent); text-decoration: underline; cursor: pointer; font-size: inherit; }
</style>
