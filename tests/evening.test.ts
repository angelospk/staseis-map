import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Itinerary, PlanLeg, PlanResponse } from "../src/lib/plan";
import { planSummary, planUrl } from "../src/lib/plan";
import {
  awayFromHome, eveningBackup, eveningHomeActive, eveningHour, eveningOptions, loadLeaveReminder,
  parseBoardings, planChangeSlacks, reminderContext, reminderInContext, walkOnlyS,
} from "../src/lib/evening";
import { AppState } from "../src/lib/state.svelte";
import type { Pt } from "../src/lib/geo";

const from: Pt = [37.9755, 23.7356];
const home: Pt = [37.8926, 23.7471];

function eveningPlan(now: number): PlanResponse {
  const board: Pt = [37.974, 23.735], transfer: Pt = [37.951, 23.739], off: Pt = [37.894, 23.747];
  const point = (p: Pt, stop: string | null = null) => ({ lat: p[0], lon: p[1], stop });
  const leg = (kind: "walk" | "ride", a: Pt, b: Pt, start: number, end: number, extra: Partial<PlanLeg> = {}): PlanLeg => ({
    kind, from: point(a, extra.from?.stop ?? null), to: point(b, extra.to?.stop ?? null),
    depart_at: now + start, arrive_at: now + end, distance_m: kind === "walk" ? 100 : undefined,
    line: extra.line, run: extra.run, mode: extra.mode ?? "bus", headsign: extra.headsign,
    shape: [a, b], hops: extra.hops,
  });
  const trip = (start: number, run: string, line: string, change: boolean): Itinerary => {
    const end = start + (change ? 930 : 690);
    const legs: PlanLeg[] = [
      { ...leg("walk", from, board, start, start + 120), from: { stop: null, lat: from[0], lon: from[1] }, to: { stop: "oasa:1", lat: board[0], lon: board[1] } },
      { ...leg("ride", board, change ? transfer : off, start + 120, start + 600, { line, run, headsign: "Κέντρο", hops: 3 }),
        from: { stop: "oasa:1", lat: board[0], lon: board[1] }, to: { stop: change ? "oasa:2" : "oasa:3", lat: (change ? transfer : off)[0], lon: (change ? transfer : off)[1] } },
    ];
    if (change) {
      legs.push({
        ...leg("walk", transfer, transfer, start + 600, start + 630),
        from: { stop: "oasa:2", lat: transfer[0], lon: transfer[1] }, to: { stop: "oasa:2", lat: transfer[0], lon: transfer[1] },
      });
      legs.push({
        ...leg("ride", transfer, off, start + 690, start + 840, { line: "oasa:550", run: "link", headsign: "Νότος", hops: 4 }),
        from: { stop: "oasa:2", lat: transfer[0], lon: transfer[1] }, to: { stop: "oasa:3", lat: off[0], lon: off[1] },
      });
    }
    legs.push({
      ...leg("walk", off, home, end - 90, end),
      from: { stop: "oasa:3", lat: off[0], lon: off[1] }, to: { stop: null, lat: home[0], lon: home[1] },
    });
    return { depart_at: now + start, arrive_at: now + end, duration_s: end - start, transfers: change ? 1 : 0, walk_m: 300, modes: ["bus"], legs };
  };
  const line = (id: string, label: string) => ({ id, mode: "bus", label, name: label, name_en: null, color: "#1122AA", text_color: "#ffffff", source: "oasa" });
  const stop = (id: string, name: string, p: Pt) => ({ id, name, name_en: null, lat: p[0], lon: p[1], modes: ["bus"], lines: [], source: "oasa" });
  return {
    service_day: "2026-12-10", from: { lat: from[0], lon: from[1] }, to: { lat: home[0], lon: home[1] },
    after: now, last: true,
    itineraries: [trip(480, "first", "oasa:040", true), trip(1200, "later", "oasa:X14", false)],
    walk_only: null,
    lines: { "oasa:040": line("oasa:040", "040"), "oasa:550": line("oasa:550", "550"), "oasa:X14": line("oasa:X14", "X14") },
    stops: { "oasa:1": stop("oasa:1", "Σύνταγμα", board), "oasa:2": stop("oasa:2", "Αλλαγή", transfer), "oasa:3": stop("oasa:3", "Ελληνικό", off) },
    sources: [],
  };
}

const board = (firstAt: number, missing = false) => ({
  arrivals: [
    { run: "other", at: firstAt - 400, source: "live", line: "oasa:040" },
    ...(!missing ? [{ run: "first", at: firstAt, source: "live", vehicle: "oasa:vehicle:42" }] : []),
  ],
});

describe("evening rides home (web#108)", () => {
  const now = 1_000_029;

  it("uses the live first run, leading walk and remaining transfer slack, and offers a distinct backup", () => {
    const p = eveningPlan(now);
    const rows = parseBoardings(board(now + 570));
    const options = eveningOptions([p], { "oasa:1": rows });
    const first = options[0];
    expect(first.leaveAt).toBe(now + 450);
    expect(first.live).toBe(true);
    expect(first.canCatch(now)).toBe(true);
    expect(first.adjusted.legs.filter(l => l.kind === "ride")[0].depart_at).toBe(now + 570);
    expect(first.adjusted.legs.filter(l => l.kind === "ride")[1].depart_at)
      .toBe(first.trip.legs.filter(l => l.kind === "ride")[1].depart_at);
    expect(planChangeSlacks(first.adjusted)).toEqual([90]);
    expect(planSummary(first.adjusted, p, now).depart).not.toBe(planSummary(first.trip, p, now).depart);
    expect(eveningBackup(first, options)?.first.run).toBe("later");
    expect(eveningBackup(first, [first])).toBeNull();

    const late = eveningOptions([p], { "oasa:1": parseBoardings(board(now + 670)) }).find(o => o.first.run === "first")!;
    expect(late.canCatch(now)).toBe(false);

    const absent = eveningOptions([p], { "oasa:1": parseBoardings(board(now + 570, true)) }, options);
    expect(absent.filter(o => o.canCatch(now)).map(o => o.first.run)).toEqual(["later"]);

    const offline = eveningOptions([p], { "oasa:1": null }, options);
    expect(offline[0].leaveAt).toBe(now + 480);
    expect(offline[0].live).toBe(false);
    // A failed board keeps the seen-live history: the next successful empty board still drops the run.
    const emptyAfter = eveningOptions([p], { "oasa:1": [] }, offline);
    expect(emptyAfter.find(o => o.first.run === "first")?.canCatch(now)).toBe(false);

    // A fresh plan changing only the onward transfer still drops the missing first run.
    const changed: PlanResponse = {
      ...p,
      itineraries: p.itineraries.map(it => ({ ...it, legs: it.legs.map(l => (l.run === "link" ? { ...l, run: "link2" } : l)) })),
    };
    expect(eveningOptions([changed], { "oasa:1": [] }, options).find(o => o.first.run === "first")?.canCatch(now)).toBe(false);

    const cancelledRows = parseBoardings({ arrivals: [{ run: "first", at: now + 600, source: "timetable", status: "cancelled" }] });
    const cancelled = eveningOptions([p], { "oasa:1": cancelledRows }, options);
    const cancelledFailed = eveningOptions([p], { "oasa:1": null }, cancelled);
    const afterFailed = cancelledFailed.find(o => o.first.run === "first")!;
    expect(afterFailed.canCatch(now)).toBe(false);
    expect(afterFailed.dropped).toBe(false);   // a failed board does not mark it dropped
    expect(eveningOptions([p], { "oasa:1": [] }, cancelledFailed).find(o => o.first.run === "first")?.dropped).toBe(true);

    // A ride-first itinerary checks its first connection too.
    const legs = p.itineraries[0].legs, [r1, r2] = legs.filter(l => l.kind === "ride");
    const rideFirst: Itinerary = { ...p.itineraries[0], depart_at: r1.depart_at, arrive_at: r2.arrive_at, legs: [r1, r2] };
    const ridePlan: PlanResponse = { ...p, itineraries: [rideFirst] };
    expect(planChangeSlacks(rideFirst)).toEqual([r2.depart_at - r1.arrive_at]);
    expect(eveningOptions([ridePlan], { "oasa:1": parseBoardings(board(r1.depart_at + 120)) })[0].canCatch(now)).toBe(false);
  });

  it("parses board rows and cancellations, keeps walk-only time and asks for last rides", () => {
    expect(parseBoardings(null)).toBeNull();
    expect(parseBoardings({ arrivals: [
      { run: "x", at: 100, source: "live", vehicle: "oasa:vehicle:42", line: "oasa:040" },
      { run: "", at: 101, source: "timetable", status: "cancelled" },
      { at: "bad" },
    ] })).toEqual([
      { run: "x", at: 100, live: true, vehicle: "oasa:vehicle:42", cancelled: false },
      { run: null, at: 101, live: false, vehicle: null, cancelled: true },
    ]);

    const p = eveningPlan(now);
    expect(walkOnlyS({ ...p, itineraries: [], walk_only: { distance_m: 300, duration_s: 360 } })).toBe(360);
    expect(walkOnlyS(p)).toBeNull();

    expect(planUrl("https://x.dev", [37.975512, 23.734849], [38.07419, 23.81051], 121, true))
      .toBe("https://x.dev/v2/plan?from=37.97625,23.73375&to=38.07375,23.81125&n=5&after=120&last=true");
    expect(planUrl("https://x.dev", [37.975512, 23.734849], [38.07419, 23.81051]))
      .toBe("https://x.dev/v2/plan?from=37.97625,23.73375&to=38.07375,23.81125&n=5");
  });

  it("runs 19:00–03:00 Athens time and only when at least 500 m from Home", () => {
    const at = (h: number, m = 0) => Date.UTC(2026, 11, 10, h - 2, m) / 1000;   // EET (UTC+2)
    expect(eveningHour(at(18, 59))).toBe(false);
    expect(eveningHour(at(19))).toBe(true);
    expect(eveningHour(at(2, 59))).toBe(true);
    expect(eveningHour(at(3))).toBe(false);

    const atM = (m: number): Pt => [38 + m / 111_320, 23];
    expect(awayFromHome(atM(499), [38, 23])).toBe(false);
    expect(awayFromHome(atM(500), [38, 23])).toBe(true);
    expect(eveningHomeActive({ nowS: at(20), me: from, home })).toBe(true);
    expect(eveningHomeActive({ nowS: at(20), me: from, home: from })).toBe(false);
    expect(eveningHomeActive({ nowS: at(3), me: from, home })).toBe(false);
    expect(eveningHomeActive({ nowS: at(20), me: null, home })).toBe(false);
    expect(eveningHomeActive({ nowS: at(20), me: from, home: null })).toBe(false);
  });
});

describe("evening leave reminder", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("validates stored reminders", () => {
    expect(loadLeaveReminder({ trip: "a", at: 123 })).toEqual({ trip: "a", at: 123 });
    expect(loadLeaveReminder({ trip: "", at: 123 })).toBeNull();
    expect(loadLeaveReminder({ trip: "a", at: "123" })).toBeNull();
    expect(loadLeaveReminder({ at: 123 })).toBeNull();
    // The context is the grid cells of the ends, never a precise position.
    const ctx = reminderContext(from, home);
    expect(loadLeaveReminder({ trip: "a", at: 123, from: ctx })).toEqual({ trip: "a", at: 123, from: ctx });
    expect(loadLeaveReminder({ trip: "a", at: 123, from: "" })).toBeNull();
    expect(loadLeaveReminder({ trip: "a", at: 123, from: 5 })).toBeNull();
  });

  it("scopes a reminder to the grid cell of each end", () => {
    const ctx = reminderContext(from, home);
    expect(ctx).toBe("37.97625,23.73625|37.89375,23.74625");
    // A step inside the same ~250 m cell is the same context, so the reminder still follows that trip.
    expect(reminderContext([from[0] + 0.0006, from[1] - 0.0006], home)).toBe(ctx);
    // Another start point or another home is another context: the reminder there is not ours to change.
    expect(reminderContext([37.96, 23.76], home)).not.toBe(ctx);
    expect(reminderContext(from, [37.99, 23.79])).not.toBe(ctx);

    const own = { trip: "a", at: 123, from: ctx };
    expect(reminderInContext(own, ctx)).toBe(true);
    expect(reminderInContext(own, reminderContext([37.96, 23.76], home))).toBe(false);
    // Reminders stored before the context existed carry none and keep the old behaviour.
    expect(reminderInContext({ trip: "a", at: 123 }, ctx)).toBe(true);
    expect(reminderInContext({ trip: "a", at: 123 }, reminderContext([37.96, 23.76], home))).toBe(true);
  });

  it("fires at leaveAt, reschedules a live delay and guards a newer explicit choice", () => {
    const notes: { title: string; body?: string }[] = [];
    class FakeNotification {
      static permission = "granted";
      static requestPermission = () => Promise.resolve("granted");
      constructor(title: string, opts?: { body?: string }) { notes.push({ title, body: opts?.body }); }
    }
    vi.stubGlobal("Notification", FakeNotification);
    vi.setSystemTime(1_700_000_000_000);
    const app = new AppState();
    const t = Math.floor(Date.now() / 1000);

    app.setEveningReminder({ trip: "a", at: t + 60 });
    expect(app.eveningReminder).toEqual({ trip: "a", at: t + 60 });
    const rev = app.eveningReminderRev, saved = app.eveningReminder!;
    vi.advanceTimersByTime(30_000);
    expect(notes).toEqual([]);
    expect(app.setEveningReminder({ trip: "a", at: t + 90 },
      cur => app.eveningReminderRev === rev && cur?.trip === saved.trip && cur.at === saved.at)).toBe(true);
    vi.advanceTimersByTime(59_000);
    expect(notes).toEqual([]);
    vi.advanceTimersByTime(1_000);
    expect(notes).toEqual([{ title: "Φύγε τώρα", body: "Τελευταία για σπίτι" }]);
    expect(app.eveningReminder).toBeNull();

    const at = Math.floor(Date.now() / 1000) + 120;
    app.setEveningReminder({ trip: "b", at });
    const rev2 = app.eveningReminderRev, saved2 = app.eveningReminder!;
    app.setEveningReminder({ trip: "c", at: at + 60 });
    expect(app.setEveningReminder({ trip: "b", at: at + 30 },
      cur => app.eveningReminderRev === rev2 && cur?.trip === saved2.trip && cur.at === saved2.at)).toBe(false);
    expect(app.eveningReminder?.trip).toBe("c");
    app.setEveningReminder(null);
    expect(app.eveningReminder).toBeNull();
    vi.advanceTimersByTime(200_000);
    expect(notes).toHaveLength(1);
  });
});
