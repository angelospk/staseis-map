import { expect, test } from "./net";

test("saving the reviewed stops uses each corrected platform from the public index", async ({ page, net }) => {
  await net.replay("athens-910");
  // The backend board can be unavailable or carry the original coordinates.
  net.answer(/\/v1\/stops\/(?:340047|340048|61606)$/, { error: "warming_up" }, 503);
  for (const [id, lat, lon] of [
    ["340047", 37.93951, 23.71636],
    ["340048", 37.94148, 23.71679],
    ["61606", 37.99658, 23.74295],
  ] as const) {
    await page.goto(`/athens/stop/oasa-${id}`);
    await page.getByRole("button", { name: "Προσθήκη στις αγαπημένες" }).click();
    await expect.poll(() => page.evaluate(stop => {
      const favs = JSON.parse(localStorage.getItem("fav.v2") ?? "{}");
      return favs.stops?.find((row: { id: string }) => row.id === `oasa:${stop}`);
    }, id)).toMatchObject({ lat, lon });
  }
});
