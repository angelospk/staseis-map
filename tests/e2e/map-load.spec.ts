import { expect, test } from "./net";

const cityTile = /\/v1\/vehicles\/tiles\//;

test("map loading notice appears while first data loads and hides when it arrives", async ({ page, net }) => {
  await net.replay("athens-line");
  const release = net.hold(cityTile);
  await page.goto("/athens/");
  const loading = page.getByText("Φορτώνουμε τα οχήματα…");
  const failed = page.getByText("Δεν φορτώθηκαν τα οχήματα ·");
  await page.clock.runFor(450);
  await expect(loading).toBeVisible();
  await expect(page.locator(".load")).toHaveText("Φορτώνουμε τα οχήματα…");
  await expect(page.locator(".map canvas")).toBeVisible();
  const box = (await page.locator(".load").boundingBox())!;
  expect(box.height).toBeLessThan(60);
  if (process.env.E2E_VIDEO) await page.waitForTimeout(900);
  release();
  await expect(loading).toHaveCount(0);
  await expect(failed).toHaveCount(0);
  // Later polls do not bring the first-load notice back.
  await page.clock.runFor(60_000);
  await expect(loading).toHaveCount(0);
  await expect(failed).toHaveCount(0);
});

test("map loading notice shows the failure and «Ξανά» retries immediately", async ({ page, net }) => {
  await net.replay("athens-line");
  net.fail(cityTile);
  await page.goto("/athens/");
  const loading = page.getByText("Φορτώνουμε τα οχήματα…");
  const failed = page.getByText("Δεν φορτώθηκαν τα οχήματα ·");
  await page.clock.runFor(450);
  await expect(failed).toBeVisible();
  await expect(loading).toHaveCount(0);
  await expect(page.locator(".load")).toHaveText("Δεν φορτώθηκαν τα οχήματα · Ξανά");
  await expect(page.getByRole("button", { name: "Ξανά" })).toBeVisible();
  // Existing connection/error notice is untouched: status is online in this recording.
  await expect(page.getByText("Δεν υπάρχει σύνδεση με τον διακομιστή δεδομένων")).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Κύρια" })).toBeVisible();
  if (process.env.E2E_VIDEO) await page.waitForTimeout(900);
  const releaseOk = net.hold(cityTile);
  await page.getByRole("button", { name: "Ξανά" }).click();
  await expect(loading).toBeVisible();
  await expect(failed).toHaveCount(0);
  releaseOk();
  await expect(loading).toHaveCount(0, { timeout: 2000 });
});

test("map loading notice has no decorative elements or animation", async ({ page, net }) => {
  await net.replay("athens-line");
  const release = net.hold(cityTile);
  await page.goto("/athens/");
  await page.clock.runFor(450);
  const load = page.locator(".load");
  await expect(load).toBeVisible();
  const deco = await load.evaluate(el => ({
    children: el.querySelectorAll("svg, img, .flake, .dots, .progress, .bus, .spinner").length,
    animation: getComputedStyle(el).animationName,
    transition: getComputedStyle(el).transitionDuration,
  }));
  expect(deco).toEqual({ children: 0, animation: "none", transition: "0s" });
  release();
  await expect(load).toHaveCount(0);
});

test("map loading notice appears when the city layer is enabled from favourites-only start", async ({ page, net }) => {
  await page.addInitScript(() => localStorage.setItem("fav.v2", JSON.stringify({
    stops: [], lines: [{ id: "oasa:040", label: "040" }],
  })));
  await net.replay("athens-line");
  const release = net.hold(cityTile);
  await page.goto("/athens/");
  const load = page.locator(".load");
  await page.clock.runFor(500);
  await expect(load).toHaveCount(0);   // favourites only: the city layer is off, not a completed load
  await page.getByRole("button", { name: "Όλα", exact: true }).click();
  await page.clock.runFor(450);
  await expect(page.getByText("Φορτώνουμε τα οχήματα…")).toBeVisible();
  await expect(load).toHaveText("Φορτώνουμε τα οχήματα…");
  release();
  await expect(load).toHaveCount(0);
});
