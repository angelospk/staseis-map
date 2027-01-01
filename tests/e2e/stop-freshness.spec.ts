// How fresh a stop card's times are: one label over the rows («Ζωντανά», «Πρόγραμμα», «Χωρίς σύνδεση»…) and the age of
// an old GPS fix in its row. SHOT_DIR=<dir> also saves each state as a phone screenshot.
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "./net";

const BOARD = /\/v1\/stops\/240039(?:\?|$)/;
type Net = { replay(n: string): Promise<void>; edit(m: RegExp, f: (b: any) => any): void; fail(m: RegExp): void; hold(m: RegExp): () => void };
type Bus = { headsign: string; inS: number; age: number; extra?: object };

const FRESH: Bus = { headsign: "ΑΛΦΑ", inS: 310, age: 20 };
const OLD: Bus = { headsign: "ΒΗΤΑ", inS: 490, age: 190 };
const OLD_LATE: Bus = { headsign: "ΓΑΜΜΑ", inS: 700, age: 190, extra: { delay_s: 240 } };

async function open(page: Page, net: Net, buses: Bus[], board: object = {}) {
  await net.replay("athens-910");
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
  const serve = () => net.edit(BOARD, b => ({ ...b, updated_at: now, usual: [], arrivals: buses.map(({ headsign, inS, age, extra }) => ({
    ...b.arrivals[0], headsign, variant: "", vehicle: headsign, eta_s: inS, at: now + inS, delay_s: 0, source: "live", trip_id: "t",
    stops_away: 4, distance_m: 1500, position_at: age ? now - age : 0, at_low: undefined, at_high: undefined, ...extra })), ...board }));
  serve();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/athens/stop/oasa-240039");
  return serve;
}
const card = (page: Page) => page.getByRole("region", { name: /^Στάση / });
const label = (page: Page) => card(page).locator(".fresh").getByRole("status");
const row = (page: Page, headsign: string) => card(page).getByRole("list", { name: "Επόμενα λεωφορεία" }).getByRole("listitem")
  .filter({ has: page.getByTitle(headsign) }).getByRole("button").first();
async function shot(page: Page, name: string) {
  if (process.env.SHOT_DIR) await page.screenshot({ path: join(process.env.SHOT_DIR, `${name}.png`) });
}

test("a fresh bus is live, an old GPS fix says its age and has no live plate", async ({ page, net }) => {
  await open(page, net, [FRESH, OLD, OLD_LATE]);
  await expect(row(page, "ΑΛΦΑ").locator(".eta")).toHaveText(/5′/);
  await shot(page, "1-live-and-old-gps");
  await expect(label(page)).toHaveText("Ζωντανά");
  await expect(row(page, "ΑΛΦΑ").locator(".mid small")).toHaveText("στην ώρα του · 4 στάσεις πριν");
  await expect(row(page, "ΑΛΦΑ").locator(".eta")).toHaveClass(/plate/);
  await expect(row(page, "ΒΗΤΑ").locator(".mid small")).toHaveText("Θέση πριν 3′ · 4 στάσεις πριν");
  await expect(row(page, "ΒΗΤΑ").locator(".eta")).not.toHaveClass(/plate/);
  await expect(row(page, "ΒΗΤΑ").locator(".eta .digits")).toHaveText("~8′");
  await expect(row(page, "ΓΑΜΜΑ").locator(".mid small")).toHaveText("αργεί 4′ · Θέση πριν 3′");
  expect(await card(page).evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("only old fixes: the board is an estimate, not live", async ({ page, net }) => {
  await open(page, net, [OLD]);
  await expect(label(page)).toHaveText("Εκτίμηση");
});

test("only estimated rows: the board is an estimate, never live", async ({ page, net }) => {
  await open(page, net, [{ headsign: "ΑΛΦΑ", inS: 310, age: 20, extra: { trip_id: null, scheduled: null } }]);
  await expect(row(page, "ΑΛΦΑ").locator(".mid small")).toContainText("εκτίμηση");
  await expect(row(page, "ΑΛΦΑ").locator(".eta .digits")).toHaveText("~5′");
  await expect(label(page)).toHaveText("Εκτίμηση");
});

test("a cached board with rows is an estimate with its time while it refreshes", async ({ page, net }) => {
  await open(page, net, [FRESH]);
  await expect(label(page)).toHaveText("Ζωντανά");
  const release = net.hold(BOARD);
  await page.reload();
  await expect(row(page, "ΑΛΦΑ")).toBeVisible();
  await expect(label(page)).toHaveText("Εκτίμηση");
  await expect(card(page).locator(".fresh")).toContainText(/στοιχεία από \d\d:\d\d/);
  release();
  await expect(label(page)).toHaveText("Ζωντανά");
});

test("no bus yet: the board says it is the timetable", async ({ page, net }) => {
  await open(page, net, [{ headsign: "ΑΛΦΑ", inS: 900, age: 0, extra: { source: "schedule", vehicle: "", stops_away: null, distance_m: null } }]);
  await expect(card(page).getByText(/^Κατά πρόγραμμα/)).toBeVisible();
  await shot(page, "3-timetable");
  await expect(label(page)).toHaveText("Πρόγραμμα");
});

test("a line with no poll yet: the rows show and the board says more is loading", async ({ page, net }) => {
  await open(page, net, [FRESH], { warming: true });
  await expect(row(page, "ΑΛΦΑ")).toBeVisible();
  await shot(page, "4-still-loading");
  await expect(label(page)).toHaveText("Φορτώνουν ακόμη");
});

test("offline: the card says so and nothing on it looks live; back online it is live again", async ({ page, net, context }) => {
  const serve = await open(page, net, [FRESH, OLD]);
  await expect(row(page, "ΑΛΦΑ").locator(".eta")).toHaveClass(/plate/);
  net.fail(BOARD);
  await context.setOffline(true);
  await page.clock.fastForward(20_001);
  await page.waitForTimeout(300);
  await shot(page, "2-offline");
  await expect(label(page)).toHaveText("Χωρίς σύνδεση");
  await expect(card(page).locator(".fresh")).toContainText(/στοιχεία από \d\d:\d\d/);
  await expect(card(page).locator(".eta.plate")).toHaveCount(0);
  await expect(row(page, "ΑΛΦΑ").locator(".mid small")).toHaveText(/^Θέση πριν \d+[″′]$/);
  serve();
  await context.setOffline(false);
  await expect(label(page)).toHaveText("Ζωντανά");
});
