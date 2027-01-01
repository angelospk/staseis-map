// «Στάσεις και οχήματα στην περιοχή»: a keyboard and screen-reader way into the stops and live vehicles
// of the map view, with GPS denied, and the list works even without WebGL. Screenshots only with SHOT_DIR.
import type { Locator, Page } from "@playwright/test";
import { expect, geocoder, test } from "./net";

const SHOT_DIR = process.env.SHOT_DIR;
async function shot(page: Page, name: string) {
  if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/${name}.png` });
}

async function denyGps(page: Page) {
  await page.addInitScript(() => {
    navigator.permissions.query = async () => ({ state: "denied" }) as PermissionStatus;
    navigator.geolocation.getCurrentPosition = (_ok, err) => { err?.({ code: 1 } as GeolocationPositionError); };
  });
}

async function text200(page: Page) {
  await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      const s = document.createElement("style");
      s.id = "text-200";
      s.textContent = ":root{font-size:200%!important}";
      document.head.append(s);
    });
  });
}

async function fits(page: Page) {
  const failures = await page.evaluate(() => {
    const root = document.querySelector("main.app-main") ?? document.documentElement;
    const doc = document.documentElement;
    const out: string[] = [];
    if (doc.scrollWidth > doc.clientWidth) out.push(`document: scrollWidth ${doc.scrollWidth} > clientWidth ${doc.clientWidth}`);
    const skip = (el: Element) => !!el.closest(".maplibregl-map, .sr, .sr-only, .area-skip, svg");
    const visible = (el: Element) => {
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const name = (el: Element) => {
      const cls = typeof el.className === "string" && el.className.trim() ? "." + el.className.trim().split(/\s+/).join(".") : "";
      return `${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}${cls}`;
    };
    for (const el of root.querySelectorAll("*")) {
      if (skip(el) || !visible(el)) continue;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      const what = `${name(el)} [${Math.round(r.left)},${Math.round(r.right)}]`;
      if (r.left < -1 || r.right > 321) out.push(`${what}: out of the screen (left ${r.left.toFixed(1)}, right ${r.right.toFixed(1)})`);
      if (cs.overflowX !== "visible" && !(el instanceof HTMLInputElement) && el.scrollWidth > el.clientWidth + 1) {
        out.push(`${what}: clipped (scrollWidth ${el.scrollWidth} > clientWidth ${el.clientWidth})`);
      }
    }
    return out;
  });
  expect(failures, `elements that do not fit 320 px:\n${failures.join("\n")}`).toEqual([]);
}

const stopsList = (page: Page) => page.locator('ul[aria-labelledby="area-stops"] > li > button');
const vehiclesList = (page: Page) => page.locator('ul[aria-labelledby="area-vehicles"] > li > button');
const heading = (page: Page) => page.getByRole("heading", { level: 2, name: "Στάσεις και οχήματα στην περιοχή" });

async function openArea(page: Page) {
  await expect(page.locator("button.locate")).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(page.locator(".area-skip")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(heading(page)).toBeFocused();
  await expect(stopsList(page).first()).toBeVisible();
}

async function focusFirstStop(page: Page) {
  // From the h2, one Tab reaches the sheet's close, the next the first stop row: three Tab stops from the page.
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  const first = stopsList(page).first();
  await expect(first).toBeFocused();
  return first;
}

test.beforeEach(async ({ page, net }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  net.answer(geocoder, { type: "FeatureCollection", features: [] });
  net.answer(/\/v2\/municipal/, { lines: [] });
});

test("1. Tab once, Enter: the area list opens with both lists, three Tab stops to the first stop", async ({ page, net }) => {
  await net.replay("athens-search");
  await denyGps(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const tile = page.waitForResponse(r => /\/v1\/vehicles\/tiles\/9\/289\/197/.test(r.url()) && r.status() === 200);
  await page.goto("/athens/");
  await expect(page.locator("button.locate")).toBeVisible();
  await tile;
  await page.keyboard.press("Tab");
  const skip = page.locator(".area-skip");
  await expect(skip).toBeFocused();
  await expect(skip).toBeVisible();
  const skipBox = (await skip.boundingBox())!;
  expect(skipBox.width).toBeGreaterThanOrEqual(44);
  expect(skipBox.height).toBeGreaterThanOrEqual(44);
  await shot(page, "8-skip-390");
  await page.keyboard.press("Enter");
  await expect(heading(page)).toBeFocused();
  const area = page.getByRole("region", { name: "Στάσεις και οχήματα στην περιοχή" });
  await expect(area).toBeVisible();
  await expect.poll(() => stopsList(page).count()).toBeGreaterThanOrEqual(1);
  await expect.poll(() => vehiclesList(page).count()).toBeGreaterThanOrEqual(1);
  const stopCount = await stopsList(page).count(), vehicleCount = await vehiclesList(page).count();
  expect(stopCount).toBeLessThanOrEqual(8);
  expect(vehicleCount).toBeLessThanOrEqual(8);
  const first = await focusFirstStop(page);
  await expect(first).toBeFocused();
  await shot(page, "9-area-390");
});

test("2. a stop row opens its «Στάση …» card focused; Escape returns to the same row, then to the skip button", async ({ page, net }) => {
  await net.replay("athens-search");
  await denyGps(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/athens/");
  await openArea(page);
  const first = await focusFirstStop(page);
  const key = await first.getAttribute("data-key");
  await page.keyboard.press("Enter");
  const region = page.getByRole("region", { name: /^Στάση / });
  await expect(region).toBeVisible();
  await expect(region).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator(`[data-key="${key}"]`)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator('ul[aria-labelledby="area-stops"]')).toHaveCount(0);
  await expect(page.locator(".area-skip")).toBeFocused();
});

test("3. a bus row opens its card focused, with the same line and id as the row key", async ({ page, net }) => {
  await net.replay("athens-search");
  await denyGps(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/athens/");
  await openArea(page);
  // Suburban trains can load before the bus tile and keep the first row.
  const row = page.locator('ul[aria-labelledby="area-vehicles"] > li > button[data-key^="v:"]').first();
  await expect(row).toBeVisible({ timeout: 10_000 });
  const key = (await row.getAttribute("data-key"))!;
  expect(key).toMatch(/^v:[^/]+\/.+$/);
  const [line, id] = key.slice(2).split("/");
  await row.scrollIntoViewIfNeeded();
  await row.focus();
  await page.keyboard.press("Enter");
  const card = page.locator("section.card");
  await expect(card).toBeVisible();
  await expect(card).toBeFocused();
  await expect(card).toContainText(line);
  await expect(page).toHaveURL(/vehicle=/);
  const url = new URL(page.url());
  const native = (x: string | null) => (x ?? "").slice((x ?? "").indexOf(":") + 1);
  expect(native(url.searchParams.get("line"))).toBe(line);
  expect(native(url.searchParams.get("vehicle"))).toBe(id);
});

test("4. panning the map with the keyboard changes the first stop row", async ({ page, net }) => {
  await net.replay("athens-search");
  await denyGps(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const tile = page.waitForResponse(r => /\/v1\/vehicles\/tiles\/9\/289\/197/.test(r.url()) && r.status() === 200);
  await page.goto("/athens/");
  await expect(page.locator("button.locate")).toBeVisible();
  await tile;
  await openArea(page);
  const first = stopsList(page).first();
  const before = await first.getAttribute("data-key");
  const canvas = page.locator(".maplibregl-canvas");
  await canvas.focus();
  await expect(canvas).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect.poll(async () => stopsList(page).first().getAttribute("data-key"), { timeout: 15_000 }).not.toBe(before);
});

test("5. «Κοντά σου» shows the row that opens the list, and «Κοντά σου» again closes it", async ({ page, net }) => {
  await net.replay("athens-search");
  await denyGps(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/athens/");
  const near = page.getByRole("navigation", { name: "Κύρια" }).getByRole("button", { name: "Κοντά σου" });
  await expect(page.locator("button.locate")).toBeVisible();
  await near.click();
  await expect(page.getByRole("heading", { name: "Κοντά σου" })).toBeVisible();
  const row = page.locator("section.card").getByRole("button", { name: "Στάσεις και οχήματα στην περιοχή", exact: true });
  await expect(row).toBeVisible();
  await row.click();
  await expect(heading(page)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Κοντά σου" })).toHaveCount(0);
  await near.click();
  await expect(heading(page)).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Κοντά σου" })).toBeVisible();
});

test("6. without WebGL the list still lists 8 stops and the 1 bus of the answered tile", async ({ page, net }) => {
  await net.replay("athens-search");
  await denyGps(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
  await page.addInitScript(() => {
    // The same no-WebGL proxy as map.spec.ts.
    HTMLCanvasElement.prototype.getContext = new Proxy(HTMLCanvasElement.prototype.getContext, {
      apply: (get, canvas, args) => args[0] === "webgl2" ? null : Reflect.apply(get, canvas, args),
    });
  });
  net.answer(/\/v1\/vehicles\/tiles\/13\//, {
    updated_at: now, next_update_at: now + 10,
    vehicles: [{ line: "040", id: "bus-1", lat: 37.9760, lon: 23.7350, bearing: 90, position_at: now - 5,
      variant: null, delay_s: 0, speed: null, path: null }],
  });
  await page.goto("/athens/");
  await page.keyboard.press("Tab");
  await expect(page.locator(".area-skip")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(heading(page)).toBeFocused();
  await expect.poll(() => stopsList(page).count(), { timeout: 10_000 }).toBe(8);
  await expect.poll(() => vehiclesList(page).count(), { timeout: 10_000 }).toBe(1);
  await expect(vehiclesList(page).first()).toContainText("040");
});

test("7. the area list fits 320 px at 200% text, with a first row at least 44 px high", async ({ page, net }) => {
  await net.replay("athens-search");
  await denyGps(page);
  await text200(page);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/athens/");
  await expect(page.locator("button.locate")).toBeVisible();
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize)).toBe("32px");
  await page.keyboard.press("Tab");
  const skip = page.locator(".area-skip");
  await expect(skip).toBeFocused();
  const skipBox = (await skip.boundingBox())!;
  expect(skipBox.width).toBeGreaterThanOrEqual(44);
  expect(skipBox.height).toBeGreaterThanOrEqual(44);
  await shot(page, "8-skip-320-200");
  await page.keyboard.press("Enter");
  await expect(heading(page)).toBeFocused();
  const first = stopsList(page).first();
  await expect(first).toBeVisible();
  await fits(page);
  expect((await first.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await shot(page, "9-area-320-200");
});

test("8. a stale vehicle shows its position age instead of «στην ώρα του»", async ({ page, net }) => {
  await net.replay("athens-search");
  await denyGps(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
  await page.addInitScript(() => {
    // The same no-WebGL proxy as test 6.
    HTMLCanvasElement.prototype.getContext = new Proxy(HTMLCanvasElement.prototype.getContext, {
      apply: (get, canvas, args) => args[0] === "webgl2" ? null : Reflect.apply(get, canvas, args),
    });
  });
  net.answer(/\/v1\/vehicles\/tiles\/13\//, {
    updated_at: now, next_update_at: now + 10,
    vehicles: [{ line: "040", id: "bus-stale", lat: 37.9760, lon: 23.7350, bearing: 90, position_at: now - 210,
      variant: null, delay_s: 0, speed: null, path: null }],
  });
  await page.goto("/athens/");
  await page.keyboard.press("Tab");
  await expect(page.locator(".area-skip")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(heading(page)).toBeFocused();
  await expect.poll(() => vehiclesList(page).count(), { timeout: 10_000 }).toBe(1);
  const row = vehiclesList(page).first();
  await expect(row).toContainText("040");
  await expect(row).toContainText("Θέση πριν 3′");
  await expect(row).not.toContainText("στην ώρα του");
  await expect(row.locator("small span.muted")).toHaveText("Θέση πριν 3′");
});
