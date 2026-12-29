// Accessibility widget semantics & keyboard behavior:
// - Shared RadioGroup roving tabindex & Arrow/Home/End selection in Panel and TripPlanner
// - SearchModal WAI-ARIA combobox/grid/row/gridcell + concise status announcements (no aria-live on .results)
// - AlertForm fieldset/legend + explicit labels on repH, repM, repLen
// - PlaceCard .kind-picker aria-pressed state
import { expect, test, geocoder } from "./net";

test.beforeEach(({ net }) => net.answer(geocoder, { type: "FeatureCollection", features: [] }));

test("Panel settings radiogroups support roving tabindex and Arrow/Home/End selection", async ({ page, net }) => {
  await net.replay("athens-search");
  await page.goto("/athens/");
  await page.getByRole("button", { name: "Ρυθμίσεις", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Ρυθμίσεις" });
  await expect(settings).toBeVisible();

  // 1. Theme radiogroup
  const themeGroup = settings.getByRole("radiogroup", { name: "Θέμα" });
  const themeRadios = themeGroup.getByRole("radio");
  await expect(themeRadios).toHaveCount(3);
  await expect(themeRadios.nth(0)).toHaveAttribute("aria-checked", "true");
  await expect(themeRadios.nth(0)).toHaveAttribute("tabindex", "0");
  await expect(themeRadios.nth(1)).toHaveAttribute("tabindex", "-1");
  await expect(themeRadios.nth(2)).toHaveAttribute("tabindex", "-1");

  await themeRadios.nth(0).focus();
  await page.keyboard.press("ArrowRight");
  await expect(themeRadios.nth(1)).toBeFocused();
  await expect(themeRadios.nth(1)).toHaveAttribute("aria-checked", "true");
  await expect(themeRadios.nth(1)).toHaveAttribute("tabindex", "0");
  await expect(themeRadios.nth(0)).toHaveAttribute("tabindex", "-1");

  await page.keyboard.press("End");
  await expect(themeRadios.nth(2)).toBeFocused();
  await expect(themeRadios.nth(2)).toHaveAttribute("aria-checked", "true");

  await page.keyboard.press("ArrowDown");
  await expect(themeRadios.nth(0)).toBeFocused();
  await expect(themeRadios.nth(0)).toHaveAttribute("aria-checked", "true");

  await page.keyboard.press("ArrowUp");
  await expect(themeRadios.nth(2)).toBeFocused();
  await expect(themeRadios.nth(2)).toHaveAttribute("aria-checked", "true");

  await page.keyboard.press("Home");
  await expect(themeRadios.nth(0)).toBeFocused();
  await expect(themeRadios.nth(0)).toHaveAttribute("aria-checked", "true");

  // Open Advanced section to verify the other two radiogroups
  await settings.locator("details.advanced summary").click();

  // 2. Other buses radiogroup
  const othersGroup = settings.getByRole("radiogroup", { name: "Τα άλλα λεωφορεία όταν πατάς ένα" });
  const othersRadios = othersGroup.getByRole("radio");
  await expect(othersRadios).toHaveCount(3);
  await expect(othersGroup.locator('[role="radio"][tabindex="0"]')).toHaveCount(1);
  await expect(othersGroup.locator('[role="radio"][tabindex="-1"]')).toHaveCount(2);
  await othersGroup.locator('[role="radio"][tabindex="0"]').focus();
  await page.keyboard.press("ArrowRight");
  await expect(othersGroup.locator('[role="radio"][aria-checked="true"]')).toBeFocused();

  // 3. Position age radiogroup
  const ageGroup = settings.getByRole("radiogroup", { name: "Ηλικία θέσης" });
  const ageRadios = ageGroup.getByRole("radio");
  await expect(ageRadios).toHaveCount(3);
  await expect(ageGroup.locator('[role="radio"][tabindex="0"]')).toHaveCount(1);
  await expect(ageGroup.locator('[role="radio"][tabindex="-1"]')).toHaveCount(2);
  await ageGroup.locator('[role="radio"][tabindex="0"]').focus();
  await page.keyboard.press("ArrowLeft");
  await expect(ageGroup.locator('[role="radio"][aria-checked="true"]')).toBeFocused();
});

test("TripPlanner departure radiogroup supports roving tabindex and keyboard selection", async ({ page, net }) => {
  await net.replay("athens-trip");
  await page.goto("/athens/");
  await page.getByRole("button", { name: "Διαδρομή: ποιες γραμμές με πάνε" }).click();
  for (const [field, name] of [["Από", "Σύνταγμα"], ["Προς", "Κηφισιά"]] as const) {
    const input = page.getByRole("combobox", { name: field });
    await input.click();
    await input.fill(name);
    await expect(page.getByRole("option").first()).toContainText(/M\d/);
    await input.press("Enter");
  }

  const departGroup = page.getByRole("radiogroup", { name: "Πότε φεύγεις" });
  const nowRadio = departGroup.getByRole("radio", { name: "Τώρα" });
  const atRadio = departGroup.getByRole("radio", { name: "Αναχώρηση στις" });
  await expect(nowRadio).toHaveAttribute("aria-checked", "true");
  await expect(nowRadio).toHaveAttribute("tabindex", "0");
  await expect(atRadio).toHaveAttribute("aria-checked", "false");
  await expect(atRadio).toHaveAttribute("tabindex", "-1");

  await nowRadio.focus();
  await page.keyboard.press("ArrowRight");
  await expect(atRadio).toBeFocused();
  await expect(atRadio).toHaveAttribute("aria-checked", "true");
  await expect(atRadio).toHaveAttribute("tabindex", "0");
  await expect(nowRadio).toHaveAttribute("tabindex", "-1");

  await page.keyboard.press("ArrowLeft");
  await expect(nowRadio).toBeFocused();
  await expect(nowRadio).toHaveAttribute("aria-checked", "true");
  await expect(nowRadio).toHaveAttribute("tabindex", "0");
  await expect(atRadio).toHaveAttribute("tabindex", "-1");
});

test("SearchModal exposes valid combobox/grid ARIA and concise status region", async ({ page, net }) => {
  await net.replay("athens-search");
  net.answer(geocoder, {
    type: "FeatureCollection",
    features: [{
      type: "Feature",
      geometry: { type: "Point", coordinates: [23.7414, 37.9773] },
      properties: { name: "Πλατεία Κολωνακίου", city: "Αθήνα", osm_key: "place", osm_value: "square" },
    }],
  });
  await page.goto("/athens/");
  await page.getByRole("button", { name: /Στάση, γραμμή ή μέρος/ }).click();

  const dialog = page.getByRole("dialog", { name: "Αναζήτηση" });
  const input = dialog.getByRole("combobox", { name: "Αναζήτηση γραμμής, στάσης ή μέρους" });
  await expect(input).toBeVisible();
  await expect(input).toHaveAttribute("aria-autocomplete", "list");
  await expect(input).toHaveAttribute("aria-haspopup", "grid");
  await expect(input).toHaveAttribute("aria-expanded", "false");

  // .results has no aria-live (no live-region flooding) and no invalid listbox role
  const results = dialog.locator(".results");
  await expect(results).not.toHaveAttribute("aria-live", /.*/);
  await expect(dialog.locator('[role="listbox"]')).toHaveCount(0);

  await input.fill("040");
  await expect(input).toHaveAttribute("aria-expanded", "true");
  await expect(input).toHaveAttribute("aria-controls", "search-results");

  const grid = dialog.locator("#search-results");
  await expect(grid).toHaveAttribute("role", "grid");
  await expect(grid.locator("h1, h2, h3, h4, h5, h6")).toHaveCount(0);
  await expect(grid.locator("ul, li")).toHaveCount(0);

  // Strict WAI-ARIA grid hierarchy: grid -> rowgroup -> row -> (columnheader | gridcell)
  const structureViolations = await grid.evaluate(el => {
    const bad: string[] = [];
    for (const rg of el.children) {
      if (rg.getAttribute("role") !== "rowgroup") bad.push(`grid child: ${rg.tagName}[role=${rg.getAttribute("role")}]`);
      for (const row of rg.children) {
        if (row.getAttribute("role") !== "row") bad.push(`rowgroup child: ${row.tagName}[role=${row.getAttribute("role")}]`);
        for (const cell of row.children) {
          const r = cell.getAttribute("role");
          if (r !== "gridcell" && r !== "columnheader") bad.push(`row child: ${cell.tagName}[role=${r}]`);
        }
      }
    }
    return bad;
  });
  expect(structureViolations).toEqual([]);

  // Status region announces concise count rather than dumping row contents
  const status = dialog.getByRole("status");
  await expect(status).toHaveText(/\d+ αποτελέσματα|1 αποτέλεσμα/);

  // ArrowDown activates first result row via aria-activedescendant and aria-selected
  await input.press("ArrowDown");
  const activeId = await input.getAttribute("aria-activedescendant");
  expect(activeId).toBe("search-opt-0");
  await expect(grid.locator(`#${activeId}`)).toHaveAttribute("role", "row");
  await expect(grid.locator(`#${activeId}`)).toHaveAttribute("aria-selected", "true");

  // Secondary star button sits in its own gridcell sibling
  const starBtn = grid.locator("button.star").first();
  await expect(starBtn).toBeVisible();
  expect(await starBtn.evaluate(el => el.closest('[role="gridcell"]') !== null && el.closest("button.pick") === null)).toBe(true);

  // Place result secondary .go-btn also sits in its own gridcell sibling
  await input.fill("Κολωνάκι");
  await expect(grid.getByRole("button", { name: /Πλατεία Κολωνακίου/ }).first()).toBeVisible();
  const goBtn = grid.locator("button.go-btn").first();
  await expect(goBtn).toBeVisible();
  expect(await goBtn.evaluate(el => el.closest('[role="gridcell"]') !== null && el.closest("button.pick") === null)).toBe(true);
});

test("AlertForm weekly repeat uses fieldset/legend and labels repH, repM, and repLen", async ({ page, net }) => {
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
  await page.goto("/athens/stop/oasa-10179");
  await page.getByRole("button", { name: /^Ειδοποίηση άφιξης για το 040/ }).click();
  const sheet = page.getByRole("dialog", { name: /Ειδοποίησέ με στο / });
  await expect(sheet).toBeVisible();
  await sheet.getByRole("button", { name: /Κάθε εβδομάδα τέτοια ώρα;/ }).click();

  const group = sheet.getByRole("group", { name: "Από" });
  await expect(group).toBeVisible();
  await expect(group.getByRole("combobox", { name: "Ώρα" })).toBeVisible();
  await expect(group.getByRole("combobox", { name: "Λεπτά" })).toBeVisible();
  await expect(group.getByRole("combobox", { name: "Διάρκεια" })).toBeVisible();
});

test("PlaceCard kind-picker buttons expose aria-pressed accurately when toggled", async ({ page, net }) => {
  await net.replay("athens-search");
  net.answer(geocoder, {
    type: "FeatureCollection",
    features: [{
      type: "Feature",
      geometry: { type: "Point", coordinates: [23.7414, 37.9773] },
      properties: { name: "Πλατεία Κολωνακίου", city: "Αθήνα", osm_key: "place", osm_value: "square" },
    }],
  });
  await page.goto("/athens/");
  await page.getByRole("button", { name: /Στάση, γραμμή ή μέρος/ }).click();
  await page.getByLabel("Αναζήτηση γραμμής, στάσης ή μέρους").fill("Κολωνάκι");
  await page.getByRole("button", { name: /Πλατεία Κολωνακίου/ }).first().click();

  await page.getByRole("button", { name: "Αποθήκευση μέρους" }).click();
  const kindGroup = page.getByRole("group", { name: "Κατηγορία αποθηκευμένου μέρους" });
  const home = kindGroup.getByRole("button", { name: "Σπίτι" });
  const work = kindGroup.getByRole("button", { name: "Δουλειά" });
  const other = kindGroup.getByRole("button", { name: "Άλλο" });

  await expect(other).toHaveAttribute("aria-pressed", "true");
  await expect(home).toHaveAttribute("aria-pressed", "false");
  await expect(work).toHaveAttribute("aria-pressed", "false");

  await home.click();
  await expect(home).toHaveAttribute("aria-pressed", "true");
  await expect(other).toHaveAttribute("aria-pressed", "false");

  await work.click();
  await expect(work).toHaveAttribute("aria-pressed", "true");
  await expect(home).toHaveAttribute("aria-pressed", "false");
});
