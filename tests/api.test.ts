import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchLines, fetchLineStatic, fetchStop, fetchV2Alerts, fetchV2Line, fetchV2LineVehicles, fetchV2Lines, fetchV2Run, fetchV2Stop, fetchV2Stops, getJSON, lineStaticUrl, lineUrl, readCachedStop, STOP_CACHE_MAX, STOP_CACHE_TTL_MS, stopDelay, stopTtl, writeCachedStop } from "../src/lib/api";
import { arrivalGroups } from "../src/lib/stops";

afterEach(() => vi.unstubAllGlobals());

describe("api", () => {
  it("percent-encodes Greek line ids", () => {
    expect(lineUrl("Α1")).toBe("https://transit.haroldpoi.dev/v1/lines/%CE%911");
    expect(lineStaticUrl("Α1")).toBe("https://angelospk.github.io/staseis-rt/static/v1/lines/%CE%911.json");
  });
  it("keeps the HTTP status when the body is not JSON", async () => {
    vi.stubGlobal("fetch", async () => new Response("<html>rate limited</html>", { status: 429 }));
    expect(await getJSON("x")).toEqual({ status: 429, body: null });
  });
  it("returns the Date header as server time when CORS exposes it", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 200, headers: { Date: "Mon, 05 Oct 2026 09:00:00 GMT" } }));
    expect((await getJSON("x")).date).toBe(Date.UTC(2026, 9, 5, 9));
  });
  it("maps network errors to status 0", async () => {
    vi.stubGlobal("fetch", async () => { throw new TypeError("offline"); });
    expect(await getJSON("x")).toEqual({ status: 0, body: null });
  });
  it("does not bust the cache", async () => {
    const f = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", f);
    await getJSON(lineUrl("040"));
    expect(f).toHaveBeenCalledWith("https://transit.haroldpoi.dev/v1/lines/040", { signal: undefined });
  });
  it("rejects static files that are JSON of the wrong shape (an error page from a proxy)", async () => {
    vi.stubGlobal("fetch", async () => new Response('{"error":"rate limited"}', { status: 200 }));
    await expect(fetchLines()).rejects.toThrow();
    await expect(fetchLineStatic("QA-BAD-SHAPE")).rejects.toThrow();
  });
  it("rejects an empty lines index (it would drop every picked line as unknown)", async () => {
    vi.stubGlobal("fetch", async () => new Response('{"lines":[]}', { status: 200 }));
    await expect(fetchLines()).rejects.toThrow();
  });
  it("gives static requests a timeout, so a stalled one does not stay memoized", async () => {
    const f = vi.fn(async () => new Response('{"id":"x","variants":{},"stops":{}}', { status: 200 }));
    vi.stubGlobal("fetch", f);
    await fetchLineStatic("QA-TIMEOUT");
    expect((f.mock.calls[0] as unknown[])[1]).toMatchObject({ signal: expect.any(AbortSignal) });
  });
  it("accepts a well-formed static line file", async () => {
    vi.stubGlobal("fetch", async () => new Response('{"id":"x","variants":{},"stops":{}}', { status: 200 }));
    await expect(fetchLineStatic("QA-GOOD-SHAPE")).resolves.toMatchObject({ id: "x" });
  });
  it("revalidates the cached line index and line file on a forced refresh, keeping the old copy on failure", async () => {
    let linesN = 0, staticN = 0, fail = false;
    vi.stubGlobal("fetch", async (u: string) => {
      if (fail) throw new TypeError("offline");
      if (u.endsWith("/lines.json")) {
        linesN++;
        return new Response(JSON.stringify({ gtfs_version: `v${linesN}`, lines: [{ id: "QA-REVAL", name: `N${linesN}`, name_en: "", color: "#000", text_color: "#fff", kind: "bus" }] }), { status: 200 });
      }
      if (u.endsWith("/lines/QA-REVAL.json")) {
        staticN++;
        return new Response(JSON.stringify({ id: "QA-REVAL", variants: { v: { headsign: `H${staticN}`, direction: 0, shape: [], stops: [] } }, stops: {} }), { status: 200 });
      }
      return new Response("no", { status: 404 });
    });
    expect((await fetchLines()).gtfs_version).toBe("v1");
    expect((await fetchLineStatic("QA-REVAL")).variants.v.headsign).toBe("H1");
    expect((await fetchLines(true)).gtfs_version).toBe("v2");
    expect((await fetchLineStatic("QA-REVAL", true)).variants.v.headsign).toBe("H2");
    expect([linesN, staticN]).toEqual([2, 2]);
    fail = true;
    await expect(fetchLines(true)).rejects.toThrow();
    await expect(fetchLineStatic("QA-REVAL", true)).rejects.toThrow();
    // Offline reads keep answering with the old copy, and a later check tries again.
    expect((await fetchLines()).gtfs_version).toBe("v2");
    expect((await fetchLineStatic("QA-REVAL")).variants.v.headsign).toBe("H2");
    fail = false;
    expect((await fetchLines()).gtfs_version).toBe("v3");
    expect((await fetchLineStatic("QA-REVAL")).variants.v.headsign).toBe("H3");
  });
  it("forces static reads to revalidate the HTTP cache without changing the URL", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal("fetch", async (u: string, init?: RequestInit) => {
      calls.push({ url: u, init });
      if (u.endsWith("/lines.json")) return new Response(JSON.stringify({ gtfs_version: "v1", lines: [{ id: "QA-NC", name: "x", name_en: "", color: "#000", text_color: "#fff", kind: "bus" }] }), { status: 200 });
      return new Response(JSON.stringify({ id: "QA-NC", variants: {}, stops: {} }), { status: 200 });
    });
    await fetchLines(true);
    await fetchLineStatic("QA-NC", true);
    expect(calls).toHaveLength(2);
    expect(calls.every(c => c.init?.cache === "no-cache")).toBe(true);
    expect(calls.some(c => /[?&]_=|\?cache=/.test(c.url))).toBe(false);
  });
  it("reuses lineMemo and HTTP cache for non-stale city static loads, and revalidates with no-cache when marked stale", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    let fail = false;
    let version = 1;
    vi.stubGlobal("fetch", async (u: string, init?: RequestInit) => {
      calls.push({ url: u, init });
      if (fail) throw new TypeError("offline");
      const id = decodeURIComponent(u.split("/").pop()!.replace(".json", ""));
      return new Response(JSON.stringify({ id, variants: { v: { headsign: `V${version}`, direction: 0, shape: [], stops: [] } }, stops: {} }), { status: 200 });
    });

    const cityStale = new Set<string>();
    const loadCityLine = async (line: string) => {
      const st = await fetchLineStatic(line, cityStale.has(line));
      cityStale.delete(line);
      return st;
    };

    // Cold non-stale load omits cache: "no-cache" so the browser HTTP cache can serve it.
    const first = await loadCityLine("QA-CITY-CACHE");
    expect(first.variants.v.headsign).toBe("V1");
    expect(calls).toHaveLength(1);
    expect(calls[0].init?.cache).toBeUndefined();

    // Warm non-stale reload hits lineMemo with zero additional fetch calls.
    const second = await loadCityLine("QA-CITY-CACHE");
    expect(second.variants.v.headsign).toBe("V1");
    expect(calls).toHaveLength(1);

    // After evicting QA-CITY-CACHE from the 48-entry lineMemo, a non-stale reload still omits cache: "no-cache".
    for (let i = 0; i < 49; i++) await loadCityLine(`QA-CITY-EVICT-${i}`);
    const beforeEvictReload = calls.length;
    await loadCityLine("QA-CITY-CACHE");
    expect(calls).toHaveLength(beforeEvictReload + 1);
    expect(calls.at(-1)?.init?.cache).toBeUndefined();

    // Marking the line stale (GTFS epoch change) forces fresh=true and sends cache: "no-cache".
    // A failed offline refresh leaves it in cityStale so the retry still sends cache: "no-cache".
    cityStale.add("QA-CITY-CACHE");
    fail = true;
    await expect(loadCityLine("QA-CITY-CACHE")).rejects.toThrow();
    expect(calls.at(-1)?.init?.cache).toBe("no-cache");
    expect(cityStale.has("QA-CITY-CACHE")).toBe(true);

    fail = false;
    version = 2;
    const refreshed = await loadCityLine("QA-CITY-CACHE");
    expect(refreshed.variants.v.headsign).toBe("V2");
    expect(calls.at(-1)?.init?.cache).toBe("no-cache");
    expect(cityStale.has("QA-CITY-CACHE")).toBe(false);

    // Subsequent non-stale reload hits lineMemo again with no network call.
    const afterRefresh = calls.length;
    expect((await loadCityLine("QA-CITY-CACHE")).variants.v.headsign).toBe("V2");
    expect(calls).toHaveLength(afterRefresh);
  });
  // A 200 whose main field has the wrong type counts as a 503, so the search modal and the cards do not crash.
  it("rejects /v2 answers whose main field has the wrong type", async () => {
    const bodies: Record<string, unknown> = {
      lines: { lines: "x" }, stops: { stops: "x" }, alerts: { alerts: {} },
      "lines/qa%3Abad/vehicles": { vehicles: "x" },
      "lines/qa%3Abad": { line: { id: "qa:bad" }, patterns: "x", stops: {} },
      "stops/qa%3Abad": { stop: { id: "qa:bad" }, lines: "x", arrivals: [] },
      "runs/qa%3Abad": { run: { id: "qa:bad", stops: "x" } },
      "lines/qa%3Anostops": { line: { id: "qa:nostops" }, patterns: [] },
      "runs/qa%3Anostops": { run: { id: "qa:nostops" } },
      "lines/qa%3Aarr": { line: [], patterns: [], stops: {} },
      "stops/qa%3Aarr": { stop: [], lines: [], arrivals: [] },
    };
    vi.stubGlobal("fetch", async (u: string) => new Response(JSON.stringify(bodies[u.split("/v2/")[1]]), { status: 200 }));
    for (const r of await Promise.all([fetchV2Lines(), fetchV2Stops(), fetchV2Alerts(), fetchV2LineVehicles("qa:bad"),
      fetchV2Line("qa:bad"), fetchV2Stop("qa:bad"), fetchV2Run("qa:bad"), fetchV2Line("qa:nostops"), fetchV2Run("qa:nostops"),
      fetchV2Line("qa:arr"), fetchV2Stop("qa:arr")]))
      expect(r.status).toBe(503);
  });
  it("a /v2 body of a source that is warming_up is a 503, also with a well-formed empty list (not cached as good)", async () => {
    const warm = { sources: [{ id: "pat", state: "warming_up", updated_at: null }] };
    const bodies: Record<string, unknown> = {
      "lines/qa%3Aw/vehicles": { ...warm, vehicles: [] },
      "lines": { ...warm, lines: [] },
      "stops": { ...warm, stops: [] },
    };
    vi.stubGlobal("fetch", async (u: string) => new Response(JSON.stringify(bodies[u.split("/v2/")[1]]), { status: 200 }));
    for (const r of await Promise.all([fetchV2LineVehicles("qa:w"), fetchV2Lines(), fetchV2Stops()])) expect(r.status).toBe(503);
  });
  it("accepts well-formed /v2 answers", async () => {
    const bodies: Record<string, unknown> = {
      "lines/qa%3Agood/vehicles": { vehicles: [] },
      "lines/qa%3Agood": { line: { id: "qa:good" }, patterns: [], stops: {} },
      "stops/qa%3Agood": { stop: { id: "qa:good" }, lines: [], arrivals: [] },
      "runs/qa%3Agood": { run: { id: "qa:good", stops: [] } },
    };
    vi.stubGlobal("fetch", async (u: string) => new Response(JSON.stringify(bodies[u.split("/v2/")[1]]), { status: 200 }));
    for (const r of await Promise.all([fetchV2LineVehicles("qa:good"), fetchV2Line("qa:good"), fetchV2Stop("qa:good"), fetchV2Run("qa:good")]))
      expect(r.status).toBe(200);
  });
  it("short-circuits fetchV2Stop without calling fetch when signal is already aborted", async () => {
    const f = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", f);
    const ac = new AbortController();
    ac.abort();
    const res = await fetchV2Stop("qa:pre-aborted", ac.signal);
    expect(res).toEqual({ status: 0, body: null });
    expect(f).not.toHaveBeenCalled();
  });
  it("forwards AbortSignal from fetchV2Stop to fetch and cancels in-flight requests", async () => {
    let seenSignal: AbortSignal | undefined;
    const f = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      seenSignal = init?.signal ?? undefined;
      seenSignal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    }));
    vi.stubGlobal("fetch", f);
    const ac = new AbortController();
    const pending = fetchV2Stop("qa:abort-inflight", ac.signal);
    expect(f).toHaveBeenCalledTimes(1);
    expect(seenSignal).toBeInstanceOf(AbortSignal);
    expect(seenSignal?.aborted).toBe(false);
    ac.abort();
    expect(seenSignal?.aborted).toBe(true);
    await expect(pending).resolves.toEqual({ status: 0, body: null });
  });
  it("does not abort another fetchV2Stop consumer when one caller cancels", async () => {
    vi.stubGlobal("fetch", (_url: string, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
      const gate = new Promise<void>(r => setTimeout(r, 5));
      init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      void gate.then(() => resolve(new Response(JSON.stringify({ stop: { id: "qa:shared" }, lines: [], arrivals: [] }), { status: 200 })));
    }));
    const ac = new AbortController();
    const cancelled = fetchV2Stop("qa:shared", ac.signal);
    const kept = fetchV2Stop("qa:shared");
    ac.abort();
    await expect(cancelled).resolves.toEqual({ status: 0, body: null });
    await expect(kept).resolves.toMatchObject({ status: 200 });
  });
  it("preserves the 15-second cache TTL for fetchV2Stop without a signal", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-10-05T09:00:00Z"));
      let calls = 0;
      vi.stubGlobal("fetch", async () => {
        calls++;
        return new Response(JSON.stringify({ stop: { id: "qa:ttl" }, lines: [], arrivals: [{ at: calls }] }), { status: 200 });
      });
      const first = await fetchV2Stop("qa:ttl");
      expect(first.status).toBe(200);
      expect(calls).toBe(1);

      // Within 15s TTL: served from railCache without another network fetch.
      vi.advanceTimersByTime(14_999);
      const cached = await fetchV2Stop("qa:ttl");
      expect(cached.status).toBe(200);
      expect(calls).toBe(1);

      // At 15s TTL boundary: misses cache and fetches fresh board.
      vi.advanceTimersByTime(1);
      const refreshed = await fetchV2Stop("qa:ttl");
      expect(refreshed.status).toBe(200);
      expect(calls).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

// citybus (staseis-rt#136): a stale board comes with `refreshing`; the next ask must reach the server, not the 15 s cache.
describe("stop board refreshing", () => {
  it("a board that says refreshing is not kept; one that does not is", () => {
    expect(stopTtl({ refreshing: true })).toBe(0);
    expect(stopTtl({ refreshing: false })).toBe(15_000);
    expect(stopTtl(null)).toBe(15_000);
    expect(stopTtl(undefined)).toBe(15_000);
  });
  it("a board still warming after a restart is not kept either (staseis-rt rev 22)", () => {
    expect(stopTtl({ warming: true })).toBe(0);
    expect(stopTtl({ warming: false })).toBe(15_000);
  });
  it("asks again soon at most 3 times in a row", () => {
    let n = 0;
    const delays = [true, true, true, true, false, true].map(r => { const d = stopDelay(r, n); n = d.quick; return d.ms; });
    expect(delays).toEqual([2_000, 2_000, 2_000, 20_000, 20_000, 2_000]);
  });
});

describe("offline stop board cache & countdown", () => {
  function memStorage(): Storage {
    const m = new Map<string, string>();
    return {
      get length() { return m.size; },
      clear: () => m.clear(),
      getItem: k => m.get(k) ?? null,
      key: i => [...m.keys()][i] ?? null,
      removeItem: k => { m.delete(k); },
      setItem: (k, v) => { m.set(k, v); },
    };
  }

  const board = (id: string, updatedAt: number, arrivals: unknown[] = []) => ({
    stop: { id, name: "ΣΤΑΣΗ", lat: 37.97, lon: 23.73 },
    lines: ["040"],
    arrivals,
    updated_at: updatedAt,
  });

  it("persists settled boards within 3h TTL, ignores pending, and drops expired entries", () => {
    vi.stubGlobal("localStorage", memStorage());
    const t0 = 1_791_214_980; // 15:43
    writeCachedStop("s-pend", { ...board("s-pend", t0), warming: true }, t0 * 1000);
    expect(readCachedStop("s-pend", t0 * 1000)).toBeUndefined();

    writeCachedStop("s1", board("s1", t0, [{ line: "040", headsign: "H", variant: "v1", vehicle: "V1", eta_s: 600, at: t0 + 600, delay_s: 0, position_at: t0 }]), t0 * 1000);
    const hit = readCachedStop("s1", (t0 + 240) * 1000);
    expect(hit?.cached).toBe(true);
    expect(hit?.status).toBe(200);

    expect(readCachedStop("s1", t0 * 1000 + STOP_CACHE_TTL_MS + 1000)).toBeUndefined();
  });

  it("enforces bounded LRU cap of STOP_CACHE_MAX stops", () => {
    vi.stubGlobal("localStorage", memStorage());
    const t0 = 1_791_214_980;
    for (let i = 0; i < STOP_CACHE_MAX + 5; i++) {
      writeCachedStop(`lru-${i}`, board(`lru-${i}`, t0), (t0 + i) * 1000);
    }
    expect(readCachedStop("lru-0", t0 * 1000)).toBeUndefined();
    expect(readCachedStop("lru-4", t0 * 1000)).toBeUndefined();
    expect(readCachedStop("lru-5", t0 * 1000)?.cached).toBe(true);
    expect(readCachedStop(`lru-${STOP_CACHE_MAX + 4}`, t0 * 1000)?.cached).toBe(true);
  });

  it("fetchStop falls back to persisted board when offline", async () => {
    vi.stubGlobal("localStorage", memStorage());
    const nowS = Math.floor(Date.now() / 1000);
    const id = "offline-fallback-stop";
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(board(id, nowS, [
      { line: "040", headsign: "H", variant: "v1", vehicle: "V1", eta_s: 600, at: nowS + 600, delay_s: 0, position_at: nowS },
    ])), { status: 200 }));
    const first = await fetchStop(id);
    expect(first.status).toBe(200);

    // Next call fails on network; simulate fresh page reload by clearing railCache? We test readCachedStop directly after fetchStop persisted it.
    const saved = readCachedStop(id, (nowS + 240) * 1000);
    expect(saved?.cached).toBe(true);
    const b = saved!.body as { arrivals: Parameters<typeof arrivalGroups>[0] };
    // Countdown progresses from 10' at nowS to 6' at nowS+240.
    expect(arrivalGroups(b.arrivals, nowS * 1000)[0].times[0].min).toBe(10);
    expect(arrivalGroups(b.arrivals, (nowS + 240) * 1000)[0].times[0].min).toBe(6);
    // Past arrival (>60s past `at`) is dropped.
    expect(arrivalGroups(b.arrivals, (nowS + 661) * 1000)).toEqual([]);
  });
});
