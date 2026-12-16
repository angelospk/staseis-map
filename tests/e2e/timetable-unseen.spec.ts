import { expect, test } from "./net";

for (const expired of [false, true]) {
  test(`future unseen departures stay upcoming: ${expired ? "expired fallback" : "daily schedule"}`, async ({ page, net }) => {
    await net.replay("athens-line");
    await page.clock.setFixedTime(new Date("2026-12-08T19:48:00+02:00"));
    net.answer(/\/v1\/lines\/040\/schedule$/, {
      line: "040", date: "2026-12-08", expired, source: expired ? "gtfs" : "oasa-daily",
      directions: [{ direction: 0, headsign: "ΣΥΝΤΑΓΜΑ", departures: [
        { t: "19:00", trip: "past-seen", seen: true },
        { t: "19:20", trip: "past-unseen", seen: false },
        { t: "19:48", trip: "current-unseen", seen: false },
        { t: "20:40", trip: "future-unseen", seen: false },
        { t: "21:10", trip: "future-unknown" },
      ] }],
    });
    await page.goto("/athens/line/oasa-040");
    await page.getByRole("button", { name: "Δρομολόγια σήμερα" }).click();
    await page.locator("#card-times").scrollIntoViewIfNeeded();
    const runs = page.getByRole("list", { name: "Δρομολόγια σήμερα" });
    await expect(runs).toBeVisible();
    await expect(runs.locator(".next")).toHaveText(["19:48", "20:40", "21:10"]);
    await expect(runs.locator(".missed")).toHaveText(["19:20"]);
    await expect(page.locator("#card-times .sum").first()).toContainText("έγιναν 1 από 2 ως τώρα");
    await expect(page.locator("#card-times .sum").first()).toContainText(expired ? "Ενδεικτικά, από παλιό πρόγραμμα" : "Πρόγραμμα ημέρας ΟΑΣΑ");
    expect(net.missing).toEqual([]);
    expect(net.errors).toEqual([]);
  });
}
