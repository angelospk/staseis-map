import { expect, mapTile, test } from "./net";

const stop = "/athens/stop/oasa-123";
const planet = "https://tiles.openfreemap.org/planet";
const fallback = /tiles\.versatiles\.org\/assets\/styles\/.+\/style\.json/;
const primaryTile = /tiles\.openfreemap\.org\/planet\//;
const backupTile = /tiles\.versatiles\.org\/tiles\/osm-vector\//;
const backupStyle = {
  version: 8,
  sources: {
    "versatiles-shortbread": { type: "vector", tiles: ["https://tiles.versatiles.org/tiles/osm-vector/{z}/{x}/{y}"] },
    landcover: { type: "vector", tiles: ["https://tiles.versatiles.org/tiles/landcover-vector/{z}/{x}/{y}"] },
  },
  layers: ["landcover", "versatiles-shortbread"].map(source => ({ id: source, type: "fill", source, "source-layer": "water" })),
  glyphs: "https://tiles.versatiles.org/{fontstack}/{range}.pbf",
};
const browserError = "Ο χάρτης δεν φορτώθηκε σε αυτόν τον browser";

test.beforeEach(async ({ page, net }) => {
  await net.replay("athens-line");
  await page.route(/tiles\.versatiles\.org\/tiles\//, r => r.fulfill(mapTile));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/trips.json", r => r.fulfill({ json: {
    v: "map", s: [["ΔΗΜΑΡΧΕΙΟ", 37.98, 23.73, "123"]], l: { "040": { a: [0] } },
  } }));
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
  net.answer(/\/v1\/stops\/123(?:\?|$)/, {
    stop: { id: "123", name: "Δημαρχείο", lat: 37.98, lon: 23.73 }, lines: ["040"],
    arrivals: [{ line: "040", headsign: "Πειραιάς", vehicle: "40902", at: now + 300,
      eta_s: 300, delay_s: 0, position_at: now }], updated_at: now,
  });
});

test("one slow tile does not replace a working map with a blocked fallback", async ({ page, net }) => {
  net.fail(fallback);
  let switched = false;
  page.on("request", r => { if (fallback.test(r.url())) switched = true; });
  await page.route(primaryTile, () => {}, { times: 1 });
  const tile = page.waitForResponse(primaryTile);
  await page.goto(stop);
  await tile;
  // Give MapLibre's worker time to decode the other tiles before the real deadline.
  await page.waitForTimeout(6200);
  expect(switched).toBe(false);
  await expect(page.locator(".stop-pin")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("empty primary tiles cannot hide a missing street map", async ({ page, net }) => {
  await page.route(primaryTile, r => r.fulfill({ status: 204 }));
  net.answer(fallback, backupStyle);
  const backup = page.waitForResponse(backupTile, { timeout: 9000 });
  await page.goto(stop);
  await expect(page.locator(".stop-pin")).toBeVisible();
  await page.clock.fastForward(6000);
  await backup;
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("land cover alone cannot hide stalled VersaTiles streets, and late streets clear the warning", async ({ page, net }) => {
  net.fail(/tiles\.openfreemap\.org\/styles/);
  net.answer(fallback, backupStyle);
  let resume!: () => void;
  const stalled = new Promise<void>(resolve => { resume = resolve; });
  await page.route(backupTile, async r => { await stalled; await r.fulfill(mapTile); });
  const cover = page.waitForResponse(/landcover-vector/);
  await page.goto(stop);
  await cover;
  await page.waitForTimeout(6200);
  await expect(page.getByRole("alert")).toHaveText("Ο χάρτης δεν φορτώθηκε");
  resume();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("a stalled base source after style.load switches to VersaTiles at six seconds", async ({ page, net }) => {
  await page.route(planet, () => {}); // no error, and the map never reaches load
  net.answer(fallback, backupStyle);
  const primary = page.waitForRequest(planet);
  const backup = page.waitForResponse(backupTile);
  await page.goto(stop);
  await primary;
  await page.clock.fastForward(6000);
  await backup;
  await expect(page.locator(".stop-pin")).toBeVisible();
  await page.clock.fastForward(6000);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("a blocked primary and a stalled fallback show a warning above the arrivals", async ({ page, net }) => {
  net.fail(/tiles\.openfreemap\.org\/planet$/);
  let reply!: () => Promise<void>;
  await page.route(fallback, r => {
    reply = () => r.fulfill({ json: backupStyle });
  });
  const backup = page.waitForRequest(fallback);
  await page.goto(stop);
  await backup;
  await page.clock.fastForward(6000);
  await expect(page.getByRole("alert")).toHaveText("Ο χάρτης δεν φορτώθηκε");
  await expect(page.getByRole("list", { name: "Επόμενα λεωφορεία" })).toContainText("040");
  await reply();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("when both style requests fail the map shows a warning", async ({ page, net }) => {
  net.fail(/tiles\.openfreemap\.org\/styles/);
  net.fail(fallback);
  await page.goto(stop);
  await expect(page.getByRole("alert")).toHaveText("Ο χάρτης δεν φορτώθηκε");
});

test("without WebGL the browser warning leaves the live arrival board usable", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.addInitScript(() => {
    HTMLCanvasElement.prototype.getContext = new Proxy(HTMLCanvasElement.prototype.getContext, {
      apply: (get, canvas, args) => args[0] === "webgl2" ? null : Reflect.apply(get, canvas, args),
    });
  });
  await page.goto(stop);
  const arrivals = page.getByRole("list", { name: "Επόμενα λεωφορεία" });
  await expect(arrivals.locator(".eta.plate")).toBeVisible();
  const warning = page.getByRole("alert");
  await expect(warning).toHaveText(browserError);
  const panel = (await page.locator(".panel").boundingBox())!;
  expect((await warning.boundingBox())!.y).toBeGreaterThan(panel.y + panel.height);
  expect(await warning.evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getClientRects().length;
  })).toBe(1);
  await arrivals.getByRole("button", { name: /^040/ }).click();
  await expect(page.getByRole("button", { name: "Η γραμμή 040" })).toBeVisible();
  await page.getByRole("button", { name: "Κλείσιμο" }).first().click();
  const tools = (await page.getByRole("toolbar", { name: "Εργαλεία χάρτη" }).boundingBox())!;
  expect((await warning.boundingBox())!.y).toBeGreaterThan(tools.y + tools.height);
});

test("a non-bubbling WebGL creation error on the map is reported", async ({ page }) => {
  await page.goto(stop);
  await page.locator(".maplibregl-canvas").dispatchEvent("webglcontextcreationerror", { bubbles: false });
  await expect(page.getByRole("alert")).toHaveText(browserError);
});

test("Street View follows the moved pin and matches the submitted stopfix coordinates", async ({ page }) => {
  await page.goto(stop);
  await page.getByRole("button", { name: "Λάθος θέση;" }).click();
  const link = page.getByRole("link", { name: /Street View/ });
  const base = "https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=";
  await expect(link).toHaveAttribute("href", base + "37.980000,23.730000");
  const pin = page.locator(".fix-pin");
  await expect(pin).toBeInViewport();
  const box = (await pin.boundingBox())!;
  await page.mouse.click(box.x + 80, box.y + 60);
  const send = page.getByRole("button", { name: "Αποστολή", exact: true });
  await expect(send).toBeEnabled();
  const url = await link.getAttribute("href");
  // Intercept both feedback formats locally (Apps Script or the old Google Form).
  await page.route("**/*", r => r.request().method() === "POST" ? r.fulfill({ json: { ok: true } }) : r.fallback());
  const report = page.waitForRequest(r => r.method() === "POST");
  await send.click();
  const body = (await report).postData()!;
  const text = body.startsWith("{") ? JSON.parse(body).text : new URLSearchParams(body).values().next().value;
  const [, lat, lon] = /#stopfix stop=123 lat=(\S+) lon=(\S+)/.exec(text)!;
  expect(url).toBe(base + lat + "," + lon);
  expect(url).not.toBe(base + "37.980000,23.730000");
});

test("stopfix pin can be nudged by keyboard arrows past 3 m to enable submit and warns past 80 m", async ({ page }) => {
  await page.goto(stop);
  await page.getByRole("button", { name: "Λάθος θέση;" }).click();
  const pin = page.locator(".fix-pin");
  await expect(pin).toBeVisible();
  await expect(pin).toHaveAttribute("tabindex", "0");
  await expect(pin).toHaveAttribute("role", "application");
  await expect(pin).toHaveAttribute("aria-label", /βελάκια/);
  const send = page.getByRole("button", { name: "Αποστολή", exact: true });
  await expect(send).toBeDisabled();
  await expect(page.locator(".fixbar .title")).toContainText("βελάκια");

  await pin.focus();
  await expect(pin).toBeFocused();
  // One Arrow nudge (~2 m) stays below 3 m; a second Arrow nudge (~4 m) enables submit.
  await page.keyboard.press("ArrowUp");
  await expect(send).toBeDisabled();
  await page.keyboard.press("ArrowUp");
  await expect(send).toBeEnabled();
  await expect(page.locator(".fixbar .hint")).toContainText("Μετακίνηση 4 μ.");

  // Shift+Arrow nudges by ~10 m; moving past MAX_MOVE_M (80 m) disables submit with warning.
  for (let i = 0; i < 8; i++) await page.keyboard.press("Shift+ArrowUp");
  await expect(page.locator(".fixbar .hint")).toContainText("Πάνω από 80 μ");
  await expect(send).toBeDisabled();

  // Bring the pin back within range and verify submit works.
  for (let i = 0; i < 6; i++) await page.keyboard.press("Shift+ArrowDown");
  await expect(send).toBeEnabled();
  await page.route("**/*", r => r.request().method() === "POST" ? r.fulfill({ json: { ok: true } }) : r.fallback());
  const report = page.waitForRequest(r => r.method() === "POST");
  await send.click();
  const body = (await report).postData()!;
  const text = body.startsWith("{") ? JSON.parse(body).text : new URLSearchParams(body).values().next().value;
  expect(text).toMatch(/#stopfix stop=123 lat=37\.980\d+ lon=23\.730000/);
});

test("the map's auto-zoom switch sits top-right as a lock toggle and is remembered", async ({ page, net }) => {
  await page.goto("/athens/");
  const toggle = page.getByRole("toolbar", { name: "Εργαλεία χάρτη" }).getByRole("button", { name: /Αυτόματο ζουμ/ });
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(toggle).toHaveAttribute("aria-label", /ενεργό/);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("autoFrame")!))).toBe(true);
  await page.reload();
  await expect(page.getByRole("toolbar", { name: "Εργαλεία χάρτη" }).getByRole("button", { name: /Αυτόματο ζουμ/ })).toHaveAttribute("aria-pressed", "true");
  // The old map-icon toggle in the card header is gone.
  await page.goto("/athens/line/oasa-040");
  await expect(page.getByText("Πειραιάς - Σύνταγμα")).toBeVisible();
  await expect(page.locator("header").getByRole("button", { name: /Αυτόματη προβολή/ })).toHaveCount(0);
});
