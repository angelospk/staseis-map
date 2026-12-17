// Saved addresses belong to the city of this page. Home/work replace their previous address.
import type { Place } from './geo';
import type { CityId } from './cities';
import { fold } from './search';
import { numberedQuery } from './geocode';

export type PlaceKind = 'home' | 'work' | 'other';
export interface SavedPlace { kind: PlaceKind; place: Place }
export const savedPlacesKey = (city: CityId) => `places.v1.${city}`;
export const placeKey = (p: Place) => `${p.pts[0]?.join(',')}`;
export const placeKindLabel = (kind: PlaceKind) => ({ home: 'Σπίτι', work: 'Δουλειά', other: 'Άλλο' })[kind];
export function loadSavedPlaces(raw: unknown): SavedPlace[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((s): s is SavedPlace => s && ['home', 'work', 'other'].includes(s.kind)
    && typeof s.place?.label === 'string' && Array.isArray(s.place.pts) && s.place.pts.length === 1
    && Array.isArray(s.place.pts[0]) && s.place.pts[0].length === 2 && s.place.pts[0].every(Number.isFinite)
    && Math.abs(s.place.pts[0][0]) <= 90 && Math.abs(s.place.pts[0][1]) <= 180)
    .map(s => ({ kind: s.kind, place: { label: s.place.label, hint: typeof s.place.hint === "string" ? s.place.hint : undefined, pts: s.place.pts, lines: [], kind: s.place.kind } }));
}
export function savePlace(saved: SavedPlace[], place: Place, kind: PlaceKind): SavedPlace[] {
  return [...saved.filter(s => placeKey(s.place) !== placeKey(place) && (kind === 'other' || s.kind !== kind)), { kind, place }];
}
export function savedSuggestions(saved: SavedPlace[], query: string): Place[] {
  const q = fold(query.trim());
  // A saved label is not structured evidence; in particular 150 must never stand in for 15.
  if (numberedQuery(q)) return saved.filter(s => fold(s.place.label.trim()) === q)
    .map(s => ({ ...s.place, address: "unconfirmed", hint: "Έλεγξε το αποθηκευμένο σημείο · " + placeKindLabel(s.kind) }));
  return saved.filter(s => !q || fold(`${placeKindLabel(s.kind)} ${s.place.label} ${s.place.hint ?? ''}`).includes(q))
    .map(s => ({ ...s.place, hint: [placeKindLabel(s.kind), s.place.hint].filter(Boolean).join(' · ') }));
}
