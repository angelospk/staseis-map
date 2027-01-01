<script lang="ts">
  // A searched place on the map: pinned and centred by MapView (stopPin), with a prominent «Διαδρομή προς εδώ»
  // button as the default action and the nearest bus stops underneath.
  import { needsAddressPin } from "../geo";
  import { walkPlaceUrl } from "../maps";
  import { placeKey, placeKindLabel, savedPlaceEmoji, savedPlaceLabel, type PlaceKind } from "../savedPlaces";
  import { busId } from "../busNs";
  import { nearbyGroups, nearbyPlatforms, titleCase } from "../nearby";
  import type { AppState } from "../state.svelte";
  import CardSheet from "./CardSheet.svelte";
  import Icon from "./Icon.svelte";
  import Toward from "./Toward.svelte";
  import { towardsOfId } from "../towards";

  let { app }: { app: AppState } = $props();

  const place = $derived(app.selectedPlace);
  const draft = $derived(needsAddressPin(place));
  const pinned = $derived(!!place && app.addressPin?.place === place);
  let saving = $state(false);
  let draftKind = $state<PlaceKind>("other");
  let draftName = $state("");
  let draftEmoji = $state("📍");
  const saved = $derived(place && app.savedPlaces.find(s => placeKey(s.place) === placeKey(place)));
  const EMOJIS = ["🏠", "💼", "🎓", "🏋️", "❤️", "☕", "🏥", "🛍️", "✈️", "📍"];
  $effect(() => {
    const currentKey = place ? placeKey(place) : "";
    const currentSaved = saved;
    void currentKey;
    saving = false;
    draftKind = currentSaved?.kind ?? "other";
    draftName = currentSaved?.name ?? "";
    draftEmoji = currentSaved ? savedPlaceEmoji(currentSaved) : "📍";
  });
  function startSaving() {
    draftKind = saved?.kind ?? "other";
    draftName = saved?.name ?? "";
    draftEmoji = saved ? savedPlaceEmoji(saved) : "📍";
    saving = true;
  }
  function save() { if (place) app.savePlace(place, draftKind, draftName, draftEmoji); saving = false; }
  const key = $derived(place ? `place:${place.label}:${place.pts[0]?.join(",") ?? ""}` : "");
  const stops = $derived(place && app.stopIx && place.pts.length
    ? nearbyPlatforms(app.stopIx, place.pts[0], nearbyGroups(app.stopIx, place.pts[0], { radiusM: 600, max: 6 }))
    : []);

  function go(end: "to" | "from") {
    if (!place) return;
    const p = place;
    app.selectedPlace = null;
    if (end === "to") app.tripTo = p;
    else app.tripFrom = p;
  }

  function close() {
    app.cancelAddressPin();
    app.savePlaceAfterPin = null;
    app.selectedPlace = null;
  }

  function openStop(id: string, name: string) {
    app.selectedPlace = null;
    const card = { kind: "stop" as const, id: busId(id), title: name };
    if (app.stack.length) app.push(card, { frame: false });
    else app.open(card, { frame: false });
  }
</script>

{#snippet saveEditor()}
  <div class="save-editor">
    <div class="kind-picker" role="group" aria-label="Κατηγορία αποθηκευμένου μέρους">
      {#each ["home", "work", "other"] as kind}
        <button type="button" class:selected={draftKind === kind} aria-pressed={draftKind === kind} onclick={() => (draftKind = kind as PlaceKind)}>{placeKindLabel(kind as PlaceKind)}</button>
      {/each}
    </div>
    <label class="name-field">Όνομα
      <input bind:value={draftName} maxlength="60" placeholder={draftKind === "other" ? "π.χ. Γυμναστήριο" : "Προαιρετικό όνομα"} />
    </label>
    <div class="emoji-picker" role="group" aria-label="Emoji αποθηκευμένου μέρους">
      {#each EMOJIS as emoji}
        <button type="button" class:selected={draftEmoji === emoji} aria-label={emoji} aria-pressed={draftEmoji === emoji} onclick={() => (draftEmoji = emoji)}>{emoji}</button>
      {/each}
    </div>
    <div class="editor-actions"><button type="button" class="primary" onclick={save}>Αποθήκευση</button><button type="button" class="secondary" onclick={() => (saving = false)}>Άκυρο</button></div>
  </div>
{/snippet}

{#if place}
  <CardSheet {app} {key} onclose={close}>
    {#snippet header()}
      <span class="pin-ic"><Icon name={place.kind === "area" || place.kind === "street" ? place.kind : "pin"} size={18} /></span>
      <h2 class="wrap">{place.label}</h2>
    {/snippet}

    {#if place.hint}
      <p class="hint" class:warn={draft}>{place.hint}</p>
    {/if}

    {#if pinned}
      <p class="pick-hint">Επίλεξε το ακριβές σημείο στον χάρτη.</p>
      <div class="actions">
        <button type="button" class="primary" onclick={() => app.confirmAddressPin()}>
          <Icon name="pin" size={16} />
          <span>Επιβεβαίωση σημείου</span>
        </button>
        <button type="button" class="secondary" onclick={() => app.cancelAddressPin()}>Άκυρο</button>
      </div>
    {:else if draft}
      <div class="actions">
        <button type="button" class="primary" onclick={() => app.startAddressPin(place)}>
          <Icon name="pin" size={16} />
          <span>Επιλογή σημείου στον χάρτη</span>
        </button>
      </div>
    {:else}
      <div class="actions">
        <button type="button" class="primary" onclick={() => go("to")}>
          <Icon name="directions" size={16} />
          <span>Διαδρομή προς εδώ</span>
        </button>
        <button type="button" class="secondary" onclick={() => go("from")}>Από εδώ</button>
        <a class="secondary" href={walkPlaceUrl(place.pts)} target="_blank" rel="noopener"
          title="Οδηγίες με τα πόδια στο Google Maps"
          aria-label="Οδηγίες με τα πόδια στο Google Maps για {place.label}">
          <Icon name="walk" size={16} /><span>Με τα πόδια</span>
        </a>
      </div>

      <div class="save">
        {#if saved}
          {#if saving}
            {@render saveEditor()}
          {:else}
            <span class="saved-label">{savedPlaceEmoji(saved)} {savedPlaceLabel(saved)} · Αποθηκεύτηκε</span>
            <button type="button" class="secondary" onclick={startSaving}>Επεξεργασία</button>
            <button type="button" class="secondary" aria-label="Αφαίρεση αποθηκευμένου μέρους" onclick={() => place && app.removePlace(place)}><Icon name="star-filled" size={16} /> Αφαίρεση</button>
          {/if}
        {:else if saving}
          {@render saveEditor()}
        {:else}
          <button type="button" class="secondary" onclick={startSaving}><Icon name="star" size={16} /> Αποθήκευση μέρους</button>
        {/if}
      </div>

      <div class="near">
        <h3>Στάσεις κοντά</h3>
        {#if !app.stopIx}
          <p class="muted">Φόρτωση στάσεων…</p>
        {:else if !stops.length}
          <p class="muted">Δεν βρέθηκαν στάσεις σε 600 μ.</p>
        {:else}
          <ul>
            {#each stops as stop (stop.id)}
              <li>
                <button type="button" class="stop" onclick={() => openStop(stop.id, stop.name)}>
                  <span class="ic"><Icon name="bus" size={16} /></span>
                  <span class="info">
                    <span class="sname">{titleCase(stop.name)}</span>
                    <Toward dir={towardsOfId(app.stopIx, busId(stop.id))} />
                    <small>{stop.m} μ.{stop.lines.length ? ` · ${stop.lines.slice(0, 6).join(" · ")}${stop.lines.length > 6 ? " …" : ""}` : ""}</small>
                  </span>
                  <span class="chev" aria-hidden="true">›</span>
                </button>
              </li>
            {/each}
          </ul>
        {/if}
      </div>
    {/if}
  </CardSheet>
{/if}

<style>
  .pin-ic { flex: none; display: inline-flex; color: var(--accent); }
  .hint { margin: 0 0 10px; color: var(--muted); font-size: 13px; }
  .hint.warn { color: var(--bad-text); }
  .pick-hint { margin: 0 0 10px; color: var(--fg); font-size: 13px; }
  .actions { display: flex; flex-wrap: wrap; gap: 8px; margin: 4px 0 12px; }
  .primary, .secondary { display: inline-flex; align-items: center; justify-content: center; gap: 6px;
    min-height: 44px; padding: 0 14px; border-radius: 12px; font: inherit; font-size: 14px; font-weight: 600; cursor: pointer; text-decoration: none; }
  .primary { flex: 1; border: 0; background: var(--accent); color: var(--on-accent); }
  .primary:hover { filter: brightness(1.06); }
  .secondary { flex: none; border: 1px solid var(--border); background: var(--control); color: var(--fg); }
  .secondary:hover { background: var(--border); }
  .primary:focus-visible, .secondary:focus-visible, .stop:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .save { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
  .saved-label { display: inline-flex; align-items: center; min-height: 44px; color: var(--fg); font-size: 14px; font-weight: 600; }
  .save-editor { display: flex; flex-direction: column; gap: 8px; width: 100%; }
  .kind-picker, .emoji-picker, .editor-actions { display: flex; flex-wrap: wrap; gap: 6px; }
  .kind-picker button, .emoji-picker button { min-height: 36px; border: 1px solid var(--border-control); border-radius: 9px; background: var(--control); color: var(--fg); font: inherit; cursor: pointer; }
  .kind-picker button { padding: 0 10px; font-size: 13px; }
  .emoji-picker button { width: 36px; padding: 0; font-size: 20px; }
  .kind-picker button.selected, .emoji-picker button.selected { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 12%, var(--control)); }
  .name-field { display: flex; flex-direction: column; gap: 4px; color: var(--muted); font-size: 12px; font-weight: 600; }
  .name-field input { min-height: 38px; box-sizing: border-box; padding: 7px 10px; border: 1px solid var(--border-control); border-radius: 9px; background: var(--control); color: var(--fg); font: inherit; font-size: 14px; }
  .editor-actions .primary, .editor-actions .secondary { min-height: 38px; }
  .near h3 { margin: 4px 0 4px; color: var(--muted); font-size: 12px; font-weight: 600; }
  .muted { margin: 6px 0 2px; color: var(--muted); font-size: 13px; }
  ul { margin: 0; padding: 0; list-style: none; }
  .stop { width: 100%; display: flex; align-items: center; gap: 10px; min-height: 44px; padding: 6px 4px; border: 0;
    border-radius: 8px; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }
  .stop:hover { background: var(--control); }
  .ic { flex: none; display: inline-flex; color: var(--muted); }
  .info { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .sname { font-size: 14px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .info small { color: var(--muted); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .chev { flex: none; color: var(--muted); font-size: 18px; }
</style>
