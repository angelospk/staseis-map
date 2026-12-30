// Same and close trip ends (web Item 4): a same-point pair shows one alert and asks /v2/plan for nothing;
// a close pair suggests walking first and asks for transit only after the tap.
import type { Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { expect, test, geocoder } from "./net";

const PLAN = /transit\.haroldpoi\.dev\/v2\/plan\?/;
const SHOT_DIR = process.env.SHOT_DIR;
const recorded = JSON.parse(readFileSync("tests/e2e/recorded/athens-trip.json", "utf8")) as {
  answers: Record<string, { body: string }>;
};
const recordedPlanUrl = Object.keys(recorded.answers).find(url => PLAN.test(url) && !/[?&]after=/.test(url))!;
const planBody = JSON.parse(recorded.answers[recordedPlanUrl].body) as Record<string, unknown>;

const closeLink = `/athens/?from=37.97550,23.73530&to=37.97620,23.73390&fn=${encodeURIComponent("Σύνταγμα")}&tn=${encodeURIComponent("Ερμού")}`;
const farLink = `/athens/?from=37.97625,23.73625&to=38.07375,23.80875&fn=${encodeURIComponent("Σύνταγμα")}&tn=${encodeURIComponent("Κηφισιά")}`;

test.describe.configure({ timeout: 60_000 });
test.use({ viewport: { width: 390, height: 844 } });

let asked: string[] = [];

test.beforeEach(async ({ page, net }) => {
  asked = [];
  await net.replay("athens-trip");
  net.answer(geocoder, { type: "FeatureCollection", features: [] });
  await page.emulateMedia({ reducedMotion: "reduce" });
  page.on("request", r => { if (PLAN.test(r.url())) asked.push(r.url()); });
});

async function shot(page: Page, name: string) {
  if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/${name}.png` });
}

async function isSame(page: Page) {
  const alert = page.locator(".trip").getByRole("alert");
  await expect(alert).toBeVisible();
  await expect(alert).toHaveText("Αφετηρία και προορισμός είναι το ίδιο σημείο. Άλλαξε προορισμό");
  await expect(alert.getByRole("button", { name: "Άλλαξε προορισμό" })).toBeVisible();
  await page.waitForTimeout(700);
  expect(asked).toEqual([]);
  await expect(page.locator(".trip .when")).toHaveCount(0);
  await expect(page.locator(".trip-end")).toHaveCount(0);
}

async function openPlanner(page: Page) {
  await page.goto("/athens/");
  await page.getByRole("button", { name: "Διαδρομή: ποιες γραμμές με πάνε" }).click();
}

test("1. same point from search, swap and «Άλλαξε προορισμό»", async ({ page }) => {
  await openPlanner(page);
  for (const name of ["Από", "Προς"]) {
    const input = page.getByRole("combobox", { name });
    await input.click();
    await input.fill("Σύνταγμα");
    await expect(page.getByRole("option").first()).toContainText(/M\d/);
    await input.press("Enter");
  }
  await isSame(page);
  await shot(page, "1-same-search");

  await page.getByRole("button", { name: "Αντιστροφή αφετηρίας και προορισμού" }).click();
  await isSame(page);
  await shot(page, "3-same-swap");

  await page.getByRole("button", { name: "Άλλαξε προορισμό" }).click();
  const from = page.getByRole("combobox", { name: "Από" });
  const to = page.getByRole("combobox", { name: "Προς" });
  await expect(to).toBeFocused();
  await expect(to).toHaveValue("");
  await expect(from).toHaveValue("Σύνταγμα");
  await expect(page.locator(".trip").getByRole("alert")).toHaveCount(0);
  expect(asked).toEqual([]);
  await expect(page.locator("#trip-to-list")).toBeVisible();
  await shot(page, "9-change-destination");

  await to.fill("Κηφισιά");
  await expect(page.getByRole("option").first()).toContainText(/M\d/);
  await to.press("Enter");
  await expect(page.locator(".cards .card")).toHaveCount(3);
  expect(asked).toHaveLength(1);
});

test("2. same point picked on the map for both ends", async ({ page }) => {
  await openPlanner(page);
  await page.getByRole("option", { name: "Διάλεξε στον χάρτη" }).click();
  const crosshair = page.locator(".map-pick-crosshair");
  await expect(crosshair).toBeFocused();
  await page.keyboard.press("Enter");
  await page.locator(".quick").getByRole("button", { name: "Διάλεξε στον χάρτη" }).click();
  await expect(crosshair).toBeFocused();
  await page.keyboard.press("Enter");
  await isSame(page);
  await shot(page, "2-same-map-pick");
});

test("3. a link whose ends are under 30 m apart is the same point", async ({ page }) => {
  await page.goto(`/athens/?from=37.97550,23.73530&to=37.97560,23.73540&fn=${encodeURIComponent("Σπίτι")}&tn=${encodeURIComponent("Δουλειά")}`);
  await expect(page.getByRole("combobox", { name: "Από" })).toHaveValue("Σπίτι");
  await expect(page.getByRole("combobox", { name: "Προς" })).toHaveValue("Δουλειά");
  await isSame(page);
  await shot(page, "5-same-link");
});

test("4. the old trip leaves the map when both ends are picked at the same point", async ({ page, net }) => {
  await page.goto(farLink);
  await expect(page.locator(".cards .card")).toHaveCount(3);
  await expect(page.locator(".trip-end")).toHaveCount(2);
  net.hold(PLAN);
  const from = page.getByRole("combobox", { name: "Από" });
  const to = page.getByRole("combobox", { name: "Προς" });
  const crosshair = page.locator(".map-pick-crosshair");

  await from.focus();
  await from.press("ArrowDown");
  await page.getByRole("option", { name: "Διάλεξε στον χάρτη" }).click();
  await expect(crosshair).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(() => asked.length).toBe(2);
  asked.length = 0;

  await to.focus();
  await to.press("ArrowDown");
  await page.getByRole("option", { name: "Διάλεξε στον χάρτη" }).click();
  await expect(crosshair).toBeFocused();
  await page.keyboard.press("Enter");
  await isSame(page);
  await expect(page.locator(".map")).toHaveAttribute("data-trip-focus", "off");
});

test("5. close ends show a walk card and ask for transit only after a tap", async ({ page, net }) => {
  net.answer(PLAN, planBody);
  await page.goto(closeLink);
  const walk = page.getByRole("link", { name: "Με τα πόδια ως Ερμού, στο Google Maps" });
  await expect(walk).toBeVisible();
  await expect(walk).toContainText("≈ 200 μ. · περίπου 3′");
  await expect(page.locator(".trip").getByRole("alert")).toHaveCount(0);
  await expect(page.locator(".trip .when")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Δείξε και συγκοινωνία" })).toBeVisible();
  await page.waitForTimeout(700);
  expect(asked).toEqual([]);
  await shot(page, "4-close-walk");

  await page.getByRole("button", { name: "Δείξε και συγκοινωνία" }).click();
  await expect(page.locator(".cards .card")).toHaveCount(3);
  expect(asked).toHaveLength(1);
  await expect(page.locator(".walkonly")).toHaveCount(1);
  await expect(page.locator(".trip .when")).toBeVisible();
  await expect(page.locator(".radius")).toHaveCount(0);
  await expect(page.locator(".bestbadge")).toHaveCount(0);
  await shot(page, "7-close-transit");

  await page.getByRole("button", { name: "Αντιστροφή αφετηρίας και προορισμού" }).click();
  await expect(page.getByRole("button", { name: "Δείξε και συγκοινωνία" })).toBeVisible();
  await page.waitForTimeout(700);
  expect(asked).toHaveLength(1);
});

test("6a. close ends whose plan request fails say so beside the walk card", async ({ page, net }) => {
  net.answer(PLAN, { error: "x" }, 404);
  await page.goto(closeLink);
  await page.getByRole("button", { name: "Δείξε και συγκοινωνία" }).click();
  const note = page.locator(".note[role='status']");
  await expect(note).toHaveText("Δεν φόρτωσαν τα δρομολόγια αυτή τη στιγμή.");
  await expect(page.locator(".walkonly")).toBeVisible();
  await expect(page.locator(".radius")).toHaveCount(0);
  await expect(page.locator(".trip .when")).toBeVisible();
  expect(asked).toHaveLength(1);
  await shot(page, "8-close-failed");
});

test("6b. close ends with no transit trips say there is none for such a short trip", async ({ page, net }) => {
  net.answer(PLAN, { ...planBody, itineraries: [] });
  await page.goto(closeLink);
  await page.getByRole("button", { name: "Δείξε και συγκοινωνία" }).click();
  await expect(page.locator(".note[role='status']")).toHaveText("Δεν βρέθηκε συγκοινωνία για τόσο κοντά.");
  await expect(page.locator(".walkonly")).toBeVisible();
});

test("7. nearest metro as destination keeps the walk note and asks nothing", async ({ page }) => {
  await openPlanner(page);
  const from = page.getByRole("combobox", { name: "Από" });
  await from.click();
  await from.fill("Σύνταγμα");
  await expect(page.getByRole("option").first()).toContainText(/M\d/);
  await from.press("Enter");
  await page.getByRole("option", { name: /Κοντινότερος σταθμός μετρό/ }).click();
  await expect(page.getByText("καλύτερα με τα πόδια")).toBeVisible();
  await expect(page.locator(".trip").getByRole("alert")).toHaveCount(0);
  await expect(page.locator(".walkonly")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Δείξε και συγκοινωνία" })).toHaveCount(0);
  await page.waitForTimeout(700);
  expect(asked).toEqual([]);
  await shot(page, "6-any-metro");
});
