// 200% browser text and 320 px: the main screens scale with the browser text and nothing is cut or pushes
// past the screen (WCAG 1.4.4, 1.4.10), while 100% keeps the normal look. Screenshots are written only when
// SHOT_DIR is set.
import type { Locator, Page } from "@playwright/test";
import { expect, geocoder, test } from "./net";

const SHOT_DIR = process.env.SHOT_DIR;
async function shot(page: Page, name: string) {
  if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/${name}.png` });
}

type NetLike = {
  replay(name: string): Promise<void>;
  edit(match: RegExp, change: (body: any) => any): void;
  answer(match: RegExp, body: unknown, status?: number): void;
};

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

async function normalText(page: Page) {
  await page.evaluate(() => {
    document.getElementById("text-200")?.remove();
  });
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).fontSize)).toBe("16px");
}

const rootFont = (page: Page) => page.evaluate(() => getComputedStyle(document.documentElement).fontSize);

// Nothing wider than the 320 px screen, no text cut inside an overflow box, no page horizontal scroll.
async function fits(page: Page, selector = "main.app-main") {
  const failures = await page.evaluate((sel) => {
    const root = document.querySelector(sel) ?? document.documentElement;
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
  }, selector);
  expect(failures, `elements that do not fit 320 px:\n${failures.join("\n")}`).toEqual([]);
}

async function atLeast(loc: Locator, w: number, h: number) {
  await expect(loc).toBeVisible();
  const b = await loc.boundingBox();
  expect(b, `no box for ${loc}`).not.toBeNull();
  expect(b!.width, `${loc} width`).toBeGreaterThanOrEqual(w);
  expect(b!.height, `${loc} height`).toBeGreaterThanOrEqual(h);
}

async function inside(inner: Locator, outer: Locator) {
  const a = (await inner.boundingBox())!;
  const b = (await outer.boundingBox())!;
  expect(a.x).toBeGreaterThanOrEqual(b.x - 1);
  expect(a.y).toBeGreaterThanOrEqual(b.y - 1);
  expect(a.x + a.width).toBeLessThanOrEqual(b.x + b.width + 1);
  expect(a.y + a.height).toBeLessThanOrEqual(b.y + b.height + 1);
}

const BOARD = /\/v1\/stops\/240039(?:\?|$)/;
type Row = Record<string, unknown> & { at: number };

async function setupStop(page: Page, net: NetLike) {
  await net.replay("athens-910");
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
  net.edit(BOARD, board => {
    const row = (inS: number, headsign: string, extra: object = {}): Row => {
      const half = Math.round(35 + .14 * inS);
      return { ...board.arrivals[0], headsign, variant: "", vehicle: `v${inS}`, eta_s: inS, at: now + inS, delay_s: 0,
        stops_away: 4, distance_m: 1500, position_at: now - 10, at_low: now + inS - half, at_high: now + inS + half, ...extra };
    };
    return { ...board, updated_at: now, arrivals: [
      row(310, "ΑΛΦΑ", { delay_s: 180 }),   // late
      row(1000, "ΑΛΦΑ"),
      row(130, "ΒΗΤΑ"),                    // 3–7′
      row(730, "ΓΑΜΜΑ"),
      row(610, "ΔΕΛΤΑ", { waiting: true, at_low: undefined, at_high: undefined }),
      row(480, "ΕΨΙΛΟΝ", { at_low: undefined, at_high: undefined }),
    ] };
  });
}

test.beforeEach(async ({ page, net }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  net.answer(geocoder, { type: "FeatureCollection", features: [] });
  net.answer(/\/v2\/municipal/, { lines: [] });
});

test("1. home fits at 200% on a 320 px phone", async ({ page, net }) => {
  await net.replay("athens-search");
  await denyGps(page);
  await text200(page);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/athens/");
  await expect(page.locator("button.locate")).toBeVisible();
  expect(await rootFont(page)).toBe("32px");
  const find = page.locator(".find");
  await expect(find).toBeVisible();
  await expect(find.locator(".short")).toBeVisible();
  await expect(find.locator(".short")).toHaveText("Αναζήτηση");
  const bar = page.getByRole("navigation", { name: "Κύρια" });
  const near = bar.getByRole("button", { name: "Κοντά σου" });
  const favs = bar.getByRole("button", { name: "Αγαπημένα" });
  for (const b of [near, favs]) { await expect(b).toBeVisible(); expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44); }
  expect((await find.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await fits(page);
  await shot(page, "1-home-320-200");
  await page.setViewportSize({ width: 390, height: 844 });
  await normalText(page);
  await shot(page, "1-home-390");
});

test("2. stop card at 200%: fonts double, actions are 44 px, nothing is cut", async ({ page, net }) => {
  await setupStop(page, net);
  await denyGps(page);
  await text200(page);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/athens/stop/oasa-240039");
  await expect(page.locator(".eta.xl").first()).toBeVisible();
  expect(await rootFont(page)).toBe("32px");
  const card = page.locator("section.card");
  await expect(card).toBeVisible();
  await fits(page);
  await expect.poll(() => page.locator(".eta.xl").first().evaluate(el => getComputedStyle(el).fontSize)).toBe("56px");
  const chip = card.locator(".chip").first();
  await expect(chip).toBeVisible();
  expect(await chip.evaluate(el => getComputedStyle(el).fontSize)).toBe("28px");
  await inside(page.locator(".eta.xl").first(), card);
  await inside(chip, card);
  const targets: [Locator, string][] = [
    [page.locator("section.card header .bell"), "bell"],
    [page.locator("section.card header .starbtn"), "star"],
    [page.locator("section.card header .close"), "close"],
    [page.getByRole("button", { name: "Πώς πάω εκεί", exact: true }), "Πώς πάω εκεί"],
    [page.getByRole("button", { name: "Ταξίδι από εδώ", exact: true }), "Ταξίδι από εδώ"],
  ];
  for (const [loc, label] of targets) {
    await atLeast(loc, 44, 44);
    await loc.click({ trial: true });
    expect(label).toBeTruthy();
  }
  await shot(page, "4-stop-320-200");
});

test("3. search «συνταγμα» at 200%: fits, scrolls to the end with close in view", async ({ page, net }) => {
  await net.replay("athens-search");
  await denyGps(page);
  await text200(page);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/athens/");
  await expect(page.locator("button.locate")).toBeVisible();
  expect(await rootFont(page)).toBe("32px");
  await page.locator(".find").click();
  const dialog = page.getByRole("dialog", { name: "Αναζήτηση" });
  await expect(dialog).toBeVisible();
  await page.getByLabel("Αναζήτηση γραμμής, στάσης ή μέρους").fill("συνταγμα");
  await expect(dialog.getByRole("button", { name: /Όλες οι στάσεις/ })).toBeVisible();
  await fits(page);
  const tabs = dialog.locator(".seg button");
  await expect(tabs).toHaveCount(4);
  for (const tab of await tabs.all()) await atLeast(tab, 0, 44);
  await atLeast(dialog.locator(".clear"), 44, 44);
  await atLeast(dialog.locator(".x"), 44, 44);
  await atLeast(dialog.locator("#search-results .star").first(), 44, 44);
  await shot(page, "5-search-320-200");
  // At 200% the whole modal scrolls: the end stays reachable, the sticky close remains in view.
  const modal = dialog.locator(".modal");
  await modal.evaluate(el => { el.scrollTop = el.scrollHeight; });
  const inViewport = async (loc: Locator) => {
    const b = await loc.boundingBox();
    return !!b && b.y >= -1 && b.y + b.height <= 641 && b.x >= -1 && b.x + b.width <= 321;
  };
  const lastStops = dialog.getByRole("button", { name: /Όλες οι στάσεις/ }).last();
  await expect.poll(() => inViewport(lastStops)).toBe(true);
  await expect.poll(() => inViewport(dialog.locator(".x"))).toBe(true);
  await dialog.locator(".x").click();
  await expect(page.getByRole("dialog", { name: "Αναζήτηση" })).toHaveCount(0);
  // The same search at 390 px, 100%.
  await page.setViewportSize({ width: 390, height: 844 });
  await normalText(page);
  await page.locator(".find").click();
  await page.getByLabel("Αναζήτηση γραμμής, στάσης ή μέρους").fill("συνταγμα");
  await expect(page.getByRole("dialog", { name: "Αναζήτηση" }).getByRole("button", { name: /Όλες οι στάσεις/ })).toBeVisible();
  await shot(page, "5-search-390");
});

test("4. planner at 200% on a 320 px phone: cards and steps fit, buttons are 44 px", async ({ page, net }) => {
  await net.replay("athens-trip");
  await denyGps(page);
  await text200(page);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(`/athens/?from=37.97625,23.73625&to=38.07375,23.80875&fn=${encodeURIComponent("Σύνταγμα")}&tn=${encodeURIComponent("Κηφισιά")}`);
  const cards = page.locator(".cards .card");
  await expect(cards).toHaveCount(3);
  expect(await rootFont(page)).toBe("32px");
  const trip = page.locator(".trip");
  await expect(trip).toBeVisible();
  await fits(page);
  for (const name of ["Κλείσιμο διαδρομής", "Σύμπτυξη"]) await atLeast(page.getByRole("button", { name, exact: true }), 44, 44);
  await atLeast(page.getByRole("button", { name: "Καθαρισμός", exact: true }), 44, 44);
  await atLeast(page.getByRole("button", { name: /Αντιστροφή/ }), 44, 44);
  const modes = trip.locator(".modes button");
  await expect(modes).toHaveCount(4);
  for (const m of await modes.all()) await atLeast(m, 44, 44);
  await shot(page, "6-planner-320-200");
  await cards.first().click();
  const steps = page.getByRole("list", { name: "Βήματα" });
  await expect(steps).toBeVisible();
  await fits(page);
  await shot(page, "7-planner-steps-320-200");
  // The same states at 390 px, 100%.
  await page.getByRole("button", { name: "Όλες οι διαδρομές", exact: true }).click();
  await expect(cards).toHaveCount(3);
  await page.setViewportSize({ width: 390, height: 844 });
  await normalText(page);
  await shot(page, "6-planner-390");
  await cards.first().click();
  await expect(steps).toBeVisible();
  await shot(page, "7-planner-steps-390");
});

const PIN = {
  type: "FeatureCollection",
  features: [{
    type: "Feature",
    geometry: { type: "Point", coordinates: [23.7347, 37.9757] },
    properties: { name: "Πλατεία Συντάγματος", city: "Αθήνα", osm_key: "place", osm_value: "square" },
  }],
};

test("5. «Κοντά σου» on a pin at 200% fits; × and «Η θέση μου» are 44 px", async ({ page, net }) => {
  await net.replay("athens-search");
  await denyGps(page);
  await text200(page);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/athens/");
  await expect(page.locator("button.locate")).toBeVisible();
  expect(await rootFont(page)).toBe("32px");
  const bar = page.getByRole("navigation", { name: "Κύρια" });
  await bar.getByRole("button", { name: "Κοντά σου" }).click();
  await expect(page.getByRole("heading", { name: "Κοντά σου" })).toBeVisible();
  await expect(page.locator("section.card").getByRole("button", { name: "Στάσεις και οχήματα στην περιοχή", exact: true })).toBeVisible();
  await fits(page);
  await shot(page, "2-nearby-denied-320-200");
  net.answer(geocoder, PIN);
  await page.getByLabel("Αναζήτηση περιοχής").fill("Σύνταγμα");
  const hit = page.getByRole("button", { name: /Πλατεία Συντάγματος/ }).first();
  await expect(hit).toBeVisible();
  await hit.click();
  await expect(page.getByRole("heading", { name: "Κοντά στην πινέζα" })).toBeVisible();
  await fits(page);
  const sheet = page.locator("section.card");
  await atLeast(sheet.locator(".close"), 44, 44);
  await atLeast(sheet.getByRole("button", { name: "Η θέση μου", exact: true }), 44, 44);
  await shot(page, "3-nearby-list-320-200");
  await page.setViewportSize({ width: 390, height: 844 });
  await normalText(page);
  await shot(page, "3-nearby-list-390");
  // Back to «Κοντά σου» without a position: the geolocation error clears the pin and the denied branch shows.
  await sheet.getByRole("button", { name: "Η θέση μου", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Κοντά σου" })).toBeVisible();
  await shot(page, "2-nearby-denied-390");
});

test("6. at 390×844 and 100% the look is unchanged", async ({ page, net }) => {
  await setupStop(page, net);
  await denyGps(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/athens/stop/oasa-240039");
  await expect(page.locator(".eta.xl").first()).toBeVisible();
  expect(await rootFont(page)).toBe("16px");
  expect(await page.evaluate(() => getComputedStyle(document.body).fontSize)).toBe("14px");
  expect(await page.locator(".eta.xl").first().evaluate(el => getComputedStyle(el).fontSize)).toBe("28px");
  const title = page.locator("section.card header h2");
  await expect(title).toBeVisible();
  expect(await title.evaluate(el => getComputedStyle(el).fontSize)).toBe("22px");
  await shot(page, "4-stop-390");
});
