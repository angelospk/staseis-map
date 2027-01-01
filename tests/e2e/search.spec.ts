// The search box, on recorded answers (tests/e2e/net.ts).
import type { Locator, Page } from "@playwright/test";
import { expect, test, geocoder } from "./net";
import tachyonAddress from "./fixtures/tachyon-address.json" with { type: "json" };

// The pill at the top of the map opens the search modal.
const openSearch = (page: Page) => page.getByRole("button", { name: /Στάση, γραμμή ή μέρος/ }).click();

// Places come from the geocoder after a pause in typing, so a recording may or may not hold them: no places here.
test.beforeEach(({ net }) => net.answer(geocoder, { type: "FeatureCollection", features: [] }));

test("Greeklish from the middle of a word finds the stop («tagma» → Σύνταγμα, app#38)", async ({ page, net }) => {
  await net.replay("athens-search");
  await page.goto("/athens/");
  await openSearch(page);
  await page.getByLabel("Αναζήτηση γραμμής, στάσης ή μέρους").fill("tagma");
  await expect(page.getByText(/^Σύνταγμα/).first()).toBeVisible();
});

test("a line number opens the line", async ({ page, net }) => {
  await net.replay("athens-search-line");
  await page.goto("/athens/");
  await openSearch(page);
  await page.getByLabel("Αναζήτηση γραμμής, στάσης ή μέρους").fill("040");
  await page.getByText("Πειραιάς - Σύνταγμα").first().click();
  await expect(page).toHaveURL(/\/athens\/line\/oasa-040/);
  await expect(page.getByText("Σκαλάκια")).toBeVisible(); // the card stays and lists the stops
  expect(net.missing).toEqual([]);
});

test("searching a place opens it on the map with «Διαδρομή προς εδώ» as the default action", async ({ page, net }) => {
  await net.replay("athens-search");
  net.answer(geocoder, {
    type: "FeatureCollection",
    features: [{
      type: "Feature",
      geometry: { type: "Point", coordinates: [23.7414, 37.9773] },
      properties: { name: "Πλατεία Κολωνακίου", city: "Αθήνα", osm_key: "place", osm_value: "square" },
    }],
  });
  await page.goto("/athens/");
  await openSearch(page);
  await page.getByLabel("Αναζήτηση γραμμής, στάσης ή μέρους").fill("Κολωνάκι");
  const walkUrl = "https://www.google.com/maps/dir/?api=1&destination=37.9773%2C23.7414&travelmode=walking&dir_action=navigate";
  const searchWalk = page.getByRole("link", { name: "Οδηγίες με τα πόδια στο Google Maps για Πλατεία Κολωνακίου" });
  await expect(searchWalk).toBeVisible();
  await expect(searchWalk).toHaveAttribute("href", walkUrl);
  await page.getByRole("button", { name: /Πλατεία Κολωνακίου/ }).first().click();
  // The place opens on the map with a pin, nearby stops, and the primary «Διαδρομή προς εδώ» button.
  await expect(page.locator(".stop-pin")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Πλατεία Κολωνακίου" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Διαδρομή προς εδώ" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Οδηγίες με τα πόδια στο Google Maps για Πλατεία Κολωνακίου", exact: true })).toHaveAttribute("href", walkUrl);
  await page.getByRole("button", { name: "Διαδρομή προς εδώ" }).click();
  await expect(page.getByRole("combobox", { name: "Προς" })).toHaveValue("Πλατεία Κολωνακίου");
});

test("Tachyon: an accentless address opens its pin and becomes the trip destination", async ({ page, net }) => {
  await net.replay("athens-tachyon");
  net.answer(geocoder, tachyonAddress);
  await page.goto("/athens/");
  await openSearch(page);
  const request = page.waitForRequest(r => geocoder.test(r.url()));
  await page.getByLabel("Αναζήτηση γραμμής, στάσης ή μέρους").fill("Διονυσιου Αρεοπαγιτου 15");
  const url = new URL((await request).url());
  expect(url.searchParams.get("q")).toBe("Διονυσιου Αρεοπαγιτου 15");
  expect(url.searchParams.get("layer")).toBe("address");
  const endpoint = new URL(process.env.VITE_GEOCODE_URL || "https://geocode.haroldpoi.dev/api");
  expect(url.origin + url.pathname).toBe(endpoint.origin + endpoint.pathname);
  const address = page.getByRole("button", { name: /Διονυσίου Αρεοπαγίτου 15/ }).first();
  // An address must use the street icon, not the area icon (place=house in Tachyon).
  await expect(address.locator('svg path[d="M10 2v3M10 15v3M2 10h3M15 10h3"]')).toBeVisible();
  if (process.env.E2E_VIDEO === "1") await page.waitForTimeout(1500); // let the viewer read the accentless query and result
  await address.click();
  await expect(page.locator(".stop-pin")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Διονυσίου Αρεοπαγίτου 15" })).toBeVisible();
  if (process.env.E2E_VIDEO === "1") await page.waitForTimeout(1200); // show the selected address before opening the planner
  await page.getByRole("button", { name: "Διαδρομή προς εδώ" }).click();
  await expect(page.getByRole("combobox", { name: "Προς" })).toHaveValue("Διονυσίου Αρεοπαγίτου 15");
  expect(net.missing).toEqual([]);
});

test("Greeklish address matches the Greek street, locality and suffix for a direct trip (app parity)", async ({ page, net }) => {
  await net.replay("athens-tachyon");
  net.answer(geocoder, { type: "FeatureCollection", features: [
    { type: "Feature", geometry: { type: "Point", coordinates: [23.726, 37.977] },
      properties: { type: "house", street: "Ερμού", housenumber: "15", city: "Αθήνα" } },
    { type: "Feature", geometry: { type: "Point", coordinates: [23.727, 37.976] },
      properties: { type: "house", street: "Ερμού", housenumber: "15Α", city: "Αθήνα" } },
  ] });
  await page.goto("/athens/");
  await openSearch(page);
  await page.getByLabel("Αναζήτηση γραμμής, στάσης ή μέρους").fill("Ermou 15A, Athina");
  await expect(page.getByRole("button", { name: /Ερμού 15Α/ }).first()).toBeVisible();
  const go = page.getByRole("button", { name: /Διαδρομή προς Ερμού 15Α/ });
  await expect(go).toBeVisible();
  await expect(page.getByText("Δεν επιβεβαιώθηκε ο αριθμός")).toHaveCount(0);
  await go.click();
  await expect(page.getByRole("combobox", { name: "Προς" })).toHaveValue("Ερμού 15Α");
  expect(net.missing).toEqual([]);
});

test("Greeklish address matches the Greek street and number for a direct trip (app parity)", async ({ page, net }) => {
  await net.replay("athens-tachyon");
  net.answer(geocoder, tachyonAddress);
  await page.goto("/athens/");
  await openSearch(page);
  const request = page.waitForRequest(r => geocoder.test(r.url()));
  await page.getByLabel("Αναζήτηση γραμμής, στάσης ή μέρους").fill("Dionysiou Areopagitou 15");
  const url = new URL((await request).url());
  expect(url.searchParams.get("q")).toBe("Dionysiou Areopagitou 15");
  expect(url.searchParams.get("layer")).toBe("address");
  const address = page.getByRole("button", { name: /Διονυσίου Αρεοπαγίτου 15/ }).first();
  await expect(address).toBeVisible();
  await expect(page.getByText("Δεν επιβεβαιώθηκε ο αριθμός")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Διαδρομή προς Διονυσίου Αρεοπαγίτου 15/ })).toBeVisible();
  await address.click();
  await expect(page.getByRole("button", { name: "Διαδρομή προς εδώ" })).toBeVisible();
  await page.getByRole("button", { name: "Διαδρομή προς εδώ" }).click();
  await expect(page.getByRole("combobox", { name: "Προς" })).toHaveValue("Διονυσίου Αρεοπαγίτου 15");
  expect(net.missing).toEqual([]);
});

test("ordinal street name: no address layer and no unconfirmed-number warning", async ({ page, net }) => {
  await net.replay("athens-tachyon");
  net.answer(geocoder, { type: "FeatureCollection", features: [{
    type: "Feature",
    geometry: { type: "Point", coordinates: [23.73, 37.99] },
    properties: { name: "28ης Οκτωβρίου", osm_key: "highway", type: "street", city: "Αθήνα" },
  }] });
  await page.goto("/athens/");
  await openSearch(page);
  const request = page.waitForRequest(r => geocoder.test(r.url()));
  await page.getByLabel("Αναζήτηση γραμμής, στάσης ή μέρους").fill("28ης Οκτωβρίου");
  expect(new URL((await request).url()).searchParams.has("layer")).toBe(false);
  await expect(page.getByRole("button", { name: /28ης Οκτωβρίου/ }).first()).toBeVisible();
  await expect(page.getByText("Δεν επιβεβαιώθηκε ο αριθμός")).toHaveCount(0);
  expect(net.missing).toEqual([]);
});

test("address-layer miss: one unfiltered street fallback, preview only", async ({ page, net }) => {
  await net.replay("athens-tachyon");
  net.answer(geocoder, { type: "FeatureCollection", features: [{
    type: "Feature",
    geometry: { type: "Point", coordinates: [23.72989, 37.98367] },
    properties: { name: "Πανεπιστημίου", osm_key: "highway", type: "street", city: "Αθήνα" },
  }] });
  net.answer(/layer=address/, { type: "FeatureCollection", features: [] });
  net.answer(/\/v2\/stops\/oasa%3A60015/, { stop: { id: "oasa:60015", name: "Σύνταγμα", lat: 37.9755, lon: 23.7348 }, lines: [], arrivals: [] });
  await page.goto("/athens/");
  await openSearch(page);
  const requests: URL[] = [];
  page.on("request", r => { if (geocoder.test(r.url())) requests.push(new URL(r.url())); });
  await page.getByLabel("Αναζήτηση γραμμής, στάσης ή μέρους").fill("Πανεπιστημίου 30");
  const street = page.getByRole("button", { name: /Πανεπιστημίου.*Δεν επιβεβαιώθηκε ο αριθμός/ });
  await expect(street).toBeVisible();
  expect(requests.map(u => [u.searchParams.get("q"), u.searchParams.get("layer")])).toEqual([
    ["Πανεπιστημίου 30", "address"], ["Πανεπιστημίου", null],
  ]);
  await expect(page.getByRole("button", { name: /Διαδρομή προς Πανεπιστήμιο/ })).toHaveCount(0);
  expect(net.missing).toEqual([]);
});

test("numbered query: a street fallback needs a pin preview, not one-click routing", async ({ page, net }) => {
  await net.replay("athens-tachyon");
  net.answer(geocoder, { features: [tachyonAddress.features[1]] });
  await page.addInitScript(() => localStorage.setItem("places.v1.athens", JSON.stringify([
    { kind: "work", place: { label: "Διονυσίου Αρεοπαγίτου 98760", pts: [[37.98, 23.73]], kind: "street" } },
  ])));
  await page.goto("/athens/");
  await openSearch(page);
  await page.getByLabel("Αναζήτηση γραμμής, στάσης ή μέρους").fill("Διονυσιου Αρεοπαγιτου 9876");
  const street = page.getByRole("button", { name: /Διονυσίου Αρεοπαγίτου.*Δεν επιβεβαιώθηκε ο αριθμός/ });
  await expect(street).toBeVisible();
  await expect(page.getByRole("button", { name: /Διαδρομή προς Διονυσίου/ })).toHaveCount(0);
  await expect(page.getByText(/Αρεοπαγίτου 98760/)).toHaveCount(0);
  await street.click();
  await expect(page.getByRole("heading", { name: "Διονυσίου Αρεοπαγίτου", exact: true })).toBeVisible();
  await expect(page.getByText("Δεν επιβεβαιώθηκε ο αριθμός 9876")).toBeVisible();
  await expect(page.getByRole("button", { name: "Επιλογή σημείου στον χάρτη" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Διαδρομή προς εδώ" })).toHaveCount(0);
});

test("Cadastre declaration pre-positions the manual pin and never routes directly", async ({ page, net }) => {
  await net.replay("athens-address-pin");
  net.answer(geocoder, { type: "FeatureCollection", features: [] });
  net.answer(/layer=address/, { type: "FeatureCollection", features: [{
    type: "Feature",
    geometry: { type: "Point", coordinates: [23.72563, 37.96083] },
    properties: {
      name: "Φωτομάρα", osm_key: "highway", type: "street", city: "Αθήνα",
      declaration: { source: "cadastre", count: 2, candidates: [[37.961782, 23.726719], [37.961842, 23.726593]] },
    },
  }] });
  await page.goto("/athens/");
  await openSearch(page);
  const requests: URL[] = [];
  page.on("request", r => { if (geocoder.test(r.url())) requests.push(new URL(r.url())); });
  await page.getByLabel("Αναζήτηση γραμμής, στάσης ή μέρους").fill("Φωτομάρα 56, Αθήνα");
  const row = page.getByRole("button", { name: /Φωτομάρα.*Δεν επιβεβαιώθηκε ο αριθμός 56/ });
  await expect(row).toBeVisible();
  if (process.env.E2E_VIDEO === "1") await page.waitForTimeout(1200); // show the declaration warning before opening it
  expect(requests.map(u => [u.searchParams.get("q"), u.searchParams.get("layer")])).toEqual([
    ["Φωτομάρα 56, Αθήνα", "address"],
  ]);
  if (process.env.VITE_GEOCODE_URL) expect(requests[0].searchParams.get("hint")).toBe("1");
  await expect(page.getByRole("button", { name: /Διαδρομή προς/ })).toHaveCount(0);
  await row.click();
  await expect(page.getByRole("heading", { name: "Φωτομάρα" })).toBeVisible();
  await expect(page.getByText("Δεν επιβεβαιώθηκε ο αριθμός 56")).toBeVisible();
  await expect(page.getByText(/Κτηματολογίου/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Διαδρομή προς εδώ" })).toHaveCount(0);
  if (process.env.E2E_VIDEO === "1") await page.waitForTimeout(1200); // show the preview-only card
  await page.getByRole("button", { name: "Επιλογή σημείου στον χάρτη" }).click();
  const pin = page.locator(".address-pin");
  await expect(pin).toBeVisible();
  await expect(pin).toHaveAttribute("data-at", "37.961782,23.726719");
  if (process.env.E2E_VIDEO === "1") await page.waitForTimeout(1200); // show the pin pre-positioned at the declaration
  await page.getByRole("button", { name: "Επιβεβαίωση σημείου" }).click();
  await expect(page.getByRole("heading", { name: "Φωτομάρα 56, Αθήνα" })).toBeVisible();
  await expect(page.getByText(/Κτηματολογίου/)).toHaveCount(0);
  await expect(page.getByText("Δεν επιβεβαιώθηκε ο αριθμός 56")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Διαδρομή προς εδώ" })).toBeVisible();
  if (process.env.E2E_VIDEO === "1") await page.waitForTimeout(1200); // show the confirmed destination
  expect(net.missing.filter(u => !/\/vehicles\/tiles\//.test(u))).toEqual([]);
});

test("manual map pin confirms an unconfirmed number and completes a journey", async ({ page, net }) => {
  await net.replay("athens-address-pin");
  net.answer(geocoder, { type: "FeatureCollection", features: [{
    type: "Feature",
    geometry: { type: "Point", coordinates: [23.72989, 37.98367] },
    properties: { name: "Πανεπιστημίου", osm_key: "highway", type: "street", city: "Αθήνα" },
  }] });
  net.answer(/layer=address/, { type: "FeatureCollection", features: [] });
  net.answer(/\/v2\/stops\/oasa%3A60015/, { stop: { id: "oasa:60015", name: "Σύνταγμα", lat: 37.9755, lon: 23.7348 }, lines: [], arrivals: [] });
  await page.goto("/athens/");
  await openSearch(page);
  await page.getByLabel("Αναζήτηση γραμμής, στάσης ή μέρους").fill("Πανεπιστημίου 30");
  await page.getByRole("button", { name: /Πανεπιστημίου.*Δεν επιβεβαιώθηκε ο αριθμός 30/ }).click();
  await expect(page.getByText("Δεν επιβεβαιώθηκε ο αριθμός 30")).toBeVisible();
  await expect(page.getByRole("button", { name: "Διαδρομή προς εδώ" })).toHaveCount(0);
  await page.getByRole("button", { name: "Επιλογή σημείου στον χάρτη" }).click();
  const pin = page.locator(".address-pin");
  await expect(pin).toBeVisible();
  await expect(page.getByText("Επίλεξε το ακριβές σημείο στον χάρτη.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Διαδρομή προς εδώ" })).toHaveCount(0);
  await page.waitForTimeout(1000); // the map has settled on the street before the tap
  if (process.env.E2E_VIDEO === "1") await page.waitForTimeout(1000); // show the street before moving the pin
  const before = await pin.getAttribute("data-at");
  await page.mouse.click(170, 250);
  await expect.poll(() => pin.getAttribute("data-at")).not.toBe(before);
  const chosen = (await pin.getAttribute("data-at"))!;
  if (process.env.E2E_VIDEO === "1") await page.waitForTimeout(1000); // show the moved pin and confirm button
  await page.getByRole("button", { name: "Επιβεβαίωση σημείου" }).click();
  await expect(pin).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Πανεπιστημίου 30" })).toBeVisible();
  await expect(page.getByText("Δεν επιβεβαιώθηκε ο αριθμός 30")).toHaveCount(0);
  await expect(page.getByText("Επιλεγμένο σημείο")).toBeVisible();
  await page.getByRole("button", { name: "Διαδρομή προς εδώ" }).click();
  const destination = page.getByRole("combobox", { name: "Προς" });
  await expect(destination).toHaveValue("Πανεπιστημίου 30");
  const start = page.getByRole("combobox", { name: "Από" });
  const asked = page.waitForRequest(/\/v2\/plan\?/);
  await start.fill("Σύνταγμα");
  await start.press("Enter");
  const url = new URL((await asked).url());
  const [lat, lon] = chosen.split(",").map(Number);
  const snap = (x: number) => Number(((Math.floor(x / 0.0025) + 0.5) * 0.0025).toFixed(5));
  expect(url.searchParams.get("to")).toBe(`${snap(lat)},${snap(lon)}`);
  await expect(page.locator(".cards .card").first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Άλλες διαδρομές" })).toBeVisible();
  await page.waitForTimeout(500);
  expect(net.missing).toEqual([]);
});

test("manual address pin can be nudged by keyboard arrows and confirmed", async ({ page, net }) => {
  await net.replay("athens-address-pin");
  net.answer(geocoder, { type: "FeatureCollection", features: [{
    type: "Feature",
    geometry: { type: "Point", coordinates: [23.72989, 37.98367] },
    properties: { name: "Πανεπιστημίου", osm_key: "highway", type: "street", city: "Αθήνα" },
  }] });
  net.answer(/layer=address/, { type: "FeatureCollection", features: [] });
  await page.goto("/athens/");
  await openSearch(page);
  await page.getByLabel("Αναζήτηση γραμμής, στάσης ή μέρους").fill("Πανεπιστημίου 30");
  await page.getByRole("button", { name: /Πανεπιστημίου.*Δεν επιβεβαιώθηκε ο αριθμός 30/ }).click();
  await page.getByRole("button", { name: "Επιλογή σημείου στον χάρτη" }).click();
  const pin = page.locator(".address-pin");
  await expect(pin).toBeVisible();
  await expect(pin).toHaveAttribute("tabindex", "0");
  await expect(pin).toHaveAttribute("role", "application");
  await expect(pin).toHaveAttribute("aria-label", /βελάκια/);
  const before = (await pin.getAttribute("data-at"))!.split(",").map(Number);

  await pin.focus();
  await page.keyboard.press("Shift+ArrowUp");
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => pin.getAttribute("data-at")).not.toBe(before.join(","));
  const after = (await pin.getAttribute("data-at"))!.split(",").map(Number);
  expect(after[0]).toBeGreaterThan(before[0]);
  expect(after[1]).toBeGreaterThan(before[1]);

  await page.getByRole("button", { name: "Επιβεβαίωση σημείου" }).click();
  await expect(pin).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Πανεπιστημίου 30" })).toBeVisible();
  await expect(page.getByText("Επιλεγμένο σημείο")).toBeVisible();
});

test("the planner field refuses an unconfirmed number until a pin is chosen", async ({ page, net }) => {
  await net.replay("athens-address-pin");
  net.answer(geocoder, { type: "FeatureCollection", features: [{
    type: "Feature",
    geometry: { type: "Point", coordinates: [23.72989, 37.98367] },
    properties: { name: "Πανεπιστημίου", osm_key: "highway", type: "street", city: "Αθήνα" },
  }] });
  net.answer(/layer=address/, { type: "FeatureCollection", features: [] });
  net.answer(/\/v2\/stops\/oasa%3A60015/, { stop: { id: "oasa:60015", name: "Σύνταγμα", lat: 37.9755, lon: 23.7348 }, lines: [], arrivals: [] });
  await page.goto("/athens/");
  await page.getByRole("button", { name: "Διαδρομή: ποιες γραμμές με πάνε" }).click();
  const to = page.getByRole("combobox", { name: "Προς" });
  await to.fill("Πανεπιστημίου 30");
  await page.getByRole("option", { name: /Πανεπιστημίου/ }).click();
  await expect(page.getByText("Δεν επιβεβαιώθηκε ο αριθμός 30. Άνοιξε την αναζήτηση και επίλεξε σημείο στον χάρτη.")).toBeVisible();
  expect(net.missing).toEqual([]);
});

// A URL rule that matches the geocoder request for exactly one query string.
const qIs = (q: string) => new RegExp("[?&]" + new URLSearchParams({ q }).toString().replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "&");

test("curated Athens alias: 28ης Οκτωβρίου 44, Αθήνα retries Πατησίων 44 and routes directly", async ({ page, net }) => {
  await net.replay("athens-tachyon");
  const literal = qIs("28ης Οκτωβρίου 44, Αθήνα");
  const alias = qIs("Πατησίων 44, Αθήνα");
  net.answer(literal, { type: "FeatureCollection", features: [] });
  net.answer(alias, { type: "FeatureCollection", features: [{
    type: "Feature",
    geometry: { type: "Point", coordinates: [23.73296, 37.98901] },
    properties: { city: "Δημοτική Ενότητα Αθηνών", street: "Πατησίων", housenumber: "44", osm_key: "place", osm_value: "house", type: "house" },
  }] });
  await page.goto("/athens/");
  await openSearch(page);
  const requests: URL[] = [];
  page.on("request", r => { if (geocoder.test(r.url())) requests.push(new URL(r.url())); });
  await page.getByLabel("Αναζήτηση γραμμής, στάσης ή μέρους").fill("28ης Οκτωβρίου 44, Αθήνα");
  const address = page.getByRole("button", { name: /Πατησίων 44/ }).first();
  await expect(address).toBeVisible();
  expect(requests.map(u => [u.searchParams.get("q"), u.searchParams.get("layer")])).toEqual([
    ["28ης Οκτωβρίου 44, Αθήνα", "address"], ["Πατησίων 44, Αθήνα", "address"],
  ]);
  await expect(page.getByRole("button", { name: /Διαδρομή προς Πατησίων 44/ })).toBeVisible();
  await expect(page.getByText("Δεν επιβεβαιώθηκε ο αριθμός")).toHaveCount(0);
  await address.click();
  await expect(page.getByRole("button", { name: "Διαδρομή προς εδώ" })).toBeVisible();
  expect(net.missing).toEqual([]);
});

test("curated Athens alias without a municipality keeps literal and Πατησίων addresses as choices", async ({ page, net }) => {
  await net.replay("athens-tachyon");
  net.answer(qIs("28ης Οκτωβρίου 44"), { type: "FeatureCollection", features: [{
    type: "Feature",
    geometry: { type: "Point", coordinates: [23.75, 38.03] },
    properties: { city: "Νέα Ιωνία", street: "28ης Οκτωβρίου", housenumber: "44", osm_key: "place", osm_value: "house", type: "house" },
  }] });
  net.answer(qIs("Πατησίων 44"), { type: "FeatureCollection", features: [{
    type: "Feature",
    geometry: { type: "Point", coordinates: [23.73296, 37.98901] },
    properties: { city: "Αθήνα", street: "Πατησίων", housenumber: "44", osm_key: "place", osm_value: "house", type: "house" },
  }] });
  await page.goto("/athens/");
  await openSearch(page);
  const requests: URL[] = [];
  page.on("request", r => { if (geocoder.test(r.url())) requests.push(new URL(r.url())); });
  await page.getByLabel("Αναζήτηση γραμμής, στάσης ή μέρους").fill("28ης Οκτωβρίου 44");
  await expect(page.getByRole("button", { name: /28ης Οκτωβρίου 44.*Έλεγξε το σημείο/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Πατησίων 44.*Έλεγξε το σημείο/ })).toBeVisible();
  expect(requests.map(u => [u.searchParams.get("q"), u.searchParams.get("layer")])).toEqual([
    ["28ης Οκτωβρίου 44", "address"], ["Πατησίων 44", "address"],
  ]);
  await expect(page.getByRole("button", { name: /Διαδρομή προς/ })).toHaveCount(0);
  await page.getByRole("button", { name: /Πατησίων 44/ }).click();
  await expect(page.getByText(/Έλεγξε το σημείο/).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Διαδρομή προς εδώ" })).toHaveCount(0);
  expect(net.missing).toEqual([]);
});

test("/ opens search from the map, not while typing in a field", async ({ page, net }) => {
  await net.replay("athens-search");
  await page.goto("/athens/");
  await expect(page.locator(".find kbd")).toBeHidden();
  await page.keyboard.press("/");
  const input = page.getByLabel("Αναζήτηση γραμμής, στάσης ή μέρους");
  await expect(input).toBeVisible();
  await expect(input).toBeFocused();
  await input.fill("040");
  await input.press("/");
  await expect(input).toHaveValue("040/");
  expect(net.missing).toEqual([]);
});

test("searching a city suggests switching to it and brings search back in the new city", async ({ page, net }) => {
  await net.replay("athens-search");
  await page.goto("/athens/");
  await openSearch(page);
  const input = page.getByLabel("Αναζήτηση γραμμής, στάσης ή μέρους");
  await input.fill("Πάτρα");
  const hit = page.getByRole("button", { name: /Πόλη · πάτα για αλλαγή πόλης.*Πάτρα/ });
  await expect(hit).toBeVisible();
  await expect(hit).toContainText("Πόλη · πάτα για αλλαγή πόλης");
  await net.replay("patras-line");
  net.answer(/staseis-rt\.haroldpoi\.dev\/pat\/v2\/lines/, { lines: [] });
  net.answer(/staseis-rt\.haroldpoi\.dev\/pat\/v2\/stops/, { stops: [] });
  await hit.click();
  await expect(page).toHaveURL(/\/patras\/$/);
  const reopened = page.getByLabel("Αναζήτηση γραμμής, στάσης ή μέρους");
  await expect(reopened).toBeVisible();
  await expect(reopened).toBeFocused();
  await expect(reopened).toHaveValue("");
  expect(net.missing.filter(u => !/fonts|sprites|vehicles\/tiles/.test(u))).toEqual([]);
});

const shot = (page: Page, name: string) =>
  process.env.SHOT_DIR ? page.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png` }) : Promise.resolve();

// A result count is announced by screen readers but must not show on screen.
const expectStatusHidden = async (status: Locator) => {
  await expect(status).toHaveClass(/\bsr\b/);
  const box = await status.boundingBox();
  expect(box?.width ?? 0).toBeLessThanOrEqual(1);
  expect(box?.height ?? 0).toBeLessThanOrEqual(1);
};

test("garbage input finds nothing and says so once", async ({ page, net }) => {
  await net.replay("athens-search");
  if (process.env.SHOT_DIR) await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/athens/");
  await openSearch(page);
  const dialog = page.getByRole("dialog", { name: "Αναζήτηση" });
  const input = dialog.getByLabel("Αναζήτηση γραμμής, στάσης ή μέρους");
  const status = dialog.getByRole("status");
  const shots: Record<string, string> = { zzzz: "1-zzzz", foo: "2-foo" };
  for (const q of ["zzzz", "foo", "xyz", "qwerty"]) {
    await input.fill(q);
    await expect(status).toHaveText(`Τίποτα για «${q}».`);
    await expect(status).toBeVisible();
    await expect(dialog.getByText(/Τίποτα για/)).toHaveCount(1);
    await expect(dialog.locator("button.pick")).toHaveCount(0);
    if (shots[q]) await shot(page, shots[q]);
  }
});

test("a typo still finds the stop", async ({ page, net }) => {
  await net.replay("athens-search");
  if (process.env.SHOT_DIR) await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/athens/");
  await openSearch(page);
  const dialog = page.getByRole("dialog", { name: "Αναζήτηση" });
  await dialog.getByLabel("Αναζήτηση γραμμής, στάσης ή μέρους").fill("syntgma");
  const status = dialog.getByRole("status");
  await expect(status).toHaveText(/αποτελέσματα/);
  await expectStatusHidden(status);
  await expect(dialog.locator("button.pick").first()).toContainText("Σύνταγμα");
  await expect(dialog.getByText(/Τίποτα για/)).toHaveCount(0);
  await shot(page, "3-syntgma");
});

test("a city hit is not a no-result", async ({ page, net }) => {
  await net.replay("athens-search");
  if (process.env.SHOT_DIR) await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/athens/");
  await openSearch(page);
  const dialog = page.getByRole("dialog", { name: "Αναζήτηση" });
  await dialog.getByLabel("Αναζήτηση γραμμής, στάσης ή μέρους").fill("Πάτρα");
  const status = dialog.getByRole("status");
  await expect(status).toHaveText("1 αποτέλεσμα");
  await expectStatusHidden(status);
  await expect(dialog.getByRole("button", { name: /Πόλη · πάτα για αλλαγή πόλης.*Πάτρα/ })).toBeVisible();
  await expect(dialog.getByText(/Τίποτα για/)).toHaveCount(0);
  await shot(page, "4-patra");
});

test("a failed list shows one error", async ({ page, net }) => {
  await net.replay("athens-search");
  net.answer(/\/v2\/stops$/, { error: "x" }, 503);
  await page.goto("/athens/");
  await openSearch(page);
  const dialog = page.getByRole("dialog", { name: "Αναζήτηση" });
  await dialog.getByLabel("Αναζήτηση γραμμής, στάσης ή μέρους").fill("qwerty");
  await expect(dialog.getByRole("alert")).toContainText("Δεν φόρτωσε η λίστα.");
  await expect(dialog.getByText(/Δεν φόρτωσε/)).toHaveCount(1);
  await expect(dialog.getByText(/Τίποτα για/)).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Δοκίμασε ξανά" })).toBeVisible();
});

test("a long list does not scroll the dialog", async ({ page, net }) => {
  await net.replay("athens-search");
  await page.goto("/athens/");
  await openSearch(page);
  const dialog = page.getByRole("dialog", { name: "Αναζήτηση" });
  await dialog.getByRole("button", { name: "Στάσεις" }).click();
  await dialog.getByLabel("Αναζήτηση γραμμής, στάσης ή μέρους").fill("ag");
  const status = dialog.getByRole("status");
  await expect(status).toHaveText(/αποτελέσματα|αποτέλεσμα/);
  await expectStatusHidden(status);
  await expect(dialog.locator("button.pick").first()).toBeVisible();
  const dims = await dialog.evaluate(el => ({ sh: el.scrollHeight, ch: el.clientHeight }));
  expect(dims.sh).toBe(dims.ch);
});
