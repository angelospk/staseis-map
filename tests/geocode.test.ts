import { afterEach, describe, expect, it, vi } from "vitest";
import { geocode } from "../src/lib/trip";

const street = (name: string) => ({ type: "Feature", geometry: { type: "Point", coordinates: [23.73, 37.98] },
  properties: { name, osm_key: "highway", type: "street", city: "Αθήνα" } });

function stubFetch(answer: (q: string) => object[]) {
  const urls: URL[] = [];
  vi.stubGlobal("fetch", vi.fn(async (u: URL) => {
    urls.push(new URL(u));
    return { ok: true, json: async () => ({ features: answer(new URL(u).searchParams.get("q")!) }) };
  }));
  return urls;
}

afterEach(() => vi.unstubAllGlobals());

describe("geocode", () => {
  it("asks for places near a point when it has one", async () => {
    const urls = stubFetch(() => [street("Αμερικής")]);
    await geocode("Μασούτης", undefined, [37.96, 23.7]);
    expect(urls[0].searchParams.get("lat")).toBe("37.96");
    expect(urls[0].searchParams.get("lon")).toBe("23.7");
    expect(urls[0].searchParams.get("bbox")).toBe("23.3,37.6,24.2,38.35");
  });
  it("biases to the city centre without a point", async () => {
    const urls = stubFetch(() => [street("Αμερικής")]);
    await geocode("Σκλαβενίτης");
    expect(urls[0].searchParams.get("lat")).toBe("37.98");
    expect(urls[0].searchParams.get("lon")).toBe("23.73");
  });
  it("finds the street when OpenStreetMap does not know the house number", async () => {
    const urls = stubFetch(q => (q === "Πανεπιστημίου" ? [street("Πανεπιστημίου")] : []));
    const r = await geocode("Πανεπιστημίου 30");
    expect(urls.map(u => u.searchParams.get("q"))).toEqual(["Πανεπιστημίου 30", "Πανεπιστημίου"]);
    expect(r.map(p => p.label)).toEqual(["Πανεπιστημίου"]);
  });
  it("asks once when the number is found, or when there is no number", async () => {
    let urls = stubFetch(() => []);
    await geocode("Κάτι άγνωστο");
    expect(urls).toHaveLength(1);
    urls = stubFetch(() => [street("Σταδίου 5")]);
    await geocode("Σταδίου 5");
    expect(urls).toHaveLength(1);
  });
  it("drops a number range or a spaced letter too", async () => {
    for (const q of ["Ακαδημίας 30-32", "Ακαδημίας 30 Α"]) {
      const urls = stubFetch(q => (q === "Ακαδημίας" ? [street("Ακαδημίας")] : []));
      await geocode(q);
      expect(urls.map(u => u.searchParams.get("q"))).toEqual([q, "Ακαδημίας"]);
    }
  });
  it("sends the point it caches by, so nearby points share one answer", async () => {
    const urls = stubFetch(() => [street("Αμερικής")]);
    await geocode("Βασιλόπουλος", undefined, [37.9612, 23.7461]);
    await geocode("Βασιλόπουλος", undefined, [37.9649, 23.7471]);
    expect(urls).toHaveLength(1);
    expect(urls[0].searchParams.get("lat")).toBe("37.96");
    expect(urls[0].searchParams.get("lon")).toBe("23.75");
  });

  it("rejects out-of-city answers even if Photon ignores the bbox", async () => {
    stubFetch(() => [street("Valid local"), { ...street("Wrong city"), geometry: { type: "Point", coordinates: [22.94, 40.64] } }]);
    const found = await geocode("mixed city regression");
    expect(found.map(p => p.label)).toEqual(["Valid local"]);
  });

});

describe("numbered addresses", () => {
  const house = (road: string, number: string, lon = 23.74, city = "Αθήνα") => ({
    geometry: { type: "Point", coordinates: [lon, 37.98] },
    properties: { type: "house", street: road, housenumber: number, city },
  });
  it("uses the house point even when the street or a different number ranks first", async () => {
    stubFetch(() => [street("Σκουφά"), house("Σκουφά", "110"), house("Σκουφά", "10", 23.741)]);
    const found = await geocode("ΣΚΟΥΦΑ 10");
    expect(found).toMatchObject([{ address: "matched", label: "Σκουφά 10", pts: [[37.98, 23.741]] }]);
  });
  it("does not mistake the right number on another street or in another district for a match", async () => {
    stubFetch(() => [house("Ακαδημίας", "19"), house("Σκουφά", "19", 23.74, "Πειραιάς"), street("Σκουφά 19")]);
    const found = await geocode("Σκουφά 19, Αθήνα");
    expect(found).toHaveLength(3);
    expect(found.every(p => p.address === "unconfirmed" && p.hint?.startsWith("Δεν επιβεβαιώθηκε"))).toBe(true);
  });
  it("distinguishes a suffix, a range, and a bare number", async () => {
    stubFetch(() => [house("Σταδίου", "30"), house("Σταδίου", "30Α"), house("Σταδίου", "30-32")]);
    expect((await geocode("Σταδίου 30 Α")).map(p => p.label)).toEqual(["Σταδίου 30Α"]);
    expect((await geocode("Σταδίου 30 – 32")).map(p => p.label)).toEqual(["Σταδίου 30-32"]);
  });
  it("keeps conflicting pins with identical labels visible instead of picking one", async () => {
    stubFetch(() => [house("Ριζάρη", "2"), house("Ριζάρη", "2", 23.746), house("Ριζάρη", "2")]);
    const found = await geocode("Ριζάρη 2");
    expect(found.map(p => p.address)).toEqual(["ambiguous", "ambiguous"]);
  });
  it("does not promote a provider estimate or a name without address fields to a direct route", async () => {
    const actual = house("Αθηνάς", "7");
    stubFetch(() => [
      { ...actual, properties: { ...actual.properties, interpolated: true } },
      { ...actual, properties: { type: "house", name: "Αθηνάς 7" } },
    ]);
    for (const q of ["Αθηνάς 7", "Athinas 7", "Αθηνάς 7 Αθήνα", "Αθηνάς 7, Αθήνα, Ελλάδα"]) {
      const results = await geocode(q);
      expect(results.length).toBeGreaterThan(0);
      expect(results.every(p => p.address === "unconfirmed"), q).toBe(true);
    }
  });
  it("matches Greeklish street, locality and Latin suffix to Greek structured addresses", async () => {
    stubFetch(() => [house("Ερμού", "15", 23.726), house("Ερμού", "15Α", 23.727)]);
    for (const [q, label, lon] of [
      ["Ermou 15", "Ερμού 15", 23.726],
      ["Ermou 15, Athina", "Ερμού 15", 23.726],
      ["Ερμού 15", "Ερμού 15", 23.726],
      ["Ermou 15A", "Ερμού 15Α", 23.727],
      ["Ερμού 15Α", "Ερμού 15Α", 23.727],
    ] as const) {
      const found = await geocode(q);
      expect(found, q).toMatchObject([{ address: "matched", label, pts: [[37.98, lon]] }]);
    }
  });
  it("keeps a Greeklish house number exact and checks the explicit locality", async () => {
    stubFetch(() => [house("Ομήρου", "150", 23.70), house("Ομήρου", "15Α", 23.71)]);
    const wrongNumbers = await geocode("Omirou 15");
    expect(wrongNumbers.length).toBeGreaterThan(0);
    expect(wrongNumbers.every(p => p.address === "unconfirmed")).toBe(true);
    stubFetch(() => [house("Ερμού", "15", 23.726, "Πειραιάς")]);
    const wrongLocality = await geocode("Ermou 15, Αθήνα");
    expect(wrongLocality).toHaveLength(1);
    expect(wrongLocality[0].address).toBe("unconfirmed");
  });
  it("does not guess between 15, 150, 15Α and 15-17; ordinary street searches stay ordinary", async () => {
    stubFetch(() => [street("Εγνατία"), ...["150", "15Α", "15-17", "15"].map(n => house("Εγνατία", n))]);
    expect((await geocode("ΕΓΝΑΤΙΑ 15")).map(p => p.label)).toEqual(["Εγνατία 15"]);
    expect((await geocode("Εγνατία 9876")).every(p => p.address === "unconfirmed")).toBe(true);
    expect((await geocode("Εγνατία")).every(p => p.address == null)).toBe(true);
  });
});
