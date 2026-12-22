import { describe, expect, it } from "vitest";
import { arrivalGroups, type StopArrival } from "../src/lib/stops";
import { refreshHeld } from "../src/lib/held";
import { freshness, headsignName, type V2Vehicle } from "../src/lib/v2";
import { levelClass, vehiclePhrase } from "../src/lib/liveQuality";

const arrival = (o: Partial<StopArrival> = {}): StopArrival => ({
  line: "040", headsign: "ΣΥΝΤΑΓΜΑ", variant: "5512", vehicle: "v1",
  eta_s: 120, at: 1_800_000_120, delay_s: 0, position_at: 1_800_000_000,
  ...o,
});

const vehicle = (at: number, kind: "gps" | "estimate" = "gps"): V2Vehicle => ({
  id: "v1", line: "040", run: null, mode: "bus", headsign: "ΣΥΝΤΑΓΜΑ", label: null,
  position: { kind, lat: 37.98, lon: 23.73, bearing: null, at },
  delay_s: 420, next_stop: "missing-stop", motion: null, source: "rt",
});

describe("web/app backend contract scenarios", () => {
  it("keeps an empty board empty and drops expired arrivals", () => {
    expect(arrivalGroups([], 1_800_000_000_000)).toEqual([]);
    expect(arrivalGroups([arrival({ at: 1_799_999_900 })], 1_800_000_000_000)).toEqual([]);
    expect(arrivalGroups([arrival({ source: "schedule" })], 1_800_000_000_000)).toEqual([]);
  });

  it("holds the last good feed during a transient or warming response, then expires it", () => {
    const parse = (b: unknown) => b && typeof b === "object" && Array.isArray((b as { vehicles?: unknown }).vehicles)
      ? (b as { vehicles: unknown[] }).vehicles : null;
    const first = refreshHeld(null, { status: 200, body: { vehicles: [{ id: "v1" }] } }, parse, 0);
    expect(first?.value).toEqual([{ id: "v1" }]);
    const held = refreshHeld(first, { status: 503, body: { sources: [{ state: "warming_up" }] } }, parse, 30_000);
    expect(held?.failed).toBe(true);
    expect(held?.value).toEqual([{ id: "v1" }]);
    expect(refreshHeld(first, { status: 503, body: {} }, parse, 601_000)).toBeNull();
  });

  it("does not crash on GTFS/RT drift and marks stale GPS while keeping schedule estimates clear", () => {
    expect(freshness(vehicle(1_800_000_000 - 120), 1_800_000_000)).toMatchObject({ warn: true });
    expect(freshness(vehicle(1_800_000_000, "estimate"), 1_800_000_000)).toEqual({ text: "πρόγραμμα", warn: false });
    expect(headsignName("ΣΥΝΤΑΓΜΑ", { s: { id: "s", name: "Σύνταγμα", name_en: null, lat: 0, lon: 0, modes: [], lines: [], source: "fixture" } })).toBe("Σύνταγμα");
    expect(vehiclePhrase({ level: "worse", basis: "schedule", gap_s: null, usual_headway_s: null, stop: null, bunched: false, early: false }, 420)?.text).toBe("+7′");
    expect(levelClass("future-backend-level")).toBe("none");
  });
});
