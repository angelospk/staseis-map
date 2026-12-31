<script lang="ts">
  // The search modal (B8): lines and stops of every mode, from the /v2 indexes (loaded once, cached 1 h), and
  // places from the geocoder (web#18), each with «Οδηγίες εδώ» to the trip planner.
  // Full screen on a phone, a 560 px dialog on a desktop. An empty query shows the favourites, then the last
  // picks. A pick closes the modal and replaces the card stack with that card.
  import { tick, untrack } from "svelte";
  import { isBusId } from "../busNs";
  import { badgeTextColor } from "../lineColors";
  import { CITIES, findCities, type CityId } from "../cities";
  import { PAGE_CITY } from "../config";
  import { recentKey } from "../cityBases";
  import { fetchV2Lines, fetchV2Stops } from "../api";
  import { placeSearch, type PlaceAnswer } from "../placeSearch";
  import { needsAddressPin } from "../geo";
  import { walkPlaceUrl } from "../maps";
  import { savedPlaceEmoji, savedPlaceOf, savedSuggestions } from "../savedPlaces";
  import { geocode } from "../geocode";
  import type { Place } from "../geo";
  import { titleCase } from "../nearby";
  import { towardsOfId } from "../towards";
  import Toward from "./Toward.svelte";
  import { chipOf, findLines, findMuniLines, findMuniStops, findStops, lineStopPoints, pushRecent, stepActiveIndex, toggleChip, type Chip, type MuniStopHit, type Recent, type StopEntry } from "../finder";
  import { cityCapabilities } from "../service";
  import type { MuniCard } from "../muniLine";
  import type { V2Line } from "../v2";
  import type { AppState } from "../state.svelte";
  import Icon from "./Icon.svelte";

  let { app }: { app: AppState } = $props();

  const GROUP = 5, PAGE = 60, RECENT_KEY = recentKey(PAGE_CITY);
  const KINDS = [["all", "Όλα"], ["lines", "Γραμμές"], ["stops", "Στάσεις"], ["places", "Μέρη"]] as const;
  const CHIPS: [Chip, string][] = [["bus", "Λεωφ."], ["metro", "Μετρό"], ["tram", "Τραμ"], ["suburban", "Προαστ."]];

  let query = $state("");
  let chips = $state<Chip[]>([]);
  let lines = $state.raw<V2Line[]>([]);
  let stops = $state.raw<StopEntry[]>([]);
  let failed = $state(false);
  let recent = $state.raw<Recent[]>([]);
  let input: HTMLInputElement | undefined = $state();
  let dialog: HTMLDialogElement | undefined = $state();
  let resultsEl: HTMLDivElement | undefined = $state();
  let opener: Element | null = null;
  let shown = $state(PAGE);   // rows of one group, with the kind filter on it: «Περισσότερα» adds a page
  let activeIdx = $state(-1);
  let activeId = $state<string | undefined>(undefined);

  const kind = $derived(app.finder ?? "all");
  const isOpen = $derived(!!app.finder);
  const savePlaceKind = $derived(kind === "saveHome" ? "home" : kind === "saveWork" ? "work" : null);
  const saveHomeMode = $derived(savePlaceKind != null);
  const byId = $derived(new Map(lines.map(l => [l.id, l])));
  const stopById = $derived(new Map(stops.map(s => [s[0], s])));
  // A searched city name suggests switching city (other cities only); the search comes back in the new city.
  const cityHits = $derived(!saveHomeMode && query.trim() ? findCities(query).filter(id => id !== app.cityId) : []);
  const foundLines = $derived(saveHomeMode || kind === "stops" || kind === "places" ? [] : findLines(lines, query, chips));
  const foundStops = $derived(saveHomeMode || kind === "lines" || kind === "places" ? [] : findStops(stops, query, chips, app.myPos ? { position: app.myPos } : {}));
  // «Δημοτικά», while the layer is on: municipal lines (also by municipality, «Χολαργός») and named stops. Buses.
  const muniOn = $derived(app.municipalOn && !!app.municipal && (!chips.length || chips.includes("bus")));
  const foundMuniLines = $derived(saveHomeMode || !muniOn || kind === "stops" || kind === "places" ? [] : findMuniLines(app.muniCards, query));
  const foundMuniStops = $derived(saveHomeMode || !muniOn || kind === "lines" || kind === "places" || !app.municipal ? []
    : findMuniStops(app.municipal.stops, app.municipal.routes, query));
  // Places: no mode, so a mode chip hides them. Near the user when the map knows where they are.
  let geo = $state.raw<PlaceAnswer>({ q: "", places: [], busy: false });
  const places = placeSearch((q, signal) => geocode(q, signal, app.myPos ?? undefined), a => (geo = a));
  const wantPlaces = $derived(isOpen && (kind === "all" || kind === "places" || saveHomeMode));
  $effect(() => { if (wantPlaces) places.set(query); else places.stop(); });
  $effect(() => () => places.stop());
  const saved = $derived(geo.q === query.trim() && geo.places[0]?.address ? []
    : savedSuggestions(savePlaceKind ? app.savedPlaces.filter(s => s.kind === savePlaceKind) : app.savedPlaces, query));
  const foundPlaces = $derived(wantPlaces ? [...saved, ...(geo.q === query.trim() ? geo.places : [])]
    .filter((p, i, all) => all.findIndex(x => x.pts[0]?.join() === p.pts[0]?.join()) === i) : []);
  const placesBusy = $derived(wantPlaces && geo.busy && geo.q === query.trim());
  const cap = $derived(kind === "all" ? GROUP : shown);
  const chipOk = (modes: string[]) => !chips.length || modes.some(m => { const c = chipOf(m); return !!c && chips.includes(c); });
  const empty = $derived(!query.trim());
  const loading = $derived(!failed && (!lines.length || !stops.length));
  const showSaved = $derived(empty && saved.length > 0 && (kind === "all" || kind === "places" || saveHomeMode) && !chips.length);
  const favLines = $derived(empty && !saveHomeMode && (kind === "all" || kind === "lines")
    ? app.favs.lines.filter(l => chipOk([byId.get(l.id)?.mode ?? ""])) : []);
  const favStops = $derived(empty && !saveHomeMode && (kind === "all" || kind === "stops")
    ? app.favs.stops.filter(s => chipOk(stopById.get(s.id)?.[4] ?? [])) : []);
  const rec = $derived(empty && !saveHomeMode
    ? recent.filter(r => (kind === "all" || kind === (r.kind === "line" ? "lines" : "stops"))
        && chipOk(r.kind === "line" ? [byId.get(r.id)?.mode ?? ""] : stopById.get(r.id)?.[4] ?? [])) : []);
  const hasResultsGrid = $derived(
    cityHits.length > 0 ||
    showSaved || favLines.length > 0 || favStops.length > 0 || rec.length > 0 ||
    (!empty && (!loading || saveHomeMode) && (
      foundLines.length > 0 || foundStops.length > 0 || foundMuniLines.length > 0 || foundMuniStops.length > 0 || foundPlaces.length > 0
    ))
  );
  const totalHits = $derived(
    Math.min(cityHits.length, 3) +
    foundLines.length +
    foundStops.length +
    foundMuniLines.length +
    foundMuniStops.length +
    foundPlaces.length
  );
  const statusText = $derived.by(() => {
    if (!isOpen) return "";
    if (failed && !saveHomeMode) return "";
    if (!saveHomeMode && loading && !empty) return "Φόρτωση…";
    if (empty) return "";
    if (placesBusy) return "Αναζήτηση μερών…";
    if (totalHits === 0) {
      const short = query.trim().length < (kind === "places" || saveHomeMode ? 3 : 2);
      if (short && (kind === "all" || kind === "places" || saveHomeMode)) return "Γράψε λίγο ακόμα.";
      if (kind === "places" && chips.length) return "Τα μέρη δεν έχουν μέσο: πάτα «Όλα».";
      return `Τίποτα για «${query.trim()}».`;
    }
    return totalHits === 1 ? "1 αποτέλεσμα" : `${totalHits} αποτελέσματα`;
  });
  // Visible only when the status says something the rows do not (loading, short query, places hint, no result).
  // Empty status and result counts stay in the DOM for screen readers but visually hidden (.sr).
  const statusVisible = $derived.by(() => {
    if (!isOpen) return false;
    if (failed && !saveHomeMode) return false;
    if (!saveHomeMode && loading && !empty) return true;
    if (empty) return false;
    if (placesBusy) return true;
    return totalHits === 0;
  });

  // Opening (not a change of kind): a native modal dialog (the page behind it is inert), the indexes (once), the
  // recent picks, the focus.
  $effect(() => {
    if (!isOpen || !dialog) return;
    untrack(() => {
      opener = document.activeElement;
      let r: unknown = [];
      try { r = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]"); } catch { /* storage blocked */ }
      recent = Array.isArray(r) ? r : [];
      shown = PAGE;
      if (!dialog!.open) dialog!.showModal();
      void load();
      void app.loadStops();   // the city's stop index: which way each bus stop goes
      void tick().then(() => input?.focus());
    });
  });
  $effect(() => { void isOpen; void app.finder; void query; void chips; shown = PAGE; activeIdx = -1; });
  // Closed from anywhere (Escape, backdrop, a city picker): the next open starts clean.
  $effect(() => {
    if (!isOpen) {
      query = "";
      swipeY = null;
      dragY = null;
      dragDelta = 0;
      dragFromResults = false;
    }
  });

  async function load() {
    if (lines.length && stops.length) return;
    failed = false;
    const [l, s] = await Promise.all([fetchV2Lines(), fetchV2Stops()]);
    if (l.status === 200) lines = (l.body as { lines: V2Line[] }).lines;
    if (s.status === 200) stops = (s.body as { stops: StopEntry[] }).stops;
    failed = l.status !== 200 || s.status !== 200;
  }

  // refocus: back to the button that opened the modal; not when the focus goes on, to the trip planner.
  function close(refocus = true) {
    dragY = null;
    dragDelta = 0;
    dragFromResults = false;
    swipeY = null;
    if (dialog?.open) dialog.close();
    app.finder = null;
    query = "";
    const o = opener as HTMLElement | null;
    opener = null;
    if (refocus) void tick().then(() => o?.focus?.());
  }

  function changeCity(id: CityId) {
    try { sessionStorage.setItem("searchResume", "1"); } catch { /* private mode */ }
    close(false);
    app.setCity(id);   // the page reloads in the new city and brings the search back (state.svelte.ts)
  }

  function remember(r: Recent) {
    recent = pushRecent(recent, r);
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(recent)); } catch { /* storage blocked */ }
  }

  function openLine(id: string, label: string) {
    remember({ kind: "line", id, label });
    close();
    app.open({ kind: "line", id, title: label });
    // A bus line frames its route once the route loads (showRoute); the other modes frame their stops.
    if (!isBusId(id)) app.fitPoints(lineStopPoints(stops, id));
  }
  // A searched place: centre and pin it on the map with «Διαδρομή προς εδώ» and nearby stops (PlaceCard).
  function openPlace(p: Place) {
    const saveKind = app.finder === "saveHome" ? "home" : app.finder === "saveWork" ? "work" : null;
    if (saveKind) {
      if (needsAddressPin(p)) {
        close(false);
        app.openPlace(p);
        app.savePlaceAfterPin = saveKind;
        return;
      }
      const existing = savedPlaceOf(app.savedPlaces, p);
      app.savePlace(p, saveKind, existing?.name, existing?.emoji?.trim() || (saveKind === "home" ? "🏠" : "💼"));
      close(false);
      app.openPlace(p);
      return;
    }
    close(false);
    app.openPlace(p);
  }
  // «Οδηγίες εδώ»: straight into the trip planner, with the place as its end.
  function planTo(p: Place) {
    close(false);
    app.tripTo = p;
  }
  function openStop(id: string, name: string) {
    remember({ kind: "stop", id, label: name });
    close();
    app.open({ kind: "stop", id, title: name });   // the map moves to the stop's pin (MapView)
  }

  function openMuniLine(c: MuniCard) {
    close();
    app.open({ kind: "line", id: c.id, title: c.ref ?? c.name });
  }
  function openMuniStop(h: MuniStopHit) {
    close();
    app.open({ kind: "stop", id: `muni:${h.id.replace(/^osm:/, "")}`, title: h.name });
  }
  const town = (m: string) => m.replace(/^Δήμος\s+/, "");

  const native = (id: string) => id.slice(id.indexOf(":") + 1);
  function badge(id: string, label?: string | null) {
    const l = byId.get(id);
    const text = l?.label ?? label ?? native(id);
    if (isBusId(id)) { const c = app.lineColor(native(id)); return { text, bg: c.bg, fg: c.fg }; }
    const bg = l?.color ?? "#6b7280";
    return { text, bg, fg: badgeTextColor(bg, l?.text_color) };
  }
  // Names as on the cards («Πειραιάς - Σύνταγμα», not the feed's capitals); written again when the accents land with the stops.
  const tc = $derived.by(() => { void app.stopIx; return (x: string) => titleCase(x); });
  const lineLabel = (l: V2Line) => l.label ?? l.name;
  const stopModes = (s: StopEntry) => [...new Set(s[4].map(chipOf).filter((c): c is Chip => !!c))];


  // Swipe down on the head of the modal (or from .results when scrolled to top) closes it, as Escape does.
  let swipeY: number | null = null;
  let dragY: number | null = null;
  let dragDelta = $state(0);
  let dragFromResults = false;
  // At 200% the whole modal scrolls as well as .results: swiping down closes only at the very top of both.
  const atTop = () => !!resultsEl && resultsEl.scrollTop <= 0
    && ((resultsEl.closest(".modal") as HTMLElement | null)?.scrollTop ?? 0) <= 0;
  const swipeStart = (e: PointerEvent) => {
    const t = e.target as Element;
    if (t.closest("input")) { swipeY = null; return; }
    if (t.closest(".results")) {
      swipeY = e.pointerType === "touch" && atTop() ? e.clientY : null;
      return;
    }
    swipeY = e.clientY;
  };
  const swipeEnd = (e: PointerEvent) => { if (swipeY != null && e.clientY - swipeY > 80) close(); swipeY = null; };
  function bindResultsDrag(el: HTMLDivElement) {
    const onStart = (e: TouchEvent) => {
      if (atTop() && e.touches.length === 1) {
        dragY = e.touches[0].clientY;
        dragFromResults = true;
        dragDelta = 0;
      } else {
        dragY = null;
        dragFromResults = false;
      }
    };
    const onMove = (e: TouchEvent) => {
      if (dragY == null || !dragFromResults || e.touches.length !== 1) return;
      const dy = e.touches[0].clientY - dragY;
      if (!atTop() || dy < 0) {
        dragY = null;
        dragDelta = 0;
        dragFromResults = false;
        return;
      }
      if (dy > 8) {
        dragDelta = dy;
        if (e.cancelable) e.preventDefault();
      }
    };
    const onEnd = () => {
      const shouldClose = dragFromResults && dragDelta > 80;
      dragY = null;
      dragDelta = 0;
      dragFromResults = false;
      if (shouldClose) close();
    };
    const onHover = (e: PointerEvent) => {
      const btn = (e.target as Element | null)?.closest<HTMLButtonElement>("button.cityhit, button.pick");
      if (!btn || !el.contains(btn)) return;
      const idx = selectable().indexOf(btn);
      if (idx >= 0 && idx !== activeIdx) activeIdx = idx;
    };
    el.addEventListener("touchstart", onStart, { passive: true });
    el.addEventListener("touchmove", onMove, { passive: false });
    el.addEventListener("touchend", onEnd, { passive: true });
    el.addEventListener("touchcancel", onEnd, { passive: true });
    el.addEventListener("pointerover", onHover);
    return () => {
      el.removeEventListener("touchstart", onStart);
      el.removeEventListener("touchmove", onMove);
      el.removeEventListener("touchend", onEnd);
      el.removeEventListener("touchcancel", onEnd);
      el.removeEventListener("pointerover", onHover);
    };
  }

  const selectable = () => resultsEl ? [...resultsEl.querySelectorAll<HTMLButtonElement>("button.cityhit, button.pick")] : [];

  function syncActive(scroll = false) {
    const rows = selectable();
    if (activeIdx >= rows.length) activeIdx = -1;
    let nextId: string | undefined;
    rows.forEach((el, i) => {
      const row = el.closest<HTMLElement>('[role="row"]') ?? el;
      const id = `search-opt-${i}`;
      if (row.id !== id) row.id = id;
      const on = i === activeIdx;
      el.classList.toggle("active", on);
      row.setAttribute("aria-selected", on ? "true" : "false");
      if (on) {
        nextId = id;
        if (scroll) row.scrollIntoView({ block: "nearest" });
      }
    });
    activeId = nextId;
  }

  $effect(() => {
    void isOpen; void activeIdx; void empty; void loading; void cap;
    void cityHits; void foundLines; void foundStops; void foundMuniLines; void foundMuniStops; void foundPlaces;
    void app.favs.lines; void app.favs.stops; void recent;
    void tick().then(() => syncActive(false));
  });

  function onkeydown(e: KeyboardEvent) {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const rows = selectable();
      if (!rows.length) return;
      e.preventDefault();
      activeIdx = stepActiveIndex(activeIdx, e.key === "ArrowDown" ? 1 : -1, rows.length);
      syncActive(true);
    } else if (e.key === "Enter" && e.target === input) {
      e.preventDefault();   // else the key goes on to the opener, focused again by close(), and opens the modal again
      const rows = selectable();
      const target = activeIdx >= 0 ? rows[activeIdx] : rows[0];
      target?.click();
    }
  }
</script>


{#snippet secHeader(id: string, title: string)}
  <div role="row"><div role="columnheader" {id} class="sec-hd">{title}</div></div>
{/snippet}

{#snippet lineRow(id: string, label: string, name: string | undefined)}
  {@const bd = badge(id, label)}
  {@const on = app.isFavLine(id)}
  <div class="row" role="row" aria-selected="false">
    <div class="cell-pick" role="gridcell">
      <button type="button" class="pick" onclick={() => openLine(id, bd.text)}>
        <span class="pill" style:--c={bd.bg} style:--t={bd.fg}>{bd.text}</span>
        <span class="name">{tc(name ?? "")}</span>
      </button>
    </div>
    <div class="cell-act" role="gridcell">
      <button type="button" class="star" class:on aria-pressed={on} aria-label="{on ? 'Αφαίρεση από' : 'Προσθήκη στα'} αγαπημένα: {bd.text}"
        onclick={() => app.toggleFavLine({ id, label: bd.text })}><Icon name={on ? "star-filled" : "star"} size={20} /></button>
    </div>
  </div>
{/snippet}

{#snippet more(n: number, k: "lines" | "stops" | "places")}
  <div role="row">
    <div role="gridcell">
      {#if kind === "all"}
        <button type="button" class="more" onclick={() => (app.finder = k)}>{{ lines: "Όλες οι γραμμές", stops: "Όλες οι στάσεις", places: "Όλα τα μέρη" }[k]} ({n}) ›</button>
      {:else}
        <button type="button" class="more" onclick={() => (shown += PAGE)}>Περισσότερα ({n - shown}) ›</button>
      {/if}
    </div>
  </div>
{/snippet}

{#snippet stopRow(s: StopEntry)}
  <div class="row" role="row" aria-selected="false">
    <div class="cell-pick" role="gridcell">
      <button type="button" class="pick" onclick={() => openStop(s[0], s[1])}>
        <span class="modes">{#each stopModes(s) as c (c)}<Icon name={c} />{/each}</span>
        <span class="name">{tc(s[1])}<Toward dir={towardsOfId(app.stopIx, s[0])} sep /><small>{s[5].slice(0, 6).map(id => byId.get(id)?.label ?? native(id)).join(" · ")}{s[5].length > 6 ? " …" : ""}</small></span>
      </button>
    </div>
  </div>
{/snippet}

{#snippet placeRow(p: Place)}
  {@const sp = savedPlaceOf(app.savedPlaces, p)}
  <div class="row" role="row" aria-selected="false">
    <div class="cell-pick" role="gridcell">
      <button type="button" class="pick" onclick={() => openPlace(p)}>
        <span class="modes">{#if sp}<span class="emoji" aria-hidden="true">{savedPlaceEmoji(sp)}</span>{:else}<Icon name={p.kind === "area" || p.kind === "street" ? p.kind : "pin"} />{/if}</span>
        <span class="name">{p.label}{#if p.hint}<small>{p.hint}</small>{/if}</span>
      </button>
    </div>
    {#if !saveHomeMode && (!p.address || p.address === "matched")}
      <div class="cell-act" role="gridcell">
        <a class="go-btn" href={walkPlaceUrl(p.pts)} target="_blank" rel="noopener" title="Οδηγίες με τα πόδια στο Google Maps"
          aria-label="Οδηγίες με τα πόδια στο Google Maps για {p.label}{p.hint ? `, ${p.hint}` : ''}">
          <Icon name="walk" size={18} />
        </a>
        <button type="button" class="go-btn" onclick={() => planTo(p)} title="Διαδρομή προς εδώ" aria-label="Διαδρομή προς {p.label}{p.hint ? `, ${p.hint}` : ''}">
          <Icon name="directions" size={18} />
        </button>
      </div>
    {/if}
  </div>
{/snippet}

<!-- A press on the backdrop (the dialog element itself, around .modal) closes it. -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions (Escape closes) -->
<dialog bind:this={dialog} aria-label="Αναζήτηση" {onkeydown} oncancel={e => { e.preventDefault(); close(); }}
  onclick={e => { if (e.target === e.currentTarget) close(); }} onpointerdown={swipeStart} onpointerup={swipeEnd} onpointercancel={() => (swipeY = null)}>
  {#if app.finder}
    <div class="modal" class:dragging={dragDelta > 0} style:transform={dragDelta ? `translateY(${dragDelta}px)` : undefined}>
      <div class="handle" aria-hidden="true"><i></i></div>
      <div class="top">
        <div class="field" class:has-q={!!query}>
          <input bind:this={input} bind:value={query} type="search" enterkeyhint="search" autocomplete="off" spellcheck="false"
            role="combobox" aria-autocomplete="list" aria-haspopup="grid" aria-expanded={hasResultsGrid} aria-controls={hasResultsGrid ? "search-results" : undefined}
            placeholder={saveHomeMode ? "Γράψε διεύθυνση ή περιοχή" : "Στάση, γραμμή ή μέρος, π.χ. Σύνταγμα, 040"}
            aria-label={savePlaceKind === "work" ? "Αναζήτηση δουλειάς" : savePlaceKind === "home" ? "Αναζήτηση σπιτιού" : "Αναζήτηση γραμμής, στάσης ή μέρους"}
            aria-activedescendant={activeId} />
          {#if query}
            <button type="button" class="clear" aria-label="Καθαρισμός αναζήτησης"
              onclick={() => { query = ""; input?.focus(); }}><Icon name="close" size={16} /></button>
          {/if}
        </div>
        <button type="button" class="x" aria-label="Κλείσιμο" onclick={() => close()}><Icon name="close" size={18} /></button>
      </div>
      {#if !saveHomeMode}
        <div class="seg" role="group" aria-label="Τι ψάχνω">
          {#each KINDS as [k, t] (k)}
            <button type="button" aria-pressed={kind === k} onclick={() => (app.finder = k)}>{t}</button>
          {/each}
        </div>
      {:else}<p class="save-prompt">{savePlaceKind === "work" ? "Πού είναι η δουλειά σου; Διάλεξε ένα αποτέλεσμα για να το αποθηκεύσω." : "Πού είναι το σπίτι σου; Διάλεξε ένα αποτέλεσμα για να το αποθηκεύσω."}</p>{/if}
      {#if app.cityInfo.rail && !saveHomeMode}<!-- one mode only (buses) elsewhere: no chips -->
      <div class="chips" role="group" aria-label="Μέσο">
        <button type="button" class="chip" aria-pressed={!chips.length} onclick={() => (chips = [])}>Όλα</button>
        {#each CHIPS as [c, t] (c)}
          <button type="button" class="chip" aria-pressed={chips.includes(c)} onclick={() => (chips = toggleChip(chips, c))}><Icon name={c} />{t}</button>
        {/each}
      </div>
      {/if}
      <div class="results" bind:this={resultsEl} {@attach bindResultsDrag}>
        {#if failed && !saveHomeMode}
          <p class="muted" role="alert">Δεν φόρτωσε η λίστα. <button type="button" class="link" onclick={load}>Δοκίμασε ξανά</button></p>
        {/if}

        {#if hasResultsGrid}
          <div id="search-results" role="grid" aria-label="Αποτελέσματα αναζήτησης">
            {#if cityHits.length}
              <div class="citysug" role="rowgroup" aria-label="Πόλη">
                {#each cityHits.slice(0, 3) as id (id)}
                  <div class="row" role="row" aria-selected="false">
                    <div class="cell-pick" role="gridcell">
                      <button type="button" class="cityhit" onclick={() => changeCity(id)} aria-label="Αλλαγή πόλης: {CITIES[id].name}">
                        <span class="cityico"><Icon name="pin" size={22} /></span>
                        <span class="citytxt"><small>Πόλη · πάτα για αλλαγή πόλης</small><b>{CITIES[id].name}</b><span class="caps">{cityCapabilities(CITIES[id]).join(" · ")}</span></span>
                        <span class="chev" aria-hidden="true">›</span>
                      </button>
                    </div>
                  </div>
                {/each}
              </div>
            {/if}

            {#if empty}
              {#if showSaved}
                <div role="rowgroup" aria-labelledby="search-sec-saved">
                  {@render secHeader("search-sec-saved", savePlaceKind === "work" ? "Αποθηκευμένη δουλειά" : savePlaceKind === "home" ? "Αποθηκευμένο σπίτι" : "Αποθηκευμένα μέρη")}
                  {#each saved as p}{@render placeRow(p)}{/each}
                </div>
              {/if}
              {#if !saveHomeMode}
                {#if favLines.length}
                  <div role="rowgroup" aria-labelledby="search-sec-fav-lines">
                    {@render secHeader("search-sec-fav-lines", "Αγαπημένες γραμμές")}
                    {#each favLines as l (l.id)}{@render lineRow(l.id, l.label, byId.get(l.id)?.name)}{/each}
                  </div>
                {/if}
                {#if favStops.length}
                  <div role="rowgroup" aria-labelledby="search-sec-fav-stops">
                    {@render secHeader("search-sec-fav-stops", "Αγαπημένες στάσεις")}
                    {#each favStops as s (s.id)}{@render stopRow(stopById.get(s.id) ?? [s.id, s.name, s.lat, s.lon, [], []])}{/each}
                  </div>
                {/if}
                {#if rec.length}
                  <div role="rowgroup" aria-labelledby="search-sec-recent">
                    {@render secHeader("search-sec-recent", "Πρόσφατα")}
                    {#each rec as r (r.kind + r.id)}
                      {#if r.kind === "line"}{@render lineRow(r.id, r.label, byId.get(r.id)?.name)}
                      {:else}{@render stopRow(stopById.get(r.id) ?? [r.id, r.label, 0, 0, [], []])}{/if}
                    {/each}
                  </div>
                {/if}
              {/if}
            {:else if !loading || saveHomeMode}
              {#if foundLines.length}
                <div role="rowgroup" aria-labelledby="search-sec-lines">
                  {@render secHeader("search-sec-lines", "Γραμμές")}
                  {#each foundLines.slice(0, cap) as l (l.id)}{@render lineRow(l.id, lineLabel(l), l.name)}{/each}
                  {#if foundLines.length > cap}{@render more(foundLines.length, "lines")}{/if}
                </div>
              {/if}
              {#if foundStops.length}
                <div role="rowgroup" aria-labelledby="search-sec-stops">
                  {@render secHeader("search-sec-stops", "Στάσεις")}
                  {#each foundStops.slice(0, cap) as s (s[0])}{@render stopRow(s)}{/each}
                  {#if foundStops.length > cap}{@render more(foundStops.length, "stops")}{/if}
                </div>
              {/if}
              {#if foundMuniLines.length || foundMuniStops.length}
                <div role="rowgroup" aria-labelledby="search-sec-muni">
                  {@render secHeader("search-sec-muni", "Δημοτικά")}
                  {#each foundMuniLines.slice(0, cap) as c (c.id)}
                    <div class="row" role="row" aria-selected="false">
                      <div class="cell-pick" role="gridcell">
                        <button type="button" class="pick" onclick={() => openMuniLine(c)}>
                          <span class="pill muni">{c.ref ?? "Δ"}</span>
                          <span class="name">{c.name}<small>{town(c.municipality)} · πρόγραμμα, όχι live</small></span>
                        </button>
                      </div>
                    </div>
                  {/each}
                  {#each foundMuniStops.slice(0, cap) as h (h.id)}
                    <div class="row" role="row" aria-selected="false">
                      <div class="cell-pick" role="gridcell">
                        <button type="button" class="pick" onclick={() => openMuniStop(h)}>
                          <span class="modes"><Icon name="bus" /></span>
                          <span class="name">{h.name}<small>Δημοτική στάση{h.municipality ? ` · ${town(h.municipality)}` : ""}</small></span>
                        </button>
                      </div>
                    </div>
                  {/each}
                  {#if foundMuniLines.length > cap}{@render more(foundMuniLines.length, "lines")}{/if}
                  {#if foundMuniStops.length > cap}{@render more(foundMuniStops.length, "stops")}{/if}
                </div>
              {/if}
              {#if foundPlaces.length}
                <div role="rowgroup" aria-labelledby="search-sec-places">
                  {@render secHeader("search-sec-places", "Μέρη")}
                  {#each foundPlaces.slice(0, cap) as p (`${p.kind}|${p.label}|${p.pts[0].join()}`)}{@render placeRow(p)}{/each}
                  {#if foundPlaces.length > cap}{@render more(foundPlaces.length, "places")}{/if}
                </div>
              {/if}
            {/if}
          </div>
        {/if}

        <p role="status" aria-live="polite" aria-atomic="true" class={statusVisible ? "muted" : "sr"}>{statusText}</p>
      </div>
    </div>
  {/if}
</dialog>

<style>
  dialog { width: 560px; max-width: calc(100% - 24px); max-height: 80vh; margin: calc(10vh + env(safe-area-inset-top)) auto 0; padding: 0;
    border: 0; border-radius: var(--r-lg); background: var(--bg); color: var(--fg); box-shadow: var(--shadow); }
  dialog::backdrop { background: rgba(0, 0, 0, .35); }
  .modal { display: flex; flex-direction: column; max-height: 80vh; padding: 12px; transition: transform .18s ease-out; }
  .modal.dragging { transition: none; }
  .handle { display: none; }
  .top { display: flex; gap: 6px; align-items: center; }
  .top, .seg, .chips { touch-action: none; }   /* the head is for the swipe down, not for panning */
  .field { position: relative; flex: 1; min-width: 0; display: flex; align-items: center; }
  input { flex: 1; width: 100%; min-width: 0; min-height: 44px; padding: 8px 12px; border: 1px solid transparent; border-radius: 10px;
    background: var(--control); color: var(--fg); font: inherit; font-size: max(16px, 1rem); /* 16px stops iOS zooming on focus */ }
  .field.has-q input { padding-right: 42px; }
  input::-webkit-search-cancel-button { display: none; -webkit-appearance: none; }
  input:focus { outline: 2px solid var(--accent); outline-offset: 0; }
  .clear { position: absolute; right: 2px; width: 38px; height: 38px; display: grid; place-items: center;
    border: 0; border-radius: 8px; background: none; color: var(--muted); cursor: pointer; }
  .clear:hover { background: var(--control-hover); color: var(--fg); }
  .x { display: grid; place-items: center; flex: none; width: 44px; height: 44px; border: 0; border-radius: 10px; background: none; color: var(--muted); cursor: pointer; }
  .x:hover { background: var(--control); }
  .seg { display: flex; gap: 2px; margin-top: 12px; padding: 2px; border-radius: 10px; background: var(--control); }
  .seg button { flex: 1; min-height: 36px; border: 0; border-radius: 8px; background: none; color: inherit; font: inherit; font-size: .8125rem; cursor: pointer; }
  .seg button[aria-pressed="true"] { background: var(--accent-soft); color: var(--accent); font-weight: 600; box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 22%, transparent); }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
  .citysug { display: flex; flex-direction: column; gap: 6px; margin: 8px 0 4px; }
  .cityhit { display: flex; align-items: center; gap: 10px; width: 100%; min-height: 58px; padding: 8px 12px;
    border: 1.5px solid var(--accent); border-radius: 14px; background: var(--accent-soft); color: var(--fg); font: inherit;
    text-align: left; cursor: pointer; }
  .cityhit:hover, .cityhit:global(.active) { filter: brightness(1.04); }
  .cityhit:global(.active) { outline: 2px solid var(--accent); outline-offset: -2px; }
  .cityico { flex: none; display: grid; place-items: center; width: 36px; height: 36px; border-radius: 50%;
    background: var(--accent); color: var(--on-accent); }
  .citytxt { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
  .citytxt small { color: var(--accent); font-size: .75rem; font-weight: 600; }
  .citytxt b { font-size: 1.125rem; font-weight: 800; letter-spacing: -0.01em; }
  .caps { color: var(--muted); font-size: .6875rem; }
  .cityhit .chev { color: var(--accent); font-size: 1.5rem; line-height: 1; }
  .chip { display: inline-flex; align-items: center; gap: 5px; min-height: 36px; padding: 0 12px; border: 1px solid var(--border);
    border-radius: 18px; background: none; color: inherit; font: inherit; font-size: .8125rem; cursor: pointer; }
  .chip[aria-pressed="true"] { border-color: var(--accent); color: var(--accent); font-weight: 600; }
  .results { position: relative; flex: 1; min-height: 0; margin-top: 8px; overflow-y: auto; overscroll-behavior: contain; }
  .sr { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; border: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .sec-hd { margin: 12px 8px 4px; color: var(--muted); font-size: .75rem; font-weight: 600; }
  .row { display: flex; align-items: center; }
  .cell-pick { flex: 1; min-width: 0; display: flex; }
  .cell-act { flex: none; display: flex; }
  .pick { flex: 1; min-width: 0; display: flex; align-items: center; gap: 12px; min-height: 44px; padding: 4px 8px; border: 0; border-radius: 8px;
    background: none; color: inherit; font: inherit; font-size: var(--fs-body); line-height: 1.35; text-align: left; cursor: pointer; }
  .pick:hover, .pick:global(.active) { background: var(--control); }
  /* The shared line badge (docs/design-unify-2026-11.md), as on the cards. */
  .pill { flex: none; display: inline-flex; align-items: center; justify-content: center; min-width: 44px; min-height: 30px; padding: 0 8px; border-radius: var(--r-sm);
    background: var(--c); color: var(--t); font-size: var(--fs-badge); font-weight: 800; font-variant-numeric: tabular-nums; }
  .pill.muni { --c: #6b5b8f; --t: #fff; }
  .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .name small { display: block; color: var(--muted); font-size: .75rem; overflow: hidden; text-overflow: ellipsis; }
  .go-btn { flex: none; width: 44px; height: 44px; display: inline-flex; align-items: center; justify-content: center;
    border: 0; border-radius: 8px; background: none; color: var(--accent); cursor: pointer; text-decoration: none; }
  .go-btn:hover { background: var(--control); }
  .modes { flex: none; display: inline-flex; justify-content: center; gap: 4px; min-width: 44px;   /* centred under the badges */
    color: var(--muted); }
  .emoji { display: inline-grid; place-items: center; width: 30px; height: 30px; font-size: 1.3125rem; }
  .star { flex: none; width: 44px; height: 44px; border: 0; border-radius: 8px; background: none; color: var(--muted); font-size: 1.125rem; cursor: pointer; }
  .star.on { color: var(--star); }
  .star:hover { background: var(--control); }
  .more, .link { min-height: 40px; padding: 0 8px; border: 0; background: none; color: var(--accent); font: inherit; font-size: .8125rem; font-weight: 600; cursor: pointer; }
  .link { display: inline-flex; align-items: center; min-width: var(--target-min); min-height: var(--target-min); padding: 0 4px; }
  .muted { margin: 8px; color: var(--muted); font-size: .8125rem; }
  .save-prompt { margin: 8px 2px 0; color: var(--muted); font-size: .8125rem; }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  @media (pointer: coarse) {
    .clear { width: 44px; height: 44px; right: 0; }
    .seg button, .chip, .more { min-height: 44px; }
  }
  @media (max-width: 719px) {
    dialog { width: 100%; max-width: none; height: 100%; max-height: none; margin: 0; border-radius: 0; }
    .modal { height: 100%; max-height: none; box-sizing: border-box;
      padding: calc(8px + env(safe-area-inset-top)) 12px calc(10px + env(safe-area-inset-bottom)); }
    .chip { padding: 0 12px; }
    .chip :global(svg) { display: none; }   /* the five fit on one line; the icons are on the rows below */
    .handle { display: flex; justify-content: center; padding: 0 0 8px; touch-action: none; }
    .handle i { width: 36px; height: 4px; border-radius: 2px; background: var(--border); }
  }
  @container app (max-width: 16rem) {
    .modal { overflow-y: auto; }
    .top { position: sticky; top: 0; z-index: 1; background: var(--bg); }
    .seg, .chips { touch-action: pan-y; }
    .seg { display: grid; grid-template-columns: 1fr 1fr; }
    .results { flex: none; overflow: visible; }
    .name, .name small { white-space: normal; overflow-wrap: anywhere; }
    .pick:has(.pill) { flex-wrap: wrap; gap: 4px 12px; padding-block: 8px; }
    .pick:has(.pill) .name { flex-basis: 100%; }
  }
</style>
