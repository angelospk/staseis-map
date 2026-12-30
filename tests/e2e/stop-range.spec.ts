// The first bus of a stop card's row as a range of minutes (web#150), on a recorded board with the rev 28 fields added.
import type { Page } from "@playwright/test";
import { expect, test } from "./net";

const BOARD = /\/v1\/stops\/240039(?:\?|$)/;
type Row = Record<string, unknown> & { at: number };

const setup = async (page: Page, net: { replay(n: string): Promise<void>; edit(m: RegExp, f: (b: any) => any): void }, firstS = 130) => {
  await net.replay("athens-910");
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
  net.edit(BOARD, board => {
    const row = (inS: number, headsign: string, extra: object = {}): Row => {
      const half = Math.round(35 + .14 * inS);
      return { ...board.arrivals[0], headsign, variant: "", vehicle: `v${inS}`, eta_s: inS, at: now + inS, delay_s: 0, stops_away: 4,
        distance_m: 1500, position_at: now - 10, at_low: now + inS - half, at_high: now + inS + half, ...extra };
    };
    return { ...board, updated_at: now, arrivals: [row(310, "ΑΛΦΑ"), row(1000, "ΑΛΦΑ"), row(firstS, "ΒΗΤΑ"), row(730, "ΓΑΜΜΑ"),
      row(610, "ΔΕΛΤΑ", { waiting: true, at_low: undefined, at_high: undefined }),
      row(480, "ΕΨΙΛΟΝ", { at_low: undefined, at_high: undefined })] };
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
};
const rows = (page: Page) => page.getByRole("list", { name: "Επόμενα λεωφορεία" }).getByRole("listitem");
// Every row is of line 910 with one destination on screen: the headsign is in its tooltip.
const row = (page: Page, headsign: string) => rows(page).filter({ has: page.getByTitle(headsign) }).getByRole("button").first();
const digits = (page: Page) => rows(page).locator(".eta .digits");

for (const scheme of ["light", "dark"] as const) {
  test(`a stop card shows the measured range of the next bus (${scheme})`, async ({ page, net }, info) => {
    await setup(page, net);
    net.answer(/\/styles\/(?:dark|colorful-dark\/style\.json)$/, { version: 8, sources: {}, layers: [] });   // recorded in light only
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto("/athens/stop/oasa-240039");
    await expect(digits(page)).toHaveText(["2′", "3–7′", "8′", "~10′", "~12′"]);
    await expect(row(page, "ΑΛΦΑ")).toHaveAccessibleName(/ζωντανά: σε 3 έως 7 λεπτά/);
    await expect(row(page, "ΑΛΦΑ")).toContainText("μετά 17′");
    await expect(row(page, "ΓΑΜΜΑ")).toHaveAccessibleName(/ζωντανά: περίπου 12 λεπτά/);
    await expect(row(page, "ΔΕΛΤΑ")).toContainText("στην αφετηρία");
    await expect(row(page, "ΔΕΛΤΑ")).not.toContainText("στάσεις πριν");
    await expect(row(page, "ΑΛΦΑ").locator(".mid small")).toHaveText("στην ώρα του · 4 στάσεις πριν");
    expect(await row(page, "ΑΛΦΑ").locator(".mid small").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    // Nothing is cut or pushed out at 390 px.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const card = page.getByRole("region", { name: /^Στάση / });
    expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await row(page, "ΔΕΛΤΑ").locator(".mid small").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`range-${scheme}.png`) });
    expect(net.missing.filter(u => !/\/vehicles\/tiles\//.test(u))).toEqual([]);
  });
}

test("a board whose refresh failed shows about, never a range", async ({ page, net }) => {
  await setup(page, net);
  await page.goto("/athens/stop/oasa-240039");
  await expect(digits(page).nth(1)).toHaveText("3–7′");
  net.fail(BOARD);
  await page.clock.fastForward(20_001);
  await expect(page.getByText("Δεν ανανεώθηκε", { exact: true })).toBeVisible();
  await expect(digits(page)).toHaveText([/^~2′$/, /^~5′$/, /^~8′$/, /^~10′$/, /^~12′$/]);
  await expect(rows(page).filter({ hasText: "στην αφετηρία" })).toHaveCount(0);
  await expect(rows(page).nth(1).getByRole("button").first()).toHaveAccessibleName(/περίπου 5 λεπτά/);
});

test("the help tells what the range means", async ({ page, net }) => {
  await setup(page, net);
  await page.goto("/athens/");
  await page.getByRole("button", { name: "Τι σημαίνει κάθε σύμβολο" }).click();
  await expect(page.getByText(/^Το 3–7′ σημαίνει ότι το λεωφορείο έρχεται συνήθως/)).toBeVisible();
});

test("the line card says the same range at the stop it was opened from", async ({ page, net }, info) => {
  await setup(page, net, 250);
  await page.goto("/athens/stop/oasa-240039");
  await expect(digits(page).first()).toHaveText("2–6′");
  await row(page, "ΒΗΤΑ").click();
  const next = page.locator(".ls .next");
  await expect(next).toBeVisible();
  await expect(next).toContainText("ζωντανά: σε 2 έως 6 λεπτά");
  await page.screenshot({ path: info.outputPath("line-stop.png") });
  expect(await page.locator(".ls").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});
