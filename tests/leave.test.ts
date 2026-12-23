import { beforeAll, describe, expect, it } from "vitest";
import {
  evaluateDynamicLeave, FRESH_GPS_AGE_S, LEAVE_AT_STOP_M, LEAVE_DELAY_UPDATE_THRESHOLD_S, leaveCountdownText,
  leaveDelaySlipS, leaveInMinutes, MAX_PROJECTED_GPS_AGE_S, walkMinutes,
} from "../src/lib/leave";
import { alertHitWording } from "../src/lib/alerts";
import { distM, type Pt } from "../src/lib/geo";
import { loadAccents } from "../src/lib/nearby";

beforeAll(() => loadAccents());

const rule = { n: 9, marginMin: 3, fallbackWalkMin: 6, dynamicWalk: true };
const me: Pt = [37.98, 23.73];
const nearStop: Pt = [37.9802, 23.7301];   // ~25 m from me
const farStop: Pt = [37.999, 23.73];       // ~2.1 km from me

describe("leave time", () => {
  it("matches the app's walk and leave constants", () => {
    expect(LEAVE_AT_STOP_M).toBe(50);
    expect(MAX_PROJECTED_GPS_AGE_S).toBe(300);
    expect(FRESH_GPS_AGE_S).toBe(90);
    expect(LEAVE_DELAY_UPDATE_THRESHOLD_S).toBe(180);
    expect(walkMinutes(0)).toBe(1);
    expect(walkMinutes(300)).toBe(6);       // ceil(300 * 1.3 / 75) = 6
    expect(walkMinutes(10_000)).toBe(120);  // capped
    expect(leaveInMinutes(300, 6, 3)).toBe(-4);
    expect(leaveInMinutes(900, 6, 3)).toBe(6);
  });

  it("uses the fallback walk with a timetable ETA and widens it by two minutes each way", () => {
    const est = evaluateDynamicLeave({ rule, nowS: 1000, timetableEtaS: 900, observedDelayS: 60 })!;
    expect(est).toMatchObject({ confidence: "scheduled", walkMin: 6, marginMin: 3, atStop: false });
    expect(est.midS).toBe(420);
    expect(est.lowS).toBe(300);
    expect(est.highS).toBe(540);
    expect(leaveCountdownText(est)).toBe("Φύγε σε 5–9′");
  });

  it("widens stale GPS linearly from 60 s to 120 s", () => {
    const stale = evaluateDynamicLeave({ rule, nowS: 1000, vehicleEtaS: 900, vehiclePositionAt: 1000 - 195, timetableEtaS: 2000 })!;
    expect(stale.confidence).toBe("estimated");
    expect(stale.midS).toBe(360);
    expect(stale.lowS).toBe(240);
    expect(stale.highS).toBe(480);
    expect(leaveCountdownText(stale)).toBe("Φύγε σε 4–8′");
    const old = evaluateDynamicLeave({ rule, nowS: 1000, vehicleEtaS: 900, vehiclePositionAt: 1000 - 301, timetableEtaS: 900, observedDelayS: 0 })!;
    expect(old.confidence).toBe("scheduled");
  });

  it("uses the exact fresh GPS estimate, and zero walk at the stop", () => {
    const fresh = evaluateDynamicLeave({ rule, nowS: 1000, vehicleEtaS: 780, vehiclePositionAt: 1000 - 90, me: [37.999, 23.73], stopPt: me })!;
    expect(fresh.confidence).toBe("live");
    expect(fresh.walkMin).toBe(walkMinutes(distM([37.999, 23.73], me)));
    expect(fresh.midS).toBe(780 - (fresh.walkMin + 3) * 60);
    expect(fresh.lowS).toBe(fresh.midS);
    expect(fresh.highS).toBe(fresh.midS);
    const atStop = evaluateDynamicLeave({ rule, nowS: 1000, vehicleEtaS: 600, vehiclePositionAt: 1000 - 10, me, stopPt: nearStop })!;
    expect(atStop.atStop).toBe(true);
    expect(atStop.walkMin).toBe(0);
    expect(atStop.midS).toBe(600 - 3 * 60);
    expect(leaveCountdownText(atStop)).toBe("Φύγε σε 7′");
  });

  it("recomputes the walk from the rider's position when dynamic", () => {
    const fixed = evaluateDynamicLeave({ rule: { ...rule, dynamicWalk: false }, nowS: 1000, vehicleEtaS: 1200, vehiclePositionAt: 990, me, stopPt: farStop })!;
    expect(fixed.walkMin).toBe(6);
    const dynamic = evaluateDynamicLeave({ rule, nowS: 1000, vehicleEtaS: 1200, vehiclePositionAt: 990, me, stopPt: farStop })!;
    expect(dynamic.walkMin).toBe(walkMinutes(distM(me, farStop)));
    expect(dynamic.walkMin).toBeGreaterThan(6);
    expect(dynamic.distanceM).toBeCloseTo(distM(me, farStop), 3);
  });

  it("says leave now when the bus is already too close", () => {
    const est = evaluateDynamicLeave({ rule, nowS: 1000, timetableEtaS: 120 })!;
    expect(est.leaveNow).toBe(true);
    expect(leaveCountdownText(est)).toBe("Φύγε τώρα");
  });
});

describe("leaveDelaySlipS", () => {
  it("reports a single shift of 3 minutes or more after leave-now", () => {
    expect(leaveDelaySlipS({ initialEtaS: 300, initialAtS: 1000, currentEtaS: 420, nowS: 1060, alreadyNotified: false })).toBe(180);
    expect(leaveDelaySlipS({ initialEtaS: 300, initialAtS: 1000, currentEtaS: 419, nowS: 1060, alreadyNotified: false })).toBeNull();
    expect(leaveDelaySlipS({ initialEtaS: 300, initialAtS: 1000, currentEtaS: 480, nowS: 1060, alreadyNotified: false })).toBe(240);
    expect(leaveDelaySlipS({ initialEtaS: 300, initialAtS: 1000, currentEtaS: 480, nowS: 1060, alreadyNotified: true })).toBeNull();
  });
});

describe("alertHitWording", () => {
  it("says leave now and the delayed update in the app's words", () => {
    const now = alertHitWording({ line: "622", vehicle: "v1", left: 2, stop: "s4", delay_s: 0, eta_s: 480, leaveNow: true }, "ΣΤΑΣΗ 4");
    expect(now).toEqual({ title: "Φύγε τώρα για το 622", body: "Για να είσαι στη στάση ΣΤΑΣΗ 4 πριν έρθει (σε ~8′)." });
    const delayed = alertHitWording({ line: "622", vehicle: "v1", left: 2, stop: "s4", delay_s: 0, eta_s: 300, leaveDelayS: 240 }, "ΣΤΑΣΗ 4");
    expect(delayed).toEqual({ title: "622: καθυστέρηση +4′", body: "Πλησιάζει στη στάση Στάση 4 σε 5′." });
  });

  it("keeps the stop alert wording otherwise", () => {
    const h = { line: "622", vehicle: "v1", left: 3, stop: "s5", delay_s: 0, eta_s: 390 };
    expect(alertHitWording(h, "ΑΓΟΡΑ")).toEqual({ title: "622 → ΑΓΟΡΑ", body: "Το 622 είναι 3 στάσεις πριν από ΑΓΟΡΑ, σε ~7′." });
  });
});
