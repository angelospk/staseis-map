import { describe, expect, it } from "vitest";
import { decide, versionOf } from "../scripts/check-index-drift";

const ok = (version: string) => ({ ok: true as const, version });
const bad = (error: string) => ({ ok: false as const, error });

describe("versionOf", () => {
  it("reads the named string field", () => {
    expect(versionOf({ v: "2026-11-18", s: [] }, "v")).toEqual(ok("2026-11-18"));
    expect(versionOf({ gtfs_version: "2026-11-18" }, "gtfs_version")).toEqual(ok("2026-11-18"));
  });
  it("a missing, empty or non-string field is an error", () => {
    for (const j of [{}, { v: "" }, { v: 20261118 }, null, [], "x"]) expect(versionOf(j, "v").ok).toBe(false);
  });
});

describe("decide", () => {
  it("match: no drift", () => {
    expect(decide(ok("2026-11-18"), ok("2026-11-18"))).toEqual({ drift: false });
  });
  it("mismatch: a title with both versions", () => {
    const d = decide(ok("2026-07-08"), ok("2026-11-18"));
    expect(d).toMatchObject({ drift: true, title: "Stop index drift: trips.json 2026-07-08 vs lines.json 2026-11-18" });
  });
  it("a missing field or failed fetch is drift, and the body says why", () => {
    const d = decide(bad('field "v" missing or not a string'), ok("2026-11-18"));
    expect(d.drift).toBe(true);
    if (d.drift) {
      expect(d.title).toBe("Stop index drift: trips.json unreadable vs lines.json 2026-11-18");
      expect(d.body).toContain('field "v" missing');
    }
    expect(decide(ok("2026-11-18"), bad("HTTP 503")).drift).toBe(true);
    expect(decide(bad("a"), bad("b")).drift).toBe(true);
  });
});
