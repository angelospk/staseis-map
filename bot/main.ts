// Runs @oasa_bus_bot (bot.ts) with Telegram long polling, plain fetch and a state file. Built to one file
// for node 22 (`bun run bot:build` → dist-bot/oasa-bus-bot.mjs); deployed by bot/deploy.sh.
//
// Env: TELEGRAM_TOKEN (required), STATE_DIR (default ~/.local/state/oasa-bus-bot), and the data URLs
// TRIPS_URL, STATIC_BASE, API_BASE. Never log the token: it is in every Telegram URL.
// Thessaloniki: a second bot with its own state file and data, from its own atrt instance (THESS_API_BASE,
// which serves its static/v1 too) and the map's THESS_TRIPS_URL; never OASTH itself.
// citybus.gr cities (bot/cities.ts): one bot each, with its own state file, from the one staseis-rt
// instance (CITYBUS_API_BASE) and the map's trips-<slug>.json (MAP_BASE).
// Telegram (web#56): one getUpdates loop; bot/router.ts hands each update to its city's bot (router.json
// keeps the offset and each chat's city). Every city sends through one gate: about 25 messages a second in all.
// Web push (off without the keys): VAPID_PUBLIC, VAPID_PRIVATE (`npx web-push generate-vapid-keys`),
// PUSH_PORT (default 8188, on 127.0.0.1 behind the Cloudflare tunnel), ORIGINS (default the map's: staseis.gr and the old bus.haroldpoi.dev).
// APNs for the iPhone app (web#82, bot/apns.ts; off without them): APNS_KEY_PATH (the .p8 file) or APNS_KEY_P8,
// APNS_KEY_ID, APNS_TEAM_ID. It is served on the same port; the port is up when either web push or APNs is set up.

import { createServer, type Server } from "node:http";
import { mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import webpush from "web-push";
import { apnsFromEnv } from "./apns";
import { byCity, pushApi } from "./http";
import { DisruptionPush, disruptionPath, validDisruptionState, type DisruptionState } from "./disruptions";
import { loadAccents } from "../src/lib/nearby";
import { CITYBUS, citybusUrls } from "./cities";
import { Bot, type BotState, type Fetched, type PushSub, type TgResult } from "./bot";
import { createJsonStore } from "./persist";
import { Router, type RouterState } from "./router";

const token = process.env.TELEGRAM_TOKEN?.trim();
if (!token) {
  console.error("TELEGRAM_TOKEN is not set");
  process.exit(2);
}
const dir = process.env.STATE_DIR || join(homedir(), ".local/state/oasa-bus-bot");
const file = join(dir, "state.json");
mkdirSync(dir, { recursive: true, mode: 0o700 });

function load<T = BotState>(f: string): T | undefined {
  try { return JSON.parse(readFileSync(f, "utf8")); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    // A JSON parse error can include private file contents.
    throw new Error(`Cannot read bot state at ${f}`);
  }
}

// Written whole and renamed asynchronously per file: a crash leaves the old file or the new one, never half of one.
const store = createJsonStore();
const saver = (f: string) => store.saver(f);

async function tg(method: string, body: Record<string, unknown>): Promise<TgResult> {
  try {
    const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(method === "getUpdates" ? 65_000 : 15_000),
    });
    return (await r.json()) as TgResult;
  } catch {
    return { ok: false };
  }
}

async function get(url: string): Promise<Fetched> {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(15_000), headers: { "user-agent": "oasa-bus-bot (+https://bus.haroldpoi.dev)" } });
    let body: unknown = null;
    try { body = await r.json(); } catch { /* an error page */ }
    const date = Date.parse(r.headers.get("date") ?? "");
    return Number.isFinite(date) ? { status: r.status, body, date } : { status: r.status, body };
  } catch {
    return { status: 0, body: null };
  }
}

const vapid = { pub: process.env.VAPID_PUBLIC?.trim(), priv: process.env.VAPID_PRIVATE?.trim() };
if (vapid.pub && vapid.priv) webpush.setVapidDetails("https://bus.haroldpoi.dev", vapid.pub, vapid.priv);

// TTL 2 min: a late "the bus is coming" is worse than none.
async function push(sub: PushSub, data: string): Promise<number> {
  if (!vapid.pub) return 0;
  try {
    return (await webpush.sendNotification(sub, data, { TTL: 120, urgency: "high", timeout: 15_000 })).statusCode;
  } catch (e) {
    return (e as { statusCode?: number }).statusCode ?? 0;
  }
}

const apns = apnsFromEnv() ?? undefined;
if (apns) void loadAccents();   // the Live Activity's stop names in title case with their accents
else console.log("apns off: no APNS_KEY_ID, APNS_TEAM_ID and key");

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

// Sends of all cities one after the other, 40 ms apart (getUpdates does not wait here).
let gate: Promise<unknown> = Promise.resolve();
function send(method: string, body: Record<string, unknown>): Promise<TgResult> {
  const r = gate.then(() => tg(method, body));
  gate = r.then(() => sleep(40));
  return r;
}
const strip = (s: string) => s.replace(/\/+$/, "");

const athensApi = strip(process.env.API_BASE || "https://transit.haroldpoi.dev");
const disruptionFile = join(dir, "line-disruptions.json");
function loadDisruptions() {
  try {
    const state = load<DisruptionState>(disruptionFile);
    if (state !== undefined && !validDisruptionState(state)) throw new Error("invalid state");
    return new DisruptionPush({
      now: () => Math.floor(Date.now() / 1000), apns, save: saver(disruptionFile),
      get: () => get(athensApi + "/v2/alerts"),
    }, state);
  } catch {
    // Leave the file untouched and keep existing city alerts available.
    console.error("Cannot load line-disruptions.json; favourite-line notices disabled");
    return null;
  }
}
const disruptions = loadDisruptions();

const bot = new Bot({
  urls: {
    trips: process.env.TRIPS_URL || "https://bus.haroldpoi.dev/trips.json",
    static: strip(process.env.STATIC_BASE || "https://angelospk.github.io/staseis-rt/static/v1"),
    api: athensApi,
  },
  now: Date.now, sleep, save: saver(file), tg: send, get, push, apns, city: "athens",
  apiFor: slug => {
    if (slug === "thessaloniki") return thessApi;
    const c = CITYBUS.find(c => c.slug === slug);
    return c && citybusUrls(cityApi, mapBase, c).api;
  },
}, load(file));

const thessFile = join(dir, "state-thessaloniki.json");
const thessApi = strip(process.env.THESS_API_BASE || "https://transit-thess.haroldpoi.dev");
const thess = new Bot({
  urls: { trips: process.env.THESS_TRIPS_URL || "https://staseis.gr/trips-thessaloniki.json", static: `${thessApi}/static/v1`, api: thessApi },
  agency: "ΟΣΕΘ", prefix: "skg", now: Date.now, sleep, save: saver(thessFile), tg: send, get, push, apns, city: "thessaloniki",
}, load(thessFile));
const cityApi = process.env.CITYBUS_API_BASE || "https://staseis-rt.haroldpoi.dev";
const mapBase = process.env.MAP_BASE || "https://staseis.gr";
const citybus = CITYBUS.map((c): [string, Bot] => {
  const f = join(dir, `state-${c.slug}.json`);
  return [c.slug, new Bot({ urls: citybusUrls(cityApi, mapBase, c), agency: "Αστικού ΚΤΕΛ", prefix: c.code, now: Date.now, sleep,
    save: saver(f), tg: send, get, push, apns, city: c.slug }, load(f))];
});
const cities: [string, Bot][] = [["athens", bot], ["thessaloniki", thess], ...citybus];
const bots = cities.map(([, b]) => b);
const flushAll = () => { for (const b of bots) void b.flush(); };

const routerFile = join(dir, "router.json");
const router = new Router({
  cities: [{ code: "ath", name: "Αθήνα", bot }, { code: "skg", name: "Θεσσαλονίκη", bot: thess },
    ...CITYBUS.map((c, k) => ({ code: c.code, name: c.name, bot: citybus[k][1] }))],
  save: saver(routerFile),
}, load<RouterState>(routerFile), bot.offset);   // the first start: on from the Athens bot's offset

const ORIGINS = (process.env.ORIGINS || "https://staseis.gr,https://bus.haroldpoi.dev").split(",").map(s => s.trim());
const webPush = !!(vapid.pub && vapid.priv);
if (!webPush) console.log("web push off: no VAPID keys");
const cityWeb = byCity(Object.fromEntries(cities), "athens");
let server: Server | null = null;
if (webPush || apns) {
  server = createServer(pushApi({ async web(req) {
    if (req.path === disruptionPath) return disruptions?.web(req) ?? { status: 503 };
    return cityWeb.web(req);
  } }, { key: webPush ? vapid.pub : undefined, origins: ORIGINS }, flushAll))
    .listen(Number(process.env.PUSH_PORT) || 8188, "127.0.0.1");
}

let shuttingDown = false;
let handling: Promise<void> = Promise.resolve();

async function updates() {
  while (!shuttingDown) {
    const r = await tg("getUpdates", { offset: router.offset, timeout: 50, allowed_updates: ["message", "callback_query"] });
    if (shuttingDown) break;
    if (r.ok && Array.isArray(r.result)) {
      handling = router.handle(r.result);
      await handling;
      flushAll();
    } else {
      console.error(`getUpdates: ${r.error_code ?? "network"}`);
      await sleep(r.error_code === 401 ? 600_000 : 5000);   // 401: wrong token
    }
  }
}

const timers: ReturnType<typeof setInterval>[] = [];
const active = new Set<Promise<void>>();
function hold(p: Promise<void>): Promise<void> {
  active.add(p);
  void p.then(() => { active.delete(p); });
  return p;
}

// One gate per city: a slow city does not pause the other.
for (const [name, b] of cities) {
  let ticking = false;
  timers.push(setInterval(() => {
    if (ticking || shuttingDown) return;
    ticking = true;
    // Sending runs apart from the tick: a slow send or a Telegram wait must not pause polling.
    hold(b.tick().catch(e => console.error(`tick ${name}:`, (e as Error).message)).finally(() => {
      ticking = false;
      void b.flush();
    }));
  }, 1000));
}

// Rail stops on their own gate: a slow /v2 board does not pause the bus lines.
let railTicking = false;
timers.push(setInterval(() => {
  if (railTicking || shuttingDown) return;
  railTicking = true;
  hold(bot.tickRails().catch(e => console.error("rail tick:", (e as Error).message)).finally(() => {
    railTicking = false;
    void bot.flush();
  }));
}, 1000));

timers.push(setInterval(() => {
  if (shuttingDown) return;
  const p = disruptions?.tick().catch(e => console.error("disruption tick:", (e as Error).message));
  if (p) hold(p);
}, 1000));

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const t of timers) clearInterval(t);
  if (server) {
    const closed = new Promise<void>(resolve => server!.close(() => resolve()));
    server.closeIdleConnections();
    await closed;
  }
  await handling.catch(() => {});
  // Let in-flight broadcasts finish (and commit their delivery outcomes) before exiting: an unsent
  // reserved notification must not stay marked delivered across a restart.
  await Promise.all([...active]);
  await Promise.all(bots.map(b => b.flush()));
  await store.drain();
  process.exit(0);
}

process.on("SIGTERM", () => { void shutdown(); });
process.on("SIGINT", () => { void shutdown(); });

console.log(`oasa-bus-bot started, ${cities.length} cities, state in ${dir}`);
bot.init();
void updates();
