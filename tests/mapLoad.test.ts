import { describe, expect, it } from "vitest";
import { MAP_LOAD_REVEAL_MS, mapLoadKind } from "../src/lib/mapLoad";

describe("mapLoadKind", () => {
  const base = { eligible: true, city: null, cityState: null };
  it("is loading while the first vehicles load", () => {
    expect(mapLoadKind(base)).toBe("loading");
    expect(mapLoadKind({ ...base, cityState: "loading" })).toBe("loading");
    expect(mapLoadKind({ ...base, cityState: "warming" })).toBe("loading");
    expect(mapLoadKind({ ...base, cityState: "ok" })).toBe("loading");
  });
  it("is done once the city data arrives", () => {
    expect(mapLoadKind({ ...base, city: { vehicles: [] }, cityState: "ok" })).toBe("done");
  });
  it("is error after a failed first load", () => {
    expect(mapLoadKind({ ...base, cityState: "backoff" })).toBe("error");
  });
  it("stays hidden when the city has no live vehicles or lacks the layer", () => {
    expect(mapLoadKind({ ...base, eligible: false })).toBe("hidden");
    expect(mapLoadKind({ ...base, cityState: "unknown" })).toBe("hidden");
  });
  it("uses a 400 ms reveal threshold", () => {
    expect(MAP_LOAD_REVEAL_MS).toBe(400);
  });
});
