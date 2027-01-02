// Accessibility regression suite: heading hierarchy, touch target sizes,
// WCAG 2.2 SC 1.4.13 hoverable/dismissible tooltips, and reduced-motion compliance.
import type { Locator, Page } from "@playwright/test";
import { expect, geocoder, test } from "./net";

function tripStepTargetPlan(entryStopName = "Σύνταγμα") {
  const T = 1796930600;
  return {
    service_day: "2026-12-10",
    from: { lat: 37.9738, lon: 23.7341 },
    to: { lat: 37.9757, lon: 23.746 },
    after: 0,
    last: true,
    itineraries: [{
      depart_at: T,
      arrive_at: T + 640,
      duration_s: 640,
      transfers: 0,
      walk_m: 330,
      modes: ["metro"],
      legs: [
        {
          kind: "walk",
          from: { stop: null, lat: 37.9738, lon: 23.7341 },
          to: { stop: "stasy:συνταγμα-metro", lat: 37.975096, lon: 23.735739 },
          depart_at: T,
          arrive_at: T + 300,
          distance_m: 200,
          shape: [[37.9738, 23.7341], [37.975096, 23.735739]],
        },
        {
          kind: "ride",
          line: "stasy:M3",
          mode: "metro",
          headsign: "ΑΕΡΟΔΡΟΜΙΟ",
          run: "stasy:run:1:2026-12-10",
          from: { stop: "stasy:συνταγμα-metro", lat: 37.975096, lon: 23.735739 },
          to: { stop: "stasy:ευαγγελισμος-metro", lat: 37.976201, lon: 23.747363 },
          depart_at: T + 300,
          arrive_at: T + 420,
          hops: 1,
          source: "timetable",
          shape: [[37.975096, 23.735739], [37.976201, 23.747363]],
        },
        {
          kind: "walk",
          from: { stop: "stasy:ευαγγελισμος-metro", lat: 37.976201, lon: 23.747363 },
          to: { stop: null, lat: 37.9757, lon: 23.746 },
          depart_at: T + 420,
          arrive_at: T + 640,
          distance_m: 130,
          shape: [[37.976201, 23.747363], [37.9757, 23.746]],
        },
      ],
    }],
    walk_only: null,
    lines: {
      "stasy:M3": { id: "stasy:M3", mode: "metro", label: "M3", name: "ΓΡΑΜΜΗ 3", name_en: null, color: "#0072bc", text_color: "#ffffff", source: "stasy" },
    },
    stops: {
      "stasy:συνταγμα-metro": { id: "stasy:συνταγμα-metro", name: entryStopName, name_en: "Syntagma", lat: 37.975096, lon: 23.735739, modes: ["metro"], lines: ["stasy:M3"], source: "stasy" },
      "stasy:ευαγγελισμος-metro": { id: "stasy:ευαγγελισμος-metro", name: "Ευαγγελισμός", name_en: "Evangelismos", lat: 37.976201, lon: 23.747363, modes: ["metro"], lines: ["stasy:M3"], source: "stasy" },
    },
    sources: [],
  };
}

async function openExpandedStepTrip(
  page: Page,
  net: { replay(name: string): Promise<void>; answer(match: RegExp, body: unknown): void },
  entryStopName = "Σύνταγμα",
) {
  await net.replay("athens-trip");
  net.answer(geocoder, { type: "FeatureCollection", features: [] });
  net.answer(/\/api\/?\?q=%CE%A1%CE%B9%CE%B6/, {
    type: "FeatureCollection",
    features: [{
      type: "Feature",
      geometry: { type: "Point", coordinates: [23.746, 37.9757] },
      properties: { name: "Πλατεία Ριζάρη", city: "Αθήνα", osm_key: "place", osm_value: "square" },
    }],
  });
  net.answer(/\/v2\/plan\?/, tripStepTargetPlan(entryStopName));

  await page.goto("/athens/");
  await page.getByRole("button", { name: "Διαδρομή: ποιες γραμμές με πάνε" }).click();
  for (const [field, name] of [["Από", "Σύνταγμα"], ["Προς", "Ριζάρη"]] as const) {
    const input = page.getByRole("combobox", { name: field });
    await input.click();
    await input.fill(name);
    if (field === "Από") {
      await expect(page.getByRole("option").first()).toContainText(/M\d/);
      await input.press("Enter");
    } else {
      await page.getByRole("option", { name: /Πλατεία Ριζάρη/ }).click();
    }
  }
  const card = page.locator(".cards .card").first();
  await expect(card).toBeVisible();
  await card.click();
  const steps = page.getByRole("list", { name: "Βήματα" });
  await expect(steps).toBeVisible();
  return steps;
}

async function expectStepTargetsAndSeparation(steps: Locator, minHeight: number) {
  const selectors = [
    ".st.walk button.wline.step-preview",
    ".st.walk button.sname.inline",
    ".st.walk a.dir",
    ".st.station button.step-preview.legbtn",
    ".st.station.exit a.exitdir",
  ];
  for (const sel of selectors) {
    const loc = steps.locator(sel);
    const count = await loc.count();
    expect(count, `expected at least one visible ${sel}`).toBeGreaterThan(0);
    for (let i = 0; i < count; i++) {
      const target = loc.nth(i);
      await target.scrollIntoViewIfNeeded();
      await expect(target).toBeVisible();
      const box = await target.boundingBox();
      expect(box, `missing bounding box for ${sel}[${i}]`).not.toBeNull();
      expect(box!.width, `${sel}[${i}] width`).toBeGreaterThanOrEqual(24);
      expect(box!.height, `${sel}[${i}] height`).toBeGreaterThanOrEqual(minHeight);
    }
  }

  // Stacked controls inside walking and station steps must not overlap vertically.
  for (const rowSel of [".st.walk", ".st.station"]) {
    const rows = steps.locator(rowSel);
    const rowCount = await rows.count();
    for (let r = 0; r < rowCount; r++) {
      const controls = rows.nth(r).locator(":scope > .body > button, :scope > .body > a");
      const ctrlCount = await controls.count();
      const rects: { top: number; bottom: number; left: number; right: number }[] = [];
      for (let c = 0; c < ctrlCount; c++) {
        const el = controls.nth(c);
        await el.scrollIntoViewIfNeeded();
        const box = await el.boundingBox();
        expect(box).not.toBeNull();
        rects.push({ top: box!.y, bottom: box!.y + box!.height, left: box!.x, right: box!.x + box!.width });
      }
      for (let i = 0; i < rects.length - 1; i++) {
        const a = rects[i];
        const b = rects[i + 1];
        const overlapsY = a.bottom > b.top + 0.5 && b.bottom > a.top + 0.5;
        const overlapsX = a.right > b.left + 0.5 && b.right > a.left + 0.5;
        expect(overlapsY && overlapsX, `${rowSel}[${r}] controls ${i} and ${i + 1} must not overlap`).toBe(false);
      }
    }
  }
}

test.describe("desktop accessibility (1280x800)", () => {
  test.use({ viewport: { width: 1280, height: 800 }, isMobile: false, deviceScaleFactor: 1, hasTouch: false });

  test("heading hierarchy and hoverable Escape-dismissible rail tooltips", async ({ page, net }) => {
    await net.replay("athens-search");
    net.answer(/\/v2\/municipal/, { lines: [] });
    await page.goto("/athens/");

    // Single visually hidden <h1> and map toolbar.
    await expect(page.locator("h1")).toHaveCount(1);
    await expect(page.locator("h1")).toHaveText("Στάσεις: συγκοινωνίες live");
    await expect(page.locator('.rail[role="toolbar"]')).toHaveCount(1);

    // Requirement 4: rail tooltip opens on hover, stays open when hovering tooltip surface,
    // and dismisses on Escape without moving keyboard focus.
    const settingsBtn = page.getByRole("button", { name: "Ρυθμίσεις", exact: true });
    await settingsBtn.hover();
    const tooltip = page.getByRole("tooltip");
    await expect(tooltip).toBeVisible();
    const tipId = await tooltip.getAttribute("id");
    expect(tipId).toBeTruthy();
    await expect(settingsBtn).toHaveAttribute("aria-describedby", tipId!);

    // Moving pointer onto the tooltip surface keeps it visible (SC 1.4.13 hoverable).
    await tooltip.hover();
    await page.waitForTimeout(250);
    await expect(tooltip).toBeVisible();

    // Focus opens tooltip; Escape dismisses it without moving focus (SC 1.4.13 dismissible).
    await settingsBtn.focus();
    await expect(tooltip).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(tooltip).toHaveCount(0);
    await expect(settingsBtn).toBeFocused();

    // Requirement 2: Panel dialog headings are <h2> with <h3> subheadings.
    await settingsBtn.click();
    await expect(page.locator("#pop-layers h2")).toHaveText("Ρυθμίσεις");
    await expect(page.locator("#pop-layers h3")).toHaveCount(3);
    await expect(page.locator("#pop-layers h4")).toHaveCount(0);

    await page.getByRole("button", { name: "Τι σημαίνει κάθε σύμβολο" }).click();
    await expect(page.locator("#pop-help h2")).toHaveText("Τι σημαίνει κάθε σύμβολο");
    await expect(page.locator("#pop-help h3")).toHaveCount(0);

    await page.getByRole("button", { name: "Διαδρομή: ποιες γραμμές με πάνε" }).click();
    await expect(page.locator("#trip-h")).toHaveText("Διαδρομή");
    expect(await page.locator("#trip-h").evaluate(el => el.tagName)).toBe("H2");
  });

  test("a mouse click leaves no sticky rail tooltip; Tab focus shows it and Escape closes it", async ({ page, net }) => {
    await net.replay("athens-search");
    net.answer(/\/v2\/municipal/, { lines: [] });
    await page.goto("/athens/");
    const autoZoom = page.locator(".rail button.auto-zoom");
    const tooltip = page.getByRole("tooltip");

    await autoZoom.click();
    await expect(autoZoom).toBeFocused();
    await page.mouse.move(300, 400);
    await expect(tooltip).toHaveCount(0);

    // Keyboard: away to the next tool, then Shift+Tab back.
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(autoZoom).toBeFocused();
    await expect(tooltip).toContainText("Αυτόματο ζουμ");
    await page.keyboard.press("Escape");
    await expect(tooltip).toHaveCount(0);
    await expect(autoZoom).toBeFocused();
  });

  test("LineCard never mounts an empty h2 while line details are loading", async ({ page, net }) => {
    await net.replay("athens-line");
    await page.route(/transit\.haroldpoi\.dev\/v2\/lines\/oasa%3A040$/, async route => {
      await new Promise(r => setTimeout(r, 800));
      await route.continue();
    });
    await page.goto("/athens/line/oasa-040");
    const h2 = page.locator("section.card header h2");
    await expect(h2).toBeVisible();
    const loadingText = (await h2.textContent())?.trim() ?? "";
    expect(loadingText.length).toBeGreaterThan(0);
    await expect(h2).toHaveText("Πειραιάς - Σύνταγμα");
  });

  test("SearchModal retry button.link meets 24x24px minimum target size", async ({ page, net }) => {
    await net.replay("athens-search");
    net.fail(/transit\.haroldpoi\.dev\/v2\/(lines|stops)/);
    await page.goto("/athens/");
    await page.keyboard.press("/");
    const retry = page.locator("dialog button.link", { hasText: "Δοκίμασε ξανά" });
    await expect(retry).toBeVisible();
    const box = await retry.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.height).toBeGreaterThanOrEqual(24);
    expect(box!.width).toBeGreaterThanOrEqual(24);
  });

  test("prefers-reduced-motion: reduce stops locating animation", async ({ page, net }) => {
    await net.replay("athens-search");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/athens/");
    const locate = page.locator("button.locate");
    await expect(locate).toBeVisible();
    const anim = await locate.evaluate(el => {
      el.setAttribute("data-state", "searching");
      return getComputedStyle(el).animationName;
    });
    expect(anim).toBe("none");
  });
  test("StopCard quiet section uses h3 (never h4) and button.q names match visible text", async ({ page, net }) => {
    await net.replay("athens-search");
    net.answer(/\/v1\/stops\/10179(?:\?|$)/, {
      stop: { id: "10179", name: "ΙΠΠΟΚΡΑΤΟΥΣ", lat: 37.98832, lon: 23.74753, code: "10179" },
      lines: ["040", "230"],
      arrivals: [],
      updated_at: Math.floor(Date.now() / 1000),
    });
    await page.goto("/athens/stop/oasa-10179");

    const card = page.getByRole("region", { name: /^Στάση / });
    await expect(card.locator("header h2")).toBeVisible();

    const quiet = card.locator(".quiet");
    await expect(quiet).toBeVisible();
    await expect(quiet.locator("h3")).toHaveCount(1);
    await expect(quiet.locator("h4")).toHaveCount(0);

    const headingStyle = await quiet.locator("h3").evaluate(el => {
      const s = getComputedStyle(el);
      return { textTransform: s.textTransform, letterSpacing: s.letterSpacing };
    });
    expect(headingStyle.textTransform).toBe("none");
    expect(headingStyle.letterSpacing).toBe("normal");

    const qButtons = quiet.locator("button.q");
    const count = await qButtons.count();
    expect(count).toBeGreaterThan(0);

    for (let idx = 0; idx < count; idx++) {
      const btn = qButtons.nth(idx);
      await expect(btn).not.toHaveAttribute("aria-label");
      const chipText = (await btn.locator(".chip").textContent())?.trim() ?? "";
      expect(chipText.length).toBeGreaterThan(0);

      const qto = btn.locator(".qto");
      if (await qto.count()) {
        await expect(qto.locator('[aria-hidden="true"]')).toHaveText("→");
        const destText = ((await qto.textContent()) ?? "").replace("→", "").trim();
        expect(destText.length).toBeGreaterThan(0);
        await expect(btn).toHaveAccessibleName(new RegExp(`${chipText}.*${destText}`));
      } else {
        await expect(btn).toHaveAccessibleName(chipText);
      }
    }
  });

  test("SearchModal city-switch button accessible name matches visible text", async ({ page, net }) => {
    await net.replay("athens-search");
    await page.goto("/athens/");
    await page.keyboard.press("/");
    const dialog = page.getByRole("dialog", { name: "Αναζήτηση" });
    await dialog.getByLabel("Αναζήτηση γραμμής, στάσης ή μέρους").fill("Θεσσαλονίκη");

    const cityBtn = dialog.locator("button.cityhit").first();
    await expect(cityBtn).toBeVisible();
    await expect(cityBtn).not.toHaveAttribute("aria-label");
    await expect(cityBtn.locator(".chev")).toHaveAttribute("aria-hidden", "true");

    const expectedPrefix = "Πόλη · πάτα για αλλαγή πόλης";
    const cityName = (await cityBtn.locator("b").textContent())?.trim() ?? "";
    const caps = (await cityBtn.locator(".caps").textContent())?.trim() ?? "";
    expect(cityName).toBe("Θεσσαλονίκη");
    expect(caps.length).toBeGreaterThan(0);

    await expect(cityBtn).toHaveAccessibleName(new RegExp(`${expectedPrefix}.*${cityName}.*${caps.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  });

  test("trip planner walking and station step controls meet 24x24px target size without overlay interception", async ({ page, net }) => {
    const steps = await openExpandedStepTrip(page, net);
    await expectStepTargetsAndSeparation(steps, 24);

    // Clicking the vertical gap between stacked walking controls must not trigger .wline.step-preview.
    const walkStep = steps.locator(".st.walk").first();
    const wline = walkStep.locator("button.wline.step-preview");
    const sname = walkStep.locator("button.sname.inline");
    const dir = walkStep.locator("a.dir");
    await sname.scrollIntoViewIfNeeded();
    const snameBox = (await sname.boundingBox())!;
    const dirBox = (await dir.boundingBox())!;
    const gapY = (snameBox.y + snameBox.height + dirBox.y) / 2;
    await page.mouse.click(snameBox.x + 12, gapY);
    await expect(wline).toHaveAttribute("aria-pressed", "false");

    // Clicking .wline directly still previews the walking leg.
    await wline.click();
    await expect(wline).toHaveAttribute("aria-pressed", "true");
  });
});

test.describe("mobile target sizes (320x640)", () => {
  test.use({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true });

  test("a tap on a rail button leaves no tooltip open", async ({ page, net }) => {
    await net.replay("athens-search");
    net.answer(/\/v2\/municipal/, { lines: [] });
    await page.goto("/athens/");
    const autoZoom = page.locator(".rail button.auto-zoom");
    const before = await autoZoom.getAttribute("aria-pressed");
    await autoZoom.tap();
    await expect(autoZoom).not.toHaveAttribute("aria-pressed", before!);
    await expect(autoZoom).toBeFocused();
    await expect(page.getByRole("tooltip")).toHaveCount(0);
  });

  test("CardSheet and StopCard mobile grab handles measure at least 24x24px", async ({ page, net }) => {
    await net.replay("athens-line");
    await page.goto("/athens/line/oasa-040");
    const lineGrab = page.locator("section.card button.grab");
    await expect(lineGrab).toBeVisible();
    const lineBox = await lineGrab.boundingBox();
    expect(lineBox).not.toBeNull();
    expect(lineBox!.height).toBeGreaterThanOrEqual(24);
    expect(lineBox!.width).toBeGreaterThanOrEqual(24);

    // Open a stop from the line card to verify StopCard's shared SheetHandle.
    await page.getByRole("button", { name: "Σκαλάκια" }).first().click();
    const stopGrab = page.locator('section.card[aria-label^="Στάση"] button.grab');
    await expect(stopGrab).toBeVisible();
    const stopBox = await stopGrab.boundingBox();
    expect(stopBox).not.toBeNull();
    expect(stopBox!.height).toBeGreaterThanOrEqual(24);
    expect(stopBox!.width).toBeGreaterThanOrEqual(24);
  });

  test("tool rail hides behind expanded mobile sheets while map attribution stays visible and reachable above them", async ({ page, net }) => {
    await net.replay("athens-line");
    await page.goto("/athens/line/oasa-040");

    const attrib = page.locator(".maplibregl-ctrl-attrib-button");
    const attribBox = page.locator(".maplibregl-ctrl-attrib");
    const helpBtn = page.locator('button[aria-controls="pop-help"]');
    const rail = page.locator('.rail[role="toolbar"]');
    const card = page.locator("section.card");

    const expectAttribReachableAboveSheet = async () => {
      await expect(attrib).toBeVisible();
      await expect.poll(async () => {
        const [aRect, cRect] = await Promise.all([attrib.boundingBox(), card.boundingBox()]);
        if (!aRect || !cRect) return false;
        if (aRect.width < 24 || aRect.height < 24) return false;
        if (aRect.y + aRect.height > cRect.y + 0.5) return false;
        return attrib.evaluate(el => {
          const r = el.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return hit === el || el.contains(hit);
        });
      }, { message: "attribution stays visible, above the sheet and directly clickable" }).toBe(true);
    };

    // Open line-card: tool rail hides behind the sheet, attribution stays visible and reachable above it.
    await expect(page.getByText("Σκαλάκια")).toBeVisible();
    await expect(helpBtn).toBeHidden();
    await expect(rail).toBeHidden();
    await expectAttribReachableAboveSheet();

    // Tapping © while line-card is open toggles the map credits panel cleanly.
    const wasOpen = await attribBox.evaluate(el => el.classList.contains("maplibregl-compact-show"));
    await attrib.click();
    if (wasOpen) await expect(attribBox).not.toHaveClass(/\bmaplibregl-compact-show\b/);
    else await expect(attribBox).toHaveClass(/\bmaplibregl-compact-show\b/);
    await attrib.click();

    // Collapse line-card to .peek: tool rail returns and attribution stays visible above .peek.
    const grab = card.locator("button.grab");
    await grab.tap();
    if (!(await card.evaluate(el => el.classList.contains("peek")))) await grab.tap();
    await expect(card).toHaveClass(/\bpeek\b/);
    await expect(rail).toBeVisible();
    await expect(helpBtn).toBeVisible();
    await expectAttribReachableAboveSheet();

    // Re-expand and open stop-card: tool rail hides again, attribution stays visible above stop-card.
    await grab.tap();
    await expect(card).not.toHaveClass(/\bpeek\b/);
    // Expand to the tallest place too: the sheet leaves the top strip free for the credits.
    const beforeFull = await card.boundingBox();
    if (beforeFull && beforeFull.y > 100) await grab.tap();
    await expect.poll(async () => (await card.boundingBox())?.y ?? 999).toBeLessThanOrEqual(100);
    await expectAttribReachableAboveSheet();
    await page.getByRole("button", { name: "Σκαλάκια" }).first().click();
    await expect(page.locator('section.card[aria-label^="Στάση"]')).toBeVisible();
    await expect(helpBtn).toBeHidden();
    await expectAttribReachableAboveSheet();

    // Closing the sheet restores the tool rail and keeps attribution visible.
    await page.getByRole("button", { name: "Κλείσιμο" }).first().click();
    await expect(card).toHaveCount(0);
    await expect(attrib).toBeVisible();
    await expect(helpBtn).toBeVisible();

    // Open vehicle-card: tool rail hides, attribution stays visible above vehicle-card, then rail restores on close.
    await net.replay("patras-line");
    await page.goto("/patras/?line=pat%3A609&vehicle=pat%3A1617832451471360652");
    await expect(page.getByText("Πιθανό δρομολόγιο 19:35")).toBeVisible();
    await expect(helpBtn).toBeHidden();
    await expectAttribReachableAboveSheet();
    await page.getByRole("button", { name: "Κλείσιμο" }).first().click();
    await expect(card).toHaveCount(0);
    await expect(attrib).toBeVisible();
    await expect(helpBtn).toBeVisible();
  });

  test("trip planner walking and station step controls meet target sizes on mobile without horizontal overflow", async ({ page, net }) => {
    const longName = "Σύνταγμα · Κεντρικός Σταθμός Μετεπιβίβασης Αττικού Μετρό";
    const steps = await openExpandedStepTrip(page, net, longName);
    await expectStepTargetsAndSeparation(steps, 44);

    // Long stop names wrap cleanly inside the 320px trip sheet without horizontal scroll.
    const overflow = await steps.evaluate(el => el.scrollWidth - el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);

    // Vertical gap between stacked walking controls does not trigger .wline.step-preview.
    const walkStep = steps.locator(".st.walk").first();
    const wline = walkStep.locator("button.wline.step-preview");
    const sname = walkStep.locator("button.sname.inline");
    const dir = walkStep.locator("a.dir");
    await sname.scrollIntoViewIfNeeded();
    const snameBox = (await sname.boundingBox())!;
    const dirBox = (await dir.boundingBox())!;
    const gapY = (snameBox.y + snameBox.height + dirBox.y) / 2;
    await page.touchscreen.tap(snameBox.x + 12, gapY);
    await expect(wline).toHaveAttribute("aria-pressed", "false");
  });
});
