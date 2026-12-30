// Item 6: Simple and Advanced display mode and the 3-step elderly first-run flow.
// Screenshots are written only when SHOT_DIR is set (390x844 light unless named otherwise).
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, geocoder, test } from "./net";

const SHOT_DIR = process.env.SHOT_DIR;
if (SHOT_DIR) mkdirSync(SHOT_DIR, { recursive: true });
async function shot(page: Page, name: string) {
  if (SHOT_DIR) await page.screenshot({ path: join(SHOT_DIR, `${name}.png`) });
}

type Net = {
  replay(name: string): Promise<void>;
  answer(match: RegExp, body: unknown, status?: number): void;
  edit(match: RegExp, change: (body: any) => any): void;
  fail(match: RegExp): void;
  missing: string[];
  errors: string[];
};

const BOARD = /\/v1\/stops\/240039(?:\?|$)/;
const ALERTS = /\/v2\/alerts$/;

const STOP = { id: "240039", name: "13η ΚΑΛΛΙΘΕΑΣ", lat: 37.9436583, lon: 23.6884744, code: "240039" };
const STOP_INDEX = {
  v: "simple-stop",
  s: [
    ["13η ΚΑΛΛΙΘΕΑΣ", 37.9436583, 23.6884744, "240039"],
    ["ΑΛΦΑ", 37.944, 23.69, "240040"],
  ],
  l: { "910": { v: [0, 1] } },
  d: { n: ["ΑΛΦΑ"], s: [[90, 0], []] },
};

const SIDES = [
  { id: "10179", code: "010179", name: "ΙΠΠΟΚΡΑΤΟΥΣ", lat: 37.98832, lon: 23.74753, headsign: "Μουσείο", line: "025" },
  { id: "60617", code: "060617", name: "ΙΠΠΟΚΡΑΤΟΥΣ", lat: 37.98872, lon: 23.74753, headsign: "Κέντρο", line: "230" },
];
const SIDES_INDEX = {
  v: "simple-poles",
  s: [
    ["ΙΠΠΟΚΡΑΤΟΥΣ", 37.98832, 23.74753, "10179"],
    ["ΙΠΠΟΚΡΑΤΟΥΣ", 37.98872, 23.74753, "60617"],
    ["ΣΥΝΤΑΓΜΑ", 37.9755, 23.7350, "60001"],
  ],
  l: { "025": { a: [0, 2], b: [1, 2] }, "230": { a: [0, 2] }, "Α7": { b: [1, 2] } },
  d: { n: ["ΜΟΥΣΕΙΟ", "ΚΕΝΤΡΟ", "ΣΥΝΤΑΓΜΑ"], s: [[180, 0], [0, 1], []] },
};

async function initMode(page: Page, mode: "simple" | "advanced") {
  await page.addInitScript(m => {
    if (!sessionStorage.getItem("e2e-mode-seeded")) {
      sessionStorage.setItem("e2e-mode-seeded", "1");
      localStorage.setItem("displayMode", JSON.stringify(m));
    }
  }, mode);
}
async function initFavStop(page: Page) {
  await page.addInitScript(({ lat, lon }) => {
    if (sessionStorage.getItem("e2e-fav-seeded")) return;
    sessionStorage.setItem("e2e-fav-seeded", "1");
    localStorage.setItem("fav.v2", JSON.stringify({
      stops: [{ id: "oasa:240039", name: "13η Καλλιθέας", lat, lon }], lines: [],
    }));
  }, { lat: STOP.lat, lon: STOP.lon });
}
async function emptyIndex(page: Page) {
  await page.route("**/trips.json", r => r.fulfill({ json: { v: "simple-empty", s: [], l: {} } }));
}
async function stopIndex(page: Page) {
  await page.route("**/trips.json", r => r.fulfill({ json: STOP_INDEX }));
}
async function sidesIndex(page: Page) {
  await page.route("**/trips.json", r => r.fulfill({ json: SIDES_INDEX }));
}

async function watchGps(page: Page) {
  await page.addInitScript(() => {
    (window as any).__gps = { current: 0, watch: 0 };
    const g = navigator.geolocation;
    const cur = g.getCurrentPosition.bind(g);
    g.getCurrentPosition = ((...args: any[]) => { (window as any).__gps.current++; return (cur as any)(...args); }) as any;
    const w = g.watchPosition.bind(g);
    g.watchPosition = ((...args: any[]) => { (window as any).__gps.watch++; return (w as any)(...args); }) as any;
    Object.defineProperty(window, "__notify", { value: 0, writable: true });
    const N = (window as any).Notification;
    if (N) {
      try {
        N.requestPermission = (...args: any[]) => { (window as any).__notify++; return Promise.resolve("denied"); };
      } catch {
        try { Object.defineProperty(N, "requestPermission", { value: () => { (window as any).__notify++; return Promise.resolve("denied"); }, configurable: true }); } catch { /* no override */ }
      }
    }
  });
}
async function denyGps(page: Page) {
  await page.addInitScript(() => {
    (window as any).__gps = { current: 0, watch: 0 };
    (window as any).__notify = 0;
    navigator.geolocation.getCurrentPosition = (_ok, err) => { (window as any).__gps.current++; err?.({ code: 1 } as GeolocationPositionError); };
    navigator.geolocation.watchPosition = () => { (window as any).__gps.watch++; return 0; };
    const N = (window as any).Notification;
    if (N) {
      try { N.requestPermission = () => { (window as any).__notify++; return Promise.resolve("denied"); }; } catch { /* no override */ }
    }
  });
}
const gpsCount = (page: Page) => page.evaluate(() => (window as any).__gps);
const notifyCount = (page: Page) => page.evaluate(() => (window as any).__notify ?? 0);

async function serveSides(page: Page, net: Net) {
  await sidesIndex(page);
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
  for (const [i, s] of SIDES.entries()) {
    const stop = { id: s.id, name: s.name, lat: s.lat, lon: s.lon, code: s.code };
    net.answer(new RegExp(`/v1/stops/${s.id}(?:\\?|$)`), {
      stop, lines: i ? ["025", "Α7"] : ["025", "230"], updated_at: now, usual: [],
      arrivals: [{ line: i ? "230" : "025", headsign: s.headsign, variant: i ? "b" : "a", vehicle: "v" + i,
        at: now + (i + 1) * 240, eta_s: (i + 1) * 240, delay_s: 0, source: "live", position_at: now,
        stops_away: 4, distance_m: 1200, trip_id: "t" + i, scheduled: null }],
    });
  }
}

function boardBody(now: number, arrivals: Record<string, unknown>[], extra: Record<string, unknown> = {}) {
  return { stop: STOP, lines: ["910"], arrivals, updated_at: now, usual: [], warming: false, ...extra };
}
function arrival(now: number, over: Record<string, unknown> = {}) {
  return { line: "910", headsign: "ΑΛΦΑ", variant: "v", vehicle: "v1", at: now + 300, eta_s: 300, delay_s: 0,
    position_at: now - 10, source: "live", trip_id: "t1", stops_away: 4, distance_m: 1200, scheduled: null, ...over };
}

async function fits(page: Page, sel = "main.app-main") {
  const failures = await page.evaluate((rootSel) => {
    const root = document.querySelector(rootSel) ?? document.documentElement;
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
      if (r.left < -1 || r.right > doc.clientWidth + 1) out.push(`${what}: out of the screen (left ${r.left.toFixed(1)}, right ${r.right.toFixed(1)})`);
      if (cs.overflowX !== "visible" && !(el instanceof HTMLInputElement) && el.scrollWidth > el.clientWidth + 1) {
        out.push(`${what}: clipped (scrollWidth ${el.scrollWidth} > clientWidth ${el.clientWidth})`);
      }
    }
    return out;
  }, sel);
  expect(failures, `elements that do not fit:\n${failures.join("\n")}`).toEqual([]);
}

async function bigButtons(page: Page) {
  const small = await page.evaluate(() => {
    const out: string[] = [];
    const visible = (el: Element) => {
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") return false;
      if (el.closest("[hidden], [inert]")) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    for (const el of document.querySelectorAll<HTMLButtonElement>("main.app-main button")) {
      if (el.closest(".maplibregl-map, .sr, .sr-only, .area-skip")) continue;
      if (!visible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 47.5 || r.height < 47.5) {
        const label = el.getAttribute("aria-label") ?? el.textContent?.trim().slice(0, 30) ?? "";
        out.push(`${label || el.className}: ${Math.round(r.width)}×${Math.round(r.height)}`);
      }
    }
    return out;
  });
  expect(small, `buttons smaller than 48×48:\n${small.join("\n")}`).toEqual([]);
}

async function text200(page: Page) {
  await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      if (sessionStorage.getItem("e2e-text200") === "off") return;
      const s = document.createElement("style");
      s.id = "text-200";
      s.textContent = ":root{font-size:200%!important}";
      document.head.append(s);
    });
  });
}
async function normalText(page: Page) {
  await page.evaluate(() => {
    document.getElementById("text-200")?.remove();
    sessionStorage.setItem("e2e-text200", "off");
  });
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).fontSize)).toBe("20px");
}
const rootFont = (page: Page) => page.evaluate(() => getComputedStyle(document.documentElement).fontSize);

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
  await page.setViewportSize({ width: 390, height: 844 });
});

test("1. default: empty storage opens Advanced with the map, 2 map buttons and no data-mode", async ({ page, net }) => {
  await net.replay("athens-search");
  await page.goto("/athens/");
  await expect(page.locator(".map canvas")).toBeVisible();
  const nav = page.getByRole("navigation", { name: "Κύρια" });
  await expect(nav.getByRole("button")).toHaveCount(2);
  await expect(nav.getByRole("button", { name: "Κοντά σου" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.hasAttribute("data-mode"))).toBe(false);
  await expect(page.locator(".simple-shell")).toHaveCount(0);
});

test("2. toggle via settings and header; stop card survives both ways; arrow keys work", async ({ page, net }) => {
  await net.replay("athens-search");
  await stopIndex(page);
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
  net.answer(BOARD, boardBody(now, [arrival(now)]));
  await page.goto("/athens/");
  await expect(page.locator(".map canvas")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Κύρια" }).getByRole("button")).toHaveCount(2);
  // Ρυθμίσεις → Απλή
  await page.getByRole("button", { name: "Ρυθμίσεις", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Ρυθμίσεις" });
  await expect(settings).toBeVisible();
  await settings.getByRole("radio", { name: "Απλή" }).click();
  await expect(settings).toHaveCount(0);
  await expect(page.locator("html")).toHaveAttribute("data-mode", "simple");
  await expect(page.getByRole("heading", { name: "Ποια στάση θέλεις;" })).toBeVisible();
  await expect(page.locator(".map")).toHaveCount(0);
  await expect(page.locator(".simple-shell .mode-seg [role=radio][aria-checked=true]")).toBeFocused();

  // Reload stays Simple.
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-mode", "simple");
  await expect(page.getByRole("heading", { name: "Ποια στάση θέλεις;" })).toBeVisible();
  await expect(page.locator(".map")).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("displayMode"))).toBe("\"simple\"");

  // Open a stop card from Simple (name search; one pole skips step 2).
  await page.getByRole("button", { name: "Γράψε όνομα στάσης" }).click();
  await page.getByLabel("Όνομα στάσης").fill("Καλλιθέας");
  const hit = page.locator(".name-list button").filter({ hasText: /Καλλιθέας/ }).first();
  await expect(hit).toBeVisible();
  await hit.click();
  const card = page.getByRole("region", { name: /^Στάση / });
  await expect(card).toBeVisible();

  // Simple → Advanced via the header radio: map canvas, 2 map tabs, the open card survives.
  await page.locator(".simple-shell .mode-seg").getByRole("radio", { name: "Πλήρης" }).click();
  await expect(page.locator(".simple-shell")).toHaveCount(0);
  await expect(page.locator("html")).not.toHaveAttribute("data-mode", "simple");
  await expect(page.locator(".map canvas")).toBeVisible();
  await expect(card).toBeVisible();

  // Settings → Απλή again: the open card survives, as a page, no canvas.
  await page.getByRole("button", { name: "Ρυθμίσεις", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Ρυθμίσεις" })).toBeVisible();
  await page.getByRole("dialog", { name: "Ρυθμίσεις" }).getByRole("radio", { name: "Απλή" }).click();
  await expect(page.getByRole("dialog", { name: "Ρυθμίσεις" })).toHaveCount(0);
  await expect(page.locator(".simple-shell")).toBeVisible();
  await expect(card).toBeVisible();
  await expect(page.locator(".map")).toHaveCount(0);
  await expect(page.locator(".simple-shell .mode-seg [role=radio][aria-checked=true]")).toBeFocused();

  // Arrow keys on the header radio: Simple → Advanced moves focus to the settings button.
  await page.locator(".simple-shell .mode-seg").getByRole("radio", { name: "Απλή" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".simple-shell")).toHaveCount(0);
  await expect(page.locator(".map canvas")).toBeVisible();
  await expect(page.getByRole("button", { name: "Ρυθμίσεις", exact: true })).toBeFocused();

  // Arrow keys in the settings radio: Advanced → Simple, focus to the checked header radio.
  await page.getByRole("button", { name: "Ρυθμίσεις", exact: true }).click();
  const dlg = page.getByRole("dialog", { name: "Ρυθμίσεις" });
  await expect(dlg).toBeVisible();
  await dlg.getByRole("radio", { name: "Πλήρης" }).focus();
  await page.keyboard.press("ArrowLeft");
  await expect(dlg).toHaveCount(0);
  await expect(page.locator(".simple-shell .mode-seg [role=radio][aria-checked=true]")).toBeFocused();
  await expect(page.locator(".simple-shell")).toBeVisible();
  await expect(card).toBeVisible();

  // Screenshot: Advanced settings (light, 390x844).
  await page.locator(".simple-shell .mode-seg").getByRole("radio", { name: "Πλήρης" }).click();
  await expect(page.locator(".simple-shell")).toHaveCount(0);
  await page.getByRole("button", { name: "Ρυθμίσεις", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Ρυθμίσεις" })).toBeVisible();
  await shot(page, "settings-advanced");
});

test("3. link ?display=simple saves the mode and keeps only utm_source", async ({ page, net }) => {
  await net.replay("athens-search");
  await emptyIndex(page);
  await page.goto("/athens/?display=simple&utm_source=x");
  await expect(page.locator("html")).toHaveAttribute("data-mode", "simple");
  expect(await page.evaluate(() => localStorage.getItem("displayMode"))).toBe("\"simple\"");
  expect(new URL(page.url()).search).toBe("?utm_source=x");
  expect(new URL(page.url()).searchParams.get("display")).toBeNull();
  await expect(page.getByRole("heading", { name: "Ποια στάση θέλεις;" })).toBeVisible();
  await expect(page.locator(".map")).toHaveCount(0);
});

test("4. three steps with GPS: 0 calls before the tap, 1 after; save; reload opens the stop with 0 calls", async ({ page, context, net }) => {
  await initMode(page, "simple");
  await watchGps(page);
  await net.replay("athens-search");
  await serveSides(page, net);
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: SIDES[0].lat, longitude: SIDES[0].lon });
  await page.goto("/athens/");
  await expect(page.getByRole("heading", { name: "Ποια στάση θέλεις;" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Βρες στάσεις κοντά μου" })).toBeVisible();
  expect(await gpsCount(page)).toEqual({ current: 0, watch: 0 });
  expect(await notifyCount(page)).toBe(0);
  await shot(page, "step1");

  await page.getByRole("button", { name: "Βρες στάσεις κοντά μου" }).click();
  await expect(page.getByRole("heading", { name: "Στάσεις κοντά σου" })).toBeVisible();
  const nearRow = page.locator(".near-list button").filter({ hasText: "Ιπποκράτους" }).first();
  await expect(nearRow).toBeVisible();
  await expect(nearRow).toContainText("025");
  await expect(nearRow).toContainText("με τα πόδια");
  expect(await gpsCount(page)).toEqual({ current: 1, watch: 0 });
  await shot(page, "near");

  await nearRow.click();
  await expect(page.getByRole("heading", { name: "Προς τα πού πας;" })).toBeVisible();
  await expect(page.locator(".simple-home .sub")).toHaveText("Ιπποκράτους");
  const poles = page.locator(".pole-row");
  await expect(poles).toHaveCount(2);
  await expect(poles.first()).toContainText("προς Μουσείο");
  await expect(poles.first()).toContainText("Επόμενη στάση: Σύνταγμα");
  await expect(poles.first()).toContainText("230");
  await expect(poles.nth(1)).toContainText("προς Κέντρο");
  await expect(poles.nth(1)).toContainText("Στην απέναντι πλευρά του δρόμου");
  await expect(poles.nth(1)).toContainText("Α7");
  await shot(page, "step2");

  await poles.first().click();
  const card = page.getByRole("region", { name: /^Στάση / });
  await expect(card).toBeVisible();
  await expect(card.locator("header h2")).toHaveText("Ιπποκράτους");
  await expect(card.locator(".dirline")).toContainText("προς Μουσείο");
  await expect(card.getByRole("heading", { name: "Το επόμενο λεωφορείο" })).toBeVisible();
  await expect(card.locator(".fresh").getByRole("status")).toHaveText("Ζωντανά");
  await expect(card.locator(".hero .eta.plate")).toBeVisible();
  await expect(card.locator(".hero .eta .digits")).toHaveText("4′");
  expect(await gpsCount(page)).toEqual({ current: 1, watch: 0 });

  await card.getByRole("button", { name: "Κράτα αυτή τη στάση" }).click();
  await expect(card.locator(".kept")).toContainText("Στις στάσεις μου");
  await expect(card.getByRole("button", { name: "Αφαίρεση" })).toBeVisible();
  expect(await notifyCount(page)).toBe(0);
  expect(page.url()).toMatch(/\/athens\/stop\/oasa-10179/);

  await page.reload();
  const reloaded = page.getByRole("region", { name: /^Στάση / });
  await expect(reloaded).toBeVisible();
  await expect(page.locator(".simple-home")).toBeHidden();
  expect(await gpsCount(page)).toEqual({ current: 0, watch: 0 });
  expect(await notifyCount(page)).toBe(0);
});

test("5. three steps by name, GPS never called; phone Back: card → step 2 → list → step 1", async ({ page, net }) => {
  await initMode(page, "simple");
  await watchGps(page);
  await net.replay("athens-search");
  await serveSides(page, net);
  await page.goto("/athens/");
  await expect(page.getByRole("heading", { name: "Ποια στάση θέλεις;" })).toBeVisible();
  await page.getByRole("button", { name: "Γράψε όνομα στάσης" }).click();
  await expect(page.getByRole("heading", { name: "Γράψε όνομα στάσης" })).toBeVisible();
  const input = page.getByLabel("Όνομα στάσης");
  await input.fill("Ιπποκράτους");
  const hit = page.locator(".name-list button").filter({ hasText: "Ιπποκράτους" }).first();
  await expect(hit).toBeVisible();
  await hit.click();
  await expect(page.getByRole("heading", { name: "Προς τα πού πας;" })).toBeVisible();
  await page.locator(".pole-row").first().click();
  const card = page.getByRole("region", { name: /^Στάση / });
  await expect(card).toBeVisible();
  expect(await gpsCount(page)).toEqual({ current: 0, watch: 0 });

  await page.goBack();
  await expect(card).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Προς τα πού πας;" })).toBeVisible();
  await page.goBack();
  await expect(card).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Γράψε όνομα στάσης" })).toBeVisible();
  await expect(page.getByLabel("Όνομα στάσης")).toHaveValue("Ιπποκράτους");
  await expect(page.locator(".name-list button").first()).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Ποια στάση θέλεις;" })).toBeVisible();
  expect(await gpsCount(page)).toEqual({ current: 0, watch: 0 });
  expect(await notifyCount(page)).toBe(0);
});

test("6. GPS denied: message shown, name search still works, notification never requested", async ({ page, net }) => {
  await initMode(page, "simple");
  await denyGps(page);
  await net.replay("athens-search");
  await serveSides(page, net);
  await page.goto("/athens/");
  await page.getByRole("button", { name: "Βρες στάσεις κοντά μου" }).click();
  await expect(page.getByText("Ο browser δεν δίνει τη θέση σου. Γράψε το όνομα της στάσης.")).toBeVisible();
  const nameRow = page.getByRole("button", { name: "Γράψε όνομα στάσης" });
  await expect(nameRow).toBeVisible();
  await nameRow.click();
  await page.getByLabel("Όνομα στάσης").fill("Ιπποκράτους");
  const hit = page.locator(".name-list button").filter({ hasText: "Ιπποκράτους" }).first();
  await expect(hit).toBeVisible();
  await hit.click();
  await expect(page.getByRole("heading", { name: "Προς τα πού πας;" })).toBeVisible();
  expect(await notifyCount(page)).toBe(0);
  expect(await gpsCount(page)).toEqual({ current: 1, watch: 0 });
});

test("7. deep links in Simple open the stop card and the planner at once, never step 1", async ({ page, net }) => {
  await initMode(page, "simple");
  await net.replay("athens-trip");
  await stopIndex(page);
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
  net.answer(BOARD, boardBody(now, [arrival(now)]));
  await page.goto("/athens/stop/oasa-240039");
  const card = page.getByRole("region", { name: /^Στάση / });
  await expect(card).toBeVisible();
  await expect(page.locator(".simple-home")).toBeHidden();
  await expect(page.getByRole("heading", { name: "Ποια στάση θέλεις;" })).toBeHidden();

  const tripUrl = `/athens/?from=37.97625,23.73625&to=38.07375,23.80875&fn=${encodeURIComponent("Σύνταγμα")}&tn=${encodeURIComponent("Κηφισιά")}`;
  await page.goto(tripUrl);
  await expect(page.locator("#trip-h")).toBeVisible();
  await expect(page.locator(".simple-home")).toBeHidden();
  await expect(page.getByRole("heading", { name: "Ποια στάση θέλεις;" })).toBeHidden();
});

test("8. stop card: 1 hero, ≤2 rows; «Λάθος θέση;» hidden until «Περισσότερα», hidden again after «Λιγότερα»", async ({ page, net }) => {
  await initMode(page, "simple");
  await net.replay("athens-910");
  await stopIndex(page);
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
  net.answer(BOARD, boardBody(now, [
    arrival(now, { headsign: "ΑΛΦΑ", at: now + 300, stops_away: 4 }),
    arrival(now, { headsign: "ΒΗΤΑ", at: now + 420, stops_away: 6, vehicle: "v2" }),
    arrival(now, { headsign: "ΓΑΜΜΑ", at: now + 660, stops_away: 8, vehicle: "v3" }),
  ]));
  await page.goto("/athens/stop/oasa-240039");
  const card = page.getByRole("region", { name: /^Στάση / });
  await expect(card).toBeVisible();
  await expect(card.locator(".compact .next-h")).toHaveText("Το επόμενο λεωφορείο");
  await expect(card.locator(".compact .hero")).toHaveCount(1);
  await expect(card.locator(".compact .hero .eta.plate")).toBeVisible();
  await expect(card.locator(".compact .hero .hnote")).toContainText("4 στάσεις πριν");
  await expect(card.locator(".compact .next li")).toHaveCount(2);
  await expect(card.locator(".compact .next li").first().locator("small")).toContainText("6 στάσεις πριν");
  await expect(card.locator(".compact .next li").first().locator("small")).toContainText("στην ώρα του");
  await expect(card.locator(".compact .next li").nth(1).locator("small")).toContainText("8 στάσεις πριν");
  await expect(card.locator(".fresh").getByRole("status")).toHaveText("Ζωντανά");
  await expect(card.getByRole("button", { name: "Λάθος θέση;" })).toHaveCount(0);
  await shot(page, "step3-live");

  await card.getByRole("button", { name: "Περισσότερα" }).click();
  await expect(card.getByRole("button", { name: "Λάθος θέση;" })).toBeVisible();
  await expect(card.getByRole("button", { name: "Λιγότερα" })).toBeVisible();
  await shot(page, "stop-more");
  await card.getByRole("button", { name: "Λιγότερα" }).click();
  await expect(card.getByRole("button", { name: "Λάθος θέση;" })).toHaveCount(0);
  await expect(card.locator(".compact .hero")).toHaveCount(1);
});

test("9. honest states: old GPS, offline, failed refresh, timetable only, disruption stays visible", async ({ page, context, net }) => {
  await initMode(page, "simple");
  await net.replay("athens-910");
  await stopIndex(page);
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
  const card = page.getByRole("region", { name: /^Στάση / });
  const label = () => card.locator(".fresh").getByRole("status");

  // Old GPS: estimate, ~, fix age, no live plate.
  net.answer(BOARD, boardBody(now, [arrival(now, { position_at: now - 190 })]));
  await page.goto("/athens/stop/oasa-240039");
  await expect(card).toBeVisible();
  await expect(label()).toHaveText("Εκτίμηση");
  await expect(card.locator(".eta.plate")).toHaveCount(0);
  await expect(card.locator(".hero .eta")).toHaveClass(/estimate/);
  await expect(card.locator(".hero .eta")).toContainText("~");
  await expect(card.locator(".hero .hnote")).toContainText("Θέση πριν");
  await shot(page, "step3-old-gps");

  // Timetable only: Πρόγραμμα, first 3 fallback rows with their text, no plate.
  const scheduleRows = [1, 2, 3, 4].map((k) => arrival(now, {
    headsign: "ΣΧ" + k, source: "schedule", vehicle: "", trip_id: null, scheduled: now + 900 + k * 60,
    at: now + 900 + k * 60, eta_s: 900 + k * 60, stops_away: null, distance_m: null,
  }));
  net.answer(BOARD, boardBody(now, scheduleRows));
  await page.reload();
  await expect(label()).toHaveText("Πρόγραμμα");
  await expect(card.locator(".eta.plate")).toHaveCount(0);
  await expect(card.locator(".usual")).toBeVisible();
  await expect(card.locator(".usual li")).toHaveCount(3);
  await expect(card.locator(".usual li").first()).toContainText("Κατά πρόγραμμα");

  // Disruption stays visible in Simple.
  net.answer(ALERTS, { alerts: [{
    id: "d1", source: "oasa", title: "Εκτροπή της γραμμής 910", url: "https://www.oasa.gr/news/1",
    published: now, from: null, until: null, modes: ["bus"], lines: ["oasa:910"], stops: [], urgent: false,
  }] });
  net.answer(BOARD, boardBody(now, [arrival(now)]));
  await page.reload();
  await expect(card.locator("ul.dis summary").first()).toBeVisible();
  await expect(card.locator("ul.dis summary").first()).toContainText("Εκτροπή");
  await expect(card.locator(".compact .hero")).toBeVisible();

  // Offline: label, «στοιχεία από», no live plate; back online it is live again.
  await expect(label()).toHaveText("Ζωντανά");
  await expect(card.locator(".hero .eta.plate")).toBeVisible();
  net.fail(BOARD);
  await context.setOffline(true);
  await page.clock.fastForward(20_001);
  await page.waitForTimeout(300);
  await shot(page, "step3-offline");
  await expect(label()).toHaveText("Χωρίς σύνδεση");
  await expect(card.locator(".fresh")).toContainText(/στοιχεία από \d\d:\d\d/);
  await expect(card.locator(".eta.plate")).toHaveCount(0);
  await expect(card.locator(".hero .eta")).toContainText("~");
  await expect(card.locator(".hero .hnote")).toContainText("Θέση πριν");
  net.answer(BOARD, boardBody(now, [arrival(now)]));
  await context.setOffline(false);
  await expect(label()).toHaveText("Ζωντανά");

  // Failed refresh: Δεν ανανεώθηκε, no live plate.
  net.answer(BOARD, { error: "down" }, 500);
  await page.clock.fastForward(20_001);
  await page.waitForTimeout(300);
  await expect(label()).toHaveText("Δεν ανανεώθηκε");
  await expect(card.locator(".eta.plate")).toHaveCount(0);
});

test("10. planner: 2 cards with the best first then «Περισσότερα» → 3 cards and controls; Advanced still 3", async ({ page, net }) => {
  await initMode(page, "simple");
  await net.replay("athens-trip");
  net.answer(geocoder, { type: "FeatureCollection", features: [] });
  const tripUrl = `/athens/?from=37.97625,23.73625&to=38.07375,23.80875&fn=${encodeURIComponent("Σύνταγμα")}&tn=${encodeURIComponent("Κηφισιά")}`;
  await page.goto(tripUrl);
  const cards = page.locator(".cards .card");
  await expect(cards).toHaveCount(2);
  await expect(cards.first().locator(".bestbadge")).toHaveText("Καλύτερη επιλογή");
  await expect(page.locator(".when")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Περισσότερα", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Αργότερα" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Άλλες διαδρομές" })).toHaveCount(0);
  await bigButtons(page);
  await shot(page, "planner-2");

  await page.getByRole("button", { name: "Περισσότερα", exact: true }).click();
  await expect(cards).toHaveCount(3);
  await expect(page.locator(".when")).toBeVisible();
  await expect(page.locator(".when .depart-seg")).toBeVisible();
  await expect(page.locator(".when .modes button")).toHaveCount(4);
  await bigButtons(page);
  await shot(page, "planner-more");

  // Advanced still shows all 3 cards and the controls at once.
  await page.evaluate(() => localStorage.setItem("displayMode", JSON.stringify("advanced")));
  await page.goto(tripUrl);
  await expect(page.locator(".simple-shell")).toHaveCount(0);
  await expect(cards).toHaveCount(3);
  await expect(page.locator(".when")).toBeVisible();
  await expect(page.getByRole("button", { name: "Περισσότερα", exact: true })).toHaveCount(0);
});

test("11. map tab: canvas with the card still there, 0 GPS calls; back to Στάσεις removes the map; 3 cycles, no new errors", async ({ page, net }) => {
  await initMode(page, "simple");
  await initFavStop(page);
  await watchGps(page);
  await net.replay("athens-search");
  await stopIndex(page);
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
  net.answer(BOARD, boardBody(now, [arrival(now)]));
  net.answer(/\/static\/v1\/lines\/910\.json$/, { id: "910", variants: {}, stops: {} });
  const errorsBefore = net.errors.length;
  await page.goto("/athens/");
  const card = page.getByRole("region", { name: /^Στάση / });
  await expect(card).toBeVisible();
  await expect(page.locator(".map")).toHaveCount(0);
  const nav = page.getByRole("navigation", { name: "Κύρια" });
  await expect(nav.getByRole("button", { name: "Στάσεις", exact: true })).toHaveAttribute("aria-current", "page");

  for (let i = 0; i < 3; i++) {
    await nav.getByRole("button", { name: "Χάρτης", exact: true }).click();
    await expect(page.locator(".map canvas")).toBeVisible();
    await expect(card).toBeVisible();
    await expect(nav.getByRole("button", { name: "Χάρτης", exact: true })).toHaveAttribute("aria-current", "page");
    expect(await gpsCount(page)).toEqual({ current: 0, watch: 0 });
    if (i === 0) await shot(page, "map-tab");
    await nav.getByRole("button", { name: "Στάσεις", exact: true }).click();
    await expect(page.locator(".map")).toHaveCount(0);
    await expect(card).toHaveCount(0);
    if (i < 2) {
      const saved = page.locator(".simple-home .stop-row").first();
      await expect(saved).toBeVisible();
      await saved.click();
      await expect(card).toBeVisible();
      await expect(page.locator(".map")).toHaveCount(0);
    }
  }
  expect(await gpsCount(page)).toEqual({ current: 0, watch: 0 });
  expect(net.errors.slice(errorsBefore)).toEqual([]);
});

test("12. rows that need the map: «Γράψε μας» opens its dialog from Simple; «Λάθος θέση;» shows the map and hides the shell", async ({ page, net }) => {
  await initMode(page, "simple");
  await net.replay("athens-search");
  await stopIndex(page);
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
  net.answer(BOARD, boardBody(now, [arrival(now)]));
  await page.goto("/athens/");
  await page.getByRole("button", { name: "Ρυθμίσεις", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Ρυθμίσεις" });
  await expect(settings).toBeVisible();
  await settings.getByRole("button", { name: /Γράψε μας/ }).click();
  const info = page.getByRole("dialog", { name: "Πληροφορίες" });
  await expect(info).toBeVisible();
  await expect(info.locator("#info-tab-feedback")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".map")).toHaveCount(1);
  await info.getByRole("button", { name: "Κλείσιμο" }).click();
  await expect(info).toHaveCount(0);

  // «Λάθος θέση;» opens the map and hides the whole shell.
  await page.goto("/athens/stop/oasa-240039");
  const card = page.getByRole("region", { name: /^Στάση / });
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: "Περισσότερα" }).click();
  await card.getByRole("button", { name: "Λάθος θέση;" }).click();
  await expect(page.locator(".fixbar")).toBeVisible();
  await expect(page.locator(".map canvas")).toBeVisible();
  await expect(page.locator(".simple-shell")).toBeHidden();
  await expect(page.getByRole("navigation", { name: "Κύρια" })).toBeHidden();
});

test("13. size: buttons ≥48×48; no side scroll at 390, 320 and 320 at 200%; dark and desktop shots", async ({ page, net }) => {
  await initMode(page, "simple");
  await text200(page);
  await net.replay("athens-910");
  await stopIndex(page);
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
  net.answer(BOARD, boardBody(now, [arrival(now)]));
  await page.goto("/athens/");
  await expect(page.getByRole("heading", { name: "Ποια στάση θέλεις;" })).toBeVisible();
  expect(await rootFont(page)).toBe("32px");
  await bigButtons(page);
  await fits(page);
  await page.setViewportSize({ width: 320, height: 640 });
  await expect.poll(() => rootFont(page)).toBe("32px");
  await bigButtons(page);
  await fits(page);
  await shot(page, "step1-320-200pct");
  // The compact stop card also fits at 320 with 200% text.
  await page.goto("/athens/stop/oasa-240039");
  const card = page.getByRole("region", { name: /^Στάση / });
  await expect(card.locator(".compact .hero")).toBeVisible();
  await fits(page);
  await bigButtons(page);

  // Normal text at 320 and 390.
  await page.goto("/athens/");
  await normalText(page);
  await page.setViewportSize({ width: 320, height: 640 });
  await expect(page.getByRole("heading", { name: "Ποια στάση θέλεις;" })).toBeVisible();
  await bigButtons(page);
  await fits(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await fits(page);
  await bigButtons(page);

  // Dark step 1 and step 3.
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
  await page.goto("/athens/");
  await expect(page.getByRole("heading", { name: "Ποια στάση θέλεις;" })).toBeVisible();
  await shot(page, "step1-dark");
  await page.goto("/athens/stop/oasa-240039");
  await expect(page.locator(".compact .hero .eta.plate")).toBeVisible();
  await shot(page, "step3-dark");

  // Desktop stop card page.
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/athens/stop/oasa-240039");
  await expect(page.locator(".compact .hero .eta.plate")).toBeVisible();
  await fits(page);
  await shot(page, "step3-desktop");
});

test("14. Simple: a place from search closes with Πίσω and with Στάσεις", async ({ page, net }) => {
  await initMode(page, "simple");
  await net.replay("athens-search");
  await stopIndex(page);
  net.answer(geocoder, {
    type: "FeatureCollection",
    features: [{
      type: "Feature",
      geometry: { type: "Point", coordinates: [23.7414, 37.9773] },
      properties: { name: "Πλατεία Κολωνακίου", city: "Αθήνα", osm_key: "place", osm_value: "square" },
    }],
  });
  await page.goto("/athens/");
  await expect(page.getByRole("heading", { name: "Ποια στάση θέλεις;" })).toBeVisible();
  await page.getByRole("button", { name: "Γράψε όνομα στάσης" }).click();
  await expect(page.getByRole("heading", { name: "Γράψε όνομα στάσης" })).toBeVisible();

  const openPlace = async () => {
    await page.getByRole("button", { name: /Μετρό, τραμ και γραμμές/ }).click();
    const modal = page.getByRole("dialog", { name: "Αναζήτηση" });
    await expect(modal).toBeVisible();
    await modal.getByLabel("Αναζήτηση γραμμής, στάσης ή μέρους").fill("Κολωνάκι");
    await modal.getByRole("button", { name: /Πλατεία Κολωνακίου/ }).first().click();
    await expect(page.getByRole("heading", { name: "Πλατεία Κολωνακίου" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Διαδρομή προς εδώ" })).toBeVisible();
    await expect(page.locator(".simple-home")).toBeHidden();
  };

  // «Πίσω» on the place page closes it, back to the Simple page.
  await openPlace();
  await page.locator(".sback").click();
  await expect(page.getByRole("heading", { name: "Πλατεία Κολωνακίου" })).toHaveCount(0);
  await expect(page.locator(".simple-home")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Γράψε όνομα στάσης" })).toBeVisible();

  // The «Στάσεις» tab also closes an open place page.
  await openPlace();
  await page.getByRole("navigation", { name: "Κύρια" }).getByRole("button", { name: "Στάσεις", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Πλατεία Κολωνακίου" })).toHaveCount(0);
  await expect(page.locator(".simple-home")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Γράψε όνομα στάσης" })).toBeVisible();
});

test("15. Simple planner: an empty plan with no local routes still offers Περισσότερα and its controls", async ({ page, net }) => {
  await initMode(page, "simple");
  await net.replay("athens-trip");
  await emptyIndex(page);
  net.answer(geocoder, { type: "FeatureCollection", features: [] });
  net.answer(/\/v2\/plan\?/, { itineraries: [], lines: {}, stops: {} });
  const tripUrl = `/athens/?from=37.97625,23.73625&to=38.07375,23.80875&fn=${encodeURIComponent("Σύνταγμα")}&tn=${encodeURIComponent("Κηφισιά")}`;
  await page.goto(tripUrl);
  await expect(page.locator("#trip-h")).toBeVisible();
  await expect(page.getByText(/Δοκίμασε περισσότερο περπάτημα/)).toBeVisible();
  await expect(page.locator(".cards .card")).toHaveCount(0);
  await expect(page.locator(".when")).toHaveCount(0);
  const more = page.getByRole("button", { name: "Περισσότερα", exact: true });
  await expect(more).toBeVisible();
  await more.click();
  await expect(page.locator(".when")).toBeVisible();
  await expect(page.locator(".when .depart-seg")).toBeVisible();
  await expect(page.locator(".when .radius select")).toBeVisible();
  await bigButtons(page);
});
