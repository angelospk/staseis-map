// Metro station exits (public/metro-exits.json, OSM): the lookup by a station's name in any spelling, the exit
// nearest to a place, and stepExit's «Έξοδος: …»/«Είσοδος: …» toward the surrounding walk (as on the app).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { normStation, parseMetroExits, stepExit } from "../src/lib/metroExits";
import { planSteps, type Itinerary, type PlanResponse, type PlanRide, type PlanStep } from "../src/lib/plan";
import type { Pt } from "../src/lib/geo";

const raw = readFileSync("public/metro-exits.json", "utf8");
const json = JSON.parse(raw) as { source: string; stations: Record<string, unknown[]> };
const exits = parseMetroExits(raw);

const home: Pt = [37.98, 23.73];
const vasSofias: Pt = [37.9762, 23.7372]; // east of Σύνταγμα: the Μεγάλη Βρεταννία side
const square: Pt = [37.9752, 23.735];     // south-west: Πλατεία Συντάγματος, with a lift

const ride = (line: string, mode = "metro", kind: "metro" | "tram" = "metro"): PlanRide =>
  ({ line, label: line, color: "#0072bc", text: "#ffffff", mode, kind, headsign: "Σύνταγμα", from: "Ομόνοια", to: "Σύνταγμα" });
const rideStep = (line: string, kind: "metro" | "tram" = "metro"): PlanStep => ({
  kind: "ride", ride: ride(line, kind === "tram" ? "tram" : "metro", kind), depart: "10:00", arrive: "10:03", hops: 2, min: 3, wait: 2,
  change: false, fromStop: "stasy:ομονοια-metro", toStop: "stasy:συνταγμα-metro", fromAt: [37.98418, 23.72869], toAt: [37.9751, 23.73574],
});

// Ομόνοια → Σύνταγμα by M2, then a walk east to Βασ. Σοφίας.
const trip: PlanStep[] = [
  { kind: "walk", m: 300, min: 6, from: home, to: [37.98418, 23.72869], toName: "Ομόνοια", first: true },
  { kind: "station", station: "Ομόνοια", at: [37.98418, 23.72869], min: 1, entry: true },
  rideStep("M2"),
  { kind: "station", station: "Σύνταγμα", at: [37.9751, 23.73574], min: 2, exit: true },
  { kind: "walk", m: 250, min: 3, from: [37.9751, 23.73574], to: vasSofias, toName: null, first: false },
];

describe("the lookup", () => {
  it("normalises a station name in any spelling: case, accents, «Στ.», «(Κέντρο)», a short word", () => {
    expect(normStation("Στ. Σύνταγμα")).toBe("ΣΥΝΤΑΓΜΑ");
    expect(normStation("ΣΤΑΘΜΟΣ Ομόνοια")).toBe("ΟΜΟΝΟΙΑ");
    expect(normStation("Μετρό Ομόνοια")).toBe("ΟΜΟΝΟΙΑ");
    expect(normStation("Σύνταγμα (Κέντρο)")).toBe("ΣΥΝΤΑΓΜΑ");
    expect(normStation("Γήπεδο Καραϊσκάκη")).toBe("ΓΗΠΕΔΟ ΚΑΡΑΙΣΚΑΚΗ");
    expect(normStation("ΣΤ")).toBe("ΣΤ"); // the word alone is a name, not a prefix
    for (const n of ["ΣΥΝΤΑΓΜΑ", "Σύνταγμα", "σύνταγμα", "Στ. Σύνταγμα", "ΣΤ ΣΥΝΤΑΓΜΑ"]) {
      expect(exits.namedExitsOf(n).map(e => e.name).sort()).toEqual(["Αμαλίας / Εθνικός Κήπος", "Μεγάλη Βρεταννία", "Πλατεία Συντάγματος"]);
    }
    expect(exits.namedExitsOf("Νέος Κόσμος").map(e => e.name).sort()).toEqual(["Κασομούλη/Ηλία Ηλιού", "Κασομούλη/Πίσσα"]);
    expect(exits.namedExitsOf("Δουκίσσης Πλακεντίας")).toHaveLength(3);
  });

  it("keeps a lift on a named exit, one per name, and finds a station's unnamed exits too", () => {
    expect(exits.exitsOf("ΣΥΝΤΑΓΜΑ")).toHaveLength(5); // four and «Σύνταγμα (Κέντρο)»'s one
    expect(exits.namedExitsOf("ΣΥΝΤΑΓΜΑ").find(e => e.name === "Πλατεία Συντάγματος")?.wheelchair).toBe(true);
    expect(exits.namedExitsOf("ΟΜΟΝΟΙΑ")).toHaveLength(7);
    expect(exits.namedExitsOf("Ομόνοια")[0].wheelchair).toBe(true); // 3ης Σεπτεμβρίου
    expect(exits.namedExitsOf("ΠΑΝΟΡΜΟΥ").map(e => e.name)).toEqual(["Λ. Ριανκούρ", "Πανόρμου/Μπέλλου", "Πανόρμου/Χατζηκωνσταντή"]);
    expect(exits.exitsOf("ΚΗΦΙΣΙΑ").length).toBeGreaterThan(0);
    expect(exits.namedExitsOf("ΚΗΦΙΣΙΑ")).toEqual([]); // OSM names none there
    expect(exits.exitsOf("Πουθενά")).toEqual([]);
  });

  it("falls back to the station's place when the name is unknown", () => {
    expect(exits.namedExitsOf("Syntagma", [37.9755, 23.7355])).toHaveLength(3);
    expect(exits.namedExitsOf("Syntagma", [38.1, 23.9])).toEqual([]);
  });

  it("bestExit picks the named exit nearest to where the trip goes", () => {
    expect(exits.bestExit("ΣΥΝΤΑΓΜΑ", vasSofias)?.name).toBe("Μεγάλη Βρεταννία");
    expect(exits.bestExit("Σύνταγμα", [37.9735, 23.7357])?.name).toBe("Αμαλίας / Εθνικός Κήπος"); // south, the Garden
    expect(exits.bestExit("ΠΑΝΟΡΜΟΥ", [37.9925, 23.7637])?.name).toBe("Λ. Ριανκούρ");
    expect(exits.bestExit("ΠΑΝΟΡΜΟΥ", [37.9937, 23.7643])?.name).toBe("Πανόρμου/Χατζηκωνσταντή");
    expect(exits.bestExit("ΚΗΦΙΣΙΑ", [38.07, 23.8])).toBeNull();
  });

  it("ships the OSM table with its ODbL credit (60 stations, 175 exits) and survives a broken file", () => {
    expect(json.source).toBe("© OpenStreetMap contributors (ODbL)");
    expect(Object.keys(json.stations)).toHaveLength(60);
    expect(Object.values(json.stations).reduce((n, a) => n + a.length, 0)).toBe(175);
    expect(parseMetroExits('{"stations":{}}').isEmpty).toBe(true);
    expect(parseMetroExits("not json").isEmpty).toBe(true);
    expect(parseMetroExits({ stations: { "Χ": [{ lat: 1 }] } }).exitsOf("Χ")).toEqual([]);
  });

  it("stepExit: the way out names the exit toward the next walk's end; the way in, toward where it comes from", () => {
    const out = stepExit(exits, trip, 3, home, vasSofias)!;
    expect(out.exit.name).toBe("Μεγάλη Βρεταννία");
    expect(out.entry).toBe(false);
    const inn = stepExit(exits, trip, 1, home, vasSofias)!;
    expect(inn.entry).toBe(true);
    expect(inn.exit.name).not.toBe("");
    expect(stepExit(exits, trip, 2, home, vasSofias)).toBeNull(); // the ride
    expect(stepExit(exits, trip, 4, home, vasSofias)).toBeNull(); // the street
    expect(stepExit(null, trip, 3, home, vasSofias)).toBeNull();
  });

  it("stepExit: a lift exit is flagged, and a tram stop has no metro exits", () => {
    const south = trip.map((s, i) => (i === 4 && s.kind === "walk" ? { ...s, to: square } : s));
    expect(stepExit(exits, south, 3, home, square)?.exit).toMatchObject({ name: "Πλατεία Συντάγματος", wheelchair: true });
    const tram: PlanStep[] = [rideStep("T6", "tram"), { kind: "station", station: "Σύνταγμα", at: [37.9751, 23.73574], min: 1, exit: true }];
    expect(stepExit(exits, tram, 1, home, vasSofias)).toBeNull();
  });
});

describe("planSteps station steps", () => {
  const plan: PlanResponse = {
    service_day: "2026-12-18", from: { lat: 37.9752, lon: 23.7356 }, to: { lat: 37.9757, lon: 23.746 }, after: 0, last: true,
    itineraries: [], walk_only: null,
    lines: { "stasy:M3": { id: "stasy:M3", mode: "metro", label: "M3", name: "ΓΡΑΜΜΗ 3", name_en: null, color: "#0072bc", text_color: "#ffffff", source: "stasy" } },
    stops: {
      "stasy:συνταγμα-metro": { id: "stasy:συνταγμα-metro", name: "Σύνταγμα", name_en: null, lat: 37.975096, lon: 23.735739, modes: ["metro"], lines: ["stasy:M3"], source: "stasy" },
      "stasy:ευαγγελισμος-metro": { id: "stasy:ευαγγελισμος-metro", name: "Ευαγγελισμός", name_en: null, lat: 37.976201, lon: 23.747363, modes: ["metro"], lines: ["stasy:M3"], source: "stasy" },
    },
    sources: [],
  };
  const itinerary: Itinerary = {
    depart_at: 1000, arrive_at: 2000, duration_s: 1000, transfers: 0, walk_m: 130, modes: ["metro"],
    legs: [
      { kind: "walk", from: { stop: null, lat: 37.9752, lon: 23.7356 }, to: { stop: "stasy:συνταγμα-metro", lat: 37.975096, lon: 23.735739 },
        depart_at: 1000, arrive_at: 1180, distance_m: 0, shape: [] },
      { kind: "ride", line: "stasy:M3", mode: "metro", headsign: "ΑΕΡΟΔΡΟΜΙΟ", from: { stop: "stasy:συνταγμα-metro", lat: 37.975096, lon: 23.735739 },
        to: { stop: "stasy:ευαγγελισμος-metro", lat: 37.976201, lon: 23.747363 }, depart_at: 1240, arrive_at: 1360, hops: 1, shape: [] },
      { kind: "walk", from: { stop: "stasy:ευαγγελισμος-metro", lat: 37.976201, lon: 23.747363 }, to: { stop: null, lat: 37.9757, lon: 23.746 },
        depart_at: 1360, arrive_at: 1580, distance_m: 130, shape: [] },
    ],
  };
  const steps = planSteps(itinerary, plan);

  it("splits the station's minutes into an entry before the train and an exit after it", () => {
    expect(steps.map(s => s.kind === "station" ? (s.entry ? "entry" : "exit") : s.kind)).toEqual(["entry", "ride", "exit", "walk"]);
    expect(steps[0]).toMatchObject({ kind: "station", station: "Σύνταγμα", entry: true, min: 3 });
    expect(steps[2]).toMatchObject({ kind: "station", station: "Ευαγγελισμός", exit: true, min: 2 });
    expect(steps[3]).toMatchObject({ kind: "walk", min: 2, toName: null });
  });

  it("names the entrance nearest the walk to the station and the exit nearest the walk after it", () => {
    const entry = stepExit(exits, steps, 0, [37.9752, 23.7356] as Pt, [37.9757, 23.746] as Pt)!;
    expect(entry).toMatchObject({ entry: true, exit: { name: "Πλατεία Συντάγματος", wheelchair: true } });
    const exit = stepExit(exits, steps, 2, [37.9752, 23.7356] as Pt, [37.9757, 23.746] as Pt)!;
    expect(exit).toMatchObject({ entry: false, exit: { name: "Βασιλίσσης Σοφίας/Ριζάρη", wheelchair: true } });
  });

  it("a change from train to train inside a station is its own station step, and the wait after it is shorter", () => {
    const change: Itinerary = {
      ...itinerary,
      legs: [
        itinerary.legs[1],
        { kind: "walk", from: { stop: "stasy:ευαγγελισμος-metro", lat: 37.976201, lon: 23.747363 },
          to: { stop: "stasy:ευαγγελισμος-metro", lat: 37.976201, lon: 23.747363 }, depart_at: 1360, arrive_at: 1600, distance_m: 0, shape: [] },
        { kind: "ride", line: "stasy:M3", mode: "metro", headsign: "ΔΗΜΟΤΙΚΟ ΘΕΑΤΡΟ", from: { stop: "stasy:ευαγγελισμος-metro", lat: 37.976201, lon: 23.747363 },
          to: { stop: "stasy:συνταγμα-metro", lat: 37.975096, lon: 23.735739 }, depart_at: 1660, arrive_at: 1780, hops: 1, shape: [] },
      ],
    };
    const st = planSteps(change, plan);
    expect(st[0]).toMatchObject({ kind: "ride", change: false });
    expect(st[1]).toMatchObject({ kind: "station", station: "Ευαγγελισμός", change: true, min: 4, line: "M3" });
    expect(st[2]).toMatchObject({ kind: "ride", change: true, wait: 1 });
  });
});
