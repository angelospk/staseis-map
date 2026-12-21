// Same-name stops on opposite sides of a street: the nearer stop must not own both boards.
import { expect, geocoder, test } from "./net";

const sides = [
  { id: "10179", code: "010179", lat: 37.98832, to: "Μουσείο", other: "230" },
  { id: "60617", code: "060617", lat: 37.98872, to: "Κέντρο", other: "Α7" },
];
const lon = 23.74753;
const index = {
  v: "nearby-platforms", s: sides.map(s => ["ΙΠΠΟΚΡΑΤΟΥΣ", s.lat, lon, s.id]),
  l: { "025": { a: [0], b: [1] }, "230": { a: [0] }, "Α7": { b: [1] } },
};

test.beforeEach(async ({ page, net }) => {
  await net.replay("athens-search");
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
  await page.route("**/trips.json", r => r.fulfill({ json: {
    ...index, d: { n: sides.map(s => s.to), s: [[180, 0], [0, 1]] },
  } }));
  for (const [i, s] of sides.entries()) {
    const stop = { id: s.id, name: "ΙΠΠΟΚΡΑΤΟΥΣ", lat: s.lat, lon };
    const at = now + (i + 1) * 300;
    net.answer(new RegExp(`/v2/stops/oasa(?:%3A|:)${s.id}(?:\\?|$)`), {
      stop: { ...stop, id: "oasa:" + s.id }, arrivals: [{
        line: "oasa:025", stop: "oasa:" + s.id, headsign: s.to, at, source: "live", delay_s: 0,
      }],
    });
    net.answer(new RegExp(`/v1/stops/${s.id}(?:\\?|$)`), {
      stop: { ...stop, code: s.code }, lines: ["025", s.other], updated_at: now,
      arrivals: [{ line: "025", headsign: s.to, variant: i ? "b" : "a", vehicle: "v" + i,
        at, position_at: now, eta_s: at - now, delay_s: 0 }],
    });
  }
});

test("Κοντά σου keeps opposite 025 arrivals separate and opens the farther board", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: sides[0].lat, longitude: lon });
  await page.goto("/athens/");
  const boards = page.locator("section.stop:not(.rail)");
  await expect(boards.locator(".row")).toHaveCount(2);
  await expect(boards).toHaveCount(2);
  for (const [i, s] of sides.entries()) {
    const side = boards.nth(i);
    await expect(side.locator(".row")).toHaveCount(1);
    await expect(side.locator(".row")).toContainText(s.to);
    await expect(side.locator(".chips")).toHaveText(s.other);
    await expect(side.locator(".name")).toContainText(s.to);
  }
  await boards.nth(1).locator(".name").click();
  await expect(page).toHaveURL(/oasa-60617/);
  const card = page.locator("section.card");
  await expect(card.locator(".code b")).toHaveText("060617");
  await expect(card.locator(".to").first()).toContainText("Κέντρο");
  await expect(card.locator(".to", { hasText: "Μουσείο" })).toHaveCount(0);
});

test("an empty board and missing directions never borrow from the opposite stop", async ({ page, context, net }) => {
  await page.route("**/trips.json", r => r.fulfill({ json: index }));
  net.answer(/\/v2\/stops\/oasa(?:%3A|:)60617/, { stop: { id: "oasa:60617" }, arrivals: [] });
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: sides[0].lat, longitude: lon });
  await page.goto("/athens/");
  const boards = page.locator("section.stop:not(.rail)");
  await expect(boards.first().locator(".row")).toContainText("Μουσείο");
  await expect(boards.nth(1)).toContainText("Καμία άφιξη τώρα.");
  await expect(boards.nth(1).locator(".row")).toHaveCount(0);
  await expect(boards.locator(".toward")).toHaveCount(0);
  await boards.nth(1).locator(".name").click();
  await expect(page).toHaveURL(/oasa-60617/);
});

test("the place card offers each side with its own lines and destination", async ({ page, net }) => {
  net.answer(geocoder, { type: "FeatureCollection", features: [{
    type: "Feature", geometry: { type: "Point", coordinates: [lon, sides[0].lat] },
    properties: { name: "Πλατεία Κολωνακίου", city: "Αθήνα", osm_key: "place", osm_value: "square" },
  }] });
  await page.goto("/athens/");
  await page.getByRole("button", { name: /Στάση, γραμμή ή μέρος/ }).click();
  await page.getByLabel("Αναζήτηση γραμμής, στάσης ή μέρους").fill("Κολωνάκι");
  await page.getByRole("button", { name: /Πλατεία Κολωνακίου/ }).first().click();
  const stops = page.locator(".near button.stop");
  await expect(stops).toHaveCount(2);
  const second = stops.filter({ hasText: "Κέντρο" });
  await expect(second).toContainText("Α7");
  await expect(second).not.toContainText("230");
  await second.click();
  await expect(page).toHaveURL(/oasa-60617/);
  await expect(page.locator(".code b")).toHaveText("060617");
});

test("area search pins the result and opens nearby arrivals without GPS", async ({ page, net }) => {
  net.answer(geocoder, { type: "FeatureCollection", features: [{
    type: "Feature", geometry: { type: "Point", coordinates: [lon, sides[0].lat] },
    properties: { name: "Ιπποκράτους", city: "Αθήνα", osm_key: "highway", osm_value: "residential" },
  }] });
  await page.goto("/athens/");
  await page.getByLabel("Αναζήτηση περιοχής").fill("Ιπποκράτους");
  await page.getByRole("button", { name: /Ιπποκράτους/ }).first().click();
  await expect(page.locator(".stop-pin")).toBeVisible();
  await expect(page.locator("section.stop:not(.rail) .row")).toHaveCount(2);
  await expect(page.locator(".me")).toHaveCount(0);
  await page.clock.runFor(1500);
  const marker = (await page.locator(".stop-pin").boundingBox())!;
  const sheet = (await page.locator(".card.bar").boundingBox())!;
  expect(marker.y + marker.height).toBeLessThan(sheet.y);
  expect(marker.y).toBeGreaterThan(0);
});
