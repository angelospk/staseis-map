<script lang="ts">
  // «Κοντά σου»: the bus stops and rail stations near the user (nearby.ts), nearest first, each bus stop with its
  // next buses. Opens with the page when the location is allowed (MapView), and again from the locate button; ×
  // closes it until the next open. Shown while no card and no favourites are open. Live data from /v2, asked
  // again every 15 s while it shows, also when the tab comes back or the network returns.
  import { geocode } from "../geocode";
  import { placeSearch, type PlaceAnswer } from "../placeSearch";
  import { untrack } from "svelte";
  import { fetchV2Stop, peekV2Stop } from "../api";
  import { busVehicleCard } from "../legacy";
  import { distText, elsewhere, foldRows, nearKindLabel, nearbyPlatforms, nearbyRail, orderNearby, rowNote, titleCase, walkMin,
    type NearBus, type NearPlace, type NearRail } from "../nearby";
  import { toward } from "../stops";
  import { stopRows, type StopRow, type V2Arrival } from "../v2";
  import type { AppState } from "../state.svelte";
  import CardSheet, { whenText } from "./CardSheet.svelte";
  import Icon from "./Icon.svelte";
  import Toward from "./Toward.svelte";
  import { towardsOfId } from "../towards";
  import Eta from "./Eta.svelte";
  import { CITIES, findCities, MAIN_CITIES, nearestCity, type CityId } from "../cities";
  import { busId, isBusId } from "../busNs";
  import { needsAddressPin } from "../geo";
  import { savedPlaceOf } from "../savedPlaces";
  import { serviceTag } from "../service";
  import { firstEta } from "../etaPing";
  import EveningCard from "./EveningCard.svelte";
  import SmartHomeCard from "./SmartHomeCard.svelte";

  let { app }: { app: AppState } = $props();

  function saveAs(place: PlaceAnswer["places"][number], kind: "home" | "work") {
    if (needsAddressPin(place)) { app.savePlaceAfterPin = kind; app.startAddressPin(place); return; }
    const existing = savedPlaceOf(app.savedPlaces, place);
    app.savePlace(place, kind, existing?.name, existing?.emoji?.trim());
  }

  function pickCity(c: CityId) {
    app.nearPin = null;
    app.setCity(c);
    app.nearOpen = false;   // the map, not the empty list, is what to look at now
  }

  // The picker's search over the citybus.gr cities (the two big buttons need no search).
  let query = $state("");
  const found = $derived(findCities(query));
  // The other cities' list is long: it covers the map on a phone, so it opens on a tap or a search.
  let allCities = $state(false);

  let area = $state("");
  let results = $state.raw<PlaceAnswer>({ q: "", places: [], busy: false });
  const search = placeSearch((q, signal) => geocode(q, signal, app.nearAt ?? undefined), a => (results = a));
  $effect(() => {
    if (!app.nearShown || app.choosingCity) area = "";
    else query = "";
    search.set(area);
    return search.stop;
  });

  $effect(() => { if (app.nearPin) area = ""; });

  const POLL_MS = 15_000, PARALLEL = 6, ROWS = 2;
  const native = (id: string) => id.slice(id.indexOf(":") + 1);
  const arrivalsOf = (body: unknown): V2Arrival[] | null => {
    const b = body as { arrivals?: unknown } | null | undefined;
    return b && Array.isArray(b.arrivals) ? (b.arrivals as V2Arrival[]) : null;
  };

  // Each stop's arrivals, by GTFS id; failed: no answer yet for it.
  let boards = $state.raw<Record<string, V2Arrival[]>>({});

  // The stop index (~190 KB gzip) only once there is a point to list stops around.
  $effect(() => { if (app.nearShown && app.nearAt) void app.loadStops(); });
  $effect(() => {
    if (!app.nearShown) return;
    app.loadMetro();
    app.loadSuburban();
  });

  // The city of the last fix (myPos is [lat, lon]), and whether the map shows another one: then the user picks or taps.
  const fixCity = $derived(app.myPos ? nearestCity([app.myPos[1], app.myPos[0]]) : null);
  const away = $derived(elsewhere({ fixCity, cityId: app.cityId, hasPos: !!app.myPos, locked: app.cityLocked }));

  // The bus stops (≤ 600 m) and the metro, tram and suburban stations (≤ 900 m), merged and ordered as on the app,
  // at most 8 cards in all; the nearest station of each kind within 1 km stays even when buses would fill the list.
  const stops = $derived(app.nearShown && app.stopIx && app.nearAt ? nearbyPlatforms(app.stopIx, app.nearAt, app.nearGroups) : []);
  const rails = $derived(app.nearShown && app.nearAt ? nearbyRail(app.nearAt, app.metro, app.suburban, 900) : []);
  const places = $derived(orderNearby(stops, rails, { max: 8, keepM: 1000 }));
  const buses = $derived(places.filter((p): p is NearBus => p.kind === "bus"));
  const ids = $derived(buses.map(p => p.id));
  const idKey = $derived([...ids].sort().join("|"));

  $effect(() => {
    if (!app.nearShown || app.choosingCity || !idKey) return;
    const want = untrack(() => ids);
    // Only the stops near now: the boards of the ones passed on the way go; cached boards show at once.
    untrack(() => {
      const next: Record<string, V2Arrival[]> = {};
      for (const id of want) { const cached = arrivalsOf(peekV2Stop(busId(id))?.body); if (cached) next[id] = cached; }
      boards = next;
    });
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let busy = false;
    const load = async () => {
      if (busy) return;
      busy = true;
      try {
        if (document.visibilityState !== "hidden") {
          const nextBoards: Record<string, V2Arrival[]> = {};
          let next = 0;
          const worker = async () => {
            while (next < want.length && !ac.signal.aborted && document.visibilityState !== "hidden") {
              const id = want[next++], r = await fetchV2Stop(busId(id));
              if (ac.signal.aborted) return;
              const arr = r.status === 200 ? arrivalsOf(r.body) : null;
              if (arr) nextBoards[id] = arr;
            }
          };
          await Promise.all(Array.from({ length: Math.min(PARALLEL, want.length) }, worker));
          if (!ac.signal.aborted && Object.keys(nextBoards).length) boards = { ...boards, ...nextBoards };
        }
      } finally {
        busy = false;
        if (!ac.signal.aborted) timer = setTimeout(load, POLL_MS);
      }
    };
    const wake = () => {
      if (ac.signal.aborted || document.visibilityState === "hidden") return;
      clearTimeout(timer);
      void load();
    };
    document.addEventListener("visibilitychange", wake);
    addEventListener("online", wake);
    void load();
    return () => {
      ac.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
      removeEventListener("online", wake);
    };
  });

  // One stop at a time shows all its lines («Όλες ▾»); the others show their next ROWS buses.
  let openKey = $state<string | null>(null);

  // Keep arrivals and quiet lines separate per platform; a missing answer never borrows the other side.
  type Entry = { place: NearRail; board: null } | { place: NearBus; board: { rows: StopRow[]; quiet: string[] } | null };
  const entries = $derived.by((): Entry[] => {
    const nowS = app.serverTick / 1000;
    return places.map((place): Entry => {
      if (place.kind !== "bus") return { place, board: null };
      const arrivals = boards[place.id] ?? arrivalsOf(peekV2Stop(busId(place.id))?.body);
      if (!arrivals) return { place, board: null };
      const rows = stopRows(arrivals, nowS);
      const moving = new Set(rows.map(r => native(r.line)));
      return { place, board: { rows, quiet: place.lines.filter(l => !moving.has(l)) } };
    });
  });

  $effect(() => { if (app.nearShown && entries.some(e => e.board?.rows.length)) firstEta("near"); });

  function badge(line: string) {
    const c = app.lineColor(isBusId(line) ? native(line) : line);
    return { label: isBusId(line) ? native(line) : line, bg: c.bg, fg: c.fg };
  }

  function openRow(r: StopRow) {
    if (r.vehicle && isBusId(r.line)) app.push(busVehicleCard(native(r.line), native(r.vehicle)));
    else if (r.vehicle) app.push({ kind: "vehicle", id: r.vehicle, line: r.line });
    else app.push({ kind: "line", id: r.line, dir: r.dir ?? undefined });
  }
</script>

<!-- Opened explicitly from the city tab. -->
{#snippet cities()}
  {#if !query.trim()}
  <div class="cities" role="group" aria-label="Πόλη">
    {#each MAIN_CITIES as id (id)}
      <button type="button" class="city" aria-pressed={app.cityId === id} onclick={() => pickCity(id)}>
        <b>{CITIES[id].name}</b><small>{CITIES[id].hint}</small>
      </button>
    {/each}
  </div>
  {/if}
  <input type="search" class="find" placeholder="Βρες πόλη…" aria-label="Βρες πόλη" bind:value={query} />
  {#if !query.trim()}
    <button type="button" class="more" aria-expanded={allCities} onclick={() => (allCities = !allCities)}>
      <span class="chips"></span><span class="lbl">{allCities ? "Λιγότερες πόλεις" : `Όλες οι πόλεις (${found.length})`}</span>
      <span class="chev" class:up={allCities}><Icon name="chevron" size={14} /></span>
    </button>
  {/if}
  {#if found.length && (allCities || query.trim())}
    <div class="picks" role="group" aria-label="Πόλεις">
      {#each found as id (id)}
        {@const tag = serviceTag(CITIES[id].service)}
        <button type="button" class="chip" aria-pressed={app.cityId === id} title={tag ? `${CITIES[id].name} · ${tag}` : CITIES[id].name}
          onclick={() => pickCity(id)}>{CITIES[id].name}{#if tag}<small class="tag">{tag}</small>{/if}</button>
      {/each}
    </div>
  {:else if query.trim()}
    <p class="muted">Καμία πόλη.</p>
  {/if}
{/snippet}

{#snippet arrivals()}
    {#if !app.stopIx}
      <p class="muted">Φορτώνω τις στάσεις…</p>
    {:else if !places.length}
      <p class="muted">Καμία στάση σε 1 χλμ.</p>
    {:else}
      {#each entries as e (e.place.kind === "bus" ? `b:${e.place.id}` : `r:${e.place.card.id}`)}
        {#if e.place.kind === "bus"}
          {@const stop = e.place}
          {@const b = e.board}
          {@const open = openKey === stop.id}
          {@const f = b ? foldRows(b.rows, b.quiet, ROWS, open) : { shown: [], rest: stop.lines, more: true }}
          {@const shown = f.shown}
          {@const rest = f.rest}
          {@const name = titleCase(stop.name)}
          {@const dir = towardsOfId(app.stopIx, busId(stop.id))}
          <section class="stop" aria-label="Στάση {name}">
            <div class="shead">
              <div class="who">
                <button type="button" class="name" onclick={() => app.push({ kind: "stop", id: busId(stop.id), title: name })}>
                  <span>{name}<span class="go"><Icon name="chevron" size={16} /></span></span>
                  {#if dir}<span class="tow"><Toward {dir} /></span>{/if}
                </button>
                <div class="meta">{nearKindLabel("bus")} · {distText(stop.m)}</div>
              </div>
              <span class="walk" title="Περίπου {walkMin(stop.m)}′ με τα πόδια"><Icon name="walk" size={15} /><span class="sr">Με τα πόδια περίπου</span>{walkMin(stop.m)}′</span>
            </div>
            {#if !b}
              <div class="loading" role="status" aria-label="Φόρτωση"><div class="skel"><i></i><span><i></i><i></i></span><i></i></div><div class="skel"><i></i><span><i></i><i></i></span><i></i></div></div>
            {:else if !b.rows.length}
              <p class="muted pad">Καμία άφιξη τώρα.</p>
            {/if}
            {#each shown as r (r.line + "|" + (r.dir ?? r.headsign))}
              {@const bd = badge(r.line)}
              {@const n = rowNote(r.times[0])}
              <button type="button" class="row" onclick={() => openRow(r)}>
                <span class="pill" style:--c={bd.bg} style:--t={bd.fg}>{bd.label}</span>
                <span class="dest"><b>→ {titleCase(toward(r.headsign))}</b><small class={n.tone}>{n.text}</small></span>
                <span class="when"><Eta text={whenText(r.times[0].at, app.serverTick)} tier={r.times[0].live ? "live" : "scheduled"} />{#if r.times[1]}<small>μετά {whenText(r.times[1].at, app.serverTick)}</small>{/if}</span>
              </button>
            {/each}
            {#if open && b?.quiet.length}
              <p class="quiet">Χωρίς λεωφορείο κοντά τώρα: {b.quiet.join(", ")}</p>
            {/if}
            {#if f.more}
              <button type="button" class="more" aria-expanded={open} onclick={() => (openKey = open ? null : stop.id)}>
                <span class="chips">
                  {#if !open}
                    {#each rest.slice(0, 3) as l (l)}<span class="chip">{l}</span>{/each}
                    {#if rest.length > 3}<span class="chip">+{rest.length - 3}</span>{/if}
                  {/if}
                </span>
                <span class="lbl">{open ? "Λιγότερα" : `Όλες (${stop.lines.length})`}</span>
                <span class="chev" class:up={open}><Icon name="chevron" size={14} /></span>
              </button>
            {/if}
          </section>
        {:else}
          {@const rail = e.place}
          {@const name = titleCase(rail.name)}
          <section class="stop rail" aria-label="Στάση {name}">
            <div class="shead">
              <div class="who">
                <button type="button" class="name" onclick={() => app.push(rail.card)}>
                  <span class="rname"><Icon name={rail.kind} size={18} />{name}<span class="go"><Icon name="chevron" size={16} /></span></span>
                </button>
                <div class="meta">{nearKindLabel(rail.kind)} · {distText(rail.m)}</div>
                {#if rail.lines.length}
                  <div class="rlines">{#each rail.lines as l (l)}<span class="chip">{l}</span>{/each}</div>
                {/if}
              </div>
              <span class="walk" title="Περίπου {walkMin(rail.m)}′ με τα πόδια"><Icon name="walk" size={15} /><span class="sr">Με τα πόδια περίπου</span>{walkMin(rail.m)}′</span>
            </div>
          </section>
        {/if}
      {/each}
    {/if}
{/snippet}

{#if app.nearShown}
  <CardSheet {app} key={app.choosingCity ? "cities" : app.nearPin?.at.join() ?? "near"} bar onclose={() => (app.nearOpen = false)}>
    {#snippet header()}
      <h2 class="title">{app.choosingCity ? "Αλλαγή πόλης" : app.nearPin ? "Κοντά στην πινέζα" : "Κοντά σου"}</h2>
    {/snippet}
    {#if app.choosingCity}
      {@render cities()}
    {:else}
      <input type="search" class="find" placeholder="Σε ποια περιοχή ψάχνεις;" aria-label="Αναζήτηση περιοχής" bind:value={area} />
      {#if area.trim()}
        {#if results.busy}
          <p class="muted">Αναζήτηση…</p>
        {:else}
          {#each results.places.slice(0, 6) as place}
            <div class="area-row">
              <button type="button" class="more" onclick={() => { area = ""; app.pinNearby(place.pts[0], place.label); }}>
                <Icon name="pin" size={16} />{place.label} {place.hint ?? ""}
              </button>
              <button type="button" class="home-btn" aria-label="Αποθήκευση ως σπίτι" title="Αποθήκευση ως σπίτι" onclick={() => saveAs(place, "home")}><Icon name="home" size={17} /></button>
              <button type="button" class="home-btn" aria-label="Αποθήκευση ως δουλειά" title="Αποθήκευση ως δουλειά" onclick={() => saveAs(place, "work")}><Icon name="work" size={17} /></button>
            </div>
          {:else}
            <p class="muted">{area.trim().length < 3 ? "Γράψε τουλάχιστον 3 χαρακτήρες." : "Δεν βρέθηκε περιοχή. Δοκίμασε ένα σημείο στον χάρτη."}</p>
          {/each}
        {/if}
      {:else}
        {#if app.nearPin}
          <div class="origin"><Icon name="pin" size={16} />{app.nearPin.label}
            <button type="button" class="home-btn" aria-label="Αποθήκευση ως σπίτι" title="Αποθήκευση ως σπίτι" onclick={() => saveAs({ label: app.nearPin!.label, pts: [app.nearPin!.at], lines: [], kind: "area" }, "home")}><Icon name="home" size={17} /></button>
            <button type="button" class="home-btn" aria-label="Αποθήκευση ως δουλειά" title="Αποθήκευση ως δουλειά" onclick={() => saveAs({ label: app.nearPin!.label, pts: [app.nearPin!.at], lines: [], kind: "area" }, "work")}><Icon name="work" size={17} /></button>
            <button type="button" class="reset" onclick={() => app.locate()}>Η θέση μου</button>
          </div>
        {:else}
          <EveningCard {app} />
          {#if !away && app.cityInfo.ready}<SmartHomeCard {app} />{/if}
        {/if}
        {#if !app.nearPin && (!app.myPos || away)}
          <p class="muted">Πάτησε στον χάρτη για να δεις τις στάσεις γύρω από εκείνο το σημείο.</p>
          {#if away && fixCity}
            <button type="button" class="use" onclick={() => app.setCity(fixCity, false)}>Πήγαινε {CITIES[fixCity].inName}</button>
          {:else if app.locState === "off"}
            <button type="button" class="use" onclick={() => app.locate()}><Icon name="near" size={16} /> Χρήση της θέσης μου</button>
          {:else if app.locState === "denied"}
            <p class="muted">Ο browser δεν δίνει τη θέση σου.</p>
          {:else if app.locState === "unavailable" || away}
            <p class="muted">Δεν βρίσκω τη θέση σου σε αυτή την πόλη.</p>
          {:else}
            <p class="muted">Βρίσκω τη θέση σου…</p>
          {/if}
          <button type="button" class="more" onclick={() => app.openArea()}>
            <span class="lbl">Στάσεις και οχήματα στην περιοχή</span>
            <span class="chev side" aria-hidden="true"><Icon name="chevron" size={14} /></span>
          </button>
        {:else}
          {@render arrivals()}
        {/if}
      {/if}
    {/if}
  </CardSheet>
{/if}

<style>
  .title { color: var(--fg); font-size: var(--fs-title); font-weight: 700; }
  .muted { margin: 4px 0; color: var(--muted); font-size: var(--fs-meta); }
  .muted.pad { margin: 6px 0 8px; }
  .use { min-height: 40px; margin: 4px 0 6px; padding: 0 14px; border: 1px solid var(--accent); border-radius: var(--r-md); background: none; color: var(--accent);
    font: inherit; font-size: .875rem; font-weight: 600; cursor: pointer; }
  .area-row { display: flex; align-items: center; gap: 4px; }
  .area-row .more { flex: 1; }
  .home-btn { display: inline-grid; place-items: center; flex: none; width: 36px; height: 36px; border: 0; border-radius: 9px; background: none; color: var(--muted); cursor: pointer; }
  .home-btn:hover { background: var(--control); color: var(--accent); }
  .origin, .use { display: flex; align-items: center; gap: 6px; }
  .origin { color: var(--fg); font-size: .875rem; margin-bottom: 6px; flex-wrap: wrap; }
  .reset { margin-left: auto; flex: none; color: var(--accent); background: none; border: 0; font: inherit; font-weight: 600; min-height: 36px; cursor: pointer; }
  .cities { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin: 6px 0 4px; }
  .city { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; min-height: 52px; padding: 8px 12px;
    border: 1px solid var(--border); border-radius: 12px; background: none; color: var(--fg); font: inherit; text-align: left; cursor: pointer; }
  .city b { font-size: .9375rem; font-weight: 700; }
  .city small { color: var(--muted); font-size: .71875rem; }
  .city[aria-pressed="true"] { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); }
  .find { width: 100%; min-height: 44px; margin: 4px 0 12px; padding: 8px 14px; border: 1px solid var(--border); border-radius: var(--r-md);
    background: var(--surface); color: var(--fg); font: inherit; font-size: max(16px, 1rem); text-overflow: ellipsis; }
  .picks { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; margin: 0 0 4px; }
  .picks .chip { padding: 8px 2px; letter-spacing: -0.01em; border: 1px solid var(--border); border-radius: 9px; background: none; color: var(--fg); font: inherit;
    font-size: .78125rem; text-align: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; }
  .picks .tag { display: block; margin-top: 1px; color: var(--muted); font-size: .65625rem; overflow: hidden; text-overflow: ellipsis; }
  .picks .chip[aria-pressed="true"] { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); }
  .stop { margin: 0 0 12px; padding: 12px 14px 2px; border: 1px solid var(--border); border-radius: var(--r-lg); background: var(--surface); }
  .stop.rail { padding-bottom: 12px; }
  .stop:last-child { margin-bottom: 2px; }
  .rlines { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }
  .rlines .chip { padding: 2px 8px; }
  .shead { display: flex; align-items: flex-start; gap: 10px; padding-bottom: 6px; }
  .who { flex: 1; min-width: 0; }
  /* The stop's name on one line, the way its buses go on the next: two stops of one name tell apart at a glance. */
  .name { display: inline-flex; flex-direction: column; align-items: flex-start; justify-content: center; max-width: 100%; min-height: 28px; padding: 0; border: 0; background: none;
    color: var(--fg); font: inherit; font-size: var(--fs-title); font-weight: 700; line-height: 1.3; text-align: left; cursor: pointer; }
  .name:hover { text-decoration: underline; text-underline-offset: 3px; }
  .go { display: inline-block; margin-left: 2px; color: var(--muted); rotate: -90deg; }
  .rname :global(svg:first-child) { margin-right: 6px; vertical-align: -3px; color: var(--muted); }
  .rname .go :global(svg) { margin: 0; vertical-align: -0.15em; }
  .tow { font-size: .9375rem; }
  .meta { color: var(--muted); font-size: var(--fs-meta); }
  .walk { flex: none; display: inline-flex; align-items: center; gap: 4px; min-height: 28px;
    color: var(--muted); font-size: var(--fs-meta); font-weight: 600; font-variant-numeric: tabular-nums; }
  .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  .row { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 10px; width: 100%; min-height: 52px;
    padding: 6px 0; border: 0; border-top: 1px solid var(--border); border-radius: 0; background: none; color: inherit;
    font: inherit; text-align: left; cursor: pointer; }
  .row:hover { background: var(--control); }
  /* The shared line badge (docs/design-unify-2026-11.md): operator or followed-line colour, radius 8, min 44 × 30. */
  .pill { display: inline-flex; align-items: center; justify-content: center; min-width: 44px; min-height: 30px; padding: 0 8px;
    border-radius: var(--r-sm); background: var(--c); color: var(--t); font-size: var(--fs-badge); font-weight: 800;
    font-variant-numeric: tabular-nums; }
  .dest { min-width: 0; display: flex; flex-direction: column; }
  .dest b { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs-body); font-weight: 600; }
  .dest small { font-size: var(--fs-note); font-weight: 600; }
  .ok { color: var(--ok-text); }
  .late { color: var(--late-text); }
  .dest small.muted { margin: 0; font-weight: 400; }
  .when { display: flex; flex-direction: column; align-items: flex-end; font-variant-numeric: tabular-nums; }
  .when small { margin-top: 1px; color: var(--muted); font-size: .75rem; white-space: nowrap; }
  .quiet { margin: 0; padding: 6px 0; border-top: 1px solid var(--border); color: var(--muted); font-size: .75rem; }
  .more { display: flex; align-items: center; gap: 6px; width: 100%; min-height: 40px; padding: 0; border: 0; border-top: 1px solid var(--border);
    background: none; color: var(--fg); font: inherit; text-align: left; cursor: pointer; }
  .chips { flex: 1; min-width: 0; display: flex; gap: 4px; overflow: hidden; }
  .chip { flex: none; padding: 3px 8px; border-radius: var(--r-xs); background: var(--control); font-size: .75rem; font-weight: 700;
    font-variant-numeric: tabular-nums; }
  .lbl { flex: none; color: var(--accent); font-size: .8125rem; font-weight: 600; }
  .chev { flex: none; display: inline-flex; color: var(--accent); transition: transform .2s cubic-bezier(.2, .8, .2, 1); }
  .chev.up { transform: rotate(180deg); }
  .chev.side { margin-left: auto; rotate: -90deg; }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  @media (pointer: coarse) { .name { min-height: 36px; } .more, .use, .reset { min-height: 44px; } .home-btn { width: 44px; height: 44px; } }
  @media (prefers-reduced-motion: reduce) { .chev { transition: none; } }
  @container app (max-width: 16rem) {
    .use { text-align: left; }
    .shead { flex-wrap: wrap; }
    .who { flex-basis: 100%; }
    .row { grid-template-columns: auto auto; justify-content: space-between; row-gap: 4px; }
    .row .dest { grid-column: 1 / -1; grid-row: 2; }
    .row .dest b { white-space: normal; overflow: visible; overflow-wrap: anywhere; }
    .more { flex-wrap: wrap; padding-block: 8px; }
    .lbl { flex: 0 1 auto; min-width: 0; }
    .chips { flex: 1 0 100%; flex-wrap: wrap; }
    .cities, .picks { grid-template-columns: 1fr; }
  }
</style>
