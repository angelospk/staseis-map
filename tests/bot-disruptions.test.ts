import { describe, expect, it } from "vitest";
import type { ApnsPush } from "../bot/apns";
import { DisruptionPush, type DisruptionState } from "../bot/disruptions";

const id = "ac".repeat(32);
const start = 1_800_000_000;
const fiveMinutes = 300;
const sixHours = 21600;
const path = "/line-disruptions";
const apns = { token: "ab".repeat(32), env: "sandbox", lang: "el" };
const notice = { id: "oasa:1", published: start + 1, until: "2027-01-17", title: "Τροποποίηση της γραμμής 154", lines: ["oasa:154", "oasa:155"] };

function setup() {
  let now = start;
  let fetched = now;
  let notices: unknown[] = [notice];
  let state: DisruptionState = {};
  let refuseSave = false;
  const sent: ApnsPush[] = [];
  let reads = 0;
  let status = 200;
  const create = () => new DisruptionPush({
    now: () => now,
    get: async () => {
      reads++;
      return { status: 200, body: { line_disruptions: { fetched_at: fetched, notices } } };
    },
    save: (s) => { if (refuseSave) throw Error("disk"); state = structuredClone(s); },
    apns: async p => { sent.push(p); return { status }; },
  }, state);
  let service = create();
  return {
    add: (lines = ["oasa:154"]) => service.web({ method: "POST", path, body: { id, lines, apns } }).status,
    remove: () => service.web({ method: "DELETE", path: path + "/" + id, body: null }).status,
    tick: async (by = fiveMinutes) => { now += by; fetched = now; await service.tick(); },
    stale: async () => { now += 20 * 60; await service.tick(); },
    restart: () => { service = create(); },
    feed: (...value: unknown[]) => { notices = value; },
    failSave: (value: boolean) => { refuseSave = value; },
    result: (value: number) => { status = value; },
    sent,
    reads: () => reads,
  };
}

describe("favourite line disruption pushes", () => {
  it("starts only with opt-in, matches exact lines, and unsubscribes", async () => {
    const s = setup();
    await s.tick(0);
    expect(s.reads()).toBe(0);
    expect(s.add(["stasy:M2"])).toBe(400);
    expect(s.add(["oasa:153"])).toBe(201);
    await s.tick();
    expect(s.sent).toHaveLength(0);
    expect(s.add()).toBe(201);
    await s.tick();
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]).toMatchObject({ type: "alert", expires: 0, payload: { open: "disruption:oasa:154" } });
    expect(s.remove()).toBe(204);
    s.restart();
    await s.tick(sixHours);
    expect(s.sent).toHaveLength(1);
  });

  it("keeps notice deduplication and the cooldown across restarts and edits", async () => {
    const s = setup();
    expect(s.add(["oasa:154", "oasa:155"])).toBe(201);
    await s.tick();
    s.restart();
    expect(s.add()).toBe(201);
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
    expect(s.add()).toBe(201);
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
});
