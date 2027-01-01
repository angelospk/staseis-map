import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { rename, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Bot, type BotState, type PushSub } from "../bot/bot";
import { DisruptionPush, type DisruptionState } from "../bot/disruptions";
import { createJsonStore } from "../bot/persist";
import { Router, type RouterState } from "../bot/router";
import { encodeAlert } from "../src/lib/tglink";
import type { TripIndex } from "../src/lib/trip";

const dirs: string[] = [];
function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "staseis-persist-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("createJsonStore", () => {
  it("serializes concurrent saves to the same file in order, preserves the latest snapshot, and sets 0o600 mode", async () => {
    const dir = tempDir();
    const file = join(dir, "state.json");
    const order: string[] = [];
    let active = 0;
    let maxActive = 0;

    const store = createJsonStore({
      writeFile: async (path, data, options) => {
        active++;
        maxActive = Math.max(maxActive, active);
        order.push(`write:${JSON.parse(String(data)).v}`);
        await new Promise(r => setTimeout(r, 10));
        await writeFile(path, data, options);
      },
      rename: async (from, to) => {
        order.push(`rename:${from.toString().endsWith(".tmp")}`);
        await rename(from, to);
        active--;
      },
    });

    const save = store.saver(file);
    await Promise.all([save({ v: 1 }), save({ v: 2 }), save({ v: 3 })]);

    expect(maxActive).toBe(1);
    expect(order).toEqual([
      "write:1", "rename:true",
      "write:2", "rename:true",
      "write:3", "rename:true",
    ]);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ v: 3 });
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("snapshots JSON synchronously at save() call time even if state is mutated in-place afterward", async () => {
    const dir = tempDir();
    const file = join(dir, "snapshot.json");
    const written: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>(r => { releaseFirst = r; });

    const store = createJsonStore({
      writeFile: async (path, data, options) => {
        written.push(String(data));
        if (written.length === 1) await firstGate;
        await writeFile(path, data, options);
      },
      rename,
    });

    const save = store.saver(file);
    const state = { v: 1 };
    const p1 = save(state);
    state.v = 2;
    const p2 = save(state);
    state.v = 3;

    releaseFirst();
    await Promise.all([p1, p2]);
    expect(written).toEqual(['{"v":1}', '{"v":2}']);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ v: 2 });

    const circular: Record<string, unknown> = {};
    circular.self = circular;
    await expect(save(circular)).rejects.toThrow(TypeError);
    await expect(save({ v: 4 })).resolves.toBeUndefined();
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ v: 4 });
  });

  it("propagates write errors to callers, cleans up .tmp, and keeps subsequent saves working", async () => {
    const dir = tempDir();
    const file = join(dir, "state.json");
    let fail = true;
    const unlinked: string[] = [];

    const store = createJsonStore({
      writeFile: async (path, data, options) => {
        await writeFile(path, data, options);
      },
      rename: async (from, to) => {
        if (fail) {
          fail = false;
          throw new Error("ENOSPC");
        }
        await rename(from, to);
      },
      unlink: async (path) => {
        unlinked.push(String(path));
        await unlink(path);
      },
    });

    const save = store.saver(file);
    const p1 = save({ v: 1 });
    const p2 = save({ v: 2 });

    await expect(p1).rejects.toThrow("ENOSPC");
    await expect(p2).resolves.toBeUndefined();
    expect(unlinked).toEqual([`${file}.tmp`]);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ v: 2 });
  });

  it("drains all in-flight writes across multiple files including chained writes", async () => {
    const dir = tempDir();
    const f1 = join(dir, "a.json");
    const f2 = join(dir, "b.json");
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });

    const store = createJsonStore({
      writeFile: async (path, data, options) => {
        await gate;
        await writeFile(path, data, options);
      },
    });

    const s1 = store.saver(f1);
    const s2 = store.saver(f2);
    const p1 = s1({ ok: 1 });
    const p2 = s2({ ok: 2 });
    const draining = store.drain();
    const p3 = s1({ ok: 3 });

    release();
    await draining;
    await Promise.all([p1, p2, p3]);
    expect(JSON.parse(readFileSync(f1, "utf8"))).toEqual({ ok: 3 });
    expect(JSON.parse(readFileSync(f2, "utf8"))).toEqual({ ok: 2 });
  });

  it("flushes queued atomic renames before exiting on SIGTERM", async () => {
    const dir = tempDir();
    const file = join(dir, "shutdown.json");
    const script = `
      import { writeFile, rename } from "node:fs/promises";
      import { createJsonStore } from "./bot/persist.ts";
      const file = process.env.TARGET_FILE;
      const store = createJsonStore({
        writeFile: async (p, d, o) => {
          await new Promise(r => setTimeout(r, 40));
          await writeFile(p, d, o);
        },
        rename,
      });
      const save = store.saver(file);
      process.on("SIGTERM", async () => {
        await store.drain();
        process.exit(0);
      });
      void save({ step: 1 });
      void save({ step: 2 });
      void save({ step: 3 });
      console.log("READY");
      setInterval(() => {}, 1000);
    `;
    const child = spawn("bun", ["-e", script], {
      cwd: process.cwd(),
      env: { ...process.env, TARGET_FILE: file },
      stdio: ["ignore", "pipe", "pipe"],
    });

    await new Promise<void>((resolve, reject) => {
      let out = "";
      child.stdout.on("data", (chunk: Buffer) => {
        out += chunk.toString("utf8");
        if (out.includes("READY")) resolve();
      });
      child.on("error", reject);
      child.on("exit", (code) => {
        if (!out.includes("READY")) reject(new Error(`exited early: ${code}`));
      });
    });

    child.kill("SIGTERM");
    const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
      child.on("exit", (code, signal) => resolve({ code, signal }));
    });

    expect(exit).toEqual({ code: 0, signal: null });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ step: 3 });
  });
});

describe("concurrent async save serialization", () => {
  it("serializes DisruptionPush web() mutations across async saves without interleaving rollbacks", async () => {
    const start = 1_800_000_000;
    const key1 = "aa".repeat(32);
    const key2 = "bb".repeat(32);
    const apns1 = { token: "11".repeat(32), env: "sandbox", lang: "el" };
    const apns2 = { token: "22".repeat(32), env: "sandbox", lang: "el" };
    let persisted: DisruptionState = {};
    let saveCalls = 0;
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>(r => { releaseFirst = r; });

    const service = new DisruptionPush({
      now: () => start,
      get: async () => ({ status: 200, body: {} }),
      apns: async () => ({ status: 200 }),
      save: async (state) => {
        const call = ++saveCalls;
        if (call === 1) {
          await firstGate;
          throw new Error("ENOSPC");
        }
        persisted = structuredClone(state);
      },
    });

    const p1 = service.web({
      method: "POST",
      path: "/line-disruptions",
      authorization: "Bearer " + key1,
      body: { lines: ["oasa:154"], apns: apns1, revision: start * 1000 + 1 },
    });
    const p2 = service.web({
      method: "POST",
      path: "/line-disruptions",
      authorization: "Bearer " + key2,
      body: { lines: ["oasa:155"], apns: apns2, revision: start * 1000 + 2 },
    });

    releaseFirst();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.status).toBe(503);
    expect(r2.status).toBe(201);
    expect(Object.keys(persisted)).toHaveLength(1);
    expect(Object.values(persisted)[0]).toMatchObject({ lines: ["oasa:155"] });
  });

  it("serializes Bot web() mutations across async saves and preserves rollback isolation", async () => {
    const T0 = Date.UTC(2026, 9, 8, 7, 0, 0);
    const ix: TripIndex = {
      v: "2026-07-08",
      s: [["ΣΥΝΤΑΓΜΑ", 37.9755, 23.7348, "100"], ["ΚΗΦΙΣΙΑ", 38.07, 23.81, "103"]],
      l: { "022": { A: [0, 1] } },
    };
    const payload = encodeAlert(ix, 1, [{ line: "022", variants: [{ id: "A", i: 1 }] }])!;
    const sub1: PushSub = { endpoint: "https://fcm.googleapis.com/fcm/send/a", keys: { p256dh: "a".repeat(87), auth: "b".repeat(22) } };
    const sub2: PushSub = { endpoint: "https://fcm.googleapis.com/fcm/send/b", keys: { p256dh: "c".repeat(87), auth: "d".repeat(22) } };
    let persisted: BotState | undefined;
    let saveCalls = 0;
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>(r => { releaseFirst = r; });

    const bot = new Bot({
      urls: { trips: "https://t/trips.json", static: "https://t/s", api: "https://t/a" },
      now: () => T0,
      sleep: async () => {},
      tg: async () => ({ ok: true }),
      push: async () => 201,
      get: async (url) => {
        if (url === "https://t/trips.json") return { status: 200, body: ix };
        if (url === "https://t/s/lines.json") return { status: 200, body: { gtfs_version: ix.v, lines: [] } };
        return { status: 404, body: null };
      },
      save: async (state) => {
        const call = ++saveCalls;
        if (call === 1) {
          await firstGate;
          throw new Error("ENOSPC");
        }
        persisted = structuredClone(state);
      },
    });

    const p1 = bot.web({ method: "POST", path: "/alerts", body: { p: payload, sub: sub1 } });
    const p2 = bot.web({ method: "POST", path: "/alerts", body: { p: payload, sub: sub2 } });
    releaseFirst();
    const [r1, r2] = await Promise.all([p1, p2]);

    expect(r1.status).toBe(503);
    expect(r2.status).toBe(201);
    expect(persisted?.alerts).toHaveLength(1);
    expect(persisted?.alerts[0].push?.endpoint).toBe(sub2.endpoint);
  });

  it("serializes Telegram stop: callback through mutate() so a failed concurrent web DELETE cannot restore the cancelled alert", async () => {
    const T0 = Date.UTC(2026, 9, 8, 7, 0, 0);
    const sub1: PushSub = { endpoint: "https://fcm.googleapis.com/fcm/send/a", keys: { p256dh: "a".repeat(87), auth: "b".repeat(22) } };
    const spec = { n: 1, until: Math.floor(T0 / 1000) + 3600, lines: [{ line: "022", variants: [{ id: "A", i: 1, name: "ΚΗΦΙΣΙΑ" }] }] };
    const initial: BotState = {
      offset: 0,
      alerts: [
        { id: "tg1", chat: 42, ver: "2026-07-08", spec, label: "ΚΗΦΙΣΙΑ", watch: { until: spec.until, fired: [] } },
        { id: "web1", push: sub1, ver: "2026-07-08", spec, label: "ΚΗΦΙΣΙΑ", watch: { until: spec.until, fired: [] }, everyBus: false },
      ],
    };

    let persisted: BotState | undefined;
    let saveCalls = 0;
    let releaseFirst!: () => void;
    let firstStarted!: () => void;
    const firstGate = new Promise<void>(r => { releaseFirst = r; });
    const firstRunning = new Promise<void>(r => { firstStarted = r; });

    const bot = new Bot({
      urls: { trips: "https://t/trips.json", static: "https://t/s", api: "https://t/a" },
      now: () => T0,
      sleep: async () => {},
      tg: async () => ({ ok: true }),
      push: async () => 201,
      get: async () => ({ status: 404, body: null }),
      save: async (state) => {
        const call = ++saveCalls;
        if (call === 1) {
          firstStarted();
          await firstGate;
          throw new Error("ENOSPC");
        }
        persisted = structuredClone(state);
      },
    }, initial);

    const webDelete = bot.web({ method: "DELETE", path: "/alerts/web1", body: null });
    await firstRunning;

    const tgStop = bot.handle([{
      update_id: 1,
      callback_query: { id: "cb1", from: { id: 42 }, data: "stop:tg1" },
    }] as never);

    releaseFirst();
    const [delRes, stopOk] = await Promise.all([webDelete, tgStop]);

    expect(delRes.status).toBe(503);
    expect(stopOk).toBe(true);
    expect(bot.offset).toBe(2);
    expect(persisted?.alerts.map(a => a.id)).toEqual(["web1"]);
  });

  it("awaits async Router save before queuing replies and rolls back on rejection", async () => {
    const sent: { method: string; body: Record<string, unknown> }[] = [];
    const bot = new Bot({
      urls: { trips: "https://t/trips.json", static: "https://t/s", api: "https://t/a" },
      now: () => 0,
      sleep: async () => {},
      save: async () => {},
      tg: async (method, body) => { sent.push({ method, body }); return { ok: true }; },
      push: async () => 201,
      get: async () => ({ status: 404, body: null }),
    });
    let saved: RouterState | undefined;
    let shouldFail = true;
    const router = new Router({
      cities: [{ code: "ath", name: "Αθήνα", bot }],
      save: async (s) => {
        await new Promise(r => setTimeout(r, 10));
        if (shouldFail) throw new Error("ENOSPC");
        saved = structuredClone(s);
      },
    });

    await router.handle([{ update_id: 10, callback_query: { id: "q1", from: { id: 1 }, data: "city:ath" } }] as never);
    await bot.flush();
    expect(router.offset).toBe(0);
    expect(saved).toBeUndefined();
    expect(sent).toEqual([]);

    shouldFail = false;
    await router.handle([{ update_id: 10, callback_query: { id: "q1", from: { id: 1 }, data: "city:ath" } }] as never);
    await bot.flush();
    expect(router.offset).toBe(11);
    expect(saved?.offset).toBe(11);
    expect(sent.some(m => m.method === "answerCallbackQuery")).toBe(true);
  });
});
