// The trip planner (web#87), on recorded answers (tests/e2e/net.ts): Σύνταγμα → Κηφισιά in Athens, timed trips
// from /v2/plan as cards, a trip step by step, later trips, and the lines without times only when /v2/plan fails.
import type { Page } from "@playwright/test";
import { expect, test, geocoder } from "./net";

const PLAN = /transit\.haroldpoi\.dev\/v2\/plan\?/;

// Places come from the geocoder after a pause in typing, so a recording may or may not hold them: no places here.
test.beforeEach(({ net }) => net.answer(geocoder, { type: "FeatureCollection", features: [] }));

async function plan(page: Page) {
  await page.goto("/athens/");
  await page.getByRole("button", { name: "Διαδρομή: ποιες γραμμές με πάνε" }).click();
  for (const [field, name] of [["Από", "Σύνταγμα"], ["Προς", "Κηφισιά"]] as const) {
    const input = page.getByRole("combobox", { name: field });
    await input.click();
    await input.fill(name);
    await expect(page.getByRole("option").first()).toContainText(/M\d/);   // the metro station first
    await input.press("Enter");
  }
}

test("timed trips show as cards, then «Άλλες διαδρομές» without the old notes", async ({ page, net }) => {
  await net.replay("athens-trip");
  await plan(page);
  await expect(page.getByRole("heading", { name: "Επόμενες διαδρομές" })).toBeVisible();
  const cards = page.locator(".cards .card");
  await expect(cards.first()).toBeVisible();
  // Duration, the times, and the metro as a chip of its own.
  await expect(cards.first()).toContainText(/\d+′/);
  await expect(cards.first()).toContainText(/\d\d:\d\d → \d\d:\d\d/);
  await expect(cards.first().locator(".mode").first()).toContainText(/M[123]/);
  await expect(cards.first()).toContainText(/χωρίς αλλαγή|1 αλλαγή|\d αλλαγές/);
  for (const gone of ["Γραμμές κοντά, χωρίς ώρες", "Ώρες από το πρόγραμμα", "Χρόνοι κατά προσέγγιση", "Περιοχές: © OpenStreetMap"])
    await expect(page.getByText(gone)).toHaveCount(0);
  // One list, as on the app: under the timed trips the bus lines that go there too, the ones no timed trip rides.
  await expect(page.getByRole("heading", { name: "Άλλες διαδρομές" })).toBeVisible();
  await expect(page.locator(".results.other li").first()).toContainText("Χ14");
  await expect(page.getByRole("heading", { name: "Με μία αλλαγή" })).toHaveCount(0);
  // Fits a phone: nothing wider than the planner.
  expect(await page.locator(".trip").evaluate(e => e.scrollWidth <= e.clientWidth)).toBe(true);

  // A trip tapped: its steps, then back to the list.
  await cards.first().click();
  const steps = page.getByRole("list", { name: "Βήματα" });
  await expect(steps).toBeVisible();
  await expect(steps.locator(".st.ride").first()).toContainText(/M[123]/);
  await expect(steps.locator(".st.ride").first()).toContainText("Αποβίβαση");
  await expect(steps.locator(".st.ride").first()).toContainText(/\d+ στάσ(η|εις) · \d+′/);
  await page.getByRole("button", { name: "Όλες οι διαδρομές" }).click();
  await expect(steps).toHaveCount(0);

  // «Αργότερα»: the trips after the last one shown, added below.
  const before = await cards.count();
  await page.getByRole("button", { name: "Αργότερα" }).click();
  await expect.poll(() => cards.count()).toBeGreaterThan(before);
  expect(net.missing.filter(u => PLAN.test(u))).toEqual([]);
  expect(net.errors).toEqual([]);
});

test("stop names in capitals show as names, never ALL CAPS", async ({ page, net }) => {
  await net.replay("athens-trip");
  net.edit(PLAN, b => ({
    ...b,
    stops: Object.fromEntries(Object.entries(b.stops as Record<string, { name: string }>).map(([k, s]) => [k, { ...s, name: s.name.toLocaleUpperCase("el") }])),
  }));
  await plan(page);
  const card = page.locator(".cards .card").first();
  await expect(card.locator(".names")).toContainText("Κηφισιά");   // «ΚΗΦΙΣΙΑ», with its accent back
  await expect(page.locator(".cards").getByText(/ΣΥΝΤΑΓΜΑ|ΚΗΦΙΣΙΑ/)).toHaveCount(0);
});

test("with /v2/plan down, the lines from the stop index show instead", async ({ page, net }) => {
  await net.replay("athens-trip");
  net.answer(PLAN, { error: "busy" }, 503);
  await plan(page);
  // On a phone the lines go on the map and the planner folds; unfolded, it lists them.
  await page.locator(".trip .summary").click();
  await expect(page.getByText("Χωρίς ώρες αυτή τη στιγμή: οι γραμμές που σε πάνε.")).toBeVisible();
  await expect(page.locator(".results li").first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Επόμενες διαδρομές" })).toHaveCount(0);
  await expect(page.getByText(/Περπάτημα ≤/)).toBeVisible();   // the walk radius matters only here
});

test("«Αναχώρηση στις» asks /v2/plan for trips after that time", async ({ page, net }) => {
  await net.replay("athens-trip");
  await plan(page);
  await expect(page.locator(".cards .card").first()).toBeVisible();
  net.answer(/\/v2\/plan\?.*&after=\d+$/, { service_day: "", from: {}, to: {}, after: 0, last: true, itineraries: [], walk_only: null, lines: {}, stops: {}, sources: [] });
  const asked = page.waitForRequest(/\/v2\/plan\?.*&after=\d+$/);
  await page.getByRole("radio", { name: "Αναχώρηση στις" }).click();
  await asked;
  await expect(page.getByRole("radio", { name: "Αναχώρηση στις" })).toHaveAttribute("aria-checked", "true");
});

test("a line picked under «Άλλες διαδρομές» stays on the map as time goes on", async ({ page, net }) => {
  await net.replay("athens-trip");
  await plan(page);
  const other = page.locator(".results.other li").first();
  await expect(page.locator(".cards .card.on")).toHaveCount(1);   // the first timed trip on the map, as a preview
  await other.locator(".pick").click();
  await expect(page.locator(".cards .card.on")).toHaveCount(0);
  await page.clock.runFor(5000);   // the clock ticks: the timed trip must not come back over the line
  await expect(page.locator(".cards .card.on")).toHaveCount(0);
  // Its chip too: the line on the map, no timed trip back over it.
  await other.locator(".chip").click();
  await page.clock.runFor(5000);
  await expect(page.locator(".cards .card.on")).toHaveCount(0);
});


test("a past departure time requests tomorrow and names the day", async ({ page, net }) => {
  await net.replay("athens-trip");
  await plan(page);
  await expect(page.locator(".cards .card").first()).toBeVisible();
  const expected = await page.evaluate(() => {
    const date = new Date();
    date.setDate(date.getDate() + 1);
    date.setHours(0, 1, 0, 0);
    return date.getTime() / 1000;
  });
  net.answer(/\/v2\/plan\?.*&after=\d+$/, { service_day: "", from: {}, to: {}, after: 0, last: true, itineraries: [], walk_only: null, lines: {}, stops: {}, sources: [] });
  const asked = page.waitForRequest(r => /\/v2\/plan\?/.test(r.url()) && new URL(r.url()).searchParams.get("after") === String(expected));
  await page.getByLabel("Ώρα αναχώρησης").fill("00:01");
  await page.getByLabel("Ώρα αναχώρησης").blur();
  await asked;
  await expect(page.getByText("Αύριο", { exact: true })).toBeVisible();
});


test("departure day stays attached to the requested instant when the minute passes", async ({ page, net }) => {
  await net.replay("athens-trip");
  await plan(page);
  await expect(page.locator(".cards .card").first()).toBeVisible();
  const time = await page.evaluate(() => {
    const d = new Date(Date.now() + 2 * 60_000);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  });
  const initial = await page.evaluate(() => Date.now() / 1000);
  let requests = 0;
  page.on('request', r => { if (/\/v2\/plan\?.*&after=\d+$/.test(r.url())) requests++; });
  net.edit(/\/v2\/plan\?.*&after=\d+$/, b => ({ ...b, after: initial + 120,
    itineraries: [{ ...b.itineraries[0], depart_at: initial + 120, arrive_at: initial + 600 }] }));
  const asked = page.waitForRequest(/\/v2\/plan\?.*&after=\d+$/);
  await page.getByLabel("Ώρα αναχώρησης").fill(time);
  await page.getByLabel("Ώρα αναχώρησης").blur();
  const request = await asked;
  expect(new Date(Number(new URL(request.url()).searchParams.get('after')) * 1000).getTime()).toBeGreaterThan(await page.evaluate(() => Date.now()));
  await expect(page.getByText("Σήμερα", { exact: true })).toBeVisible();
  await page.clock.fastForward(15 * 60_000);
  await expect(page.getByText("Σήμερα", { exact: true })).toBeVisible();
  await expect(page.getByText("Αύριο", { exact: true })).toHaveCount(0);
  expect(requests).toBe(1);
});

test("a step opens its station and folds the planner; Telegram shares the trip", async ({ page, net }) => {
  await net.replay("athens-trip");
  net.answer(/\/v2\/stops\/stasy/, { stop: { id: "stasy:ομονοια-metro", name: "Ομόνοια", lat: 37.98418, lon: 23.72869, modes: ["metro"], lines: [] }, lines: [], arrivals: [] });
  await plan(page);
  await page.locator(".cards .card").first().click();
  const steps = page.getByRole("list", { name: "Βήματα" });
  await expect(steps).toBeVisible();
  // Telegram: a visible button, the route as a message and the page as the link.
  await page.evaluate(() => {
    const w = window as unknown as { __open: string[] };
    w.__open = [];
    window.open = (u?: string | URL) => { w.__open.push(String(u)); return null; };
  });
  await page.getByRole("button", { name: "Στείλε το στο Telegram" }).click();
  const opened = new URL(await page.evaluate(() => (window as unknown as { __open: string[] }).__open[0]));
  expect(opened.origin + opened.pathname).toBe("https://t.me/share/url");
  const text = opened.searchParams.get("text")!;
  expect(text).toContain("Διαδρομή: Σύνταγμα → Κηφισιά");
  expect(text).toMatch(/→ \d\d:\d\d · \d+′ · /);
  expect(text).toContain("χωρίς αλλαγή");
  expect(text).toContain("M1 προς");
  expect(opened.searchParams.get("url")).toBe(page.url());
  // Tapping the boarding station opens its card and folds the planner to its summary.
  await steps.locator(".st.ride .sname").first().click();
  await expect(page.getByRole("heading", { name: "Ομόνοια" })).toBeVisible();
  await expect(page.getByText("Καμία άφιξη τώρα.")).toBeVisible();
  await expect(page.locator(".trip .summary")).toBeVisible();
  await expect(steps).toHaveCount(0);
  // Unfolded: the steps are back.
  await page.locator(".trip .summary").click();
  await expect(steps).toBeVisible();
  expect(net.missing.filter(u => !/fonts|sprites|vehicles\/tiles/.test(u))).toEqual([]);
  expect(net.errors.filter(e => !e.includes("404"))).toEqual([]);
});
