import { describe, expect, it } from "vitest";
import { walkUrl } from "../src/lib/maps";

describe("walkUrl", () => {
  it("starts walking navigation from the phone's own place", () => {
    expect(walkUrl([37.98123456, 23.7])).toBe("https://www.google.com/maps/dir/?api=1&destination=37.981235%2C23.7&travelmode=walking&dir_action=navigate");
    expect(new URL(walkUrl([37.98, 23.7])).searchParams.has("origin")).toBe(false);
  });
});
