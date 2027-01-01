import { describe, expect, it } from "vitest";
import type { ApnsPush } from "../bot/apns";
import { DisruptionPush, validDisruptionState, type DisruptionState } from "../bot/disruptions";

const id = "ac".repeat(32);
const start = 1_800_000_000;
const fiveMinutes = 300;
const sixHours = 21600;
const path = "/line-disruptions";
const apns = { token: "ab".repeat(32), env: "sandbox", lang: "el" };
const notice = { id: "oasa:1", url: "https://www.oasa.gr/blog/notice/", published: start + 1, until: "2027-01-17", title: "Τροποποίηση της γραμμής 154", lines: ["oasa:154", "oasa:155"] };

function setup(onSend?: () => void | Promise<void>) {
  let now = start;
  let revision = start * 1000;
  let fetched = now;
  let notices: unknown[] = [notice];
  let serviceNotices: unknown[] = [];
  let state: DisruptionState = {};
  let refuseSave = false;
  const sent: ApnsPush[] = [];
  let reads = 0;
  let status = 200;
  const create = () => new DisruptionPush({
    now: () => now,
    get: async () => {
      reads++;
      return { status: 200, body: { line_disruptions: { fetched_at: fetched, notices }, service_notices: serviceNotices } };
    },
    save: (s) => { if (refuseSave) throw Error("disk"); state = structuredClone(s); },
    apns: async p => { sent.push(p); await onSend?.(); return { status }; },
  }, state);
  let service = create();
  return {
    add: async (lines = ["oasa:154"], key = id, version = ++revision) =>
      (await service.web({ method: "POST", path, authorization: "Bearer " + key, body: { lines, apns, revision: version } })).status,
    remove: async () => (await service.web({ method: "DELETE", path, authorization: "Bearer " + id, body: null })).status,
    tick: async (by = fiveMinutes) => { now += by; revision = Math.max(revision, now * 1000); fetched = now; await service.tick(); },
    stale: async () => { now += 20 * 60; await service.tick(); },
    restart: () => { service = create(); },
    feed: (...value: unknown[]) => { notices = value; },
    services: (...value: unknown[]) => { serviceNotices = value; },
    failSave: (value: boolean) => { refuseSave = value; },
    result: (value: number) => { status = value; },
    sent,
    reads: () => reads,
    current: () => Object.values(state)[0],
    advance: (seconds: number) => { now += seconds; },
  };
}

describe("favourite line disruption pushes", () => {
  it("keeps a successful deletion final even before the first POST and after restart", async () => {
    const s = setup();
    s.failSave(true);
    expect(await s.remove()).toBe(503);
    s.failSave(false);
    expect(await s.remove()).toBe(204);
    s.restart();
    expect(await s.add()).toBe(410);
    await s.tick(1800);
    expect(await s.add(undefined, id, start * 1000)).toBe(408);
    expect(s.reads()).toBe(0);
    expect(s.sent).toHaveLength(0);
    expect(await s.add(undefined, "db".repeat(32))).toBe(201);
  });

  it("refuses a second owner and out-of-order edits", async () => {
    const s = setup();
    expect(await s.add()).toBe(201);
    expect(await s.add(["oasa:155"], "bc".repeat(32))).toBe(409);
    expect(await s.add(["oasa:155"], id, start * 1000)).toBe(409);
    expect(await s.remove()).toBe(204);
    s.restart();
    await s.tick();
    expect(s.reads()).toBe(0);
  });

  it("retries explicit transient failures after restart but never an ambiguous result", async () => {
    for (const status of [503, 429, 0]) {
      const s = setup();
      await s.add();
      s.result(status);
      await s.tick();
      s.restart();
      s.result(200);
      await s.tick();
      await s.tick(sixHours);
      expect(s.sent).toHaveLength(status === 0 ? 1 : 2);
    }
  });

  it("handles rejection after a same-device refresh and waits 15 minutes from a 5xx", async () => {
    for (const status of [503, 410]) {
      const s = setup(async () => {
        s.advance(1);
        expect(await s.add(["oasa:155"])).toBe(201);
      });
      await s.add();
      s.result(status);
      await s.tick();
      s.restart();
      if (status === 410) {
        expect(s.current()).toBeUndefined();
        continue;
      }
      expect(s.current()).toMatchObject({ lines: ["oasa:155"], revision: (start + fiveMinutes) * 1000 + 1 });
      s.result(200);
      await s.tick(15 * 60 - 1);
      expect(s.sent).toHaveLength(1);
      await s.tick();
      expect(s.sent).toHaveLength(2);
      expect(s.sent[1].payload).toMatchObject({ open: "disruption:oasa:155|" + notice.url });
    }
  });

  it("does not retry 5xx before 15 minutes after the response", async () => {
    const s = setup(() => s.advance(1));
    await s.add();
    s.result(503);
    await s.tick();
    await s.tick(15 * 60 - 1);
    expect(s.sent).toHaveLength(1);
    await s.tick();
    expect(s.sent).toHaveLength(2);
  });

  it("does not restore a subscription deleted during an APNs rejection", async () => {
    const s = setup(async () => { expect(await s.remove()).toBe(204); });
    await s.add();
    s.result(503);
    await s.tick();
    s.restart();
    await s.tick();
    expect(s.reads()).toBe(1);
    expect(s.sent).toHaveLength(1);
  });

  it("rejects a missing key and drops expired subscriptions without polling", async () => {
    const s = setup();
    expect(await s.add(undefined, "")).toBe(401);
    expect(await s.add()).toBe(201);
    await s.tick(30 * 86400);
    expect(s.reads()).toBe(0);
  });

  it("bounds retries and rejects an untrusted notice link", async () => {
    const s = setup();
    await s.add();
    s.feed({ ...notice, url: "https://www.oasa.gr.evil.example/blog/notice/" });
    await s.tick();
    expect(s.sent).toHaveLength(0);
    s.feed(notice);
    s.result(503);
    for (let i = 0; i < 10; i++) await s.tick();
    expect(s.sent).toHaveLength(3);
  });

  it("starts only with opt-in, matches exact lines, and unsubscribes", async () => {
    const s = setup();
    await s.tick(0);
    expect(s.reads()).toBe(0);
    expect(await s.add(["stasy:M2"])).toBe(400);
    expect(await s.add(["oasa:153"])).toBe(201);
    await s.tick();
    expect(s.sent).toHaveLength(0);
    expect(await s.add()).toBe(201);
    await s.tick();
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]).toMatchObject({ type: "alert", expires: 0, payload: { open: "disruption:oasa:154|" + notice.url } });
    expect(await s.remove()).toBe(204);
    s.restart();
    await s.tick(sixHours);
    expect(s.sent).toHaveLength(1);
  });

  it("keeps notice deduplication and the cooldown across restarts and edits", async () => {
    const s = setup();
    expect(await s.add(["oasa:154", "oasa:155"])).toBe(201);
    await s.tick();
    s.restart();
    expect(await s.add()).toBe(201);
    s.feed(notice, { ...notice, id: "oasa:2", published: start + fiveMinutes });
    await s.tick();
    expect(s.sent).toHaveLength(1);
    await s.tick(sixHours);
    expect(s.sent).toHaveLength(2);
    await s.tick(sixHours);
    expect(s.sent).toHaveLength(2);
  });

  it("suppresses stale and malformed data and does not send before persistence", async () => {
    const s = setup();
    expect(await s.add()).toBe(201);
    await s.stale();
    expect(s.sent).toHaveLength(0);
    s.feed({ ...notice, lines: ["154"] }, { ...notice, until: "2027-01-14" });
    await s.tick();
    expect(s.sent).toHaveLength(0);
    s.feed(notice);
    s.failSave(true);
    await s.tick();
    expect(s.sent).toHaveLength(0);
    s.failSave(false);
    s.result(410);
    await s.tick();
    expect(s.sent).toHaveLength(1);
    s.restart();
    await s.tick(sixHours);
    expect(s.reads()).toBe(4);
  });

  it("rejects malformed persisted subscription records and accepts valid ones", () => {
    const sub = { apns, lines: ["oasa:154"], revision: start * 1000, since: start, expires: start + 100, sent: [["oasa:1", start + 1]] };
    expect(validDisruptionState({})).toBe(true);
    expect(validDisruptionState({ [id]: { expires: start + 100 } })).toBe(true);
    expect(validDisruptionState({ [id]: sub })).toBe(true);
    expect(validDisruptionState({ [id]: { ...sub, lastSent: start } })).toBe(true);
    expect(validDisruptionState({ [id]: { ...sub, retry: { id: "oasa:1", attempts: 1, after: start + 60 } } })).toBe(true);
    for (const bad of [
      { [id]: null },
      { [id]: { expires: start + 100, extra: 1 } },
      { [id]: { ...sub, sent: null } },
      { [id]: { ...sub, sent: [["x", 1]] } },
      { [id]: { ...sub, apns: { ...apns, token: "x" } } },
      { [id]: { ...sub, apns: { ...apns, la: "cd".repeat(32) } } },
      { [id]: { ...sub, lines: [] } },
      { [id]: { ...sub, lines: ["154"] } },
      { [id]: { ...sub, revision: "x" } },
      { [id]: { ...sub, retry: { id: "oasa:1", attempts: -1, after: 0 } } },
      { [id]: [] },
    ]) expect(validDisruptionState(bad)).toBe(false);
  });

  it("delivers active OASA service_notices only during 09:00-cutoff, deduplicates multi-day, and isolates cooldown", async () => {
    const oasaUrl = "https://www.oasa.gr/blog/holiday-hours/";
    // 2027-01-15 00:00 Athens (UTC+2)
    const midnightAthens = Date.UTC(2027, 0, 14, 22, 0, 0) / 1000;
    const cutoffAthens = Date.UTC(2027, 0, 15, 21, 0, 0) / 1000; // 23:00 Athens
    const s = setup();
    const serviceNotice = {
      id: "oasa:15269:bus-2027-01-15",
      title: "Λειτουργία ΜΜΜ",
      url: oasaUrl,
      from: "2027-01-15",
      until: "2027-01-15",
      cutoff_at: cutoffAthens,
      modes: ["bus", "trolley"],
    };
    const at = async (unix: number, notices: unknown[], serviceNotices: unknown[], lang: "el" | "en" = "el") => {
      let now = unix;
      const sent: ApnsPush[] = [];
      let state: DisruptionState = {};
      const service = new DisruptionPush({
        now: () => now,
        get: async () => ({ status: 200, body: { line_disruptions: { fetched_at: now, notices }, service_notices: serviceNotices } }),
        save: (next) => { state = structuredClone(next); },
        apns: async (p) => { sent.push(p); return { status: 200 }; },
      }, state);
      const rev = now * 1000;
      expect((await service.web({
        method: "POST",
        path,
        authorization: "Bearer " + id,
        body: { lines: ["oasa:040"], apns: { ...apns, lang }, revision: rev },
      })).status).toBe(201);
      return {
        sent,
        state: () => state,
        tick: async (nextNow = now) => { now = nextNow; await service.tick(); },
      };
    };

    // 1. Midnight (00:00 Athens): suppressed.
    const night = await at(midnightAthens, [], [serviceNotice]);
    await night.tick();
    expect(night.sent).toHaveLength(0);

    // 2. 09:00 Athens (before cutoff): sent once with cutoff time in Greek.
    const morning = await at(midnightAthens + 9 * 3600, [], [serviceNotice], "el");
    await morning.tick();
    expect(morning.sent).toHaveLength(1);
    expect(morning.sent[0]).toMatchObject({
      type: "alert",
      expires: 0,
      payload: {
        aps: {
          alert: {
            title: "Εορταστικό ωράριο ΟΑΣΑ",
            body: "Λήξη δρομολογίων λεωφορείων & τρόλεϊ στις 23:00 · Λειτουργία ΜΜΜ",
          },
        },
        open: "disruption:oasa:040|" + oasaUrl,
      },
    });
    expect(validDisruptionState(morning.state())).toBe(true);
    // Older validators ignore unknown optional fields, while sent/retry remain strictly oasa:\d+.
    const stored = Object.values(morning.state())[0] as { sent: unknown[]; serviceSent?: [string, string][] };
    expect(stored.sent).toEqual([]);
    expect(stored.serviceSent).toEqual([[serviceNotice.id, serviceNotice.until]]);

    // 3. After cutoff (23:30 Athens): suppressed.
    const late = await at(cutoffAthens + 1800, [], [serviceNotice]);
    await late.tick();
    expect(late.sent).toHaveLength(0);

    // 4. Trolley-only notice: suppressed (needs both bus and trolley).
    const trolleyOnly = await at(midnightAthens + 10 * 3600, [], [{ ...serviceNotice, modes: ["trolley"] }]);
    await trolleyOnly.tick();
    expect(trolleyOnly.sent).toHaveLength(0);

    // 5. Multi-day notice (8 days): sent only once even after 72h.
    const multiDay = {
      ...serviceNotice,
      id: "oasa:multi-2027",
      until: "2027-01-22",
      cutoff_at: Date.UTC(2027, 0, 22, 21, 0, 0) / 1000,
    };
    const multi = await at(midnightAthens + 10 * 3600, [], [multiDay], "en");
    await multi.tick();
    expect(multi.sent).toHaveLength(1);
    expect(multi.sent[0].payload).toMatchObject({
      aps: { alert: { title: "OASA holiday hours", body: expect.stringContaining("Bus & trolley service ends at 23:00") } },
    });
    await multi.tick(midnightAthens + 10 * 3600 + 72 * 3600);
    expect(multi.sent).toHaveLength(1);

    // 6. Real disruption still delivers immediately after a service notice (separate cooldown).
    const bothTime = midnightAthens + 10 * 3600;
    const realDisruption = { ...notice, published: bothTime + 1, lines: ["oasa:040"] };
    const both = await at(bothTime, [realDisruption], [serviceNotice]);
    await both.tick(bothTime + 5);
    expect(both.sent).toHaveLength(2);
    expect(s.sent).toHaveLength(0);
  });

  it("delivers 500 matching subscribers at 50 ms RTT under 1.5 s with bounded concurrency <= 32", async () => {
    let now = start;
    let state: DisruptionState = {};
    let saves = 0;
    let inFlight = 0;
    let maxInFlight = 0;
    const sent: ApnsPush[] = [];
    const service = new DisruptionPush({
      now: () => now,
      get: async () => ({ status: 200, body: { line_disruptions: { fetched_at: now, notices: [notice] }, service_notices: [] } }),
      save: (next) => { saves++; state = structuredClone(next); },
      apns: async (p) => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        sent.push(p);
        await new Promise(r => setTimeout(r, 50));
        inFlight--;
        return { status: 200 };
      },
    }, state);

    for (let i = 0; i < 500; i++) {
      const hex = i.toString(16).padStart(64, "0");
      const tok = (i + 1).toString(16).padStart(64, "0");
      expect((await service.web({
        method: "POST",
        path,
        authorization: "Bearer " + hex,
        body: { lines: ["oasa:154"], apns: { token: tok, env: "sandbox", lang: "el" }, revision: now * 1000 + i },
      })).status).toBe(201);
    }

    saves = 0;
    now += fiveMinutes;
    const t0 = performance.now();
    await service.tick();
    const elapsedMs = performance.now() - t0;

    expect(sent).toHaveLength(500);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(32);
    expect(elapsedMs).toBeLessThan(1500);
    // One batched reservation save; zero post-send saves when all succeed.
    expect(saves).toBe(1);
  });

  it("does not let one 2,000 ms slow APNs stream block other subscribers in a 500-subscriber broadcast", async () => {
    let now = start;
    let state: DisruptionState = {};
    const slowToken = (1).toString(16).padStart(64, "0");
    let slowDoneAt = 0;
    let maxFastDoneAt = 0;
    let sentCount = 0;
    const service = new DisruptionPush({
      now: () => now,
      get: async () => ({ status: 200, body: { line_disruptions: { fetched_at: now, notices: [notice] }, service_notices: [] } }),
      save: (next) => { state = structuredClone(next); },
      apns: async (p) => {
        sentCount++;
        const isSlow = p.token === slowToken;
        await new Promise(r => setTimeout(r, isSlow ? 2000 : 50));
        const doneAt = performance.now();
        if (isSlow) slowDoneAt = doneAt;
        else maxFastDoneAt = Math.max(maxFastDoneAt, doneAt);
        return { status: 200 };
      },
    }, state);

    for (let i = 0; i < 500; i++) {
      const hex = i.toString(16).padStart(64, "0");
      const tok = (i + 1).toString(16).padStart(64, "0");
      expect((await service.web({
        method: "POST",
        path,
        authorization: "Bearer " + hex,
        body: { lines: ["oasa:154"], apns: { token: tok, env: "sandbox", lang: "el" }, revision: now * 1000 + i },
      })).status).toBe(201);
    }

    now += fiveMinutes;
    const t0 = performance.now();
    await service.tick();
    const elapsedMs = performance.now() - t0;

    expect(sentCount).toBe(500);
    expect(maxFastDoneAt).toBeLessThan(slowDoneAt);
    expect(elapsedMs).toBeLessThan(2500);
  });

  it("evicts 410 and BadDeviceToken in phase 1 before phase 2 and aborts on failed reservation save", async () => {
    const midnightAthens = Date.UTC(2027, 0, 14, 22, 0, 0) / 1000;
    let now = midnightAthens + 10 * 3600;
    const cutoffAthens = Date.UTC(2027, 0, 15, 21, 0, 0) / 1000;
    const serviceNotice = {
      id: "oasa:15269:bus-2027-01-15",
      title: "Λειτουργία ΜΜΜ",
      url: "https://www.oasa.gr/blog/holiday-hours/",
      from: "2027-01-15",
      until: "2027-01-15",
      cutoff_at: cutoffAthens,
      modes: ["bus", "trolley"],
    };
    const disruption = { ...notice, published: now + 1, lines: ["oasa:154"] };
    let state: DisruptionState = {};
    let failSave = false;
    const sent: ApnsPush[] = [];
    const tok410 = "11".repeat(32);
    const tokBad = "22".repeat(32);
    const tokOk = "33".repeat(32);
    const service = new DisruptionPush({
      now: () => now,
      get: async () => ({
        status: 200,
        body: { line_disruptions: { fetched_at: now, notices: [disruption] }, service_notices: [serviceNotice] },
      }),
      save: (next) => { if (failSave) throw new Error("disk"); state = structuredClone(next); },
      apns: async (p) => {
        sent.push(p);
        if (p.token === tok410) return { status: 410, reason: "Unregistered" };
        if (p.token === tokBad) return { status: 400, reason: "BadDeviceToken" };
        return { status: 200 };
      },
    }, state);

    for (const [idx, tok] of [[1, tok410], [2, tokBad], [3, tokOk]] as const) {
      expect((await service.web({
        method: "POST",
        path,
        authorization: "Bearer " + idx.toString(16).padStart(64, "a"),
        body: { lines: ["oasa:154"], apns: { token: tok, env: "sandbox", lang: "el" }, revision: now * 1000 + idx },
      })).status).toBe(201);
    }

    // Failed pre-send reservation save sends zero APNs pushes across both phases.
    failSave = true;
    now += 5;
    await service.tick();
    expect(sent).toHaveLength(0);

    // With persistence working, phase 1 evicts 410 and BadDeviceToken before phase 2 sends service notices.
    failSave = false;
    now += fiveMinutes;
    await service.tick();
    expect(sent).toHaveLength(4);
    expect(sent.filter(p => p.token === tok410)).toHaveLength(1);
    expect(sent.filter(p => p.token === tokBad)).toHaveLength(1);
    expect(sent.filter(p => p.token === tokOk)).toHaveLength(2);
    expect(Object.keys(state)).toHaveLength(1);
  });

  it("skips a queued APNs delivery when the subscriber is deleted before its send starts", async () => {
    let now = start;
    let state: DisruptionState = {};
    const sent: string[] = [];
    const tokA = "aa".repeat(32);
    const tokB = "bb".repeat(32);
    const keyA = "a".repeat(64);
    const keyB = "b".repeat(64);
    let releaseA!: () => void;
    const gateA = new Promise<void>(r => { releaseA = r; });
    const service = new DisruptionPush({
      now: () => now,
      concurrency: 1,
      get: async () => ({ status: 200, body: { line_disruptions: { fetched_at: now, notices: [notice] }, service_notices: [] } }),
      save: next => { state = structuredClone(next); },
      apns: async p => {
        sent.push(p.token);
        if (p.token === tokA) await gateA;
        return { status: 200 };
      },
    }, state);
    expect((await service.web({ method: "POST", path, authorization: "Bearer " + keyA, body: { lines: ["oasa:154"], apns: { token: tokA, env: "sandbox", lang: "el" }, revision: now * 1000 + 1 } })).status).toBe(201);
    expect((await service.web({ method: "POST", path, authorization: "Bearer " + keyB, body: { lines: ["oasa:154"], apns: { token: tokB, env: "sandbox", lang: "el" }, revision: now * 1000 + 2 } })).status).toBe(201);
    now += fiveMinutes;
    const tick = service.tick();
    // A is in flight (holding the single concurrency slot); B is queued.
    await new Promise(r => setTimeout(r, 10));
    expect(sent).toEqual([tokA]);
    expect((await service.web({ method: "DELETE", path, authorization: "Bearer " + keyB, body: null })).status).toBe(204);
    releaseA();
    await tick;
    expect(sent).toEqual([tokA]);
  });

  it("releases the reservation when a queued delivery is skipped because the device token rotated", async () => {
    let now = start;
    let state: DisruptionState = {};
    const sent: string[] = [];
    const tokA = "aa".repeat(32);
    const tokB = "bb".repeat(32);
    const tokB2 = "cc".repeat(32);
    const keyA = "a".repeat(64);
    const keyB = "b".repeat(64);
    let releaseA!: () => void;
    const gateA = new Promise<void>(r => { releaseA = r; });
    const service = new DisruptionPush({
      now: () => now,
      concurrency: 1,
      get: async () => ({ status: 200, body: { line_disruptions: { fetched_at: now, notices: [notice] }, service_notices: [] } }),
      save: next => { state = structuredClone(next); },
      apns: async p => {
        sent.push(p.token);
        if (p.token === tokA) await gateA;
        return { status: 200 };
      },
    }, state);
    expect((await service.web({ method: "POST", path, authorization: "Bearer " + keyA, body: { lines: ["oasa:154"], apns: { token: tokA, env: "sandbox", lang: "el" }, revision: now * 1000 + 1 } })).status).toBe(201);
    expect((await service.web({ method: "POST", path, authorization: "Bearer " + keyB, body: { lines: ["oasa:154"], apns: { token: tokB, env: "sandbox", lang: "el" }, revision: now * 1000 + 2 } })).status).toBe(201);
    now += fiveMinutes;
    const tick = service.tick();
    await new Promise(r => setTimeout(r, 10));
    expect(sent).toEqual([tokA]);
    expect((await service.web({ method: "POST", path, authorization: "Bearer " + keyB, body: { lines: ["oasa:154"], apns: { token: tokB2, env: "sandbox", lang: "el" }, revision: now * 1000 + 3 } })).status).toBe(201);
    releaseA();
    await tick;
    expect(sent).toEqual([tokA]);
    const rotated = Object.values(state).find(s => "apns" in s && s.apns.token === tokB2);
    expect(rotated && "apns" in rotated ? rotated.sent : undefined).toEqual([]);
    now += fiveMinutes;
    await service.tick();
    expect(sent).toEqual([tokA, tokB2]);
  });

  it("schedules 429/5xx backoff from response time while preserving concurrent POST edits and DELETE tombstones", async () => {
    let now = start;
    let state: DisruptionState = {};
    const sent: ApnsPush[] = [];
    const key429 = "a1".repeat(32);
    const key503 = "b2".repeat(32);
    const keyDel = "c3".repeat(32);
    const tok429 = "11".repeat(32);
    const tok503 = "22".repeat(32);
    const tokDel = "33".repeat(32);
    let mode: "fail" | "ok" = "fail";

    const service = new DisruptionPush({
      now: () => now,
      get: async () => ({ status: 200, body: { line_disruptions: { fetched_at: now, notices: [notice] }, service_notices: [] } }),
      save: (next) => { state = structuredClone(next); },
      apns: async (p) => {
        sent.push(p);
        if (mode === "ok") return { status: 200 };
        if (p.token === tok429) {
          await new Promise(r => setTimeout(r, 10));
          now += 2;
          expect((await service.web({
            method: "POST",
            path,
            authorization: "Bearer " + key429,
            body: { lines: ["oasa:155"], apns: { token: tok429, env: "sandbox", lang: "el" }, revision: now * 1000 + 1 },
          })).status).toBe(201);
          return { status: 429 };
        }
        if (p.token === tok503) {
          await new Promise(r => setTimeout(r, 25));
          now += 3;
          expect((await service.web({
            method: "POST",
            path,
            authorization: "Bearer " + key503,
            body: { lines: ["oasa:155"], apns: { token: tok503, env: "sandbox", lang: "el" }, revision: now * 1000 + 2 },
          })).status).toBe(201);
          return { status: 503 };
        }
        // keyDel is deleted while its APNs push is in flight and fails with 503.
        await new Promise(r => setTimeout(r, 15));
        expect((await service.web({
          method: "DELETE",
          path,
          authorization: "Bearer " + keyDel,
          body: null,
        })).status).toBe(204);
        return { status: 503 };
      },
    }, state);

    for (const [k, tok, i] of [[key429, tok429, 1], [key503, tok503, 2], [keyDel, tokDel, 3]] as const) {
      expect((await service.web({
        method: "POST",
        path,
        authorization: "Bearer " + k,
        body: { lines: ["oasa:154"], apns: { token: tok, env: "sandbox", lang: "el" }, revision: now * 1000 + i },
      })).status).toBe(201);
    }

    now += fiveMinutes; // start + 300
    await service.tick();
    expect(sent).toHaveLength(3);

    // keyDel must stay tombstoned (POST returns 410) and must not be restored by post-send outcome commit.
    expect((await service.web({
      method: "POST",
      path,
      authorization: "Bearer " + keyDel,
      body: { lines: ["oasa:154"], apns: { token: tokDel, env: "sandbox", lang: "el" }, revision: now * 1000 + 99 },
    })).status).toBe(410);

    // Both surviving subscribers must keep their concurrent line edits ("oasa:155").
    const activeSubs = Object.values(state).filter((s): s is Extract<DisruptionState[string], { apns: unknown }> => "apns" in s);
    expect(activeSubs).toHaveLength(2);
    const sub429 = activeSubs.find(s => s.apns.token === tok429)!;
    const sub503 = activeSubs.find(s => s.apns.token === tok503)!;
    expect(sub429.lines).toEqual(["oasa:155"]);
    expect(sub503.lines).toEqual(["oasa:155"]);
    // Backoff is anchored to each subscriber's captured response time (start + 302 for 429, start + 305 for 503).
    expect(sub429.retry).toEqual({ id: notice.id, attempts: 1, after: start + fiveMinutes + 2 + 5 * 60 });
    expect(sub503.retry).toEqual({ id: notice.id, attempts: 1, after: start + fiveMinutes + 5 + 15 * 60 });

    // After 5m from 429 response (but before 15m from 503 response), only sub429 retries with updated line oasa:155.
    mode = "ok";
    now = start + fiveMinutes + 2 + 5 * 60;
    await service.tick();
    expect(sent).toHaveLength(4);
    expect(sent[3].token).toBe(tok429);
    expect(sent[3].payload).toMatchObject({ open: "disruption:oasa:155|" + notice.url });

    // After 15m from 503 response, sub503 retries with updated line oasa:155.
    now = start + fiveMinutes + 5 + 15 * 60;
    await service.tick();
    expect(sent).toHaveLength(5);
    expect(sent[4].token).toBe(tok503);
    expect(sent[4].payload).toMatchObject({ open: "disruption:oasa:155|" + notice.url });
  });
});
