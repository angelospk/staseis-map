import { describe, expect, it } from "vitest";
import { corridorDistanceM, offRouteUpdate } from "../src/lib/reroute";

describe("reroute corridor filter", () => {
  const line: [number, number][] = [[37.95, 23.70], [37.95, 23.71]];
  it("needs two medium fixes and accepts one large fix", () => {
    expect(offRouteUpdate(210, 0, false).trigger).toBe(false);
    expect(offRouteUpdate(210, 1, false).trigger).toBe(true);
    expect(offRouteUpdate(260, 0, false).trigger).toBe(true);
  });
  it("clears after a near fix", () => {
    expect(offRouteUpdate(20, 1, true, 1)).toEqual({ farFixes: 1, nearFixes: 2, offRoute: false, trigger: false });
  });
});
