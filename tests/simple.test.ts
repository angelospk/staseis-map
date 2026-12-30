import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyDisplayMode, bestPlusOne, displayFromUrl, isDisplayMode, poleChoices, type DisplayMode } from "../src/lib/simple";
import { withPageExtras } from "../src/lib/paths";
import { twins } from "../src/lib/stops";
import type { TripIndex } from "../src/lib/trip";

const LAT0 = 37.98, LON0 = 23.74;
const M_PER_LAT = 110_574;
const M_PER_LON = 111_320 * Math.cos((LAT0 * Math.PI) / 180);
const at = (dx: number, dy = 0): [number, number] => [LAT0 + dy / M_PER_LAT, LON0 + dx / M_PER_LON];

function makeIx(
  stops: { name: string; dx: number; dy?: number; id?: string | null }[],
  lines: Record<string, Record<string, number[]>> = {},
  dirs?: { n: string[]; s: (number | null)[][] },
): TripIndex {
  return {
    v: "test",
    s: stops.map((p, k) => {
      const [lat, lon] = at(p.dx, p.dy ?? 0);
      return [p.name, lat, lon, p.id === null ? undefined : p.id ?? `id${k}`] as [string, number, number, string?];
    }),
    l: lines,
    ...(dirs ? { d: dirs } : {}),
  };
}

describe("display mode", () => {
  it("knows the two modes and reads a good ?display= only", () => {
    expect(isDisplayMode("simple")).toBe(true);
    expect(isDisplayMode("advanced")).toBe(true);
    for (const v of ["", "Simple", "junk", null, undefined, 1]) expect(isDisplayMode(v)).toBe(false);
    expect(displayFromUrl("?display=simple")).toBe("simple");
    expect(displayFromUrl("display=advanced&utm_source=x")).toBe("advanced");
    expect(displayFromUrl("?display=junk")).toBeNull();
    expect(displayFromUrl("?display=")).toBeNull();
    expect(displayFromUrl("")).toBeNull();
    expect(displayFromUrl("?utm_source=x")).toBeNull();
  });

  it("marks and clears data-mode, leaving data-theme alone", () => {
    const root = { dataset: {} as Record<string, string>, removeAttribute(n: string) { if (n === "data-mode") delete this.dataset.mode; } };
    const el = root as unknown as HTMLElement;
    root.dataset.theme = "dark";
    applyDisplayMode("simple", el);
    expect(root.dataset.mode).toBe("simple");
    expect(root.dataset.theme).toBe("dark");
    applyDisplayMode("advanced", el);
    expect(root.dataset.mode).toBeUndefined();
    expect(root.dataset.theme).toBe("dark");
  });

  it("withPageExtras drops display and keeps unrelated parameters", () => {
    expect(withPageExtras("/athens/", "?display=simple&utm_source=x&stop=oasa:1", "")).toBe("/athens/?utm_source=x");
    expect(withPageExtras("/athens/stop/oasa-240039", "?display=advanced&utm_source=x", "#top")).toBe("/athens/stop/oasa-240039?utm_source=x#top");
    const u = withPageExtras("/athens/", "?display=simple", "");
    expect(u).toBe("/athens/");
  });
});

describe("bestPlusOne", () => {
  const row = (n: number, best = false) => ({ n, best });

  it("puts the best row first, else the first, then the first other", () => {
    const rows = [row(1), row(2), row(3, true), row(4), row(5)];
    expect(bestPlusOne(rows).map(r => r.n)).toEqual([3, 1]);
    expect(bestPlusOne([row(1), row(2), row(3)]).map(r => r.n)).toEqual([1, 2]);
  });

  it("returns at most two rows and handles 0, 1 and 5", () => {
    expect(bestPlusOne([])).toEqual([]);
    expect(bestPlusOne([row(9, true)]).map(r => r.n)).toEqual([9]);
    const five = [row(1), row(2), row(3), row(4), row(5)];
    expect(bestPlusOne(five)).toHaveLength(2);
    expect(bestPlusOne([row(1, true), row(2, true)]).map(r => r.n)).toEqual([1, 2]);
  });

  it("does not mutate its input", () => {
    const rows = [row(1), row(2), row(3, true)];
    const copy = rows.slice();
    const out = bestPlusOne(rows);
    expect(rows).toEqual(copy);
    expect(out[0]).toBe(rows[2]);
    expect(out[1]).toBe(rows[0]);
  });
});

describe("poleChoices", () => {
  it("marks a same-name pole at 40 m with the opposite bearing as opposite", () => {
    const ix = makeIx(
      [{ name: "Α", dx: 0 }, { name: "Α", dx: 40 }],
      { "1": { a: [0], b: [1] } },
      { n: ["ΕΝΑ", "ΔΥΟ"], s: [[90, 0], [270, 1]] },
    );
    const poles = poleChoices(ix, [0]);
    expect(poles.map(p => p.id)).toEqual(["id0", "id1"]);
    expect(poles[0].opposite).toBe(false);
    expect(poles[1].opposite).toBe(true);
    expect(poles[0].towards).toEqual(["ΕΝΑ"]);
    expect(poles[1].towards).toEqual(["ΔΥΟ"]);
  });

  it("does not mark a same-name pole 120 m away as opposite even with the opposite bearing", () => {
    const ix = makeIx(
      [{ name: "Α", dx: 0 }, { name: "Α", dx: 120 }],
      { "1": { a: [0], b: [1] } },
      { n: ["ΕΝΑ", "ΔΥΟ"], s: [[90, 0], [270, 1]] },
    );
    const poles = poleChoices(ix, [0]);
    expect(poles).toHaveLength(2);
    expect(poles[1].opposite).toBe(false);
  });

  it("treats a missing bearing as not opposite", () => {
    const ix = makeIx(
      [{ name: "Α", dx: 0 }, { name: "Α", dx: 40 }],
      { "1": { a: [0], b: [1] } },
      { n: ["ΕΝΑ", "ΔΥΟ"], s: [[], [180, 1]] },
    );
    const poles = poleChoices(ix, [0]);
    expect(poles.map(p => p.opposite)).toEqual([false, false]);
    const noDirs = makeIx([{ name: "Α", dx: 0 }, { name: "Α", dx: 40 }], { "1": { a: [0], b: [1] } });
    expect(poleChoices(noDirs, [0]).map(p => p.opposite)).toEqual([false, false]);
  });

  it("returns one pole with its fields when the stop is alone", () => {
    const ix = makeIx([{ name: "ΜΟΝΗ", dx: 0 }], { "7": { a: [0] } }, { n: ["ΤΕΛΟΣ"], s: [[0, 0]] });
    const poles = poleChoices(ix, [0]);
    expect(poles).toHaveLength(1);
    expect(poles[0]).toMatchObject({ i: 0, id: "id0", towards: ["ΤΕΛΟΣ"], next: null, lines: ["7"], opposite: false });
  });

  it("skips stops without an id", () => {
    const ix = makeIx([{ name: "Α", dx: 0, id: null }, { name: "Α", dx: 20 }]);
    expect(poleChoices(ix, [0, 1]).map(p => p.id)).toEqual(["id1"]);
  });

  it("excludes a twin of another name", () => {
    const ix = makeIx(
      [{ name: "Α", dx: 0 }, { name: "Β", dx: 60 }, { name: "Γ", dx: 30 }],
      { shared: { a: [0, 2, 1], b: [1, 2, 0] } },
    );
    expect(twins(ix, 0).some(t => t.i === 1)).toBe(true);
    expect(poleChoices(ix, [0]).map(p => p.id)).toEqual(["id0"]);
  });

  it("orders: first pole, then similar bearings, then opposite ones", () => {
    const ix = makeIx(
      [{ name: "Α", dx: 0 }, { name: "Α", dx: 30 }, { name: "Α", dx: 0, dy: 30 }],
      { "1": { a: [0, 1, 2] } },
      { n: ["Ο", "Π", "Ρ"], s: [[0, 0], [180, 1], [20, 2]] },
    );
    const poles = poleChoices(ix, [0, 1, 2]);
    expect(poles.map(p => p.id)).toEqual(["id0", "id2", "id1"]);
    expect(poles.map(p => p.opposite)).toEqual([false, false, true]);
  });

  it("picks the most common next stop over all variants and null at a terminus", () => {
    const ix = makeIx(
      [{ name: "Α", dx: 0 }, { name: "Β", dx: 500 }, { name: "Γ", dx: 60 }, { name: "Δ", dx: 120 }],
      { "1": { v1: [0, 2], v2: [0, 2], v3: [0, 3] }, "2": { t: [3] } },
      { n: ["Α", "Γ", "Δ"], s: [[0], [], [90]] },
    );
    const poles = poleChoices(ix, [0]);
    expect(poles).toHaveLength(1);
    expect(poles[0].next).toBe("Γ");
    expect(poles[0].lines).toEqual(["1"]);
    const terminus = poleChoices(ix, [3]);
    expect(terminus[0].next).toBeNull();
  });
});

describe("poleChoices on the real stop index", () => {
  const ix = JSON.parse(readFileSync(new URL("../public/trips.json", import.meta.url), "utf8")) as TripIndex;
  const find = (id: string) => ix.s.findIndex(s => s[3] === id);

  it("Παναθήναια 60069: 60070 is similar, 60618 is across the street", () => {
    const i = find("60069");
    expect(i).toBeGreaterThanOrEqual(0);
    const poles = poleChoices(ix, [i]);
    expect(poles[0].id).toBe("60069");
    const byId = new Map(poles.map(p => [p.id, p]));
    expect(byId.has("60070")).toBe(true);
    expect(byId.has("60618")).toBe(true);
    expect(byId.get("60070")!.opposite).toBe(false);
    expect(byId.get("60618")!.opposite).toBe(true);
    expect(poles.at(-1)!.id).toBe("60618");
    expect(byId.get("60069")!.next).toBe("ΙΠΠΟΚΡΑΤΟΥΣ");
    expect(byId.get("60069")!.towards).toEqual(["ΑΓ. ΠΑΡΑΣΚΕΥΗ", "ΓΗΡΟΚΟΜΕΙΟ"]);
    expect(byId.get("60069")!.lines).toEqual(["14", "18", "19", "19Β", "Β5"].sort((a, b) => a.localeCompare(b, "el", { numeric: true })));
    expect(byId.get("60070")!.lines).toEqual(["230", "813", "Α7"].sort((a, b) => a.localeCompare(b, "el", { numeric: true })));
  });
});
