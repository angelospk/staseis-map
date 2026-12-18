// The search box, on recorded answers (tests/e2e/net.ts).
import type { Page } from "@playwright/test";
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
  await page.getByText("ΠΕΙΡΑΙΑΣ - ΣΥΝΤΑΓΜΑ").first().click();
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
  await page.getByRole("button", { name: /Πλατεία Κολωνακίου/ }).first().click();
  // The place opens on the map with a pin, nearby stops, and the primary «Διαδρομή προς εδώ» button.
  await expect(page.locator(".stop-pin")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Πλατεία Κολωνακίου" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Διαδρομή προς εδώ" })).toBeVisible();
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
  await expect(page.getByText(/Δεν επιβεβαιώθηκε ο αριθμός/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Διαδρομή προς εδώ" })).toBeVisible();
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
  // The city change is visible in search too, not only in Settings.
  await expect(page.getByRole("button", { name: /Πόλη: Αθήνα/ })).toBeVisible();
  await input.fill("Πάτρα");
  const hit = page.getByRole("button", { name: "Αλλαγή πόλης: Πάτρα" });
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
  await expect(page.getByRole("button", { name: /Πόλη: Πάτρα/ })).toBeVisible();
  expect(net.missing.filter(u => !/fonts|sprites|vehicles\/tiles/.test(u))).toEqual([]);
});
