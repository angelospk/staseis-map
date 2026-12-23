// Icons are drawn (Icon.svelte), never emoji or dingbats: those render as colour emoji on iOS and differ per
// platform (as on the app). A deterministic check, so a new one fails here instead of in a review.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const DIR = join(__dirname, "../src/lib/ui");
const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B50}\u{2B55}\u{23E9}-\u{23FA}]/u;
// Saved Places is the explicit product exception. Users choose these markers in PlaceCard,
// and the Home shortcut stores its requested default in SearchModal.
const SAVED_PLACE_UI = new Set(["PlaceCard.svelte", "SearchModal.svelte"]);

describe("UI text has no emoji", () => {
  for (const f of readdirSync(DIR).filter(f => f.endsWith(".svelte"))) {
    it(f, () => {
      if (SAVED_PLACE_UI.has(f)) return;
      // Markup and strings only: comments (// … and <!-- … -->, /* … */) may quote what a row looks like.
      const code = readFileSync(join(DIR, f), "utf8").replace(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gm, "$1");
      // The one allowed mark: the timetable's tick, a text glyph in CSS (Timetable.svelte), nothing else on its line.
      const hit = code.split("\n").find(l => EMOJI.test(l.replace('content: "✓ "', "")));
      expect(hit, "use <Icon name=…> instead").toBeUndefined();
    });
  }
});
