// A repeating stop alert names the days the user picked: the toggle, the day options, the push button,
// the Telegram link, the note under them and the saved alert all agree, and «κάθε εβδομάδα» is gone.
import type { Locator, Page } from "@playwright/test";
import { expect, geocoder, test } from "./net";

test.use({ viewport: { width: 390, height: 844 } });

const shot = async (page: Page, name: string) => {
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png` });
};

const scrollToNote = async (sheet: Locator) => {
  await sheet.locator(".note").last().scrollIntoViewIfNeeded();
};

test.beforeEach(async ({ page, net }) => {
  await net.replay("athens-line");
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
  await page.route("**/trips.json", r => r.fulfill({
    json: {
      v: "2026-11-18",
      s: [["ΠΡΙΝ", 37.975, 23.735, "10000"], ["ΙΠΠΟΚΡΑΤΟΥΣ", 37.98832, 23.74753, "10179"]],
      l: { "040": { a: [0, 1] } },
    },
  }));
  net.answer(/\/v1\/stops\/10179(?:\?|$)/, {
    stop: { id: "10179", name: "ΙΠΠΟΚΡΑΤΟΥΣ", lat: 37.98832, lon: 23.74753, code: "10179" },
    lines: ["040"],
    arrivals: [{ line: "040", headsign: "ΠΕΙΡΑΙΑΣ", variant: "a", vehicle: "42", at: now + 600, eta_s: 600, delay_s: 0, position_at: now }],
    updated_at: now,
  });
  net.answer(geocoder, { type: "FeatureCollection", features: [] });
  await page.addInitScript(() => {
    class TestNotification {
      static permission = "granted";
      static requestPermission = () => Promise.resolve("granted");
    }
    Object.defineProperty(window, "Notification", { value: TestNotification, configurable: true });
  });
});

async function openForm(page: Page) {
  await page.goto("/athens/stop/oasa-10179");
  await page.getByRole("button", { name: /^Ειδοποίηση άφιξης για το 040/ }).click();
  const sheet = page.getByRole("dialog", { name: /Ειδοποίησέ με στο / });
  await expect(sheet).toBeVisible();
  return sheet;
}

test("the repeat names the picked days", async ({ page }) => {
  const sheet = await openForm(page);
  const toggle = sheet.getByRole("button", { name: "Επανάληψη", exact: true });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await scrollToNote(sheet);
  await shot(page, "1-closed");

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await sheet.getByRole("combobox", { name: "Ώρα" }).selectOption("8");
  await sheet.getByRole("combobox", { name: "Λεπτά" }).selectOption("0");
  const days = sheet.getByRole("combobox", { name: "Μέρες" });
  await expect(days.locator("option")).toHaveText(["Καθημερινές", "Κάθε μέρα", "Σαββατοκύριακο"]);

  const states = [
    { value: "127", main: "Ειδοποίησέ με κάθε μέρα", link: "Στο Telegram, κάθε μέρα", note: "Κάθε μέρα 08:00–09:00.", file: "2-every-day" },
    { value: "31", main: "Ειδοποίησέ με τις καθημερινές", link: "Στο Telegram, τις καθημερινές", note: "Καθημερινές 08:00–09:00.", file: "3-weekdays" },
    { value: "96", main: "Ειδοποίησέ με κάθε Σαββατοκύριακο", link: "Στο Telegram, κάθε Σαββατοκύριακο", note: "Σαββατοκύριακο 08:00–09:00.", file: "4-weekend" },
  ] as const;
  for (const s of states) {
    await days.selectOption(s.value);
    await expect(sheet.getByRole("button", { name: s.main, exact: true })).toBeVisible();
    await expect(sheet.getByRole("link", { name: s.link, exact: true })).toBeVisible();
    await expect(sheet.locator(".note").last()).toContainText(s.note);
    await expect(sheet).not.toContainText(/κάθε εβδομάδα/i);
    await scrollToNote(sheet);
    await shot(page, s.file);
  }
});

test("a repeat past midnight shows no wrong hours", async ({ page }) => {
  const sheet = await openForm(page);
  await sheet.getByRole("button", { name: "Επανάληψη", exact: true }).click();
  await sheet.getByRole("combobox", { name: "Ώρα" }).selectOption("23");
  await sheet.getByRole("combobox", { name: "Λεπτά" }).selectOption("30");
  await sheet.getByRole("combobox", { name: "Διάρκεια" }).selectOption("60");
  await expect(sheet.getByText(/Διάλεξε ώρα έναρξης/)).toBeVisible();
  await expect(sheet.locator("button.main")).toBeDisabled();
  await expect(sheet).not.toContainText("24:30");
  await expect(page.getByText("24:30")).toHaveCount(0);
});

test("a saved repeat names the same days", async ({ page }) => {
  await page.addInitScript(alert => {
    localStorage.setItem("pushAlert", JSON.stringify(alert));
  }, { n: 3, until: 0, label: "ΙΠΠΟΚΡΑΤΟΥΣ", push: "x", rep: { days: 127, start: 480, len: 60 }, lines: [{ line: "040", variants: [{ id: "a", i: 1, name: "ΙΠΠΟΚΡΑΤΟΥΣ" }] }] });
  await page.goto("/athens/stop/oasa-10179");
  const card = page.getByRole("region", { name: /^Στάση / });
  await expect(card).toContainText("(Κάθε μέρα 08:00–09:00)");
  await expect(card).not.toContainText(/κάθε εβδομάδα/i);
  await shot(page, "5-saved");
});
