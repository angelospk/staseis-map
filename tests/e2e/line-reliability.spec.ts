// A line's unseen trips under its quality pill (web#149), from the central file of the stats branch.
import reliability from "../fixtures/reliability-v1.json" with { type: "json" };
import { expect, test } from "./net";

test("the line card tells how many trips were not seen, on weekdays and at weekends", async ({ page, net }, info) => {
  await net.replay("athens-search-line");
  net.answer(/\/stats\/v1\/reliability\.json$/, reliability);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/athens/line/oasa-040");
  const block = page.getByRole("group", { name: "Αξιοπιστία γραμμής" });
  await block.scrollIntoViewIfNeeded();
  await expect(block).toBeVisible();
  await expect(block).toContainText("Δεν φάνηκαν καθημερινές 7% (87/1240) · Σαββατοκύριακα 10% (31/300)");
  await expect(block).toContainText("29/11–26/12 · 24 πλήρεις μέρες. Μπορεί να έλειπε μόνο το GPS.");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("reliability.png") });
});

test("the block stays hidden when neither source answers", async ({ page, net }) => {
  await net.replay("athens-search-line");
  net.fail(/\/stats\/v1\/(?:reliability|index)\.json$/);
  const tried = page.waitForRequest(/\/stats\/v1\/index\.json$/);   // the fallback, after the central file failed
  await page.goto("/athens/line/oasa-040");
  await tried;
  await expect(page.getByRole("button", { name: "Δρομολόγια σήμερα" })).toBeVisible();
  await expect(page.getByRole("group", { name: "Αξιοπιστία γραμμής" })).toHaveCount(0);
});
