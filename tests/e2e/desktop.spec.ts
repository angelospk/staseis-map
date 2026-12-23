import { expect, test } from "./net";

test.use({
  viewport: { width: 1200, height: 780 }, isMobile: false, deviceScaleFactor: 1, hasTouch: false,
  video: process.env.E2E_VIDEO ? { mode: "on", size: { width: 1200, height: 780 } } : "off",
});

test("desktop bar and map pin", async ({ page, net }) => {
  await net.replay("athens-search");
  net.answer(/\/v2\/stops\//, { stop: {}, arrivals: [] });
  await page.goto("/athens/");
  const bar = page.locator("nav.bar");
  await expect(bar).toBeVisible();
  await expect(bar.getByRole("button")).toHaveCount(2);
  await expect(bar.getByRole("button", { name: /Αλλαγή πόλης/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Αλλαγή πόλης, Αθήνα" })).toHaveCount(0);
  const sheet = (await page.locator(".card.bar").boundingBox())!;
  expect((await bar.boundingBox())!.x).toBeGreaterThan(sheet.x + sheet.width);
  await page.waitForTimeout(1200);
  await page.mouse.click(770, 520);
  await expect(page.getByRole("heading", { name: "Κοντά στην πινέζα" })).toBeVisible();
  await expect(page.locator(".stop-pin")).toBeVisible();
  await expect(page.locator("section.stop").first()).toContainText("Καμία άφιξη τώρα.");
  if (process.env.E2E_VIDEO) await page.waitForTimeout(1600);
  await bar.getByText("Αγαπημένα").click();
  await expect(page.locator(".stop-pin")).toHaveCount(0);
  await expect(bar.getByText("Αγαπημένα").locator("..")).toHaveAttribute("aria-pressed", "true");
});

test("desktop settings opens the city picker; / opens search and the hint shows", async ({ page, net }) => {
  await net.replay("athens-search");
  net.answer(/\/v2\/municipal/, { lines: [] });
  await page.goto("/athens/");
  await expect(page.locator(".find kbd")).toBeVisible();
  await page.getByRole("button", { name: "Ρυθμίσεις", exact: true }).click();
  await page.getByRole("button", { name: /Πόλη/ }).click();
  await expect(page.getByRole("heading", { name: "Αλλαγή πόλης" })).toBeVisible();
  await page.getByLabel("Βρες πόλη").fill("SKG");
  await expect(page.getByRole("button", { name: /Θεσσαλονίκη/ })).toBeVisible();
  await page.getByRole("button", { name: "Κοντά σου" }).click();
  await expect(page.getByRole("heading", { name: "Κοντά σου" })).toBeVisible();
  await page.keyboard.press("/");
  await expect(page.getByRole("dialog", { name: "Αναζήτηση" })).toBeVisible();
  await expect(page.getByLabel("Αναζήτηση γραμμής, στάσης ή μέρους")).toBeFocused();
  expect(net.missing.filter(u => !/\/sprites\//.test(u))).toEqual([]);
});
