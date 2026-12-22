import { describe, expect, it } from "vitest";
import { connLabel, deriveConnState, shouldShowConn } from "../src/lib/conn";

describe("deriveConnState", () => {
  it("reports online when browser and server are healthy with no stale data", () => {
    expect(deriveConnState({ browserOnline: true, statusFailed: false })).toBe("online");
  });

  it("reports offline when browser is offline even during reconnecting", () => {
    expect(deriveConnState({ browserOnline: false, statusFailed: false, reconnecting: true })).toBe("offline");
  });

  it("reports reconnecting when browser came back online before status settles", () => {
    expect(deriveConnState({ browserOnline: true, statusFailed: true, reconnecting: true })).toBe("reconnecting");
  });

  it("reports offline when statusFailed is true and not reconnecting", () => {
    expect(deriveConnState({ browserOnline: true, statusFailed: true, reconnecting: false })).toBe("offline");
  });

  it("reports held when lines are stale or held data is shown", () => {
    expect(deriveConnState({ browserOnline: true, statusFailed: false, staleCount: 2 })).toBe("held");
    expect(deriveConnState({ browserOnline: true, statusFailed: false, hasHeld: true })).toBe("held");
  });
});

describe("connLabel / shouldShowConn", () => {
  it("hides steady online state and displays transition states", () => {
    expect(shouldShowConn("online", false)).toBe(false);
    expect(shouldShowConn("online", true)).toBe(true);
    expect(shouldShowConn("reconnecting")).toBe(true);
    expect(shouldShowConn("offline")).toBe(true);
    expect(shouldShowConn("held")).toBe(true);
  });

  it("returns Greek labels for every state", () => {
    expect(connLabel("online", true)).toBe("Συνδέθηκε ξανά");
    expect(connLabel("reconnecting")).toBe("Επανασύνδεση…");
    expect(connLabel("offline")).toBe("Χωρίς σύνδεση");
    expect(connLabel("held")).toBe("Τελευταία δεδομένα");
  });
});
