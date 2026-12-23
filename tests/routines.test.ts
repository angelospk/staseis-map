import { beforeAll, describe, expect, it } from "vitest";
import { ROUTINE_STOP_M, routineFavStop, routineFreshLive, routineLive, routineSubtitle } from "../src/lib/routines";
import type { FavStop } from "../src/lib/favs";
import { loadAccents } from "../src/lib/nearby";
import type { SavedPlace } from "../src/lib/savedPlaces";

beforeAll(() => loadAccents());

const stop = (id: string, lat: number, lon: number, name = "ΣΥΝΤΑΓΜΑ"): FavStop => ({ id, name, lat, lon });

describe("routineFavStop", () => {
  const home = [37.98, 23.73] as [number, number];
  it("finds the nearest favourite stop within 350 m of a saved place", () => {
    expect(ROUTINE_STOP_M).toBe(350);
    const near = stop("a", 37.982, 23.73);     // ~222 m
    const nearer = stop("b", 37.981, 23.73);   // ~111 m
    const far = stop("c", 37.99, 23.73);       // ~1.1 km
    expect(routineFavStop([far, near, nearer], home)?.id).toBe("b");
    expect(routineFavStop([far], home)).toBeNull();
    expect(routineFavStop([near], null)).toBeNull();
    expect(routineFavStop([], home)).toBeNull();
  });
});

describe("routineLive", () => {
  it("shows Live only for a fresh live favourite, and for no stop only when the city is not timetable-only", () => {
    const fav = stop("a", 37.982, 23.73);
    expect(routineLive(fav, true, false)).toBe(true);
    expect(routineLive(fav, false, false)).toBe(false);
    expect(routineLive(fav, true, true)).toBe(false);
    expect(routineLive(null, false, true)).toBe(false);
    expect(routineLive(null, false, false)).toBe(true);
  });
});

describe("routineFreshLive", () => {
  it("accepts only a real fresh fix and rejects missing/zero stamps, stale fixes or timetable-only cities", () => {
    expect(routineFreshLive(1000, 1090, false)).toBe(true);
    expect(routineFreshLive(1000, 1091, false)).toBe(false);
    expect(routineFreshLive(0, 5000, false)).toBe(false);
    expect(routineFreshLive(null, 5000, false)).toBe(false);
    expect(routineFreshLive(undefined, 5000, false)).toBe(false);
    expect(routineFreshLive(1000, 1090, true)).toBe(false);
  });
});

describe("routineSubtitle", () => {
  it("names the next bus and stop, else the stop, else the saved address, else asks for one", () => {
    const fav = stop("a", 37.982, 23.73, "ΣΥΝΤΑΓΜΑ");
    const saved: SavedPlace = { kind: "home", place: { label: "Αθηνάς 12", pts: [[37.98, 23.73]], lines: [] } };
    expect(routineSubtitle({ stopName: fav.name, line: "122", headsign: "ΠΕΙΡΑΙΑΣ" })).toBe("122 → Πειραιάς · Σύνταγμα");
    expect(routineSubtitle({ stopName: fav.name })).toBe("Σύνταγμα");
    expect(routineSubtitle({ savedPlace: saved })).toBe("Αθηνάς 12");
    expect(routineSubtitle({ savedPlace: { ...saved, name: "Σπίτι μου" } })).toBe("Σπίτι μου");
    expect(routineSubtitle({})).toBe("Όρισε διεύθυνση");
  });
});
