// The cards over the map, from a deep link, on recorded answers (tests/e2e/net.ts).
import { expect, test } from "./net";

test.describe("line card", () => {
  test("shows the line, its directions, its stops and the buses on it", async ({ page, net }) => {
    await net.replay("athens-line");
    await page.goto("/athens/line/oasa-040");
    await expect(page.getByText("Πειραιάς - Σύνταγμα")).toBeVisible();
    await expect(page.getByRole("button", { name: /Σύνταγμα/ }).first()).toBeVisible();
    await expect(page.getByText(/Οχήματα τώρα · [1-9]/)).toBeVisible();
    await expect(page.getByText("Σκαλάκια")).toBeVisible();
    // Metro, tram and Proastiakos step aside while a bus line is open, and come back when it closes (as on the app).
    await expect(page.locator(".map")).toHaveAttribute("data-rail", "off");
    await page.getByRole("button", { name: /Κλείσιμο/ }).first().click();
    await expect(page.locator(".map")).toHaveAttribute("data-rail", "on");
    expect(net.missing).toEqual([]);
    expect(net.errors).toEqual([]);
  });

  // B5, 2027-01-01: /v2 may number the two directions the other way round than the card's labels do.
  for (const turned of [false, true]) {
    test(`each direction's stops end where its label says${turned ? ", with /v2's two directions turned round" : ""}`, async ({ page, net }) => {
      await net.replay("athens-line");
      if (turned) net.edit(/\/v2\/lines\/oasa%3A040$/, body => {
        const b = body as { patterns: { direction: number }[] };
        return { ...b, patterns: b.patterns.map(p => ({ ...p, direction: 1 - p.direction })) };
      });
      await page.goto("/athens/line/oasa-040");
      const dirs = page.getByRole("group", { name: "Κατεύθυνση" }).getByRole("button");
      await expect(dirs).toHaveText(["Σύνταγμα", "Πειραιάς"]);
      for (const end of ["Σύνταγμα", "Πειραιάς"]) {
        await dirs.filter({ hasText: end }).click();
        await expect(page.locator(".strip .stop .nm").last()).toHaveText(end);
      }
    });
  }

  test("a line whose live poll is still warming up keeps its stops", async ({ page, net }) => {
    await net.replay("athens-line");
    // After a restart the server answers a line it has not polled yet with 503 warming_up (staseis-rt http.go).
    net.answer(/transit\.haroldpoi\.dev\/v1\/lines\/040$/, { error: "warming_up" }, 503);
    net.answer(/transit\.haroldpoi\.dev\/v2\/lines\/oasa%3A040\/vehicles/, { sources: [{ id: "oasa", state: "warming_up" }], vehicles: [] });
    await page.goto("/athens/line/oasa-040");
    await expect(page.getByText("Πειραιάς - Σύνταγμα")).toBeVisible();
    await expect(page.getByText("Σκαλάκια")).toBeVisible();
    await expect(page.getByText("Δεν φόρτωσε η γραμμή")).toHaveCount(0);
  });

  test("a notice on the line shows with a drawn warning mark, not an emoji (as on the app)", async ({ page, net }) => {
    await net.replay("athens-line");
    net.answer(/transit\.haroldpoi\.dev\/v2\/alerts$/, { alerts: [{ id: "t1", title: "Εκτροπή της γραμμής 040", url: "https://www.oasa.gr/news/1",
      published: 1796752119, from: null, until: null, lines: ["oasa:040"], stops: [], modes: ["bus"], urgent: false, source: "oasa" }] });
    await page.goto("/athens/line/oasa-040");
    const notice = page.locator("ul.dis summary").filter({ hasText: "Εκτροπή" });
    await expect(notice).toBeVisible();
    await expect(notice.locator("svg.icon")).toHaveCount(1);
    expect(await notice.innerText()).not.toMatch(/[\u2600-\u27BF]/u);
    await notice.click();
    const link = page.locator("ul.dis").getByRole("link", { name: /ΟΑΣΑ/ });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", "https://www.oasa.gr/news/1");
    await expect(page.locator("ul.dis details p")).toContainText("Εκτροπή της γραμμής 040");
  });

  test("with no network, the card says the line did not load", async ({ page, net }) => {
    await net.replay("athens-line");
    net.fail(/transit\.haroldpoi\.dev|angelospk\.github\.io/);
    await page.goto("/athens/line/oasa-040");
    await expect(page.getByText("Δεν φόρτωσε η γραμμή. Δοκίμασε ξανά.")).toBeVisible();
  });
});

test.describe("bus card (citybus.gr)", () => {
  const bus = "/patras/?line=pat%3A609&vehicle=pat%3A1617832451471360652";

  test("a run matched from the timetable reads «Πιθανό δρομολόγιο» (staseis-rt #200)", async ({ page, net }) => {
    await net.replay("patras-line"); // recorded 2026-12-08 19:48: this device-id bus has trip_guess true
    await page.goto(bus);
    await expect(page.getByText("Πιθανό δρομολόγιο 19:35")).toBeVisible();
    await expect(page.getByRole("button", { name: "Πλάτανος", exact: true })).toBeVisible(); // its stops ahead, in title case
    // Where it goes: whole (up to two lines), not cut with «…», as on the app.
    const dest = page.getByRole("heading", { name: "→ Νοσοκομείο Πανεπιστήμιο Ερμού" });
    await expect(dest).toBeVisible();
    expect(await dest.evaluate(e => e.scrollWidth <= e.clientWidth && e.scrollHeight <= e.clientHeight + 1)).toBe(true);
  });

  test("the line's number in the header opens the line, in the bus's direction (as on the app)", async ({ page, net }) => {
    await net.replay("patras-line");
    await page.goto(bus);
    await expect(page.getByText("Πιθανό δρομολόγιο 19:35")).toBeVisible();
    await expect(page.locator("button.foot")).toHaveCount(0);   // no second way at the card's foot
    await page.getByRole("button", { name: "Η γραμμή 609" }).click();
    await expect(page.getByText(/Οχήματα τώρα · [1-9]/)).toBeVisible();
    await expect(page).toHaveURL(/\/patras\/line\/pat-609/);
    await expect(page).not.toHaveURL(/vehicle=/);
    // The line framed moves the map onto city tiles the recording lacks: only those may be missing.
    expect(net.missing.filter(u => !/\/vehicles\/tiles\//.test(u))).toEqual([]);
  });

  test("Back from a bus's line badge returns to that bus, in-app and in browser history", async ({ page, net }) => {
    await net.replay("patras-line");
    await page.goto("/patras/line/pat-609?dir=0");   // to Ερμού, where its buses go
    await expect(page.getByText(/Οχήματα τώρα · [1-9]/)).toBeVisible();
    await page.locator(".strip button.veh").first().click();
    await expect(page).toHaveURL(/vehicle=pat%3A/);
    const badge = page.getByRole("button", { name: "Η γραμμή 609" });
    await badge.click();
    await expect(page).toHaveURL(/\/patras\/line\/pat-609/);
    await expect(page.getByText(/Οχήματα τώρα · [1-9]/)).toBeVisible();
    // In-app Back: the line badge opens a new step above the bus.
    await page.getByRole("button", { name: /^Πίσω στο / }).click();
    await expect(page).toHaveURL(/vehicle=pat%3A/);
    await expect(badge).toBeVisible();
    // The browser's own Back returns to the bus as well.
    await badge.click();
    await expect(page).toHaveURL(/\/patras\/line\/pat-609/);
    await page.goBack();
    await expect(page).toHaveURL(/vehicle=pat%3A/);
    await expect(badge).toBeVisible();
    expect(net.missing.filter(u => !/\/vehicles\/tiles\//.test(u))).toEqual([]);
  });

  test("a run the bus's own code names reads «Δρομολόγιο»", async ({ page, net }) => {
    await net.replay("patras-line");
    net.edit(/staseis-rt\.haroldpoi\.dev\/pat\/v1\/lines\/609$/, b => ({
      ...b,
      vehicles: b.vehicles.map((v: Record<string, unknown>) => ({ ...v, trip_guess: false })),
    }));
    await page.goto(bus);
    await expect(page.getByText("Δρομολόγιο 19:35", { exact: true })).toBeVisible();
    await expect(page.getByText(/Πιθανό/)).toHaveCount(0);
  });
});
