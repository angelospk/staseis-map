// "Πότε να φύγω" (app lib/core/leave.dart): the walk to the stop from a straight line (streets ×1.3,
// 4.5 km/h, as the planner) and when to leave so as to be at the stop a few minutes before the bus.

import { distM, type Pt } from "./geo";
import { walkMinutes } from "./smartHome";

export { walkMinutes };

export const LEAVE_AT_STOP_M = 50;
export const MAX_PROJECTED_GPS_AGE_S = 300;
export const FRESH_GPS_AGE_S = 90;
export const LEAVE_DELAY_UPDATE_THRESHOLD_S = 180;

export interface LeaveRuleInput {
  n: number;
  marginMin?: number;
  fallbackWalkMin?: number | null;
  dynamicWalk?: boolean;
}

export type LeaveConfidence = "live" | "estimated" | "scheduled";

export interface DynamicLeaveEstimate {
  lowS: number; midS: number; highS: number;
  leaveNow: boolean;
  confidence: LeaveConfidence;
  walkMin: number; marginMin: number;
  distanceM: number | null;
  atStop: boolean;
}

/** Minutes from now to leave: the bus's ETA less the walk and the margin; negative means late. */
export const leaveInMinutes = (etaS: number, walkMin: number, marginMin: number) => Math.floor(etaS / 60) - walkMin - marginMin;

export function evaluateDynamicLeave(o: {
  rule: LeaveRuleInput; nowS: number;
  me?: Pt | null; stopPt?: Pt | null;
  vehicleEtaS?: number | null; vehiclePositionAt?: number | null;
  timetableEtaS?: number | null; observedDelayS?: number | null;
}): DynamicLeaveEstimate | null {
  const { rule, nowS, me, stopPt } = o;
  const distanceM = me && stopPt ? distM(me, stopPt) : null;
  const atStop = distanceM != null && distanceM <= LEAVE_AT_STOP_M;
  const marginMin = rule.marginMin ?? 3;
  const walkMin = atStop ? 0
    : rule.dynamicWalk && distanceM != null ? walkMinutes(distanceM)
      : rule.fallbackWalkMin ?? Math.max(0, rule.n - marginMin);
  const leadS = (walkMin + marginMin) * 60;
  const base = { walkMin, marginMin, distanceM, atStop };

  if (o.vehicleEtaS != null && o.vehiclePositionAt != null) {
    const ageS = Math.max(0, nowS - o.vehiclePositionAt);
    if (ageS <= FRESH_GPS_AGE_S) {
      const mid = o.vehicleEtaS - leadS;
      return { ...base, lowS: mid, midS: mid, highS: mid, leaveNow: mid <= 0, confidence: "live" };
    }
    if (ageS <= MAX_PROJECTED_GPS_AGE_S) {
      const spreadS = Math.min(180, Math.max(60, Math.round(60 + ((ageS - FRESH_GPS_AGE_S) / (MAX_PROJECTED_GPS_AGE_S - FRESH_GPS_AGE_S)) * 120)));
      const mid = o.vehicleEtaS - leadS;
      return { ...base, lowS: mid - spreadS, midS: mid, highS: mid + spreadS, leaveNow: mid <= 0, confidence: "estimated" };
    }
  }
  if (o.timetableEtaS != null) {
    const mid = o.timetableEtaS + (o.observedDelayS ?? 0) - leadS;
    const spreadS = 120;
    return { ...base, lowS: mid - spreadS, midS: mid, highS: mid + spreadS, leaveNow: mid <= 0, confidence: "scheduled" };
  }
  return null;
}

/** Exact («Φύγε σε 4′») for fresh GPS, else an honest range («Φύγε σε 3–6′»). */
export function leaveCountdownText(est: DynamicLeaveEstimate): string {
  if (est.midS <= 0) return "Φύγε τώρα";
  if (est.confidence === "live") return `Φύγε σε ${Math.max(1, Math.round(est.midS / 60))}′`;
  const lo = Math.max(0, Math.floor(est.lowS / 60));
  const hi = Math.max(lo, Math.ceil(est.highS / 60));
  return lo >= hi ? `Φύγε σε ${Math.max(1, lo)}′` : `Φύγε σε ${lo}–${hi}′`;
}

/** How many seconds later the bus is now expected, if it slipped by 3 minutes or more after leave-now. */
export function leaveDelaySlipS(o: { initialEtaS: number; initialAtS: number; currentEtaS: number; nowS: number; alreadyNotified: boolean }): number | null {
  if (o.alreadyNotified) return null;
  const elapsedS = o.nowS > o.initialAtS ? o.nowS - o.initialAtS : 0;
  const expectedRemainingS = o.initialEtaS - elapsedS;
  const slipS = o.currentEtaS - expectedRemainingS;
  return slipS >= LEAVE_DELAY_UPDATE_THRESHOLD_S ? slipS : null;
}
