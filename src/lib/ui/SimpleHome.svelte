<script lang="ts">
  // The Simple mode's page: «Οι στάσεις μου» when a stop is saved, else the first-run steps
  // (step 1: find near or by name, step 2: which pole, step 3 is the stop card itself).
  import { onMount, tick, untrack } from "svelte";
  import { busNative, isBusId } from "../busNs";
  import { CITIES, nearestCity } from "../cities";
  import type { FavStop } from "../favs";
  import { busStopCard } from "../legacy";
  import type { Card } from "../cards";
  import { elsewhere, nearbyGroups, nearbyRail, titleCase, walkMin } from "../nearby";
  import { fold } from "../search";
  import { poleChoices } from "../simple";
  import { pickFavStop } from "../smartHome";
  import type { AppState } from "../state.svelte";
  import { stopIndex } from "../stops";
  import { towardsOf } from "../towards";
  import { places, searchPlaces } from "../trip";
  import type { Place } from "../geo";
  import Icon from "./Icon.svelte";
  import LineChip from "./LineChip.svelte";
  import Loading from "./Loading.svelte";

  let { app, hidden = false }: { app: AppState; hidden?: boolean } = $props();

  type Step = "ask" | "near" | "name" | "pole";
  type GeoState = "idle" | "waiting" | "denied" | "unavailable" | "ok";
  const STEPS: readonly Step[] = ["ask", "near", "name", "pole"];
  const isStep = (v: unknown): v is Step => typeof v === "string" && (STEPS as readonly string[]).includes(v);

  let step = $state<Step | null>(null);
  let query = $state("");
  let geoState = $state<GeoState>("idle");
  let pos = $state<[number, number] | null>(null);   // [lat, lon], like app.myPos
  let group = $state<{ name: string; idx: number[] } | null>(null);
  let stopsFailed = $state(false);
  let loadingStops = $state(false);
  let h2El = $state<HTMLHeadingElement>();

  // This page load's id for the history entries it pushed; after a reload they no longer count.
  const sid = Math.random().toString(36).slice(2);
  const pushed = new Set<string>();
  let seq = 0;

  const saved = $derived(app.favs.stops);
  const view = $derived<"home" | Step>(
    step === "near" ? "near" : step === "name" ? "name" : step === "pole" ? "pole" : step === "ask" ? "ask" : saved.length ? "home" : "ask",
  );
  const title = $derived(
    view === "home" ? "Οι στάσεις μου" : view === "ask" ? "Ποια στάση θέλεις;" : view === "near" ? "Στάσεις κοντά σου"
      : view === "name" ? "Γράψε όνομα στάσης" : "Προς τα πού πας;",
  );

  async function reloadStops() {
    if (loadingStops) return;
    loadingStops = true;
    stopsFailed = false;
    const ix = await app.loadStops();
    loadingStops = false;
    if (!ix) stopsFailed = true;
  }
  void reloadStops();

  // History steps beside CardNav: the pushed entry carries the card state as well (spread), and our sid/token.
  function go(next: Step) {
    step = next;
    seq++;
    const token = `${sid}:${seq}`;
    pushed.add(token);
    const prev = history.state && typeof history.state === "object" ? history.state : {};
    history.pushState({ ...prev, step: next, sid, token }, "");
  }
  function back() {
    history.back();
  }
  function onPop(e: PopStateEvent) {
    const st = e.state as { step?: unknown; sid?: unknown; token?: unknown } | null;
    if (st && st.sid === sid && typeof st.token === "string" && pushed.has(st.token) && isStep(st.step)) {
      if (st.step === "pole" && !group) { step = null; return; }
      step = st.step;
      return;
    }
    step = null;
    group = null;
  }
  onMount(() => {
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
  });

  // Start: once per load and once after a switch to Simple, open the favourite stop (not a deep link,
  // no card open). `me` only when the device already has a fix: Simple never asks for GPS here.
  let started = false;
  $effect(() => {
    if (started || !app.simple) return;
    started = true;
    untrack(() => {
      if (app.linked || app.simpleMap || app.stack.length || app.selectedPlace || app.plannerOpen || app.finder) return;
      const stops = app.favs.stops;
      if (!stops.length) return;
      const home = app.savedPlaces.find(s => s.kind === "home")?.place ?? null;
      const work = app.savedPlaces.find(s => s.kind === "work")?.place ?? null;
      const here = app.myPos ? ([app.myPos[0], app.myPos[1]] as [number, number]) : null;
      const fav = pickFavStop(stops, {
        nowS: Math.floor(app.serverTick / 1000),
        home: home?.pts[0] ?? null,
        work: work?.pts[0] ?? null,
        ...(here ? { me: here } : {}),
      });
      if (fav) app.open({ kind: "stop", id: fav.id, title: fav.name }, { frame: false });
    });
  });

  // After a save or removal the page starts from its normal start: no stale step lingers in the session.
  let favKey = untrack(() => app.favs.stops.map(s => s.id).join("|"));
  $effect(() => {
    const key = app.favs.stops.map(s => s.id).join("|");
    if (key === favKey) return;
    favKey = key;
    step = null;
    group = null;
    query = "";
    pushed.clear();
  });

  // Focus the new h2 after each step (and when a card closes back onto the page).
  let focusKey = "";
  let wasHidden = true;
  let firstFocus = true;
  $effect(() => {
    if (firstFocus) {
      firstFocus = false;
      wasHidden = hidden;
      focusKey = `${view}|${step ?? ""}`;
      return;
    }
    if (hidden) { wasHidden = true; return; }
    const key = `${view}|${step ?? ""}`;
    if (!wasHidden && key === focusKey) return;
    wasHidden = false;
    focusKey = key;
    void tick().then(() => { if (!hidden) h2El?.focus({ preventScroll: true }); });
  });

  // Step 1: find near. getCurrentPosition runs only from this click handler (no watch, no permission query).
  function findNear() {
    go("near");
    geoState = "waiting";
    pos = null;
    if (typeof navigator === "undefined" || !navigator.geolocation) { geoState = "unavailable"; return; }
    navigator.geolocation.getCurrentPosition(
      p => { pos = [p.coords.latitude, p.coords.longitude]; geoState = "ok"; },
      e => { geoState = e && e.code === 1 ? "denied" : "unavailable"; },
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 },
    );
  }

  const fixCity = $derived(pos ? nearestCity([pos[1], pos[0]]) : null);
  const away = $derived(elsewhere({ fixCity, cityId: app.cityId, hasPos: !!pos, locked: app.cityLocked }));

  const nearRows = $derived.by(() => {
    if (!pos || !app.stopIx || geoState !== "ok" || away) return [];
    const groups = nearbyGroups(app.stopIx, pos, { radiusM: 600, max: 8 });
    const rails = nearbyRail(pos, app.metro, app.suburban, 900);
    return [
      ...groups.map(g => ({ kind: "bus" as const, key: `b:${g.name}:${g.idx[0]}`, name: g.name, lines: g.lines, m: g.m, idx: g.idx, card: null, mode: null })),
      ...rails.map(r => ({ kind: "rail" as const, key: `r:${r.card.id}`, name: r.name, lines: r.lines, m: r.m, idx: [] as number[], card: r.card, mode: r.kind })),
    ].sort((a, b) => a.m - b.m || a.name.localeCompare(b.name, "el"));
  });

  // The rail stations near the user need their data; loaded when the near list is shown with a fix.
  $effect(() => {
    if (view === "near" && pos && geoState === "ok") {
      app.loadMetro();
      app.loadSuburban();
    }
  });

  const ix = $derived(app.stopIx);
  const foundPlaces = $derived(ix && query.trim() ? searchPlaces(places(ix), query) : []);

  function idxsOf(p: Place): number[] {
    const cur = app.stopIx;
    if (!cur) return [];
    const key = fold(p.label);
    const pts = new Set(p.pts.map(q => `${q[0]},${q[1]}`));
    return cur.s.flatMap((s, k) => (fold(s[0]) === key && pts.has(`${s[1]},${s[2]}`) ? [k] : []));
  }

  function pickGroup(name: string, idx: number[]) {
    if (!app.stopIx || !idx.length) return;
    const poles = poleChoices(app.stopIx, idx);
    if (!poles.length) return;
    group = { name, idx };
    if (poles.length === 1) openPole(poles[0].id, name);
    else go("pole");
  }
  function openPole(id: string, name: string) {
    app.open(busStopCard(id, titleCase(name)), { frame: false });
  }
  function openStop(s: FavStop) {
    app.open({ kind: "stop", id: s.id, title: s.name }, { frame: false });
  }
  function openRail(card: Card) {
    app.open(card, { frame: false });
  }
  const poles = $derived(group && app.stopIx ? poleChoices(app.stopIx, group.idx) : []);

  function lineSummary(lines: string[]) {
    if (!lines.length) return "";
    if (lines.length <= 4) return lines.join(", ");
    return `${lines.slice(0, 4).join(", ")} και ${lines.length - 4} ακόμη`;
  }
  function stopDir(s: FavStop): string[] {
    if (!app.stopIx || !isBusId(s.id)) return [];
    const i = stopIndex(app.stopIx, busNative(s.id));
    return i >= 0 ? towardsOf(app.stopIx, i).towards : [];
  }
  function citySwitch(c: NonNullable<typeof fixCity>) {
    app.setCity(c, false);
  }
  const retry = () => { void reloadStops(); };
</script>

{#snippet backButton()}
  <button type="button" class="back" onclick={back}>
    <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5l-5 5 5 5" /></svg>
    Πίσω
  </button>
{/snippet}

{#snippet chevron()}
  <span class="end"><Icon name="chevron" size={20} /></span>
{/snippet}

{#snippet magnifier()}
  <svg class="row-ico" viewBox="0 0 20 20" width="28" height="28" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="8.5" cy="8.5" r="5.5" /><path d="M12.6 12.6L17 17" /></svg>
{/snippet}

{#snippet nameRow()}
  <button type="button" class="row ico" onclick={() => go("name")}>
    {@render magnifier()}
    <span class="body"><b>Γράψε όνομα στάσης</b></span>
    {@render chevron()}
  </button>
{/snippet}

{#snippet settingsRow()}
  <button type="button" class="quiet settings-btn" onclick={() => app.openPanel("layers")}>Ρυθμίσεις</button>
{/snippet}

<div class="simple-home" hidden={hidden} inert={hidden}>
  {#if view !== "home" && (view !== "ask" || step === "ask")}
    {@render backButton()}
  {/if}
  <h2 bind:this={h2El} tabindex="-1">{title}</h2>

  {#if view === "home"}
    <ul class="list">
      {#each saved as s (s.id)}
        {@const dir = stopDir(s)}
        <li>
          <button type="button" class="row stop-row" onclick={() => openStop(s)}>
            <span class="body">
              <b>{titleCase(s.name)}</b>
              {#if dir.length}<span class="sm">προς {dir.map(titleCase).join(", ")}</span>{/if}
            </span>
            {@render chevron()}
          </button>
        </li>
      {/each}
    </ul>
    <button type="button" class="quiet" onclick={() => go("ask")}>Βρες άλλη στάση</button>
    {@render settingsRow()}

  {:else if view === "ask"}
    {#if !app.stopIx}
      {#if stopsFailed}
        <p class="msg">Δεν φόρτωσαν οι στάσεις.</p>
        <button type="button" class="quiet" onclick={retry}>Ξαναδοκίμασε</button>
      {:else}
        <Loading label="Φόρτωση στάσεων" />
      {/if}
    {:else}
      <ul class="list ask-list">
        <li>
          <button type="button" class="row ico" onclick={findNear}>
            <Icon name="near" size={28} />
            <span class="body"><b>Βρες στάσεις κοντά μου</b></span>
            {@render chevron()}
          </button>
        </li>
        <li>{@render nameRow()}</li>
      </ul>
    {/if}
    {@render settingsRow()}

  {:else if view === "near"}
    {#if geoState === "waiting"}
      <p class="status" role="status">Βρίσκω τη θέση σου…</p>
    {:else if geoState === "denied"}
      <p class="msg">Ο browser δεν δίνει τη θέση σου. Γράψε το όνομα της στάσης.</p>
    {:else if geoState === "unavailable"}
      <p class="msg">Δεν βρέθηκε η θέση σου. Δοκίμασε ξανά ή γράψε το όνομα της στάσης.</p>
    {:else if geoState === "ok" && away && fixCity}
      <button type="button" class="use" onclick={() => citySwitch(fixCity)}>Πήγαινε {CITIES[fixCity].inName}</button>
    {:else if geoState === "ok"}
      {#if !app.stopIx}
        {#if stopsFailed}
          <p class="msg">Δεν φόρτωσαν οι στάσεις.</p>
          <button type="button" class="quiet" onclick={retry}>Ξαναδοκίμασε</button>
        {:else}
          <Loading label="Φόρτωση στάσεων" />
        {/if}
      {:else if nearRows.length}
        <ul class="list near-list">
          {#each nearRows as r (r.key)}
            <li>
              <button type="button" class="row" onclick={() => (r.kind === "bus" ? pickGroup(r.name, r.idx) : openRail(r.card!))}>
                <span class="body">
                  <b>{#if r.mode}<Icon name={r.mode} size={18} />{" "}{/if}{titleCase(r.name)}</b>
                  {#if r.lines.length}<span class="sm">{lineSummary(r.lines)}</span>{/if}
                </span>
                <span class="end walk">{walkMin(r.m)}′ με τα πόδια</span>
              </button>
            </li>
          {/each}
        </ul>
      {:else}
        <p class="msg">Δεν υπάρχει στάση κοντά σου.</p>
      {/if}
    {/if}
    {#if geoState !== "ok" || (!nearRows.length && !away)}
      <ul class="list single">
        <li>{@render nameRow()}</li>
      </ul>
    {/if}

  {:else if view === "name"}
    {#if !app.stopIx}
      {#if stopsFailed}
        <p class="msg">Δεν φόρτωσαν οι στάσεις.</p>
        <button type="button" class="quiet" onclick={retry}>Ξαναδοκίμασε</button>
      {:else}
        <Loading label="Φόρτωση στάσεων" />
      {/if}
    {:else}
      <input class="text" type="search" aria-label="Όνομα στάσης" placeholder="π.χ. Σύνταγμα" autocomplete="off" spellcheck="false" bind:value={query} />
      {#if foundPlaces.length}
        <ul class="list name-list">
          {#each foundPlaces as p (`${p.label}|${p.pts[0]?.join()}`)}
            <li>
              <button type="button" class="row" onclick={() => pickGroup(p.label, idxsOf(p))}>
                <span class="body">
                  <b>{titleCase(p.label)}</b>
                  {#if p.lines.length}<span class="sm">{lineSummary(p.lines)}</span>{/if}
                </span>
                {@render chevron()}
              </button>
            </li>
          {/each}
        </ul>
      {:else if query.trim()}
        <p class="msg">Δεν βρέθηκε στάση με αυτό το όνομα.</p>
      {/if}
      <ul class="list metro-list">
        <li>
          <button type="button" class="row ico" onclick={() => (app.finder = "all")}>
            <Icon name="metro" size={26} />
            <span class="body"><b>Μετρό, τραμ και γραμμές</b></span>
            {@render chevron()}
          </button>
        </li>
      </ul>
    {/if}

  {:else if view === "pole"}
    <p class="sub">{titleCase(group?.name ?? "")}</p>
    <ul class="list pole-list">
      {#each poles as pole (pole.id)}
        <li>
          <button type="button" class="row pole-row" onclick={() => openPole(pole.id, group?.name ?? "")}>
            <span class="body">
              <b>{pole.towards.length ? `προς ${pole.towards.map(titleCase).join(", ")}` : `Στάση ${titleCase(group?.name ?? "")}`}</b>
              {#if pole.next}<span class="sm">Επόμενη στάση: {titleCase(pole.next)}</span>{/if}
              {#if pole.opposite}<span class="sm">Στην απέναντι πλευρά του δρόμου</span>{/if}
              <span class="chips">
                {#each pole.lines as l (l)}
                  {@const c = app.lineColor(l)}
                  <LineChip label={l} bg={c.bg} fg={c.fg} />
                {/each}
              </span>
            </span>
            {@render chevron()}
          </button>
        </li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  .simple-home { pointer-events: auto; width: 100%; max-width: 40rem; margin: 0 auto; flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden;
    overscroll-behavior: contain; padding: 1.25rem .9rem 1.5rem; box-sizing: border-box; font-size: 1rem; line-height: 1.35; }
  .simple-home[hidden] { display: none !important; }
  h2 { margin: 0; font-size: 1.375rem; line-height: 1.15; letter-spacing: -.01em; text-wrap: balance; overflow-wrap: anywhere; }
  h2:focus { outline: none; }
  .sub { margin: .35rem 0 0; font-size: 1rem; color: var(--muted); overflow-wrap: anywhere; }
  .msg, .status { margin: .8rem 0 0; font-size: .8125rem; color: var(--muted); line-height: 1.4; }
  .status { color: var(--fg); }
  .sm { display: block; font-size: .8125rem; color: var(--muted); overflow-wrap: anywhere; }
  .back { display: inline-flex; align-items: center; gap: .3rem; min-height: 2.4rem; margin: -.5rem 0 .35rem -.35rem; padding: 0 .6rem 0 .3rem;
    border: 0; border-radius: .6rem; background: none; color: var(--accent); font: inherit; font-size: .8125rem; font-weight: 600; cursor: pointer; }
  .back :global(svg) { flex: none; }
  .list { list-style: none; margin: 1rem 0 0; padding: 0; border-top: 1px solid var(--border); }
  .ask-list, .near-list, .name-list, .pole-list { margin-inline: -.9rem; }
  .single, .metro-list { margin-inline: -.9rem; }
  .msg + .list { border-top: 1px solid var(--border); }
  .list + .list { border-top: 0; }
  .list li { border-bottom: 1px solid var(--border); }
  .row { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: .1rem .6rem; width: 100%; min-height: 3.6rem;
    padding: .7rem .9rem; border: 0; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; box-sizing: border-box;
    transition: background-color 160ms cubic-bezier(.22, 1, .36, 1); }
  .row.ico { grid-template-columns: 1.4rem minmax(0, 1fr) auto; min-height: 4.4rem; }
  .row > :global(svg:first-child), .row-ico { grid-column: 1; grid-row: 1; color: var(--accent); }
  .row .body { grid-column: 1; grid-row: 1; }
  .row.ico .body { grid-column: 2; }
  .ask-list .row.ico { min-height: 4.4rem; }
  .row:hover { background: var(--control); }
  .row .body { display: flex; flex-direction: column; gap: .15rem; min-width: 0; }
  .row b { display: flex; align-items: center; gap: .2rem; font-weight: 700; overflow-wrap: anywhere; }
  .row b :global(svg) { color: var(--muted); }
  .row .end { grid-column: 2; grid-row: 1; display: flex; align-items: center; gap: .3rem; color: var(--muted); font-size: .8125rem;
    text-align: right; white-space: nowrap; }
  .row.ico .end { grid-column: 3; }
  .row .end :global(svg) { rotate: -90deg; }
  .row .end.walk { font-variant-numeric: tabular-nums; }
  .row .chips { display: flex; flex-wrap: wrap; gap: .2rem; margin-top: .3rem; }
  .row .chips :global(.chip) { min-width: 2.2rem; min-height: 1.6rem; padding: 0 .4rem; font-size: .8125rem; }
  .text { width: 100%; min-height: 2.8rem; margin-top: .8rem; padding: 0 .7rem; border: 1px solid var(--border-control); border-radius: .6rem;
    background: var(--surface); color: var(--fg); font: inherit; font-size: 1rem; box-sizing: border-box; }
  .text:focus-visible { outline: 2px solid var(--accent); outline-offset: -1px; }
  .quiet { display: flex; align-items: center; justify-content: center; gap: .4rem; width: 100%; min-height: 2.8rem; margin-top: .4rem; padding: 0 .7rem;
    border: 0; border-radius: .6rem; background: var(--control); color: var(--fg); font: inherit; font-size: .8125rem; font-weight: 600; cursor: pointer;
    transition: background-color 160ms cubic-bezier(.22, 1, .36, 1); }
  .quiet:hover { background: var(--control-hover); }
  .use { display: inline-flex; align-items: center; gap: .3rem; min-height: 2.8rem; margin: .8rem 0 0; padding: 0 .7rem; border: 1px solid var(--accent);
    border-radius: .6rem; background: none; color: var(--accent); font: inherit; font-size: .8125rem; font-weight: 600; cursor: pointer; }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  @media (prefers-reduced-motion: reduce) {
    .row, .quiet { transition: none; }
  }
  @media (min-width: 720px) {
    .simple-home { padding: 1.5rem 1.25rem 2rem; }
  }
  @container app (max-width: 16rem) {
    .row { padding-block: .75rem; }
    .row.ico { grid-template-columns: 1.3rem minmax(0, 1fr) auto; }
    .row .end { white-space: normal; max-width: 45%; }
  }
</style>
