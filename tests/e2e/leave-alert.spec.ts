// «Φύγε εγκαίρως» (web#123): from a stop card's alert sheet the rider picks leave mode, gets the walk from
// their location (or a saved fallback), the margin and countdown, creates the leave alert, and the stop card
// shows its leave wording; without a location fix the walk can be typed by hand.
import type { Page } from "@playwright/test";
import { expect, test } from "./net";

const BEFORE = [37.975, 23.735] as const;
const STOP = [37.98832, 23.74753] as const;   // ΙΠΠΟΚΡΑΤΟΥΣ
const AFTER = [37.999, 23.758] as const;
const MY_POS = { latitude: 37.989, longitude: 23.748 };   // ~86 m from the stop: 2 min on foot

const TRIPS = {
  v: "2026-11-18",
  s: [
    ["ΠΡΙΝ", BEFORE[0], BEFORE[1], "10000"],
    ["ΙΠΠΟΚΡΑΤΟΥΣ", STOP[0], STOP[1], "10179"],
    ["ΠΕΙΡΑΙΑΣ", AFTER[0], AFTER[1], "20000"],
  ],
  l: { "040": { a: [0, 1, 2] } },
};

// The line the page adds for the in-page leave alert: a bus before the boarding stop, ~9 min away.
const statics = (now: number) => ({
  id: "040",
  variants: { a: { headsign: "ΠΕΙΡΑΙΑΣ", direction: 0, shape: [BEFORE, STOP], stops: ["S0", "S1"] } },
  stops: {
    S0: { name: "ΠΡΙΝ", lat: BEFORE[0], lon: BEFORE[1] },
    S1: { name: "ΙΠΠΟΚΡΑΤΟΥΣ", lat: STOP[0], lon: STOP[1] },
  },
  updated_at: now,
});

const live = (now: number) => ({
  line: "040", updated_at: now, next_update_at: now + 20,
  vehicles: [{
    id: "42", lat: BEFORE[0], lon: BEFORE[1], bearing: 45, position_at: now - 20, route_code: "a",
    variant: "a", trip_id: "t1", trip_label: "18:50", delay_s: 0, next_stop_id: "S1", speed: 3.5,
  }],
});

async function stopWithBoard(page: Page, net: { answer(match: RegExp, body: unknown, status?: number): void }, now: number) {
  await page.route("**/trips.json", r => r.fulfill({ json: TRIPS }));
  net.answer(/\/v1\/stops\/10179(?:\?|$)/, {
    stop: { id: "10179", name: "ΙΠΠΟΚΡΑΤΟΥΣ", lat: STOP[0], lon: STOP[1], code: "10179" },
    lines: ["040"],
    arrivals: [{ line: "040", headsign: "ΠΕΙΡΑΙΑΣ", variant: "a", vehicle: "42", at: now + 600, eta_s: 600, delay_s: 0, position_at: now }],
    updated_at: now,
  });
  await page.goto("/athens/stop/oasa-10179");
  const card = page.getByRole("region", { name: /^Στάση / });
  await expect(card).toBeVisible();
  await expect(card.locator('ul[aria-label="Επόμενα λεωφορεία"]')).toContainText("040");
}

async function openLeaveForm(page: Page) {
  await page.getByRole("button", { name: /^Ειδοποίηση άφιξης για το 040/ }).click();
  const sheet = page.getByRole("dialog", { name: /Ειδοποίησέ με στο / });
  await expect(sheet).toBeVisible();
  await sheet.getByRole("button", { name: "Φύγε εγκαίρως" }).click();
  await expect(sheet.getByRole("button", { name: "Χρήση της θέσης μου" })).toBeVisible();
  return sheet;
}

test("leave alert takes the walk from the location, shows countdown and margin, and sets leave wording", async ({ page, net }) => {
  await page.addInitScript(pos => {
    navigator.geolocation.getCurrentPosition = ok => ok({
      coords: { ...pos, accuracy: 10, heading: null, speed: null }, timestamp: Date.now(),
    } as GeolocationPosition);
  }, MY_POS);
  await net.replay("athens-line");
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
  net.answer(/static\/v1\/lines\/040\.json$/, statics(now));
  net.answer(/transit\.haroldpoi\.dev\/v1\/lines\/040(?:\?|$)/, live(now));
  await stopWithBoard(page, net, now);

  const sheet = await openLeaveForm(page);
  await sheet.getByRole("button", { name: "Χρήση της θέσης μου" }).click();
  await expect(sheet.locator(".walkval")).toHaveText("2′");
  await expect(sheet.locator(".countdown")).toHaveText("Φύγε σε 5′");
  await expect(sheet.locator(".leave-sub")).toContainText("περπάτημα 2′");
  await expect(sheet.locator(".leave-sub")).toContainText(/Ιπποκράτους/);
  await expect(sheet.getByRole("button", { name: "3′ πριν" })).toHaveAttribute("aria-pressed", "true");
  await expect(sheet.getByRole("button", { name: "1′ πριν" })).toBeVisible();
  await expect(sheet.getByRole("button", { name: "5′ πριν" })).toBeVisible();
  await expect(sheet.getByRole("button", { name: "10′ πριν" })).toBeVisible();
  await expect(sheet).toContainText("Αν το λεωφορείο αργήσει");

  await sheet.getByRole("button", { name: "5′ πριν" }).click();
  await expect(sheet.locator(".countdown")).toHaveText("Φύγε σε 3′");
  await sheet.getByRole("button", { name: "Ένα λεπτό περισσότερο" }).click();
  await expect(sheet.locator(".walkval")).toHaveText("3′");
  await expect(sheet.locator(".countdown")).toHaveText("Φύγε σε 2′");
  await sheet.getByRole("button", { name: "Ένα λεπτό λιγότερο" }).click();
  await expect(sheet.locator(".countdown")).toHaveText("Φύγε σε 3′");

  // The countdown ticks with the server clock, then follows a refreshed prediction while the sheet stays open.
  await page.clock.fastForward(60_000);
  await expect(sheet.locator(".countdown")).toHaveText("Φύγε σε 2′");
  net.answer(/\/v1\/stops\/10179(?:\?|$)/, {
    stop: { id: "10179", name: "ΙΠΠΟΚΡΑΤΟΥΣ", lat: STOP[0], lon: STOP[1], code: "10179" },
    lines: ["040"],
    arrivals: [{ line: "040", headsign: "ΠΕΙΡΑΙΑΣ", variant: "a", vehicle: "42", at: now + 900, eta_s: 900, delay_s: 0, position_at: now }],
    updated_at: now,
  });
  await page.clock.fastForward(20_000);
  await expect(sheet.locator(".countdown")).toHaveText("Φύγε σε 7′");

  const tg = sheet.getByRole("link", { name: "ή στο Telegram" });
  await expect(tg).toHaveAttribute("href", /^https:\/\/t\.me\/oasa_bus_bot\?start=5/);

  await sheet.getByRole("button", { name: "Πες μου πότε να φύγω" }).click();
  await expect(page.getByRole("dialog", { name: /Ειδοποίησέ με στο / })).toHaveCount(0);

  // The leave alert is set in the page for the line, and its state shows the live leave countdown.
  const card = page.getByRole("region", { name: /^Στάση / });
  await expect(card.locator("p.on")).toContainText("Ειδοποίηση: 040");
  await expect(card.locator("p.on")).toContainText(/Φύγε σε \d+′|Φύγε τώρα/);
  expect(net.errors.filter(e => !e.includes("404"))).toEqual([]);
});

test("without a location fix the leave form uses the saved walk and says so", async ({ page, net }) => {
  await page.addInitScript(() => {
    localStorage.setItem("alertWalkMin", "5");
    navigator.geolocation.getCurrentPosition = (_ok, err) => err?.({
      code: 1, message: "denied", PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3,
    } as GeolocationPositionError);
  });
  await net.replay("athens-line");
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
  await stopWithBoard(page, net, now);

  const sheet = await openLeaveForm(page);
  await sheet.getByRole("button", { name: "Χρήση της θέσης μου" }).click();
  await expect(sheet.getByRole("status")).toHaveText("Δεν βρέθηκε η θέση σου (άδεια ή GPS). Βάλε τον χρόνο περπατήματος με το χέρι.");
  await expect(sheet.locator(".walkval")).toHaveText("5′");
  await expect(sheet.locator(".countdown")).toHaveText("Φύγε σε 2′");
  await sheet.getByRole("button", { name: "Ένα λεπτό περισσότερο" }).click();
  await expect(sheet.locator(".walkval")).toHaveText("6′");
  await expect(sheet.locator(".countdown")).toHaveText("Φύγε σε 1′");
  await sheet.getByRole("button", { name: "10′ πριν" }).click();
  await expect(sheet.locator(".countdown")).toHaveText(/Φύγε τώρα|μάλλον δεν προλαβαίνεις/);
  await expect(sheet.getByRole("button", { name: "Πες μου πότε να φύγω" })).toBeEnabled();
});
