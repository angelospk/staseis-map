// «Ενημερώσεις σήμερα» (web#124): the active /v2/alerts notices from settings, favourite lines and stops
// first, with impact labels, dates, an expandable notice with its source link, and loading/empty/error/retry.
import type { Page } from "@playwright/test";
import { expect, test } from "./net";

const ALERTS = /transit\.haroldpoi\.dev\/v2\/alerts$/;

const notice = (over: Record<string, unknown>) => ({
  id: "n", source: "oasa", title: "Ανακοίνωση", url: "https://www.oasa.gr/news/1",
  published: 1796752100, from: "2026-12-08", until: "2026-12-10", modes: ["bus"], lines: [], stops: [], urgent: false,
  ...over,
});

const FIXTURE = { alerts: [
  notice({ id: "fav", title: "Εκτροπή της διαδρομής λόγω έργων", url: "https://www.oasa.gr/news/fav",
    lines: ["oasa:040"], published: 1796752000 }),
  notice({ id: "strike", title: "Απεργία στις αστικές συγκοινωνίες", url: "https://www.oasa.gr/news/strike",
    lines: ["oasa:725"], urgent: true, from: "2026-12-08", until: "2026-12-08", published: 1796752200 }),
  notice({ id: "skip", title: "Δεν σταματά εδώ η στάση Καλλιθέα", url: "https://www.oasa.gr/news/skip",
    lines: ["oasa:418"], from: "2026-12-08", until: "2026-12-08", published: 1796752300 }),
  notice({ id: "gen", title: "Ανακοίνωση για την κυκλοφορία", url: "https://www.oasa.gr/news/gen",
    lines: ["oasa:610"], from: "2026-12-08", until: null, published: 1796752100 }),
  notice({ id: "old", title: "Παλιά ενημέρωση που δεν ισχύει", lines: ["oasa:040"],
    from: "2026-12-01", until: "2026-12-01", published: 1796600000 }),
] };

async function openToday(page: Page) {
  await page.getByRole("button", { name: "Ρυθμίσεις", exact: true }).click();
  await page.getByRole("button", { name: /Ενημερώσεις σήμερα/ }).click();
  const modal = page.getByRole("dialog", { name: "Ενημερώσεις σήμερα" });
  await expect(modal).toBeVisible();
  return modal;
}

test("settings opens today's updates with favourite notices first, labels, dates and source links", async ({ page, net }) => {
  await net.replay("athens-line");
  await page.addInitScript(() => {
    localStorage.setItem("favOnly", "false");
    localStorage.setItem("fav.v2", JSON.stringify({ stops: [], lines: [{ id: "oasa:040", label: "040" }] }));
  });
  net.answer(ALERTS, FIXTURE);
  await page.goto("/athens/");

  const modal = await openToday(page);
  const headings = modal.locator("h3.sec");
  await expect(headings).toHaveText(["Για τις γραμμές και στάσεις σου", "Όλες οι ενημερώσεις"]);

  const cards = modal.locator("article.card");
  await expect(cards).toHaveCount(4);
  // The favourite line's notice is the only card under «Για τις γραμμές και στάσεις σου».
  await expect(cards.nth(0)).toHaveClass(/mine/);
  await expect(cards.nth(0)).toContainText("Εκτροπή της διαδρομής");
  await expect(cards.nth(0).locator(".impact")).toHaveText("Εκτροπή");
  await expect(cards.nth(0).locator(".when")).toHaveText("2026-12-08 – 2026-12-10");
  await expect(modal.getByText("Παλιά ενημέρωση που δεν ισχύει")).toHaveCount(0);

  const labels = await cards.evaluateAll(els => els.map(e => e.getAttribute("aria-label")));
  expect(labels).toEqual(["Εκτροπή", "Απεργία", "Δεν σταματά εδώ", "Ανακοίνωση"]);

  const first = cards.nth(0);
  const toggle = first.locator("button.toggle");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(first.getByRole("link", { name: /Άνοιγμα ανακοίνωσης/ })).toHaveCount(0);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const link = first.getByRole("link", { name: /Άνοιγμα ανακοίνωσης/ });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute("href", "https://www.oasa.gr/news/fav");
  await expect(link).toHaveAttribute("target", "_blank");

  await modal.getByRole("button", { name: "Κλείσιμο" }).click();
  await expect(page.getByRole("dialog", { name: "Ενημερώσεις σήμερα" })).toHaveCount(0);
  // Settings asks for the municipal layer, whose /v2/municipal answer the athens-line recording lacks.
  expect(net.missing.filter(u => !/\/v2\/municipal$/.test(u))).toEqual([]);
  expect(net.errors.filter(e => !e.includes("404"))).toEqual([]);
});

test("today's updates says when there are no active notices", async ({ page, net }) => {
  await net.replay("athens-line");
  net.answer(ALERTS, { alerts: [] });
  await page.goto("/athens/");
  const modal = await openToday(page);
  await expect(modal.getByRole("status")).toContainText("Δεν υπάρχουν ενεργές ενημερώσεις σήμερα.");
  expect(net.errors.filter(e => !e.includes("404"))).toEqual([]);
});

test("today's updates shows the load state, then retries after an error", async ({ page, net }) => {
  await net.replay("athens-line");
  net.answer(ALERTS, { error: "busy" }, 503);
  await page.goto("/athens/");
  const modal = await openToday(page);
  const error = modal.getByRole("alert");
  await expect(error).toContainText("Δεν φορτώθηκαν οι ενημερώσεις.");
  net.answer(ALERTS, { alerts: [notice({ id: "one", title: "Μία ενημέρωση" })] });
  await error.getByRole("button", { name: "Δοκίμασε ξανά" }).click();
  await expect(modal.locator("article.card")).toHaveCount(1);
  await expect(modal.locator("article.card")).toContainText("Μία ενημέρωση");
  expect(net.errors.filter(e => !e.includes("503") && !e.includes("404"))).toEqual([]);
});

test("today's updates shows a loading status while /v2/alerts is pending", async ({ page, net }) => {
  await net.replay("athens-line");
  net.answer(ALERTS, { error: "busy" }, 503);   // no cached answer at startup
  await page.goto("/athens/");
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(ALERTS, async route => {
    await gate;
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ alerts: [] }) });
  });
  await page.getByRole("button", { name: "Ρυθμίσεις", exact: true }).click();
  await page.getByRole("button", { name: /Ενημερώσεις σήμερα/ }).click();
  const modal = page.getByRole("dialog", { name: "Ενημερώσεις σήμερα" });
  await expect(modal.getByRole("status", { name: "Φόρτωση ενημερώσεων" })).toBeVisible();
  release();
  await expect(modal.getByRole("status")).toContainText("Δεν υπάρχουν ενεργές ενημερώσεις σήμερα.");
});
