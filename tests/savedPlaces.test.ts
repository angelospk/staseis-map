import { describe, expect, it } from 'vitest';
import { loadSavedPlaces, savePlace, savedPlaceEmoji, savedPlaceLabel, savedPlacesKey, savedSuggestions } from '../src/lib/savedPlaces';
import type { Place } from '../src/lib/geo';
const place = (label: string, lat = 37.98): Place => ({ label, pts: [[lat, 23.73]], lines: [], kind: 'street' });

describe('saved addresses', () => {
  it('uses a separate key for every city', () => {
    expect(savedPlacesKey('volos')).not.toBe(savedPlacesKey('athens'));
  });
  it('restores addresses and ignores broken saves without throwing', () => {
    const saved = savePlace([], place('Αθηνάς 12'), 'home');
    expect(loadSavedPlaces(JSON.parse(JSON.stringify(saved)))).toEqual(saved);
    expect(loadSavedPlaces([null, {}, { kind: 'home', place: { label: 'x', pts: [null] } },
      { kind: 'other', place: { label: 'x', pts: [[91, 23]] } }])).toEqual([]);
  });
  it('replaces home without losing other places and finds it by category or address', () => {
    let saved = savePlace([], place('Αθηνάς 12'), 'home');
    saved = savePlace(saved, place('Σταδίου 7', 37.99), 'other');
    saved = savePlace(saved, place('Ερμού 5', 37.97), 'home');
    expect(saved.map(s => s.place.label)).toEqual(['Σταδίου 7', 'Ερμού 5']);
    expect(savedSuggestions(saved, 'σπιτι').map(p => p.label)).toEqual(['Ερμού 5']);
    expect(savedSuggestions(saved, 'σταδιου').map(p => p.label)).toEqual(['Σταδίου 7']);
  });
  it('does not silently route to a saved prefix or trust a saved label as a numbered match', () => {
    const saved = savePlace([], place('Σταδίου 150'), 'home');
    expect(savedSuggestions(saved, 'Σταδίου 15')).toEqual([]);
    expect(savedSuggestions(saved, 'σταδιου 150')[0]?.address).toBe('unconfirmed');
  });
  it('keeps custom names and emoji while loading old entries', () => {
    const saved = savePlace([], place('Αλεξάνδρας 10'), 'other', 'Το γραφείο μου', '☕');
    expect(savedPlaceLabel(saved[0])).toBe('Το γραφείο μου');
    expect(savedPlaceEmoji(saved[0])).toBe('☕');
    expect(savedSuggestions(saved, 'γραφειο')[0]?.label).toBe('Το γραφείο μου');
    expect(loadSavedPlaces([{ kind: 'home', place: { label: 'Αθηνάς', pts: [[37.98, 23.73]] } }])[0]).toMatchObject({ kind: 'home', place: { label: 'Αθηνάς' } });
  });
});
