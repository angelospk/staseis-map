import { expect, test } from "./net";

test("910 shows its timetable alone and alongside 5, and serves 13η Καλλιθέας", async ({ page, net }) => {
  await net.replay("athens-910");
  net.edit(/\/v1\/lines\/910\/schedule$/, schedule => ({
    ...schedule,
    directions: schedule.directions.map((direction: { departures: { t: string; seen?: boolean }[] }) => ({
      ...direction,
      departures: direction.departures.map(run => run.t < "09:30" ? run : { ...run, seen: undefined }),
    })),
  }));
  await page.clock.setFixedTime(new Date("2026-12-15T09:30:00+02:00"));
  for (const lines of ["910,5", "910"]) {
    await page.goto(`/athens/?l=${lines}`);
    const picks = page.getByRole("list", { name: "Επιλεγμένες γραμμές" });
    await expect(picks.getByRole("listitem")).toHaveCount(lines.split(",").length);
    await picks.getByRole("button", { name: "Γραμμή 910: πληροφορίες" }).click();
    await page.getByRole("button", { name: "Δρομολόγια σήμερα" }).click();
    const timetable = page.getByRole("list", { name: "Δρομολόγια σήμερα" });
    await expect(timetable.getByRole("listitem")).toHaveCount(55);
    await expect(timetable.locator(".next").first()).toHaveText("09:40");
  }
  await page.goto("/athens/stop/oasa-240039?l=910,5");
  await expect(page.getByRole("heading", { name: "13η Καλλιθέας" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^910(?:\s|$)/ }).first()).toBeVisible();
  expect(net.missing.filter(u => !/\/vehicles\/tiles\//.test(u))).toEqual([]);
});
