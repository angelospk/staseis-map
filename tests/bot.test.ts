import { describe, expect, it } from "vitest";
import { Bot, windowEnd, type BotDeps, type BotState, type Fetched, type PushSub } from "../bot/bot";
import { encodeAlert } from "../src/lib/tglink";
import { walkUrl } from "../src/lib/maps";
import type { TripIndex } from "../src/lib/trip";

const T0 = Date.UTC(2026, 9, 8, 7, 0, 0);   // 10:00 in Athens
const URLS = { trips: "https://t/trips.json", static: "https://s", api: "https://a" };
const stops = ["s0", "s1", "s2", "s3", "s4", "s5"];
const ix: TripIndex = { v: "2026-07-08", s: stops.map((id, k) => [`ΣΤΑΣΗ ${k}`, 38, 23.7]), l: { "622": { A: [0, 1, 2, 3, 4, 5] } } };
const lineStatic = { id: "622", variants: { A: { headsign: "", direction: 0, shape: [], stops } },
  stops: Object.fromEntries(stops.map((id, k) => [id, { name: `ΣΤΑΣΗ ${k}`, lat: 38 + k / 100, lon: 23.7 }])) };
const payload = encodeAlert(ix, 3, [{ line: "622", variants: [{ id: "A", i: 4 }] }])!;

type Opts = { saved?: BotState; trips?: TripIndex; staticVer?: string; gate?: Promise<void>; failSave?: () => boolean; agency?: string; apns?: BotDeps["apns"] };
function setup(opts: Opts = {}) {
  let now = T0;
  const sent: { method: string; body: Record<string, unknown> }[] = [];
  let saved: BotState | undefined = opts.saved;
  let tgReply: (m: string) => { ok: boolean; error_code?: number; parameters?: { retry_after?: number }; result?: unknown } =
    () => ({ ok: true, result: { message_id: 7 } });
  const live: { vehicles: object[] } = { vehicles: [] };
  const gets: string[] = [];
  const pushed: { sub: PushSub; data: Record<string, unknown> }[] = [];
  let pushReply = () => 201;
  const deps: BotDeps = {
    urls: URLS,
    ...(opts.agency && { agency: opts.agency }),
    ...(opts.apns && { apns: opts.apns }),
    now: () => now,
    sleep: async () => {},
    save: s => {
      if (opts.failSave?.()) throw new Error("ENOSPC");
      saved = JSON.parse(JSON.stringify(s));
    },
    tg: async (method, body) => { sent.push({ method, body }); return tgReply(method); },
    push: async (sub, data) => { pushed.push({ sub, data: JSON.parse(data) }); return pushReply(); },
    get: async (url): Promise<Fetched> => {
      gets.push(url);
      if (url === URLS.trips) { await opts.gate; return { status: 200, body: opts.trips ?? ix }; }
      if (url === `${URLS.static}/lines.json`) return { status: 200, body: { gtfs_version: opts.staticVer ?? ix.v, lines: [] } };
      if (url === `${URLS.static}/lines/622.json`) return { status: 200, body: lineStatic };
      if (url === `${URLS.api}/v1/lines/622`)
        return { status: 200, body: { line: "622", updated_at: now / 1000, next_update_at: now / 1000 + 30, vehicles: live.vehicles }, date: now };
      return { status: 404, body: null };
    },
  };
  const bot = new Bot(deps, saved);
  return {
    bot, sent, gets, live, pushed,
    failPush: (f: () => number) => void (pushReply = f),
    saved: () => saved,
    texts: () => sent.filter(s => s.method === "sendMessage").map(s => s.body.text as string),
    advance: (ms: number) => void (now += ms),
    failTg: (f: typeof tgReply) => void (tgReply = f),
  };
}

const msg = (text: string, chat = 1, type = "private") => ({ update_id: 1, message: { chat: { id: chat, type }, from: { id: chat }, text } });
const cb = (data: string, chat = 1) => ({ update_id: 2, callback_query: { id: "q", from: { id: chat }, data, message: { chat: { id: chat }, message_id: 7 } } });
const bus = (next: string, o: object = {}) => ({ id: "v1", lat: 0, lon: 0, bearing: null, position_at: T0 / 1000, route_code: "", variant: "A",
  trip_id: "t1", trip_label: null, delay_s: 180, next_stop_id: next, ...o });

describe("Bot /start", () => {
  it("starts an alert from a link and says what it watches", async () => {
    const t = setup();
    await t.bot.handle([msg(`/start ${payload}`)]);
    await t.bot.flush();
    expect(t.texts()[0]).toMatch(/622 στη στάση ΣΤΑΣΗ 4/);
    expect(t.texts()[0]).toMatch(/Έως 12:00\./);
    expect(JSON.stringify(t.sent[0].body.reply_markup)).toMatch(/Σταμάτα/);
    expect(t.saved()?.alerts).toHaveLength(1);
    expect(t.saved()?.offset).toBe(2);
  });

  it("refuses group chats, broken links and links from other stop data", async () => {
    const t = setup();
    await t.bot.handle([msg(`/start ${payload}`, -5, "group"), msg("/start zzz"), msg(`/start ${payload.replace(/^1.../, "1aaa")}`)]);
    await t.bot.flush();
    expect(t.texts()).toEqual([
      expect.stringMatching(/μόνο σε προσωπική/),
      expect.stringMatching(/δεν είναι σωστός/),
      expect.stringMatching(/παλιότερα δεδομένα/),
    ]);
    expect(t.gets.filter(u => u === URLS.trips)).toHaveLength(2);   // loaded, then refreshed once for the old link
    expect(t.saved()?.alerts ?? []).toEqual([]);
  });

  it("waits while the backend's data and the stop index differ", async () => {
    const t = setup({ staticVer: "2026-10-08" });
    await t.bot.handle([msg(`/start ${payload}`)]);
    await t.bot.flush();
    expect(t.texts()[0]).toMatch(/ενημερώνονται/);
  });

  it("keeps 5 alerts per chat, dropping the oldest", async () => {
    const t = setup();
    for (let k = 0; k < 6; k++) { await t.bot.handle([msg(`/start ${payload}`)]); t.advance(3000); }
    expect(t.saved()?.alerts).toHaveLength(5);
  });

  it("explains itself on /start alone and stops everything on /stop", async () => {
    const t = setup();
    await t.bot.handle([msg(`/start ${payload}`), msg("/start"), msg("/stop")]);
    await t.bot.flush();
    expect(t.texts()[1]).toMatch(/bus\.haroldpoi\.dev/);
    expect(t.texts()[2]).toMatch(/Σταμάτησαν/);
    expect(t.saved()?.alerts).toEqual([]);
  });
});

describe("Bot buttons", () => {
  it("stops one alert from its own chat only", async () => {
    const t = setup();
    await t.bot.handle([msg(`/start ${payload}`)]);
    const id = t.saved()!.alerts[0].id;
    await t.bot.handle([cb(`stop:${id}`, 99)]);
    expect(t.saved()?.alerts).toHaveLength(1);
    await t.bot.handle([cb(`stop:${id}`)]);
    expect(t.saved()?.alerts).toEqual([]);
    await t.bot.flush();
    expect(t.sent.some(s => s.method === "answerCallbackQuery")).toBe(true);
  });
});

describe("Bot crash safety", () => {
  it("saves the update offset only with what the updates changed", async () => {
    let open!: () => void;
    const gate = new Promise<void>(r => (open = r));
    const old = { offset: 5, alerts: [{ id: "x", chat: 2, ver: ix.v, label: "", watch: { until: 0, fired: [] },
      spec: { n: 3, until: T0 / 1000 - 1, lines: [{ line: "622", variants: [{ id: "A", i: 4 }] }] } }] };
    const t = setup({ saved: old, gate });
    const start = t.bot.handle([{ ...msg(`/start ${payload}`), update_id: 10 }]);
    await t.bot.tick();   // ends the old alert and saves, while /start waits for data
    expect(t.saved()?.offset).toBe(5);
    open();
    await start;
    expect(t.saved()?.offset).toBe(11);
    expect(t.saved()?.alerts).toHaveLength(1);
  });

  it("sends no alert it could not save", async () => {
    let fail = false;
    const t = setup({ failSave: () => fail });
    await t.bot.handle([msg(`/start ${payload}`)]);
    await t.bot.flush();
    fail = true;
    t.live.vehicles = [bus("s2")];
    await t.bot.tick();
    await t.bot.flush();
    expect(t.texts().filter(x => x.startsWith("🚌"))).toEqual([]);
  });

  it("queues no confirmation and keeps no alert when the save of the batch fails", async () => {
    const t = setup({ failSave: () => true });
    await t.bot.handle([msg(`/start ${payload}`)]);
    await t.bot.flush();
    expect(t.sent).toEqual([]);
    expect(t.bot.offset).toBe(0);
    t.live.vehicles = [bus("s2")];
    await t.bot.tick();   // no alert left to watch
    await t.bot.flush();
    expect(t.sent).toEqual([]);
    expect(t.saved()).toBeUndefined();
  });
});

describe("Bot alerts", () => {
  it("sends one message per trip when a bus comes within n stops, also after a restart", async () => {
    const t = setup();
    await t.bot.handle([msg(`/start ${payload}`)]);
    t.live.vehicles = [bus("s2")];   // 3 stops left
    await t.bot.tick();
    await t.bot.flush();
    expect(t.texts().at(-1)).toBe("🚌 Το 622 είναι 3 στάσεις πριν από ΣΤΑΣΗ 4 (καθυστέρηση 3′).");
    const keys = (t.sent.filter(s => s.method === "sendMessage").at(-1)!.body.reply_markup as { inline_keyboard: object[][] }).inline_keyboard;
    expect(keys[0]).toEqual([{ text: "🚶 Πώς πάω στη στάση", url: walkUrl([38.04, 23.7]) }]);
    expect(keys[1].map(k => (k as { callback_data: string }).callback_data)).toEqual([expect.stringMatching(/^stop:/), "all"]);
    t.advance(35_000);
    t.live.vehicles = [bus("s3", { position_at: T0 / 1000 + 35 })];
    await t.bot.tick();
    const again = setup({ saved: t.saved() });
    again.advance(70_000);
    again.live.vehicles = [bus("s4", { position_at: T0 / 1000 + 70 })];
    await again.bot.tick();
    await t.bot.flush();
    await again.bot.flush();
    expect(t.texts().filter(x => x.startsWith("🚌"))).toHaveLength(1);
    expect(again.texts()).toEqual([]);
  });

  it("asks a line no sooner than its next update, one request at a time", async () => {
    const t = setup();
    await t.bot.handle([msg(`/start ${payload}`)]);
    await Promise.all([t.bot.tick(), t.bot.tick()]);
    t.advance(10_000);
    await t.bot.tick();
    const live = () => t.gets.filter(u => u.endsWith("/v1/lines/622")).length;
    expect(live()).toBe(1);
    t.advance(23_000);   // 33 s: past next_update_at + 2 s
    await t.bot.tick();
    expect(live()).toBe(2);
  });

  it("drops a chat's alerts when the user blocked the bot", async () => {
    const t = setup();
    await t.bot.handle([msg(`/start ${payload}`)]);
    t.failTg(() => ({ ok: false, error_code: 403 }));
    await t.bot.flush();
    expect(t.saved()?.alerts).toEqual([]);
  });

  it("ends an alert after 2 hours with one message", async () => {
    const t = setup();
    await t.bot.handle([msg(`/start ${payload}`)]);
    t.advance(2 * 3600_000 + 1000);
    await t.bot.tick();
    await t.bot.tick();
    await t.bot.flush();
    expect(t.texts().filter(x => x.startsWith("⌛"))).toHaveLength(1);
    expect(t.saved()?.alerts).toEqual([]);
  });
});

describe("Bot web push", () => {
  const sub = (endpoint = "https://web.push.apple.com/QAbc-_1"): PushSub =>
    ({ endpoint, keys: { p256dh: "B" + "A".repeat(86), auth: "A".repeat(22) } });
  const post = (t: ReturnType<typeof setup>, body: unknown) => t.bot.web({ method: "POST", path: "/alerts", body });

  it("accepts suspended-index links via web push and Telegram, and rejects pre-closure links", async () => {
    const trips = { ...ix, v: ix.v + "-closed-400507" };
    const t = setup({ trips, staticVer: trips.v });
    const p = encodeAlert(trips, 3, [{ line: "622", variants: [{ id: "A", i: 4 }] }])!;
    expect((await post(t, { p: payload, sub: sub() })).status).toBe(409);
    expect((await post(t, { p, sub: sub() })).status).toBe(201);
    await t.bot.handle([msg(`/start ${p}`)]);
    await t.bot.flush();
    expect(t.saved()?.alerts).toHaveLength(2);
    expect(t.texts()[0]).toMatch(/622 στη στάση ΣΤΑΣΗ 4/);
  });

  it("starts an alert for a push subscription and pushes each hit, not to Telegram", async () => {
    const t = setup();
    const r = await post(t, { p: payload, sub: sub() });
    expect(r.status).toBe(201);
    const { id, until } = r.body as { id: string; until: number };
    expect(id).toMatch(/^[0-9a-f]{32}$/);   // the id is all it takes to stop the alert
    expect(until).toBe(T0 / 1000 + 7200);
    expect(t.saved()?.alerts[0]).toMatchObject({ id, push: sub() });
    t.live.vehicles = [bus("s2")];
    await t.bot.tick();
    await t.bot.flush();
    expect(t.sent).toEqual([]);
    expect(t.pushed).toEqual([{ sub: sub(), data: { title: "622 → ΣΤΑΣΗ 4", body: "🚌 Το 622 είναι 3 στάσεις πριν από ΣΤΑΣΗ 4 (καθυστέρηση 3′).", tag: id } }]);
  });

  it("keeps an iPhone one-off alert's own end up to 12 hours away", async () => {
    const token = "a1".repeat(32);
    const request = async (seconds: number) => {
      const t = setup({ apns: async () => ({ status: 200 }) });
      const r = await post(t, { p: payload, apns: { token, env: "sandbox" }, until: T0 / 1000 + seconds });
      expect(r.status).toBe(201);
      return (r.body as { until: number }).until - T0 / 1000;
    };
    expect(await request(10 * 3600)).toBe(10 * 3600);
    expect(await request(20 * 3600)).toBe(12 * 3600);
  });

  it("fires for the first bus only by default and ends the alert after its push", async () => {
    const t = setup();
    const r = await post(t, { p: payload, sub: sub() });
    expect(r.status).toBe(201);
    expect(t.saved()?.alerts[0].everyBus).toBe(false);
    t.live.vehicles = [bus("s4"), bus("s2", { id: "v2", trip_id: "t2" })];
    await t.bot.tick();
    await t.bot.flush();
    expect(t.pushed).toHaveLength(1);
    expect(t.pushed[0].data.body).toMatch(/Το 622 έρχεται/);   // nearest bus (1 stop left)
    expect(t.saved()?.alerts).toEqual([]);
    t.advance(35_000);
    t.live.vehicles = [bus("s2", { id: "v2", trip_id: "t2", position_at: T0 / 1000 + 35 })];
    await t.bot.tick();
    await t.bot.flush();
    expect(t.pushed).toHaveLength(1);
  });

  it("keeps old saved push alerts first-bus-only when they have no everyBus choice", async () => {
    const old = { offset: 0, alerts: [{ id: "x", push: sub(), ver: ix.v, label: "ΣΤΑΣΗ 4",
      spec: { n: 3, until: T0 / 1000 + 7200, lines: [{ line: "622", variants: [{ id: "A", i: 4, name: "ΣΤΑΣΗ 4" }] }] },
      watch: { until: 0, fired: [] } }] } satisfies BotState;
    const t = setup({ saved: old });
    t.live.vehicles = [bus("s4"), bus("s2", { id: "v2", trip_id: "t2" })];
    await t.bot.tick();
    await t.bot.flush();
    expect(t.pushed).toHaveLength(1);
    expect(t.pushed[0].data.body).toMatch(/Το 622 έρχεται/);
    expect(t.saved()?.alerts).toEqual([]);
  });

  it("fires for every bus when everyBus is true", async () => {
    const t = setup();
    expect((await post(t, { p: payload, sub: sub(), everyBus: true })).status).toBe(201);
    expect(t.saved()?.alerts[0].everyBus).toBe(true);
    t.live.vehicles = [bus("s2")];
    await t.bot.tick();
    await t.bot.flush();
    expect(t.pushed).toHaveLength(1);
    t.advance(35_000);
    t.live.vehicles = [bus("s2", { id: "v2", trip_id: "t2", position_at: T0 / 1000 + 35 })];
    await t.bot.tick();
    await t.bot.flush();
    expect(t.pushed).toHaveLength(2);
    expect(t.saved()?.alerts).toHaveLength(1);
  });

  it("refuses a non-boolean everyBus", async () => {
    const t = setup();
    for (const everyBus of ["yes", 1, null])
      expect((await post(t, { p: payload, sub: sub(), everyBus })).status).toBe(400);
  });

  it("refuses other push hosts, bad keys, bad links and links from other stop data", async () => {
    const t = setup();
    const bad = [
      { p: payload, sub: sub("https://evil.example/x") },
      { p: payload, sub: sub("http://fcm.googleapis.com/x") },
      { p: payload, sub: { ...sub(), keys: { p256dh: "short", auth: "A".repeat(22) } } },
      { p: "zzz", sub: sub() },
      null,
    ];
    for (const b of bad) expect((await post(t, b)).status).toBe(400);
    expect((await post(t, { p: payload.replace(/^1.../, "1aaa"), sub: sub() })).status).toBe(409);
    for (const host of ["fcm.googleapis.com", "updates.push.services.mozilla.com", "db5p.notify.windows.com"])
      { t.advance(3000); expect((await post(t, { p: payload, sub: sub(`https://${host}/x`) })).status).toBe(201); }
    expect(t.saved()?.alerts).toHaveLength(3);
  });

  it("keeps 5 alerts per subscription and stops one by its id", async () => {
    const t = setup();
    const ids: string[] = [];
    for (let k = 0; k < 6; k++) { ids.push(((await post(t, { p: payload, sub: sub() })).body as { id: string }).id); t.advance(3000); }
    expect(t.saved()?.alerts.map(a => a.id)).toEqual(ids.slice(1));
    expect((await t.bot.web({ method: "DELETE", path: `/alerts/${ids[3]}`, body: null })).status).toBe(204);
    expect((await t.bot.web({ method: "DELETE", path: "/alerts/nope", body: null })).status).toBe(204);
    expect(t.saved()?.alerts.map(a => a.id)).toEqual([ids[1], ids[2], ids[4], ids[5]]);
  });

  it("drops a subscription's alerts when the push service says it is gone", async () => {
    const t = setup();
    await post(t, { p: payload, sub: sub() });
    t.advance(3000);
    await post(t, { p: payload, sub: sub("https://fcm.googleapis.com/other") });
    t.failPush(() => 410);
    t.live.vehicles = [bus("s2")];
    await t.bot.tick();
    await t.bot.flush();
    expect(t.saved()?.alerts.map(a => a.push?.endpoint)).toEqual([]);   // both hit and both are gone
  });

  it("ends a push alert after 2 hours without a push", async () => {
    const t = setup();
    await post(t, { p: payload, sub: sub() });
    t.advance(2 * 3600_000 + 1000);
    await t.bot.tick();
    await t.bot.flush();
    expect(t.pushed).toEqual([]);
    expect(t.saved()?.alerts).toEqual([]);
  });

  it("sends nothing more for an alert stopped while its push waited in the queue", async () => {
    const t = setup();
    const { id } = (await post(t, { p: payload, sub: sub() })).body as { id: string };
    t.live.vehicles = [bus("s2")];
    await t.bot.tick();   // a hit is queued, not sent yet
    await t.bot.web({ method: "DELETE", path: `/alerts/${id}`, body: null });
    await t.bot.flush();
    expect(t.pushed).toEqual([]);
  });

  it("keeps the older alerts when a new one could not be saved", async () => {
    let fail = false;
    const t = setup({ failSave: () => fail });
    const ids: string[] = [];
    for (let k = 0; k < 5; k++) { ids.push(((await post(t, { p: payload, sub: sub() })).body as { id: string }).id); t.advance(3000); }
    fail = true;
    expect((await post(t, { p: payload, sub: sub() })).status).toBe(503);
    fail = false;
    t.live.vehicles = [bus("s2", { position_at: (T0 + 15_000) / 1000 })];
    await t.bot.tick();
    await t.bot.flush();
    expect(t.pushed.map(x => x.data.tag)).toEqual(ids);   // the oldest one too: it was not given up
  });

  it("says when a stop could not be saved, so the page tries again", async () => {
    let fail = false;
    const t = setup({ failSave: () => fail });
    const { id } = (await post(t, { p: payload, sub: sub() })).body as { id: string };
    fail = true;
    expect((await t.bot.web({ method: "DELETE", path: `/alerts/${id}`, body: null })).status).toBe(503);
    fail = false;
    expect((await t.bot.web({ method: "DELETE", path: `/alerts/${id}`, body: null })).status).toBe(204);
    expect(t.saved()?.alerts).toEqual([]);
  });

  it("answers 404 to other paths", async () => {
    expect((await setup().bot.web({ method: "GET", path: "/x", body: null })).status).toBe(404);
  });
});

// T0 is Thursday 10:00 in Athens. Weekdays 10:30-11:30:
const REP = { days: 31, start: 630, len: 60 };
const repPayload = encodeAlert(ix, 3, [{ line: "622", variants: [{ id: "A", i: 4 }] }], REP)!;

describe("Bot recurring alerts", () => {
  const polls = (t: ReturnType<typeof setup>) => t.gets.filter(u => u.endsWith("/v1/lines/622")).length;

  it("says when it will watch, and watches only then", async () => {
    const t = setup();
    await t.bot.handle([msg(`/start ${repPayload}`)]);
    await t.bot.flush();
    expect(t.texts()[0]).toMatch(/🔁/);
    expect(t.texts()[0]).toMatch(/καθημερινές 10:30–11:30/);
    await t.bot.tick();
    expect(polls(t)).toBe(0);                                  // 10:00: not yet
    t.advance(31 * 60_000);
    t.live.vehicles = [bus("s2", { position_at: (T0 + 31 * 60_000) / 1000 })];
    await t.bot.tick();
    await t.bot.flush();
    expect(t.texts().at(-1)).toMatch(/^🚌 Το 622 είναι 3 στάσεις πριν/);
  });

  it("does not end after 2 hours, and fires the same trip again on the next day", async () => {
    const t = setup();
    await t.bot.handle([msg(`/start ${repPayload}`)]);
    t.advance(31 * 60_000);
    t.live.vehicles = [bus("s2", { position_at: (T0 + 31 * 60_000) / 1000 })];
    await t.bot.tick();
    t.advance(3 * 3600_000);
    await t.bot.tick();
    expect(t.saved()?.alerts).toHaveLength(1);
    t.advance(21 * 3600_000);                                  // Friday 10:31
    t.live.vehicles = [bus("s2", { position_at: (T0 + 24 * 3600_000 + 31 * 60_000) / 1000 })];
    await t.bot.tick();
    await t.bot.flush();
    expect(t.texts().filter(x => x.startsWith("🚌"))).toHaveLength(2);
    expect(t.texts().some(x => x.startsWith("⌛"))).toBe(false);
  });

  it("stays quiet on days it does not cover", async () => {
    const t = setup();
    await t.bot.handle([msg(`/start ${repPayload}`)]);
    t.advance(2 * 24 * 3600_000 + 31 * 60_000);                // Saturday 10:31
    await t.bot.tick();
    expect(polls(t)).toBe(0);
  });

  it("keeps recurring alerts apart from the 5 one-off ones, and refuses a sixth recurring one", async () => {
    const t = setup();
    await t.bot.handle([msg(`/start ${repPayload}`)]);
    for (let k = 0; k < 6; k++) { t.advance(3000); await t.bot.handle([msg(`/start ${payload}`)]); }
    expect(t.saved()!.alerts.filter(a => a.rep)).toHaveLength(1);
    for (let k = 0; k < 5; k++) { t.advance(3000); await t.bot.handle([msg(`/start ${repPayload}`)]); }
    await t.bot.flush();
    expect(t.saved()!.alerts.filter(a => a.rep)).toHaveLength(5);
    expect(t.texts().at(-1)).toMatch(/\/list/);
  });

  it("lists a chat's alerts with a button to stop each", async () => {
    const t = setup();
    await t.bot.handle([msg(`/start ${repPayload}`)]);
    t.advance(3000);
    await t.bot.handle([msg(`/start ${payload}`)]);
    await t.bot.handle([msg("/list")]);
    await t.bot.flush();
    const last = t.sent.filter(s => s.method === "sendMessage").at(-1)!;
    expect(last.body.text).toMatch(/10:30–11:30/);
    const ids = t.saved()!.alerts.map(a => a.id);
    for (const id of ids) expect(JSON.stringify(last.body.reply_markup)).toContain(`stop:${id}`);
    const other = setup();
    await other.bot.handle([msg("/list")]);
    await other.bot.flush();
    expect(other.texts()[0]).toMatch(/Δεν έχεις/);
  });

  const sub = { endpoint: "https://fcm.googleapis.com/fcm/send/x", keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) } };
  const postRep = (t: ReturnType<typeof setup>, p = repPayload, s = sub) =>
    t.bot.web({ method: "POST", path: "/alerts", body: { p, sub: s } });

  it("takes recurring links for web push too", async () => {
    const t = setup();
    const r = await postRep(t);
    expect(r.status).toBe(201);
    expect(r.body).toEqual({ id: expect.stringMatching(/^[0-9a-f]{32}$/), until: null });
    expect(t.saved()?.alerts[0]).toMatchObject({ rep: REP, everyBus: false });
  });

  it("web push: fires only inside its Athens window, rests after the first bus, and fires again next day", async () => {
    const t = setup();
    expect((await postRep(t)).status).toBe(201);
    await t.bot.tick();
    expect(polls(t)).toBe(0);                                         // Thursday 10:00: before 10:30
    t.advance(31 * 60_000);                                           // 10:31
    t.live.vehicles = [bus("s4", { position_at: (T0 + 31 * 60_000) / 1000 })];
    await t.bot.tick();
    await t.bot.flush();
    expect(t.pushed).toHaveLength(1);
    expect(t.pushed[0].data.body).toMatch(/^🚌 /);
    t.advance(20 * 60_000);                                           // 10:51: same window
    t.live.vehicles = [bus("s4", { id: "v2", trip_id: "t2", position_at: (T0 + 51 * 60_000) / 1000 })];
    await t.bot.tick();
    await t.bot.flush();
    expect(t.pushed).toHaveLength(1);                                 // first bus only: rests till the next window
    expect(t.saved()?.alerts).toHaveLength(1);
    t.advance((23 * 60 + 4) * 60_000);                                // Friday 09:55: before the window
    const quiet = polls(t);
    t.live.vehicles = [bus("s4", { id: "v3", trip_id: "t3", position_at: (T0 + 24 * 3600_000 + 31 * 60_000) / 1000 })];
    await t.bot.tick();
    await t.bot.flush();
    expect(polls(t)).toBe(quiet);
    expect(t.pushed).toHaveLength(1);
    t.advance(36 * 60_000);                                           // Friday 10:31: a new window
    await t.bot.tick();
    await t.bot.flush();
    expect(t.pushed).toHaveLength(2);
  });

  it("web push: a window ending at midnight does not fire on the next day after it", async () => {
    const late = encodeAlert(ix, 3, [{ line: "622", variants: [{ id: "A", i: 4 }] }], { days: 127, start: 1380, len: 60 })!;
    const t = setup();
    expect((await postRep(t, late)).status).toBe(201);
    t.advance(13 * 3600_000 + 30 * 60_000);                           // 23:30
    t.live.vehicles = [bus("s4", { position_at: (T0 + 13 * 3600_000 + 30 * 60_000) / 1000 })];
    await t.bot.tick();
    await t.bot.flush();
    expect(t.pushed).toHaveLength(1);
    t.advance(31 * 60_000);                                           // Friday 00:01
    const before = polls(t);
    t.live.vehicles = [bus("s4", { id: "v2", trip_id: "t2", position_at: (T0 + 14 * 3600_000 + 60_000) / 1000 })];
    await t.bot.tick();
    await t.bot.flush();
    expect(t.pushed).toHaveLength(1);
    expect(polls(t)).toBe(before);
  });

  it("web push: cancels a recurring alert, and a new schedule replaces it", async () => {
    const t = setup();
    const { id } = (await postRep(t)).body as { id: string };
    expect((await t.bot.web({ method: "DELETE", path: `/alerts/${id}`, body: null })).status).toBe(204);
    expect(t.saved()?.alerts).toEqual([]);
    t.advance(31 * 60_000);
    t.live.vehicles = [bus("s4", { position_at: (T0 + 31 * 60_000) / 1000 })];
    await t.bot.tick();
    await t.bot.flush();
    expect(t.pushed).toEqual([]);
    const rep2 = encodeAlert(ix, 3, [{ line: "622", variants: [{ id: "A", i: 4 }] }], { days: 31, start: 690, len: 60 })!;   // 11:30-12:30
    expect((await postRep(t, rep2)).status).toBe(201);
    expect(t.saved()?.alerts).toHaveLength(1);
    t.advance(60 * 60_000);                                           // 11:31
    t.live.vehicles = [bus("s4", { position_at: (T0 + 91 * 60_000) / 1000 })];
    await t.bot.tick();
    await t.bot.flush();
    expect(t.pushed).toHaveLength(1);
  });


  it("checks the data again within minutes while the stop index and the backend disagree", async () => {
    const t = setup({ staticVer: "2026-10-20" });
    const loads = () => t.gets.filter(u => u === URLS.trips).length;
    await t.bot.tick();                                            // nothing to watch: no load
    const opts = setup();
    await opts.bot.handle([msg(`/start ${repPayload}`)]);
    const saved = opts.saved()!;
    const m = setup({ saved, staticVer: "2026-10-20" });
    await m.bot.tick();
    const first = m.gets.filter(u => u === URLS.trips).length;
    m.advance(11 * 60_000);
    await m.bot.tick();
    expect(m.gets.filter(u => u === URLS.trips).length).toBe(first + 1);
    expect(loads()).toBe(0);
  });

  it("carries over new stop data where its stops are still there, else ends with a message", async () => {
    const opts: Opts = {};
    const t = setup(opts);
    await t.bot.handle([msg(`/start ${repPayload}`)]);
    const moved: TripIndex = { ...ix, v: "2026-10-20", l: { "622": { A: [5, 0, 1, 2, 3, 4] } } };   // a new first stop
    opts.trips = moved; opts.staticVer = moved.v;
    t.advance(7 * 3600_000);
    await t.bot.tick();
    const a = t.saved()!.alerts[0];
    expect(a.ver).toBe("2026-10-20");
    expect(a.spec.lines[0].variants[0]).toMatchObject({ id: "A", i: 5, name: "ΣΤΑΣΗ 4" });
    const gone: TripIndex = { ...moved, v: "2026-10-27", l: { "622": { B: [0, 1, 2] } } };
    opts.trips = gone; opts.staticVer = gone.v;
    t.advance(7 * 3600_000);
    await t.bot.tick();
    await t.bot.flush();
    expect(t.saved()!.alerts).toEqual([]);
    expect(t.texts().at(-1)).toMatch(/άλλαξαν/);
  });
});

describe("Bot of another city", () => {
  it("names its own operator when new stop data ends a push alert", async () => {
    const opts: Opts = { agency: "ΟΣΕΘ" };
    const t = setup(opts);
    const sub = { endpoint: "https://fcm.googleapis.com/fcm/send/x", keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) } };
    expect((await t.bot.web({ method: "POST", path: "/alerts", body: { p: payload, sub } })).status).toBe(201);
    const next: TripIndex = { ...ix, v: "2026-10-27" };   // a link from newer data makes the bot reload
    opts.trips = next; opts.staticVer = next.v;
    t.advance(3000);
    const other = { ...sub, endpoint: "https://fcm.googleapis.com/fcm/send/y" };
    const p2 = encodeAlert(next, 3, [{ line: "622", variants: [{ id: "A", i: 4 }] }])!;
    expect((await t.bot.web({ method: "POST", path: "/alerts", body: { p: p2, sub: other } })).status).toBe(201);
    await t.bot.flush();
    expect(t.pushed.at(-1)?.data.body).toMatch(/Τα δρομολόγια του ΟΣΕΘ άλλαξαν/);
  });
});

describe("windowEnd", () => {
  it("gives one end for an hour that comes twice when the clocks go back (25 Oct 2026)", () => {
    const r = { days: 127, start: 180, len: 60 };                  // 03:00-04:00 every day
    const first = windowEnd(r, Date.UTC(2026, 9, 25, 0, 30));      // 03:30 summer time
    const again = windowEnd(r, Date.UTC(2026, 9, 25, 1, 30));      // 03:30 again, winter time
    expect(first).not.toBeNull();
    expect(again).toBe(first);
  });
  it("ends at the wall-clock end on the day the clocks go forward (29 Mar 2026)", () => {
    const r = { days: 127, start: 120, len: 180 };                 // 02:00-05:00; 03:00-04:00 does not exist
    expect(windowEnd(r, Date.UTC(2026, 2, 29, 0, 30))).toBe(Date.UTC(2026, 2, 29, 2, 0) / 1000);   // 05:00 summer = 02:00 UTC
  });
  it("ends at midnight for a window up to 24:00", () => {
    expect(windowEnd({ days: 127, start: 1380, len: 60 }, Date.UTC(2026, 9, 8, 20, 30))).toBe(Date.UTC(2026, 9, 8, 21, 0) / 1000);   // 23:30 → 00:00
  });
  it("uses Athens local time in summer and in winter", () => {
    const r = { days: 127, start: 600, len: 60 };                  // 10:00-11:00 Athens
    expect(windowEnd(r, Date.UTC(2026, 6, 15, 7, 30))).toBe(Date.UTC(2026, 6, 15, 8, 0) / 1000);   // 10:30 EEST → 11:00 local
    expect(windowEnd(r, Date.UTC(2026, 0, 15, 8, 30))).toBe(Date.UTC(2026, 0, 15, 9, 0) / 1000);   // 10:30 EET → 11:00 local
    expect(windowEnd(r, Date.UTC(2026, 0, 15, 7, 30))).toBeNull();  // 09:30 winter: before the window
  });
  it("is null outside the window or on another day", () => {
    expect(windowEnd({ days: 31, start: 630, len: 60 }, T0)).toBeNull();   // Thursday 10:00: before 10:30
    expect(windowEnd({ days: 96, start: 600, len: 60 }, T0)).toBeNull();   // weekends only
    expect(windowEnd({ days: 31, start: 600, len: 60 }, T0)).toBe(T0 / 1000 + 3600);
  });
});

describe("Bot transport queue isolation", () => {
  const mkSub = (k: number): PushSub => ({
    endpoint: `https://fcm.googleapis.com/fcm/send/ep-${k}`,
    keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) },
  });
  const apnsTarget = { token: "a1".repeat(32), env: "sandbox" as const, lang: "el" as const };
  const deferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>(r => { resolve = r; });
    return { promise, resolve };
  };

  it("does not let a slow Web Push block Telegram or APNs delivery", async () => {
    let now = T0;
    const pushGate = deferred();
    const pushStarted = deferred();
    const order: string[] = [];
    const live: { vehicles: object[] } = { vehicles: [] };
    const bot = new Bot({
      urls: URLS, now: () => now, sleep: async () => {}, save: () => {},
      tg: async (method) => { if (method === "sendMessage") order.push("tg"); return { ok: true, result: { message_id: 1 } }; },
      push: async () => { pushStarted.resolve(); await pushGate.promise; order.push("push"); return 201; },
      apns: async () => { order.push("apns"); return { status: 200 }; },
      get: async (url): Promise<Fetched> => {
        if (url === URLS.trips) return { status: 200, body: ix };
        if (url === `${URLS.static}/lines.json`) return { status: 200, body: { gtfs_version: ix.v, lines: [] } };
        if (url === `${URLS.static}/lines/622.json`) return { status: 200, body: lineStatic };
        if (url === `${URLS.api}/v1/lines/622`)
          return { status: 200, body: { line: "622", updated_at: now / 1000, next_update_at: now / 1000 + 30, vehicles: live.vehicles }, date: now };
        return { status: 404, body: null };
      },
    });
    await bot.handle([msg(`/start ${payload}`)]);
    await bot.flush();
    order.length = 0;
    expect((await bot.web({ method: "POST", path: "/alerts", body: { p: payload, sub: mkSub(1) } })).status).toBe(201);
    expect((await bot.web({ method: "POST", path: "/alerts", body: { p: payload, apns: apnsTarget } })).status).toBe(201);

    now += 35_000;
    live.vehicles = [bus("s2", { position_at: now / 1000 })];
    await bot.tick();

    let flushDone = false;
    const flushing = bot.flush().then(() => { flushDone = true; });
    await pushStarted.promise;
    // Wait a tick for Telegram and APNs lanes to complete while Web Push is still blocked.
    await new Promise(r => setTimeout(r, 10));
    expect(order).toContain("tg");
    expect(order).toContain("apns");
    expect(order).not.toContain("push");
    expect(flushDone).toBe(false);

    pushGate.resolve();
    await flushing;
    expect(flushDone).toBe(true);
    expect(order.at(-1)).toBe("push");
  });

  it("does not let a Telegram 429 retry_after wait block Web Push or APNs delivery", async () => {
    let now = T0;
    const retryGate = deferred();
    const retryStarted = deferred();
    let tgCalls = 0;
    const done: string[] = [];
    const live: { vehicles: object[] } = { vehicles: [] };
    const bot = new Bot({
      urls: URLS, now: () => now,
      sleep: async (ms) => {
        if (ms >= 1000) { retryStarted.resolve(); await retryGate.promise; }
      },
      save: () => {},
      tg: async (method) => {
        if (method === "sendMessage") {
          tgCalls++;
          if (tgCalls === 2) return { ok: false, error_code: 429, parameters: { retry_after: 5 } };
          if (tgCalls >= 3) done.push("tg");
        }
        return { ok: true, result: { message_id: 1 } };
      },
      push: async () => { done.push("push"); return 201; },
      apns: async () => { done.push("apns"); return { status: 200 }; },
      get: async (url): Promise<Fetched> => {
        if (url === URLS.trips) return { status: 200, body: ix };
        if (url === `${URLS.static}/lines.json`) return { status: 200, body: { gtfs_version: ix.v, lines: [] } };
        if (url === `${URLS.static}/lines/622.json`) return { status: 200, body: lineStatic };
        if (url === `${URLS.api}/v1/lines/622`)
          return { status: 200, body: { line: "622", updated_at: now / 1000, next_update_at: now / 1000 + 30, vehicles: live.vehicles }, date: now };
        return { status: 404, body: null };
      },
    });
    await bot.handle([msg(`/start ${payload}`)]);
    await bot.flush();
    expect((await bot.web({ method: "POST", path: "/alerts", body: { p: payload, sub: mkSub(1) } })).status).toBe(201);
    expect((await bot.web({ method: "POST", path: "/alerts", body: { p: payload, apns: apnsTarget } })).status).toBe(201);

    now += 35_000;
    live.vehicles = [bus("s2", { position_at: now / 1000 })];
    await bot.tick();

    let flushDone = false;
    const flushing = bot.flush().then(() => { flushDone = true; });
    await retryStarted.promise;
    await new Promise(r => setTimeout(r, 10));
    expect(done).toContain("push");
    expect(done).toContain("apns");
    expect(done).not.toContain("tg");
    expect(flushDone).toBe(false);

    retryGate.resolve();
    await flushing;
    expect(flushDone).toBe(true);
    expect(done).toContain("tg");
  });

  it("bounds Web Push concurrency to the pool limit and waits for items enqueued mid-drain", async () => {
    let now = T0;
    let inFlight = 0, maxInFlight = 0, pushCount = 0;
    const tgSent: string[] = [];
    const live: { vehicles: object[] } = { vehicles: [] };
    const bot = new Bot({
      urls: URLS, now: () => now, sleep: async () => {}, save: () => {},
      concurrency: 3,
      tg: async (method, body) => { tgSent.push(`${method}:${body.text}`); return { ok: true, result: { message_id: 1 } }; },
      push: async () => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        const n = ++pushCount;
        if (n === 1) bot.out("sendMessage", { chat_id: 42, text: "mid-drain" });
        await new Promise(r => setTimeout(r, 15));
        inFlight--;
        return 201;
      },
      get: async (url): Promise<Fetched> => {
        if (url === URLS.trips) return { status: 200, body: ix };
        if (url === `${URLS.static}/lines.json`) return { status: 200, body: { gtfs_version: ix.v, lines: [] } };
        if (url === `${URLS.static}/lines/622.json`) return { status: 200, body: lineStatic };
        if (url === `${URLS.api}/v1/lines/622`)
          return { status: 200, body: { line: "622", updated_at: now / 1000, next_update_at: now / 1000 + 30, vehicles: live.vehicles }, date: now };
        return { status: 404, body: null };
      },
    });
    for (let k = 0; k < 6; k++) {
      expect((await bot.web({ method: "POST", path: "/alerts", body: { p: payload, sub: mkSub(k) } })).status).toBe(201);
    }
    now += 35_000;
    live.vehicles = [bus("s2", { position_at: now / 1000 })];
    await bot.tick();
    await bot.flush();

    expect(pushCount).toBe(6);
    expect(maxInFlight).toBe(3);
    expect(tgSent).toEqual(["sendMessage:mid-drain"]);
  });
});
