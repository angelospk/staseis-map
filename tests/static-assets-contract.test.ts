import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CITIES } from "../src/lib/cities";
import { tripsFile } from "../src/lib/geo";
import { parseTimetable } from "../src/lib/muniTimes";

const root = join(__dirname, "..");
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

function readJson(path: string): unknown {
  expect(existsSync(path), `${path} must exist`).toBe(true);
  return JSON.parse(readFileSync(path, "utf8")) as unknown;
}

// docs/STATIC-ASSETS.md: paths and top-level fields consumed directly by athens-transit-app, and by the web.
const cityIds = Object.keys(CITIES) as (keyof typeof CITIES)[];

describe("static asset contract (staseis.gr)", () => {
  it.each(cityIds)("stop index for %s exists at public/trips*.json with v, s and l", city => {
    const file = tripsFile(city);
    const ix = readJson(join(root, "public", file));
    expect(isObj(ix), file).toBe(true);
    const index = ix as Record<string, unknown>;

    expect(isText(index.v), `${file} v`).toBe(true);
    expect(Array.isArray(index.s), `${file} s`).toBe(true);
    expect((index.s as unknown[]).length, `${file} s`).toBeGreaterThan(0);
    expect(isObj(index.l), `${file} l`).toBe(true);

    for (const [line, variants] of Object.entries(index.l as Record<string, unknown>)) {
      expect(isObj(variants), `${file} l[${line}]`).toBe(true);
      for (const [variant, stops] of Object.entries(variants as Record<string, unknown>))
        expect(Array.isArray(stops), `${file} l[${line}][${variant}]`).toBe(true);
    }

    // `d` is optional in older files, but when present the app and web read d.n and d.s (d.h is optional).
    if (index.d !== undefined) {
      expect(isObj(index.d), `${file} d`).toBe(true);
      const d = index.d as Record<string, unknown>;
      expect(Array.isArray(d.n), `${file} d.n`).toBe(true);
      expect((d.n as unknown[]).every(n => typeof n === "string"), `${file} d.n entries`).toBe(true);
      expect(Array.isArray(d.s), `${file} d.s`).toBe(true);
      for (const row of d.s as unknown[]) {
        expect(Array.isArray(row), `${file} d.s row`).toBe(true);
        for (const cell of row as unknown[])
          expect(cell === null || typeof cell === "number", `${file} d.s cell`).toBe(true);
      }
      if (d.h !== undefined) {
        expect(isObj(d.h), `${file} d.h`).toBe(true);
        for (const [line, ends] of Object.entries(d.h as Record<string, unknown>)) {
          expect(isObj(ends), `${file} d.h[${line}]`).toBe(true);
          for (const [variant, end] of Object.entries(ends as Record<string, unknown>))
            expect(Number.isInteger(end) && (end as number) >= 0, `${file} d.h[${line}][${variant}]`).toBe(true);
        }
      }
    }
  });

  it("public/metro.json has source, non-empty lines and stations matching src/lib/metro.ts", () => {
    const raw = readJson(join(root, "public", "metro.json"));
    expect(isObj(raw), "metro.json").toBe(true);
    const metro = raw as Record<string, unknown>;

    expect(isText(metro.source), "metro.json source").toBe(true);
    expect(Array.isArray(metro.lines), "metro.json lines").toBe(true);
    expect(Array.isArray(metro.stations), "metro.json stations").toBe(true);
    expect((metro.lines as unknown[]).length, "metro.json lines").toBeGreaterThan(0);
    expect((metro.stations as unknown[]).length, "metro.json stations").toBeGreaterThan(0);

    const lineIds = new Set<string>();
    for (const rawLine of metro.lines as unknown[]) {
      expect(isObj(rawLine), "metro.json line").toBe(true);
      const line = rawLine as Record<string, unknown>;
      expect(isText(line.id), "metro.json line.id").toBe(true);
      expect(isText(line.name), "metro.json line.name").toBe(true);
      expect(isText(line.color), "metro.json line.color").toBe(true);
      expect(Array.isArray(line.paths), `metro.json ${line.id} paths`).toBe(true);
      expect((line.paths as unknown[]).length, `metro.json ${line.id} paths`).toBeGreaterThan(0);
      for (const rawPath of line.paths as unknown[]) {
        expect(Array.isArray(rawPath), `metro.json ${line.id} path`).toBe(true);
        expect((rawPath as unknown[]).length, `metro.json ${line.id} path points`).toBeGreaterThanOrEqual(2);
        for (const pt of rawPath as unknown[])
          expect(Array.isArray(pt) && pt.length === 2 && typeof pt[0] === "number" && typeof pt[1] === "number",
            `metro.json ${line.id} point [lon, lat]`).toBe(true);
      }
      expect(lineIds.has(line.id as string), `metro.json duplicate line id ${line.id}`).toBe(false);
      lineIds.add(line.id as string);
    }

    for (const rawStation of metro.stations as unknown[]) {
      expect(isObj(rawStation), "metro.json station").toBe(true);
      const station = rawStation as Record<string, unknown>;
      expect(isText(station.name), "metro.json station.name").toBe(true);
      expect(typeof station.lat === "number" && Number.isFinite(station.lat), "metro.json station.lat").toBe(true);
      expect(typeof station.lon === "number" && Number.isFinite(station.lon), "metro.json station.lon").toBe(true);
      expect(Array.isArray(station.lines), "metro.json station.lines").toBe(true);
      expect((station.lines as unknown[]).length, `metro.json ${station.name} station.lines`).toBeGreaterThan(0);
      for (const id of station.lines as unknown[])
        expect(typeof id === "string" && lineIds.has(id), `metro.json ${station.name} line ${id}`).toBe(true);
    }
  });

  it("the generated municipal-times.json payload has v: 1, tables and app/web-compatible tables", () => {
    const dir = join(root, "data", "municipal");
    const files = readdirSync(dir).filter(f => f.endsWith(".json")).sort();
    expect(files.length, "data/municipal/*.json").toBeGreaterThan(0);

    // Same transformation as vite.config.ts buildMunicipalTimesJson (public/municipal-times.json is not committed).
    const tables = files.map(f => {
      const t = parseTimetable(JSON.parse(readFileSync(join(dir, f), "utf8")));
      expect(t, `data/municipal/${f} must pass parseTimetable`).not.toBeNull();
      const { watch: _, ...rest } = t!;
      expect(rest, `data/municipal/${f} watch stripped`).not.toHaveProperty("watch");
      return rest;
    });
    const payload = { v: 1, tables };
    expect(Object.keys(payload).sort()).toEqual(["tables", "v"]);
    expect(payload.v).toBe(1);
    expect(payload.tables.length).toBeGreaterThan(0);

    for (const t of payload.tables) {
      expect(isText(t.municipality), "municipal-times municipality").toBe(true);
      expect(typeof t.checked === "string" && /^\d{4}-\d{2}-\d{2}$/.test(t.checked), "municipal-times checked").toBe(true);
      expect(t.valid === null || isText(t.valid), "municipal-times valid").toBe(true);
      expect(isText(t.source), "municipal-times source").toBe(true);
      expect(Array.isArray(t.lines) && t.lines.length > 0, "municipal-times lines").toBe(true);
      // src/lib/muniTables.ts passes tables with a non-array watch through parseTimetable({ ...raw, watch: [] }).
      expect(parseTimetable({ ...t, watch: [] }), `municipal-times ${t.municipality}`).not.toBeNull();
    }
  });

  it("vite.config.ts emits the municipal-times asset at the contracted path", () => {
    const config = readFileSync(join(root, "vite.config.ts"), "utf8");
    // public/municipal-times.json is build-generated; renaming this output filename would 404 both clients.
    expect(config).toContain('fileName: "municipal-times.json"');
  });
});
