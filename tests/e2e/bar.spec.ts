// The phone's floating bar (BottomBar.svelte) and the map tools' capsule, as on the app: «Κοντά σου» and «Αγαπημένα»
// at the map's foot, each opening its sheet above the bar; a card takes the bar's place.
import { expect, test } from "./net";

test("the bar opens and folds «Κοντά σου» and «Αγαπημένα», above it, never under", async ({ page, net }) => {
  await net.replay("athens-line");
  await page.goto("/athens/");
  const bar = page.getByRole("navigation", { name: "Κύρια" });
  const near = bar.getByRole("button", { name: "Κοντά σου" }), favs = bar.getByRole("button", { name: "Αγαπημένα" });
  await expect(bar).toBeVisible();
  // Only two tabs: the city switch is not a third button here (desktop: a panel icon; phone: Settings).
  await expect(bar.getByRole("button")).toHaveCount(2);
  await expect(bar.getByRole("button", { name: /Αλλαγή πόλης/ })).toHaveCount(0);
  await expect(page.locator(".find kbd")).toBeHidden();

  const sheet = page.locator(".card.bar");
  // Without a location it opens with the page (its city picker): a first tap folds it to the bare map.
  await expect(near).toHaveAttribute("aria-pressed", "true");
  await near.click();
  await expect(sheet).toHaveCount(0);
  await near.click();
  await expect(near).toHaveAttribute("aria-pressed", "true");
  await expect(sheet.getByRole("heading", { name: "Κοντά σου" })).toBeVisible();
  const [s, b] = [await sheet.boundingBox(), await bar.boundingBox()];
  expect(s!.y + s!.height).toBeLessThanOrEqual(b!.y);   // the sheet stands above the bar

  // Long (every city) it rests half open and reaches the screen's foot: the bar stays on top of it, tappable.
  await page.getByRole("button", { name: "Ρυθμίσεις", exact: true }).click();
  await page.getByRole("button", { name: /^Πόλη/ }).click();
  await expect(sheet.getByRole("heading", { name: "Αλλαγή πόλης" })).toBeVisible();
  await sheet.getByRole("button", { name: /Όλες οι πόλεις/ }).click();
  await page.waitForTimeout(600);   // the sheet's spring
  const hit = await page.evaluate(() => { const r = document.querySelector("nav.bar")!.getBoundingClientRect();
    return document.elementFromPoint(r.x + r.width / 4, r.y + r.height / 2)?.closest("nav.bar") != null; });
  expect(hit).toBe(true);
  await near.click();   // return from the city picker
  await near.click();   // tapped again: the bare map
  await expect(sheet).toHaveCount(0);
  await expect(near).toHaveAttribute("aria-pressed", "false");

  await favs.click();
  await expect(favs).toHaveAttribute("aria-pressed", "true");
  await expect(sheet.getByRole("heading", { name: "Αγαπημένα" })).toBeVisible();
});

test("a card takes the bar's place; the map tools are one capsule under the locate button", async ({ page, net }) => {
  await net.replay("athens-line");
  await page.goto("/athens/line/oasa-040");
  await expect(page.getByText("Σκαλάκια")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Κύρια" })).toHaveCount(0);
  await expect(page.getByRole("toolbar", { name: "Εργαλεία χάρτη" })).toBeHidden();
  await page.getByRole("button", { name: "Κλείσιμο" }).first().click();
  await expect(page.getByRole("navigation", { name: "Κύρια" })).toBeVisible();
  const loc = await page.locator(".maplibregl-ctrl-group:has(.locate)").boundingBox();
  const rail = await page.getByRole("toolbar", { name: "Εργαλεία χάρτη" }).boundingBox();
  expect(Math.abs(rail!.y - (loc!.y + loc!.height))).toBeLessThanOrEqual(1);   // no gap: one capsule
  expect(Math.abs(rail!.x - loc!.x)).toBeLessThanOrEqual(1);
});

test("city switch from Settings without location", async ({ page, net }) => {
  await net.replay("athens-search");
  await page.goto("/athens/");
  await expect(page.getByLabel("Βρες πόλη")).toHaveCount(0);
  await page.getByRole("button", { name: "Ρυθμίσεις", exact: true }).click();
  await expect(page.getByRole("button", { name: /^Πόλη/ })).toContainText("Αθήνα");
  await page.getByRole("button", { name: /^Πόλη/ }).click();
  await expect(page.getByRole("heading", { name: "Αλλαγή πόλης" })).toBeVisible();
  await page.getByLabel("Βρες πόλη").fill("SKG");
  await expect(page.getByRole("button", { name: /Θεσσαλονίκη/ })).toBeVisible();
  if (process.env.E2E_VIDEO) await page.waitForTimeout(900);
  await page.getByLabel("Βρες πόλη").fill("Πάτρας");
  if (process.env.E2E_VIDEO) await page.waitForTimeout(900);
  await net.replay("patras-line");
  await page.getByRole("button", { name: /^Πάτρα/ }).click();
  await expect(page).toHaveURL(/\/patras\/$/);
  await page.getByRole("button", { name: "Κοντά σου" }).click();
  await expect(page.getByLabel("Αναζήτηση περιοχής")).toBeVisible();
  await expect(page.getByLabel("Βρες πόλη")).toHaveCount(0);
  await page.getByRole("button", { name: "Ρυθμίσεις", exact: true }).click();
  await expect(page.getByRole("button", { name: /^Πόλη/ })).toContainText("Πάτρα");
});

test("an alias keeps the line, direction, extra parameters and fragment", async ({ page, net }) => {
  await net.replay("athens-line");
  await page.goto("/ATH/line/oasa-040?dir=1&from=x&from=y#here");
  await expect(page).toHaveURL(/\/athens\/line\/oasa-040\?dir=1&from=x&from=y#here$/);
  await expect(page.getByText("Σκαλάκια")).toBeVisible();
});
