import { describe, expect, it } from "vitest";
import { cityVehicleWork, publishDelay } from "../src/lib/publish";

describe("publishDelay", () => {
  it("sends the moving layers every 5 s zoomed out", () => {
    expect(publishDelay(11.5, 27, false)).toBe(5000);
    expect(publishDelay(12.9, 10, false)).toBe(5000);
  });
  it("follows the motion close up", () => {
    expect(publishDelay(13, 9.5, false)).toBe(475);
    expect(publishDelay(18, 0.3, false)).toBe(33);
  });
  it("stays calm while a route is studied from further out", () => {
    expect(publishDelay(12, 19, true)).toBe(12_000);
    expect(publishDelay(15, 2.4, true)).toBeCloseTo(120);
  });
});

describe("cityVehicleWork", () => {
  it("skips stepping and GeoJSON when mapDue is false and no trail is active", () => {
    expect(cityVehicleWork(true, false, false)).toEqual({ step: false, geojson: false });
  });
  it("steps for trail updates but skips GeoJSON when mapDue is false and a trail is active", () => {
    expect(cityVehicleWork(true, false, true)).toEqual({ step: true, geojson: false });
  });
  it("steps and builds GeoJSON when mapDue is true", () => {
    expect(cityVehicleWork(true, true, false)).toEqual({ step: true, geojson: true });
    expect(cityVehicleWork(true, true, true)).toEqual({ step: true, geojson: true });
  });
  it("skips everything when city layer is off", () => {
    expect(cityVehicleWork(false, true, true)).toEqual({ step: false, geojson: false });
    expect(cityVehicleWork(false, true, false)).toEqual({ step: false, geojson: false });
    expect(cityVehicleWork(false, false, true)).toEqual({ step: false, geojson: false });
    expect(cityVehicleWork(false, false, false)).toEqual({ step: false, geojson: false });
  });
});
