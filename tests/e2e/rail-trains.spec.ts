// The map's train layer polls both rail groups from /v2: metro/tram (/v2/vehicles/rail) with their
// motions and the Proastiakos (/v2/vehicles/suburban) with its GPS fixes.
import { expect, test } from "./net";

test("the map polls and draws both rail groups from /v2", async ({ page, net }) => {
  await net.replay("rail-trains");
  const asked: string[] = [];
  page.on("request", r => {
    const p = new URL(r.url()).pathname;
    if (/\/v1\/rail\/(?:stasy|suburban)\/vehicles$/.test(p) || /\/v2\/vehicles\/(?:rail|suburban)$/.test(p)) asked.push(p);
  });
  // Let the base map finish loading too, so the recording (and replay) needs no missing style files.
  const planet = page.waitForResponse(r => r.url() === "https://tiles.openfreemap.org/planet");
  const spriteJson = page.waitForResponse(r => /\/sprites\/ofm_f384\/ofm@2x\.json$/.test(r.url()));
  const spritePng = page.waitForResponse(r => /\/sprites\/ofm_f384\/ofm@2x\.png$/.test(r.url()));
  const cityTile = page.waitForResponse(r => r.url() === "https://transit.haroldpoi.dev/v1/vehicles/tiles/9/289/197");
  await page.goto("/athens/");
  await page.getByRole("button", { name: "Ρυθμίσεις", exact: true }).click();
  await expect(page.getByText(/Μετρό, τραμ, τρένα · [1-9]\d* τώρα/)).toBeVisible();
  await Promise.all([planet, spriteJson, spritePng, cityTile]);
  expect(asked).toEqual(expect.arrayContaining(["/v2/vehicles/rail", "/v2/vehicles/suburban"]));
  expect(asked.some(p => p.startsWith("/v1/rail/"))).toBe(false);
  expect(net.missing).toEqual([]);
});
