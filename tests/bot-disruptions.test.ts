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
});
