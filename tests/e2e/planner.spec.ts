// The trip planner (web#87), on recorded answers (tests/e2e/net.ts): Σύνταγμα → Κηφισιά in Athens, timed trips
// from /v2/plan as cards, a trip step by step, later trips, and the lines without times only when /v2/plan fails.
import type { Page } from "@playwright/test";
import { expect, test, geocoder } from "./net";

const PLAN = /transit\.haroldpoi\.dev\/v2\/plan\?/;

// Planner pages repaint the map in software WebGL during clock jumps; give them the CI budget locally too.
test.describe.configure({ timeout: 60_000 });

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

test("the top-ranked timed trip shows «Καλύτερη επιλογή» only when more than one option is shown", async ({ page, net }) => {
  await net.replay("athens-trip");
  await plan(page);
  const cards = page.locator(".cards .card");
  await expect(cards).toHaveCount(3);
  await expect(cards.first().locator(".bestbadge")).toHaveText("Καλύτερη επιλογή");
  await expect(cards.nth(1).locator(".bestbadge")).toHaveCount(0);
  await expect(cards.nth(2).locator(".bestbadge")).toHaveCount(0);
});

test("a single timed trip shows no best-choice badge", async ({ page, net }) => {
  await net.replay("athens-trip");
  net.edit(PLAN, b => ({ ...b, itineraries: [b.itineraries[0]] }));
  await plan(page);
  const cards = page.locator(".cards .card");
  await expect(cards).toHaveCount(1);
  await expect(cards.first().locator(".bestbadge")).toHaveCount(0);
});

test("«Αργότερα» keeps the best-choice badge on the ranked best trip, not the earliest card", async ({ page, net }) => {
  await net.replay("athens-trip");
  net.edit(/\/v2\/plan\?.*&after=\d+$/, b => ({
    ...b,
    // The later direct trip must stay clearly best even after its departure wait counts (plan.ts rankPlans).
    itineraries: b.itineraries.map((it: { transfers: number; depart_at: number }) =>
      it.transfers === 0 ? { ...it, duration_s: 1200, arrive_at: it.depart_at + 1200 } : it),
  }));
  await plan(page);
  const cards = page.locator(".cards .card");
  await expect(cards).toHaveCount(3);
  await expect(cards.first().locator(".bestbadge")).toHaveText("Καλύτερη επιλογή");
  await page.getByRole("button", { name: "Αργότερα" }).click();
  await expect(cards).toHaveCount(6);
  await expect(cards.first().locator(".bestbadge")).toHaveCount(0);
  await expect(cards.nth(4).locator(".bestbadge")).toHaveText("Καλύτερη επιλογή");
});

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
  // Each row shows how its total splits into walking, waiting and riding (app parity #116).
  await expect(cards.locator(".times")).toHaveText([
    "Περπάτημα 19′ · Αναμονή 0′ · Διαδρομή 32′",
    "Περπάτημα 19′ · Αναμονή 0′ · Διαδρομή 32′",
    "Περπάτημα 11′ · Αναμονή 1′ · Διαδρομή 35′",
  ]);
  const checkBreakdown = async () => {
    for (const card of await cards.all()) {
      const line = card.locator(".times");
      await expect(line).toHaveText(/^Περπάτημα \d+′ · Αναμονή \d+′ · Διαδρομή \d+′$/);
      const mins = (await line.innerText()).match(/\d+/g)!.map(Number);
      expect(mins).toHaveLength(3);
      const total = Number((await card.locator(".dur").innerText()).replace("′", ""));
      expect(mins.reduce((a, b) => a + b, 0)).toBe(total);
    }
  };
  await checkBreakdown();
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
  await checkBreakdown();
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

test("with buses off, no bus line stays: not in the list, not on the map", async ({ page, net }) => {
  await net.replay("athens-trip");
  net.answer(PLAN, { error: "busy" }, 503);
  net.answer(/\/v1\/lines\//, { updated_at: 0, vehicles: [] });   // the fallback's lines stay on the map
  await plan(page);
  await page.locator(".trip .summary").click();
  await expect(page.locator(".results li").first()).toBeVisible();
  await expect.poll(() => page.url()).toContain("l=");
  await page.getByRole("group", { name: "Μέσα" }).getByRole("button", { name: "Λεωφορείο" }).click();
  await expect(page.getByText("Καμία διαδρομή με αυτά τα μέσα.")).toBeVisible();
  await expect(page.locator(".results li")).toHaveCount(0);
  await expect.poll(() => page.url()).not.toContain("l=");
  // «Κοντινότερο μετρό» asks for no timed trips: still no bus line.
  await page.getByRole("button", { name: "Καθαρισμός" }).click();
  await page.getByRole("combobox", { name: "Από" }).fill("Σύνταγμα");
  await page.getByRole("combobox", { name: "Από" }).press("Enter");
  await page.getByRole("option", { name: /Κοντινότερος σταθμός μετρό/ }).click();
  await expect(page.getByRole("combobox", { name: "Προς" })).not.toHaveValue("");
  await expect(page.locator(".results li")).toHaveCount(0);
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

test("a step opens its boarding stop's lines inline, refreshes every 30 s, and its card is a tap away", async ({ page, net }) => {
  await net.replay("athens-trip");
  net.answer(/\/v2\/stops\/stasy/, {
    stop: { id: "stasy:ομονοια-metro", name: "Ομόνοια", lat: 37.98418, lon: 23.72869, modes: ["metro"], lines: [] },
    lines: [{ id: "stasy:M1", label: "M1" }, { id: "oasa:040", label: "040" }],
    arrivals: [
      { line: "stasy:M1", stop: "stasy:ομονοια-metro", headsign: "ΚΗΦΙΣΙΑ", at: 1796930700, scheduled_at: 1796930700,
        delay_s: 0, source: "live", run: "r1", vehicle: "v1", vehicle_label: null, platform: null, status: "on_time" },
      { line: "oasa:040", stop: "stasy:ομονοια-metro", headsign: "ΠΕΙΡΑΙΑΣ", at: 1796930820, scheduled_at: 1796930820,
        delay_s: 0, source: "live", run: "r2", vehicle: "v2", vehicle_label: null, platform: null, status: "on_time" },
    ],
  });
  await plan(page);
  await page.locator(".cards .card").first().click();
  const steps = page.getByRole("list", { name: "Βήματα" });
  await expect(steps).toBeVisible();
  // The planner is a full-screen page on a phone, with a back button to the map.
  const pageBox = await page.locator(".popwrap.page .trip").boundingBox();
  const view = page.viewportSize()!;
  expect(pageBox!.x).toBeLessThanOrEqual(1);
  expect(pageBox!.width).toBeGreaterThanOrEqual(view.width - 2);
  // Telegram: a visible button, the route as a message with the start time and the page as the link.
  await page.evaluate(() => {
    const w = window as unknown as { __open: string[] };
    w.__open = [];
    window.open = (u?: string | URL) => {
      w.__open.push(String(u));
      return { location: { set href(v: string) { w.__open.push(String(v)); } } } as unknown as Window;
    };
  });
  const tgBtn = page.getByRole("button", { name: "Στείλε το στο Telegram" });
  const posted = page.waitForRequest(r => r.method() === "POST" && r.url().endsWith("/alerts"));
  await tgBtn.click();
  const sharedTrip = (await posted).postDataJSON().trip;
  expect(sharedTrip.url).toContain("/athens/?from=");
  expect(sharedTrip.rides[0].at).toMatch(/^\d\d:\d\d$/);
  await expect(tgBtn).toHaveAttribute("data-via", /share|bot/);
  const opened = new URL(await page.evaluate(() => (window as unknown as { __open: string[] }).__open.at(-1)!));
  expect(opened.origin + opened.pathname).toBe("https://t.me/share/url");
  const text = opened.searchParams.get("text")!;
  expect(text).toContain("Διαδρομή: Σύνταγμα → Κηφισιά");
  expect(text).toContain("Ξεκίνα στις 21:27");
  expect(text).toMatch(/→ \d\d:\d\d · \d+′ · /);
  expect(text).toContain("χωρίς αλλαγή");
  expect(text).toContain("M1 προς");
  expect(opened.searchParams.get("url")).toBe(sharedTrip.url);
  // Tapping the boarding station drops down the lines and next minutes in place; the steps stay.
  const stopReq = page.waitForRequest(/\/v2\/stops\/stasy/);
  await steps.locator(".st.ride .sname").first().click();
  await stopReq;
  const mini = page.getByRole("region", { name: /Επόμενες αφίξεις · Ομόνοια/ });
  await expect(mini).toBeVisible();
  await expect(mini).toContainText("Επόμενες αφίξεις");
  // Another line at the same stop, and how soon it comes.
  await expect(mini).toContainText("Άλλες γραμμές εδώ:");
  await expect(mini).toContainText("040");
  await expect(mini).toContainText("σε 4′");
  await expect(mini).toContainText("M1");
  await expect(mini).toContainText("Κηφισιά");
  await expect(mini).toContainText("2′");
  await expect(steps).toBeVisible();
  await expect(page.locator(".trip .summary")).toHaveCount(0);
  // Refreshed every 30 seconds while open.
  let asked = 0;
  page.on("request", r => { if (/\/v2\/stops\/stasy/.test(r.url())) asked++; });
  await page.clock.runFor(31_000);
  await expect.poll(() => asked).toBeGreaterThan(0);
  // The full stop card is still one tap away, and folds the planner as before.
  await mini.locator(".cardlink").click();
  await expect(page.getByRole("heading", { name: "Ομόνοια" })).toBeVisible();
  await expect(page.locator(".trip .summary")).toBeVisible();
  await page.locator(".trip .summary").click();
  await expect(steps).toBeVisible();
  expect(net.missing.filter(u => !/fonts|sprites|vehicles\/tiles|\/v2\/lines\/(stasy|oasa)|push\.staseis\.gr\/alerts/.test(u))).toEqual([]);
  expect(net.errors.filter(e => !e.includes("404"))).toEqual([]);
});

test("a bus step's inline board reads /v1 stops: warming retries in 2 s, then 20 s refreshes", async ({ page, net }) => {
  await net.replay("athens-trip");
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
  net.edit(PLAN, b => {
    const it = b.itineraries[0];
    const from = { stop: "oasa:10179", lat: 37.98832, lon: 23.74753 };
    const to = { stop: "oasa:250", lat: 37.98512, lon: 23.7432 };
    const legs = [
      { kind: "walk", from: { stop: null, lat: b.from.lat, lon: b.from.lon }, to: from,
        depart_at: it.depart_at, arrive_at: it.depart_at + 240, distance_m: 300,
        shape: [[b.from.lat, b.from.lon], [from.lat, from.lon]] },
      { kind: "ride", line: "oasa:025", mode: "bus", headsign: "ΜΟΥΣΕΙΟ", from, to,
        depart_at: it.depart_at + 300, arrive_at: it.depart_at + 900, hops: 4, source: "timetable",
        shape: [[from.lat, from.lon], [to.lat, to.lon]] },
      { kind: "walk", from: to, to: { stop: null, lat: b.to.lat, lon: b.to.lon },
        depart_at: it.depart_at + 900, arrive_at: it.depart_at + 1020, distance_m: 180,
        shape: [[to.lat, to.lon], [b.to.lat, b.to.lon]] },
    ];
    return {
      ...b,
      lines: { ...b.lines, "oasa:025": { id: "oasa:025", mode: "bus", label: "025", name: "ΓΡΑΜΜΗ 25", name_en: null,
        color: "#2f6b3f", text_color: "#ffffff", source: "oasa" } },
      stops: {
        ...b.stops,
        "oasa:10179": { id: "oasa:10179", name: "ΙΠΠΟΚΡΑΤΟΥΣ", name_en: "Ippokratous", lat: from.lat, lon: from.lon,
          modes: ["bus"], lines: ["oasa:025", "oasa:230"], source: "oasa" },
        "oasa:250": { id: "oasa:250", name: "ΜΟΥΣΕΙΟ", name_en: "Mouseio", lat: to.lat, lon: to.lon,
          modes: ["bus"], lines: ["oasa:025"], source: "oasa" },
      },
      itineraries: [{ ...it, arrive_at: it.depart_at + 1020, duration_s: 1020, transfers: 0, walk_m: 480,
        modes: ["bus"], legs }],
    };
  });
  const stop = { id: "10179", name: "ΙΠΠΟΚΡΑΤΟΥΣ", lat: 37.98832, lon: 23.74753, code: "010179" };
  const v1 = /\/v1\/stops\/10179(?:\?|$)/;
  net.answer(v1, { stop, lines: ["025", "230"], arrivals: [], usual: [], warming: true, updated_at: now });
  net.answer(/\/v2\/stops\/oasa(?:%3A|:)10179(?:\?|$)/, {
    stop: { id: "oasa:10179", name: "Ιπποκράτους", name_en: null, lat: 37.98832, lon: 23.74753,
      modes: ["bus"], lines: ["oasa:025"], source: "oasa" },
    lines: [{ id: "oasa:025", mode: "bus", label: "025", name: "ΓΡΑΜΜΗ 25", name_en: null,
      color: "#2f6b3f", text_color: "#ffffff", source: "oasa" }],
    arrivals: [{ line: "oasa:025", stop: "oasa:10179", headsign: "ΜΟΥΣΕΙΟ", at: now + 1200, scheduled_at: null,
      delay_s: 0, source: "live", run: null, vehicle: "oasa:900", vehicle_label: "900", platform: null, status: "on_time" }],
  });
  const v2 = /\/v2\/stops\/oasa(?:%3A|:)10179(?:\?|$)/;
  let hits = 0, v2Hits = 0;
  page.on("request", r => { if (v1.test(r.url())) hits++; else if (v2.test(r.url())) v2Hits++; });
  await plan(page);
  await expect.poll(() => v2Hits).toBeGreaterThanOrEqual(1);   // the planner card's own /v2 stop lookup
  const card = page.locator(".cards .card").first();
  await expect(card).toBeVisible();
  await card.click();
  const steps = page.getByRole("list", { name: "Βήματα" });
  await expect(steps).toBeVisible();
  const v2Before = v2Hits;
  await steps.locator(".st.ride .sname").first().click();
  const mini = page.getByRole("region", { name: /Επόμενες αφίξεις · Ιπποκράτους/ });
  await expect(mini).toBeVisible();
  await expect(mini).toContainText("Φόρτωση αφίξεων…");
  await expect.poll(() => hits).toBeGreaterThanOrEqual(1);
  expect(v2Hits).toBe(v2Before);
  // The warming board is asked again in 2 s; then its settled arrivals show.
  net.answer(v1, {
    stop, lines: ["025", "230"], usual: [], warming: false, refreshing: false, updated_at: now,
    arrivals: [
      { line: "025", headsign: "ΜΟΥΣΕΙΟ", variant: "v1", vehicle: "900", eta_s: 180, at: now + 180,
        delay_s: 0, position_at: now, source: "live", trip_id: "t1" },
      { line: "025", headsign: "ΜΟΥΣΕΙΟ", variant: "v1", vehicle: "901", eta_s: 600, at: now + 600,
        delay_s: 0, position_at: now, source: "live", trip_id: "t2" },
      { line: "230", headsign: "ΑΚΑΔΗΜΙΑ", variant: "v2", vehicle: "910", eta_s: 480, at: now + 480,
        delay_s: 0, position_at: now, source: "live", trip_id: "t3" },
      { line: "099", headsign: "ΠΡΟΓΡΑΜΜΑ", variant: "v3", vehicle: "", eta_s: 900, at: now + 900,
        delay_s: 0, position_at: 0, source: "schedule", trip_id: "t4" },
    ],
  });
  await page.clock.runFor(2100);
  await expect(mini).toContainText("025");
  await expect(mini).toContainText("Μουσείο");
  await expect(mini).toContainText("3′");
  await expect(mini).toContainText("Άλλες γραμμές εδώ:");
  await expect(mini).toContainText("230");
  await expect(mini).not.toContainText("20′");
  await expect(mini).not.toContainText("099");
  expect(hits).toBeGreaterThanOrEqual(2);
  // Refreshed every 20 s while open, still from /v1.
  const before = hits;
  await page.clock.runFor(21_000);
  await expect.poll(() => hits).toBeGreaterThan(before);
  expect(v2Hits).toBe(v2Before);
  expect(net.errors).toEqual([]);
});

test("a tight trip suggests an alternative with its time difference, and «Δες την» opens it", async ({ page, net }) => {
  await net.replay("athens-trip");
  await plan(page);
  const cards = page.locator(".cards .card");
  // The tight transfer at Μοναστηράκι (1′ to spare) is marked tight (ranked below direct trips).
  const tightCard = cards.filter({ hasText: "Οριακά" }).first();
  await expect(tightCard).toBeVisible();
  await tightCard.click();
  const box = page.locator(".tightbox");
  await expect(box).toContainText("Οριακά");
  await expect(box).toContainText("Πιο άνετη επιλογή");
  await expect(box).toContainText("+4′");
  await box.getByRole("button", { name: "Δες την" }).click();
  await expect(page.locator(".tightbox")).toHaveCount(0);
  await expect(page.locator(".dsum")).toContainText("Προλαβαίνεις");
  await expect(page.locator(".dsum")).toContainText("21:27 → 22:17");
});

test("«Ακολούθησέ τη» walks a trip step by step with Next", async ({ page, net }) => {
  await net.replay("athens-trip");
  await plan(page);
  await page.locator(".cards .card").first().click();
  await page.getByRole("button", { name: /Ακολούθησέ τη/ }).click();
  const box = page.locator(".follow-card");
  await expect(box).toBeVisible();
  await expect(box).toContainText("Βήμα 1 από");
  await expect(box).toContainText("Περπάτημα");
  const next = box.getByRole("button", { name: /Επόμενο βήμα/ });
  await next.click();
  await expect(box).toContainText("Βήμα 2 από");
  // A phone: the card leaves most of the screen to the map.
  expect((await box.boundingBox())!.height).toBeLessThan(page.viewportSize()!.height * 0.4);
  await box.getByRole("button", { name: "Δες το προηγούμενο βήμα" }).click();
  await expect(box).toContainText("Βήμα 1 από");
  await box.getByRole("button", { name: "Δες το επόμενο βήμα" }).click();
  for (let i = 0; i < 10 && await box.getByRole("button", { name: /Επόμενο βήμα/ }).count(); i++) {
    await box.getByRole("button", { name: /Επόμενο βήμα/ }).click();
  }
  await expect(box).toContainText("Έφτασες: Κηφισιά");
  await box.getByRole("button", { name: "Σταμάτα" }).click();
  await expect(box).toHaveCount(0);
  // Stopping a followed trip also clears its route, stops and ends from the map.
  await expect(page.locator(".map")).toHaveAttribute("data-trip-focus", "off");
  await expect(page.locator(".trip-end")).toHaveCount(0);
});

test("while following a trip, a tap on a train opens its card and the trip stays", async ({ page, net }) => {
  await net.replay("athens-trip");
  // A Proastiakos train put where the followed step is, so it is under a known point of the screen.
  let at: number[] | null = null;
  net.edit(/\/v2\/vehicles\/suburban/, body => {
    const v = body.vehicles[0];
    if (at) Object.assign(v, { position: { ...v.position, lat: at[0], lon: at[1] }, motion: { ...v.motion, path: [at], path_beyond: null } });
    return body;
  });
  await plan(page);
  await page.locator(".cards .card").first().click();
  await page.getByRole("button", { name: /Ακολούθησέ τη/ }).click();
  const box = page.locator(".follow-card"), now = page.locator(".trip-now");
  await expect(box).toContainText("Βήμα 1 από");
  at = (await now.getAttribute("data-at"))!.split(",").map(Number);
  await page.clock.fastForward(30_000);   // the next poll of the trains

  const card = page.getByRole("button", { name: "Η γραμμή PIRAIR" });
  await expect(async () => {
    const r = (await now.boundingBox())!;
    await page.mouse.click(r.x + r.width / 2, r.y + r.height / 2);
    await expect(card).toBeVisible({ timeout: 500 });
  }).toPass();
  await expect(box).toBeHidden();   // on a phone the card takes the foot of the screen
  await page.screenshot({ path: "test-results/follow-train-card.png" });
  await expect(now).toHaveAttribute("data-step", "1");
  await expect(now).toHaveAttribute("data-camera", "on");
  // An empty tap on the map keeps the trip.
  await page.mouse.click(60, 400);
  await expect(now).toHaveAttribute("data-step", "1");
  await page.getByRole("button", { name: "Κλείσιμο", exact: true }).click();
  await expect(card).toHaveCount(0);
  await expect(box).toContainText("Βήμα 1 από");
  await expect(box).toBeVisible();
  await expect(now).toHaveAttribute("data-camera", "on");
});

function boxOrFollow(page: import("@playwright/test").Page) { return page.locator(".follow-card"); }

test("the start reminder and the Telegram switch: «Πες μου πότε να ξεκινήσω» and the start time in the message", async ({ page, net }) => {
  await net.replay("athens-trip");
  await plan(page);
  await page.locator(".cards .card").first().click();
  await page.getByRole("button", { name: /Ακολούθησέ τη/ }).click();
  await page.evaluate(() => {
    const w = window as unknown as { __open: string[] };
    w.__open = [];
    window.open = (u?: string | URL) => { w.__open.push(String(u)); return null; };
  });
  // The card keeps to the step in hand; the reminder and Telegram are behind «Περισσότερα».
  await expect(page.locator(".follow-card .factions")).toHaveCount(0);
  expect((await page.locator(".follow-card").boundingBox())!.height).toBeLessThanOrEqual(180);
  await page.locator(".follow-card").getByRole("button", { name: "Περισσότερα" }).click();
  const tg = page.getByRole("button", { name: "Στείλε το στο Telegram" });
  await tg.click();
  await expect(boxOrFollow(page).locator(".ftg")).toContainText("Άνοιξε το Telegram");
  await expect(boxOrFollow(page).locator(".ftg")).toContainText("Ξεκίνα στις 21:27");
  const rem = page.getByRole("checkbox", { name: /Πες μου πότε να ξεκινήσω/ });
  await rem.check();
  await expect(rem).toBeChecked();
  await expect(page.locator(".fremind")).toContainText("Θα σου πω στις 21:27");
  await expect(page.locator(".ftg")).toContainText("Άνοιξε το Telegram");
  await page.clock.fastForward(5 * 60_000);
  await expect(page.getByRole("alert")).toContainText("Ώρα να ξεκινήσεις");
  await expect(page.getByRole("alert")).toContainText("ξεκίνα στις 21:27");
  await page.getByRole("alert").getByRole("button", { name: "Εντάξει" }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("mobile toolbar pages: gear settings, help and planner are full screen with a back arrow", async ({ page, net }) => {
  await net.replay("athens-trip");
  await page.goto("/athens/");
  const gear = page.getByRole("button", { name: "Ρυθμίσεις", exact: true });
  await expect(gear.locator("svg.icon")).toBeVisible();
  await expect(gear.locator("svg path[d^='M2 10S5']")).toHaveCount(0);
  await gear.click();
  const view = page.viewportSize()!;
  const setBox = await page.locator(".popwrap.page #pop-layers").boundingBox();
  expect(setBox!.width).toBeGreaterThanOrEqual(view.width - 2);
  await page.getByRole("button", { name: "Πίσω στον χάρτη" }).click();
  await expect(page.locator(".popwrap.page")).toHaveCount(0);
  // Help: full page with back.
  await page.getByRole("button", { name: "Τι σημαίνει κάθε σύμβολο" }).click();
  const help = page.locator(".popwrap.page #pop-help");
  await expect(help).toBeVisible();
  const helpBox = await help.boundingBox();
  expect(helpBox!.width).toBeGreaterThanOrEqual(view.width - 2);
  await page.getByRole("button", { name: "Πίσω στον χάρτη" }).click();
  await expect(page.locator(".popwrap.page")).toHaveCount(0);
  // Planner: full page; its back arrow returns to the map.
  await page.getByRole("button", { name: "Διαδρομή: ποιες γραμμές με πάνε" }).click();
  await expect(page.locator(".popwrap.page .trip")).toBeVisible();
  await page.getByRole("button", { name: "Πίσω στον χάρτη" }).click();
  await expect(page.locator(".popwrap")).toHaveCount(0);
});

test("closing a planned route leaves no route on the map", async ({ page, net }) => {
  await net.replay("athens-trip");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await plan(page);
  await expect(page.locator(".map")).toHaveAttribute("data-trip-focus", "on");
  await expect(page.locator(".trip-end")).toHaveCount(2);
  // Back to the map from the full-screen planner.
  await page.getByRole("button", { name: "Πίσω στον χάρτη" }).click();
  await expect(page.locator(".popwrap")).toHaveCount(0);
  await expect(page.locator(".map")).toHaveAttribute("data-trip-focus", "off");
  await expect(page.locator(".trip-end")).toHaveCount(0);
});

test("closing the planner from the toolbar on a desktop also clears its route", async ({ page, net }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await net.replay("athens-trip");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await plan(page);
  await expect(page.locator(".trip-end")).toHaveCount(2);
  await page.getByRole("button", { name: /Διαδρομή: ποιες γραμμές/ }).click();
  await expect(page.locator(".popwrap")).toHaveCount(0);
  await expect(page.locator(".map")).toHaveAttribute("data-trip-focus", "off");
  await expect(page.locator(".trip-end")).toHaveCount(0);
});

test("clearing one end clears the planned route from the map at once", async ({ page, net }) => {
  await net.replay("athens-trip");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await plan(page);
  await expect(page.locator(".trip-end")).toHaveCount(2);
  const to = page.getByRole("combobox", { name: "Προς" });
  await to.click();
  await to.fill("");
  await expect(page.locator(".map")).toHaveAttribute("data-trip-focus", "off");
  await expect(page.locator(".trip-end")).toHaveCount(0);
  await expect(page.locator(".cards .card")).toHaveCount(0);
});

test("studying a route shows it alone and tapping or hovering a step never moves the camera", async ({ page, net }) => {
  await net.replay("athens-trip");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await plan(page);
  await expect(page.locator(".cards .card").first()).toBeVisible();
  // The first trip is previewed on the map: the route is alone, the other transit layers step aside.
  await expect(page.locator(".map")).toHaveAttribute("data-trip-focus", "on");
  // The city's live buses and trains stay visible while studying the route.
  await expect(page.locator(".map")).toHaveAttribute("data-city-layer", "on");
  await expect(page.locator(".map")).toHaveAttribute("data-rail-layer", "on");
  const markers = page.locator(".trip-end");
  await expect(markers).toHaveCount(2);
  const boxes = async () => Promise.all([0, 1].map(async i => (await markers.nth(i).boundingBox())!));
  const sameBoxes = async (before: { x: number; y: number; width: number; height: number }[]) => {
    const after = await boxes();
    for (let i = 0; i < before.length; i++) {
      expect(Math.abs(after[i].x - before[i].x)).toBeLessThan(1);
      expect(Math.abs(after[i].y - before[i].y)).toBeLessThan(1);
    }
  };
  const initial = await boxes();
  // The initial framing is the whole route, not an over-zoomed-out map (the planner's own cards are not a sheet).
  expect(Math.abs(initial[1].y - initial[0].y)).toBeGreaterThan(100);
  // Opening a trip card and looking at a leg highlights it without a camera move.
  await page.locator(".cards .card").first().click();
  const steps = page.getByRole("list", { name: "Βήματα" });
  await expect(steps).toBeVisible();
  await sameBoxes(initial);
  const step = steps.locator(".st.ride").first();
  await step.hover();
  await sameBoxes(initial);
  await step.click({ position: { x: 30, y: 16 } });
  await expect(step).toHaveClass(/preview/);
  await sameBoxes(initial);
  // A second option also does not refit the camera.
  await page.getByRole("button", { name: "Όλες οι διαδρομές" }).click();
  await page.locator(".cards .card").nth(1).click();
  await expect(steps).toBeVisible();
  await sameBoxes(initial);
  // Closing the planner brings the other layers back.
  await page.getByRole("button", { name: "Κλείσιμο διαδρομής" }).first().click();
  await expect(page.locator(".map")).toHaveAttribute("data-trip-focus", "off");
  await expect(markers).toHaveCount(0);
});

// Live first (liveFirst.ts): the planner answers from the timetable, and its run ids are not the tracker's.
// Two bus trips: line 901 is 4′ faster on paper; line 902 has a tracked bus at the boarding stop.
async function stageBuses(net: Parameters<Parameters<typeof test>[2]>[0]["net"], later901 = false) {
  await net.replay("athens-trip");
  const at = (stop: string | null) => ({ stop, lat: 37.9755, lon: 23.7348 });
  let now = 0;
  const trip = (line: string, stop: string, t: number, mins: number) => ({
    depart_at: t, arrive_at: t + (mins + 5) * 60, duration_s: (mins + 5) * 60, transfers: 0, walk_m: 300, modes: ["bus"],
    legs: [
      { kind: "walk", from: at(null), to: at(stop), depart_at: t, arrive_at: t + 300, distance_m: 300, shape: [[37.9755, 23.7348], [37.976, 23.735]] },
      { kind: "ride", line, mode: "bus", headsign: "ΤΕΡΜΑ", run: `${line}:run:paper`, from: at(stop), to: at("oasa:900009"),
        depart_at: t + 300, arrive_at: t + (mins + 5) * 60, hops: 8, source: "timetable", shape: [[37.976, 23.735], [37.99, 23.75]] },
    ],
  });
  net.edit(PLAN, b => {
    now = b.after;
    const line = (id: string, label: string) => ({ id, mode: "bus", label, name: label, color: "#153ce0", text_color: "#ffffff", source: "oasa" });
    const stop = (id: string, name: string) => ({ id, name, lat: 37.976, lon: 23.735, modes: ["bus"], lines: [], source: "oasa" });
    return { ...b, itineraries: [trip("oasa:901", "oasa:900001", now + 60, 20), later901
      ? trip("oasa:901", "oasa:900001", now + 360, 20) : trip("oasa:902", "oasa:900002", now + 60, 24)],
      lines: { "oasa:901": line("oasa:901", "901"), "oasa:902": line("oasa:902", "902") },
      stops: { "oasa:900001": stop("oasa:900001", "ΧΑΡΤΙΝΗ"), "oasa:900002": stop("oasa:900002", "ΖΩΝΤΑΝΗ"), "oasa:900009": stop("oasa:900009", "ΤΕΛΟΣ") } };
  });
  const board = (id: string, arrivals: unknown[]) => ({ stop: { id, name: id }, lines: [], arrivals, updated_at: now });
  return { board, now: () => now };
}

test("a timetable bus that has left goes from the list, and the planner asks again", async ({ page, net }) => {
  const { board } = await stageBuses(net);
  net.answer(/\/v2\/stops\/oasa%3A90000/, board("x", []));
  await plan(page);
  await expect(page.locator(".cards .card")).toHaveCount(2);
  const again = page.waitForRequest(PLAN);
  await page.clock.fastForward(10 * 60_000);
  await again;
});

test("a tracked bus goes first, with its own time, over a faster one known only from the timetable", async ({ page, net }) => {
  const { board } = await stageBuses(net);
  // The recording holds no board for these stops: answered from the stage, at the time the plan was asked.
  net.answer(/\/v2\/stops\/oasa%3A900001/, board("oasa:900001", []));
  await page.route(/\/v2\/stops\/oasa%3A900002/, async route => {
    const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
    await route.fulfill({ json: board("oasa:900002", [{ line: "oasa:902", headsign: "ΤΕΡΜΑ", run: "oasa:run:other", source: "live", at: now + 9 * 60 }]) });
  });
  await plan(page);
  const cards = page.locator(".cards .card");
  await expect(cards).toHaveCount(2);
  await expect(cards.first().locator(".mode").first()).toHaveText(/902/);
  await expect(cards.first().locator(".live-departure")).toHaveText(/σε (8|9|10)′ · live/);
  await expect(cards.nth(1).locator(".timetable")).toContainText("πρόγραμμα");
  await expect(cards.nth(1)).toHaveClass(/quiet/);
  await cards.first().click();
  await expect(page.getByRole("list", { name: "Βήματα" }).locator(".st.ride")).toContainText("ζωντανά");
});

test("a confirmed departure appears without a redundant stop lookup and still refreshes", async ({ page, net }) => {
  await net.replay("athens-trip");
  let now = 0, requests = 0, refreshed = false;
  const stop = "oasa:900001";
  const line = "oasa:901";
  net.edit(PLAN, b => {
    now = Math.floor(b.after / 60) * 60;   // same minute as the planner clock
    const from = { stop, lat: 37.9755, lon: 23.7348 }, to = { stop: "oasa:900009", lat: 37.99, lon: 23.75 };
    const depart_at = now + 600, arrive_at = now + 1800;
    return { ...b, itineraries: [{ depart_at, arrive_at, duration_s: 1200, transfers: 0, walk_m: 0, modes: ["bus"],
      legs: [{ kind: "ride", mode: "bus", from, to, line, headsign: "ΤΕΡΜΑ", run: "confirmed", source: "live",
        depart_at, arrive_at, hops: 8, shape: [[from.lat, from.lon], [to.lat, to.lon]] }] }],
      lines: { [line]: { id: line, mode: "bus", label: "901", color: "#153ce0", text_color: "#ffffff" } },
      stops: { [stop]: { name: "Αφετηρία" }, [to.stop]: { name: "Τέρμα" } } };
  });
  await page.route(/\/v2\/stops\/oasa%3A900001/, async route => {
    requests++;
    await route.fulfill({ json: { stop: { id: stop }, arrivals: [{
      line, source: "live", run: "confirmed", headsign: "Τέρμα", at: now + (refreshed ? 900 : 540),
    }] } });
  });
  await plan(page);
  const label = page.locator(".cards .card .live-departure");
  await expect(label).toHaveText("σε 10′ · live");
  expect(requests).toBe(0);
  refreshed = true;
  await page.clock.fastForward(31_000);
  await expect.poll(() => requests).toBe(1);
  await expect(label).toHaveText("σε 14′ · live");
});

test("an opposite-direction live arrival does not label the planned bus live", async ({ page, net }) => {
  const { board, now } = await stageBuses(net);
  await page.route(/\/v2\/stops\/oasa%3A900001/, route => route.fulfill({ json: board("oasa:900001", [{
    line: "oasa:901", headsign: "ΑΛΛΟΥ", run: null, source: "live", at: now() + 9 * 60,
  }]) }));
  net.answer(/\/v2\/stops\/oasa%3A900002/, board("oasa:900002", []));
  await plan(page);
  const card = page.locator(".cards .card").filter({ hasText: "901" }).first();
  await expect(card).toBeVisible();
  await expect(card.locator(".live-departure")).toHaveCount(0);
  await expect(card.locator(".timetable")).toContainText("πρόγραμμα");
});

test("one tracked bus cannot make two departures on the same path live", async ({ page, net }) => {
  const { board, now } = await stageBuses(net, true);
  await page.route(/\/v2\/stops\/oasa%3A900001/, route => route.fulfill({ json: board("oasa:900001", [{
    line: "oasa:901", headsign: "Τέρμα", run: null, source: "live", at: now() + 9 * 60,
  }]) }));
  await plan(page);
  const cards = page.locator(".cards .card");
  await expect(cards).toHaveCount(2);
  await expect(cards.first().locator(".live-departure")).toBeVisible();
  await expect(cards.last().locator(".timetable")).toContainText("πρόγραμμα");
  await expect(cards.last().locator(".live-departure")).toHaveCount(0);
});

test("only timetable bus chips are quiet for a trip leaving now", async ({ page, net }) => {
  await net.replay("athens-trip");
  const point = (stop: string, lat: number, lon: number) => ({ stop, lat, lon });
  const a = point("oasa:900001", 37.9755, 23.7348);
  const b = point("oasa:900002", 37.98, 23.737);
  const c = point("stasy:0", 37.99, 23.74);
  const d = point("stasy:1", 38.07, 23.808);
  const ride = (line: string, mode: string, from: typeof a, to: typeof a, depart_at: number, arrive_at: number) => ({
    kind: "ride", line, mode, from, to, depart_at, arrive_at, source: "timetable",
    shape: [[from.lat, from.lon], [to.lat, to.lon]],
  });
  const line = (label: string, mode: string) => ({ label, mode, color: "#153ce0", text_color: "#fff" });
  const now = () => page.evaluate(() => Math.floor(Date.now() / 1000));
  await page.route(PLAN, async route => {
    const after = Number(new URL(route.request().url()).searchParams.get("after"));
    const start = Math.max(after, await now()) + 180;
    await route.fulfill({ json: {
      itineraries: [{ depart_at: start, arrive_at: start + 1680, duration_s: 1680, transfers: 2, walk_m: 0,
        legs: [ride("oasa:901", "bus", a, b, start, start + 360), ride("oasa:902", "trolley", b, c, start + 510, start + 870),
          ride("stasy:M1", "metro", c, d, start + 1200, start + 1680)] }],
      lines: { "oasa:901": line("901", "bus"), "oasa:902": line("902", "trolley"), "stasy:M1": line("M1", "metro") },
      stops: {},
    } });
  });
  await page.route(/\/v2\/stops\/oasa%3A900001/, async route => {
    await route.fulfill({ json: {
      stop: { id: a.stop, name: "Αφετηρία" },
      arrivals: [{ line: "oasa:901", source: "live", at: (await now()) + 360 }],
    } });
  });
  // The first bus is three minutes late. The trolley passes 30 seconds before we get there.
  await page.route(/\/v2\/stops\/oasa%3A900002/, async route => {
    await route.fulfill({ json: { stop: { id: b.stop, name: "Αλλαγή" },
      arrivals: [{ line: "oasa:902", source: "live", at: (await now()) + 690 }] } });
  });
  await plan(page);
  const card = page.locator(".cards .card").first();
  await expect(card.locator(".live-departure")).toBeVisible();
  await expect(card.locator(".chain .mode")).toHaveText(["901", "902", "M1"]);
  await expect(card.locator(".chain .mode.quiet")).toHaveText(["902"]);
  await expect(card).not.toHaveClass(/\bquiet\b/);
  await card.click();
  await expect(page.locator(".tightbox")).toContainText("η ανταπόκριση μάλλον χάνεται");
  await expect(page.locator(".st.ride").nth(1)).toContainText("μάλλον χάνεται · ώρα κατ’ εκτίμηση");
  await page.getByRole("button", { name: "Όλες οι διαδρομές" }).click();

  await page.getByRole("radio", { name: "Αναχώρηση στις" }).click();
  await expect(card.locator(".chain .mode")).toHaveText(["901", "902", "M1"]);
  await expect(card.locator(".chain .mode.quiet")).toHaveCount(0);
  await expect(card).not.toHaveClass(/\bquiet\b/);
});

test("slow stop boards: the cards wait for them, and show already in their live order", async ({ page, net }) => {
  const { board } = await stageBuses(net);
  net.answer(/\/v2\/stops\/oasa%3A900001/, board("oasa:900001", []));
  await page.route(/\/v2\/stops\/oasa%3A900002/, async route => {
    const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
    await new Promise(r => setTimeout(r, 1200));
    await route.fulfill({ json: board("oasa:900002", [{ line: "oasa:902", headsign: "ΤΕΡΜΑ", run: "oasa:run:other", source: "live", at: now + 9 * 60 }]) });
  });
  await plan(page);
  const first = page.locator(".cards .card .mode").first();
  await first.waitFor();
  expect(await first.innerText()).toContain("902");   // no retry: the first thing shown is already the live order
});

test("«Διαγραφή διαδρομής» on the map removes the route and the ends, also after the planner is closed", async ({ page, net }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await net.replay("athens-trip");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await plan(page);
  await expect(page.locator(".trip-end")).toHaveCount(2);
  const wipe = page.getByRole("button", { name: "Διαγραφή διαδρομής" });
  await wipe.click();
  await expect(page.locator(".trip-end")).toHaveCount(0);
  await expect(page.locator(".map")).toHaveAttribute("data-trip-focus", "off");
  await expect(page.locator(".cards .card")).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "Από" })).toHaveValue("");
  await expect(page.getByRole("combobox", { name: "Προς" })).toHaveValue("");
  await expect(wipe).toHaveCount(0);
  // Reopening the planner brings nothing back.
  const toggle = page.getByRole("button", { name: /Διαδρομή: ποιες γραμμές/ });
  await toggle.click();
  await toggle.click();
  await expect(page.getByRole("combobox", { name: "Προς" })).toHaveValue("");
  await expect(page.locator(".trip-end")).toHaveCount(0);
});

test("on a phone the folded planner is only its summary: the map under it shows", async ({ page, net }) => {
  await net.replay("athens-trip");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await plan(page);
  await expect(page.locator(".cards .card").first()).toBeVisible();
  await page.getByRole("button", { name: "Σύμπτυξη", exact: true }).click();
  await expect(page.locator(".trip .summary")).toBeVisible();
  expect((await page.locator(".popwrap").boundingBox())!.height).toBeLessThan(140);
  await expect(page.locator(".trip-end")).toHaveCount(2);
});

test("«Διάλεξε στον χάρτη»: two taps on the map are the two ends; «Άκυρο» and Escape change nothing", async ({ page, net }) => {
  await net.replay("athens-trip");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => localStorage.setItem("places.v1.athens",
    JSON.stringify([{ kind: "home", place: { label: "Ερμού 1", pts: [[37.976, 23.734]], lines: [] } }])));
  await page.goto("/athens/");
  const pin = page.locator(".saved-place-marker");
  await page.getByRole("button", { name: "Διαδρομή: ποιες γραμμές με πάνε" }).click();
  const chip = page.getByRole("button", { name: "Διάλεξε στον χάρτη" });
  const from = page.getByRole("combobox", { name: "Από" }), to = page.getByRole("combobox", { name: "Προς" });
  const banner = page.locator(".mappick");

  // The planner opens on «Από», so the choice is in its list first.
  await page.getByRole("option", { name: "Διάλεξε στον χάρτη" }).click();
  await expect(banner).toContainText("Πάτα στον χάρτη την αφετηρία");
  await expect(page.locator(".trip")).toBeHidden();
  await expect(page.getByRole("region", { name: "Λεπτομέρειες" })).toBeHidden();   // no sheet in the way of the tap
  await expect(pin).toHaveJSProperty("inert", true);   // Tab and Enter cannot open a pin while picking
  await banner.getByRole("button", { name: "Άκυρο" }).click();
  await expect(page.locator(".trip")).toBeVisible();
  await expect(pin).toHaveJSProperty("inert", false);
  await chip.click();
  await page.keyboard.press("Escape");
  await expect(banner).toHaveCount(0);
  await expect(from).toHaveValue("");

  await chip.click();
  await page.mouse.click(120, 360);
  await expect(banner).toHaveCount(0);
  await expect(from).toHaveValue(/Κοντά σε|Σημείο στον χάρτη/);
  await chip.click();
  await expect(banner).toContainText("τον προορισμό");
  await expect(page.locator(".trip-end")).toHaveText("A");   // the start stands on the map meanwhile
  const asked = page.waitForRequest(PLAN);
  await page.mouse.click(270, 560);
  const url = new URL((await asked).url());
  const [fromLat, fromLon] = url.searchParams.get("from")!.split(",").map(Number);
  const [toLat, toLon] = url.searchParams.get("to")!.split(",").map(Number);
  expect(fromLat).toBeGreaterThan(toLat);   // the first tap was higher and to the left
  expect(fromLon).toBeLessThan(toLon);
  // This pair has no timed trip in the recording: the planner folds to its summary, and the map must show.
  const summary = page.locator(".trip.folded");
  await expect(summary).toBeVisible();
  expect((await summary.boundingBox())!.height).toBeLessThan(120);
  expect((await page.locator(".popwrap").boundingBox())!.height).toBeLessThan(140);
  await page.screenshot({ path: "test-results/pick-folded.png" });
});

test("«Διάλεξε στον χάρτη» is keyboard-operable via the crosshair control (Arrows, Enter, Space, Escape)", async ({ page, net }) => {
  await net.replay("athens-trip");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/athens/");
  await page.getByRole("button", { name: "Διαδρομή: ποιες γραμμές με πάνε" }).click();
  const chip = page.getByRole("button", { name: "Διάλεξε στον χάρτη" });
  const from = page.getByRole("combobox", { name: "Από" }), to = page.getByRole("combobox", { name: "Προς" });
  const crosshair = page.locator(".map-pick-crosshair");

  // Escape cancels from the focused crosshair without filling the field.
  await page.getByRole("option", { name: "Διάλεξε στον χάρτη" }).click();
  await expect(crosshair).toBeVisible();
  await expect(crosshair).toHaveAttribute("tabindex", "0");
  await expect(crosshair).toHaveAttribute("role", "application");
  await expect(crosshair).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(crosshair).toHaveCount(0);
  await expect(from).toHaveValue("");

  // Arrow keys pan the map and Enter confirms the start endpoint.
  await chip.click();
  await expect(crosshair).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(crosshair).toHaveCount(0);
  await expect(from).toHaveValue(/Κοντά σε|Σημείο στον χάρτη/);

  // Shift+Arrow pans further and Space confirms the destination endpoint.
  await chip.click();
  await expect(crosshair).toBeFocused();
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowDown");
  const asked = page.waitForRequest(PLAN);
  await page.keyboard.press("Space");
  const url = new URL((await asked).url());
  const [fromLat, fromLon] = url.searchParams.get("from")!.split(",").map(Number);
  const [toLat, toLon] = url.searchParams.get("to")!.split(",").map(Number);
  expect(fromLat).toBeGreaterThan(toLat);
  expect(fromLon).toBeLessThan(toLon);
  await expect(page.locator(".trip.folded")).toBeVisible();
  await expect(page.locator(".trip.folded")).toContainText(/Κοντά σε|Σημείο στον χάρτη/);
});

test("a trip link opens the planner with its two ends; the link leaves the address bar", async ({ page, net }) => {
  await net.replay("athens-trip");
  await page.emulateMedia({ reducedMotion: "reduce" });
  const asked = page.waitForRequest(PLAN);
  await page.goto(`/athens/?from=37.97625,23.73625&to=38.07375,23.80875&fn=${encodeURIComponent("Σύνταγμα")}&tn=${encodeURIComponent("Κηφισιά")}`);
  await expect(page.getByRole("combobox", { name: "Από" })).toHaveValue("Σύνταγμα");
  await expect(page.getByRole("combobox", { name: "Προς" })).toHaveValue("Κηφισιά");
  expect((await asked).url()).toContain("from=37.97625,23.73625&to=38.07375,23.80875");
  await expect(page.locator(".cards .card").first()).toBeVisible();
  await expect.poll(() => new URL(page.url()).search).not.toContain("from=");
});

test("the mode chips ask for the chosen modes only, and the choice stays", async ({ page, net }) => {
  await net.replay("athens-trip");
  await plan(page);
  const cards = page.locator(".cards .card");
  await expect(cards).toHaveCount(3);   // the recording is all metro
  const modes = page.getByRole("group", { name: "Μέσα" });
  const asked = page.waitForRequest(r => PLAN.test(r.url()) && r.url().includes("modes="));
  await modes.getByRole("button", { name: "Μετρό" }).click();
  expect((await asked).url()).toContain("modes=bus,tram,suburban");
  // No metro trip stays, also when the server ignores the parameter: the bus lines of the stop index show.
  await expect(cards).toHaveCount(0);
  await modes.getByRole("button", { name: "Λεωφορείο" }).click();
  await expect(page.getByText("Καμία διαδρομή με αυτά τα μέσα.")).toBeVisible();
  // Each chip fits the phone in one row, with a finger's height.
  const boxes = await modes.getByRole("button").evaluateAll(bs => bs.map(b => b.getBoundingClientRect().toJSON()));
  expect(new Set(boxes.map(b => Math.round(b.y))).size).toBe(1);
  expect(Math.min(...boxes.map(b => b.height))).toBeGreaterThanOrEqual(40);
  await page.reload();
  await plan(page);
  await expect(page.getByRole("group", { name: "Μέσα" }).getByRole("button", { name: "Μετρό" })).toHaveAttribute("aria-pressed", "false");
});

test("a result is one compact row", async ({ page, net }) => {
  await net.replay("athens-trip");
  await plan(page);
  const card = page.locator(".cards .card").first();
  await expect(card).toBeVisible();
  expect((await card.boundingBox())!.height).toBeLessThanOrEqual(90);
});

test("route steps support keyboard Tab navigation, Enter and Space leg preview, and sibling controls without double-triggering", async ({ page, net }) => {
  await net.replay("athens-trip");
  net.answer(/\/v2\/stops\/stasy/, {
    stop: { id: "stasy:ομονοια-metro", name: "Ομόνοια", lat: 37.98418, lon: 23.72869, modes: ["metro"], lines: [] },
    lines: [{ id: "stasy:M1", label: "M1" }],
    arrivals: [],
  });
  await plan(page);
  await page.locator(".cards .card").first().click();
  const steps = page.getByRole("list", { name: "Βήματα" });
  await expect(steps).toBeVisible();

  const previewButtons = steps.locator("button.step-preview");
  const count = await previewButtons.count();
  expect(count).toBeGreaterThanOrEqual(2);
  // Every leg preview trigger is a native button with no nested interactive descendants.
  const nestedInteractive = await previewButtons.evaluateAll(bs =>
    bs.filter(b => b.querySelector("button, a")).length,
  );
  expect(nestedInteractive).toBe(0);
  for (let i = 0; i < count; i++) {
    await expect(previewButtons.nth(i)).toHaveAttribute("aria-pressed", "false");
  }

  // Tab from the Telegram button into the steps list until the first preview button receives focus.
  await page.getByRole("button", { name: "Στείλε το στο Telegram" }).focus();
  const tabUntil = async (target: ReturnType<typeof previewButtons.nth>) => {
    for (let i = 0; i < 20; i++) {
      await page.keyboard.press("Tab");
      if (await target.evaluate(el => el === document.activeElement)) return true;
    }
    return false;
  };

  const firstBtn = previewButtons.first();
  expect(await tabUntil(firstBtn)).toBe(true);
  await page.keyboard.press("Enter");
  await expect(firstBtn).toHaveAttribute("aria-pressed", "true");
  await expect(firstBtn.locator("xpath=ancestor::li[1]")).toHaveClass(/preview/);

  const secondBtn = previewButtons.nth(1);
  expect(await tabUntil(secondBtn)).toBe(true);
  await page.keyboard.press("Space");
  await expect(secondBtn).toHaveAttribute("aria-pressed", "true");
  await expect(firstBtn).toHaveAttribute("aria-pressed", "false");
  await expect(secondBtn.locator("xpath=ancestor::li[1]")).toHaveClass(/preview/);

  // Clicking a sibling stop-board button on a non-previewed ride step opens its inline board without changing the previewed leg.
  const rideStep = steps.locator(".st.ride").first();
  const ridePreview = rideStep.locator("button.step-preview");
  await firstBtn.click();
  await expect(firstBtn).toHaveAttribute("aria-pressed", "true");
  await expect(ridePreview).toHaveAttribute("aria-pressed", "false");
  await rideStep.locator("button.sname").first().click();
  await expect(rideStep.locator(".inline-board")).toBeVisible();
  await expect(firstBtn).toHaveAttribute("aria-pressed", "true");
  await expect(ridePreview).toHaveAttribute("aria-pressed", "false");
});

test("origin and destination inputs show visible accent focus rings in light and dark themes without clipping", async ({ page, net }) => {
  await net.replay("athens-trip");
  await page.goto("/athens/");
  await page.getByRole("button", { name: "Διαδρομή: ποιες γραμμές με πάνε" }).click();
  const fromInput = page.locator("#trip-from");
  const toInput = page.locator("#trip-to");
  const ends = page.locator(".ends");
  await expect(fromInput).toBeVisible();
  await expect(toInput).toBeVisible();

  for (const [theme, expectedAccent] of [["light", "rgb(26, 86, 196)"], ["dark", "rgb(138, 180, 248)"]] as const) {
    await page.evaluate(t => { document.documentElement.dataset.theme = t; }, theme);
    // Tab into #trip-from from the close button, then Tab to #trip-to.
    await page.getByRole("button", { name: "Κλείσιμο διαδρομής" }).focus();
    await page.keyboard.press("Tab");
    await expect(fromInput).toBeFocused();

    for (const input of [fromInput, toInput]) {
      const style = await input.evaluate(el => {
        const cs = getComputedStyle(el);
        return { outlineStyle: cs.outlineStyle, outlineWidth: cs.outlineWidth, outlineColor: cs.outlineColor };
      });
      expect(style.outlineStyle).toBe("solid");
      expect(style.outlineWidth).toBe("2px");
      expect(style.outlineColor).toBe(expectedAccent);

      const inputBox = (await input.boundingBox())!;
      const endsBox = (await ends.boundingBox())!;
      expect(inputBox.y).toBeGreaterThanOrEqual(endsBox.y);
      expect(inputBox.y + inputBox.height).toBeLessThanOrEqual(endsBox.y + endsBox.height);
      expect(inputBox.x).toBeGreaterThanOrEqual(endsBox.x);
      expect(inputBox.x + inputBox.width).toBeLessThanOrEqual(endsBox.x + endsBox.width);
      const endsOverflow = await ends.evaluate(el => getComputedStyle(el).overflow);
      expect(endsOverflow).not.toBe("hidden");

      if (input === fromInput) {
        await page.keyboard.press("Escape");   // close suggestion list before tabbing to #trip-to
        await page.keyboard.press("Tab");
        await expect(toInput).toBeFocused();
      }
    }
  }
});

