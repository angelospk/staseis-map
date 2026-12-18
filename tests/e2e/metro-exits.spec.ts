// Metro station exits (#103): a metro station card lists its named exits (OSM, with lifts and walking directions),
// and a planned trip's station steps name the entrance and exit nearest to the walk around them, as on the app.
import { expect, test, geocoder } from "./net";

const OSM_CREDIT = /© OpenStreetMap contributors \(ODbL\)/;
// 404 console lines of map tiles and label fonts outside the recording's view (net.missing names them).
const MAP_404 = /Failed to load resource: the server responded with a status of 404 \(Not Found\)$/;

test("a metro station card lists its named exits, lifts and walking directions, with OSM credit", async ({ page, net }) => {
  test.setTimeout(120_000);   // the film slows every step down
  await net.replay("athens-trip");
  net.answer(/\/v2\/stops\/stasy%3A/i, {
    stop: { id: "stasy:ομονοια-metro", name: "Ομόνοια", name_en: "Omonia", lat: 37.98418, lon: 23.72869, modes: ["metro"], lines: [], source: "stasy" },
    lines: [], arrivals: [],
  });
  await page.goto(`/athens/stop/${encodeURIComponent("stasy-ομονοια-metro")}`);
  await expect(page.getByRole("heading", { name: "Ομόνοια" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Έξοδοι σταθμού" })).toBeVisible();
  const exits = page.getByRole("list", { name: "Έξοδοι σταθμού" });
  await expect(exits.getByRole("listitem")).toHaveCount(4);
  await expect(exits.getByText("3ης Σεπτεμβρίου")).toBeVisible();
  await expect(exits.getByRole("img", { name: "Ανελκυστήρας" })).toHaveCount(1);
  const walks = exits.getByRole("link", { name: /Οδηγίες με τα πόδια στο Google Maps/ });
  await expect(walks).toHaveCount(4);
  await expect(walks.first()).toHaveAttribute("href", /google\.com\/maps\/dir\/\?api=1&destination=37\.984442%2C23\.728378&travelmode=walking/);
  await expect(page.getByRole("link", { name: OSM_CREDIT })).toBeVisible();

  await page.getByRole("button", { name: "Όλες (7)" }).click();
  await expect(exits.getByRole("listitem")).toHaveCount(7);
  await expect(page.getByRole("button", { name: "Λιγότερες" })).toBeVisible();
  // The station's stop card moves the map onto a view the recording lacks: only map tiles and label fonts may be missing.
  expect(net.missing.filter(u => !/\/vehicles\/tiles\/|tiles\.openfreemap\.org\/fonts\//.test(u))).toEqual([]);
  expect(net.errors.filter(e => !MAP_404.test(e))).toEqual([]);
});

test("a planner trip names the entrance and exit nearest to the walk before and after the train", async ({ page, net }) => {
  test.setTimeout(120_000);   // the film slows every step down
  await net.replay("athens-trip");
  net.answer(geocoder, { type: "FeatureCollection", features: [] });
  net.answer(/photon\.komoot\.io\/api\/\?q=%CE%A1%CE%B9%CE%B6/, {
    type: "FeatureCollection",
    features: [{
      type: "Feature", geometry: { type: "Point", coordinates: [23.746, 37.9757] },
      properties: { name: "Πλατεία Ριζάρη", city: "Αθήνα", osm_key: "place", osm_value: "square" },
    }],
  });
  const T = 1796930600;
  net.answer(/\/v2\/plan\?/, {
    service_day: "2026-12-10", from: { lat: 37.975096, lon: 23.735739 }, to: { lat: 37.9757, lon: 23.746 }, after: 0, last: true,
    itineraries: [{
      depart_at: T, arrive_at: T + 400, duration_s: 400, transfers: 0, walk_m: 130, modes: ["metro"],
      legs: [
        { kind: "walk", from: { stop: null, lat: 37.975096, lon: 23.735739 }, to: { stop: "stasy:συνταγμα-metro", lat: 37.975096, lon: 23.735739 },
          depart_at: T, arrive_at: T + 180, distance_m: 0, shape: [[37.975096, 23.735739], [37.975096, 23.735739]] },
        { kind: "ride", line: "stasy:M3", mode: "metro", headsign: "ΑΕΡΟΔΡΟΜΙΟ", run: "stasy:run:1:2026-12-10",
          from: { stop: "stasy:συνταγμα-metro", lat: 37.975096, lon: 23.735739 }, to: { stop: "stasy:ευαγγελισμος-metro", lat: 37.976201, lon: 23.747363 },
          depart_at: T + 240, arrive_at: T + 360, hops: 1, source: "timetable", shape: [[37.975096, 23.735739], [37.976201, 23.747363]] },
        { kind: "walk", from: { stop: "stasy:ευαγγελισμος-metro", lat: 37.976201, lon: 23.747363 }, to: { stop: null, lat: 37.9757, lon: 23.746 },
          depart_at: T + 360, arrive_at: T + 580, distance_m: 130, shape: [[37.976201, 23.747363], [37.9757, 23.746]] },
      ],
    }],
    walk_only: null,
    lines: {
      "stasy:M3": { id: "stasy:M3", mode: "metro", label: "M3", name: "ΓΡΑΜΜΗ 3", name_en: null, color: "#0072bc", text_color: "#ffffff", source: "stasy" },
    },
    stops: {
      "stasy:συνταγμα-metro": { id: "stasy:συνταγμα-metro", name: "Σύνταγμα", name_en: "Syntagma", lat: 37.975096, lon: 23.735739, modes: ["metro"], lines: ["stasy:M3"], source: "stasy" },
      "stasy:ευαγγελισμος-metro": { id: "stasy:ευαγγελισμος-metro", name: "Ευαγγελισμός", name_en: "Evangelismos", lat: 37.976201, lon: 23.747363, modes: ["metro"], lines: ["stasy:M3"], source: "stasy" },
    },
    sources: [],
  });

  await page.goto("/athens/");
  await page.getByRole("button", { name: "Διαδρομή: ποιες γραμμές με πάνε" }).click();
  for (const [field, name] of [["Από", "Σύνταγμα"], ["Προς", "Ριζάρη"]] as const) {
    const input = page.getByRole("combobox", { name: field });
    await input.click();
    await input.fill(name);
    if (field === "Από") {
      await expect(page.getByRole("option").first()).toContainText(/M\d/);
      await input.press("Enter");
    } else {
      await page.getByRole("option", { name: /Πλατεία Ριζάρη/ }).click();
    }
  }
  const card = page.locator(".cards .card").first();
  await expect(card).toBeVisible();
  await card.click();
  const steps = page.getByRole("list", { name: "Βήματα" });
  await expect(steps).toBeVisible();
  const entry = steps.getByRole("listitem").filter({ hasText: "Στην αποβάθρα · σταθμός Σύνταγμα" });
  await expect(entry).toContainText("Είσοδος: Πλατεία Συντάγματος");
  await expect(entry.getByRole("img", { name: "Ανελκυστήρας" })).toBeVisible();
  const exit = steps.getByRole("listitem").filter({ hasText: "Έξοδος από τον σταθμό Ευαγγελισμός" });
  await expect(exit).toContainText("Έξοδος: Βασιλίσσης Σοφίας/Ριζάρη");
  await expect(exit.getByRole("img", { name: "Ανελκυστήρας" })).toBeVisible();
  // The opened trip moves the map onto its metro ride: only map tiles and label fonts may be missing from the recording.
  expect(net.missing.filter(u => !/\/v2\/plan\?|\/vehicles\/tiles\/|tiles\.openfreemap\.org\/fonts\//.test(u))).toEqual([]);
  expect(net.errors.filter(e => !MAP_404.test(e))).toEqual([]);
});
