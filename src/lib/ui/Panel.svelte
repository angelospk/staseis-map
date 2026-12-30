<script lang="ts">
  import { tick } from "svelte";
  import { MediaQuery } from "svelte/reactivity";
  import { directionGroups, focusGroup, otherDirection } from "../directions";
  import { muniPlaces } from "../finder";
  import { clock, duration, fmtMinutes } from "../format";
  import { leaveCountdownText } from "../leave";
  import { repText } from "../tglink";
    import { STALE_S, type AppState } from "../state.svelte";
  import Bell from "./Bell.svelte";
  import BottomBar from "./BottomBar.svelte";
  import { hasLiveQuality } from "../liveQuality";
  import Icon from "./Icon.svelte";
  import LinePicker from "./LinePicker.svelte";
  import ModalSheet from "./ModalSheet.svelte";
  import RadioGroup from "./RadioGroup.svelte";
  import StatusBanner from "./StatusBanner.svelte";
  import Tooltip from "./Tooltip.svelte";
  import { strikes } from "../disruptions";
  import type { DisplayMode } from "../simple";

  let { app }: { app: AppState } = $props();

  // The panel starts compact, on a phone and a desktop alike (B10): the map matters more; the stats are a tap away.
  let collapsed = $state(true);
  // One popover at a time, opened from the buttons on the right: the map menu, what the symbols mean, or the
  // trip planner (loaded on first open). The idea box is in the ⓘ sheet (B10).
  let pop = $state<"layers" | "help" | "trip" | null>(null);
  // On a phone a popover covers the panel: what it covers cannot be reached by the keyboard either.
  const narrow = new MediaQuery("(max-width: 719px)");
  let tripButton: HTMLButtonElement | undefined = $state();
  let layersButton: HTMLButtonElement | undefined = $state();
  let helpButton: HTMLButtonElement | undefined = $state();
  let foldButton: HTMLButtonElement | undefined = $state();
  let focusOpen = $state(false);   // the direction rows of several lines, under their one summary row
  // The bar shrinks to its chips and buttons when nothing is open under it.
  const compact = $derived(collapsed);

  // Focus returns to the button that opened a popover.
  async function refocus(p: "layers" | "help" | "trip") {
    await tick();
    ({ layers: layersButton, help: helpButton, trip: tripButton })[p]?.focus();
  }
  const closeTrip = () => { pop = null; void refocus("trip"); };
  // While the planner page is open, a tap on the bare map closes it (and clears its route via its unmount cleanup).
  $effect(() => {
    app.closePlanner = () => { if (pop !== "trip") return; pop = null; void refocus("trip"); };
    app.openPanel = (p) => {
      pop = p;
      if (p === "layers") { app.loadMetro(); app.loadMunicipal(); }
    };
    return () => { app.closePlanner = () => {}; app.openPanel = () => {}; };
  });
  $effect(() => { app.plannerOpen = pop === "trip"; });
  // Closing the planner ends its wait for a point on the map.
  $effect(() => { if (pop !== "trip") app.mapPick = null; });
  const toggle = (p: "layers" | "help" | "trip") => {
    pop = pop === p ? null : p;
    if (pop !== "layers") return;
    app.loadMetro();   // again, if the first load failed
    app.loadMunicipal();   // the «Δημοτικά» switch shows once its data is there
  };

  // «Οδηγίες εδώ» in the search modal: the trip planner opens and takes the place as its end.
  $effect(() => { if (app.tripTo || app.tripFrom || app.tripBoth || app.tripPlannerDetail) pop = "trip"; });
  // While a trip is followed on the map, its own overlay replaces the planner.
  $effect(() => { if (app.tripFollow && pop === "trip") pop = null; });

  // The chevron: opens and closes the dropdown.
  function fold() {
    collapsed = !collapsed;
  }
  // A press anywhere outside the panel folds it: the map matters more. The trip planner stays open while the map is used.
  function dismiss(e: PointerEvent) {
    if (pop === "trip" || (e.target as Element | null)?.closest?.(".panel, .rail, .popwrap")) return;
    collapsed = true;
    pop = null;
  }
  // Escape: a popover first, then the dropdown (when focus is in it; the search closes its own list).
  function onEscape(e: KeyboardEvent) {
    if (e.key !== "Escape") return;
    if (app.mapPick) { e.preventDefault(); e.stopPropagation(); app.mapPick = null; return; }
    if (pop === "trip") {
      // Inside the planner it handles Escape itself (back to the list, else close).
      if ((e.target as Element | null)?.closest?.(".trip, .popwrap.planner")) return;
      pop = null;
      e.stopPropagation();
      void refocus("trip");
    } else if (pop) {
      const p = pop;
      pop = null;
      e.stopPropagation();
      void refocus(p);
    } else if (!collapsed && (e.target as Element | null)?.closest?.("#panel-body")) {
      collapsed = true;
      e.stopPropagation();
      void tick().then(() => foldButton?.focus());
    }
  }

  const cityAge = $derived(app.city ? Math.max(0, app.serverTick / 1000 - app.city.updated_at) : null);
  const cityMissing = $derived(app.cityState === "unknown");
  // A citybus.gr city whose buses send no position (citybus.ts): no vehicles, no delays, only the timetable.
  const timetableOnly = $derived(app.cityInfo.service === "timetable");

  // "040: μόνο → ΣΥΝΤΑΓΜΑ" for every line shown in one direction.
  const focused = $derived(Object.entries(app.focus).map(([line, variants]) => {
    const groups = app.statics[line] ? directionGroups(app.statics[line]) : [];
    const g = focusGroup(groups, variants);
    return { line, to: g?.to ?? "μία κατεύθυνση", other: otherDirection(groups, variants) };
  }));

  // Shown only while something is wrong: no data yet, or none for a while.
  const badge = $derived.by(() => {
    const city = !app.selected.length && app.cityOn && !cityMissing;
    if (!app.selected.length && !city) return null;
    const age = city ? cityAge : app.oldestAge;
    if (age == null) return { cls: "", text: "Σύνδεση…" };
    if (age > STALE_S) return { cls: "stale", text: "Χωρίς ενημέρωση" };
    return null;
  });

  $effect(() => { if (focused.length < 2) focusOpen = false; });


  // A strike today (/v2/alerts, urgent): one line under the bar until the user closes it.
  const strike = $derived(strikes(app.disruptions, app.serverMinute, app.closedStrikes)[0]);

  const oldest = $derived.by(() => {
    const ts = app.selected.flatMap(l => (app.live[l] ? [app.live[l].updated_at] : []));
    return ts.length ? Math.min(...ts) : null;
  });

  // «Προβολή» in the settings: close the page and focus where the mode now lives (header radio in
  // Simple, the settings button on the map in Advanced).
  async function setDisplayMode(m: DisplayMode) {
    if (m === app.displayMode) return;
    app.setDisplayMode(m);
    pop = null;
    await tick();
    if (m === "simple") document.querySelector<HTMLButtonElement>(".simple-shell .mode-seg [role=\"radio\"][aria-checked=\"true\"]")?.focus();
    else layersButton?.focus();
  }
  // Rows of «Σχετικά» that only a mounted MapView hears (its ⓘ sheet). In Simple the map is mounted first.
  async function openInfo(kind: "news" | "sources") {
    pop = null;
    if (app.simple) { app.simpleMap = true; await tick(); }
    dispatchEvent(new CustomEvent("openinfo", { detail: kind }));
  }
  async function openFeedback() {
    pop = null;
    if (app.simple) { app.simpleMap = true; await tick(); }
    dispatchEvent(new Event("openfeedback"));
  }
</script>

<!-- Escape is handled in capture, before the info card's handler. The trip planner stays open while the map is
     used; it closes itself (×, Escape). -->
<svelte:document onpointerdown={dismiss} />
<svelte:window onclick={e => { if (pop && pop !== "trip" && !(e.target as Element).closest?.(".pop, .tool, .settings-btn")) pop = null; }}
  onkeydowncapture={onEscape} />

{#if !app.simple}
<section class="panel" class:compact aria-label="Πίνακας ελέγχου">
  <!-- Always shown: the picked lines, the search, and the chevron. The map buttons are on the right (.rail). -->
  <div class="bar">
    <LinePicker {app} expanded={!collapsed} onsearch={() => (app.finder = "all")} {tail} />
  </div>

  {#if strike}
    <div class="strike" role="note">
      <a href={strike.url} target="_blank" rel="noopener" title={strike.title} aria-label="{strike.title}. Ανοίγει σε νέα καρτέλα"><Icon name="warn" size={14} /> {strike.title} <span aria-hidden="true">›</span></a>
      <button type="button" aria-label="Κλείσιμο ειδοποίησης απεργίας" onclick={() => app.closeStrike(strike.id)}><Icon name="close" size={14} /></button>
    </div>
  {/if}

  <!-- Favourites only (B7): what the map shows, as a two-way switch. -->
  {#if app.favorites.length}
    <div class="favseg" role="group" aria-label="Τι δείχνει ο χάρτης">
      <button type="button" aria-pressed={app.favOnly} title="Μόνο οι αγαπημένες γραμμές στον χάρτη" onclick={() => app.setFavOnly(true)}><Icon name="star-filled" size={14} /> Αγαπημένα</button>
      <button type="button" aria-pressed={!app.favOnly} title="Όλα τα λεωφορεία στον χάρτη" onclick={() => app.setFavOnly(false)}>Όλα</button>
    </div>
  {:else if !app.favHintSeen && !app.selected.length && !app.linked}
    <!-- Not under the chips, nor on a shared link: on a phone that row would cover the map. -->
    <div class="favpill" role="note">
      <span>Με <Icon name="star" size={13} label="αστέρι" /> βλέπεις μόνο τις δικές σου</span>
      <button type="button" aria-label="Κλείσιμο υπόδειξης" onclick={() => app.dismissFavHint()}><Icon name="close" size={14} /></button>
    </div>
  {/if}

  <!-- The dropdown: the tools, then what the picked lines are doing. -->
  {#if !collapsed}
  <div id="panel-body">
    <div class="tools">
      {#if badge}
        <span class="badge {badge.cls}" title="Ανανέωση μόλις ο διακομιστής έχει νέα δεδομένα (περίπου κάθε 30 δευτερόλεπτα)">
          <i></i><span>{badge.text}</span>
        </span>
      {/if}
    </div>

    {#if !app.selected.length && !(app.cityOn && !cityMissing)}
      <div class="muted">Διάλεξε έως 5 γραμμές για να δεις τα οχήματα ζωντανά.</div>
    {/if}

    {#if timetableOnly}
      <p class="ttonly"><b>Μόνο πρόγραμμα</b> Χωρίς οχήματα στον χάρτη. Πάτα μια στάση για τις ώρες.</p>
    {:else}
    {#if app.selected.length || (app.cityOn && app.city)}
      <div class="stats">
        <div><b>{app.stats.vehicles}</b><span>οχήματα</span></div>
        <div><b>{app.stats.matched}</b><span>με δρομολόγιο</span></div>
        <div>
          <b>{#if app.stats.median == null}–{:else}{fmtMinutes(app.stats.median)} <small>λεπτά</small>{/if}</b>
          <span>διάμεση καθυστ.</span>
        </div>
      </div>
    {/if}

    <div class="legend">
      <span class="lead">Καθυστέρηση:</span>
      <span><i class="ontime"></i>έως 2′ ή νωρίτερα</span><span><i class="late1"></i>2–5′</span>
      <span><i class="late2"></i>5–10′</span><span><i class="late3"></i>πάνω από 10′</span>
      <span><i class="none"></i>χωρίς δρομολόγιο</span>
      {#if app.ageMode !== "never"}<span><b class="age">24″</b>πριν από τόσο ήρθε η θέση</span>{/if}
    </div>
    {/if}
    {#if app.trainsOn && app.cityInfo.rail}
      <!-- The marker shapes (B3): the colour of a bus is its delay; a train's is its line's. -->
      <div class="legend shapes">
        <span><svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><circle cx="6" cy="6" r="5" fill="var(--ontime)" /></svg>λεωφορείο</span>
        <span><svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><rect x="1" y="1" width="10" height="10" rx="2.5" fill="#7E57C2" /></svg>προαστιακός (GPS)</span>
        <span><svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><rect x="1.5" y="1.5" width="9" height="9" rx="2.5" fill="#fff" stroke="#e30613" stroke-width="3" /></svg>μετρό, τραμ (από πρόγραμμα)</span>
      </div>
    {/if}

    {#if focused.length}
      {#if focused.length > 1}
        <!-- Several lines in one direction: one row, the rows of each line behind the chevron. -->
        <div class="focus">
          <span>{focused.map(f => f.line).join(", ")}: μία κατεύθυνση</span>
          <button type="button" title="Όλες οι κατευθύνσεις" aria-label="Δείξε όλες τις κατευθύνσεις όλων των γραμμών"
            onclick={() => { for (const f of focused) app.setFocus(f.line, null); }}>×</button>
          <button type="button" aria-expanded={focusOpen} aria-controls="focus-rows" aria-label="Κατευθύνσεις ανά γραμμή"
            onclick={() => (focusOpen = !focusOpen)}>
            <svg viewBox="0 0 12 8" width="12" height="8" aria-hidden="true" class={{ up: focusOpen }}><path d="M1 1.5l5 5 5-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>
          </button>
        </div>
      {/if}
      <div id="focus-rows" hidden={focused.length > 1 && !focusOpen}>
      {#each focused as f (f.line)}
        <div class="focus">
          <span>{f.line}: μόνο → {f.to}</span>
          {#if f.other}
            {@const other = f.other}
            <button type="button" title="Άλλη κατεύθυνση: → {other.to}" aria-label="Δείξε την άλλη κατεύθυνση της {f.line}, προς {other.to}"
              onclick={() => app.setFocus(f.line, other.variants)}>⇄</button>
          {/if}
          <button type="button" title="Όλες οι κατευθύνσεις" aria-label="Δείξε όλες τις κατευθύνσεις της {f.line}"
            onclick={() => app.setFocus(f.line, null)}>×</button>
        </div>
      {/each}
      </div>
    {/if}
    {#if app.alert}
      {@const a = app.alert}
      <div class="focus">
        <span><Bell /> {a.lines.map(l => l.line).join(", ")} · {#if a.kind === "leave"}{app.alertLeave ? leaveCountdownText(app.alertLeave) : "Φύγε εγκαίρως"}{:else}{a.n === 1 ? "στην προηγούμενη στάση" : `${a.n} στάσεις πριν`}{/if} · {a.rep ? repText(a.rep) : `έως ${clock(a.until).slice(0, 5)}`}</span>
        <button type="button" title="Τέλος ειδοποίησης" aria-label="Σταμάτα την ειδοποίηση" onclick={() => app.setAlert(null)}>×</button>
      </div>
    {/if}
    {#if app.railAlert}
      {@const a = app.railAlert}
      <div class="focus">
        <span><Bell /> {a.label} · {a.name} · {a.min}′ πριν · έως {clock(a.until).slice(0, 5)}</span>
        <button type="button" title="Τέλος ειδοποίησης" aria-label="Σταμάτα την ειδοποίηση για {a.label}" onclick={() => app.setRailAlert(null)}>×</button>
      </div>
    {/if}
  </div>
  {/if}

  {#each app.hits as h (h.id)}
    <div class="hit" role="alert">
      <span><Icon name="bus" /> {h.text}</span>
      <button type="button" aria-label="Κλείσιμο" onclick={() => app.dismissHit(h.id)}>×</button>
    </div>
  {/each}
  <StatusBanner {app} />

  {#snippet tail()}
    {#if collapsed && app.selected.length}
      <button type="button" class="tool" aria-haspopup="dialog"
        aria-label="Αναζήτηση γραμμής ή στάσης" title="Αναζήτηση" onclick={() => (app.finder = "all")}>
        <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
          <circle cx="8.5" cy="8.5" r="5.5" /><path d="M12.6 12.6L17 17" />
        </svg>
      </button>
    {/if}
    <button type="button" class="fold" aria-expanded={!collapsed} aria-controls="panel-body" bind:this={foldButton}
      aria-label={collapsed ? "Εμφάνιση λεπτομερειών" : "Απόκρυψη λεπτομερειών"} onclick={fold}>
      <svg viewBox="0 0 12 8" width="14" height="10" aria-hidden="true" class={{ up: !collapsed }}>
        <path d="M1 1.5l5 5 5-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </button>
  {/snippet}
</section>
{/if}


<!-- The popover of a map button opens on the right, beside the buttons (on a phone over the panel). -->
{#if pop}
  <div class="popwrap" class:simple={app.simple} class:raised={pop === "layers" || pop === "help"} class:planner={pop === "trip"} class:page={narrow.current} class:away={!!app.mapPick && (narrow.current || app.simple)}>
    {#if pop === "trip"}
      {#if !app.cityInfo.plan}
        <div class="pop"><p class="hint">Οι οδηγίες (από εδώ ως εκεί) έρχονται σύντομα {app.cityInfo.inName}. Ως τότε, δες τις γραμμές και τις στάσεις στον χάρτη.</p></div>
      {:else}
        {#await import("./TripPlanner.svelte")}
          <div class="pop"><p class="hint">Φόρτωση…</p></div>
        {:then m}
          <m.default {app} onclose={closeTrip} />
        {:catch}
          <div class="pop"><p class="hint">Δεν φόρτωσε. Έλεγξε τη σύνδεση και πάτα ξανά την πυξίδα.</p></div>
        {/await}
      {/if}
    {:else if pop === "help"}
      <ModalSheet id="pop-help" label="Τι σημαίνει κάθε σύμβολο" onclose={() => { pop = null; void refocus("help"); }}>
        <div class="pop">
          <div class="sethead">
            {#if narrow.current}<button type="button" class="setback" aria-label="Πίσω στον χάρτη" onclick={() => { pop = null; void refocus("help"); }}>‹</button>{/if}
            <h2>Τι σημαίνει κάθε σύμβολο</h2>
          </div>
          <button type="button" class="feedback" onclick={() => { toggle("help"); dispatchEvent(new Event("openfeedback")); }}>
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" /></svg>
            Δώσε feedback ή πες μας ένα πρόβλημα
          </button>
          {#await import("./HelpPop.svelte")}
            <p class="hint">Φόρτωση…</p>
          {:then m}
            <m.default live={hasLiveQuality(app.cityId)} range={app.cityId === "athens"} />
          {:catch}
            <p class="hint">Δεν φόρτωσε η βοήθεια. Δοκίμασε ξανά.</p>
          {/await}
        </div>
      </ModalSheet>
    {:else if pop === "layers"}
      <!-- «Ρυθμίσεις» (GreekCaptain's fork, MapSettings): grouped rows, a switch or a value on the right. On a phone a
           page of its own, with a back arrow; on a computer the popover beside the buttons. -->
      <ModalSheet id="pop-layers" label="Ρυθμίσεις" onclose={() => { pop = null; void refocus("layers"); }}>
        <div class="pop set">
          <div class="sethead">
            {#if narrow.current}<button type="button" class="setback" aria-label="Πίσω στον χάρτη" onclick={() => { pop = null; void refocus("layers"); }}>‹</button>{/if}
            <h2>Ρυθμίσεις</h2>
          </div>

        <h3>Εμφάνιση</h3>
        <div class="group">
          <div class="row col">
            <span class="txt"><span class="name">Προβολή</span><small>Απλή: μεγάλα γράμματα, πρώτα η στάση σου</small></span>
            <RadioGroup
              label="Προβολή"
              value={app.displayMode}
              options={[
                { value: "simple", label: "Απλή" },
                { value: "advanced", label: "Πλήρης" },
              ]}
              onchange={v => void setDisplayMode(v as DisplayMode)}
            />
          </div>
          <button type="button" class="row link" onclick={() => { pop = null; app.openCityPicker(); }}>
            <span class="txt"><span class="name">Πόλη</span></span><span class="val">{app.cityInfo.name}</span><span class="chev" aria-hidden="true">›</span>
          </button>
          <div class="row">
            <span class="txt"><span class="name">Θέμα χάρτη</span></span>
            <RadioGroup
              label="Θέμα"
              value={app.theme}
              options={[
                { value: "system", label: "Συσκευής" },
                { value: "light", label: "Φωτεινό" },
                { value: "dark", label: "Σκοτεινό" },
              ]}
              onchange={v => app.setTheme(v)}
            />
          </div>
        </div>

        {#if !app.simple}
        <h3>Τι δείχνει ο χάρτης</h3>
        <div class="group">
          <label class="row">
            <span class="txt"><span class="name">Λεωφορεία {#if cityMissing}<small>· όχι ακόμα διαθέσιμο</small>{:else if app.city}<small>· {app.city.vehicles.length} τώρα</small>{/if}</span>
              <small>όλα της πόλης· οι γραμμές σου μένουν πάντα</small></span>
            <input type="checkbox" class="tog" checked={app.cityOn} disabled={cityMissing} onchange={e => app.setCityOn(e.currentTarget.checked)} />
          </label>
          {#if app.cityInfo.rail}
            <label class="row">
              <span class="txt"><span class="name">Μετρό, τραμ, τρένα {#if app.trainsOn && (app.stasyTrains.length || app.suburbanTrains.length)}<small>· {app.stasyTrains.length + app.suburbanTrains.length} τώρα</small>{/if}</span>
                <small>μετρό και τραμ από το πρόγραμμα· Προαστιακός με GPS</small></span>
              <input type="checkbox" class="tog" checked={app.trainsOn} onchange={e => app.setTrainsOn(e.currentTarget.checked)} />
            </label>
            <label class="row">
              <span class="txt"><span class="name">Γραμμές στον χάρτη</span><small>Μετρό, τραμ και Προαστιακός</small></span>
              <input type="checkbox" class="tog" checked={app.railTracks} onchange={e => app.setRailTracks(e.currentTarget.checked)} />
            </label>
          {/if}
          {#if app.municipal}
            {@const places = muniPlaces(app.municipal.routes)}
            <label class="row">
              <span class="txt"><span class="name">Δημοτικά λεωφορεία <small>· {places.length} δήμοι</small></span>
                <small>από το πρόγραμμα του δήμου, όχι live</small>
                <small class="list">{places.join(", ")}</small></span>
              <input type="checkbox" class="tog" checked={app.municipalOn} onchange={e => app.setMunicipalOn(e.currentTarget.checked)} />
            </label>
          {/if}
          <label class="row">
            <span class="txt"><span class="name">Ταχύτητα στους δρόμους</span><small>τυπική, από τις θέσεις GPS· πάτα έναν δρόμο για km/h</small></span>
            <input type="checkbox" class="tog" checked={app.speedOn} onchange={e => app.setSpeedOn(e.currentTarget.checked)} />
          </label>
          <details class="advanced"><summary>Προχωρημένα</summary>
          <div class="row col">
            <span class="txt"><span class="name">Όταν πατάς ένα λεωφορείο</span><small>τι γίνεται με τα υπόλοιπα</small></span>
            <RadioGroup
              label="Τα άλλα λεωφορεία όταν πατάς ένα"
              value={app.others}
              options={[
                { value: "normal", label: "Κανονικά" },
                { value: "dim", label: "Αχνά" },
                { value: "hide", label: "Κρυφά" },
              ]}
              onchange={v => app.setOthers(v)}
            />
          </div>
          <label class="row">
            <span class="txt"><span class="name">Μόνο με πρόσφατη θέση</span><small>έστειλαν θέση τα τελευταία 1½ λεπτά</small></span>
            <input type="checkbox" class="tog" checked={app.only.fresh} onchange={e => app.setOnly({ fresh: e.currentTarget.checked })} />
          </label>
          <label class="row">
            <span class="txt"><span class="name">Μόνο όσα είναι στην ώρα τους</span><small>έως 5′ καθυστέρηση</small></span>
            <input type="checkbox" class="tog" checked={app.only.onTime} onchange={e => app.setOnly({ onTime: e.currentTarget.checked })} />
          </label>
          <label class="row">
            <span class="txt"><span class="name">Ομαλή κίνηση</span><small>ανάμεσα στις θέσεις που στέλνουν· κλειστό: μένει εκεί που έστειλε</small></span>
            <input type="checkbox" class="tog" checked={app.motion} onchange={e => app.setMotion(e.currentTarget.checked)} />
          </label>
          <div class="row col">
            <span class="txt"><span class="name">Ηλικία θέσης <b class="age">24″</b></span><small>πριν πόσο έστειλε θέση· μετρό και τραμ: από το πρόγραμμα</small></span>
            <RadioGroup
              label="Ηλικία θέσης"
              value={app.ageMode}
              options={[
                { value: "never", label: "Ποτέ" },
                { value: "old", label: "Μόνο παλιές" },
                { value: "always", label: "Πάντα" },
              ]}
              onchange={m => app.setAgeMode(m)}
            />
          </div>
          </details>
        </div>
        {/if}

        <h3>Σχετικά</h3>
        <div class="group">
          <button type="button" class="row link" onclick={() => { pop = null; app.alertsTodayOpen = true; }}>
            <span class="txt"><span class="name">Ενημερώσεις σήμερα</span></span><span class="chev" aria-hidden="true">›</span>
          </button>
          <button type="button" class="row link" onclick={() => void openInfo("news")}>
            <span class="txt"><span class="name">Τι νέο</span></span><span class="val">v{__APP_VERSION__}</span><span class="chev" aria-hidden="true">›</span>
          </button>
          <button type="button" class="row link" onclick={() => void openInfo("sources")}>
            <span class="txt"><span class="name">Από πού έρχονται τα δεδομένα</span></span>
            {#if cityAge != null && app.cityOn}<span class="val" title="Ώρα δεδομένων {clock(app.city!.updated_at)}">πριν {duration(cityAge)}</span>{/if}<span class="chev" aria-hidden="true">›</span>
          </button>
          <details class="row more">
            <summary><span class="txt"><span class="name">Πώς κινούνται τα οχήματα</span></span><span class="chev" aria-hidden="true">›</span></summary>
            <p>{app.cityInfo.id === "athens" ? "Ο ΟΑΣΑ στέλνει θέσεις κάθε 20–60″." : `${app.cityInfo.agencyThe} στέλνει θέσεις ανά διαστήματα.`} Ανάμεσα σε δύο θέσεις
              το όχημα προχωρά πάνω στον δρόμο με την ταχύτητα που έχει συνήθως εκεί. Όταν η νέα θέση είναι μπροστά, πηγαίνει ως εκεί και
              αφήνει για λίγο μπλε ίχνος. Όταν είναι πίσω, δεν κάνει όπισθεν: προχωρά πιο αργά ή περιμένει ώσπου να το φτάσει, ή σβήνει
              και ξαναφαίνεται στη σωστή θέση. Αχνό όχημα: δεν έστειλε θέση για πάνω από 1½ λεπτό, άρα μπορεί να είναι αλλού.
              {#if oldest != null}<br /><span title="Ώρα δεδομένων {clock(oldest)}">Ενημέρωση γραμμών πριν {duration(Math.max(0, app.serverTick / 1000 - oldest))}.</span>{/if}</p>
          </details>
          <button type="button" class="row link" onclick={() => void openFeedback()}>
            <span class="txt"><span class="name">Γράψε μας</span></span><span class="chev" aria-hidden="true">›</span>
          </button>
        </div>
        </div>
      </ModalSheet>
    {/if}
  </div>
{/if}

<!-- The bar at the map's foot, over the bare map and the home sheets only. -->
{#if !app.simple && !pop && !app.stack.length && !app.selectedPlace && !app.finder && !app.tripFollow}<BottomBar {app} />{/if}
<!-- A drawn route has one way out that is always at hand. A followed trip has «Σταμάτα» instead. -->
{#if app.mapPick}
  <div class="mappick" role="status">
    <span>Πάτα στον χάρτη {app.mapPick === "from" ? "την αφετηρία" : "τον προορισμό"}</span>
    <span class="sr">Με πληκτρολόγιο: κούνησε τον χάρτη με τα βελάκια, πάτα Enter ή Space για επιβεβαίωση ή Escape για ακύρωση.</span>
    <button type="button" onclick={() => (app.mapPick = null)}>Άκυρο</button>
  </div>
{:else if (!app.simple || app.mapNeeded) && (app.tripPlan || app.tripEnds) && !app.tripFollow && !app.finder}
  <button type="button" class="trip-clear" class:low={app.stack.length > 0 || !!app.selectedPlace} onclick={() => app.deleteTrip()}>
    <Icon name="close" size={16} /> Διαγραφή διαδρομής
  </button>
{/if}

{#if !app.simple}
<div class="rail" role="toolbar" aria-label="Εργαλεία χάρτη">
  <!-- Automatic camera framing: a switch, locked when the map goes to each selection. -->
  <Tooltip text={app.autoFrame ? "Αυτόματο ζουμ: ενεργό — πάτα για να το κλείσεις" : "Αυτόματο ζουμ: κλειστό — πάτα για να το ανοίξεις"}>
    {#snippet children(tipId)}
      <button type="button" class="tool auto-zoom" class:on={app.autoFrame} aria-pressed={app.autoFrame}
        aria-label={app.autoFrame ? "Αυτόματο ζουμ ενεργό. Πάτα για να το κλείσεις" : "Αυτόματο ζουμ κλειστό. Πάτα για να το ανοίξεις"}
        aria-describedby={tipId}
        onclick={() => app.setAutoFrame(!app.autoFrame)}>
        <Icon name={app.autoFrame ? "lock" : "lock-open"} size={18} />
      </button>
    {/snippet}
  </Tooltip>
  <Tooltip text="Ρυθμίσεις: τι δείχνει ο χάρτης, θέμα, φίλτρα, ταχύτητα" disabled={pop === "layers"}>
    {#snippet children(tipId)}
      <button type="button" class="tool" class:on={pop === "layers"} class:filtering={app.only.fresh || app.only.onTime} aria-expanded={pop === "layers"} aria-controls="pop-layers"
        bind:this={layersButton} aria-label="Ρυθμίσεις" aria-describedby={tipId} onclick={() => toggle("layers")}>
        <Icon name="sliders" size={18} />
      </button>
    {/snippet}
  </Tooltip>
  <Tooltip text="Διαδρομή: διάλεξε Α και Β και δες ποιες γραμμές σε πάνε" disabled={pop === "trip"}>
    {#snippet children(tipId)}
      <button type="button" class="tool" class:on={pop === "trip"} class:pinned={!!app.tripEnds && pop !== "trip"} aria-expanded={pop === "trip"} bind:this={tripButton}
        aria-label="Διαδρομή: ποιες γραμμές με πάνε" aria-describedby={tipId} onclick={() => toggle("trip")}>
        <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round">
          <circle cx="10" cy="10" r="8" /><path d="M12.8 7.2l-1.6 4-4 1.6 1.6-4z" />
        </svg>
      </button>
    {/snippet}
  </Tooltip>
  <Tooltip text="Τι σημαίνει κάθε σύμβολο και χρώμα στον χάρτη" disabled={pop === "help"}>
    {#snippet children(tipId)}
      <button type="button" class="tool" class:on={pop === "help"} aria-expanded={pop === "help"} aria-controls="pop-help"
        aria-label="Τι σημαίνει κάθε σύμβολο" aria-describedby={tipId} onclick={() => toggle("help")} bind:this={helpButton}>
        <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="10" cy="10" r="8" /><path d="M7.8 7.9a2.3 2.3 0 1 1 3.3 2.1c-.7.4-1.1.8-1.1 1.6" /><circle cx="10" cy="14.2" r=".5" fill="currentColor" />
        </svg>
      </button>
    {/snippet}
  </Tooltip>
  <!-- The ⓘ sheet (sources, stats, news, feedback, terms). The map's credits have their own © mark, bottom right. -->
  <Tooltip text="Λεπτομέρειες: πηγές, στατιστικά, τι νέο, όροι">
    {#snippet children(tipId)}
      <button type="button" class="tool" aria-haspopup="dialog" aria-label="Λεπτομέρειες και πληροφορίες"
        aria-describedby={tipId} onclick={() => { pop = null; dispatchEvent(new CustomEvent("openinfo")); }}>
        <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="10" cy="10" r="8" /><path d="M10 9v5" /><circle cx="10" cy="6.2" r=".5" fill="currentColor" />
        </svg>
      </button>
    {/snippet}
  </Tooltip>
</div>
{/if}

<style>
  .panel { position: absolute; z-index: 5; top: calc(12px + env(safe-area-inset-top)); left: 12px; width: 344px;
    max-width: calc(100% - 64px); padding: 12px 14px; background: var(--panel); border: 1px solid var(--border);
    border-radius: var(--r-xl); box-shadow: var(--shadow); backdrop-filter: blur(8px); }
  .panel.compact { width: fit-content; max-width: min(344px, calc(100% - 64px)); }
  .sr { position: absolute; width: 1px; height: 1px; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  #panel-body { margin-top: 6px; padding-top: 6px; border-top: 1px solid var(--border); }
  .tools { display: flex; align-items: center; gap: 2px; }
  .ttonly { margin: 8px 0 0; font-size: .75rem; line-height: 1.4; }
  .ttonly b { display: inline-block; margin-right: 4px; padding: 1px 6px; border-radius: 6px; background: var(--control); }
  .badge { display: inline-flex; align-items: center; gap: 6px; font-size: .75rem; font-weight: 600; color: var(--muted);
    white-space: nowrap; }
  .badge i { width: 8px; height: 8px; border-radius: 50%; background: var(--none); }
  .badge.stale i { background: var(--late3); }
  .tool { display: grid; place-items: center; flex: none; width: 40px; height: 40px; margin: 0; border: 0; border-radius: 8px;
    background: none; color: var(--muted); cursor: pointer; }
  .tool:hover, .tool.on { background: var(--control); color: var(--fg); }
  .favpill { display: flex; align-items: center; gap: 2px; width: fit-content; max-width: 100%; min-height: 32px; margin-top: 4px;
    padding: 0 0 0 12px; color: var(--muted); font-size: .8125rem; box-sizing: border-box; }
  .favpill span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .favpill span :global(svg) { color: var(--star); }
  .favpill button { display: grid; place-items: center; flex: none; min-width: 32px; min-height: 32px; padding: 0; border: 0; border-radius: var(--r-sm);
    background: none; color: var(--muted); cursor: pointer; }
  .favpill button:hover { background: var(--control); }
  @media (pointer: coarse) { .favpill { min-height: 44px; } .favpill button { min-height: 40px; min-width: 44px; } }
  .shapes svg { flex: none; margin-right: 4px; vertical-align: -1px; }
  .favseg { display: flex; gap: 2px; margin-top: 4px; min-height: 34px; padding: 2px; border-radius: 10px; background: var(--control); }
  .favseg button { flex: 1; min-height: 32px; padding: 0 10px; border: 0; border-radius: 8px; background: none; color: inherit;
    font: inherit; font-size: .8125rem; cursor: pointer; }
  .favseg button[aria-pressed="true"] { background: var(--accent-soft); color: var(--accent); font-weight: 600; box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 22%, transparent); }
  @media (pointer: coarse) { .favseg button { min-height: 40px; } }
  /* A map filter is on: some vehicles are hidden. */
  .tool { position: relative; }
  .tool.filtering::after, .tool.pinned::after { content: ""; position: absolute; top: 6px; right: 6px; width: 7px; height: 7px;
    border-radius: 50%; background: var(--accent); }
  .tool.auto-zoom[aria-pressed="true"]::after { content: ""; position: absolute; top: 6px; right: 6px; width: 7px; height: 7px;
    border-radius: 50%; background: var(--accent); }
  /* The map buttons (right, under the zoom and locate buttons) and the popover that opens beside them. */
  /* The same look and size as MapLibre's zoom and locate buttons above it (app.css). */
  .rail { position: absolute; z-index: 5; top: calc(138px + env(safe-area-inset-top)); right: 10px; width: 36px; display: flex;
    flex-direction: column; background: var(--panel); border-radius: var(--r-md); box-shadow: 0 0 0 1px var(--border), var(--shadow); }
  .rail .tool { width: 36px; height: 36px; border-radius: 0; color: var(--fg); }
  .rail > :global(.tip-wrap + .tip-wrap .tool) { border-top: 1px solid var(--border); }
  .rail > :global(.tip-wrap:first-child .tool) { border-radius: var(--r-md) var(--r-md) 0 0; }
  .rail > :global(.tip-wrap:last-child .tool) { border-radius: 0 0 var(--r-md) var(--r-md); }
  .rail .tool:hover, .rail .tool.on { background: var(--control); color: var(--fg); }
  .rail .tool.on { color: var(--accent); }
  .rail .tool.filtering::after, .rail .tool.pinned::after, .rail .tool.auto-zoom[aria-pressed="true"]::after { top: 3px; right: 3px; }
  .popwrap { position: absolute; z-index: 5; top: calc(138px + env(safe-area-inset-top)); right: 56px; width: 344px; max-width: calc(100% - 68px);
    max-height: calc(100dvh - 150px - env(safe-area-inset-top)); display: flex; flex-direction: column; }
  .popwrap.raised { z-index: 8; }   /* the map menu over the info card */
  .popwrap.planner { z-index: 7; }   /* the trip planner over the bottom sheet (its cards would hide under it), under the menus */
  .pop { min-height: 0; padding: 12px 14px; font-size: .8125rem; background: var(--bg); border: 1px solid var(--border);
    border-radius: var(--r-lg); box-shadow: var(--shadow); box-sizing: border-box; overflow-y: auto; overscroll-behavior: contain; }
  .pop p { margin: 0 0 8px; }
  .pop .feedback { display: flex; align-items: center; justify-content: center; gap: 8px; width: 100%; min-height: 44px;
    margin: 0 0 12px; border: 0; border-radius: 10px; background: var(--accent); color: var(--on-accent); font: inherit; font-size: .875rem;
    font-weight: 600; cursor: pointer; }
  .pop h2 { margin: 0 0 10px; font-size: .9375rem; }
  .pop h3 { margin: 0 0 6px; font-size: .75rem; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); }
  .pop .age { margin-right: 4px; padding: 0 4px; border-radius: 6px; background: var(--control); font-size: .6875rem;
    font-variant-numeric: tabular-nums; }
  .hint { color: var(--muted); font-size: .75rem; }
  .field > span { display: block; color: var(--muted); font-size: .75rem; margin-bottom: 4px; }
  .fold { flex: none; width: 40px; height: 40px; margin: 0; border: 0; background: none; color: var(--muted);
    cursor: pointer; border-radius: 8px; }
  .fold:hover { background: var(--control); }
  .fold svg { transition: transform .15s; }
  .fold svg.up { transform: rotate(180deg); }
  .muted { color: var(--muted); font-size: .75rem; margin-top: 2px; }
  .stats { display: grid; grid-template-columns: repeat(3, auto); justify-content: space-between; gap: 6px; margin: 10px 0 4px; }
  .stats b { display: block; font-size: 1.125rem; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .stats small { font-size: .8125rem; }
  .stats span { color: var(--muted); font-size: .6875rem; }
  .legend .age { margin-right: 4px; font-size: .625rem; font-variant-numeric: tabular-nums; }
  .focus { display: flex; align-items: center; gap: 2px; min-height: 32px; margin: 6px 0 0; padding: 0 2px 0 10px;
    border: 1px solid var(--accent); border-radius: 16px; color: var(--accent); font-size: .75rem; }
  .focus span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .focus button { flex: none; width: 30px; height: 28px; border: 0; border-radius: 14px; background: none; color: inherit;
    font-size: .875rem; cursor: pointer; }
  .focus button:hover { background: var(--control); }
  .focus svg { transition: transform .15s; }
  .focus svg.up { transform: rotate(180deg); }
  .strike { display: flex; align-items: center; gap: 2px; min-height: 32px; margin-top: 8px; padding: 0 2px 0 10px; border-radius: 10px;
    background: var(--late3); color: #fff; font-size: .8125rem; font-weight: 600; }
  .strike a { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: inherit; text-decoration: none; }
  .strike a:hover { text-decoration: underline; text-underline-offset: 3px; }
  .strike button { flex: none; display: grid; place-items: center; width: 32px; height: 30px; border: 0; border-radius: 8px; background: none; color: inherit; font-size: .875rem; cursor: pointer; }
  @media (pointer: coarse) { .strike { min-height: 44px; } .strike button { width: 44px; height: 44px; } }
  .hit { display: flex; align-items: flex-start; gap: 6px; margin-top: 8px; padding: 8px 4px 8px 10px; border-radius: 10px;
    background: var(--accent); color: var(--on-accent); font-size: .875rem; font-weight: 600; }
  .hit span { flex: 1; }
  .hit button { width: 30px; height: 28px; border: 0; border-radius: 8px; background: none; color: inherit; font-size: 1.125rem; cursor: pointer; }
  .pop details summary { cursor: pointer; margin-bottom: 4px; }
  .legend { display: flex; flex-wrap: wrap; gap: 4px 10px; margin: 8px 0 0; font-size: .75rem; }
  .legend .lead { color: var(--muted); }
  .legend i { display: inline-block; width: 10px; height: 10px; border-radius: 50%; margin-right: 4px; vertical-align: -1px; }
  [hidden] { display: none !important; }
  .popwrap.away { display: none; }
  .mappick { position: fixed; z-index: 7; left: 50%; bottom: calc(24px + env(safe-area-inset-bottom)); translate: -50% 0;
    display: flex; align-items: center; gap: 12px; width: max-content; max-width: calc(100% - 24px); box-sizing: border-box;
    padding: 6px 6px 6px 16px; border: 1px solid var(--border); border-radius: 999px; background: var(--panel); color: var(--fg);
    box-shadow: var(--shadow); font-size: .875rem; font-weight: 600; }
  .mappick button { flex: none; min-height: 44px; padding: 0 16px; border: 0; border-radius: 999px; background: var(--control);
    color: var(--fg); font: inherit; cursor: pointer; }
  .mappick .sr { position: absolute; width: 1px; height: 1px; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .trip-clear { position: fixed; z-index: 7; left: 50%; bottom: calc(84px + env(safe-area-inset-bottom)); translate: -50% 0;
    display: inline-flex; align-items: center; gap: 6px; min-height: 40px; padding: 0 16px; border: 1px solid var(--border);
    border-radius: 999px; background: var(--panel); color: var(--fg); box-shadow: var(--shadow); font: inherit; font-size: .875rem;
    font-weight: 600; white-space: nowrap; cursor: pointer; }
  .trip-clear.low { bottom: calc(14px + env(safe-area-inset-bottom)); }   /* a card is open: no bar under it */
  @media (min-width: 720px) { .trip-clear { left: calc(50% + 190px); bottom: 100px; } }
  @media (pointer: coarse) { .trip-clear { min-height: 44px; } }
  @media (max-width: 719px) {
    .panel { left: 8px; right: 60px; width: auto; max-width: none; padding: 6px 8px; }
    .panel.compact { right: auto; max-width: calc(100% - 68px); }
    .rail { top: calc(56px + env(safe-area-inset-top)); }   /* no zoom buttons above it */
    .popwrap { top: calc(12px + env(safe-area-inset-top)); left: 8px; right: 60px; width: auto; max-width: none;
      max-height: calc(100dvh - 24px - env(safe-area-inset-top)); }
    .stats b { font-size: 1rem; }
  }
  /* Touch: 44 px buttons (B10), as the map's own (app.css). Above the rail: the zoom pair and the locate button. */
  @media (pointer: coarse) {
    .rail { width: 44px; top: calc(162px + env(safe-area-inset-top)); }
    .rail .tool { width: 44px; height: 44px; }
    .popwrap { top: calc(162px + env(safe-area-inset-top)); right: 64px; max-width: calc(100% - 76px);
      max-height: calc(100dvh - 174px - env(safe-area-inset-top)); }
    .panel { max-width: calc(100% - 78px); }
  }
  @media (pointer: coarse) and (max-width: 719px) {
    /* A phone (as the app): the tools in one glass capsule with the locate button on top (app.css), thin rules between. */
    .rail { top: calc(54px + env(safe-area-inset-top)); gap: 0; padding-bottom: 3px; border-radius: 0 0 22px 22px; background: var(--panel);
      -webkit-backdrop-filter: blur(16px) saturate(160%); backdrop-filter: blur(16px) saturate(160%);
      box-shadow: 0 6px 14px rgba(16, 24, 40, .16), inset 1px 0 var(--border), inset -1px 0 var(--border), inset 0 -1px var(--border);
      clip-path: inset(0 -20px -20px -20px); }
    .rail .tool, .rail > :global(.tip-wrap:first-child .tool), .rail > :global(.tip-wrap:last-child .tool) { border-radius: 0; color: var(--fg); background: none; }
    .rail > :global(.tip-wrap:first-child .tool) { border-top: 1px solid var(--border); }
    .rail > :global(.tip-wrap + .tip-wrap .tool) { border-top: 1px solid var(--border); }
    .rail > :global(.tip-wrap:last-child .tool) { border-radius: 0 0 22px 22px; }
    .rail .tool:hover, .rail .tool.on { background: none; color: var(--accent); }
    .rail .tool.filtering::after, .rail .tool.pinned::after { top: 7px; right: 7px; }
    .panel, .popwrap { right: 64px; }
    .popwrap { top: calc(12px + env(safe-area-inset-top)); max-width: none; max-height: calc(100dvh - 24px - env(safe-area-inset-top)); }
    .panel.compact { max-width: calc(100% - 72px); }
  }
  /* «Ρυθμίσεις» (pop-layers): grouped rows as the fork's MapSettings. */
  .set { padding: 12px; }
  .set .sethead, .pop .sethead { display: flex; align-items: center; gap: 6px; margin-bottom: 4px; }
  .set .sethead h2, .pop .sethead h2 { margin: 0; font-size: 1.0625rem; }
  .setback { flex: none; width: 36px; height: 36px; margin-left: -6px; border: 0; border-radius: 10px; background: none; color: var(--fg);
    font-size: 1.75rem; line-height: 1; cursor: pointer; }
  .setback:hover { background: var(--control); }
  .set h3 { margin: 14px 4px 6px; text-transform: none; letter-spacing: 0; font-size: .75rem; font-weight: 600; }
  .set .group { border-radius: 12px; background: var(--control); overflow: hidden; }
  .set .row { display: flex; align-items: center; gap: 10px; width: 100%; min-height: 48px; margin: 0; padding: 8px 12px;
    border: 0; background: none; color: var(--fg); font: inherit; font-size: .8125rem; text-align: left; box-sizing: border-box; cursor: pointer; }
  .set .row + .row { border-top: 1px solid var(--border); }
  .set .row.col { flex-direction: column; align-items: stretch; gap: 6px; cursor: default; }
  .set .row.col :global(.seg) { margin: 0; background: var(--panel); }
  .set .row.col :global(.seg button[aria-checked="true"]) { background: var(--control); }
  .set .txt { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
  .set .name { font-weight: 600; }
  .set .name small { font-weight: 400; color: var(--muted); }
  .set .txt > small { color: var(--muted); font-size: .71875rem; line-height: 1.3; }
  .set .txt > small.list { margin-top: 2px; font-size: .6875rem; }
  .set .val { flex: none; color: var(--muted); font-size: .75rem; font-variant-numeric: tabular-nums; }
  .set .chev { flex: none; color: var(--muted); font-size: 1.125rem; line-height: 1; }
  .set .row.link:hover, .set summary:hover { background: var(--control-hover); }
  .set .row > :global(.seg) { flex: none; margin: 0; background: var(--panel); }
  .set .row.col > :global(.seg) { flex: initial; }
  .set details.row { display: block; padding: 0; }
  .set summary { display: flex; align-items: center; gap: 10px; min-height: 48px; padding: 8px 12px; list-style: none; cursor: pointer; box-sizing: border-box; }
  .set summary::-webkit-details-marker { display: none; }
  .set details[open] .chev { rotate: 90deg; }
  .set details p { margin: 0; padding: 0 12px 10px; color: var(--muted); font-size: .75rem; line-height: 1.45; }
  /* The switch at the right of its row (app.css draws .switch inputs; the same look here). */
  .tog { appearance: none; flex: none; position: relative; width: 44px; height: 26px; margin: 0; border-radius: 13px;
    background: var(--border-control); cursor: pointer; transition: background .15s; }
  .tog::after { content: ""; position: absolute; top: 3px; left: 3px; width: 20px; height: 20px; border-radius: 50%; background: #fff;
    box-shadow: 0 1px 2px rgba(0, 0, 0, .3); transition: transform .15s; }
  .tog:checked { background: var(--accent); }
  .tog:checked::after { transform: translateX(18px); }
  .tog:disabled { opacity: .5; }
  .tog:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  @media (prefers-reduced-motion: reduce) { .tog, .tog::after { transition: none; } }
  /* A phone: «Ρυθμίσεις», «Τι σημαίνει κάθε σύμβολο» and «Διαδρομή» are pages of their own, over the map and its buttons. */
  @media (max-width: 719px) {
    .popwrap.page { inset: 0 !important; z-index: 9; width: auto; max-width: none !important; max-height: none !important; }
    .popwrap.page .pop { flex: 1; border: 0; border-radius: 0; box-shadow: none;
      padding: calc(10px + env(safe-area-inset-top)) 14px calc(20px + env(safe-area-inset-bottom)); }
    .popwrap.page:has(:global(.trip.folded)) { inset: calc(8px + env(safe-area-inset-top)) 64px auto 8px !important; }
  }
  @media (pointer: coarse) {
    .panel .fold, .panel .tool { width: 44px; height: 44px; }
    .favpill button { min-height: 44px; }
  }
  @container app (max-width: 16rem) {
    .favpill { align-items: flex-start; }
    .favpill span { white-space: normal; line-height: 1.25; padding-block: 6px; }
    .trip-clear { max-width: calc(100% - 16px); padding-block: 8px; white-space: normal; text-align: center; }
  }

  /* Simple: the planner is a page between the shell's header and foot, at most 40rem on a computer. */
  .popwrap.simple.planner { top: var(--simple-top, 0px); bottom: var(--simple-bottom, 0px); left: 0; right: 0; width: auto;
    max-width: none; max-height: none; z-index: 7; flex-direction: column; align-items: center; pointer-events: none; }
  .popwrap.simple.planner > :global(.modal-sheet) { flex: 1 1 auto; min-height: 0; width: min(40rem, 100%); height: 100%;
    pointer-events: auto; }
  .popwrap.simple.planner > :global(.modal-sheet) :global(.pop) { flex: 1; min-height: 0; border: 0; border-radius: 0; box-shadow: none;
    background: var(--bg); padding: 1rem 1.125rem 1.5rem; }
  @media (max-width: 719px) {
    .popwrap.page.planner { inset: var(--simple-top, 0px) 0 var(--simple-bottom, 0px) !important; z-index: 7; }
    .popwrap.page.planner > :global(.modal-sheet) { width: 100%; }
  }

  /* Simple settings: the same page with larger type and touch-sized rows. */
  :global(:root[data-mode="simple"]) .set .sethead h2, :global(:root[data-mode="simple"]) .pop .sethead h2 { font-size: 1.375rem; }
  :global(:root[data-mode="simple"]) .set h3 { font-size: .8125rem; margin: 1rem .25rem .35rem; }
  :global(:root[data-mode="simple"]) .set .row, :global(:root[data-mode="simple"]) .set summary { min-height: 2.8rem; font-size: 1rem; }
  :global(:root[data-mode="simple"]) .set .txt > small { font-size: .8125rem; }
  :global(:root[data-mode="simple"]) .set .name small { font-size: .8125rem; }
  :global(:root[data-mode="simple"]) .set .val { font-size: .8125rem; }
  :global(:root[data-mode="simple"]) .set .setback { width: 2.4rem; height: 2.4rem; font-size: 1.75rem; }
  :global(:root[data-mode="simple"]) .set .row > :global(.seg) { min-height: 2.4rem; border-radius: .6rem; }
  :global(:root[data-mode="simple"]) .set .row > :global(.seg button) { min-height: 2.4rem; font-size: .8125rem; }
  :global(:root[data-mode="simple"]) .set .row.col :global(.seg) { width: 100%; }
  :global(:root[data-mode="simple"]) .set .row.col :global(.seg button) { min-height: 2.4rem; padding: 0 .5rem; }
  :global(:root[data-mode="simple"]) .set details p { font-size: .8125rem; }
</style>
