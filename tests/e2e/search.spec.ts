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
