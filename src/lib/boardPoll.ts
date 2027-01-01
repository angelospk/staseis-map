// Bounded, cancellable stop board polling for the trip planner.
// Caps in-flight stop fetches to BOARD_PARALLEL (matching NearbyPanel), stops starting new
// requests on abort or hidden tab, and schedules the next poll with setTimeout after the
// current cycle settles so slow polls never overlap.

export const BOARD_PARALLEL = 6;

export interface FetchBoardBatchOptions<T> {
  signal: AbortSignal;
  parallel?: number;
  isVisible?: () => boolean;
  onResult?: (stop: string, value: T) => void;
}

export async function fetchBoardBatch<T>(
  stops: readonly string[],
  loadStop: (stop: string, signal: AbortSignal) => Promise<T>,
  opts: FetchBoardBatchOptions<T>,
): Promise<{ by: Record<string, T>; completed: boolean }> {
  const by: Record<string, T> = {};
  const isVisible = opts.isVisible ?? (() => true);
  if (opts.signal.aborted || !isVisible()) return { by, completed: false };
  if (stops.length === 0) return { by, completed: true };
  const limit = Math.max(1, Math.min(opts.parallel ?? BOARD_PARALLEL, stops.length));
  let next = 0;
  const worker = async () => {
    while (next < stops.length && !opts.signal.aborted && isVisible()) {
      const stop = stops[next++];
      const value = await loadStop(stop, opts.signal);
      if (opts.signal.aborted) return;
      by[stop] = value;
      opts.onResult?.(stop, value);
    }
  };
  await Promise.all(Array.from({ length: limit }, worker));
  return { by, completed: !opts.signal.aborted && isVisible() && next >= stops.length };
}

export interface BoardPollerOptions<T> {
  initialStops: readonly string[];
  refreshStops: readonly string[];
  loadStop: (stop: string, signal: AbortSignal) => Promise<T>;
  pollMs: number;
  waitMs?: number;
  parallel?: number;
  isVisible?: () => boolean;
  onPartial?: (by: Record<string, T>) => void;
  onBatch: (by: Record<string, T>, refresh: boolean) => void;
}

export interface BoardPoller {
  wake: () => void;
  stop: () => void;
  readonly signal: AbortSignal;
}

export function startBoardPoller<T>(opts: BoardPollerOptions<T>): BoardPoller {
  const ac = new AbortController();
  const isVisible = opts.isVisible ?? (() => true);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cap: ReturnType<typeof setTimeout> | undefined;
  let busy = false;
  let initialDone = false;

  const schedule = () => {
    if (ac.signal.aborted) return;
    clearTimeout(timer);
    timer = setTimeout(() => { void run(); }, opts.pollMs);
  };

  const run = async () => {
    if (busy || ac.signal.aborted) return;
    clearTimeout(timer);
    timer = undefined;
    if (!isVisible()) {
      schedule();
      return;
    }
    busy = true;
    const refresh = initialDone;
    const stops = refresh ? opts.refreshStops : opts.initialStops;
    const partial: Record<string, T> = {};
    if (!refresh && opts.waitMs && opts.waitMs > 0 && opts.onPartial && stops.length > 0) {
      cap = setTimeout(() => {
        if (!ac.signal.aborted && isVisible()) opts.onPartial!({ ...partial });
      }, opts.waitMs);
    }
    try {
      const { by, completed } = await fetchBoardBatch(stops, opts.loadStop, {
        signal: ac.signal,
        parallel: opts.parallel,
        isVisible,
        onResult: (stop, value) => { partial[stop] = value; },
      });
      if (completed && !ac.signal.aborted) {
        initialDone = true;
        opts.onBatch(by, refresh);
      }
    } finally {
      clearTimeout(cap);
      cap = undefined;
      busy = false;
      schedule();
    }
  };

  const wake = () => {
    if (ac.signal.aborted || busy || !isVisible()) return;
    clearTimeout(timer);
    timer = undefined;
    void run();
  };

  const stop = () => {
    ac.abort();
    clearTimeout(timer);
    timer = undefined;
    clearTimeout(cap);
    cap = undefined;
  };

  void run();
  return { wake, stop, signal: ac.signal };
}
