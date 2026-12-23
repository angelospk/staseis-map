// The smart home card (web#107): «Πάμε δουλειά» on a weekday morning at home, «Γυρνάς σπίτι» away,
// next bus of a favourite stop, or «Πού είναι το σπίτι σου;» without Home and favourites.
import type { Page } from "@playwright/test";
import { expect, test } from "./net";

const PLAN = /transit\.haroldpoi\.dev\/v2\/plan\?/;

const savedPlaces = (page: Page, places: { kind: string; label: string; lat: number; lon: number }[]) =>
  page.addInitScript(p => localStorage.setItem("places.v1.athens", JSON.stringify(p.map(x => ({
    kind: x.kind, place: { label: x.label, pts: [[x.lat, x.lon]], lines: [] },
  })))), places);

const emptyIndex = (page: Page) =>
  page.route("**/trips.json", r => r.fulfill({ json: { v: "smart-home", s: [], l: {} } }));

// The located map zooms past the recorded tiles: answer its fonts and vehicle tiles so the recording stays quiet.
const quietMap = (page: Page, now: number) => {
  void page.route(/tiles\.openfreemap\.org\/fonts\//, r => r.fulfill({ status: 200, contentType: "application/x-protobuf", body: Buffer.alloc(0) }));
  void page.route(/\/v1\/vehicles\/tiles\//, r => r.fulfill({ json: { updated_at: now, next_update_at: now + 20, vehicles: [] } }));
};

// A weekday morning in Athens (2026-12-09 is a Wednesday): 06:00 UTC = 08:00 EET.
const morning = () => new Date("2026-12-09T06:00:00Z");
const at = async (page: Page, iso: string) => {
  await page.clock.setFixedTime(new Date(iso));
};

const plan = (now: number) => ({
  service_day: "2026-12-09", from: { lat: 37.98, lon: 23.73 }, to: { lat: 37.99, lon: 23.74 },
  after: now, last: true, walk_only: null, sources: [],
  lines: { "oasa:122": { id: "oasa:122", mode: "bus", label: "122", name: "Ομόνοια - Σύνταγμα", name_en: null, color: "#3b5bdb", text_color: "#ffffff", source: "oasa" } },
  stops: {
    "oasa:s1": { id: "oasa:s1", name: "Ομόνοια", name_en: null, lat: 37.98, lon: 23.73, modes: ["bus"], lines: ["oasa:122"], source: "oasa" },
    "oasa:s2": { id: "oasa:s2", name: "Σύνταγμα", name_en: null, lat: 37.99, lon: 23.74, modes: ["bus"], lines: ["oasa:122"], source: "oasa" },
  },
  itineraries: [{
    depart_at: now + 300, arrive_at: now + 1380, duration_s: 1080, transfers: 0, walk_m: 320, modes: ["bus"],
    legs: [
      { kind: "walk", from: { stop: null, lat: 37.98, lon: 23.73 }, to: { stop: "oasa:s1", lat: 37.98, lon: 23.73 },
        depart_at: now + 300, arrive_at: now + 420, shape: [[37.98, 23.73], [37.98, 23.73]], distance_m: 320 },
      { kind: "ride", from: { stop: "oasa:s1", lat: 37.98, lon: 23.73 }, to: { stop: "oasa:s2", lat: 37.99, lon: 23.74 },
        depart_at: now + 480, arrive_at: now + 1320, shape: [[37.98, 23.73], [37.99, 23.74]], line: "oasa:122", mode: "bus", headsign: "ΣΥΝΤΑΓΜΑ", hops: 6 },
      { kind: "walk", from: { stop: "oasa:s2", lat: 37.99, lon: 23.74 }, to: { stop: null, lat: 37.99, lon: 23.74 },
        depart_at: now + 1320, arrive_at: now + 1380, shape: [[37.99, 23.74], [37.99, 23.74]], distance_m: 50 },
    ],
  }],
});

test("weekday morning at Home with Work shows «ΠΑΜΕ ΔΟΥΛΕΙΑ» with the next trip, and a tap plans it", async ({ page, context, net }) => {
  await net.replay("athens-search");
  await at(page, morning().toISOString());
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
  await emptyIndex(page);
  await quietMap(page, now);
  await savedPlaces(page, [
    { kind: "home", label: "Αθηνάς 12", lat: 37.98, lon: 23.73 },
    { kind: "work", label: "Γραφείο", lat: 37.99, lon: 23.74 },
  ]);
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 37.9802, longitude: 23.7301 });   // ~25 m from Home
  net.answer(PLAN, plan(now));
  net.answer(/\/v2\/stops\/oasa(?:%3A|:)s1(?:\?|$)/, {
    stop: { id: "oasa:s1", name: "Ομόνοια", lat: 37.98, lon: 23.73, modes: ["bus"], lines: ["oasa:122"], source: "oasa" },
    lines: [], arrivals: [],
  });
  const asked: string[] = [];
  page.on("request", r => { if (PLAN.test(r.url())) asked.push(r.url()); });
  await page.goto("/athens/");

  const card = page.getByRole("button", { name: /ΠΑΜΕ ΔΟΥΛΕΙΑ/ });
  await expect(card).toBeVisible();
  await expect(card).toContainText("Με το 122 από Ομόνοια");
  await expect(card).toContainText("φτάνεις 08:23 · 18′");
  await expect(card).toContainText("φύγε σε");
  await expect(card).toContainText("5′");
  // Both ends go as the middle of their ~250 m grid cell.
  expect(new URL(asked[0]).searchParams.get("from")).toBe("37.98125,23.73125");
  expect(new URL(asked[0]).searchParams.get("to")).toBe("37.99125,23.74125");

  // A tap opens the trip planner for this trip: my location → Work as its end.
  await card.click();
  await expect(page.getByRole("combobox", { name: "Από" })).toHaveValue("Η θέση μου");
  await expect(page.getByRole("combobox", { name: "Προς" })).toHaveValue("Δουλειά");
  await expect(page.getByRole("heading", { name: "Επόμενες διαδρομές" })).toBeVisible();
  expect(net.missing.filter(u => PLAN.test(u))).toEqual([]);
  expect(net.errors).toEqual([]);
});

test("an empty or walk-only plan shows its state instead of «Αναζήτηση…»", async ({ page, context, net }) => {
  await net.replay("athens-search");
  await at(page, morning().toISOString());
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
  await emptyIndex(page);
  await quietMap(page, now);
  await savedPlaces(page, [
    { kind: "home", label: "Αθηνάς 12", lat: 37.98, lon: 23.73 },
    { kind: "work", label: "Γραφείο", lat: 37.99, lon: 23.74 },
  ]);
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 37.9802, longitude: 23.7301 });
  const base = plan(now);
  net.answer(PLAN, { ...base, itineraries: [] });
  await page.goto("/athens/");

  const card = page.getByRole("button", { name: /ΠΑΜΕ ΔΟΥΛΕΙΑ/ });
  await expect(card).toBeVisible();
  await expect(card).toContainText("Καμία διαδρομή τώρα");
  await expect(card).not.toContainText("Αναζήτηση…");

  net.answer(PLAN, { ...base, itineraries: [], walk_only: { distance_m: 250, duration_s: 180 } });
  await page.reload();
  await expect(card).toBeVisible();
  await expect(card).toContainText("Με τα πόδια");
  await expect(card).toContainText("~3′");
  expect(net.errors).toEqual([]);
});

test("away from Home in the afternoon shows «ΓΥΡΝΑΣ ΣΠΙΤΙ» with the trip home", async ({ page, context, net }) => {
  await net.replay("athens-search");
  await at(page, "2026-12-09T12:00:00Z");   // 14:00 Athens
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
  await emptyIndex(page);
  await quietMap(page, now);
  await savedPlaces(page, [{ kind: "home", label: "Αθηνάς 12", lat: 37.98, lon: 23.73 }]);
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 37.9902, longitude: 23.7301 });   // ~1.1 km from Home
  net.answer(PLAN, plan(now));
  net.answer(/\/v2\/stops\/oasa(?:%3A|:)s1(?:\?|$)/, {
    stop: { id: "oasa:s1", name: "Ομόνοια", lat: 37.98, lon: 23.73, modes: ["bus"], lines: ["oasa:122"], source: "oasa" },
    lines: [], arrivals: [],
  });
  await page.goto("/athens/");

  const card = page.getByRole("button", { name: /ΓΥΡΝΑΣ ΣΠΙΤΙ/ });
  await expect(card).toBeVisible();
  await expect(card).toContainText("Με το 122 από Ομόνοια");
  await card.click();
  await expect(page.getByRole("combobox", { name: "Από" })).toHaveValue("Η θέση μου");
  await expect(page.getByRole("combobox", { name: "Προς" })).toHaveValue("Σπίτι");
  expect(net.missing.filter(u => PLAN.test(u))).toEqual([]);
  expect(net.errors).toEqual([]);
});

test("without Home and favourites the card asks where home is and opens the place search", async ({ page, context, net }) => {
  await net.replay("athens-search");
  await at(page, "2026-12-09T12:00:00Z");
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
  await emptyIndex(page);
  await quietMap(page, now);
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 37.9802, longitude: 23.7301 });
  await page.goto("/athens/");

  const card = page.getByRole("button", { name: /Πού είναι το σπίτι σου;/ });
  await expect(card).toBeVisible();
  await expect(card).toContainText("Αρκεί μια περιοχή. Μένει μόνο στη συσκευή σου.");
  await card.click();
  const dialog = page.getByRole("dialog", { name: "Αναζήτηση" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Πού είναι το σπίτι σου; Διάλεξε ένα αποτέλεσμα για να το αποθηκεύσω.");
  await expect(dialog.getByRole("searchbox", { name: "Αναζήτηση σπιτιού" })).toBeVisible();
  expect(net.missing.filter(u => PLAN.test(u))).toEqual([]);
  expect(net.errors).toEqual([]);
});

test("a favourite stop shows its next bus on both home sheets, and a tap opens it", async ({ page, net }) => {
  await net.replay("athens-search");
  await at(page, "2026-12-09T12:00:00Z");
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
  await page.route("**/trips.json", r => r.fulfill({ json: { v: "smart-home",
    s: [["ΣΥΝΤΑΓΜΑ", 37.97, 23.73, "9001"]], l: { "122": { a: [0] } } } }));
  await quietMap(page, now);
  await net.answer(/\/static\/v1\/lines\/122\.json$/, { id: "122", variants: {}, stops: {} });
  await savedPlaces(page, [{ kind: "home", label: "Αθηνάς 12", lat: 37.98, lon: 23.73 }]);
  await page.addInitScript(() => localStorage.setItem("fav.v2", JSON.stringify({
    stops: [{ id: "oasa:9001", name: "ΣΥΝΤΑΓΜΑ", lat: 37.97, lon: 23.73 }], lines: [],
  })));
  net.answer(/\/v2\/stops\/oasa(?:%3A|:)9001(?:\?|$)/, {
    stop: { id: "oasa:9001", name: "ΣΥΝΤΑΓΜΑ", lat: 37.97, lon: 23.73, modes: ["bus"], lines: ["122"], source: "oasa" },
    lines: [], arrivals: [],
  });
  net.answer(/\/v1\/stops\/9001(?:\?|$)/, {
    stop: { id: "9001", name: "ΣΥΝΤΑΓΜΑ", code: "009001", lat: 37.97, lon: 23.73 }, lines: ["122"], updated_at: now,
    arrivals: [{ line: "122", headsign: "Πειραιάς", variant: "a", vehicle: "v1", at: now + 240, position_at: now, eta_s: 240, delay_s: 0 }],
  });
  await page.goto("/athens/");

  // Favourites open the «Αγαπημένα» sheet on a return visit: the smart card is at its top.
  const favSheet = page.locator(".card.bar");
  await expect(favSheet.getByRole("heading", { name: "Αγαπημένα" })).toBeVisible();
  const card = favSheet.getByRole("button", { name: /ΑΠΟ ΣΥΝΤΑΓΜΑ/ });
  await expect(card).toBeVisible();
  await expect(card).toContainText("Το 122 → Πειραιάς");
  await expect(card).toContainText("4′");
  // And «Κοντά σου» shows the same card.
  await page.getByRole("navigation", { name: "Κύρια" }).getByRole("button", { name: "Κοντά σου" }).click();
  await expect(page.getByRole("heading", { name: "Κοντά σου" })).toBeVisible();
  const nearCard = page.locator(".card.bar").getByRole("button", { name: /ΑΠΟ ΣΥΝΤΑΓΜΑ/ });
  await expect(nearCard).toBeVisible();
  await nearCard.click();
  await expect(page.locator(".card").getByRole("heading", { name: /Σύνταγμα/ })).toBeVisible();
  expect(net.errors).toEqual([]);
});
