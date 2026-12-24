import { describe, expect, it } from "vitest";
import { distanceM, type LngLat } from "../src/lib/glide";
import { shapeLength } from "../src/lib/predict";
import {
  estimateRiderProgress,
  fuseOnboardBusPosition,
  resolveRideVariant,
  variantLegRoute,
  type RiderLine,
} from "../src/lib/riderProgress";
import type { Itinerary } from "../src/lib/plan";

// Shapes are [lat, lon]; map/fix points are [lon, lat].
const SHAPE: [number, number][] = [
  [37.9700, 23.7000],
  [37.9710, 23.7000],
  [37.9720, 23.7000],
  [37.9730, 23.7000],
  [37.9740, 23.7000],
];
const STOPS_A_D_A: [number, number][] = [
  [37.9700, 23.7000], [37.9710, 23.7000], [37.9720, 23.7000], [37.9730, 23.7000], [37.9700, 23.7000],
];
const STOPS = {
  a: { name: "A", lat: 37.9700, lon: 23.7000 },
  b: { name: "B", lat: 37.9710, lon: 23.7000 },
  c: { name: "C", lat: 37.9720, lon: 23.7000 },
  d: { name: "D", lat: 37.9730, lon: 23.7000 },
  e: { name: "E", lat: 37.9740, lon: 23.7000 },
};
const LINE: RiderLine = {
  id: "040",
  variants: { v: { headsign: "END", direction: 0, shape: SHAPE, stops: ["a", "b", "c", "d", "e"] } },
  stops: STOPS,
};

describe("device rider progress (#127)", () => {
  it("projects a clean fix and counts stops left, ETA and next stop to the target", () => {
    const p = estimateRiderProgress({
      line: LINE, variantId: "v", position: [23.7, 37.9721], accuracyM: 8, targetStopId: "d", speedMps: 5,
    });
    expect(p).not.toBeNull();
    expect(p!.nextStopIdx).toBe(2);
    expect(p!.stopsLeft).toBe(2);
    expect(p!.distanceToTargetM).toBeGreaterThan(70);
    expect(p!.etaS).toBeGreaterThan(10);
  });

  it("rejects fixes beyond the app accuracy and off-route limits", () => {
    for (const accuracyM of [65.1, 66, Infinity, NaN])
      expect(estimateRiderProgress({ line: LINE, variantId: "v", position: [23.7, 37.972], accuracyM })).toBeNull();
    expect(estimateRiderProgress({ line: LINE, variantId: "v", position: [23.705, 37.972], accuracyM: 5 })).toBeNull();
    // 120 m off route is still accepted; a little more is rejected.
    const off120: LngLat = [23.7 + 119.9 / (111_320 * Math.cos((37.972 * Math.PI) / 180)), 37.972];
    expect(estimateRiderProgress({ line: LINE, variantId: "v", position: off120, accuracyM: 5, maxOffRouteM: 120 })).not.toBeNull();
    const off121: LngLat = [23.7 + 121 / (111_320 * Math.cos((37.972 * Math.PI) / 180)), 37.972];
    expect(estimateRiderProgress({ line: LINE, variantId: "v", position: off121, accuracyM: 5, maxOffRouteM: 120 })).toBeNull();
  });

  it("holds previous progress for noisy backward fixes and rejects unexplained jumps over 45 m", () => {
    const first = estimateRiderProgress({ line: LINE, variantId: "v", position: [23.7, 37.9730], accuracyM: 5 })!;
    const noisy = estimateRiderProgress({
      line: LINE, variantId: "v", position: [23.7, 37.9728], accuracyM: 5, previousAlongM: first.alongM,
    });
    expect(noisy).not.toBeNull();
    expect(noisy!.alongM).toBeGreaterThanOrEqual(first.alongM);
    expect(estimateRiderProgress({
      line: LINE, variantId: "v", position: [23.7, 37.9710], accuracyM: 5, previousAlongM: first.alongM,
    })).toBeNull();
  });

  it("requires history to resolve a self-intersection", () => {
    const cross: RiderLine = {
      id: "x",
      variants: { v: { headsign: "X", direction: 0, shape: [[0, 0], [0.001, 0.001], [0, 0.002], [-0.001, 0.001], [0, 0]], stops: ["a", "b", "c"] } },
      stops: { a: { name: "A", lat: 0, lon: 0 }, b: { name: "B", lat: 0.001, lon: 0.001 }, c: { name: "C", lat: 0, lon: 0.002 } },
    };
    expect(estimateRiderProgress({ line: cross, variantId: "v", position: [0, 0], accuracyM: 5 })).toBeNull();
    const p = estimateRiderProgress({ line: cross, variantId: "v", position: [0, 0], accuracyM: 5, previousAlongM: shapeLength(cross.variants.v.shape) * 0.75 });
    expect(p).not.toBeNull();
    expect(p!.alongM).toBeGreaterThan(shapeLength(cross.variants.v.shape) * 0.7);
  });

  it("projects a no-shape variant through its stop coordinates", () => {
    const noShape: RiderLine = {
      id: "no-shape",
      variants: { v: { headsign: "END", direction: 0, shape: [], stops: ["a", "b", "c"] } },
      stops: { a: { name: "A", lat: 37.97, lon: 23.7 }, b: { name: "B", lat: 37.971, lon: 23.7 }, c: { name: "C", lat: 37.972, lon: 23.7 } },
    };
    const p = estimateRiderProgress({ line: noShape, variantId: "v", position: [23.7, 37.9711], accuracyM: 5, targetStopId: "c" });
    expect(p).not.toBeNull();
    expect(p!.stopsLeft).toBe(2);
  });

  it("prefers targetStopIdx on a loop and uses the urban fallback speed", () => {
    const loop: RiderLine = {
      id: "loop",
      variants: { v: { headsign: "LOOP", direction: 0, shape: SHAPE, stops: ["a", "b", "c", "d", "a"] } },
      stops: STOPS,
    };
    const p = estimateRiderProgress({ line: loop, variantId: "v", position: [23.7, 37.9715], accuracyM: 5, targetStopId: "a", targetStopIdx: 3 });
    expect(p).not.toBeNull();
    expect(p!.targetStopIdx).toBe(3);
    expect(p!.stopsLeft).toBe(2);   // next = 2 (c), target = 3 (d): c and d remain
    // No speed (or too slow): 4.5 m/s; a fast speed is capped at 20 m/s.
    expect(p!.etaS).toBe(Math.ceil(p!.distanceToTargetM / 4.5));
    const fast = estimateRiderProgress({ line: loop, variantId: "v", position: [23.7, 37.9715], accuracyM: 5, targetStopIdx: 3, speedMps: 99 });
    expect(fast!.etaS).toBe(Math.ceil(fast!.distanceToTargetM / 20));
  });

  it("resolves the followed ride variant from prefixed plan stop ids", () => {
    const it: Itinerary = {
      depart_at: 0, arrive_at: 1000, duration_s: 1000, transfers: 0, walk_m: 0, modes: ["bus"],
      legs: [{
        kind: "ride", line: "oasa:040", mode: "bus", depart_at: 0, arrive_at: 1000,
        from: { stop: "oasa:c", lat: 37.972, lon: 23.7 }, to: { stop: "oasa:e", lat: 37.974, lon: 23.7 }, shape: SHAPE.slice(2),
      }],
    };
    const r = resolveRideVariant(LINE, it.legs[0]);
    expect(r).toEqual({ variantId: "v", fromIdx: 2, toIdx: 4 });
  });

  it("resolves repeated stops on a loop to the ordered pass, not the first occurrence", () => {
    const loop: RiderLine = {
      id: "loop",
      variants: { v: { headsign: "LOOP", direction: 0, shape: STOPS_A_D_A, stops: ["a", "b", "c", "d", "a"] } },
      stops: STOPS,
    };
    const shape = STOPS_A_D_A;
    expect(resolveRideVariant(loop, {
      kind: "ride", line: "oasa:loop", from: { stop: "oasa:a", lat: 37.97, lon: 23.7 },
      to: { stop: "oasa:a", lat: 37.97, lon: 23.7 }, shape, hops: 4, depart_at: 0, arrive_at: 600,
    })).toEqual({ variantId: "v", fromIdx: 0, toIdx: 4 });
    expect(resolveRideVariant(loop, {
      kind: "ride", line: "oasa:loop", from: { stop: "oasa:b", lat: 37.971, lon: 23.7 },
      to: { stop: "oasa:a", lat: 37.97, lon: 23.7 }, shape: shape.slice(1), hops: 3, depart_at: 0, arrive_at: 600,
    })).toEqual({ variantId: "v", fromIdx: 1, toIdx: 4 });
  });

  it("breaks shared-endpoint variant ties by comparing the leg geometry", () => {
    const direct: [number, number][] = [[37.97, 23.7], [37.971, 23.7], [37.972, 23.7], [37.973, 23.7], [37.974, 23.7]];
    const detour: [number, number][] = [[37.97, 23.7], [37.971, 23.7], [37.971, 23.702], [37.973, 23.702], [37.973, 23.7], [37.974, 23.7]];
    const competing: RiderLine = {
      id: "g", stops: { a: { name: "A", lat: 37.97, lon: 23.7 }, e: { name: "E", lat: 37.974, lon: 23.7 } },
      variants: {
        direct: { headsign: "E", direction: 0, shape: direct, stops: ["a", "e"] },
        detour: { headsign: "E", direction: 0, shape: detour, stops: ["a", "e"] },
      },
    };
    const r = resolveRideVariant(competing, {
      kind: "ride", line: "oasa:g", from: { stop: "oasa:a", lat: 37.97, lon: 23.7 },
      to: { stop: "oasa:e", lat: 37.974, lon: 23.7 }, shape: detour, hops: 1, depart_at: 0, arrive_at: 600,
    });
    expect(r).toEqual({ variantId: "detour", fromIdx: 0, toIdx: 1 });
  });

  it("picks the exact direct variant even when a detour variant comes first", () => {
    const direct: [number, number][] = [[37.97, 23.7], [37.971, 23.7], [37.972, 23.7], [37.973, 23.7], [37.974, 23.7]];
    const detour: [number, number][] = [[37.97, 23.7], [37.971, 23.7], [37.971, 23.702], [37.973, 23.702], [37.973, 23.7], [37.974, 23.7]];
    const competing: RiderLine = {
      id: "g2", stops: { a: { name: "A", lat: 37.97, lon: 23.7 }, e: { name: "E", lat: 37.974, lon: 23.7 } },
      variants: {
        extra: { headsign: "E", direction: 0, shape: detour, stops: ["a", "e"] },
        direct: { headsign: "E", direction: 0, shape: direct, stops: ["a", "e"] },
      },
    };
    const r = resolveRideVariant(competing, {
      kind: "ride", line: "oasa:g2", from: { stop: "oasa:a", lat: 37.97, lon: 23.7 },
      to: { stop: "oasa:e", lat: 37.974, lon: 23.7 }, shape: direct, hops: 1, depart_at: 0, arrive_at: 600,
    });
    expect(r).toEqual({ variantId: "direct", fromIdx: 0, toIdx: 1 });
  });

  it("clamps the next stop to the active leg's alighting stop", () => {
    const p = estimateRiderProgress({
      line: LINE, variantId: "v", position: [23.7, 37.9735], accuracyM: 5, fromIdx: 1, toIdx: 4, targetStopIdx: 3,
    });
    expect(p).not.toBeNull();
    expect(p!.nextStopIdx).toBe(3);
    expect(p!.stopsLeft).toBe(1);
  });

  it("projects only on the active leg bounds for repeated geometry", () => {
    const repeated: RiderLine = {
      id: "rep",
      variants: { v: { headsign: "C", direction: 0, stops: ["a", "b", "c"],
        shape: [[37.97, 23.7], [37.971, 23.7], [37.972, 23.7], [37.971, 23.7], [37.971, 23.701]] } },
      stops: { a: { name: "A", lat: 37.97, lon: 23.7 }, b: { name: "B", lat: 37.972, lon: 23.7 }, c: { name: "C", lat: 37.971, lon: 23.701 } },
    };
    const position: LngLat = [23.7, 37.971];
    expect(estimateRiderProgress({ line: repeated, variantId: "v", position, accuracyM: 5 })).toBeNull();
    const p = estimateRiderProgress({ line: repeated, variantId: "v", position, accuracyM: 5, fromIdx: 1, toIdx: 2 });
    expect(p).not.toBeNull();
    expect(p!.nextStopIdx).toBe(2);
    expect(p!.stopsLeft).toBe(1);
    expect(p!.targetStopIdx).toBe(2);
    expect(p!.alongM).toBeGreaterThan(300);
    const leg = variantLegRoute(repeated, "v", 1, 2)!;
    expect(leg.startM).toBeGreaterThan(200);
    expect(distanceM(leg.route[0], [23.7, 37.972])).toBeLessThan(5);
  });
});

describe("onboard bus marker fusion (#128)", () => {
  const SHAPE_LL: LngLat[] = SHAPE.map(([lat, lon]) => [lon, lat]);
  it("moves a stale backend marker forward to the rider along the route", () => {
    const old: LngLat = [23.7, 37.9710], rider: LngLat = [23.7, 37.9730];
    const length = shapeLength(SHAPE);
    const fused = fuseOnboardBusPosition({
      backendPosition: old, route: SHAPE_LL, backendAlongM: length * 0.25, riderAlongM: length * 0.75, backendAgeS: 120,
    });
    expect(distanceM(fused, rider)).toBeLessThan(20);
  });

  it("never snaps backward, off-route or too far past the backend fix", () => {
    const old: LngLat = [23.7, 37.9710];
    const length = shapeLength(SHAPE);
    expect(fuseOnboardBusPosition({ backendPosition: old, route: SHAPE_LL, backendAlongM: length * 0.25, riderAlongM: length * 0.1 })).toBe(old);
    expect(fuseOnboardBusPosition({ backendPosition: old, route: SHAPE_LL, backendAlongM: length * 0.25, riderAlongM: length * 0.75, riderOffRouteM: 121 })).toBe(old);
    expect(fuseOnboardBusPosition({ backendPosition: old, route: SHAPE_LL.slice(0, 1), riderAlongM: length * 0.75 })).toBe(old);
    const offRoute: LngLat = [23.703, 37.9710];
    expect(fuseOnboardBusPosition({ backendPosition: offRoute, route: SHAPE_LL, riderAlongM: length * 0.75 })).toBe(offRoute);
  });

  it("grows the advance cap with backend age and returns the backend within 8 m", () => {
    const shape: [number, number][] = [[37.97, 23.7], [37.98, 23.7]];
    const shapeLL: LngLat[] = shape.map(([lat, lon]) => [lon, lat]);
    const length = shapeLength(shape);
    expect(length).toBeGreaterThan(1000);
    const old: LngLat = [23.7, 37.97];
    const young = fuseOnboardBusPosition({ backendPosition: old, route: shapeLL, backendAlongM: 0, riderAlongM: length, maxAdvanceM: 500, backendAgeS: 0 });
    expect(distanceM(young, [23.7, 37.97 + 500 / 111_320])).toBeLessThan(5);
    const aged = fuseOnboardBusPosition({ backendPosition: old, route: shapeLL, backendAlongM: 0, riderAlongM: length, maxAdvanceM: 500, backendAgeS: 120 });
    expect(distanceM(aged, [23.7, 37.97 + 680 / 111_320])).toBeLessThan(5);
    expect(fuseOnboardBusPosition({ backendPosition: old, route: shapeLL, backendAlongM: 100, riderAlongM: 105 })).toBe(old);
  });
});
