import { afterEach, describe, expect, it, vi } from "vitest";
import accents from "../src/lib/accents.json";
import { sameStreetName } from "../src/lib/addressRules";
import { buildGreeklishDict, greeklishToGreekQuery } from "../src/lib/search";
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
    expect(urls[0].searchParams.get("bbox")).toBe("23.3,37.6,24.2,38.35");
  });
  it("biases to the city centre without a point", async () => {
    const urls = stubFetch(() => [street("Αμερικής")]);
    await geocode("Σκλαβενίτης");
    expect(urls[0].searchParams.get("lat")).toBe("37.98");
    expect(urls[0].searchParams.get("lon")).toBe("23.73");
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
  const house = (road: string, number: string, lon = 23.74, city = "Αθήνα", lat = 37.98) => ({
    geometry: { type: "Point", coordinates: [lon, lat] },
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
      house("25ης Μαρτίου", "10", 23.75, "Νέα Ιωνία"),
      house("25ης Μαρτίου", "10", 23.42, "Σαλαμίνα"),
    ]);
    const found = await geocode("25ης Μαρτίου 10");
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
  it("accepts a leading Οδός/Λεωφόρος descriptor only when the remaining street matches fully", async () => {
    const urls = stubFetch((_q, url) => url.searchParams.get("layer") === "address"
      ? [house("Στρατού", "2", 23.74), house("Στρατού", "26", 23.741), house("Αεροπορίας Στρατού", "2", 23.742)]
      : [street("Λεωφόρος Στρατού"), house("Στρατού", "2", 23.74)]);
    const found = await geocode("Λεωφόρος Στρατού 2");
    expect(urls.map(u => u.searchParams.get("layer"))).toEqual(["address"]);
    expect(found).toMatchObject([{ address: "matched", label: "Στρατού 2", pts: [[37.98, 23.74]] }]);
  });
  it("keeps a conflicting prefixed sibling and a bare sibling as choices, not one exact house", async () => {
    stubFetch((_q, url) => url.searchParams.get("layer") === "address"
      ? [house("Στρατού", "2", 23.74), house("Λεωφόρος Στρατού", "2", 23.741)]
      : []);
    const found = await geocode("Λεωφόρος Στρατού 2", undefined, [37.97, 23.73]);
    expect(found.map(p => [p.address, p.pts[0][1]])).toEqual([["ambiguous", 23.74], ["ambiguous", 23.741]]);
  });
  it("maps the curated Athens alias 28ης Οκτωβρίου to Πατησίων only when Αθήνα is the intent", async () => {
    const urls = stubFetch((q, url) => {
      if (q === "Πατησίων 44, Αθήνα" && url.searchParams.get("layer") === "address")
        return [house("Πατησίων", "44", 23.733, "Αθήνα")];
      if (url.searchParams.get("layer") === "address")
        return [house("28ης Οκτωβρίου", "44", 23.754, "Νέα Ιωνία"), house("28ης Οκτωβρίου", "44", 23.419, "Σαλαμίνα")];
      return [];
    });
    const found = await geocode("28ης Οκτωβρίου 44, Αθήνα");
    expect(urls.map(u => [u.searchParams.get("q"), u.searchParams.get("layer")])).toEqual([
      ["28ης Οκτωβρίου 44, Αθήνα", "address"],
      ["Πατησίων 44, Αθήνα", "address"],
    ]);
    expect(found).toMatchObject([{ address: "matched", label: "Πατησίων 44", pts: [[37.98, 23.733]] }]);
  });
  it("does not transfer the Athens alias to another municipality", async () => {
    const urls = stubFetch((_q, url) => url.searchParams.get("layer") === "address"
      ? [house("28ης Οκτωβρίου", "44", 23.754, "Νέα Ιωνία"), house("28ης Οκτωβρίου", "44", 23.419, "Σαλαμίνα")]
      : []);
    const found = await geocode("28ης Οκτωβρίου 44, Νέα Ιωνία");
    expect(urls).toHaveLength(1);
    expect(found).toMatchObject([{ address: "matched", label: "28ης Οκτωβρίου 44", pts: [[37.98, 23.754]] }]);
  });
  it("combines the alias and literal municipalities as choices when no municipality is named", async () => {
    const urls = stubFetch((q, url) => {
      if (q === "Πατησίων 44" && url.searchParams.get("layer") === "address")
        return [house("Πατησίων", "44", 23.733, "Αθήνα")];
      if (url.searchParams.get("layer") === "address")
        return [house("28ης Οκτωβρίου", "44", 23.754, "Νέα Ιωνία"), house("28ης Οκτωβρίου", "44", 23.419, "Σαλαμίνα")];
      return [];
    });
    const found = await geocode("28ης Οκτωβρίου 44");
    expect(urls.map(u => u.searchParams.get("q"))).toEqual(["28ης Οκτωβρίου 44", "Πατησίων 44"]);
    expect(found).toHaveLength(3);
    expect(found.every(p => p.address === "ambiguous")).toBe(true);
  });
  it("does not match an explicit avenue to a road with the same base name", async () => {
    stubFetch((_q, url) => url.searchParams.get("layer") === "address"
      ? [house("Οδός Στρατού", "4", 23.74)]
      : []);
    const found = await geocode("Λεωφόρος Στρατού 4");
    expect(found.every(p => p.address !== "matched")).toBe(true);
  });
  it("does not let a curated alias bypass conflicting explicit street classes", async () => {
    stubFetch((_q, url) => url.searchParams.get("layer") === "address"
      ? [house("Οδός Ιωάννη Τσιμισκή", "10", 22.943, "Θεσσαλονίκη", 40.633)]
      : []);
    const found = await geocode("Λεωφόρος Τσιμισκή 10", undefined, undefined, "thessaloniki");
    expect(found.every(p => p.address !== "matched")).toBe(true);
  });
  it("does not apply Athens or Thessaloniki curated rules in the other city", async () => {
    let urls = stubFetch(() => []);
    await geocode("28ης Οκτωβρίου 44", undefined, undefined, "thessaloniki");
    expect(urls.map(u => u.searchParams.get("q"))).not.toContain("Πατησίων 44");
    urls = stubFetch(() => []);
    await geocode("Τσιμισκή 10", undefined, undefined, "athens");
    expect(urls.map(u => u.searchParams.get("q"))).not.toContain("Ιωάννη Τσιμισκή 10");
  });
  it("does not let a curated rule match a foreign city's provider feature", async () => {
    stubFetch((_q, url) => url.searchParams.get("layer") === "address"
      ? [house("Ιωάννη Τσιμισκή", "11", 23.74, "Θεσσαλονίκη")]
      : []);
    const found = await geocode("Τσιμισκή 11", undefined, undefined, "athens");
    expect(found.every(p => p.address !== "matched")).toBe(true);
  });
  const declaration = (count: number, candidates: unknown = [[37.961782, 23.726719], [37.961842, 23.726593]]) => ({
    type: "Feature",
    geometry: { type: "Point", coordinates: [23.72563, 37.96083] },
    properties: {
      name: "Φωτομάρα", osm_key: "highway", type: "street", city: "Αθήνα",
      declaration: { source: "cadastre", count, candidates },
    },
  });
  it("keeps a Cadastre declaration preview-only and starts the pin at its candidates", async () => {
    const urls = stubFetch((_q, url) => url.searchParams.get("layer") === "address" ? [declaration(2)] : []);
    const found = await geocode("Φωτομάρα 56, Αθήνα");
    expect(urls).toHaveLength(1);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      label: "Φωτομάρα",
      address: "unconfirmed",
      requested: "Φωτομάρα 56, Αθήνα",
      pts: [[37.961782, 23.726719], [37.961842, 23.726593]],
    });
    expect(found[0].hint).toContain("Δεν επιβεβαιώθηκε ο αριθμός 56");
    expect(found[0].hint ?? "").not.toContain("Κτηματολογίου");
  });
  it("keeps one declaration preview-only and ignores malformed candidates", async () => {
    stubFetch((_q, url) => url.searchParams.get("layer") === "address" ? [declaration(1, [[37.961782]])] : []);
    expect((await geocode("Φωτομάρα 57, Αθήνα"))[0]).toMatchObject({
      pts: [[37.96083, 23.72563]],
      address: "unconfirmed",
    });
    stubFetch((_q, url) => url.searchParams.get("layer") === "address"
      ? [declaration(1, [[37.961782, 23.726719], [null, null]])] : []);
    const found = await geocode("Φωτομάρα 58, Αθήνα");
    expect(found[0].pts).toEqual([[37.961782, 23.726719]]);
    expect(found[0].hint ?? "").not.toContain("Κτηματολογίου");
  });
  it("ignores declaration hints on non-street features and unknown sources", async () => {
    const raw = house("Φωτομάρα", "54", 23.72563, "Αθήνα", 37.96083);
    const rawHouse = { type: "Feature", ...raw, properties: { ...raw.properties, declaration: { source: "cadastre", count: 1, candidates: [[37.961782, 23.726719]] } } };
    stubFetch((_q, url) => url.searchParams.get("layer") === "address" ? [rawHouse] : []);
    const matched = await geocode("Φωτομάρα 54, Αθήνα");
    expect(matched).toMatchObject([{ address: "matched", pts: [[37.96083, 23.72563]] }]);
    expect(matched[0].hint ?? "").not.toContain("Κτηματολογίου");
    const other = declaration(1);
    other.properties.declaration.source = "other";
    stubFetch((_q, url) => url.searchParams.get("layer") === "address" ? [other] : []);
    const preview = await geocode("Φωτομάρα 59, Αθήνα");
    expect(preview[0]).toMatchObject({ pts: [[37.96083, 23.72563]], address: "unconfirmed" });
    expect(preview[0].hint ?? "").not.toContain("Κτηματολογίου");
  });
  it("accepts the provider's municipal-unit spelling for an explicit city", async () => {
    const urls = stubFetch((q, url) => q === "Τσιμισκή 43, Θεσσαλονίκη" && url.searchParams.get("layer") === "address"
      ? [house("Ιωάννη Τσιμισκή", "43", 22.939, "Δημοτική Ενότητα Θεσαλονίκης", 40.635)]
      : []);
    const found = await geocode("Τσιμισκή 43, Θεσσαλονίκη", undefined, undefined, "thessaloniki");
    expect(urls.map(u => u.searchParams.get("q"))).toEqual(["Τσιμισκή 43, Θεσσαλονίκη"]);
    expect(found).toMatchObject([{ address: "matched", label: "Ιωάννη Τσιμισκή 43", pts: [[40.635, 22.939]] }]);
  });
  it("rejects conflicting explicit street classes in canonical checks", () => {
    expect(sameStreetName("Οδός Βασιλίσσης Σοφίας", "Λεωφόρος Βασιλίσσης Σοφίας")).toBe(false);
    expect(sameStreetName("Βασιλίσσης Σοφίας", "Λεωφόρος Βασιλίσσης Σοφίας")).toBe(true);
  });
  it("accepts the curated Μανόλη variant and keeps two distinct spellings as choices", async () => {
    const t = { lon: 22.954, city: "Θεσσαλονίκη", lat: 40.625 };
    const urls = stubFetch((_q, url) => url.searchParams.get("layer") === "address"
      ? [house("Μανώλη Ανδρόνικου", "6", t.lon, t.city, t.lat), house("Μανώλη Ανδρόνικου", "16", 22.955, t.city, 40.626)]
      : []);
    const found = await geocode("Μανόλη Ανδρόνικου 6", undefined, undefined, "thessaloniki");
    expect(urls.length).toBeGreaterThan(0);
    expect(found).toMatchObject([{ address: "matched", label: "Μανώλη Ανδρόνικου 6", pts: [[40.625, 22.954]] }]);
    stubFetch((_q, url) => url.searchParams.get("layer") === "address"
      ? [house("Μανώλη Ανδρόνικου", "6", t.lon, t.city, t.lat), house("Μανόλη Ανδρόνικου", "6", 22.956, t.city, 40.627)]
      : []);
    const both = await geocode("Μανόλη Ανδρόνικου 6", undefined, [40.62, 22.95], "thessaloniki");
    expect(both.map(p => p.address)).toEqual(["ambiguous", "ambiguous"]);
  });
  it("accepts the curated Τσιμισκή name omission only with no competing street identity", async () => {
    const t = { lon: 22.939, city: "Θεσσαλονίκη", lat: 40.635 };
    stubFetch((_q, url) => url.searchParams.get("layer") === "address"
      ? [house("Ιωάννη Τσιμισκή", "10", t.lon, t.city, t.lat), house("Ιωάννη Τσιμισκή", "102", 22.947, t.city, 40.63)]
      : []);
    expect(await geocode("Τσιμισκή 10", undefined, undefined, "thessaloniki")).toMatchObject([
      { address: "matched", label: "Ιωάννη Τσιμισκή 10", pts: [[40.635, 22.939]] },
    ]);
    stubFetch((_q, url) => url.searchParams.get("layer") === "address"
      ? [house("Ιωάννη Τσιμισκή", "10", t.lon, t.city, t.lat), house("Τσιμισκή", "10", 22.95, t.city, 40.64)]
      : []);
    const both = await geocode("Τσιμισκή 10", undefined, [40.62, 22.95], "thessaloniki");
    expect(both.map(p => p.address)).toEqual(["ambiguous", "ambiguous"]);
    stubFetch((_q, url) => url.searchParams.get("layer") === "address"
      ? [house("Ιωάννη Τσιμισκή", "10", t.lon, t.city, t.lat)]
      : []);
    expect((await geocode("Τσιμισκή 12", undefined, undefined, "thessaloniki")).every(p => p.address === "unconfirmed")).toBe(true);
  });
  it("retries the curated regnal alias once and keeps the Β' sibling out", async () => {
    const urls = stubFetch((q, url) => {
      if (url.searchParams.get("layer") !== "address") return [];
      if (q === "Βασιλέως Γεωργίου 1") return [
        house("Βασιλέως Γεωργίου", "1", 22.95389, "Θεσσαλονίκη", 40.62349),
        house("Βασιλέως Γεωργίου Β'", "1", 23.13357, "Κολχικό", 40.75817),
      ];
      return [];
    });
    const found = await geocode("Λεωφόρος Βασιλέως Γεωργίου Α’ 1", undefined, undefined, "thessaloniki");
    expect(urls.map(u => [u.searchParams.get("q"), u.searchParams.get("layer")])).toEqual([
      ["Λεωφόρος Βασιλέως Γεωργίου Α’ 1", "address"],
      ["Βασιλέως Γεωργίου 1", "address"],
    ]);
    expect(found).toMatchObject([{ address: "matched", label: "Βασιλέως Γεωργίου 1", pts: [[40.62349, 22.95389]] }]);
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

describe("Greeklish query fallback", () => {
  it("transliterates Latin tokens via accents.json and leaves Greek/numbers alone", () => {
    const dict = buildGreeklishDict(accents as string[]);
    expect(greeklishToGreekQuery("Eschilou alimos", dict)).toBe("αισχύλου άλιμος");
    expect(greeklishToGreekQuery("Eschilou 12 alimos", dict)).toBe("αισχύλου 12 άλιμος");
    expect(greeklishToGreekQuery("Αισχύλου Άλιμος", dict)).toBeNull();
    expect(greeklishToGreekQuery("12", dict)).toBeNull();
  });
  it("retries once with the Greek query when a Latin query returns no hits", async () => {
    const urls = stubFetch(q => (q === "αισχύλου άλιμος" ? [street("Αισχύλου")] : []));
    const found = await geocode("Eschilou alimos");
    expect(urls.map(u => u.searchParams.get("q"))).toEqual(["Eschilou alimos", "αισχύλου άλιμος"]);
    expect(found.map(p => p.label)).toEqual(["Αισχύλου"]);
  });
});
