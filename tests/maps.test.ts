import { describe, expect, it } from "vitest";
import { walkPlaceUrl, walkUrl } from "../src/lib/maps";

describe("walkUrl", () => {
  it("starts walking navigation from the phone's own place", () => {
    expect(walkUrl([37.98123456, 23.7])).toBe("https://www.google.com/maps/dir/?api=1&destination=37.981235%2C23.7&travelmode=walking&dir_action=navigate");
    expect(new URL(walkUrl([37.98, 23.7])).searchParams.has("origin")).toBe(false);
  });
});

describe("walkPlaceUrl", () => {
  it("uses the middle of a place's points", () => {
    expect(walkPlaceUrl([[37.98, 23.7]])).toBe(walkUrl([37.98, 23.7]));
    const url = new URL(walkPlaceUrl([[37.98, 23.7], [37.99, 23.72]]));
    expect(url.searchParams.get("destination")).toBe("37.985,23.71");
    expect(url.searchParams.get("travelmode")).toBe("walking");
    expect(walkPlaceUrl([])).toBe("");
  });
});
