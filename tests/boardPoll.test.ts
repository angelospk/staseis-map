import { afterEach, describe, expect, it, vi } from "vitest";
import { BOARD_PARALLEL, fetchBoardBatch, startBoardPoller } from "../src/lib/boardPoll";

afterEach(() => {
  vi.useRealTimers();
});

const stops16 = (prefix: string) => Array.from({ length: 16 }, (_, i) => `${prefix}:${i + 1}`);

describe("boardPoll", () => {
  it("caps a 16-stop load burst to BOARD_PARALLEL (6) concurrent fetches", async () => {
    vi.useFakeTimers();
    let inFlight = 0;
    let peak = 0;
    let total = 0;
    const batches: Array<{ by: Record<string, string>; refresh: boolean }> = [];

    const poller = startBoardPoller<string>({
      initialStops: stops16("load"),
      refreshStops: stops16("load"),
      pollMs: 30_000,
      waitMs: 2_500,
      loadStop: (stop, signal) => new Promise<string>(resolve => {
        let done = false;
        inFlight++;
        total++;
        if (inFlight > peak) peak = inFlight;
        const onAbort = () => {
          if (done) return;
          done = true;
          clearTimeout(t);
          inFlight--;
          resolve("");
        };
        const t = setTimeout(() => {
          if (done) return;
          done = true;
          signal.removeEventListener("abort", onAbort);
          inFlight--;
          resolve(`arr:${stop}`);
        }, 100);
        signal.addEventListener("abort", onAbort, { once: true });
      }),
      onBatch: (by, refresh) => { batches.push({ by, refresh }); },
    });

    // 16 stops at 6 parallel = 3 waves (6 + 6 + 4) -> 300 ms.
    await vi.advanceTimersByTimeAsync(350);
    poller.stop();

    expect(BOARD_PARALLEL).toBe(6);
    expect(peak).toBe(6);
    expect(total).toBe(16);
    expect(inFlight).toBe(0);
    expect(batches).toHaveLength(1);
    expect(batches[0].refresh).toBe(false);
    expect(Object.keys(batches[0].by)).toHaveLength(16);
    expect(batches[0].by["load:16"]).toBe("arr:load:16");
  });

  it("aborts superseded requests across 3 rapid route edits and keeps peak concurrency <= 6", async () => {
    vi.useFakeTimers();
    let active = 0;
    let peakActive = 0;
    let abortedCount = 0;
    const settledBatches: string[] = [];

    const startRoute = (routeId: string) => startBoardPoller<string>({
      initialStops: stops16(routeId),
      refreshStops: stops16(routeId),
      pollMs: 30_000,
      waitMs: 2_500,
      loadStop: (stop, signal) => new Promise<string>(resolve => {
        let done = false;
        active++;
        if (active > peakActive) peakActive = active;
        const onAbort = () => {
          if (done) return;
          done = true;
          clearTimeout(t);
          active--;
          abortedCount++;
          resolve("");
        };
        const t = setTimeout(() => {
          if (done) return;
          done = true;
          signal.removeEventListener("abort", onAbort);
          active--;
          resolve(stop);
        }, 500);
        signal.addEventListener("abort", onAbort, { once: true });
      }),
      onBatch: () => { settledBatches.push(routeId); },
    });

    const p1 = startRoute("edit1");
    await vi.advanceTimersByTimeAsync(50);
    p1.stop();

    const p2 = startRoute("edit2");
    await vi.advanceTimersByTimeAsync(50);
    p2.stop();

    const p3 = startRoute("edit3");
    // Let edit3 complete all 3 waves (3 * 500 ms = 1500 ms).
    await vi.advanceTimersByTimeAsync(1_600);
    p3.stop();

    expect(peakActive).toBeLessThanOrEqual(BOARD_PARALLEL);
    expect(abortedCount).toBe(12); // 6 in-flight from edit1 + 6 in-flight from edit2
    expect(active).toBe(0);
    expect(settledBatches).toEqual(["edit3"]);
  });

  it("never overlaps poll cycles across 3 slow poll intervals", async () => {
    vi.useFakeTimers();
    let active = 0;
    let peakActive = 0;
    let cyclesStarted = 0;
    const cyclesCompleted: boolean[] = [];
    const seenStopsInCycle = new Set<string>();
    let overlapDetected = false;

    const poller = startBoardPoller<string>({
      initialStops: stops16("slow"),
      refreshStops: stops16("slow"),
      pollMs: 30_000,
      waitMs: 2_500,
      loadStop: (stop, signal) => new Promise<string>(resolve => {
        let done = false;
        if (seenStopsInCycle.has(stop)) overlapDetected = true;
        seenStopsInCycle.add(stop);
        if (seenStopsInCycle.size === 1) cyclesStarted++;
        active++;
        if (active > peakActive) peakActive = active;
        const onAbort = () => {
          if (done) return;
          done = true;
          clearTimeout(t);
          active--;
          resolve("");
        };
        // Each stop takes 15s -> 3 waves = 45s per cycle (> 30s pollMs).
        const t = setTimeout(() => {
          if (done) return;
          done = true;
          signal.removeEventListener("abort", onAbort);
          active--;
          resolve(stop);
        }, 15_000);
        signal.addEventListener("abort", onAbort, { once: true });
      }),
      onBatch: (_by, refresh) => {
        seenStopsInCycle.clear();
        cyclesCompleted.push(refresh);
      },
    });

    // Cycle 1: 45s (while pollMs is 30s). Calling wake() mid-cycle must not overlap.
    await vi.advanceTimersByTimeAsync(35_000);
    poller.wake();
    expect(overlapDetected).toBe(false);
    expect(peakActive).toBeLessThanOrEqual(BOARD_PARALLEL);

    // Finish cycle 1 (45s), wait 30s, finish cycle 2 (45s), wait 30s, finish cycle 3 (45s).
    await vi.advanceTimersByTimeAsync(10_000 + 30_000 + 45_000 + 30_000 + 45_000 + 1_000);
    poller.stop();

    expect(overlapDetected).toBe(false);
    expect(peakActive).toBe(BOARD_PARALLEL);
    expect(cyclesStarted).toBe(3);
    expect(cyclesCompleted).toEqual([false, true, true]);
  });

  it("publishes partial arrivals at waitMs and full arrivals on batch completion", async () => {
    vi.useFakeTimers();
    const partials: Array<Record<string, string>> = [];
    const batches: Array<Record<string, string>> = [];

    const poller = startBoardPoller<string>({
      initialStops: stops16("wait"),
      refreshStops: stops16("wait"),
      pollMs: 30_000,
      waitMs: 2_500,
      loadStop: (stop, signal) => new Promise<string>(resolve => {
        // Wave 1 (6 stops) finishes at 1500 ms; wave 2 at 3000 ms; wave 3 at 4500 ms.
        const t = setTimeout(() => resolve(`ok:${stop}`), 1_500);
        signal.addEventListener("abort", () => { clearTimeout(t); resolve(""); }, { once: true });
      }),
      onPartial: by => { partials.push(by); },
      onBatch: by => { batches.push(by); },
    });

    await vi.advanceTimersByTimeAsync(2_600);
    expect(partials).toHaveLength(1);
    expect(Object.keys(partials[0])).toHaveLength(6);
    expect(batches).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(2_500);
    poller.stop();

    expect(batches).toHaveLength(1);
    expect(Object.keys(batches[0])).toHaveLength(16);
  });

  it("stops workers when the tab becomes hidden mid-batch and resumes cleanly on wake", async () => {
    vi.useFakeTimers();
    let visible = true;
    let started = 0;
    const batches: Array<{ count: number; refresh: boolean }> = [];

    const poller = startBoardPoller<string>({
      initialStops: stops16("vis"),
      refreshStops: stops16("vis"),
      pollMs: 30_000,
      isVisible: () => visible,
      loadStop: (stop, signal) => new Promise<string>(resolve => {
        started++;
        const t = setTimeout(() => resolve(stop), 200);
        signal.addEventListener("abort", () => { clearTimeout(t); resolve(""); }, { once: true });
      }),
      onBatch: (by, refresh) => { batches.push({ count: Object.keys(by).length, refresh }); },
    });

    // Wave 1 (6 stops) starts immediately; tab hides at 50 ms before wave 1 settles.
    await vi.advanceTimersByTimeAsync(50);
    expect(started).toBe(6);
    visible = false;

    // Wave 1 finishes at 200 ms; workers must not start stops 7..16 while hidden.
    await vi.advanceTimersByTimeAsync(500);
    expect(started).toBe(6);
    expect(batches).toHaveLength(0);

    // Tab becomes visible again and wakes the poller.
    visible = true;
    poller.wake();
    await vi.advanceTimersByTimeAsync(700);
    poller.stop();

    expect(started).toBe(6 + 16);
    expect(batches).toEqual([{ count: 16, refresh: false }]);
  });

  it("handles empty stop lists immediately", async () => {
    const ac = new AbortController();
    const res = await fetchBoardBatch([], async s => s, { signal: ac.signal });
    expect(res).toEqual({ by: {}, completed: true });
  });
});
