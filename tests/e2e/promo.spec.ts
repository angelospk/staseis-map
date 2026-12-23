// «Υπάρχει και εφαρμογή» (AppPromo.svelte): once per browser, over the bare map, with this phone's store.
import { expect, test } from "./net";

// A first visit: the fixture marks it seen on the tab's first load (net.ts), so forget that and load again.
async function firstVisit(page: import("@playwright/test").Page, url: string) {
  await page.goto(url);
  await page.evaluate(() => localStorage.removeItem("appPromoSeen"));
  await page.reload();
}

test("a first visit is told about the app once, after engagement and delay, with Google Play on an Android phone", async ({ page, net }) => {
  await net.replay("athens-line");
  await firstVisit(page, "/athens/");
  const dialog = page.getByRole("dialog", { name: "Υπάρχει και εφαρμογή" });
  await page.clock.fastForward(5000);
  await expect(dialog).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.clock.fastForward(60_000);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("link", { name: /Google Play/ })).toHaveAttribute("href", /play\.google\.com\/store\/apps\/details\?id=gr\.staseis\.app/);
  await expect(dialog.getByRole("link", { name: /App Store/ })).toHaveCount(0);   // a Pixel: only its own store
  await dialog.getByRole("button", { name: "Όχι τώρα" }).click();
  await expect(dialog).toHaveCount(0);
  // The next visit: not again.
  await page.reload();
  await page.keyboard.press("Escape");
  await page.clock.fastForward(65_000);
  await expect(dialog).toHaveCount(0);
});

test("it waits for the bare map: never over an open card", async ({ page, net }) => {
  await net.replay("athens-line");
  await firstVisit(page, "/athens/line/oasa-040");
  await expect(page.getByText("Σκαλάκια")).toBeVisible();
  await page.clock.fastForward(65_000);
  const dialog = page.getByRole("dialog", { name: "Υπάρχει και εφαρμογή" });
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button", { name: "Κλείσιμο" }).first().click();
  await expect(dialog).toBeVisible();
});
