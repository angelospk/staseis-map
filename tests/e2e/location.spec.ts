import type { Page } from "@playwright/test";
import { expect, geocoder, test } from "./net";

async function locationStub(page: Page, permission: PermissionState | "unknown", delayed = false) {
  await page.addInitScript(({ permission, delayed }) => {
    let calls = 0;
    let pending: (() => void) | undefined;
    Object.defineProperty(window, "locationTest", {
      value: { calls: () => calls, deliver: () => pending?.() },
    });
    localStorage.setItem("geoLast", '"granted"'); // A prior grant can be stale.
    if (permission === "unknown") {
      Object.defineProperty(navigator, "permissions", { value: undefined });
    } else {
      navigator.permissions.query = async () => ({ state: permission }) as PermissionStatus;
    }
    navigator.geolocation.getCurrentPosition = ok => {
      calls++;
      pending = () => ok({
        coords: { latitude: 37.9755, longitude: 23.7356, accuracy: 10, heading: null, speed: null },
        timestamp: Date.now(),
      } as GeolocationPosition);
      if (!delayed) pending();
    };
  }, { permission, delayed });
}

declare global {
  interface Window { locationTest: { calls: () => number; deliver: () => void } }
}
const requests = (page: Page) => page.evaluate(() => window.locationTest.calls());
const locate = (page: Page) => page.locator("button.locate");

for (const state of ["denied", "prompt", "unknown"] as const) {
  test(`opening with ${state} location never requests a fix`, async ({ page, net }) => {
    await net.replay("athens-search");
    await locationStub(page, state);
    await page.goto("/athens/");
    await expect(locate(page)).toBeVisible();
    if (state !== "denied") await expect(page.getByRole("button", { name: "Χρήση της θέσης μου" })).toBeVisible();
    expect(await requests(page)).toBe(0);
    await expect(page.locator(".me")).toHaveCount(0);
    if (state === "prompt") {
      await page.getByRole("button", { name: "Χρήση της θέσης μου" }).click();
      await expect(page.locator(".me")).toBeAttached();
    }
  });
}

test("a live location grant shows the dot and nearby stops on reload", async ({ page, net }) => {
  await net.replay("athens-search");
  await locationStub(page, "granted");
  await page.goto("/athens/");
  await expect(page.locator(".me")).toBeAttached();
  await page.reload();
  await expect(page.locator(".me")).toBeAttached();
  await expect(page.getByText("Κοντά σου", { exact: true }).first()).toBeVisible();
});

test("a pending location fix respects a pan and an explicit line link", async ({ page, net }) => {
  await net.replay("athens-line");
  await locationStub(page, "granted", true);
  await page.goto("/athens/");
  await expect.poll(() => requests(page)).toBeGreaterThan(0);
  const map = page.locator(".maplibregl-canvas");
  const rect = (await map.boundingBox())!;
  const x = rect.x + rect.width * 0.4, y = rect.y + rect.height * 0.25;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 85, y + 20, { steps: 8 });
  await page.mouse.up();
  await page.getByRole("button", { name: "Ρυθμίσεις", exact: true }).click();
  await page.clock.runFor(1500);
  const marker = page.locator(".me").locator("..");
  await page.evaluate(() => window.locationTest.deliver());
  await expect(marker).toBeAttached();
  await expect(locate(page)).toHaveAttribute("data-state", "on");
  // Automatic centering would animate the marker's geographic anchor across the screen.
  const transform = await marker.evaluate(e => (e as HTMLElement).style.transform);
  await page.clock.runFor(1600);
  expect(await marker.evaluate(e => (e as HTMLElement).style.transform)).toBe(transform);
  await page.goto("/athens/line/oasa-040");
  await expect(page.getByText("Πειραιάς - Σύνταγμα")).toBeVisible();
  expect(await requests(page)).toBeGreaterThan(0);
  await page.evaluate(() => window.locationTest.deliver());
  await expect(page).toHaveURL(/\/athens\/line\/oasa-040/);
  await expect(page.getByText("Πειραιάς - Σύνταγμα")).toBeVisible();
});

test("returning from a pin while GPS is pending keeps the request alive", async ({ page, net }) => {
  await net.replay("athens-search");
  await locationStub(page, "granted", true);
  await page.goto("/athens/");
  await expect.poll(() => requests(page)).toBeGreaterThan(0);
  net.answer(geocoder, { type: "FeatureCollection", features: [{
    type: "Feature", geometry: { type: "Point", coordinates: [23.74753, 37.98832] },
    properties: { name: "Ιπποκράτους", city: "Αθήνα", osm_key: "highway", osm_value: "residential" },
  }] });
  await page.getByLabel("Αναζήτηση περιοχής").fill("Ιπποκράτους");
  await page.getByRole("button", { name: /Ιπποκράτους/ }).first().click();
  await expect(page.getByRole("heading", { name: "Κοντά στην πινέζα" })).toBeVisible();
  await page.getByRole("button", { name: "Η θέση μου", exact: true }).click();
  await page.evaluate(() => window.locationTest.deliver());
  await expect(page.locator(".me")).toBeAttached();
  await expect(page.getByRole("heading", { name: "Κοντά σου" })).toBeVisible();
});
