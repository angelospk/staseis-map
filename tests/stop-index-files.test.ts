import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CITIES } from "../src/lib/cities";
import { tripsFile, type TripIndex } from "../src/lib/geo";

function readIndex(file: string): TripIndex {
  return JSON.parse(readFileSync(`public/${file}`, "utf8")) as TripIndex;
}

describe("committed stop indexes", () => {
  it("have valid stops and only point line variants at existing stops", () => {
    for (const city of Object.keys(CITIES)) {
      const file = tripsFile(city as keyof typeof CITIES);
      const ix = readIndex(file);
      expect(ix.v, file).toEqual(expect.any(String));
      expect(ix.v.trim(), file).not.toBe("");
      expect(ix.s.length, file).toBeGreaterThan(0);

      const ids = new Set<string>();
      for (const [name, lat, lon, id] of ix.s) {
        expect(name, file).toEqual(expect.any(String));
        expect(name.trim(), file).not.toBe("");
        expect(Number.isFinite(lat) && lat >= -90 && lat <= 90, `${file} latitude`).toBe(true);
        expect(Number.isFinite(lon) && lon >= -180 && lon <= 180, `${file} longitude`).toBe(true);
        if (id !== undefined) {
          expect(id, file).toEqual(expect.any(String));
          expect(ids.has(id), `${file} duplicate stop id ${id}`).toBe(false);
          ids.add(id);
        }
      }

      for (const [line, variants] of Object.entries(ix.l)) {
        expect(line.trim(), file).not.toBe("");
        for (const [variant, stops] of Object.entries(variants)) {
          expect(variant.trim(), file).not.toBe("");
          expect(stops.length, `${file} ${line}/${variant}`).toBeGreaterThanOrEqual(2);
          for (const stop of stops) {
            expect(Number.isInteger(stop) && stop >= 0 && stop < ix.s.length,
              `${file} ${line}/${variant} references stop ${stop}`).toBe(true);
          }
        }
      }
    }
  });
});
