// A metro or suburban line card: its stop strip shows trains between the stations and the stations open
// their own cards, as the bus line's stops do (web parity with the app).
import { expect, test } from "./net";

const NOW = 1796931000; // recorded athens-line time

const STOPS = {
  "stasy:συνταγμα-metro": { id: "stasy:συνταγμα-metro", name: "Σύνταγμα", name_en: "Syntagma", lat: 37.9751, lon: 23.73574, modes: ["metro"], lines: ["stasy:M1"], source: "stasy" },
  "stasy:ομονοια-metro": { id: "stasy:ομονοια-metro", name: "Ομόνοια", name_en: "Omonoia", lat: 37.98418, lon: 23.72869, modes: ["metro"], lines: ["stasy:M1"], source: "stasy" },
  "stasy:μοναστηρακι-metro": { id: "stasy:μοναστηρακι-metro", name: "Μοναστηράκι", name_en: "Monastiraki", lat: 37.976, lon: 23.725, modes: ["metro"], lines: ["stasy:M1"], source: "stasy" },
  "stasy:κηφισια-metro": { id: "stasy:κηφισια-metro", name: "Κηφισιά", name_en: "Kifisia", lat: 38.07368, lon: 23.80831, modes: ["metro"], lines: ["stasy:M1"], source: "stasy" },
} as const;

const LINE = {
  line: { id: "stasy:M1", mode: "metro", label: "M1", name: "ΓΡΑΜΜΗ 1", name_en: null, color: "#2f6b3f", text_color: "#ffffff", source: "stasy" },
  patterns: [
    { id: "p1", headsign: "ΚΗΦΙΣΙΑ", direction: 0, stops: Object.keys(STOPS),
      shape: [[37.9751, 23.73574], [37.98418, 23.72869], [37.976, 23.725], [38.07368, 23.80831]] },
    { id: "p2", headsign: "ΠΕΙΡΑΙΑΣ", direction: 1, stops: [...Object.keys(STOPS)].reverse(),
      shape: [[38.07368, 23.80831], [37.976, 23.725], [37.98418, 23.72869], [37.9751, 23.73574]] },
  ],
  stops: STOPS,
};

test("a rail line's stops in the strip open their station cards", async ({ page, net }) => {
  await net.replay("athens-line");
  net.answer(/transit\.haroldpoi\.dev\/v2\/lines\/stasy%3AM1(?:\?|$)/, LINE);
  net.answer(/transit\.haroldpoi\.dev\/v2\/lines\/stasy%3AM1\/vehicles$/, {
    vehicles: [{ id: "v1", line: "stasy:M1", run: null, mode: "metro", headsign: "ΚΗΦΙΣΙΑ", label: null,
      position: { kind: "estimate", lat: 37.98, lon: 23.73, bearing: null, at: NOW }, delay_s: 0,
      next_stop: "stasy:ομονοια-metro", motion: null, source: "live" }],
    segments: [],
  });
  net.answer(/transit\.haroldpoi\.dev\/v2\/stops\/stasy/, {
    stop: STOPS["stasy:ομονοια-metro"], lines: [LINE.line], arrivals: [],
  });
  await page.goto("/athens/line/stasy-M1");
  await expect(page.getByText("ΓΡΑΜΜΗ 1")).toBeVisible();
  // The station row is a button, not plain text, and the train sits on the strip too.
  const stop = page.getByRole("button", { name: "Ομόνοια", exact: true });
  await expect(stop).toBeVisible();
  await expect(page.getByRole("button", { name: /Όχημα.*μετά τη στάση/ })).toBeVisible();
  await stop.click();
  await expect(page.getByRole("heading", { name: /Ομόνοια|ΟΜΟΝΟΙΑ/ })).toBeVisible();
  await expect(page).toHaveURL(/\/athens\/stop\/stasy-/);
  // A station card can start or end a trip, like a bus stop card.
  await expect(page.getByRole("button", { name: "Πώς πάω εκεί" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Ταξίδι από εδώ" })).toBeVisible();
  expect(net.errors).toEqual([]);
});

for (const scheme of ["light", "dark"] as const) {
  test(`preserves an accessible feed badge text_color in ${scheme} theme`, async ({ page, net }) => {
    await net.replay("athens-line");
    net.answer(/\/styles\/(?:dark|colorful-dark\/style\.json)$/, { version: 8, sources: {}, layers: [] });   // recorded in light only
    await page.emulateMedia({ colorScheme: scheme });
    const branded = {
      ...LINE,
      line: { ...LINE.line, color: "#1a237e", text_color: "#ffd54f" },
    };
    net.answer(/transit\.haroldpoi\.dev\/v2\/lines\/stasy%3AM1(?:\?|$)/, branded);
    net.answer(/transit\.haroldpoi\.dev\/v2\/lines\/stasy%3AM1\/vehicles$/, { vehicles: [], segments: [] });
    await page.goto("/athens/line/stasy-M1");
    const badge = page.locator(".pill", { hasText: "M1" }).first();
    await expect(badge).toBeVisible();
    await expect(badge).toHaveCSS("background-color", "rgb(26, 35, 126)");
    await expect(badge).toHaveCSS("color", "rgb(255, 213, 79)");
    expect(net.errors).toEqual([]);
  });
}
