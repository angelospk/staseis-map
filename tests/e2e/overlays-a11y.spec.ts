// Keyboard focus entry, Tab containment, background inertness and focus restoration across
// AppPromo, #pop-layers, #pop-help and TripPlanner (desktop and mobile).
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./net";

async function focusInside(dialog: Locator): Promise<boolean> {
  return dialog.evaluate(el => el.contains(document.activeElement));
}

async function tabEscapes(page: Page, dialog: Locator, steps = 25): Promise<boolean> {
  for (let i = 0; i < steps; i++) {
    await page.keyboard.press("Tab");
    if (!(await focusInside(dialog))) return true;
  }
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press("Shift+Tab");
    if (!(await focusInside(dialog))) return true;
  }
  return false;
}

async function isNativeModal(dialog: Locator): Promise<boolean> {
  return dialog.evaluate(el => el.tagName === "DIALOG" && el.matches(":modal"));
}

test.describe("mobile overlays (<= 719px)", () => {
  test("AppPromo opens as native modal <dialog>, traps Tab, closes on Escape and backdrop click, and restores focus", async ({ page, net }) => {
    await net.replay("athens-line");
    await page.goto("/athens/");
    await page.evaluate(() => localStorage.removeItem("appPromoSeen"));
    await page.reload();

    const trigger = page.getByRole("button", { name: "Ρυθμίσεις", exact: true });
    await trigger.focus();
    await page.keyboard.press("Shift");   // engagement without opening any overlay
    await page.clock.fastForward(60_000);

    const dialog = page.getByRole("dialog", { name: "Υπάρχει και εφαρμογή" });
    await expect(dialog).toBeVisible();
    expect(await isNativeModal(dialog)).toBe(true);
    expect(await focusInside(dialog)).toBe(true);
    expect(await tabEscapes(page, dialog, 12)).toBe(false);

    // Escape closes and restores focus to the previously focused control.
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();

    // Backdrop click also closes AppPromo.
    await page.evaluate(() => localStorage.removeItem("appPromoSeen"));
    await page.reload();
    await page.keyboard.press("Shift");
    await page.clock.fastForward(60_000);
    await expect(dialog).toBeVisible();
    await page.mouse.click(8, 8);
    await expect(dialog).toHaveCount(0);
  });

  test("#pop-layers, #pop-help and unfolded TripPlanner open via showModal(), trap Tab and restore focus", async ({ page, net }) => {
    await net.replay("athens-trip");
    await page.goto("/athens/");

    // #pop-layers
    const layersBtn = page.getByRole("button", { name: "Ρυθμίσεις", exact: true });
    await layersBtn.click();
    const layers = page.getByRole("dialog", { name: "Ρυθμίσεις" });
    await expect(layers).toBeVisible();
    await expect(layers).toHaveAttribute("id", "pop-layers");
    expect(await isNativeModal(layers)).toBe(true);
    expect(await focusInside(layers)).toBe(true);
    expect(await tabEscapes(page, layers, 25)).toBe(false);
    await page.keyboard.press("Escape");
    await expect(layers).toHaveCount(0);
    await expect(layersBtn).toBeFocused();

    // Back button also restores focus to #pop-layers trigger.
    await layersBtn.click();
    await expect(layers).toBeVisible();
    await layers.getByRole("button", { name: "Πίσω στον χάρτη" }).click();
    await expect(layers).toHaveCount(0);
    await expect(layersBtn).toBeFocused();

    // #pop-help
    const helpBtn = page.getByRole("button", { name: "Τι σημαίνει κάθε σύμβολο" });
    await helpBtn.click();
    const help = page.getByRole("dialog", { name: "Τι σημαίνει κάθε σύμβολο" });
    await expect(help).toBeVisible();
    await expect(help).toHaveAttribute("id", "pop-help");
    expect(await isNativeModal(help)).toBe(true);
    expect(await focusInside(help)).toBe(true);
    expect(await tabEscapes(page, help, 10)).toBe(false);
    await page.keyboard.press("Escape");
    await expect(help).toHaveCount(0);
    await expect(helpBtn).toBeFocused();

    // Unfolded mobile TripPlanner
    const tripBtn = page.getByRole("button", { name: "Διαδρομή: ποιες γραμμές με πάνε" });
    await tripBtn.click();
    const trip = page.getByRole("dialog", { name: "Διαδρομή" });
    await expect(trip).toBeVisible();
    expect(await isNativeModal(trip)).toBe(true);
    expect(await focusInside(trip)).toBe(true);
    expect(await tabEscapes(page, trip, 20)).toBe(false);

    // First Escape closes open combobox list if focused, next Escape closes planner and restores focus.
    await page.keyboard.press("Escape");
    if (await trip.count()) await page.keyboard.press("Escape");
    await expect(trip).toHaveCount(0);
    await expect(tripBtn).toBeFocused();
  });

  test("resizing across 719px switches TripPlanner between modal and non-modal without losing input state", async ({ page, net }) => {
    await net.replay("athens-trip");
    await page.goto("/athens/");

    await page.getByRole("button", { name: "Διαδρομή: ποιες γραμμές με πάνε" }).click();
    const trip = page.getByRole("dialog", { name: "Διαδρομή" });
    await expect(trip).toBeVisible();
    expect(await isNativeModal(trip)).toBe(true);

    const from = page.getByRole("combobox", { name: "Από" });
    await from.fill("Σύνταγμα");

    // Grow to desktop: becomes non-modal while keeping the typed value.
    await page.setViewportSize({ width: 1200, height: 780 });
    await expect.poll(() => isNativeModal(trip)).toBe(false);
    await expect(from).toHaveValue("Σύνταγμα");

    // Shrink back to mobile: becomes modal again while keeping the typed value.
    await page.setViewportSize({ width: 412, height: 915 });
    await expect.poll(() => isNativeModal(trip)).toBe(true);
    await expect(from).toHaveValue("Σύνταγμα");
  });
});

test.describe("desktop overlays (>= 720px)", () => {
  test.use({ viewport: { width: 1200, height: 780 }, isMobile: false, deviceScaleFactor: 1, hasTouch: false });

  test("AppPromo opens as native modal <dialog> on desktop, traps Tab, and restores focus on Escape", async ({ page, net }) => {
    await net.replay("athens-line");
    await page.goto("/athens/");
    await page.evaluate(() => localStorage.removeItem("appPromoSeen"));
    await page.reload();

    const trigger = page.getByRole("button", { name: "Ρυθμίσεις", exact: true });
    await trigger.focus();
    await page.keyboard.press("Shift");   // engagement without opening any overlay
    await page.clock.fastForward(60_000);

    const dialog = page.getByRole("dialog", { name: "Υπάρχει και εφαρμογή" });
    await expect(dialog).toBeVisible();
    expect(await isNativeModal(dialog)).toBe(true);
    expect(await focusInside(dialog)).toBe(true);
    expect(await tabEscapes(page, dialog, 12)).toBe(false);

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });

  test("#pop-layers and #pop-help move focus inside on open, allow Tab to leave non-modal popovers, and restore focus on Escape", async ({ page, net }) => {
    await net.replay("athens-trip");
    await page.goto("/athens/");

    // #pop-layers on desktop (non-modal popover must allow focus to leave via Tab)
    const layersBtn = page.getByRole("button", { name: "Ρυθμίσεις", exact: true });
    await layersBtn.click();
    const layers = page.getByRole("dialog", { name: "Ρυθμίσεις" });
    await expect(layers).toBeVisible();
    await expect(layers).toHaveAttribute("id", "pop-layers");
    expect(await isNativeModal(layers)).toBe(false);
    expect(await focusInside(layers)).toBe(true);
    expect(await tabEscapes(page, layers, 30)).toBe(true);
    await page.keyboard.press("Escape");
    await expect(layers).toHaveCount(0);
    await expect(layersBtn).toBeFocused();

    // #pop-help on desktop (non-modal popover must allow focus to leave via Tab)
    const helpBtn = page.getByRole("button", { name: "Τι σημαίνει κάθε σύμβολο" });
    await helpBtn.click();
    const help = page.getByRole("dialog", { name: "Τι σημαίνει κάθε σύμβολο" });
    await expect(help).toBeVisible();
    await expect(help).toHaveAttribute("id", "pop-help");
    expect(await isNativeModal(help)).toBe(false);
    expect(await focusInside(help)).toBe(true);
    expect(await tabEscapes(page, help, 15)).toBe(true);
    await page.keyboard.press("Escape");
    await expect(help).toHaveCount(0);
    await expect(helpBtn).toBeFocused();
  });

  test("desktop TripPlanner moves focus inside, stays non-modal for map picking, and restores focus on Escape", async ({ page, net }) => {
    await net.replay("athens-trip");
    await page.goto("/athens/");

    const tripBtn = page.getByRole("button", { name: "Διαδρομή: ποιες γραμμές με πάνε" });
    await tripBtn.click();
    const trip = page.getByRole("dialog", { name: "Διαδρομή" });
    await expect(trip).toBeVisible();
    expect(await isNativeModal(trip)).toBe(false);
    expect(await focusInside(trip)).toBe(true);

    // Map picking works on desktop without closing the planner.
    await page.getByRole("option", { name: "Διάλεξε στον χάρτη" }).click();
    await expect(page.locator(".mappick")).toBeVisible();
    await page.mouse.click(520, 420);
    await expect(page.locator(".mappick")).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: "Από" })).toHaveValue(/Κοντά σε|Σημείο στον χάρτη/);

    // Escape closes the planner and restores focus to the trip button.
    await page.keyboard.press("Escape");
    if (await trip.count()) await page.keyboard.press("Escape");
    await expect(trip).toHaveCount(0);
    await expect(tripBtn).toBeFocused();
  });
});
