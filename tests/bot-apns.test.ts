import { generateKeyPairSync, verify } from "node:crypto";
import { createServer, type Http2Session, type IncomingHttpHeaders, type ServerHttp2Stream } from "node:http2";
import type { AddressInfo } from "node:net";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { apnsClient, apnsFromEnv, apnsJwt, apnsRequest, JwtCache, type ApnsPush, type ApnsResult } from "../bot/apns";
import { cardState, endState, hitAlert, passedState, ruleHitAlert, shortStop } from "../bot/apnsCard";
import { Bot, type BotDeps, type BotState, type Fetched, type PushSub, type SavedAlert } from "../bot/bot";
import { loadAccents } from "../src/lib/nearby";
import * as predict from "../src/lib/predict";
import { encodeAlert, encodeLeave } from "../src/lib/tglink";
import type { TripIndex } from "../src/lib/trip";

beforeAll(() => loadAccents());   // as bot/main.ts does: stop names in title case with their accents

// A key made for the test only: never a real .p8.
const { privateKey: KEY, publicKey: PUB } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const part = (s: string) => JSON.parse(Buffer.from(s, "base64url").toString("utf8"));

describe("APNs provider token", () => {
  it("is an ES256 JWT with the key id and team id, signed by the key", () => {
    const jwt = apnsJwt(KEY, "ABC123DEFG", "TEAM456789", 1_800_000_000);
    const [h, c, sig] = jwt.split(".");
    expect(part(h)).toEqual({ alg: "ES256", kid: "ABC123DEFG" });
    expect(part(c)).toEqual({ iss: "TEAM456789", iat: 1_800_000_000 });
    expect(Buffer.from(sig, "base64url")).toHaveLength(64);   // r‖s, not DER
    expect(verify("sha256", Buffer.from(`${h}.${c}`), { key: PUB, dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64url"))).toBe(true);
  });

  it("is kept for 50 minutes, then made again", () => {
    let now = 1_800_000_000_000;
    const cache = new JwtCache(KEY, "ABC123DEFG", "TEAM456789", () => now);
    const first = cache.get();
    now += 49 * 60_000;
    expect(cache.get()).toBe(first);
    now += 60_000;
    const second = cache.get();
    expect(second).not.toBe(first);
    expect(part(second.split(".")[1]).iat).toBe(Math.floor(now / 1000));
    cache.reset();
    expect(part(cache.get().split(".")[1]).iat).toBe(Math.floor(now / 1000));
  });
});

describe("APNs request", () => {
  it("sends an alert at its topic and a Live Activity at the liveactivity topic", () => {
    const a = apnsRequest({ token: "ab".repeat(32), env: "prod", type: "alert", priority: 10, payload: { aps: {} } }, "JWT");
    expect(a.headers).toMatchObject({ ":method": "POST", ":path": `/3/device/${"ab".repeat(32)}`, authorization: "bearer JWT",
      "apns-push-type": "alert", "apns-priority": "10", "apns-topic": "gr.staseis.app" });
    expect(JSON.parse(a.body)).toEqual({ aps: {} });
    const la = apnsRequest({ token: "cd".repeat(32), env: "sandbox", type: "liveactivity", priority: 5, payload: {} }, "JWT");
    expect(la.headers).toMatchObject({ "apns-push-type": "liveactivity", "apns-priority": "5", "apns-topic": "gr.staseis.app.push-type.liveactivity" });
  });
});

describe("APNs client over HTTP/2", () => {
  let server: ReturnType<typeof createServer> | null = null;
  afterEach(() => new Promise<void>(r => (server ? server.close(() => r()) : r())));

  async function fake(answer: (h: IncomingHttpHeaders, body: string, n: number) => { status: number; reason?: string }) {
    const seen: { h: IncomingHttpHeaders; body: string; session: Http2Session }[] = [];
    server = createServer();
    server.on("stream", (stream: ServerHttp2Stream, h: IncomingHttpHeaders) => {
      let body = "";
      stream.on("data", c => (body += c));
      stream.on("end", () => {
        seen.push({ h, body, session: stream.session! });
        const a = answer(h, body, seen.length);
        stream.respond({ ":status": a.status, "apns-id": "x" });
        stream.end(a.reason ? JSON.stringify({ reason: a.reason }) : undefined);
      });
    });
    await new Promise<void>(r => server!.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
    return { seen, hosts: { prod: base, sandbox: base } };
  }
  const push: ApnsPush = { token: "ab".repeat(32), env: "sandbox", type: "alert", priority: 10, payload: { aps: { alert: { title: "t", body: "b" } } } };

  it("posts the push with its headers and gives the status and Apple's reason", async () => {
    const f = await fake((_h, _b, n) => (n === 1 ? { status: 200 } : { status: 410, reason: "Unregistered" }));
    const send = apnsClient({ key: KEY, keyId: "ABC123DEFG", teamId: "TEAM456789", hosts: f.hosts });
    expect(await send(push)).toEqual({ status: 200 });
    expect(await send(push)).toEqual({ status: 410, reason: "Unregistered" });
    expect(f.seen[0].h).toMatchObject({ ":path": `/3/device/${push.token}`, "apns-push-type": "alert", "apns-topic": "gr.staseis.app", "apns-priority": "10" });
    expect(String(f.seen[0].h.authorization)).toMatch(/^bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    expect(JSON.parse(f.seen[0].body)).toEqual(push.payload);
    expect(f.seen[1].session === f.seen[0].session).toBe(true);   // one session for both
    send.close();
  });

  it("opens a new session after the old one closed", async () => {
    const f = await fake(() => ({ status: 200 }));
    const send = apnsClient({ key: KEY, keyId: "ABC123DEFG", teamId: "TEAM456789", hosts: f.hosts });
    await send(push);
    await new Promise<void>(r => f.seen[0].session.close(() => r()));
    await new Promise(r => setTimeout(r, 20));
    expect(await send(push)).toEqual({ status: 200 });
    expect(f.seen[1].session === f.seen[0].session).toBe(false);
    send.close();
  });

  it("makes a new token once when Apple says the token expired", async () => {
    const f = await fake((_h, _b, n) => (n === 1 ? { status: 403, reason: "ExpiredProviderToken" } : { status: 200 }));
    const send = apnsClient({ key: KEY, keyId: "ABC123DEFG", teamId: "TEAM456789", hosts: f.hosts });
    expect(await send(push)).toEqual({ status: 200 });
    expect(f.seen).toHaveLength(2);
    send.close();
  });

  it("regenerates the JWT only once across concurrent 403 ExpiredProviderToken responses", async () => {
    const batch = 10;
    const auths: string[] = [];
    const pending: ServerHttp2Stream[] = [];
    server = createServer();
    server.on("stream", (stream: ServerHttp2Stream, h: IncomingHttpHeaders) => {
      stream.on("data", () => {});
      stream.on("end", () => {
        auths.push(String(h.authorization));
        if (auths.length <= batch) {
          pending.push(stream);
          if (pending.length === batch) {
            for (const s of pending) {
              s.respond({ ":status": 403, "apns-id": "x" });
              s.end(JSON.stringify({ reason: "ExpiredProviderToken" }));
            }
          }
        } else {
          stream.respond({ ":status": 200, "apns-id": "x" });
          stream.end();
        }
      });
    });
    await new Promise<void>(r => server!.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
    const send = apnsClient({ key: KEY, keyId: "ABC123DEFG", teamId: "TEAM456789", hosts: { prod: base, sandbox: base } });
    const results = await Promise.all(Array.from({ length: batch }, () => send(push)));
    expect(results).toEqual(Array.from({ length: batch }, () => ({ status: 200 })));
    expect(auths).toHaveLength(batch * 2);
    const initialTokens = new Set(auths.slice(0, batch));
    const retryTokens = new Set(auths.slice(batch));
    expect(initialTokens.size).toBe(1);
    expect(retryTokens.size).toBe(1);
    expect([...retryTokens][0]).not.toBe([...initialTokens][0]);
    send.close();
  });

  it("gives 0 when no server answers", async () => {
    const send = apnsClient({ key: KEY, keyId: "ABC123DEFG", teamId: "TEAM456789", hosts: { prod: "http://127.0.0.1:1", sandbox: "http://127.0.0.1:1" } });
    expect((await send(push)).status).toBe(0);
    send.close();
  });
});

describe("APNs from the environment", () => {
  it("is off without the key, key id and team id, on with them", () => {
    const pem = KEY.export({ format: "pem", type: "pkcs8" }) as string;
    expect(apnsFromEnv({})).toBeNull();
    expect(apnsFromEnv({ APNS_KEY_ID: "ABC123DEFG", APNS_TEAM_ID: "TEAM456789" })).toBeNull();
    expect(apnsFromEnv({ APNS_KEY_P8: "not a key", APNS_KEY_ID: "ABC123DEFG", APNS_TEAM_ID: "TEAM456789" })).toBeNull();
    const c = apnsFromEnv({ APNS_KEY_P8: pem.replace(/\n/g, "\\n"), APNS_KEY_ID: "ABC123DEFG", APNS_TEAM_ID: "TEAM456789" });
    expect(c).toBeTypeOf("function");
    c!.close();
  });
});

// ── The bot with a fake APNs ──

const T0 = Date.UTC(2026, 9, 8, 7, 0, 0);   // Thursday 10:00 in Athens
const URLS = { trips: "https://t/trips.json", static: "https://s", api: "https://a" };
const stops = ["s0", "s1", "s2", "s3", "s4", "s5"];
const at = (k: number): [number, number] => [23.7, 38 + k / 100];   // [lon, lat], about 1.1 km apart
const ix: TripIndex = { v: "2026-07-08", s: stops.map((_, k) => [`ΣΤΑΣΗ ${k}`, 38, 23.7]), l: { "622": { A: [0, 1, 2, 3, 4, 5] } } };
const lineStatic = { id: "622", variants: { A: { headsign: "", direction: 0, shape: stops.map((_, k) => [at(k)[1], at(k)[0]] as [number, number]), stops } },   // [lat, lon]
  stops: Object.fromEntries(stops.map((id, k) => [id, { name: `ΣΤΑΣΗ ${k}`, lat: at(k)[1], lon: at(k)[0] }])) };
const payload = encodeAlert(ix, 3, [{ line: "622", variants: [{ id: "A", i: 4 }] }])!;
const repPayload = encodeAlert(ix, 3, [{ line: "622", variants: [{ id: "A", i: 4 }] }], { days: 31, start: 630, len: 60 })!;   // weekdays 10:30-11:30
const TOKEN = "a1".repeat(32), LA = "b2".repeat(40);

function setup(o: { apns?: boolean; saved?: BotState; failSave?: () => boolean; t0?: number; ix?: TripIndex;
  moreLive?: Record<string, { vehicles: object[] }>; fail?: (url: string) => boolean } = {}) {
  let now = o.t0 ?? T0;
  let saved: BotState | undefined = o.saved;
  const live: { vehicles: object[] } = { vehicles: [] };
  const tripIx = o.ix ?? ix;
  const sent: ApnsPush[] = [];
  const pushed: { sub: PushSub; data: Record<string, unknown> }[] = [];
  const tgSent: { method: string; body: Record<string, unknown> }[] = [];
  let reply: (p: ApnsPush) => ApnsResult = () => ({ status: 200 });
  const deps: BotDeps = {
    urls: URLS, now: () => now, sleep: async () => {},
    save: s => { if (o.failSave?.()) throw new Error("ENOSPC"); saved = JSON.parse(JSON.stringify(s)); },
    tg: async (method, body) => { tgSent.push({ method, body }); return { ok: true, result: { message_id: 7 } }; },
    push: async (sub, data) => { pushed.push({ sub, data: JSON.parse(data) }); return 201; },
    ...(o.apns !== false && { apns: async (p: ApnsPush) => { sent.push(JSON.parse(JSON.stringify(p))); return reply(p); } }),
    city: "athens",
    get: async (url): Promise<Fetched> => {
      if (o.fail?.(url)) return { status: 503, body: null };
      if (url === URLS.trips) return { status: 200, body: tripIx };
      if (url === `${URLS.static}/lines.json`) return { status: 200, body: { gtfs_version: tripIx.v, lines: [] } };
      const sm = /\/lines\/([^/]+)\.json$/.exec(url);
      if (sm && url.startsWith(URLS.static)) {
        const id = decodeURIComponent(sm[1]);
        return id === "622" ? { status: 200, body: lineStatic } : { status: 200, body: { ...lineStatic, id } };
      }
      const lm = /\/v1\/lines\/([^/]+)$/.exec(url);
      if (lm && url.startsWith(URLS.api)) {
        const id = decodeURIComponent(lm[1]);
        const vehicles = id === "622" ? live.vehicles : o.moreLive?.[id]?.vehicles ?? [];
        return { status: 200, body: { line: id, updated_at: now / 1000, next_update_at: now / 1000 + 30, vehicles }, date: now };
      }
      return { status: 404, body: null };
    },
  };
  const bot = new Bot(deps, saved);
  const post = (body: unknown) => bot.web({ method: "POST", path: "/alerts", body });
  // A poll: past the line's next update, so it asks the line again.
  const poll = async (ms = 35_000) => { now += ms; await bot.tick(); await bot.flush(); };
  return {
    bot, live, sent, pushed, tgSent, post, poll, saved: () => saved, now: () => now,
    advance: (ms: number) => void (now += ms),
    reply: (f: typeof reply) => void (reply = f),
    alerts: () => sent.filter(p => p.type === "alert"),
    cards: () => sent.filter(p => p.type === "liveactivity"),
  };
}
// A bus at the position of stop k (heading for stop `next`), its fix fresh at the given time.
const bus = (next: string, k: number, t: number, o: object = {}) => ({ id: "v1", lat: at(k)[1], lon: at(k)[0], bearing: null, position_at: t / 1000,
  route_code: "", variant: "A", trip_id: "t1", trip_label: null, delay_s: 180, next_stop_id: next, ...o });
const apns = (o: object = {}) => ({ token: TOKEN, env: "sandbox", ...o });
type Aps = { aps: Record<string, unknown> & { "content-state": Record<string, unknown> } };

describe("Bot APNs alerts: POST /alerts", () => {
  it("starts an alert for an iPhone and answers as for web push", async () => {
    const t = setup();
    const r = await t.post({ p: payload, city: "athens", apns: apns({ la: LA, lang: "en" }) });
    expect(r.status).toBe(201);
    const { id, until } = r.body as { id: string; until: number };
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(until).toBe(T0 / 1000 + 7200);
    expect(t.saved()?.alerts[0]).toMatchObject({ id, apns: { token: TOKEN, env: "sandbox", la: LA, lang: "en" } });
  });

  it("keeps the alert across a restart", async () => {
    const t = setup();
    await t.post({ p: payload, apns: apns({ la: LA }) });
    const again = setup({ saved: t.saved() });
    again.live.vehicles = [bus("s2", 1.5, again.now() + 35_000)];
    await again.poll();
    expect(again.alerts()).toHaveLength(1);
    expect(again.cards()).toHaveLength(1);
  });

  it("takes lang el by default, and refuses bad tokens, envs, Live Activity tokens and languages", async () => {
    const t = setup();
    const bad = [
      apns({ token: "a1".repeat(31) }), apns({ token: "a1".repeat(129) }), apns({ token: "zz".repeat(32) }), apns({ token: 5 }),
      apns({ env: "production" }), apns({ env: undefined }),
      apns({ la: "b2".repeat(31) }), apns({ la: "b2".repeat(257) }), apns({ la: "xyz" }),
      apns({ lang: "de" }), null, "x",
    ];
    for (const a of bad) expect((await t.post({ p: payload, apns: a })).status).toBe(400);
    expect((await t.post({ apns: apns() })).status).toBe(400);                          // no link
    expect((await t.post({ p: "zzz", apns: apns() })).status).toBe(400);
    expect((await t.post({ p: payload, apns: apns(), sub: {} })).status).toBe(400);    // one transport only
    const ok = await t.post({ p: payload, apns: apns({ token: "A1".repeat(128), la: "B2".repeat(256) }) });
    expect(ok.status).toBe(201);
    expect(t.saved()?.alerts[0].apns).toEqual({ token: "a1".repeat(128), env: "sandbox", la: "b2".repeat(256), lang: "el" });
  });

  it("takes recurring links", async () => {
    const t = setup();
    const r = await t.post({ p: repPayload, apns: apns() });
    expect(r.status).toBe(201);
    expect(t.saved()?.alerts[0].rep).toEqual({ days: 31, start: 630, len: 60 });
  });

  it("answers 503 apns_disabled when APNs is not set up", async () => {
    const t = setup({ apns: false });
    expect(await t.post({ p: payload, apns: apns() })).toEqual({ status: 503, body: { error: "apns_disabled" } });
    const sub = { endpoint: "https://fcm.googleapis.com/fcm/send/x", keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) } };
    expect((await t.post({ p: payload, sub })).status).toBe(201);   // web push works on
  });

  it("does not end a Live Activity that a newer alert of the device still uses", async () => {
    const t = setup();
    const { id: first } = (await t.post({ p: payload, apns: apns({ la: LA }) })).body as { id: string };
    t.advance(3000);
    await t.post({ p: payload, apns: apns({ la: LA }) });   // the app replaced the alert, same Live Activity
    expect((await t.bot.web({ method: "DELETE", path: `/alerts/${first}`, body: null })).status).toBe(204);
    await t.bot.flush();
    expect(t.cards()).toEqual([]);                          // no "end" to the card the new alert drives
    expect(t.saved()?.alerts).toHaveLength(1);
    const { id: other } = (await t.post({ p: payload, apns: apns({ token: "c3".repeat(32), la: "d4".repeat(40) }) })).body as { id: string };
    expect((await t.bot.web({ method: "DELETE", path: `/alerts/${other}`, body: null })).status).toBe(204);
    await t.bot.flush();
    expect(t.cards().map(p => [p.token, (p.payload as Aps).aps.event])).toEqual([["d4".repeat(40), "end"]]);   // its own card ends
  });

  it("does not end a dropped alert's Live Activity that a kept alert still uses", async () => {
    const t = setup();
    for (let k = 0; k < 6; k++) { await t.post({ p: payload, apns: apns({ la: LA }) }); t.advance(3000); }   // the 6th drops the 1st
    await t.bot.flush();
    expect(t.saved()?.alerts).toHaveLength(5);
    expect(t.cards()).toEqual([]);
    const t2 = setup();
    await t2.post({ p: payload, apns: apns({ la: "d4".repeat(40) }) });
    for (let k = 0; k < 5; k++) { t2.advance(3000); await t2.post({ p: payload, apns: apns({ la: LA }) }); }
    await t2.bot.flush();
    expect(t2.cards().map(p => [p.token, (p.payload as Aps).aps.event])).toEqual([["d4".repeat(40), "end"]]);
  });

  it("keeps 5 one-off alerts per device and stops one by its id", async () => {
    const t = setup();
    const ids: string[] = [];
    for (let k = 0; k < 6; k++) { ids.push(((await t.post({ p: payload, apns: apns() })).body as { id: string }).id); t.advance(3000); }
    expect(t.saved()?.alerts.map(a => a.id)).toEqual(ids.slice(1));
    expect((await t.bot.web({ method: "DELETE", path: `/alerts/${ids[3]}`, body: null })).status).toBe(204);
    expect(t.saved()?.alerts.map(a => a.id)).toEqual([ids[1], ids[2], ids[4], ids[5]]);
  });
});

describe("Bot APNs alerts: sending", () => {
  it("sends a hit as an alert push at priority 10 with what the app opens", async () => {
    const t = setup();
    await t.post({ p: payload, apns: apns() });
    t.live.vehicles = [bus("s2", 1.5, T0 + 35_000)];
    await t.poll();
    expect(t.alerts()).toEqual([{ token: TOKEN, env: "sandbox", type: "alert", priority: 10, payload: {
      aps: { alert: { title: "Λεωφορείο", body: "🚌 Το 622 είναι 3 στάσεις πριν από ΣΤΑΣΗ 4 (καθυστέρηση 3′), σε ~13′." }, sound: "default" },
      open: { line: "622", vehicle: "v1", stop: "ΣΤΑΣΗ 4", lat: at(4)[1], lon: at(4)[0], busLat: at(1.5)[1], busLon: at(1.5)[0], variant: "A", city: "athens" },
    } }]);
    expect(t.cards()).toEqual([]);   // no Live Activity token: no card
  });

  it("writes the hit in English for lang en", async () => {
    const t = setup();
    await t.post({ p: payload, apns: apns({ lang: "en" }) });
    t.live.vehicles = [bus("s3", 2.5, T0 + 35_000, { delay_s: 0 })];
    await t.poll();
    expect((t.alerts()[0].payload as { aps: { alert: unknown } }).aps.alert).toEqual({ title: "Bus", body: "🚌 The 622 is 2 stops before ΣΤΑΣΗ 4." });
  });

  it("updates the Live Activity with the app's ContentState, only when it changed", async () => {
    const t = setup();
    await t.post({ p: payload, apns: apns({ la: LA }) });
    t.live.vehicles = [bus("s2", 1.5, T0 + 35_000)];
    await t.poll();
    const [u] = t.cards();
    expect(u).toMatchObject({ token: LA, env: "sandbox", type: "liveactivity", priority: 5 });
    const aps = (u.payload as Aps).aps;
    const ts = Math.floor(t.now() / 1000);
    expect(Object.keys(aps).sort()).toEqual(["content-state", "event", "stale-date", "timestamp"]);
    expect(aps).toMatchObject({ timestamp: ts, event: "update", "stale-date": ts + 180 });
    const st = aps["content-state"];
    expect(Object.keys(st).sort()).toEqual(["chip", "progress", "stale", "sub", "text", "title"]);
    expect(st).toMatchObject({ sub: "live", progress: 25, stale: "Δεν ενημερώνεται · άνοιξε την εφαρμογή" });
    expect(st.title).toMatch(/^622 · Στάση 4 σε \d+′$/);
    expect(st.chip).toMatch(/^\d+′$/);
    expect(st.text).toMatch(/^φτάνει \d\d:\d\d · 3 στάσεις · \+3′$/);
    await t.poll(35_000);                              // the same answer: the same state, nothing sent
    expect(t.cards()).toHaveLength(1);
    t.live.vehicles = [bus("s3", 2.5, t.now() + 35_000)];
    await t.poll();
    expect(t.cards()).toHaveLength(2);
    expect((t.cards()[1].payload as Aps).aps["content-state"]).toMatchObject({ progress: 50 });   // 2 left: 2 of the 4 since first seen (as the app counts)
  });

  it("shows no bus yet before one comes and refreshes stale-date before it expires", async () => {
    const t = setup();
    await t.post({ p: payload, apns: apns({ la: LA, lang: "en" }) });
    await t.poll();
    expect((t.cards()[0].payload as Aps).aps["content-state"]).toEqual({
      title: "622 · Στάση 4", text: "No bus with GPS in sight yet.", sub: "live", progress: -1, chip: null, stale: "Not updating · open the app" });
    await t.poll(60_000);                              // unchanged and still fresh: not sent
    expect(t.cards()).toHaveLength(1);
    await t.poll(70_000);                              // 130 s later: refreshed before stale-date (180 s)
    expect(t.cards()).toHaveLength(2);
    expect((t.cards()[1].payload as Aps).aps["stale-date"]).toBe(Math.floor(t.now() / 1000) + 180);
  });

  it("ends the Live Activity at the alert's end", async () => {
    const t = setup();
    await t.post({ p: payload, apns: apns({ la: LA }) });
    t.live.vehicles = [bus("s2", 1.5, T0 + 35_000)];
    await t.poll();
    const last = (t.cards()[0].payload as Aps).aps["content-state"];
    await t.poll(2 * 3600_000);
    const end = t.cards().at(-1)!;
    expect(end).toMatchObject({ token: LA, type: "liveactivity", priority: 10 });
    const ts = Math.floor(t.now() / 1000);
    expect((end.payload as Aps).aps).toEqual({ timestamp: ts, event: "end", "dismissal-date": ts + 60,
      "content-state": { title: last.title, text: last.text, sub: null, progress: 100, chip: null, stale: null } });
    expect(t.saved()?.alerts).toEqual([]);
  });

  it("ends the Live Activity on DELETE, and sends nothing else that waited", async () => {
    const t = setup();
    const { id } = (await t.post({ p: payload, apns: apns({ la: LA }) })).body as { id: string };
    t.live.vehicles = [bus("s2", 1.5, T0 + 35_000)];
    t.advance(35_000);
    await t.bot.tick();   // a hit and an update are queued, not sent yet
    expect((await t.bot.web({ method: "DELETE", path: `/alerts/${id}`, body: null })).status).toBe(204);
    await t.bot.flush();
    expect(t.sent.map(p => (p.payload as Aps).aps.event ?? p.type)).toEqual(["end"]);
  });

  it("ends a recurring alert's Live Activity when its window closes", async () => {
    const t = setup();
    await t.post({ p: repPayload, apns: apns({ la: LA }) });
    t.advance(31 * 60_000);                            // 10:31
    await t.poll(0);
    expect(t.cards().map(p => (p.payload as Aps).aps.event)).toEqual(["update"]);
    await t.poll(60 * 60_000);                         // 11:31
    expect(t.cards().map(p => (p.payload as Aps).aps.event)).toEqual(["update", "end"]);
    expect(t.saved()?.alerts[0].apns?.la).toBeUndefined();
    expect(t.saved()?.alerts).toHaveLength(1);         // the alert goes on
  });
});

describe("Bot APNs alerts: gone devices", () => {
  for (const r of [{ status: 410 }, { status: 400, reason: "BadDeviceToken" }, { status: 410, reason: "Unregistered" }])
    it(`drops the device's alerts on ${r.status} ${r.reason ?? ""}`, async () => {
      const t = setup();
      await t.post({ p: payload, apns: apns() });
      t.advance(3000);
      await t.post({ p: payload, apns: apns() });
      t.reply(() => r);
      t.live.vehicles = [bus("s2", 1.5, T0 + 38_000)];
      await t.poll();
      expect(t.alerts()).toHaveLength(1);              // the second hit to the same device is not sent
      expect(t.saved()?.alerts).toEqual([]);
    });

  it("clears only the Live Activity token when the card's token is gone", async () => {
    const t = setup();
    await t.post({ p: payload, apns: apns({ la: LA }) });
    t.reply(p => (p.type === "liveactivity" ? { status: 400, reason: "BadDeviceToken" } : { status: 200 }));
    await t.poll();
    expect(t.cards()).toHaveLength(1);
    const a = t.saved()!.alerts[0] as SavedAlert;
    expect(a.apns).toEqual({ token: TOKEN, env: "sandbox", lang: "el" });
    t.live.vehicles = [bus("s2", 1.5, t.now() + 35_000)];
    await t.poll();
    expect(t.alerts()).toHaveLength(1);                // the hit still goes
    expect(t.cards()).toHaveLength(1);                 // no more cards
  });

  it("tries an alert push again on 503 or no answer, 2 s, 6 s and 15 s later, then gives up", async () => {
    const t = setup();
    await t.post({ p: payload, apns: apns() });
    const fails = [{ status: 503, reason: "ServiceUnavailable" }, { status: 0 }];
    t.reply(p => (p.type === "alert" ? fails.shift() ?? { status: 200 } : { status: 200 }));
    t.live.vehicles = [bus("s2", 1.5, T0 + 35_000)];
    await t.poll();
    expect(t.alerts()).toHaveLength(1);
    await t.poll(1000);
    expect(t.alerts()).toHaveLength(1);                // not before 2 s
    await t.poll(1000);
    expect(t.alerts()).toHaveLength(2);                // 2 s: no answer
    await t.poll(5000);
    expect(t.alerts()).toHaveLength(2);
    await t.poll(1000);
    expect(t.alerts()).toHaveLength(3);                // 6 s: sent
    await t.poll(60_000);
    expect(t.alerts()).toHaveLength(3);                // nothing more
    expect(new Set(t.alerts().map(p => JSON.stringify(p))).size).toBe(1);   // the same push each time
    const u = setup();
    await u.post({ p: payload, apns: apns() });
    u.reply(() => ({ status: 429, reason: "TooManyRequests" }));
    u.live.vehicles = [bus("s2", 1.5, T0 + 35_000)];
    await u.poll();
    for (let k = 0; k < 30; k++) await u.poll(1000);
    expect(u.alerts()).toHaveLength(4);                // the first try and 3 more
  });

  it("never tries an alert push again on a permanent error", async () => {
    for (const r of [{ status: 400, reason: "BadDeviceToken" }, { status: 403, reason: "InvalidProviderToken" }, { status: 410, reason: "Unregistered" }, { status: 413, reason: "PayloadTooLarge" }]) {
      const t = setup();
      await t.post({ p: payload, apns: apns() });
      t.reply(() => r);
      t.live.vehicles = [bus("s2", 1.5, T0 + 35_000)];
      await t.poll();
      for (let k = 0; k < 30; k++) await t.poll(1000);
      expect(t.alerts()).toHaveLength(1);
    }
  });

  it("does not try again a push older than 5 minutes, nor one of a device that is gone", async () => {
    const t = setup();
    await t.post({ p: payload, apns: apns() });
    t.reply(() => ({ status: 503 }));
    t.live.vehicles = [bus("s2", 1.5, T0 + 35_000)];
    await t.poll();
    await t.poll(5 * 60_000);                          // the retry was due long ago: too late now
    expect(t.alerts()).toHaveLength(1);
    const g = setup();
    await g.post({ p: payload, apns: apns(), everyBus: true });
    g.reply(() => ({ status: 503 }));
    g.live.vehicles = [bus("s2", 1.5, T0 + 35_000)];
    await g.poll();
    g.reply(() => ({ status: 410, reason: "Unregistered" }));
    await g.poll(1000);
    g.live.vehicles = [v2("s2", 1.5, g.now() + 1000)];
    await g.poll(1000);                                // a new hit fails 410 before the retry: the device is gone
    const n = g.alerts().length;
    for (let k = 0; k < 30; k++) await g.poll(1000);
    expect(g.alerts()).toHaveLength(n);
    expect(g.saved()?.alerts).toEqual([]);
  });

  it("keeps the alert on other errors", async () => {
    const t = setup();
    await t.post({ p: payload, apns: apns(), everyBus: true });
    t.reply(() => ({ status: 500, reason: "InternalServerError" }));
    t.live.vehicles = [bus("s2", 1.5, T0 + 35_000)];
    await t.poll();
    expect(t.saved()?.alerts).toHaveLength(1);
  });
});

// ── The first bus: one push, the card follows that bus, then the alert ends (web#…, "fine line") ──

const states = (t: ReturnType<typeof setup>) => t.cards().map(p => (p.payload as Aps).aps);
const opened = (p: ApnsPush) => (p.payload as { open: { vehicle: string } }).open.vehicle;
const v2 = (next: string, k: number, tm: number, o: object = {}) => bus(next, k, tm, { id: "v2", trip_id: "t2", ...o });

describe("Bot APNs alerts: everyBus and until", () => {
  it("takes everyBus false when the app leaves it out, and keeps it", async () => {
    const t = setup();
    await t.post({ p: payload, apns: apns() });
    expect(t.saved()?.alerts[0].everyBus).toBe(false);
    t.advance(3000);
    await t.post({ p: payload, apns: apns({ token: "c3".repeat(32) }), everyBus: true });
    expect(t.saved()?.alerts[1].everyBus).toBe(true);
  });

  it("sends every bus with everyBus true, as before", async () => {
    const t = setup();
    await t.post({ p: payload, apns: apns({ la: LA }), everyBus: true });
    t.live.vehicles = [bus("s2", 1.5, T0 + 35_000)];
    await t.poll();
    t.live.vehicles = [bus("s5", 4.5, t.now() + 35_000), v2("s2", 1.5, t.now() + 35_000)];
    await t.poll();
    expect(t.alerts().map(opened)).toEqual(["v1", "v2"]);
    expect(t.saved()?.alerts).toHaveLength(1);
    expect(t.saved()?.alerts[0].hit).toBeUndefined();
  });

  it("refuses an everyBus or until of the wrong type", async () => {
    const t = setup();
    for (const x of [{ everyBus: "yes" }, { everyBus: 1 }, { until: "1800000000" }, { until: Infinity }, { until: NaN }])
      expect((await t.post({ p: payload, apns: apns(), ...x })).status).toBe(400);
  });

  it("keeps a one-off alert's own end between 1 minute and 12 hours away", async () => {
    const t = setup(), nowS = T0 / 1000;
    const until = async (u: number) => { t.advance(3000); return ((await t.post({ p: payload, apns: apns(), until: u + (t.now() - T0) / 1000 })).body as { until: number }).until - (t.now() - T0) / 1000; };
    expect(await until(nowS + 30)).toBe(nowS + 60);
    expect(await until(nowS + 1800)).toBe(nowS + 1800);
    expect(await until(nowS + 10 * 3600)).toBe(nowS + 10 * 3600);
    expect(await until(nowS + 20 * 3600)).toBe(nowS + 12 * 3600);
    expect(await until(nowS - 500)).toBe(nowS + 60);
  });

  it("keeps a recurring alert's window, whatever until says", async () => {
    const t = setup();
    const r = await t.post({ p: repPayload, apns: apns(), until: T0 / 1000 + 600 });
    expect(r.status).toBe(201);
    expect((r.body as { until: number | null }).until).toBeNull();   // a recurring alert does not end: no end to show
    expect(t.saved()?.alerts[0].spec.until).toBe(T0 / 1000);        // 10:00: before the window (10:30), as without until
  });

  it("answers until null for a recurring alert, inside its window and outside it", async () => {
    const t = setup({ t0: T0 + 45 * 60_000 });                        // 10:45: inside the window
    expect(((await t.post({ p: repPayload, apns: apns() })).body as { until: unknown }).until).toBeNull();
    const out = setup({ t0: T0 + 2 * 3600_000 });                     // 12:00: after it
    const r = await out.post({ p: repPayload, apns: apns() });
    expect(r).toEqual({ status: 201, body: { id: expect.stringMatching(/^[0-9a-f]{32}$/), until: null } });
  });

  it("ends a one-off alert at its own end", async () => {
    const t = setup();
    await t.post({ p: payload, apns: apns({ la: LA }), until: T0 / 1000 + 600 });
    await t.poll(599_000);
    expect(t.saved()?.alerts).toHaveLength(1);
    await t.poll(2000);
    expect(t.saved()?.alerts).toEqual([]);
    expect(states(t).at(-1)?.event).toBe("end");
  });
});

describe("Bot APNs alerts: the first bus", () => {
  it("without a Live Activity: one push, then the alert is gone", async () => {
    const t = setup();
    await t.post({ p: payload, apns: apns() });
    t.live.vehicles = [bus("s2", 1.5, T0 + 35_000)];
    await t.poll();
    expect(t.alerts()).toHaveLength(1);
    expect(t.saved()?.alerts).toEqual([]);
    t.live.vehicles = [v2("s2", 1.5, t.now() + 35_000)];
    await t.poll();
    expect(t.alerts()).toHaveLength(1);
    expect(t.cards()).toEqual([]);
  });

  it("sends one push for the nearest of the buses that hit on the same poll", async () => {
    const t = setup();
    await t.post({ p: payload, apns: apns({ la: LA }) });
    t.live.vehicles = [v2("s2", 1.5, T0 + 35_000), bus("s3", 2.5, T0 + 35_000)];
    await t.poll();
    expect(t.alerts().map(opened)).toEqual(["v1"]);
    expect(t.saved()?.alerts[0].hit).toEqual({ vehicle: "v1", line: "622", at: (T0 + 35_000) / 1000, seenAt: (T0 + 35_000) / 1000 });
    expect(states(t).at(-1)!["content-state"].text).toMatch(/2 στάσεις/);
  });

  it("follows that bus alone to the stop, then says it passed and ends the alert", async () => {
    const t = setup();
    await t.post({ p: payload, apns: apns({ la: LA }) });
    t.live.vehicles = [bus("s2", 1.5, T0 + 35_000)];
    await t.poll();
    expect(t.alerts().map(opened)).toEqual(["v1"]);
    // A second bus comes nearer than the first: no push, and the card stays on v1.
    t.live.vehicles = [bus("s3", 2.5, t.now() + 35_000), v2("s4", 3.5, t.now() + 35_000)];
    await t.poll();
    expect(t.alerts()).toHaveLength(1);
    expect(states(t).at(-1)!["content-state"].text).toMatch(/2 στάσεις/);
    t.live.vehicles = [bus("s4", 3.5, t.now() + 35_000), v2("s5", 4.5, t.now() + 35_000)];
    await t.poll();
    expect(states(t).at(-1)!["content-state"].text).toMatch(/επόμενη στάση/);
    expect(t.saved()?.alerts[0].hit?.seenAt).toBe(t.now() / 1000);
    // v1 is past the stop: the card ends as "passed", 90 s on the lock screen, and the alert is gone.
    t.live.vehicles = [bus("s5", 4.5, t.now() + 35_000), v2("s2", 1.5, t.now() + 35_000)];
    await t.poll();
    const ts = Math.floor(t.now() / 1000);
    expect(states(t).at(-1)).toEqual({ timestamp: ts, event: "end", "dismissal-date": ts + 90,
      "content-state": { title: "622 · Στάση 4", text: "Το λεωφορείο πέρασε", sub: null, progress: 100, chip: null, stale: null } });
    expect(t.saved()?.alerts).toEqual([]);
    const n = t.sent.length;
    await t.poll();
    expect(t.sent).toHaveLength(n);                    // nothing more, ever
    expect(t.alerts()).toHaveLength(1);
  });

  it("says the bus passed in English, and when it turned to another variant", async () => {
    const t = setup();
    await t.post({ p: payload, apns: apns({ la: LA, lang: "en" }) });
    t.live.vehicles = [bus("s3", 2.5, T0 + 35_000)];
    await t.poll();
    t.live.vehicles = [bus("s0", 0, t.now() + 35_000, { variant: "B" })];
    await t.poll();
    expect(states(t).at(-1)!["content-state"]).toMatchObject({ title: "622 · Στάση 4", text: "The bus passed" });
    expect(t.saved()?.alerts).toEqual([]);
  });

  it("does not end a tracked bus on a noisy next stop alone; the position must agree", async () => {
    const t = setup();
    await t.post({ p: payload, apns: apns({ la: LA }) });
    t.live.vehicles = [bus("s3", 2.5, T0 + 35_000)];
    await t.poll();
    expect(t.alerts()).toHaveLength(1);
    // next_stop_id says s5 (past the boarding stop s4), but the GPS is still between s3 and s4.
    t.live.vehicles = [bus("s5", 3.5, t.now() + 35_000)];
    await t.poll();
    expect(t.saved()?.alerts).toHaveLength(1);
    expect(t.saved()?.alerts[0].hit?.seenAt).toBe(t.now() / 1000);
    expect(states(t).at(-1)?.event).toBe("update");
    expect(states(t).at(-1)!["content-state"].text).not.toBe("Το λεωφορείο πέρασε");
    // Now the position is past s4 too: the card ends as passed and the alert is gone.
    t.live.vehicles = [bus("s5", 4.5, t.now() + 35_000)];
    await t.poll();
    expect(states(t).at(-1)).toMatchObject({ event: "end", "content-state": { text: "Το λεωφορείο πέρασε" } });
    expect(t.saved()?.alerts).toEqual([]);
  });

  it("keeps the card while the bus is out of sight, and ends it 3 minutes after it was last seen coming", async () => {
    const t = setup();
    await t.post({ p: payload, apns: apns({ la: LA }) });
    t.live.vehicles = [bus("s4", 3.5, T0 + 35_000)];
    await t.poll();
    const n = t.cards().length;
    t.live.vehicles = [bus("s4", 3.5, T0 + 35_000)];   // the same fix, too old to say where it is
    await t.poll(130_000);
    t.live.vehicles = [];                               // gone from the feed
    await t.poll(49_000);                               // 179 s
    expect(t.cards()).toHaveLength(n);                  // no update to "no bus", no end yet
    expect(t.saved()?.alerts).toHaveLength(1);
    t.live.vehicles = [v2("s2", 1.5, t.now() + 1000)];  // another bus: no push
    await t.poll(1000);                                 // 180 s
    expect(t.alerts()).toHaveLength(1);
    expect(states(t).at(-1)).toMatchObject({ event: "end", "dismissal-date": Math.floor(t.now() / 1000) + 60 });
    expect(t.saved()?.alerts).toEqual([]);
  });

  it("ends 3 minutes after the bus was last seen even when no poll answers", async () => {
    const t = setup();
    await t.post({ p: payload, apns: apns({ la: LA }) });
    t.live.vehicles = [bus("s3", 2.5, T0 + 35_000)];
    await t.poll();
    t.live.vehicles = [];
    t.advance(180_000);
    await t.bot.tick();                                 // the line's poll is not due: tick alone ends it
    await t.bot.flush();
    expect(states(t).at(-1)?.event).toBe("end");
    expect(t.saved()?.alerts).toEqual([]);
  });

  it("ends 20 minutes after the push although the bus still seems to come", async () => {
    const t = setup();
    await t.post({ p: payload, apns: apns({ la: LA }) });
    t.live.vehicles = [bus("s3", 2.5, T0 + 35_000)];
    await t.poll();
    const hitAt = t.now();
    while (t.now() + 35_000 < hitAt + 1200_000) {
      t.live.vehicles = [bus("s3", 2.5, t.now() + 35_000)];
      await t.poll();
    }
    expect(t.saved()?.alerts).toHaveLength(1);
    t.live.vehicles = [bus("s3", 2.5, hitAt + 1200_000)];
    await t.poll(hitAt + 1200_000 - t.now());
    expect(states(t).at(-1)?.event).toBe("end");
    expect(t.saved()?.alerts).toEqual([]);
    expect(t.alerts()).toHaveLength(1);
  });

  it("keeps the followed bus across a restart and sends no second push", async () => {
    const t = setup();
    await t.post({ p: payload, apns: apns({ la: LA }) });
    t.live.vehicles = [bus("s2", 1.5, T0 + 35_000)];
    await t.poll();
    const saved = t.saved()!;
    expect(saved.alerts[0]).toMatchObject({ everyBus: false, hit: { vehicle: "v1", line: "622" } });
    const again = setup({ saved, t0: t.now() });
    again.live.vehicles = [bus("s3", 2.5, again.now() + 35_000), v2("s4", 3.5, again.now() + 35_000)];
    await again.poll();
    expect(again.alerts()).toEqual([]);
    expect((again.cards()[0].payload as Aps).aps["content-state"].text).toMatch(/2 στάσεις/);
    again.live.vehicles = [bus("s5", 4.5, again.now() + 35_000)];
    await again.poll();
    expect((again.cards().at(-1)!.payload as Aps).aps["content-state"].text).toBe("Το λεωφορείο πέρασε");
    expect(again.saved()?.alerts).toEqual([]);
  });

  it("saves when the followed bus was last seen, so a restart does not count it lost", async () => {
    const t = setup();
    await t.post({ p: payload, apns: apns({ la: LA }) });
    t.live.vehicles = [bus("s2", 1.5, T0 + 35_000)];
    await t.poll();
    t.live.vehicles = [bus("s3", 2.5, t.now() + 150_000)];
    await t.poll(150_000);                              // seen coming 150 s after the push
    const again = setup({ saved: t.saved(), t0: t.now() + 100_000 });   // back 250 s after the push
    again.live.vehicles = [bus("s3", 2.5, again.now())];
    await again.poll(0);
    expect(again.saved()?.alerts).toHaveLength(1);
    expect(again.cards().map(p => (p.payload as Aps).aps.event)).toEqual(["update"]);
  });
});

describe("Bot APNs alerts: a recurring alert's first bus", () => {
  it("rests for the rest of today's window after its bus passed, and fires again the next day", async () => {
    const t = setup();
    await t.post({ p: repPayload, apns: apns({ la: LA }) });
    t.advance(31 * 60_000);                             // 10:31
    t.live.vehicles = [bus("s2", 1.5, t.now())];
    await t.poll(0);
    expect(t.alerts().map(opened)).toEqual(["v1"]);
    t.live.vehicles = [bus("s5", 4.5, t.now() + 35_000)];
    await t.poll();
    expect(states(t).at(-1)!["content-state"].text).toBe("Το λεωφορείο πέρασε");
    const a = structuredClone(t.saved()!.alerts[0]);
    expect(a.doneUntil).toBe(a.spec.until);
    expect(a.hit).toBeUndefined();
    expect(a.apns?.la).toBeUndefined();
    // A second bus today: no push, no poll.
    t.live.vehicles = [v2("s2", 1.5, t.now() + 35_000)];
    await t.poll();
    await t.poll(10 * 60_000);
    expect(t.alerts()).toHaveLength(1);
    // A restart keeps it resting.
    const again = setup({ saved: t.saved(), t0: t.now() + 35_000 });
    again.live.vehicles = [v2("s2", 1.5, again.now())];
    await again.poll(0);
    expect(again.alerts()).toEqual([]);
    // The next day's window (Friday 10:31): a new alert for the watch, which fires again.
    again.live.vehicles = [v2("s2", 1.5, T0 + 24 * 3600_000 + 31 * 60_000)];
    await again.poll(T0 + 24 * 3600_000 + 31 * 60_000 - again.now());
    expect(again.alerts().map(opened)).toEqual(["v2"]);
    const b = again.saved()!.alerts[0];
    expect(b.spec.until).toBe(a.spec.until + 24 * 3600);
    expect(b.doneUntil).toBe(b.spec.until);             // no card now: done right after the push
  });
});

describe("Live Activity card text", () => {
  it("cuts a long stop name so the minutes always fit", () => {
    expect(shortStop("ΠΛΑΤΕΙΑ ΣΥΝΤΑΓΜΑΤΟΣ ΚΑΙ ΑΚΟΜΗ ΠΙΟ ΜΑΚΡΥ")).toHaveLength(18);
    expect(shortStop("ΠΛΑΤΕΙΑ ΣΥΝΤΑΓΜΑΤΟΣ ΚΑΙ ΑΚΟΜΗ ΠΙΟ ΜΑΚΡΥ").endsWith("…")).toBe(true);
  });

  it("says late from two minutes on (120 s), as the alert and the app do", () => {
    const text = (delay_s: number) => cardState({ line: "040", stop: "ΣΥΝΤΑΓΜΑ", eta_s: 300, left: 2, delay_s }, { line: "040", stop: "x" }, 1_800_000_000, 50, "el").text;
    expect(text(59)).toMatch(/ · στην ώρα του$/);
    expect(text(60)).toMatch(/ · στην ώρα του$/);
    expect(text(90)).toMatch(/ · στην ώρα του$/);
    expect(text(119)).toMatch(/ · στην ώρα του$/);
    expect(text(120)).toMatch(/ · \+2′$/);
  });

  it("hitAlert and ruleHitAlert mention a delay only from two minutes on (120 s)", () => {
    const hit = (delay_s: number) => ({ line: "622", vehicle: "v1", left: 3, stop: "ΑΓΟΡΑ", delay_s, eta_s: 300 });
    expect(hitAlert(hit(90), "ΑΓΟΡΑ", "el").body).toBe("🚌 Το 622 είναι 3 στάσεις πριν από ΑΓΟΡΑ, σε ~5′.");
    expect(hitAlert(hit(119), "ΑΓΟΡΑ", "en").body).toBe("🚌 The 622 is 3 stops before ΑΓΟΡΑ.");
    expect(hitAlert(hit(120), "ΑΓΟΡΑ", "el").body).toBe("🚌 Το 622 είναι 3 στάσεις πριν από ΑΓΟΡΑ (καθυστέρηση 2′), σε ~5′.");
    expect(hitAlert(hit(120), "ΑΓΟΡΑ", "en").body).toBe("🚌 The 622 is 3 stops before ΑΓΟΡΑ (2′ late).");

    const ruleHit = (delay_s: number) => ({ line: "622", vehicle: "v1", left: 3, stop: "ΑΓΟΡΑ", delay_s });
    expect(ruleHitAlert(ruleHit(90), "arrive", "ΑΓΟΡΑ", "el").body).toBe("Το 622 είναι 3 στάσεις πριν από ΑΓΟΡΑ.");
    expect(ruleHitAlert(ruleHit(119), "arrive", "ΑΓΟΡΑ", "en").body).toBe("The 622 is 3 stops away from ΑΓΟΡΑ.");
    expect(ruleHitAlert(ruleHit(120), "arrive", "ΑΓΟΡΑ", "el").body).toBe("Το 622 είναι 3 στάσεις πριν από ΑΓΟΡΑ (καθυστέρηση 2′).");
    expect(ruleHitAlert(ruleHit(120), "arrive", "ΑΓΟΡΑ", "en").body).toBe("The 622 is 3 stops away from ΑΓΟΡΑ (2 min late).");
  });

  it("says now under 45 s, the next stop for 1, and the minutes late", () => {
    const s = cardState({ line: "040", stop: "ΣΥΝΤΑΓΜΑ", eta_s: 30, left: 1, delay_s: 240 }, { line: "040", stop: "x" }, 1_800_000_000, 80, "el");
    expect(s).toEqual({ title: "040 · Σύνταγμα τώρα", text: "επόμενη στάση · +4′", sub: "live", progress: 80, chip: "τώρα", stale: "Δεν ενημερώνεται · άνοιξε την εφαρμογή" });
    const en = cardState({ line: "040", stop: "ΣΥΝΤΑΓΜΑ", eta_s: 185, left: 2, delay_s: 0 }, { line: "040", stop: "x" }, 1_800_000_000, 50, "en");
    expect(en.title).toBe("040 · Σύνταγμα in 3′");
    expect(en.text).toMatch(/^arrives \d\d:\d\d · 2 stops · on time$/);
  });

  it("says the bus passed, the bar full", () => {
    expect(passedState({ line: "040", stop: "ΣΥΝΤΑΓΜΑ" }, "en")).toEqual({ title: "040 · Σύνταγμα", text: "The bus passed", sub: null, progress: 100, chip: null, stale: null });
    expect(passedState({ line: "040", stop: "ΣΥΝΤΑΓΜΑ" }, "el").text).toBe("Το λεωφορείο πέρασε");
  });

  it("ends with the bar full and no minutes", () => {
    expect(endState(null, { line: "040", stop: "ΣΥΝΤΑΓΜΑ" }, "en")).toEqual({ title: "040 · Σύνταγμα", text: "Alert ended", sub: null, progress: 100, chip: null, stale: null });
  });
});

// ── The app's own rule (v3): minutes or stops, leave now, delay warnings, an exact window ──

const msg = (p: ApnsPush) => (p.payload as { aps: { alert: { title: string; body: string } } }).aps.alert;
const SLOW = { path_speeds: [1] };   // 1 m/s: about 1000 s a stop, so the minutes and the stops disagree

describe("Bot APNs alerts: the app's rule", () => {
  it("refuses a rule of the wrong shape, and accepts a valid rule for the iPhone and web push", async () => {
    const t = setup();
    const bad = [
      null, 5, "minutes", [], {}, { mode: "hours", n: 5 }, { mode: "minutes" }, { mode: "minutes", n: 0 }, { mode: "minutes", n: 61 },
      { mode: "minutes", n: 2.5 }, { mode: "minutes", n: "5" }, { mode: "stops", n: 31 }, { mode: "stops", n: 3, kind: "ride" },
      { mode: "stops", n: 3, lateMin: 0 }, { mode: "stops", n: 3, lateMin: 61 }, { mode: "stops", n: 3, lateMin: "5" },
      { mode: "stops", n: 3, window: null }, { mode: "stops", n: 3, window: { days: 0, startMin: 0, endMin: 60 } },
      { mode: "stops", n: 3, window: { days: 128, startMin: 0, endMin: 60 } }, { mode: "stops", n: 3, window: { days: 1, startMin: 1439, endMin: 1440 } },
      { mode: "stops", n: 3, window: { days: 1, startMin: 600, endMin: 600 } }, { mode: "stops", n: 3, window: { days: 1, startMin: 600, endMin: 1441 } },
      { mode: "stops", n: 3, window: { days: 1, startMin: 600.5, endMin: 700 } }, { mode: "stops", n: 3, window: { days: 1, startMin: 600 } },
      // leave-only fields are refused for other kinds and modes, and leave bounds are validated
      { mode: "minutes", n: 5, marginMin: 3 }, { mode: "stops", n: 3, kind: "leave" }, { mode: "minutes", n: 5, kind: "leave", marginMin: 0 },
      { mode: "minutes", n: 5, kind: "leave", marginMin: 11 }, { mode: "minutes", n: 5, kind: "leave", fallbackWalkMin: 0 },
      { mode: "minutes", n: 5, kind: "leave", fallbackWalkMin: 61 }, { mode: "minutes", n: 5, kind: "leave", dynamicWalk: "yes" },
      { mode: "minutes", n: 121, kind: "leave" },
    ];
    for (const rule of bad) expect((await t.post({ p: payload, apns: apns(), rule })).status, JSON.stringify(rule)).toBe(400);
    const sub = { endpoint: "https://fcm.googleapis.com/fcm/send/x", keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) } };
    expect((await t.post({ p: payload, sub, rule: { mode: "hours", n: 5 } })).status).toBe(400);
    expect((await t.post({ p: payload, sub, rule: { mode: "stops", n: 3 } })).status).toBe(201);
    expect(t.saved()?.alerts.at(-1)?.rule).toEqual({ mode: "stops", n: 3 });
    t.advance(3000);
    const leave = { mode: "minutes", n: 9, kind: "leave", marginMin: 3, fallbackWalkMin: 6, dynamicWalk: true };
    expect((await t.post({ p: payload, sub, rule: leave })).status).toBe(201);
    expect(t.saved()?.alerts.at(-1)?.rule).toEqual(leave);
    t.advance(3000);
    expect((await t.post({ p: payload, sub })).status).toBe(201);
    expect(t.saved()?.alerts.at(-1)?.rule).toBeUndefined();
    t.advance(3000);
    const ok = await t.post({ p: payload, apns: apns(), rule: { mode: "minutes", n: 60, kind: "arrive", lateMin: null, window: { days: 1, startMin: 0, endMin: 1440 } } });
    expect(ok.status).toBe(201);
    expect(t.saved()?.alerts.at(-1)?.rule).toEqual({ mode: "minutes", n: 60, kind: "arrive", window: { days: 1, startMin: 0, endMin: 1440 } });
  });

  it("leave on web push: fires leave now once, sends one delayed update when the bus slips, and ends when it passes", async () => {
    const t = setup();
    const sub = { endpoint: "https://fcm.googleapis.com/fcm/send/x", keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) } };
    const rule = { mode: "minutes", n: 10, kind: "leave", marginMin: 3, fallbackWalkMin: 6, dynamicWalk: true };
    expect((await t.post({ p: payload, sub, rule })).status).toBe(201);
    t.live.vehicles = [bus("s3", 2.5, T0 + 35_000, { delay_s: 0 })];
    await t.poll();
    expect(t.pushed).toHaveLength(1);
    expect(t.pushed[0].data.title).toBe("Φύγε τώρα για το 622");
    expect(String(t.pushed[0].data.body)).toMatch(/^Για να είσαι στη στάση ΣΤΑΣΗ 4 πριν έρθει \(σε ~\d+′\)\.$/);
    expect(t.saved()?.alerts).toHaveLength(1);
    expect(t.saved()?.alerts[0].leaveSent).toMatchObject({ vehicleId: "v1", line: "622", delayedNotified: false });

    // A restart keeps the lock; the bus fell back, so its ETA slipped by over 3 minutes.
    const u = setup({ saved: t.saved(), t0: t.now() });
    u.live.vehicles = [bus("s2", 1.5, u.now() + 60_000)];
    await u.poll(60_000);
    expect(u.pushed).toHaveLength(1);
    expect(String(u.pushed[0].data.title)).toMatch(/^622: καθυστέρηση \+\d+′$/);
    expect(String(u.pushed[0].data.body)).toMatch(/^Πλησιάζει στη στάση Στάση 4 σε \d+′\.$/);
    expect(u.saved()?.alerts[0].leaveSent).toMatchObject({ delayedNotified: true });

    // Only once, across another restart.
    const v = setup({ saved: u.saved(), t0: u.now() });
    v.live.vehicles = [bus("s2", 1.5, v.now() + 40_000)];
    await v.poll(40_000);
    expect(v.pushed).toEqual([]);
    // Past the stop: the alert ends, and a later bus does not fire again.
    v.live.vehicles = [bus("s5", 4.5, v.now() + 40_000)];
    await v.poll(40_000);
    expect(v.saved()?.alerts).toEqual([]);
    v.live.vehicles = [bus("s4", 3.8, v.now() + 40_000, { id: "v2", trip_id: "t2" })];
    await v.poll(40_000);
    expect(v.pushed).toEqual([]);
    expect(v.saved()?.alerts).toEqual([]);
  });

  it("leave on web push: saves the locked variant and clears a missing bus after grace to fire the next one", async () => {
    const t = setup();
    const sub = { endpoint: "https://fcm.googleapis.com/fcm/send/x", keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) } };
    const rule = { mode: "minutes", n: 10, kind: "leave", marginMin: 3, fallbackWalkMin: 6, dynamicWalk: true };
    expect((await t.post({ p: payload, sub, rule })).status).toBe(201);
    t.live.vehicles = [bus("s3", 2.5, T0 + 35_000, { delay_s: 0 })];
    await t.poll();
    expect(t.pushed).toHaveLength(1);
    expect(t.saved()?.alerts[0].leaveSent).toMatchObject({ vehicleId: "v1", variant: "A", delayedNotified: false });

    // Missing for over 3 minutes: the lock clears and the next eligible bus fires leave now.
    const u = setup({ saved: t.saved(), t0: t.now() });
    u.live.vehicles = [bus("s3", 2.5, u.now() + 200_000, { id: "v2", trip_id: "t2", delay_s: 0 })];
    await u.poll(200_000);
    expect(u.pushed).toHaveLength(1);
    expect(u.pushed[0].data.title).toBe("Φύγε τώρα για το 622");
    expect(u.saved()?.alerts[0].leaveSent).toMatchObject({ vehicleId: "v2", variant: "A" });
  });

  it("leave on web push: a locked bus that switches variant clears the lock and another bus can fire", async () => {
    const t = setup();
    const sub = { endpoint: "https://fcm.googleapis.com/fcm/send/x", keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) } };
    const rule = { mode: "minutes", n: 10, kind: "leave", marginMin: 3, fallbackWalkMin: 6, dynamicWalk: true };
    expect((await t.post({ p: payload, sub, rule })).status).toBe(201);
    t.live.vehicles = [bus("s3", 2.5, T0 + 35_000, { delay_s: 0 })];
    await t.poll();
    expect(t.pushed).toHaveLength(1);

    t.live.vehicles = [
      bus("s3", 2.5, t.now() + 35_000, { variant: "B", delay_s: 0 }),
      bus("s3", 2.5, t.now() + 35_000, { id: "v2", trip_id: "t2", delay_s: 0 }),
    ];
    await t.poll();
    expect(t.pushed).toHaveLength(2);
    expect(t.pushed[1].data.title).toBe("Φύγε τώρα για το 622");
    expect(t.saved()?.alerts[0].leaveSent).toMatchObject({ vehicleId: "v2", variant: "A" });
  });

  it("leave on web push with everyBus: fires for every eligible bus once, without a lock", async () => {
    const t = setup();
    const sub = { endpoint: "https://fcm.googleapis.com/fcm/send/x", keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) } };
    const rule = { mode: "minutes", n: 10, kind: "leave", marginMin: 3, fallbackWalkMin: 6, dynamicWalk: true };
    expect((await t.post({ p: payload, sub, rule, everyBus: true })).status).toBe(201);
    t.live.vehicles = [
      bus("s3", 2.5, T0 + 35_000, { delay_s: 0 }),
      bus("s3", 2.5, T0 + 35_000, { id: "v2", trip_id: "t2", delay_s: 0 }),
    ];
    await t.poll();
    expect(t.pushed).toHaveLength(2);
    expect(t.pushed.every(p => p.data.title === "Φύγε τώρα για το 622")).toBe(true);
    expect(t.saved()?.alerts[0].leaveSent).toBeUndefined();
    t.live.vehicles = [
      bus("s3", 2.5, t.now() + 35_000, { delay_s: 0 }),
      bus("s3", 2.5, t.now() + 35_000, { id: "v2", trip_id: "t2", delay_s: 0 }),
    ];
    await t.poll();
    expect(t.pushed).toHaveLength(2);
  });

  it("leave on a multi-line alert keeps its lock on its own line while another line is polled", async () => {
    const ix2: TripIndex = { ...ix, l: { ...ix.l, "623": { A: [0, 1, 2, 3, 4, 5] } } };
    const p2 = encodeLeave(ix2, 6, 3, [
      { line: "622", variants: [{ id: "A", i: 4 }] },
      { line: "623", variants: [{ id: "A", i: 4 }] },
    ])!;
    const live623 = { vehicles: [] as object[] };
    let fail622 = false;
    const t = setup({ ix: ix2, moreLive: { "623": live623 }, fail: url => fail622 && url.endsWith("/v1/lines/622") });
    const sub = { endpoint: "https://fcm.googleapis.com/fcm/send/x", keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) } };
    expect((await t.post({ p: p2, sub })).status).toBe(201);
    t.live.vehicles = [bus("s3", 2.5, T0 + 35_000, { delay_s: 0 })];
    await t.poll();
    expect(t.pushed).toHaveLength(1);
    expect(t.saved()?.alerts[0].leaveSent).toMatchObject({ line: "622", vehicleId: "v1" });

    // Line 622 does not answer for over 3 minutes; a 623 poll must not clear the 622 lock or fire there.
    fail622 = true;
    t.live.vehicles = [];
    live623.vehicles = [bus("s3", 2.5, t.now() + 200_000, { id: "v2", trip_id: "t2", delay_s: 0 })];
    await t.poll(200_000);
    expect(t.pushed).toHaveLength(1);
    expect(t.saved()?.alerts[0].leaveSent).toMatchObject({ line: "622", vehicleId: "v1" });
  });

  it("leave from a Telegram link: confirms where to leave and sends the app's wording", async () => {
    const t = setup();
    const p = encodeLeave(ix, 6, 3, [{ line: "622", variants: [{ id: "A", i: 4 }] }])!;
    await t.bot.handle([{ update_id: 1, message: { chat: { id: 1, type: "private" }, text: `/start ${p}` } }]);
    await t.bot.flush();
    expect(t.tgSent.some(m => m.method === "sendMessage" && String(m.body.text).includes("Θα σου πούμε πότε να φύγεις για το 622"))).toBe(true);
    expect(t.saved()?.alerts[0]).toMatchObject({
      rule: { mode: "minutes", n: 9, kind: "leave", marginMin: 3, fallbackWalkMin: 6, dynamicWalk: true },
      spec: { kind: "leave", n: 9 },
    });
    t.live.vehicles = [bus("s3", 2.5, T0 + 35_000)];
    await t.poll();
    const msg = t.tgSent.filter(m => m.method === "sendMessage").at(-1)!;
    expect(String(msg.body.text)).toContain("Φύγε τώρα για το 622");
    expect(String(msg.body.text)).toContain("Για να είσαι στη στάση ΣΤΑΣΗ 4");
  });

  it("keeps the link's n stops and the old wording without a rule", async () => {
    const t = setup();
    await t.post({ p: payload, apns: apns() });
    expect(t.saved()?.alerts[0].rule).toBeUndefined();
    t.live.vehicles = [bus("s1", 0.5, T0 + 35_000)];   // 4 stops: past the link's 3
    await t.poll();
    expect(t.alerts()).toEqual([]);
    t.live.vehicles = [bus("s2", 1.5, t.now() + 35_000)];
    await t.poll();
    expect(msg(t.alerts()[0])).toEqual({ title: "Λεωφορείο", body: "🚌 Το 622 είναι 3 στάσεις πριν από ΣΤΑΣΗ 4 (καθυστέρηση 3′), σε ~13′." });
  });

  it("minutes: fires on the live time to the stop, not on the link's stops", async () => {
    const t = setup();
    await t.post({ p: payload, apns: apns(), rule: { mode: "minutes", n: 5 } });
    t.live.vehicles = [bus("s3", 2.5, T0 + 35_000)];   // 2 stops (inside the link's 3), but ~8 minutes
    await t.poll();
    expect(t.alerts()).toEqual([]);
    t.live.vehicles = [bus("s4", 3.5, t.now() + 35_000)];   // ~3 minutes
    await t.poll();
    expect(msg(t.alerts()[0])).toEqual({ title: "622 → ΣΤΑΣΗ 4", body: "Το 622 έρχεται: επόμενη στάση ΣΤΑΣΗ 4 (καθυστέρηση 3′)." });
    const u = setup();
    await u.post({ p: payload, apns: apns({ lang: "en" }), rule: { mode: "minutes", n: 20 } });
    u.live.vehicles = [bus("s1", 0.5, T0 + 35_000)];   // 4 stops (past the link's 3), ~19 minutes
    await u.poll();
    expect(msg(u.alerts()[0])).toEqual({ title: "622 → ΣΤΑΣΗ 4", body: "The 622 is 4 stops away from ΣΤΑΣΗ 4 (3 min late), in ~19 min." });
  });

  it("stops: fires within the rule's n stops, also more than the link's 7", async () => {
    const t = setup();
    await t.post({ p: payload, apns: apns(), rule: { mode: "stops", n: 10 } });
    t.live.vehicles = [bus("s1", 0.5, T0 + 35_000, { delay_s: 0 })];
    await t.poll();
    expect(msg(t.alerts()[0])).toEqual({ title: "622 → ΣΤΑΣΗ 4", body: "Το 622 είναι 4 στάσεις πριν από ΣΤΑΣΗ 4, σε ~19′." });
    const u = setup();
    await u.post({ p: payload, apns: apns(), rule: { mode: "stops", n: 1 } });
    u.live.vehicles = [bus("s3", 2.5, T0 + 35_000)];
    await u.poll();
    expect(u.alerts()).toEqual([]);
    u.live.vehicles = [bus("s4", 3.5, u.now() + 35_000)];
    await u.poll();
    expect(u.alerts()).toHaveLength(1);
  });

  it("keeps a rule's fired run from an older snapshot key when live data now has a trip_id", async () => {
    const t = setup();
    await t.post({ p: payload, apns: apns(), rule: { mode: "stops", n: 3 } });
    const st = t.saved()!;
    st.alerts[0].watch = { until: st.alerts[0].spec.until, fired: [["622|v1|A|4", T0 / 1000]] };
    const again = setup({ saved: st });
    again.live.vehicles = [bus("s2", 1.5, again.now() + 35_000)];
    await again.poll();
    expect(again.alerts()).toEqual([]);
    expect(again.saved()?.alerts[0].watch.fired.some(([k]) => k === "622|v1|4")).toBe(true);
  });

  it("clears old snapshot keys of another variant when a rule's run ends", async () => {
    const t = setup();
    await t.post({ p: payload, apns: apns(), rule: { mode: "stops", n: 3 } });
    const st = t.saved()!;
    st.alerts[0].spec.lines[0].variants.push({ id: "B", i: 4, name: "ΣΤΑΣΗ 4" });
    st.alerts[0].watch = { until: st.alerts[0].spec.until, fired: [["622|v1|B|4", T0 / 1000]] };
    const again = setup({ saved: st });
    again.live.vehicles = [bus("s5", 4.5, again.now() + 35_000)];
    await again.poll();
    expect(again.saved()?.alerts[0].watch.fired.some(([k]) => k === "622|v1|B|4")).toBe(false);
  });

  it("starts a rule's run again after the bus passed, but not on a noisy next stop", async () => {
    const t = setup();
    await t.post({ p: payload, apns: apns(), everyBus: true, rule: { mode: "stops", n: 3 } });
    t.live.vehicles = [bus("s2", 1.5, T0 + 35_000)];
    await t.poll();
    expect(t.alerts()).toHaveLength(1);
    // next_stop_id past the stop, GPS still before it: the same run stays fired.
    t.live.vehicles = [bus("s5", 1.5, t.now() + 35_000)];
    await t.poll();
    expect(t.alerts()).toHaveLength(1);
    // Both signals say past: the run ends, so a later pass before the stop alerts again.
    t.live.vehicles = [bus("s5", 4.5, t.now() + 35_000)];
    await t.poll();
    expect(t.alerts()).toHaveLength(1);
    t.live.vehicles = [bus("s2", 1.5, t.now() + 35_000)];
    await t.poll();
    expect(t.alerts()).toHaveLength(2);
  });

  it("leave with a Live Activity keeps the alert and card while the locked bus is still seen coming", async () => {
    const t = setup();
    await t.post({ p: payload, apns: apns({ la: LA }), rule: { mode: "minutes", n: 10, kind: "leave" } });
    t.live.vehicles = [bus("s3", 2.5, T0 + 35_000, { delay_s: 0 })];
    await t.poll();
    expect(t.alerts()).toHaveLength(1);
    expect(t.cards()).toHaveLength(1);
    for (let k = 0; k < 7; k++) {
      t.live.vehicles = [bus("s3", 2.5, t.now() + 35_000, { delay_s: 0 })];
      await t.poll();
    }
    expect(t.saved()?.alerts).toHaveLength(1);
    expect(t.cards().some(p => (p.payload as Aps).aps.event === "end")).toBe(false);
  });

  it("leave with lateMin warns once before leave now, then locks and stops warning", async () => {
    const t = setup();
    await t.post({ p: payload, apns: apns(), rule: { mode: "minutes", n: 10, kind: "leave", lateMin: 3 } });
    t.live.vehicles = [bus("s1", 0.5, T0 + 35_000)];   // ~19 min away, 3 min late
    await t.poll();
    expect(t.alerts().map(msg)).toEqual([{ title: "622 αργεί 3′", body: "Για τη στάση ΣΤΑΣΗ 4: φτάνει σε ~19′ (4 στάσεις)." }]);
    expect(t.saved()?.alerts[0].leaveSent).toBeUndefined();
    // The warning is once per bus, not once per poll.
    t.live.vehicles = [bus("s1", 0.5, t.now() + 35_000)];
    await t.poll();
    expect(t.alerts()).toHaveLength(1);
    // Within the leave window the bus fires leave now and locks; no repeated late warning, and none after.
    t.live.vehicles = [bus("s3", 2.5, t.now() + 35_000)];
    await t.poll();
    expect(t.alerts().map(msg).at(-1)).toEqual({ title: "Φύγε τώρα για το 622", body: "Για να είσαι στη στάση ΣΤΑΣΗ 4 πριν έρθει (σε ~8′)." });
    expect(t.saved()?.alerts[0].leaveSent).toMatchObject({ vehicleId: "v1" });
    t.live.vehicles = [v2("s2", 1.5, t.now() + 35_000, { delay_s: 600 })];
    await t.poll();
    expect(t.alerts()).toHaveLength(2);
  });

  it("leave on web push with lateMin sends the app's delay wording before leave now", async () => {
    const t = setup();
    const sub = { endpoint: "https://fcm.googleapis.com/fcm/send/x", keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) } };
    const rule = { mode: "minutes", n: 10, kind: "leave", marginMin: 3, fallbackWalkMin: 6, dynamicWalk: true, lateMin: 3 };
    expect((await t.post({ p: payload, sub, rule })).status).toBe(201);
    t.live.vehicles = [bus("s1", 0.5, T0 + 35_000)];
    await t.poll();
    expect(t.pushed.map(p => [p.data.title, p.data.body])).toEqual([["622 αργεί 3′", "Για τη στάση ΣΤΑΣΗ 4: φτάνει σε ~19′ (4 στάσεις)."]]);
    t.live.vehicles = [bus("s3", 2.5, t.now() + 35_000)];
    await t.poll();
    expect(t.pushed.map(p => p.data.title)).toEqual(["622 αργεί 3′", "Φύγε τώρα για το 622"]);
  });

  it("leave: says leave now, in Greek and in English", async () => {
    for (const [lang, want] of [
      ["el", { title: "Φύγε τώρα για το 622", body: "Για να είσαι στη στάση ΣΤΑΣΗ 4 πριν έρθει (σε ~8′)." }],
      ["en", { title: "Leave now for the 622", body: "To be at ΣΤΑΣΗ 4 before it arrives (in ~8 min)." }],
    ] as const) {
      const t = setup();
      await t.post({ p: payload, apns: apns({ lang }), rule: { mode: "minutes", n: 10, kind: "leave" } });
      t.live.vehicles = [bus("s3", 2.5, T0 + 35_000)];
      await t.poll();
      expect(t.alerts().map(msg)).toEqual([want]);
    }
  });

  it("lateMin: warns once within the hour, neither ends nor locks the first bus, and stops once locked", async () => {
    const t = setup();
    await t.post({ p: payload, apns: apns({ la: LA }), rule: { mode: "stops", n: 1, lateMin: 3 } });
    t.live.vehicles = [bus("s1", 0.5, T0 + 35_000, SLOW)];   // 3 min late, but over an hour away
    await t.poll();
    expect(t.alerts()).toEqual([]);
    t.live.vehicles = [bus("s1", 0.5, t.now() + 35_000)];    // ~19 minutes away
    await t.poll();
    expect(t.alerts().map(msg)).toEqual([{ title: "622 αργεί 3′", body: "Για τη στάση ΣΤΑΣΗ 4: φτάνει σε ~19′ (4 στάσεις)." }]);
    expect(t.saved()?.alerts[0].hit).toBeUndefined();        // a warning: no bus followed
    t.live.vehicles = [bus("s2", 1.5, t.now() + 35_000)];
    await t.poll();
    expect(t.alerts()).toHaveLength(1);                      // once per trip
    t.live.vehicles = [bus("s4", 3.5, t.now() + 35_000)];
    await t.poll();
    expect(msg(t.alerts()[1]).title).toBe("622 → ΣΤΑΣΗ 4");
    expect(t.saved()?.alerts[0].hit?.vehicle).toBe("v1");
    t.live.vehicles = [bus("s4", 3.5, t.now() + 35_000), v2("s2", 1.5, t.now() + 35_000, { delay_s: 600 })];
    await t.poll();
    expect(t.alerts()).toHaveLength(2);                      // locked: no more warnings
    // Without a card, a warning does not end the alert either; in English.
    const u = setup();
    await u.post({ p: payload, apns: apns({ lang: "en" }), rule: { mode: "stops", n: 1, lateMin: 2 } });
    u.live.vehicles = [bus("s3", 2.5, T0 + 35_000)];
    await u.poll();
    expect(u.alerts().map(msg)).toEqual([{ title: "622 is running 3 min late", body: "For ΣΤΑΣΗ 4: arrives in ~8 min (2 stops)." }]);
    expect(u.saved()?.alerts).toHaveLength(1);
    const again = setup({ saved: u.saved(), t0: u.now() });   // the warning stays sent across a restart
    again.live.vehicles = [bus("s3", 2.5, again.now() + 35_000)];
    await again.poll();
    expect(again.alerts()).toEqual([]);
  });

  it("first bus in minutes picks the soonest, in stops the fewest stops", async () => {
    for (const [mode, n, want] of [["minutes", 30, "v1"], ["stops", 5, "v2"]] as const) {
      const t = setup();
      await t.post({ p: payload, apns: apns({ la: LA }), rule: { mode, n } });
      t.live.vehicles = [v2("s3", 2.5, T0 + 35_000, SLOW), bus("s2", 1.5, T0 + 35_000)];   // v2: 2 stops, ~28′; v1: 3 stops, ~13′
      await t.poll();
      expect(t.alerts().map(opened), mode).toEqual([want]);
      expect(t.saved()?.alerts[0].hit?.vehicle).toBe(want);
    }
  });
});

describe("Bot APNs alerts: the rule's exact window", () => {
  const rule = (startMin: number, endMin: number) => ({ mode: "stops", n: 3, window: { days: 127, startMin, endMin } });

  it("makes a one-off link recurring on a 16-hour window, fires in it, sleeps outside, and survives new data and a restart", async () => {
    const t = setup();
    const r = await t.post({ p: payload, apns: apns(), rule: rule(360, 1320) });   // 06:00-22:00
    expect(r).toEqual({ status: 201, body: { id: expect.stringMatching(/^[0-9a-f]{32}$/), until: null } });
    const a = t.saved()!.alerts[0];
    expect(a.rep).toEqual({ days: 127, start: 360, len: 960 });
    expect(a.spec.until).toBe(T0 / 1000 + 12 * 3600);         // 22:00 today
    t.live.vehicles = [bus("s2", 1.5, T0 + 35_000)];
    await t.poll();
    expect(t.alerts()).toHaveLength(1);                       // in the window: fires, and rests (no card)
    expect(t.saved()?.alerts).toHaveLength(1);
    // New stop data with the same stops: the alert is carried over, then the bot restarts.
    const saved = structuredClone(t.saved()!);
    saved.alerts[0].ver = "2026-01-01";
    const again = setup({ saved, t0: T0 + 13 * 3600_000 });   // 23:00: outside
    again.live.vehicles = [bus("s2", 1.5, again.now())];
    await again.poll(0);
    expect(again.alerts()).toEqual([]);
    expect(again.saved()?.alerts[0]).toMatchObject({ ver: ix.v, rule: rule(360, 1320), rep: { days: 127, start: 360, len: 960 } });
    const next = T0 + 21 * 3600_000;                          // Friday 07:00
    again.live.vehicles = [bus("s2", 1.5, next)];
    await again.poll(next - again.now());
    expect(again.alerts().map(msg)).toEqual([{ title: "622 → ΣΤΑΣΗ 4", body: "Το 622 είναι 3 στάσεις πριν από ΣΤΑΣΗ 4 (καθυστέρηση 3′), σε ~13′." }]);
  });

  it("keeps a 23:55-23:59 window that a link cannot carry", async () => {
    const t0 = T0 + (13 * 60 + 56) * 60_000;                  // Thursday 23:56
    const t = setup({ t0 });
    expect(((await t.post({ p: payload, apns: apns(), rule: rule(1435, 1439), everyBus: true })).body as { until: unknown }).until).toBeNull();
    expect(t.saved()?.alerts[0]).toMatchObject({ rep: { days: 127, start: 1435, len: 4 }, spec: { until: t0 / 1000 + 3 * 60 } });
    t.live.vehicles = [bus("s2", 1.5, t0 + 35_000)];
    await t.poll();
    expect(t.alerts()).toHaveLength(1);
    t.live.vehicles = [v2("s2", 1.5, t0 + 3.5 * 60_000)];
    await t.poll(3.5 * 60_000 - 35_000);                      // 23:59:30: the window is over
    expect(t.alerts()).toHaveLength(1);
    const again = setup({ saved: t.saved(), t0: t0 + 24 * 3600_000 });   // Friday 23:56
    again.live.vehicles = [v2("s2", 1.5, again.now())];
    await again.poll(0);
    expect(again.alerts().map(opened)).toEqual(["v2"]);
  });
});

describe("Bot.check per-snapshot projection caching", () => {
  afterEach(() => vi.restoreAllMocks());

  it("projects each vehicle at most once per snapshot across multiple alerts and Live Activities", async () => {
    const t = setup();
    const tok = (hex: string) => hex.repeat(32);
    const laTok = (hex: string) => hex.repeat(40);
    const leaveP = encodeLeave(ix, 15, 5, [{ line: "622", variants: [{ id: "A", i: 4 }] }])!;
    // Register 5 alerts on line 622: rule (minutes), rule (stops), leave (firing + non-firing), all with Live Activities.
    for (const body of [
      { p: payload, apns: { token: tok("11"), env: "sandbox", la: laTok("a1") }, rule: { mode: "minutes", n: 20 } },
      { p: payload, apns: { token: tok("22"), env: "sandbox", la: laTok("a2") }, rule: { mode: "minutes", n: 25, lateMin: 2 } },
      { p: payload, apns: { token: tok("33"), env: "sandbox", la: laTok("a3") }, rule: { mode: "stops", n: 3 } },
      { p: leaveP, apns: { token: tok("44"), env: "sandbox", la: laTok("a4") }, rule: { mode: "minutes", n: 20, kind: "leave" } },
      { p: leaveP, apns: { token: tok("55"), env: "sandbox", la: laTok("a5") }, rule: { mode: "minutes", n: 2, kind: "leave" } },
    ]) {
      expect((await t.post(body)).status).toBe(201);
    }

    const spy = vi.spyOn(predict, "projectCandidates");
    const t1 = t.now() + 35_000;
    t.live.vehicles = [
      bus("s2", 1.5, t1, { id: "v1" }),
      bus("s1", 0.5, t1, { id: "v2" }),
      bus("s3", 2.5, t1, { id: "v3" }),
    ];
    await t.poll();
    // 3 vehicles projected at most once each despite 5 alerts + Live Activity updates.
    expect(spy).toHaveBeenCalledTimes(3);
    // Alerts 1-4 fired (alert 2 also sends a late warning); leave alert 5 has not fired so 4 cards update.
    expect(t.alerts().length).toBeGreaterThanOrEqual(4);
    expect(t.cards()).toHaveLength(4);

    // Next poll with fresh positions evicts the old snapshot cache and projects each vehicle once again.
    spy.mockClear();
    const t2 = t.now() + 35_000;
    t.live.vehicles = [
      bus("s3", 2.6, t2, { id: "v1" }),
      bus("s2", 1.6, t2, { id: "v2" }),
      bus("s4", 3.6, t2, { id: "v3" }),
    ];
    await t.poll();
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it("reuses cached projections of unchanged lines during multi-line Live Activity updates", async () => {
    const multiIx: TripIndex = {
      v: "2026-07-08",
      s: stops.map((_, k) => [`ΣΤΑΣΗ ${k}`, 38, 23.7]),
      l: { "622": { A: [0, 1, 2, 3, 4, 5] }, "040": { A: [0, 1, 2, 3, 4, 5] } },
    };
    const multiPayload = encodeAlert(multiIx, 3, [
      { line: "622", variants: [{ id: "A", i: 4 }] },
      { line: "040", variants: [{ id: "A", i: 4 }] },
    ])!;
    let fail040 = false;
    const moreLive: Record<string, { vehicles: object[] }> = { "040": { vehicles: [] } };
    const t = setup({ ix: multiIx, moreLive, fail: url => fail040 && url.endsWith("/v1/lines/040") });
    const tok = (hex: string) => hex.repeat(32);
    const laTok = (hex: string) => hex.repeat(40);
    for (const [dt, la] of [["66", "b1"], ["77", "b2"], ["88", "b3"]]) {
      expect((await t.post({ p: multiPayload, apns: { token: tok(dt), env: "sandbox", la: laTok(la) }, rule: { mode: "minutes", n: 2 } })).status).toBe(201);
    }

    const spy = vi.spyOn(predict, "projectCandidates");
    const t1 = t.now() + 35_000;
    t.live.vehicles = [bus("s1", 0.5, t1, { id: "v622" })];
    moreLive["040"].vehicles = [bus("s3", 2.5, t1, { id: "v040" })];
    await t.poll();
    // 1 vehicle on 622 + 1 vehicle on 040 = 2 projections total across 3 multi-line alerts and their cards.
    expect(spy).toHaveBeenCalledTimes(2);
    const lastCard = t.cards()[t.cards().length - 1];
    expect((lastCard.payload as Aps).aps["content-state"].title).toBe("040 · Στάση 4 σε 8′");

    // On the next poll, only 622 updates while 040 fails; updateCard reads both lines from lastLive
    // and must project only 622's vehicle (0 projections for unchanged 040).
    spy.mockClear();
    fail040 = true;
    const t2 = t.now() + 35_000;
    t.live.vehicles = [bus("s2", 1.5, t2, { id: "v622" })];
    await t.poll();
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe("Bot APNs queue priority and bounded pool", () => {
  const hex = (prefix: string, k: number, len = 64) => `${prefix}${k.toString(16).padStart(len - prefix.length, "0")}`;

  it("delivers priority-10 arrival alerts ahead of queued priority-5 Live Activity updates", async () => {
    let now = T0;
    const live: { vehicles: object[] } = { vehicles: [] };
    const sent: ApnsPush[] = [];
    const bot = new Bot({
      urls: URLS, now: () => now, sleep: async () => {}, save: () => {},
      concurrency: 1,
      tg: async () => ({ ok: true }),
      push: async () => 201,
      apns: async (p) => {
        sent.push(JSON.parse(JSON.stringify(p)));
        await new Promise(r => setTimeout(r, 1));
        return { status: 200 };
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
    // Register 8 alerts with Live Activities (rule: 1 stop, so they won't fire at 3 stops — only queue priority-5 updates).
    for (let k = 0; k < 8; k++) {
      const r = await bot.web({ method: "POST", path: "/alerts", body: {
        p: payload, apns: { token: hex("aa", k), env: "sandbox", la: hex("bb", k, 80) }, rule: { mode: "stops", n: 1 },
      } });
      expect(r.status).toBe(201);
    }
    // Register 1 arrival alert AFTER the Live Activity alerts (fires at 3 stops, priority-10).
    const hitToken = hex("cc", 99);
    expect((await bot.web({ method: "POST", path: "/alerts", body: {
      p: payload, apns: { token: hitToken, env: "sandbox" },
    } })).status).toBe(201);

    now += 35_000;
    live.vehicles = [bus("s2", 1.5, now)];
    await bot.tick();
    await bot.flush();

    expect(sent).toHaveLength(9);
    expect(sent[0]).toMatchObject({ token: hitToken, type: "alert", priority: 10 });
    expect(sent.slice(1).every(p => p.type === "liveactivity" && p.priority === 5)).toBe(true);
  });

  it("multiplexes APNs sends concurrently up to the default 16-worker pool limit", async () => {
    let now = T0;
    const live: { vehicles: object[] } = { vehicles: [] };
    let inFlight = 0, maxInFlight = 0, count = 0;
    const bot = new Bot({
      urls: URLS, now: () => now, sleep: async () => {}, save: () => {},
      tg: async () => ({ ok: true }),
      push: async () => 201,
      apns: async () => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        count++;
        await new Promise(r => setTimeout(r, 15));
        inFlight--;
        return { status: 200 };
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
    for (let k = 0; k < 32; k++) {
      const r = await bot.web({ method: "POST", path: "/alerts", body: {
        p: payload, apns: { token: hex("11", k), env: "sandbox", la: hex("22", k, 80) }, rule: { mode: "stops", n: 1 },
      } });
      expect(r.status).toBe(201);
    }
    now += 35_000;
    live.vehicles = [bus("s2", 1.5, now)];
    await bot.tick();
    await bot.flush();

    expect(count).toBe(32);
    expect(maxInFlight).toBe(16);
  });

  it("drops queued priority-5 Live Activity updates for the same token when endCard queues an end push", async () => {
    const t = setup();
    const { body } = await t.post({ p: payload, apns: apns({ la: LA }), rule: { mode: "stops", n: 1 } });
    const id = (body as { id: string }).id;
    t.advance(35_000);
    t.live.vehicles = [bus("s2", 1.5, t.now())];
    await t.bot.tick();   // enqueues priority-5 update without flushing yet
    expect((await t.bot.web({ method: "DELETE", path: `/alerts/${id}`, body: null })).status).toBe(204);
    await t.bot.flush();

    expect(t.cards()).toHaveLength(1);
    expect(t.cards()[0]).toMatchObject({ token: LA, type: "liveactivity", priority: 10 });
    expect((t.cards()[0].payload as Aps).aps.event).toBe("end");
  });
});
