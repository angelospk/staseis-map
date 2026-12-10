// The search box, on recorded answers (tests/e2e/net.ts).
import type { Page } from "@playwright/test";
import { expect, test } from "./net";

// The pill at the top of the map opens the search modal.
const openSearch = (page: Page) => page.getByRole("button", { name: /Στάση, γραμμή ή μέρος/ }).click();

// Places come from the geocoder after a pause in typing, so a recording may or may not hold them: no places here.
test.beforeEach(({ net }) => net.answer(/photon\.komoot\.io\/api/, { type: "FeatureCollection", features: [] }));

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
  net.answer(/photon\.komoot\.io\/api/, {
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
