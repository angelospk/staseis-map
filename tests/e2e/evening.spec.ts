// The evening «Τελευταία για σπίτι» card (web#108): with Home saved and the rider away in the evening,
// «Κοντά σου» and «Αγαπημένα» show the last rides home, a backup option and a leave reminder.
import { expect, test } from "./net";

const FROM = [37.9755, 23.7356] as const;
const HOME = [37.8926, 23.7471] as const;
const BOARD = [37.974, 23.735] as const;
const TRANSFER = [37.951, 23.739] as const;
const OFF = [37.894, 23.747] as const;

function eveningPlan(now: number, trips: { start: number; run: string; line: string; change: boolean }[], last = true) {
  const point = (p: readonly number[], stop: string | null = null) => ({ lat: p[0], lon: p[1], stop });
  const leg = (kind: "walk" | "ride", a: readonly number[], b: readonly number[], start: number, end: number,
    extra: Record<string, unknown> = {}) => ({
    kind, from: point(a, (extra.fromStop as string | null) ?? null), to: point(b, (extra.toStop as string | null) ?? null),
    depart_at: now + start, arrive_at: now + end, distance_m: kind === "walk" ? 100 : null,
    shape: [a, b], mode: "bus", ...extra,
  });
  const itinerary = (start: number, run: string, line: string, change: boolean) => {
    const end = start + (change ? 930 : 690);
    const legs = [
      leg("walk", FROM, BOARD, start, start + 120, { fromStop: null, toStop: "oasa:1" }),
      leg("ride", BOARD, change ? TRANSFER : OFF, start + 120, start + 600,
        { fromStop: "oasa:1", toStop: change ? "oasa:2" : "oasa:3", line, run, headsign: "Κέντρο", hops: 3 }),
      ...(change ? [
        leg("walk", TRANSFER, TRANSFER, start + 600, start + 630, { fromStop: "oasa:2", toStop: "oasa:2" }),
        leg("ride", TRANSFER, OFF, start + 690, start + 840,
          { fromStop: "oasa:2", toStop: "oasa:3", line: "oasa:550", run: "link", headsign: "Νότος", hops: 4 }),
      ] : []),
      leg("walk", OFF, HOME, end - 90, end, { fromStop: "oasa:3", toStop: null }),
    ];
    return { depart_at: now + start, arrive_at: now + end, duration_s: end - start, transfers: change ? 1 : 0,
      walk_m: 300, modes: ["bus"], legs };
  };
  const line = (id: string, label: string) => ({ id, mode: "bus", label, name: label, name_en: null, color: "#1122AA", text_color: "#ffffff", source: "oasa" });
  const stop = (id: string, name: string, p: readonly number[]) => ({ id, name, name_en: null, lat: p[0], lon: p[1], modes: ["bus"], lines: [], source: "oasa" });
  return {
    service_day: "2026-12-10", from: { lat: FROM[0], lon: FROM[1] }, to: { lat: HOME[0], lon: HOME[1] },
    after: now, last, itineraries: trips.map(t => itinerary(t.start, t.run, t.line, t.change)), walk_only: null,
    lines: { "oasa:040": line("oasa:040", "040"), "oasa:550": line("oasa:550", "550"), "oasa:X14": line("oasa:X14", "X14") },
    stops: { "oasa:1": stop("oasa:1", "Σύνταγμα", BOARD), "oasa:2": stop("oasa:2", "Αλλαγή", TRANSFER), "oasa:3": stop("oasa:3", "Ελληνικό", OFF) },
    sources: [],
  };
}

const eveningBoard = (firstAt: number, missing = false) => ({
  stop: { id: "oasa:1", name: "Σύνταγμα" }, lines: [],
  arrivals: [
    { run: "other", at: firstAt - 400, source: "live", line: "oasa:040" },
    ...(!missing ? [{ run: "first", at: firstAt, source: "live", vehicle: "oasa:vehicle:42" }] : []),
  ],
});

test.beforeEach(async ({ page, context, net }) => {
  await net.replay("athens-trip");
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: FROM[0], longitude: FROM[1] });
  await page.addInitScript(() => {
    const w = window as unknown as { __notes: { title: string; body?: string }[] };
    w.__notes = [];
    class TestNotification {
      static permission = "granted";
      static requestPermission = () => Promise.resolve("granted");
      constructor(title: string, opts?: { body?: string }) { w.__notes.push({ title, body: opts?.body }); }
    }
    Object.defineProperty(window, "Notification", { value: TestNotification, configurable: true });
    localStorage.setItem("places.v1.athens", JSON.stringify([
      { kind: "home", place: { label: "Σπίτι", pts: [[37.8926, 23.7471]] } },
    ]));
  });
  // Nearby stop boards outside the fixture (the evening card uses the specific oasa:1 board below).
  net.answer(/\/v2\/stops\/oasa(?:%3A|:)\d+(?:\?|$)/, { stop: { id: "oasa:0", name: "Στάση" }, lines: [], arrivals: [] });
});

test("evening home card lists last rides, backup and leave reminder", async ({ page, net }) => {
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
  const plan = eveningPlan(now, [
    { start: 480, run: "first", line: "oasa:040", change: true },
    { start: 1200, run: "later", line: "oasa:X14", change: false },
  ]);
  net.answer(/\/v2\/plan\?/, plan);
  net.answer(/\/v2\/stops\/oasa(?:%3A|:)1(?:\?|$)/, eveningBoard(now + 570));
  const lastReq = page.waitForRequest(r => {
    const u = new URL(r.url());
    return u.pathname === "/v2/plan" && u.searchParams.get("last") === "true";
  });
  await page.goto("/athens/");
  const req = new URL((await lastReq).url());
  expect(req.searchParams.get("last")).toBe("true");
  expect(req.searchParams.get("from")).toBe("37.97625,23.73625");   // ~250 m grid, not the exact fix
  expect(req.searchParams.get("to")).toBe("37.89375,23.74625");
  expect(Number(req.searchParams.get("after")) % 60).toBe(0);

  const card = page.getByRole("region", { name: "Τελευταία για σπίτι" });
  await expect(card).toBeVisible();
  await expect(card).toContainText("040 → 550");
  await expect(card).toContainText(/\d+′/);

  await card.getByRole("button", { name: /Τελευταία για σπίτι/ }).click();
  await expect(card).toContainText("Φύγε σε");
  await expect(card).toContainText("βάσει προγράμματος");
  await expect(card.getByRole("button", { name: /Αν το χάσεις, πάρε X14 · φύγε στις \d\d:\d\d/ })).toBeVisible();
  await card.getByRole("button", { name: "Ειδοποίηση αναχώρησης για το τελευταίο" }).click();
  await expect(card.getByRole("button", { name: "Ακύρωση ειδοποίησης" })).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("eveningReminder.v1.athens") ?? "null"))).not.toBeNull();

  // A trip row reuses the planner's map and steps.
  await card.locator("button.triprow").first().click();
  await expect(card.getByRole("list", { name: "Βήματα" })).toBeVisible();
  await expect(card.getByRole("list", { name: "Βήματα" })).toContainText("550");
  // The map's own control takes the route away, and the row is no longer pressed.
  await expect(page.locator(".trip-end")).toHaveCount(2);
  await page.getByRole("button", { name: "Διαγραφή διαδρομής" }).click();
  await expect(page.locator(".trip-end")).toHaveCount(0);
  await expect(card.locator("button.triprow").first()).toHaveAttribute("aria-pressed", "false");

  // The favourites surface mounts the same card.
  await page.getByRole("navigation", { name: "Κύρια" }).getByRole("button", { name: "Αγαπημένα", exact: true }).click();
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: /Τελευταία για σπίτι/ }).click();
  await expect(card.getByRole("button", { name: "Ακύρωση ειδοποίησης" })).toBeVisible();
  expect(net.missing.filter(u => !/fonts|vehicles\/tiles/.test(u))).toEqual([]);
  expect(net.errors.filter(e => !e.includes("404"))).toEqual([]);
});

test("evening card says when departure times are unavailable", async ({ page, net }) => {
  net.answer(/\/v2\/plan\?/, { error: "busy" }, 503);
  await page.goto("/athens/");
  const card = page.getByRole("region", { name: "Τελευταία για σπίτι" });
  await expect(card).toBeVisible();
  await expect(card).toContainText("Οι ώρες αναχώρησης δεν είναι διαθέσιμες.");
  expect(net.errors.filter(e => !e.includes("404") && !e.includes("503"))).toEqual([]);
});

test("evening leave reminder fires a notification at leave time", async ({ page, net }) => {
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
  // Departure at now + 50 s: walk 120 s, live board at now + 170 s.
  net.answer(/\/v2\/plan\?/, eveningPlan(now, [{ start: 50, run: "first", line: "oasa:040", change: false }]));
  net.answer(/\/v2\/stops\/oasa(?:%3A|:)1(?:\?|$)/, eveningBoard(now + 170));
  await page.goto("/athens/");
  const card = page.getByRole("region", { name: "Τελευταία για σπίτι" });
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: /Τελευταία για σπίτι/ }).click();
  await card.getByRole("button", { name: "Ειδοποίηση αναχώρησης για το τελευταίο" }).click();
  await expect(card.getByRole("button", { name: "Ακύρωση ειδοποίησης" })).toBeVisible();
  await page.clock.fastForward(51_000);
  await expect.poll(async () => (await page.evaluate(() => (window as unknown as { __notes: { title: string; body?: string }[] }).__notes))[0])
    .toEqual({ title: "Φύγε τώρα", body: "Τελευταία για σπίτι" });
  await expect(card.getByRole("button", { name: "Ακύρωση ειδοποίησης" })).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("eveningReminder.v1.athens"))).toBeNull();
  expect(net.errors.filter(e => !e.includes("404"))).toEqual([]);
});

test("evening reminder stays when another start point returns other trips", async ({ page, context, net }) => {
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
  net.answer(/\/v2\/plan\?/, eveningPlan(now, [{ start: 480, run: "first", line: "oasa:040", change: false }]));
  net.answer(/\/v2\/stops\/oasa(?:%3A|:)1(?:\?|$)/, eveningBoard(now + 600));
  await page.goto("/athens/");
  const card = page.getByRole("region", { name: "Τελευταία για σπίτι" });
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: /Τελευταία για σπίτι/ }).click();
  await card.getByRole("button", { name: "Ειδοποίηση αναχώρησης για το τελευταίο" }).click();
  await expect(card.getByRole("button", { name: "Ακύρωση ειδοποίησης" })).toBeVisible();
  const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem("eveningReminder.v1.athens") ?? "null"));
  const armed = await stored();
  expect(armed.at).toBe(now + 480);   // the ride at +600 s, less 120 s of walking

  // A live delay in the same place still moves the saved time, and the reminder keeps its context.
  net.answer(/\/v2\/stops\/oasa(?:%3A|:)1(?:\?|$)/, eveningBoard(now + 660));
  await page.clock.fastForward(20_000);
  await expect.poll(async () => (await stored()).at).toBe(now + 540);
  expect(await stored()).toEqual({ ...armed, at: now + 540 });

  // Reopening in the same place finds the reminder where it was left.
  await page.reload();
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: /Τελευταία για σπίτι/ }).click();
  await expect(card.getByRole("button", { name: "Ακύρωση ειδοποίησης" })).toBeVisible();
  const kept = await stored();

  // The rider moves to another cell: the plan there succeeds and has none of the old runs.
  await context.setGeolocation({ latitude: 37.96, longitude: 23.76 });
  net.answer(/\/v2\/plan\?/, eveningPlan(now, [
    { start: 600, run: "other-first", line: "oasa:X14", change: false },
  ]));
  const movedReq = page.waitForRequest(r => {
    const u = new URL(r.url());
    return u.pathname === "/v2/plan" && u.searchParams.get("from") === "37.96125,23.76125";
  });
  await page.clock.fastForward(31_000);
  await movedReq;
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: /Τελευταία για σπίτι/ }).click();
  // A plan for new ends is no evidence the original run was dropped: the reminder stays, and the card says so.
  await expect(card).toContainText("Ειδοποίηση για άλλη διαδρομή");
  await expect(card).toContainText(/φύγε στις \d\d:\d\d/);
  expect(await stored()).toEqual(kept);
  // Only the grid cells of the ends were stored, never the precise fix.
  expect(kept.from).toBe("37.97625,23.73625|37.89375,23.74625");
  // Nothing in this plan is that trip, so no row here pretends to own the reminder.
  await expect(card.getByRole("button", { name: "Ακύρωση ειδοποίησης", exact: true })).toHaveCount(0);

  await card.getByRole("button", { name: "Ακύρωση ειδοποίησης για άλλη διαδρομή" }).click();
  expect(await page.evaluate(() => localStorage.getItem("eveningReminder.v1.athens"))).toBeNull();
  expect(net.errors.filter(e => !e.includes("404"))).toEqual([]);
});

test("evening reminder stays visible and cancellable when the new origin is walk-only", async ({ page, context, net }) => {
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
  net.answer(/\/v2\/plan\?/, eveningPlan(now, [{ start: 480, run: "first", line: "oasa:040", change: false }]));
  net.answer(/\/v2\/stops\/oasa(?:%3A|:)1(?:\?|$)/, eveningBoard(now + 600));
  await page.goto("/athens/");
  const card = page.getByRole("region", { name: "Τελευταία για σπίτι" });
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: /Τελευταία για σπίτι/ }).click();
  await card.getByRole("button", { name: "Ειδοποίηση αναχώρησης για το τελευταίο" }).click();
  await expect(card.getByRole("button", { name: "Ακύρωση ειδοποίησης" })).toBeVisible();

  // The rider moves to another cell: there the plan has no catchable rides, only a walk option.
  await context.setGeolocation({ latitude: 37.96, longitude: 23.76 });
  net.answer(/\/v2\/plan\?/, { ...eveningPlan(now, []), walk_only: { distance_m: 900, duration_s: 600 } });
  const movedReq = page.waitForRequest(r => {
    const u = new URL(r.url());
    return u.pathname === "/v2/plan" && u.searchParams.get("from") === "37.96125,23.76125";
  });
  await page.clock.fastForward(31_000);
  await movedReq;
  await expect(card).toBeVisible();
  // The origin change collapses the card and the walk-only branch shows only its Google Maps link.
  await expect(card.getByRole("link", { name: /Περπάτημα/ })).toBeVisible();
  await expect(card.getByRole("button", { name: /Τελευταία για σπίτι/ })).toHaveCount(0);
  // The saved reminder from the old origin stays visible and cancellable from the collapsed card.
  await expect(card).toContainText("Ειδοποίηση για άλλη διαδρομή");
  await expect(card).toContainText(/φύγε στις \d\d:\d\d/);
  await expect(card.getByRole("button", { name: "Ακύρωση ειδοποίησης για άλλη διαδρομή" })).toHaveCount(1);
  await card.getByRole("button", { name: "Ακύρωση ειδοποίησης για άλλη διαδρομή" }).click();
  expect(await page.evaluate(() => localStorage.getItem("eveningReminder.v1.athens"))).toBeNull();
  await expect(card).not.toContainText("Ειδοποίηση για άλλη διαδρομή");
  expect(net.errors.filter(e => !e.includes("404"))).toEqual([]);
});

test("evening reminder is cancelled when its own run is dropped", async ({ page, net }) => {
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
  // The last trip of the night is the one that carries the reminder link.
  net.answer(/\/v2\/plan\?/, eveningPlan(now, [{ start: 480, run: "first", line: "oasa:040", change: false }]));
  net.answer(/\/v2\/stops\/oasa(?:%3A|:)1(?:\?|$)/, eveningBoard(now + 600));
  await page.goto("/athens/");
  const card = page.getByRole("region", { name: "Τελευταία για σπίτι" });
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: /Τελευταία για σπίτι/ }).click();
  await card.getByRole("button", { name: "Ειδοποίηση αναχώρησης για το τελευταίο" }).click();
  await expect(card.getByRole("button", { name: "Ακύρωση ειδοποίησης" })).toBeVisible();

  // In its own context the run disappears from the board and from the next rides: the reminder goes with it.
  const freshReq = page.waitForRequest(r => {
    const u = new URL(r.url());
    return u.pathname === "/v2/plan" && !u.searchParams.has("last");
  });
  net.answer(/\/v2\/stops\/oasa(?:%3A|:)1(?:\?|$)/, eveningBoard(now + 600, true));
  await page.clock.fastForward(20_000);
  await freshReq;
  await expect.poll(async () => page.evaluate(() => localStorage.getItem("eveningReminder.v1.athens"))).toBeNull();
  await expect(card.getByRole("button", { name: "Ακύρωση ειδοποίησης" })).toHaveCount(0);
  expect(net.errors.filter(e => !e.includes("404"))).toEqual([]);
});

test("evening card shows metro station steps", async ({ page, net }) => {
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
  type LoosePlan = {
    lines: Record<string, Record<string, unknown>>;
    itineraries: { depart_at: number; arrive_at: number; legs: { depart_at: number; arrive_at: number; mode: string; line?: string }[] }[];
  };
  const plan = eveningPlan(now, [{ start: 480, run: "first", line: "stasy:M2", change: false }]) as unknown as LoosePlan;
  plan.lines["stasy:M2"] = { id: "stasy:M2", mode: "metro", label: "M2", name: "M2", name_en: null, color: "#1122AA", text_color: "#ffffff", source: "stasy" };
  const it = plan.itineraries[0]!;
  const first = it.legs[0]!, ride = it.legs[1]!, last = it.legs[2]!;
  first.depart_at = now + 480; first.arrive_at = now + 720;
  ride.depart_at = now + 720; ride.arrive_at = now + 1200; ride.mode = "metro"; ride.line = "stasy:M2";
  last.depart_at = now + 1200; last.arrive_at = now + 1500;
  it.depart_at = now + 480; it.arrive_at = now + 1500;
  net.answer(/\/v2\/plan\?/, plan);
  net.answer(/\/v2\/stops\/oasa(?:%3A|:)1(?:\?|$)/, eveningBoard(now + 720));
  await page.goto("/athens/");
  const card = page.getByRole("region", { name: "Τελευταία για σπίτι" });
  await expect(card).toBeVisible();
  await expect(card).toContainText("M2");
  await card.getByRole("button", { name: /Τελευταία για σπίτι/ }).click();
  await card.locator("button.triprow").first().click();
  const steps = card.getByRole("list", { name: "Βήματα" });
  await expect(steps).toContainText("Στην αποβάθρα · σταθμός Σύνταγμα");
  await expect(steps).toContainText("Έξοδος από τον σταθμό Ελληνικό");
  expect(net.errors.filter(e => !e.includes("404"))).toEqual([]);
});

test("evening card moves to Plan B after a dropped run", async ({ page, net }) => {
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
  const plan = eveningPlan(now, [
    { start: 480, run: "first", line: "oasa:040", change: true },
    { start: 1200, run: "later", line: "oasa:X14", change: false },
  ]);
  net.answer(/\/v2\/plan\?/, plan);
  net.answer(/\/v2\/stops\/oasa(?:%3A|:)1(?:\?|$)/, eveningBoard(now + 570));
  await page.goto("/athens/");
  const card = page.getByRole("region", { name: "Τελευταία για σπίτι" });
  await expect(card).toContainText("040 → 550");

  const freshReq = page.waitForRequest(r => {
    const u = new URL(r.url());
    return u.pathname === "/v2/plan" && !u.searchParams.has("last");
  });
  net.answer(/\/v2\/stops\/oasa(?:%3A|:)1(?:\?|$)/, eveningBoard(now + 570, true));
  await page.clock.fastForward(20_000);
  await freshReq;
  await expect(card).toContainText("X14");
  await expect(card).not.toContainText("040 → 550");
  await expect(card).toContainText("βάσει προγράμματος");
  expect(net.errors.filter(e => !e.includes("404"))).toEqual([]);
});
