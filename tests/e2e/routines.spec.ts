// Pinned Home and Work routines (web#125): one row per saved place at the top of «Αγαπημένα», with its
// next departure or saved address, a Live/Πρόγραμμα badge, and a tap that opens the stop, the planner or
// the address search when the place is not set.
import type { Page } from "@playwright/test";
import { expect, geocoder, test } from "./net";

const favsButton = (page: Page) => page.getByRole("navigation", { name: "Κύρια" }).getByRole("button", { name: "Αγαπημένα", exact: true });

async function openFavourites(page: Page) {
  const favs = favsButton(page);
  if (await favs.getAttribute("aria-pressed") !== "true") await favs.click();
  await expect(page.getByRole("heading", { name: "Αγαπημένα" })).toBeVisible();
  return page.getByRole("region", { name: "Λεπτομέρειες" });
}

const feature = (name: string, coordinates: [number, number] = [23.7414, 37.9773]) => ({ type: "Feature",
  geometry: { type: "Point", coordinates }, properties: { name, city: "Αθήνα", osm_key: "place", osm_value: "square" } });

test("Ρουτίνες stands first with Home and Work rows, next departure, Live/Πρόγραμμα and opens the stop", async ({ page, net }) => {
  await net.replay("athens-line");
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
  await page.route("**/trips.json", r => r.fulfill({ json: { v: "2026-11-18",
    s: [["ΟΜΟΝΟΙΑ", 37.981, 23.73, "9001"], ["ΣΥΝΤΑΓΜΑ", 37.991, 23.74, "9002"]], l: { "040": { a: [0, 1] } } } }));
  await page.addInitScript(() => {
    localStorage.setItem("places.v1.athens", JSON.stringify([
      { kind: "home", place: { label: "Αθηνάς 12", pts: [[37.98, 23.73]], lines: [] } },
      { kind: "work", place: { label: "Γραφείο", pts: [[37.99, 23.74]], lines: [] } },
    ]));
    localStorage.setItem("fav.v2", JSON.stringify({
      stops: [
        { id: "oasa:9001", name: "ΟΜΟΝΟΙΑ", lat: 37.981, lon: 23.73 },
        { id: "oasa:9002", name: "ΣΥΝΤΑΓΜΑ", lat: 37.991, lon: 23.74 },
      ], lines: [],
    }));
  });
  net.answer(/\/v1\/stops\/9001(?:\?|$)/, {
    stop: { id: "9001", name: "ΟΜΟΝΟΙΑ", lat: 37.981, lon: 23.73 }, lines: ["040"],
    arrivals: [{ line: "040", headsign: "ΠΕΙΡΑΙΑΣ", variant: "a", vehicle: "42", at: now + 420, eta_s: 420, delay_s: 0, position_at: now }],
    updated_at: now,
  });
  net.answer(/\/v1\/stops\/9002(?:\?|$)/, {
    stop: { id: "9002", name: "ΣΥΝΤΑΓΜΑ", lat: 37.991, lon: 23.74 }, lines: ["040"], arrivals: [], updated_at: now,
  });
  // The accents come in their own chunk; here they land after the cards are drawn.
  await page.route(/\/assets\/accents-[^/]*\.js$/, async r => { await new Promise(ok => setTimeout(ok, 1500)); await r.continue(); });
  await page.goto("/athens/");

  const sheet = await openFavourites(page);
  await expect(sheet.locator("h3.sub").first()).toHaveText("Ρουτίνες");
  const home = sheet.locator('button.routine[data-place="home"]');
  const work = sheet.locator('button.routine[data-place="work"]');
  await expect(home).toBeVisible();
  await expect(work).toBeVisible();
  await expect(home.locator(".rtitle")).toHaveText("Σπίτι");
  await expect(work.locator(".rtitle")).toHaveText("Δουλειά");
  await expect(home.locator(".rsub")).toHaveText(/^040 → /);
  await expect(home.locator(".rsub")).not.toContainText("oasa:");
  await expect(home.locator(".rsub")).toContainText(/Ομόνοια|ΟΜΟΝΟΙΑ/);
  await expect(home.locator(".etachip")).toHaveText(/\d+′|τώρα/);
  await expect(home.locator(".conf")).toHaveText("Live");
  await expect(work.locator(".rsub")).toContainText(/Σύνταγμα|ΣΥΝΤΑΓΜΑ/);
  await expect(work.locator(".conf")).toHaveText("Πρόγραμμα");
  await expect(work.locator(".etachip")).toHaveCount(0);

  // The routines come above the other cards (smart card / starred stops).
  const order = await sheet.locator("h3.sub, button.routine, .smart, section.stop").evaluateAll(els =>
    els.map(e => e.matches("button.routine") ? `routine:${e.getAttribute("data-place")}` : e.classList.contains("smart") ? "smart" : e.tagName === "H3" ? `h:${e.textContent?.trim()}` : "stop"));
  expect(order.slice(0, 3)).toEqual(["h:Ρουτίνες", "routine:home", "routine:work"]);
  const firstStop = order.indexOf("h:Στάσεις") >= 0 ? order.indexOf("h:Στάσεις") : order.indexOf("stop");
  expect(order.indexOf("routine:work")).toBeLessThan(firstStop);
  if (order.includes("smart")) expect(order.indexOf("routine:work")).toBeLessThan(order.indexOf("smart"));

  await home.click();
  const stop = page.getByRole("region", { name: /^Στάση / });
  await expect(stop).toBeVisible();
  await expect(stop).toContainText("040");
  await expect(page).toHaveURL(/\/athens\/stop\/oasa-9001$/);
  expect(net.missing.filter(u => !/fonts|vehicles\/tiles/.test(u))).toEqual([]);
  expect(net.errors.filter(e => !e.includes("404"))).toEqual([]);
});

test("the departure shown decides the routine's Live badge, not a hidden timetable or expired row", async ({ page, net }) => {
  await net.replay("athens-line");
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
  await page.route("**/trips.json", r => r.fulfill({ json: { v: "2026-11-18",
    s: [["ΟΜΟΝΟΙΑ", 37.981, 23.73, "9001"]], l: { "040": { a: [0] } } } }));
  await page.addInitScript(() => {
    localStorage.setItem("places.v1.athens", JSON.stringify([
      { kind: "home", place: { label: "Αθηνάς 12", pts: [[37.98, 23.73]], lines: [] } },
    ]));
    localStorage.setItem("fav.v2", JSON.stringify({
      stops: [{ id: "oasa:9001", name: "ΟΜΟΝΟΙΑ", lat: 37.981, lon: 23.73 }], lines: [],
    }));
  });
  net.answer(/\/v1\/stops\/9001(?:\?|$)/, {
    stop: { id: "9001", name: "ΟΜΟΝΟΙΑ", lat: 37.981, lon: 23.73 }, lines: ["040"],
    arrivals: [
      // Expired with a stale fix and hidden from the rows, as is the timetable run: the shown bus is the live one.
      { line: "040", headsign: "ΠΕΙΡΑΙΑΣ", variant: "a", vehicle: "41", at: now - 120, eta_s: -120, delay_s: 0, position_at: now - 200, source: "live" },
      { line: "040", headsign: "ΠΕΙΡΑΙΑΣ", variant: "a", vehicle: "42", at: now + 120, eta_s: 120, delay_s: 0, position_at: now, source: "schedule" },
      { line: "040", headsign: "ΠΕΙΡΑΙΑΣ", variant: "a", vehicle: "43", at: now + 420, eta_s: 420, delay_s: 0, position_at: now, source: "live" },
    ],
    updated_at: now,
  });
  await page.goto("/athens/");

  const sheet = await openFavourites(page);
  const home = sheet.locator('button.routine[data-place="home"]');
  await expect(home.locator(".rsub")).toHaveText(/^040 → /);
  await expect(home.locator(".rsub")).not.toContainText("oasa:");
  await expect(home.locator(".etachip")).toHaveText(/\d+′|τώρα/);
  await expect(home.locator(".conf")).toHaveText("Live");
  expect(net.missing.filter(u => !/fonts|vehicles\/tiles/.test(u))).toEqual([]);
  expect(net.errors.filter(e => !e.includes("404"))).toEqual([]);
});

test("a rail stop shows its displayed timetable departure as Πρόγραμμα and its line label", async ({ page, net }) => {
  await net.replay("athens-line");
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
  await page.addInitScript(() => {
    localStorage.setItem("places.v1.athens", JSON.stringify([
      { kind: "home", place: { label: "Σύνταγμα", pts: [[37.991, 23.74]], lines: [] } },
    ]));
    localStorage.setItem("fav.v2", JSON.stringify({
      stops: [{ id: "stasy:συνταγμα-metro", name: "ΣΥΝΤΑΓΜΑ", lat: 37.991, lon: 23.74 }], lines: [],
    }));
  });
  const stop = { id: "stasy:συνταγμα-metro", name: "ΣΥΝΤΑΓΜΑ", name_en: "SYNTAGMA", lat: 37.991, lon: 23.74, modes: ["metro"], lines: [], source: "stasy" };
  const line = { id: "stasy:M2", mode: "metro", label: "M2", name: "M2", name_en: "M2", color: "#1122AA", text_color: "#ffffff", source: "stasy" };
  const arrival = (source: "timetable" | "live", inS: number) => ({
    line: "stasy:M2", stop: stop.id, headsign: "ΠΡΟΣ ΑΝΘΟΥΠΟΛΗ", at: now + inS, scheduled_at: now + inS, delay_s: null,
    source, run: source === "live" ? "r1" : null, vehicle: source === "live" ? "v1" : null, vehicle_label: null, platform: null, status: "",
  });
  net.answer(/\/v2\/stops\/stasy%3A[^/]*(?:\?|$)/i, {
    stop, lines: [line], arrivals: [arrival("timetable", 120), arrival("live", 600)], updated_at: now,
  });
  await page.goto("/athens/");

  const sheet = await openFavourites(page);
  const home = sheet.locator('button.routine[data-place="home"]');
  await expect(home.locator(".rsub")).toHaveText(/^M2 → /);
  await expect(home.locator(".rsub")).not.toContainText("stasy:");
  await expect(home.locator(".conf")).toHaveText("Πρόγραμμα");
  expect(net.missing.filter(u => !/fonts|vehicles\/tiles/.test(u))).toEqual([]);
  expect(net.errors.filter(e => !e.includes("404"))).toEqual([]);
});

test("a saved address without a near favourite stop shows its label and opens the planner", async ({ page, net }) => {
  await net.replay("athens-line");
  await page.addInitScript(() => {
    localStorage.setItem("places.v1.athens", JSON.stringify([
      { kind: "work", place: { label: "Γραφείο", pts: [[38.05, 23.85]], lines: [] } },
    ]));
  });
  await page.goto("/athens/");

  const sheet = await openFavourites(page);
  const home = sheet.locator('button.routine[data-place="home"]');
  const work = sheet.locator('button.routine[data-place="work"]');
  await expect(home.locator(".rsub")).toHaveText("Όρισε διεύθυνση");
  await expect(work.locator(".rsub")).toHaveText("Γραφείο");
  await expect(work).toContainText("Live");

  await work.click();
  await expect(page.getByRole("combobox", { name: "Προς" })).toHaveValue("Δουλειά");
  await expect(page.getByRole("heading", { name: "Αγαπημένα" })).toHaveCount(0);
  expect(net.missing.filter(u => !/fonts|vehicles\/tiles/.test(u))).toEqual([]);
  expect(net.errors.filter(e => !e.includes("404"))).toEqual([]);
});

test("without a saved place each routine offers to set one, and the Work search saves it", async ({ page, net }) => {
  await net.replay("athens-line");
  net.answer(geocoder, { features: [feature("Πλατεία Κολωνακίου")] });
  await page.goto("/athens/");

  const sheet = await openFavourites(page);
  const home = sheet.locator('button.routine[data-place="home"]');
  const work = sheet.locator('button.routine[data-place="work"]');
  await expect(home.locator(".rsub")).toHaveText("Όρισε διεύθυνση");
  await expect(work.locator(".rsub")).toHaveText("Όρισε διεύθυνση");

  await home.click();
  let dialog = page.getByRole("dialog", { name: "Αναζήτηση" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Πού είναι το σπίτι σου; Διάλεξε ένα αποτέλεσμα για να το αποθηκεύσω.");
  await expect(dialog.getByRole("searchbox", { name: "Αναζήτηση σπιτιού" })).toBeVisible();
  await dialog.getByRole("button", { name: "Κλείσιμο" }).click();
  await expect(dialog).toHaveCount(0);

  await work.click();
  dialog = page.getByRole("dialog", { name: "Αναζήτηση" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Πού είναι η δουλειά σου; Διάλεξε ένα αποτέλεσμα για να το αποθηκεύσω.");
  const box = dialog.getByRole("searchbox", { name: "Αναζήτηση δουλειάς" });
  await box.fill("Κολωνάκι");
  await dialog.getByRole("button", { name: /Πλατεία Κολωνακίου/ }).first().click();
  await expect.poll(async () => page.evaluate(() => JSON.parse(localStorage.getItem("places.v1.athens") ?? "[]")
    .map((s: { kind: string }) => s.kind))).toEqual(["work"]);
});
