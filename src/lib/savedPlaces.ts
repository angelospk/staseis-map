// Saved addresses belong to the city of this page. Home/work replace their previous address.
import type { Place } from './geo';
import type { CityId } from './cities';
import { fold } from './search';
import { numberedQuery } from './geocode';

export type PlaceKind = 'home' | 'work' | 'other';
export interface SavedPlace { kind: PlaceKind; place: Place; name?: string; emoji?: string }
export const savedPlacesKey = (city: CityId) => `places.v1.${city}`;
export const placeKey = (p: Place) => `${p.pts[0]?.join(',')}`;
export const placeKindLabel = (kind: PlaceKind) => ({ home: 'Σπίτι', work: 'Δουλειά', other: 'Άλλο' })[kind];
export const DEFAULT_SAVED_EMOJI: Record<PlaceKind, string> = { home: '🏠', work: '💼', other: '📍' };
export const savedPlaceEmoji = (sp: SavedPlace) => sp.emoji?.trim() || DEFAULT_SAVED_EMOJI[sp.kind];
export const savedPlaceLabel = (sp: SavedPlace) => sp.name?.trim() || sp.place.label;
export const savedPlaceOf = (saved: SavedPlace[], p: Place | null | undefined) =>
  p ? saved.find(s => placeKey(s.place) === placeKey(p)) : undefined;
export function loadSavedPlaces(raw: unknown): SavedPlace[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((s): s is SavedPlace => s && ['home', 'work', 'other'].includes(s.kind)
    && typeof s.place?.label === 'string' && Array.isArray(s.place.pts) && s.place.pts.length === 1
    && Array.isArray(s.place.pts[0]) && s.place.pts[0].length === 2 && s.place.pts[0].every(Number.isFinite)
    && Math.abs(s.place.pts[0][0]) <= 90 && Math.abs(s.place.pts[0][1]) <= 180)
    .map(s => ({
      kind: s.kind,
      ...(typeof s.name === "string" && s.name.trim() ? { name: s.name.trim() } : {}),
      ...(typeof s.emoji === "string" && s.emoji.trim() ? { emoji: s.emoji.trim() } : {}),
      place: { label: s.place.label, hint: typeof s.place.hint === "string" ? s.place.hint : undefined, pts: s.place.pts, lines: [], kind: s.place.kind },
    }));
}
export function savePlace(saved: SavedPlace[], place: Place, kind: PlaceKind, name?: string, emoji?: string): SavedPlace[] {
  const cleanName = name?.trim();
  const cleanEmoji = emoji?.trim();
  const next: SavedPlace = {
    kind, place,
    ...(cleanName ? { name: cleanName } : {}),
    ...(cleanEmoji ? { emoji: cleanEmoji } : {}),
  };
  return [...saved.filter(s => placeKey(s.place) !== placeKey(place) && (kind === 'other' || s.kind !== kind)), next];
}
export function savedSuggestions(saved: SavedPlace[], query: string): Place[] {
  const q = fold(query.trim());
  // A saved label is not structured evidence; in particular 150 must never stand in for 15.
  if (numberedQuery(q)) return saved.filter(s => [s.place.label, s.name, savedPlaceLabel(s)].some(x => x && fold(x.trim()) === q))
    .map(s => ({ ...s.place, label: savedPlaceLabel(s), address: "unconfirmed", hint: `Έλεγξε το αποθηκευμένο σημείο · ${placeKindLabel(s.kind)}` }));
  return saved.filter(s => !q || fold(`${savedPlaceLabel(s)} ${s.name ?? ''} ${placeKindLabel(s.kind)} ${s.place.label} ${s.place.hint ?? ''}`).includes(q))
    .map(s => ({ ...s.place, label: savedPlaceLabel(s), hint: [placeKindLabel(s.kind), s.place.hint].filter(Boolean).join(' · ') }));
}
