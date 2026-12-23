import { describe, expect, it } from 'vitest';
import { catchableArrivals, pickFavStop, pickSmart, walkMinutes } from '../src/lib/smartHome';
import { stopRows, type V2Arrival } from '../src/lib/v2';
import type { FavStop } from '../src/lib/favs';
import type { Pt } from '../src/lib/geo';

// Athens wall times in December (EET, UTC+2). 2026-12-09 is a Wednesday.
const athens = (day: number, hour: number, minute = 0) => Date.UTC(2026, 11, day, hour - 2, minute) / 1000;
const home: Pt = [38.0, 23.73];
const near: Pt = [38.0005, 23.73];  // ~55 m from home
const edge: Pt = [38.0 + 500 / 111_320, 23.73];  // exactly 500 m north: away
const far: Pt = [38.01, 23.73];     // ~1.1 km from home
const work: Pt = [37.99, 23.74];

// A minimal live V2Arrival for stopRows reachability tests.
const arr = (line: string, at: number): V2Arrival => ({
  line, stop: 's', headsign: 'H', at, scheduled_at: null, delay_s: null,
  source: 'live', run: null, vehicle: null, vehicle_label: null, platform: null, status: '',
});

describe('pickSmart (app lib/core/home_sheet.dart)', () => {
  it('goes to work on a weekday 06:00-16:00 at home (under 500 m) with saved Work', () => {
    const base = { me: near, home, work, hasFav: false };
    expect(pickSmart({ ...base, nowS: athens(9, 8) })).toBe('toWork');
    expect(pickSmart({ ...base, nowS: athens(9, 6) })).toBe('toWork');      // inclusive start
    expect(pickSmart({ ...base, nowS: athens(9, 10) })).toBe('toWork');
    expect(pickSmart({ ...base, nowS: athens(9, 16) })).toBe('none');       // exclusive end
    expect(pickSmart({ ...base, nowS: athens(9, 5, 59) })).toBe('none');
    expect(pickSmart({ ...base, nowS: athens(12, 8) })).toBe('none');       // Saturday
    expect(pickSmart({ ...base, nowS: athens(13, 8) })).toBe('none');       // Sunday
    expect(pickSmart({ ...base, me: edge, nowS: athens(9, 8) })).toBe('goHome'); // 500 m is away
    expect(pickSmart({ ...base, work: null, nowS: athens(9, 8) })).toBe('none');
  });

  it('goes home when away, and hands the evening to the last-rides card (#108)', () => {
    const base = { me: far, home, work, hasFav: false };
    expect(pickSmart({ ...base, nowS: athens(9, 14) })).toBe('goHome');
    expect(pickSmart({ ...base, nowS: athens(9, 18, 59) })).toBe('goHome');
    expect(pickSmart({ ...base, nowS: athens(9, 19) })).toBe('eveningHome');
    expect(pickSmart({ ...base, nowS: athens(10, 2, 59) })).toBe('eveningHome');
    expect(pickSmart({ ...base, nowS: athens(10, 3) })).toBe('goHome');
  });

  it('suggests Home when the fix is at saved Work', () => {
    expect(pickSmart({ me: work, home, work, hasFav: false, nowS: athens(9, 12) })).toBe('goHome');
  });

  it('falls back to a favourite or asks for home, and without a fix only uses favourites', () => {
    expect(pickSmart({ nowS: athens(9, 14), me: near, home: null, work: null, hasFav: false })).toBe('askHome');
    expect(pickSmart({ nowS: athens(9, 14), me: near, home: null, work: null, hasFav: true })).toBe('askHome');
    expect(pickSmart({ nowS: athens(9, 14), me: null, home: null, work: null, hasFav: false })).toBe('none');
    expect(pickSmart({ nowS: athens(9, 14), me: null, home: null, work: null, hasFav: true })).toBe('nextFav');
    expect(pickSmart({ nowS: athens(9, 16), me: near, home, work, hasFav: true })).toBe('nextFav');
  });
});

describe('smart favourite reachability', () => {
  const now = 1_000_000;
  it('keeps only favourites within the app walking radius', () => {
    const near: FavStop = { id: 'oasa:near', name: 'Κοντά', lat: 38.0, lon: 23.73 };
    const far: FavStop = { id: 'oasa:far', name: 'Μακριά', lat: 38.02, lon: 23.73 };
    expect(pickFavStop([far, near], { nowS: now, home: null, work: null, me: [38.0, 23.73] })).toBe(near);
    expect(pickFavStop([far], { nowS: now, home: null, work: null, me: [38.0, 23.73] })).toBeNull();
  });

  it('uses the first departure that remains after the walking time', () => {
    expect(walkMinutes(300)).toBe(6);
    expect(catchableArrivals([{ at: now + 300 }, { at: now + 700 }], now, 600).map(t => t.at)).toEqual([now + 700]);
    expect(catchableArrivals([{ at: now + 300 }], now, 600)).toEqual([]);
    expect(catchableArrivals([{ at: now + 300 }], now, 0)).toEqual([{ at: now + 300 }]);
  });

  it('keeps a catchable 4th departure the 3-per-row limit would otherwise drop', () => {
    const line = 'oasa:A';
    const arrivals: V2Arrival[] = [2, 5, 8, 12].map(m => arr(line, now + m * 60));
    // a 10-minute walk: only the +12 departure is reachable, and it is the 4th of its line
    const rows = stopRows(catchableArrivals(arrivals, now, 600), now);
    expect(rows.map(r => r.line)).toEqual([line]);
    expect(rows[0].times.map(t => t.at)).toEqual([now + 12 * 60]);
  });

  it('picks the earliest reachable departure across lines, not the first sorted row', () => {
    const now_ = now;
    const a = arr('oasa:A', now_ + 2 * 60);   // too soon to walk to
    const a2 = arr('oasa:A', now_ + 20 * 60); // reachable but late
    const b = arr('oasa:B', now_ + 12 * 60);  // reachable and earliest
    const rows = stopRows(catchableArrivals([a, a2, b], now_, 600), now_);
    expect(rows[0].line).toBe('oasa:B');
    expect(rows[0].times[0].at).toBe(now_ + 12 * 60);
  });

  it('keeps a favourite without a location fix', () => {
    const fav: FavStop = { id: 'oasa:1', name: 'Ένα', lat: 38.0, lon: 23.73 };
    expect(pickFavStop([fav], { nowS: now, home: null, work: null, me: null })).toBe(fav);
  });
});

describe('pickFavStop (favourite stop by time of day)', () => {
  const a: FavStop = { id: 'oasa:1', name: 'Ένα', lat: 38.0, lon: 23.73 };
  const b: FavStop = { id: 'oasa:2', name: 'Δύο', lat: 37.9, lon: 23.73 };

  it('prefers the stop near Home in the morning and near Work in the afternoon', () => {
    const workNear: Pt = [37.9, 23.73];
    expect(pickFavStop([b, a], { nowS: athens(9, 10), home, work: workNear })).toBe(a);
    expect(pickFavStop([a, b], { nowS: athens(9, 16), home, work: workNear })).toBe(b);
    expect(pickFavStop([b, a], { nowS: athens(9, 14, 59), home, work: workNear })).toBe(a);  // 14:59 is morning: Home
    expect(pickFavStop([b, a], { nowS: athens(9, 15), home, work: workNear })).toBe(b);      // 15:00 is afternoon: Work
    expect(pickFavStop([a, b], { nowS: athens(9, 15), home, work: workNear })).toBe(b);
  });

  it('falls back to the other saved place, then the first stop, and none without stops', () => {
    expect(pickFavStop([a, b], { nowS: athens(9, 10), home: null, work: [37.9, 23.73] })).toBe(b);
    expect(pickFavStop([b, a], { nowS: athens(9, 16), home, work: null })).toBe(a);
    expect(pickFavStop([a, b], { nowS: athens(9, 15), home: null, work: null })).toBe(a);   // no saved places: list order
    expect(pickFavStop([], { nowS: athens(9, 10), home, work })).toBeNull();
  });
});
