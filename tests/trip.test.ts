import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { MetroData } from "../src/lib/metro";
import { alertTargets, anyMetro, legTrip, metroDirect, boardings, distM, findTransfers, findTrips, metroPlaces, nearestStation, parsePhoton, places, searchPlaces, staleIndex, suggest, termini, endsRelation, endsGapM, walkEstimate, SAME_M, CLOSE_M, WALK_M, XFER_M, XFER_MIN, type Place, type Pt, type TripIndex, type TripLeg, type TripLine, type TripTransfer, type TripVariant } from "../src/lib/trip";

// ~111 m per 0.001° of latitude: stops on a north-south street, 0.001° apart.
const at = (k: number): Pt => [38 + k * 0.001, 23.7];

function index(lines: Record<string, Record<string, number[]>>, names?: string[]): TripIndex {
  const n = Math.max(...Object.values(lines).flatMap(v => Object.values(v).flat())) + 1;
  return { v: "t", s: Array.from({ length: n }, (_, k) => [names?.[k] ?? `S${k}`, ...at(k)]), l: lines };
}

describe("findTrips", () => {
  const ix = index({
    A: { up: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10], down: [10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0] },
    B: { up: [0, 1, 2, 3, 4, 5] },          // never near stop 10
    C: { x: [20, 21, 22, 10, 9] },          // reaches stop 10 from elsewhere
  });

  it("finds the variants that pass near the origin and then near the destination", () => {
    const r = findTrips(ix, [at(0)], [at(10)], 300);
    expect(r.map(t => t.line)).toEqual(["A"]);
    expect(r[0].variants.map(v => v.id)).toEqual(["up"]);
    expect(r[0].variants[0]).toMatchObject({ from: 0, to: 10 });
  });

  it("boards at the nearest stop, not the first one in reach, and alights at the nearest one", () => {
    const [t] = findTrips(ix, [at(2)], [at(8)], 300);
    expect(t.variants[0]).toMatchObject({ id: "up", from: 2, to: 8, walk: 0, stops: 6 });
  });

  it("finds nothing when the ends are too close to need a bus", () => {
    expect(findTrips(ix, [at(0)], [at(1)], 300)).toEqual([]);
  });

  it("uses a line's repeated stop at the occurrence that gives a trip (loops)", () => {
    const loop = index({ L: { v: [0, 1, 2, 3, 4, 5, 6, 0, 7, 8, 9, 10] } });   // starts and passes 0 again
    const [t] = findTrips(loop, [at(0)], [at(10)], 50);
    expect(t.variants[0]).toMatchObject({ i: 7, j: 11, stops: 4 });   // the later boarding: fewer stops
  });

  it("ranks lines by estimated time (walking and riding), then stops, then id, deterministically", () => {
    const two = index({ Z: { v: [0, 5, 10] }, Y: { v: [0, 10] }, X: { v: [1, 10] } });
    expect(findTrips(two, [at(0)], [at(10)], 300).map(t => t.line)).toEqual(["Y", "Z", "X"]);
  });

  it("estimates minutes: walking at 4.5 km/h on streets a third longer than the straight line, riding at 15 km/h", () => {
    const [t] = findTrips(ix, [at(0)], [at(10)], 300);
    expect(t.min).toBeCloseTo(1110 / 250, 0);                 // 1.1 km on the bus, no walking
    const [w] = findTrips(ix, [[38, 23.701]], [at(10)], 300);  // 88 m west of stop 0
    expect(w.min - t.min).toBeCloseTo((88 * 1.3) / 75, 0);
  });

  it("prefers a longer walk that saves a long ride", () => {
    // V reaches stop 10 from stop 0 the long way round; W boards 220 m away and goes straight there
    const long = index({ V: { v: [0, 30, 31, 32, 33, 10] }, W: { v: [2, 10] } });
    long.s[30] = ["F1", 38.02, 23.75]; long.s[31] = ["F2", 38.04, 23.75]; long.s[32] = ["F3", 38.04, 23.70]; long.s[33] = ["F4", 38.02, 23.70];
    expect(findTrips(long, [at(0)], [at(10)], 300).map(t => t.line)).toEqual(["W", "V"]);
  });

  it("leaves out lines missing from the current line list", () => {
    expect(findTrips(ix, [at(0)], [at(10)], 300, new Set(["B"]))).toEqual([]);
  });
});

describe("places and searchPlaces", () => {
  // Two ΕΚΚΛΗΣΙΑ stops 5 km apart; three ΑΜΠΕΛΟΚΗΠΟΙ stops each 500 m apart (a chain).
  const ix: TripIndex = {
    v: "t",
    s: [["ΕΚΚΛΗΣΙΑ", 38, 23.7], ["ΕΚΚΛΗΣΙΑ", 38.045, 23.7], ["ΑΜΠΕΛΟΚΗΠΟΙ", 37.98, 23.76], ["ΑΜΠΕΛΟΚΗΠΟΙ", 37.9845, 23.76],
      ["ΑΜΠΕΛΟΚΗΠΟΙ", 37.989, 23.76], ["ΣΤ. ΑΜΠΕΛΟΚΗΠΟΙ", 37.987, 23.757], ["ΔΙΑΣΤΑΥΡΩΣΗ", 38, 23.8], ["ΠΛ. ΑΓ. ΓΕΩΡΓΙΟΥ", 38, 23.9]],
    l: { "040": { a: [0, 2, 3] }, "550": { a: [1, 4, 5] }, "Α1": { a: [6, 7] } },
  };
  const ps = places(ix);

  it("keeps same-name stops far apart as separate places, with their lines as a hint", () => {
    const e = ps.filter(p => p.label === "ΕΚΚΛΗΣΙΑ");
    expect(e.map(p => p.lines)).toEqual([["040"], ["550"]]);
  });

  it("does not chain clusters: a stop is grouped only near the cluster's first stop", () => {
    const a = ps.filter(p => p.label === "ΑΜΠΕΛΟΚΗΠΟΙ");
    expect(a.map(p => p.pts.length)).toEqual([2, 1]);
  });

  it("gives the same places for any stop order", () => {
    const rev: TripIndex = { ...ix, s: [...ix.s].reverse(), l: { x: { a: ix.s.map((_, k) => ix.s.length - 1 - k) } } };
    const shape = (list: typeof ps) => list.map(p => `${p.label} ${p.pts.length}`).sort();
    expect(shape(places(rev))).toEqual(shape(ps));
  });

  it("matches at word starts, ignoring case, accents and final sigma", () => {
    const labels = (q: string) => searchPlaces(ps, q).map(p => p.label);
    expect(labels("Αμπελόκηποι")[0]).toBe("ΑΜΠΕΛΟΚΗΠΟΙ");
    expect(labels("αμπελ")).toContain("ΣΤ. ΑΜΠΕΛΟΚΗΠΟΙ");
    expect(labels("ταυρ")).toEqual([]);                  // not ΔΙΑΣΤΑΥΡΩΣΗ
    expect(labels("γεωργιου")).toEqual(["ΠΛ. ΑΓ. ΓΕΩΡΓΙΟΥ"]);
    expect(labels("αγ. γεωρ")).toEqual(["ΠΛ. ΑΓ. ΓΕΩΡΓΙΟΥ"]);
    expect(labels("εκκλησιας")).toEqual([]);
    expect(labels("ampelokipoi")[0]).toBe("ΑΜΠΕΛΟΚΗΠΟΙ");   // Greeklish
    expect(labels("agiou georgiou")).toEqual([]);
    expect(labels("ag. georg")).toEqual(["ΠΛ. ΑΓ. ΓΕΩΡΓΙΟΥ"]);
    expect(labels("  ")).toEqual([]);
  });

  it("finds nothing for garbage input but still finds a doubled-letter word", () => {
    const ix2: TripIndex = {
      v: "t",
      s: [["ΖΩΟΔΟΧΟΥ ΠΗΓΗΣ", 38, 23.7], ["ΦΩΚΙΩΝΟΣ", 38.01, 23.7]],
      l: { "040": { a: [0, 1] } },
    };
    const ps2 = places(ix2);
    expect(searchPlaces(ps2, "zzzz")).toEqual([]);
    expect(searchPlaces(ps2, "foo")).toEqual([]);
    expect(searchPlaces(ps2, "zoo").map(p => p.label)[0]).toBe("ΖΩΟΔΟΧΟΥ ΠΗΓΗΣ");
  });
});

describe("parsePhoton", () => {
  const f = (properties: object, coordinates: unknown = [23.69, 37.97]) => ({ type: "Feature", geometry: { type: "Point", coordinates }, properties });
  it("reads areas, streets and places as [lat, lon], and skips bus stops and broken features", () => {
    const r = parsePhoton({ features: [
      f({ name: "Ταύρος", osm_key: "place", osm_value: "suburb", city: "Δημοτική Ενότητα Ταύρου" }),
      f({ name: "Γαλατσίου", osm_key: "highway", osm_value: "secondary", type: "street", district: "Γαλάτσι", city: "Δήμος Γαλατσίου" }, [23.75, 38.01]),
      f({ name: "ΓΑΛΑΤΣΙ", osm_key: "highway", osm_value: "bus_stop" }),
      f({ name: "Δήμος Γαλατσίου", osm_key: "boundary", osm_value: "administrative" }),
      f({ osm_key: "place" }),
      f({ name: "Κακό", osm_key: "place" }, ["x", 1]),
      f({ street: "Μαρασλή", housenumber: "20", osm_key: "building", type: "house", city: "Αθήνα" }, [23.74, 37.98]),
      f({ name: "EKO", osm_key: "amenity", osm_value: "charging_station", type: "house", street: "Γαλατσίου", housenumber: "88", city: "Γαλάτσι" }, [23.74, 37.98]),
      { nope: 1 },
    ] });
    expect(r).toEqual<Place[]>([
      { label: "Ταύρος", hint: "Δημοτική Ενότητα Ταύρου", pts: [[37.97, 23.69]], lines: [], kind: "area" },
      { label: "Γαλατσίου", hint: "Γαλάτσι, Δήμος Γαλατσίου", pts: [[38.01, 23.75]], lines: [], kind: "street" },
      { label: "Μαρασλή 20", hint: "Αθήνα", pts: [[37.98, 23.74]], lines: [], kind: "street" },
      { label: "EKO", hint: "Γαλατσίου 88, Γαλάτσι", pts: [[37.98, 23.74]], lines: [], kind: "poi" },
    ]);
  });
  it("keeps one of the same name and area (pieces of one street)", () => {
    const piece = (lat: number) => f({ name: "Μαρασλή", osm_key: "highway", type: "street", city: "Αθήνα" }, [23.74, lat]);
    expect(parsePhoton({ features: [piece(37.97), piece(37.971)] })).toHaveLength(1);
  });
  it("treats Tachyon place=house addresses as streets, while keeping named POIs", () => {
    expect(parsePhoton({ features: [
      f({ street: "Διονυσίου Αρεοπαγίτου", housenumber: "15", osm_key: "place", osm_value: "house", type: "house", city: "Αθήνα" }),
      f({ name: "Μουσείο", street: "Κουμπάρη", housenumber: "1", osm_key: "place", type: "house", city: "Αθήνα" }),
    ] }).map(p => [p.label, p.kind])).toEqual([
      ["Διονυσίου Αρεοπαγίτου 15", "street"], ["Μουσείο", "poi"],
    ]);
  });
  it("gives nothing for a body without features", () => {
    expect(parsePhoton({ error: "x" })).toEqual([]);
    expect(parsePhoton(null)).toEqual([]);
  });
});

describe("suggest", () => {
  const stop = (label: string, lat: number): Place => ({ label, pts: [[lat, 23.7]], lines: ["1"], kind: "stop" });
  const geo = (label: string, lat: number, kind: Place["kind"]): Place => ({ label, pts: [[lat, 23.7]], lines: [], kind });

  it("puts areas first, then stops, then streets, in a short list", () => {
    const own = ["Α", "Β", "Γ", "Δ", "Ε"].map((l, k) => stop(l, 38 + k));
    const r = suggest(own, [geo("Οδός", 37, "street"), geo("Περιοχή", 37.5, "area")], 6);
    expect(r.map(p => p.label)).toEqual(["Περιοχή", "Α", "Β", "Γ", "Δ", "Οδός"]);
  });
  it("shows at most three points of interest (shops, chargers), after streets", () => {
    const pois = ["Α", "Β", "Γ", "Δ"].map((l, k) => geo(`Κατάστημα ${l}`, 37 + k / 10, "poi"));
    const r = suggest([], [...pois, geo("Οδός", 37.9, "street")]);
    expect(r.map(p => p.label)).toEqual(["Οδός", "Κατάστημα Α", "Κατάστημα Β", "Κατάστημα Γ"]);
  });
  it("keeps room for shops when many stops match", () => {
    const own = ["Α", "Β", "Γ", "Δ", "Ε", "Ζ"].map((l, k) => stop(l, 38 + k));
    const r = suggest(own, [geo("Μασούτης", 37, "poi"), geo("Μασούτης", 37.1, "poi")], 7);
    expect(r.map(p => p.label)).toEqual(["Α", "Β", "Γ", "Δ", "Ε", "Μασούτης", "Μασούτης"]);
  });
  it("puts the stop of exactly the typed name before an area that only starts like it", () => {
    const own = [stop("ΠΕΡΙΣΤΕΡΙ", 38.01)];
    const sea = geo("Περιστέρια", 37.9, "area"), town = geo("Περιστέρι", 37.5, "area");
    expect(suggest(own, [sea, town], 7, "Περιστέρι").map(p => p.label)).toEqual(["Περιστέρι", "ΠΕΡΙΣΤΕΡΙ", "Περιστέρια"]);
    expect(suggest(own, [sea], 7, "Περιστ").map(p => p.label)).toEqual(["Περιστέρια", "ΠΕΡΙΣΤΕΡΙ"]);   // still typing
  });
  it("drops an area that a stop place of the same name already covers", () => {
    const r = suggest([stop("ΑΜΠΕΛΟΚΗΠΟΙ", 37.987)], [geo("Αμπελόκηποι", 37.989, "area"), geo("Αμπελόκηποι", 37.5, "area")]);
    expect(r.map(p => p.pts[0][0])).toEqual([37.5, 37.987]);   // the far one is another place
  });
});

describe("termini", () => {
  const names = ["ΑΡΧΗ", "ΜΕΣΗ", "ΤΕΡΜΑ", "ΑΛΛΟ", "ΑΛΛΟΥ"];
  const ix = index({
    A: { up: [0, 1, 2], up2: [0, 1, 2], other: [0, 1, 3] },   // two variants end at ΤΕΡΜΑ
    L: { loop: [0, 1, 0] },
    Z: { gone: [] },
  }, names);

  it("is where each direction ends, once", () => {
    expect(termini(ix, "A", ["up", "up2", "other"])).toEqual(["ΤΕΡΜΑ", "ΑΛΛΟ"]);
  });
  it("is the first stop again for a loop", () => {
    expect(termini(ix, "L", ["loop"])).toEqual(["ΑΡΧΗ"]);
  });
  it("leaves out a variant or line the index does not know", () => {
    expect(termini(ix, "A", ["nope", "up"])).toEqual(["ΤΕΡΜΑ"]);
    expect(termini(ix, "Z", ["gone"])).toEqual([]);
    expect(termini(ix, "Q", ["up"])).toEqual([]);
  });
});

describe("boardings", () => {
  // Stops 0-10 on one street; 1 and 3 share a name (two sides of a square).
  const names = ["S0", "ΠΛΑΤΕΙΑ", "S2", "ΠΛΑΤΕΙΑ"];
  const ix = index({
    A: { up: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10], down: [10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0] },
    B: { up: [2, 3, 4, 10] },
    C: { up: [0, 9] },
  }, names);

  it("lists the stops near the start that reach the end, nearest first, one per name", () => {
    const r = boardings(ix, [at(0)], [at(10)], 400, ["A", "B", "C"]);
    expect(r.map(b => [b.name, Math.round(b.walk / 10) * 10])).toEqual([["S0", 0], ["ΠΛΑΤΕΙΑ", 110], ["S2", 220]]);
  });

  it("gives each stop its lines in trip order, at the stop's position in each variant", () => {
    const r = boardings(ix, [at(0)], [at(10)], 400, ["B", "A", "C"]);
    const sq = r.find(b => b.name === "ΠΛΑΤΕΙΑ")!;
    expect(sq.lines).toEqual([
      { line: "B", variants: [{ id: "up", i: 1, from: 3 }] },
      { line: "A", variants: [{ id: "up", i: 1, from: 1 }] },   // the nearer of the two stops of the name
    ]);
    expect(r.find(b => b.name === "S0")!.lines.map(l => l.line)).toEqual(["A", "C"]);
  });

  it("leaves out lines not asked for, and keeps at most max stops", () => {
    expect(boardings(ix, [at(0)], [at(10)], 400, ["C"]).map(b => b.name)).toEqual(["S0"]);
    expect(boardings(ix, [at(0)], [at(10)], 400, ["A", "B", "C"], 2)).toHaveLength(2);
  });

  it("boards a loop at the occurrence with the fewest stops to the end", () => {
    const loop = index({ L: { v: [0, 1, 2, 3, 4, 5, 6, 0, 7, 8, 9, 10] } });
    expect(boardings(loop, [at(0)], [at(10)], 50, ["L"])[0].lines[0].variants).toEqual([{ id: "v", i: 7, from: 0 }]);
  });
});

describe("alertTargets", () => {
  const trips = [
    { line: "A", walk: 0, stops: 9, min: 0, variants: [{ id: "up", i: 0, j: 9, from: 0, to: 9, walk: 0, stops: 9, ride: 0, min: 0 }] },
    { line: "B", walk: 10, stops: 3, min: 0, variants: [{ id: "x", i: 2, j: 5, from: 4, to: 9, walk: 10, stops: 3, ride: 0, min: 0 }] },
  ];
  const board = { name: "ΠΛΑΤΕΙΑ", walk: 100, lines: [{ line: "B", variants: [{ id: "x", i: 1, from: 3 }] }, { line: "A", variants: [{ id: "up", i: 1, from: 1 }] }] };

  it("uses each line's own boarding stop when no stop is chosen", () => {
    expect(alertTargets(trips, ["A", "B"], null, [])).toEqual([
      { line: "A", variants: [{ id: "up", i: 0, from: 0 }] },
      { line: "B", variants: [{ id: "x", i: 2, from: 4 }] },
    ]);
  });

  it("uses the chosen stop for every line", () => {
    expect(alertTargets(trips, ["A", "B"], board, [])).toEqual(board.lines);
  });

  it("leaves out lines unticked or not on the map", () => {
    expect(alertTargets(trips, ["A", "B"], null, ["A"]).map(l => l.line)).toEqual(["B"]);
    expect(alertTargets(trips, ["A"], board, []).map(l => l.line)).toEqual(["A"]);
  });
});

describe("findTransfers", () => {
  // A goes north from stop 0 to stop 5; B starts 44 m east of stop 5 and goes east to stop 10.
  const ix: TripIndex = { v: "t", s: [
    ...Array.from({ length: 6 }, (_, k) => [`N${k}`, 38 + k * 0.001, 23.7] as [string, number, number]),
    ["E0", 38.005, 23.7005], ["E1", 38.005, 23.702], ["E2", 38.005, 23.704], ["E3", 38.005, 23.706], ["E4", 38.005, 23.708],
  ], l: { A: { up: [0, 1, 2, 3, 4, 5] }, B: { e: [6, 7, 8, 9, 10] }, C: { e: [0, 1] } } };
  const end: Pt = [38.005, 23.708];

  it("changes once, walking to a nearby stop of the second line", () => {
    const [r] = findTransfers(ix, [at(0)], [end], 300);
    expect(r.legs.map(l => l.line)).toEqual(["A", "B"]);
    expect(r.legs[0]).toMatchObject({ id: "up", from: 0, to: 5 });
    expect(r.legs[1]).toMatchObject({ id: "e", from: 6, to: 10 });
    expect(r.xfer).toBeGreaterThan(30);
    expect(r.xfer).toBeLessThan(60);
    expect(r.min).toBeGreaterThan(5);                          // a change costs a wait
  });

  it("finds no change when the second line is out of walking reach, or the trip needs none", () => {
    const far: TripIndex = { ...ix, s: ix.s.map((x, k) => (k >= 6 ? [x[0], x[1] - 0.004, x[2] + 0.003] : x)) as TripIndex["s"] };
    expect(findTransfers(far, [at(0)], [[38.001, 23.711]], 300)).toEqual([]);
    expect(findTransfers(ix, [at(0)], [at(5)], 300).every(r => r.legs[0].line !== r.legs[1].line)).toBe(true);
  });

  it("gives an alert the first line of a change, as a trip that ends at the change", () => {
    const [r] = findTransfers(ix, [at(0)], [end], 300);
    const t = legTrip(r.legs[0]);
    expect(t).toMatchObject({ line: "A", stops: 5 });
    expect(t.variants).toEqual([expect.objectContaining({ id: "up", i: 0, j: 5, from: 0, to: 5 })]);
    expect(alertTargets([t], ["A", "B"], null, [])).toEqual([{ line: "A", variants: [{ id: "up", i: 0, from: 0 }] }]);
  });

  it("leaves out lines missing from the current line list", () => {
    expect(findTransfers(ix, [at(0)], [end], 300, new Set(["A"]))).toEqual([]);
  });
});

describe("metro places", () => {
  const data: MetroData = { source: "t", lines: [], stations: [
    { name: "ΣΥΝΤΑΓΜΑ", lat: 37.975, lon: 23.735, lines: ["M2", "M3"] },
    { name: "ΑΚΡΟΠΟΛΗ", lat: 37.969, lon: 23.729, lines: ["M2"] },
    { name: "ΖΑΠΠΕΙΟ", lat: 37.970, lon: 23.738, lines: ["T6"] },
  ] };

  it("are stations to start or end at, with their lines", () => {
    const ps = metroPlaces(data);
    expect(ps.map(p => p.label)).toEqual(["ΣΥΝΤΑΓΜΑ", "ΑΚΡΟΠΟΛΗ", "ΖΑΠΠΕΙΟ"]);
    expect(ps[0]).toMatchObject({ kind: "metro", lines: ["M2", "M3"], pts: [[37.975, 23.735]] });
  });

  it("come before a bus stop place of the same name", () => {
    const bus: Place = { label: "ΣΥΝΤΑΓΜΑ", pts: [[37.976, 23.734]], lines: ["1", "2", "3", "4"], kind: "stop" };
    expect(searchPlaces([bus, ...metroPlaces(data)], "συνταγμα")[0].kind).toBe("metro");
  });

  it("any metro station: every metro and ISAP station, not the tram", () => {
    const any = anyMetro(data);
    expect(any.kind).toBe("metro-any");
    expect(any.pts).toEqual([[37.975, 23.735], [37.969, 23.729]]);
  });

  it("finds a metro or tram line that joins stations near both ends", () => {
    const r = metroDirect(data, [[37.9752, 23.7352]], [[37.9692, 23.7292]], 300);
    expect(r).toMatchObject({ line: "M2", from: "ΣΥΝΤΑΓΜΑ", to: "ΑΚΡΟΠΟΛΗ" });
    expect(metroDirect(data, [[37.975, 23.735]], [[37.970, 23.738]], 300)).toBeNull();   // ΖΑΠΠΕΙΟ: T6 only, no shared line
    expect(metroDirect(data, [[37.99, 23.70]], [[37.969, 23.729]], 300)).toBeNull();     // no station near the start
  });

  it("names the metro station nearest a point, with its distance", () => {
    expect(nearestStation(data, [37.9691, 23.7291])).toMatchObject({ name: "ΑΚΡΟΠΟΛΗ" });
    expect(nearestStation(data, [37.9691, 23.7291])!.d).toBeLessThan(20);
    expect(nearestStation({ ...data, stations: [] }, [37.97, 23.73])).toBeNull();
  });
});

describe("staleIndex", () => {
  it("is stale when the index and the line list name different GTFS versions", () => {
    expect(staleIndex("2026-10-27", "2026-11-10")).toBe(true);
    expect(staleIndex("2026-07-08", "2026-07-08")).toBe(false);
  });
  it("is stale when the index has no version and the line list has one", () => {
    expect(staleIndex("", "2026-07-08")).toBe(true);
  });
  it("cannot tell, so is not stale, when the line list has no version", () => {
    expect(staleIndex("2026-10-27", "")).toBe(false);
    expect(staleIndex("", "")).toBe(false);
  });
});

describe("endsRelation", () => {
  const d = (m: number): Pt => [38 + m / 111320, 23.7];
  const place = (label: string, pts: Pt[], kind?: Place["kind"]): Place => ({ label, pts, lines: [], kind });

  it("keeps the same limit at 30 m and the close limit at 300 m", () => {
    expect(SAME_M).toBe(30);
    expect(CLOSE_M).toBe(300);
  });

  it("is same under 30 m, close under 300 m, far otherwise", () => {
    const at = (m: number) => place("B", [d(m)]);
    const from = place("A", [d(0)]);
    expect(endsRelation(from, at(0))).toBe("same");
    expect(endsRelation(from, at(29))).toBe("same");
    expect(endsRelation(from, at(31))).toBe("close");
    expect(endsRelation(from, at(299))).toBe("close");
    expect(endsRelation(from, at(301))).toBe("far");
  });

  it("gives the same answer for the same place twice and for swapped arguments", () => {
    const same = place("A", [d(0)]);
    expect(endsRelation(same, same)).toBe("same");
    const cases: [Place, Place][] = [
      [place("A", [d(0)]), place("B", [d(0)])],
      [place("A", [d(0)]), place("B", [d(29)])],
      [place("A", [d(0)]), place("B", [d(31)])],
      [place("A", [d(0)]), place("B", [d(299)])],
      [place("A", [d(0)]), place("B", [d(301)])],
      [place("ΟΔΟΣ", [d(0), d(200)]), place("Οδός", [d(0)])],
      [place("Α", [d(0), d(200)]), place("Β", [d(0), d(-200)])],
      [place("ΣΤΑΘΜΟΣ", [d(0)], "stop"), place("Κοντινότερος σταθμός μετρό", [d(0), d(5000)], "metro-any")],
    ];
    for (const [a, b] of cases) expect(endsRelation(a, b)).toBe(endsRelation(b, a));
  });

  it("calls a pole against its whole stop the same place even when their centres differ", () => {
    expect(endsGapM(place("ΟΔΟΣ", [d(0), d(200)]), place("Οδός", [d(0)]))).toBeLessThan(SAME_M);
    expect(endsRelation(place("ΟΔΟΣ", [d(0), d(200)]), place("Οδός", [d(0)]))).toBe("same");
  });

  it("does not call two poles with different names the same place", () => {
    expect(endsRelation(place("Α", [d(0), d(200)]), place("Β", [d(0), d(-200)]))).toBe("close");
  });

  it("never calls a nearest-metro station the same point; close when a station is at its pole", () => {
    const station = place("ΣΥΝΤΑΓΜΑ", [d(0)], "stop");
    const any = place("Κοντινότερος σταθμός μετρό", [d(0), d(5000)], "metro-any");
    expect(endsRelation(station, any)).toBe("close");
    expect(endsRelation(any, station)).toBe("close");
  });

  it("estimates a walk with the street detour, at least one minute", () => {
    const w = walkEstimate(146);
    expect(w.m).toBeCloseTo(189.8);
    expect(w.min).toBe(3);
    expect(walkEstimate(0).min).toBe(1);
    expect(walkEstimate(300).min).toBe(5);
  });
});

describe("spatial pruning parity with brute-force scan", () => {
  const WALK_MPM = 75, DETOUR = 1.3, RIDE_MPM = 250;
  const walkMin = (m: number) => (m * DETOUR) / WALK_MPM;
  const byLine = (a: string, b: string) => a.localeCompare(b, "el", { numeric: true });
  const nearestBrute = (p: Pt, pts: Pt[]) => Math.min(...pts.map(q => distM(p, q)));
  const cumBrute = (ix: TripIndex, seq: number[]) => {
    const c = [0];
    for (let k = 1; k < seq.length; k++)
      c.push(c[k - 1] + distM([ix.s[seq[k - 1]][1], ix.s[seq[k - 1]][2]], [ix.s[seq[k]][1], ix.s[seq[k]][2]]));
    return c;
  };

  function bruteTrips(ix: TripIndex, from: Pt[], to: Pt[], radius = WALK_M, known?: Set<string>): TripLine[] {
    if (Math.min(...from.map(p => nearestBrute(p, to))) < radius) return [];
    const dFrom = new Map<number, number>(), dTo = new Map<number, number>();
    const d = (cache: Map<number, number>, pts: Pt[], k: number) => {
      let v = cache.get(k);
      if (v == null) cache.set(k, (v = nearestBrute([ix.s[k][1], ix.s[k][2]], pts)));
      return v;
    };
    const out: TripLine[] = [];
    for (const [line, vs] of Object.entries(ix.l)) {
      if (known && !known.has(line)) continue;
      const variants: TripVariant[] = [];
      for (const [id, seq] of Object.entries(vs)) {
        const cum = cumBrute(ix, seq);
        let best: TripVariant | null = null;
        for (let i = 0; i < seq.length; i++) {
          const a = d(dFrom, from, seq[i]);
          if (a > radius) continue;
          for (let j = i + 1; j < seq.length; j++) {
            const b = d(dTo, to, seq[j]);
            if (b > radius) continue;
            const ride = cum[j] - cum[i], min = walkMin(a + b) + ride / RIDE_MPM;
            if (!best || min < best.min || (min === best.min && j - i < best.stops))
              best = { id, i, j, from: seq[i], to: seq[j], walk: a + b, stops: j - i, ride, min };
          }
        }
        if (best) variants.push(best);
      }
      if (!variants.length) continue;
      variants.sort((a, b) => a.min - b.min || a.stops - b.stops || a.id.localeCompare(b.id));
      out.push({ line, walk: variants[0].walk, stops: variants[0].stops, min: variants[0].min, variants });
    }
    return out.sort((a, b) => a.min - b.min || a.stops - b.stops || byLine(a.line, b.line));
  }

  function bruteTransfers(ix: TripIndex, from: Pt[], to: Pt[], radius = WALK_M, known?: Set<string>, max = 3): TripTransfer[] {
    if (Math.min(...from.map(p => nearestBrute(p, to))) < radius) return [];
    const pt = (k: number): Pt => [ix.s[k][1], ix.s[k][2]];
    const dFrom = new Map<number, number>(), dTo = new Map<number, number>();
    const d = (cache: Map<number, number>, pts: Pt[], k: number) => {
      let v = cache.get(k);
      if (v == null) cache.set(k, (v = nearestBrute(pt(k), pts)));
      return v;
    };
    const leg = (line: string, id: string, seq: number[], cum: number[], i: number, j: number): TripLeg =>
      ({ line, id, i, j, from: seq[i], to: seq[j], stops: j - i, ride: cum[j] - cum[i] });
    const arrivals = new Map<number, Map<string, { cost: number; walk: number; leg: TripLeg }>>();
    for (const [line, vs] of Object.entries(ix.l)) {
      if (known && !known.has(line)) continue;
      for (const [id, seq] of Object.entries(vs)) {
        const cum = cumBrute(ix, seq);
        let bestI = -1, bestV = Infinity;
        for (let j = 0; j < seq.length; j++) {
          if (bestI >= 0) {
            const cost = bestV + cum[j] / RIDE_MPM;
            let m = arrivals.get(seq[j]);
            if (!m) arrivals.set(seq[j], (m = new Map()));
            const had = m.get(line);
            if (!had || cost < had.cost) m.set(line, { cost, walk: d(dFrom, from, seq[bestI]), leg: leg(line, id, seq, cum, bestI, j) });
          }
          const a = d(dFrom, from, seq[j]);
          if (a <= radius && walkMin(a) - cum[j] / RIDE_MPM < bestV) { bestV = walkMin(a) - cum[j] / RIDE_MPM; bestI = j; }
        }
      }
    }
    if (!arrivals.size) return [];
    const arrEntries = [...arrivals.entries()].sort((a, b) => a[0] - b[0]);
    const best = new Map<string, TripTransfer>();
    for (const [line, vs] of Object.entries(ix.l)) {
      if (known && !known.has(line)) continue;
      for (const [id, seq] of Object.entries(vs)) {
        const cum = cumBrute(ix, seq);
        let g = Infinity, gJ = -1;
        for (let i = seq.length - 2; i >= 0; i--) {
          const b = d(dTo, to, seq[i + 1]);
          if (b <= radius && walkMin(b) + cum[i + 1] / RIDE_MPM < g) { g = walkMin(b) + cum[i + 1] / RIDE_MPM; gJ = i + 1; }
          if (gJ < 0) continue;
          for (const [m, arr] of arrEntries) {
            const x = distM(pt(m), pt(seq[i]));
            if (x > XFER_M) continue;
            for (const [line1, a] of arr) {
              if (line1 === line) continue;
              const min = a.cost + walkMin(x) + XFER_MIN + g - cum[i] / RIDE_MPM;
              const key = `${line1}\n${line}`, had = best.get(key);
              if (!had || min < had.min)
                best.set(key, { legs: [a.leg, leg(line, id, seq, cum, i, gJ)], walk: a.walk + d(dTo, to, seq[gJ]), xfer: x, min });
            }
          }
        }
      }
    }
    return [...best.values()]
      .sort((a, b) => a.min - b.min || byLine(a.legs[0].line, b.legs[0].line) || byLine(a.legs[1].line, b.legs[1].line))
      .slice(0, max);
  }

  it("matches brute-force on stops far north of lat0 and radii larger than XFER_M", () => {
    // Most stops near 38°N so lat0 ≈ 38°, plus a pair at 65°N where cos(lat) is much smaller.
    const south: TripIndex["s"] = Array.from({ length: 20 }, (_, k) => [`S${k}`, 38 + k * 0.0005, 23.7]);
    const north: TripIndex["s"] = [
      ["N0", 65.0, 23.7],            // index 20
      ["N1", 65.0, 23.719],          // index 21 (~893 m east at 65°N, well outside lat0-scaled cell span)
      ["N2", 65.02, 23.719],         // index 22 (transfer point)
      ["N3", 65.02, 23.720],         // index 23 (~47 m east of N2)
      ["N4", 65.04, 23.720],         // index 24
      ["N5", 65.04, 23.739],         // index 25 (~893 m east of N4)
    ];
    const ix: TripIndex = {
      v: "t",
      s: [...south, ...north],
      l: {
        L1: { a: [20, 21, 22] },
        L2: { a: [23, 24, 25] },
        Direct: { a: [21, 24] },
      },
    };
    const from: Pt[] = [[65.0, 23.7], [65.001, 23.702]];
    const to: Pt[] = [[65.04, 23.720], [65.041, 23.722]];
    for (const r of [600, 1200, 50_000]) {
      expect(findTrips(ix, from, to, r)).toEqual(bruteTrips(ix, from, to, r));
      expect(findTransfers(ix, from, to, r)).toEqual(bruteTransfers(ix, from, to, r));
    }
  });

  it("preserves exact equal-cost tie-breaking in Object.entries(ix.l) order", () => {
    const ix: TripIndex = {
      v: "t",
      s: [
        ["A", 38.0, 23.7],
        ["B", 38.01, 23.7],
        ["C", 38.02, 23.7],
      ],
      l: {
        L2: { v: [0, 1] },
        L1: { v: [0, 1] },
        M2: { v: [1, 2] },
        M1: { v: [1, 2] },
      },
    };
    expect(findTrips(ix, [[38.0, 23.7]], [[38.01, 23.7]], 300)).toEqual(bruteTrips(ix, [[38.0, 23.7]], [[38.01, 23.7]], 300));
    expect(findTransfers(ix, [[38.0, 23.7]], [[38.02, 23.7]], 300)).toEqual(bruteTransfers(ix, [[38.0, 23.7]], [[38.02, 23.7]], 300));
  });

  it("matches brute-force on public/trips.json and public/metro.json for single-point and 72-station queries", () => {
    const ix = JSON.parse(readFileSync("public/trips.json", "utf8")) as TripIndex;
    const metro = JSON.parse(readFileSync("public/metro.json", "utf8")) as MetroData;
    const metroPts = anyMetro(metro).pts;
    const syntagma: Pt[] = [[37.9755, 23.7348]];
    const piraeus: Pt[] = [[37.9430, 23.6469]];
    const glyfada: Pt[] = [[37.8650, 23.7540]];
    const knownSubset = new Set(Object.keys(ix.l).filter((_, i) => i % 2 === 0));

    const cases: [string, Pt[], Pt[], number, Set<string>?][] = [
      ["Syntagma -> Piraeus (500 m)", syntagma, piraeus, WALK_M],
      ["Syntagma -> Piraeus (1200 m)", syntagma, piraeus, 1200],
      ["Syntagma -> Piraeus (known subset)", syntagma, piraeus, WALK_M, knownSubset],
      ["Glyfada -> anyMetro (72 stations)", glyfada, metroPts, WALK_M],
      ["anyMetro -> Glyfada (72 stations)", metroPts, glyfada, WALK_M],
    ];
    for (const [, from, to, r, known] of cases) {
      expect(findTrips(ix, from, to, r, known)).toEqual(bruteTrips(ix, from, to, r, known));
      expect(findTransfers(ix, from, to, r, known)).toEqual(bruteTransfers(ix, from, to, r, known));
    }
  }, 15_000);
});
