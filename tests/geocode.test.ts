import { afterEach, describe, expect, it, vi } from "vitest";
import { geocode } from "../src/lib/trip";

const street = (name: string) => ({ type: "Feature", geometry: { type: "Point", coordinates: [23.73, 37.98] },
  properties: { name, osm_key: "highway", type: "street", city: "Αθήνα" } });

function stubFetch(answer: (q: string, url: URL) => object[]) {
  const urls: URL[] = [];
  vi.stubGlobal("fetch", vi.fn(async (u: URL) => {
    const url = new URL(u);
    urls.push(url);
    return { ok: true, json: async () => ({ features: answer(url.searchParams.get("q")!, url) }) };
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
    expect(urls[0].searchParams.get("bbox")).toBe("23.35,37.65,24.15,38.25");
  });
  it("sends no point without one", async () => {
    const urls = stubFetch(() => [street("Αμερικής")]);
    await geocode("Σκλαβενίτης");
    expect(urls[0].searchParams.has("lat")).toBe(false);
  });
  it("asks the address layer first, then falls back to the street without a filter", async () => {
    const urls = stubFetch(q => (q === "Πανεπιστημίου" ? [street("Πανεπιστημίου")] : []));
    const r = await geocode("Πανεπιστημίου 30");
    expect(urls.map(u => [u.searchParams.get("q"), u.searchParams.get("layer")])).toEqual([
      ["Πανεπιστημίου 30", "address"], ["Πανεπιστημίου", null],
    ]);
    expect(r.map(p => p.label)).toEqual(["Πανεπιστημίου"]);
    expect(r.every(p => p.address === "unconfirmed")).toBe(true);
    expect(r.every(p => p.requested === "Πανεπιστημίου 30")).toBe(true);
    expect(r[0].hint).toContain("Δεν επιβεβαιώθηκε ο αριθμός 30");
  });
  it("asks once when the number is found, or when there is no number", async () => {
    let urls = stubFetch(() => []);
    await geocode("Κάτι άγνωστο");
    expect(urls).toHaveLength(1);
    expect(urls[0].searchParams.has("layer")).toBe(false);
    urls = stubFetch(() => [street("Σταδίου 5")]);
    await geocode("Σταδίου 5");
    expect(urls).toHaveLength(1);
    expect(urls[0].searchParams.get("layer")).toBe("address");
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
  it("matches a Latin query to a Greek street and number from structured address fields", async () => {
    stubFetch(() => [house("Διονυσίου Αρεοπαγίτου", "15"), house("Διονυσίου Αρεοπαγίτου", "16", 23.741)]);
    const found = await geocode("Dionysiou Areopagitou 15");
    expect(found).toMatchObject([{ address: "matched", label: "Διονυσίου Αρεοπαγίτου 15", pts: [[37.98, 23.74]] }]);
  });
  it("matches a Greeklish street spelling variant only when the number and script fit", async () => {
    stubFetch(() => [house("Μανώλη Ανδρόνικου", "6")]);
    expect(await geocode("Manoli Andronikou 6")).toMatchObject([{ address: "matched", label: "Μανώλη Ανδρόνικου 6" }]);
    stubFetch(() => [house("Ερμού", "15")]);
    expect((await geocode("Ermou 16")).every(p => p.address === "unconfirmed")).toBe(true);
    stubFetch(() => [house("Ερμού", "15", 23.74, "Πειραιάς")]);
    expect((await geocode("Ermou 15, Αθήνα")).every(p => p.address === "unconfirmed")).toBe(true);
  });
  it("matches a Greek suffix letter to the same Latin suffix only at the same number", async () => {
    stubFetch(() => [house("Σταδίου", "30A"), house("Σταδίου", "30B", 23.741), house("Σταδίου", "30-32", 23.742)]);
    expect(await geocode("Σταδίου 30Α")).toMatchObject([{ address: "matched", label: "Σταδίου 30A" }]);
    stubFetch(() => [house("Σταδίου", "30Η")]);
    expect(await geocode("Σταδίου 30H")).toMatchObject([{ address: "matched", label: "Σταδίου 30Η" }]);
    stubFetch(() => [house("Σταδίου", "30Y")]);
    expect((await geocode("Σταδίου 30Ι")).every(p => p.address === "unconfirmed")).toBe(true);
    stubFetch(() => [house("Σταδίου", "31B")]);
    expect((await geocode("Σταδίου 31Α")).every(p => p.address === "unconfirmed")).toBe(true);
  });
  it("keeps two mixed-script candidates with the same normalized address ambiguous", async () => {
    stubFetch(() => [house("Διονυσίου", "15"), house("Dionysiou", "15", 23.741)]);
    const found = await geocode("Dionysiou 15");
    expect(found.map(p => p.address)).toEqual(["ambiguous", "ambiguous"]);
  });
  it("keeps Greek suffix letters that look like ordinals as house numbers", async () => {
    for (const suffix of ["Η", "Ο"]) {
      const q = `Σταδίου 30${suffix}`;
      const urls = stubFetch((_q, url) => url.searchParams.get("layer") === "address" ? [house("Σταδίου", `30${suffix}`)] : [street("Σταδίου")]);
      const found = await geocode(q);
      expect(urls.map(u => u.searchParams.get("layer")), q).toEqual(["address"]);
      expect(found, q).toMatchObject([{ address: "matched", label: `Σταδίου 30${suffix}` }]);
    }
    for (const suffix of ["Η", "Ο"]) {
      const q = `Σταδίου 31${suffix}`;
      stubFetch((_q, url) => url.searchParams.get("layer") === "address" ? [] : [street("Σταδίου")]);
      const found = await geocode(q);
      expect(found.length, q).toBeGreaterThan(0);
      expect(found.every(p => p.address === "unconfirmed" && p.hint?.includes(`Δεν επιβεβαιώθηκε ο αριθμός 31${suffix}`)), q).toBe(true);
    }
  });
  it("keeps the detected number in the warning when the query is not a plain street-and-number", async () => {
    for (const q of ["30 Σταδίου", "Σταδίου 30 Αθήνα"]) {
      stubFetch(() => [street("Σταδίου")]);
      const found = await geocode(q);
      expect(found.length).toBeGreaterThan(0);
      expect(found.every(p => p.address === "unconfirmed" && p.hint?.includes("Δεν επιβεβαιώθηκε ο αριθμός 30")), q).toBe(true);
    }
  });
  it("does not treat Greek ordinals as house numbers for layer=address", async () => {
    const urls = stubFetch(() => [street("28ης Οκτωβρίου")]);
    const a = await geocode("28ης Οκτωβρίου");
    const b = await geocode("28η Οκτωβρίου");
    expect(urls).toHaveLength(2);
    expect(urls.every(u => !u.searchParams.has("layer"))).toBe(true);
    expect([...a, ...b].every(p => p.address == null)).toBe(true);
  });
  it("sends layer=address for a real house number on an ordinal-named street", async () => {
    const urls = stubFetch(() => [
      house("28ης Οκτωβρίου", "44", 23.75, "Νέα Ιωνία"),
      house("28ης Οκτωβρίου", "44", 23.42, "Σαλαμίνα"),
    ]);
    const found = await geocode("28ης Οκτωβρίου 44");
    expect(urls.map(u => u.searchParams.get("layer"))).toEqual(["address"]);
    expect(found.map(p => p.address)).toEqual(["ambiguous", "ambiguous"]);
  });
  it("keeps a layer=address miss fallback preview-only even when the fallback has a matching house", async () => {
    const urls = stubFetch((_q, url) => url.searchParams.get("layer") === "address" ? [] : [house("Καλλιδρομίου", "77")]);
    const found = await geocode("Καλλιδρομίου 77");
    expect(urls.map(u => [u.searchParams.get("q"), u.searchParams.get("layer")])).toEqual([
      ["Καλλιδρομίου 77", "address"], ["Καλλιδρομίου", null],
    ]);
    expect(found).toHaveLength(1);
    expect(found[0].address).toBe("unconfirmed");
  });
  it("puts a house found by layer=address ahead of the street with the same name", async () => {
    const urls = stubFetch((_q, url) => url.searchParams.get("layer") === "address"
      ? [house("Στρατού", "2", 23.74), house("Στρατού", "26", 23.741)]
      : [street("Λεωφόρος Στρατού"), house("Στρατού", "2", 23.74)]);
    const found = await geocode("Λεωφόρος Στρατού 2");
    expect(urls.map(u => u.searchParams.get("layer"))).toEqual(["address"]);
    expect(found[0].label).toBe("Στρατού 2");
    expect(found[0].address).toBe("unconfirmed");
  });
  it("does not promote a provider estimate or a name without address fields to a direct route", async () => {
    const actual = house("Ερμού", "15");
    stubFetch(() => [
      { ...actual, properties: { ...actual.properties, interpolated: true } },
      { ...actual, properties: { type: "house", name: "Ερμού 15" } },
    ]);
    for (const q of ["Ερμού 15", "Ermou 15", "Ερμού 15 Αθήνα", "Ερμού 15, Αθήνα, Ελλάδα"]) {
      const results = await geocode(q);
      expect(results.length).toBeGreaterThan(0);
      expect(results.every(p => p.address === "unconfirmed"), q).toBe(true);
    }
  });
  it("does not guess between 15, 150, 15Α and 15-17; ordinary street searches stay ordinary", async () => {
    stubFetch(() => [street("Εγνατία"), ...["150", "15Α", "15-17", "15"].map(n => house("Εγνατία", n))]);
    expect((await geocode("ΕΓΝΑΤΙΑ 15")).map(p => p.label)).toEqual(["Εγνατία 15"]);
    expect((await geocode("Εγνατία 9876")).every(p => p.address === "unconfirmed")).toBe(true);
    expect((await geocode("Εγνατία")).every(p => p.address == null)).toBe(true);
  });
});
