// @oasa_bus_bot: stop alerts in Telegram or as web push, no account. The page's 🔔 gives a link with the lines, variants
// and boarding stops (src/lib/tglink.ts); the bot watches those lines' live data and writes when a bus
// is within n stops (src/lib/alerts.ts, the page's rule). One-off: an alert ends after 2 hours.
// Recurring (a "2" link, Telegram or web push): on the chosen weekdays and times (Athens) it watches for the length of
// the window and sleeps otherwise; it never expires. A new OASA data version carries it over when its stops
// are still there (same line, variant and stop name), else ends it.
// Web push: the page sends the same link with its push subscription and everyBus (POST /alerts, see web()).
// APNs (web#82): the iPhone app sends the same link with its device token ({apns}); a hit goes out as an alert
// push, and with a Live Activity token (apns.la) every poll of the line updates the lock screen card (bot/apns.ts).
// An iPhone alert is for the first bus unless the app sends everyBus: true. Its first hit sends one push; without
// a Live Activity the alert is then done, with one the card follows that bus only (hit) until it passes the stop,
// is not seen coming for 3 minutes, or 20 minutes went by. Then a one-off alert goes, and a recurring one rests
// until the end of today's window (doneUntil). The app may also send until (Unix s, 1 minute to 12 hours away).
// The app (v3) may send its own rule: n minutes or n stops, "leave now", delay warnings, and an exact window that makes
// the alert recurring (ApnsRule, ruleCheck); without it the link's n stops and wording hold, as before.
// Rail alerts (metro, tram, suburban, src/lib/railAlerts.ts): the same endpoint with {rail, sub}; they watch a
// stop's /v2 board instead of the lines, and are kept apart from the bus alerts. In Telegram: the page posts
// {rail, tg: true} and gets a start payload ("r" + a random code, 15 minutes, in memory only); /start with it
// makes the alert of that chat.
// Design: docs/superpowers/specs/2026-10-07-stop-alerts-design.md (options B and C). IO comes in through
// BotDeps, so the logic runs in tests; bot/main.ts wires it to Telegram and the network.
//
// Delivery is at most once: state (alerts, fired trips, update offset) is saved before messages go out,
// and nothing goes out when the save fails. The update offset is saved only with what the updates
// changed: a crash in between gets the updates again from Telegram.

import { alertKey, AlertWatch, alertTitle, approaching, hitText, legacyAlertKeys, MAX_FIX_AGE_S, pastStop, type AlertSpec } from "../src/lib/alerts";
import { projectVehicle, stopEtaAt, type ProjectedCandidate } from "../src/lib/eta";
import type { ApnsEnv, ApnsPush, ApnsSend } from "./apns";
import { cardState, changedText, endState, hitAlert, passedState, pushTitle, ruleHitAlert, type CardBus, type CardState, type Lang, type RuleHit } from "./apnsCard";
import { alertHitWording } from "../src/lib/alerts";
import { leaveDelaySlipS } from "../src/lib/leave";
import { titleCase } from "../src/lib/nearby";
import { clock } from "../src/lib/format";
import { walkUrl } from "../src/lib/maps";
import { changesText } from "../src/lib/plan";
import { railCheck, railHitText, railNoneText, type RailSpec } from "../src/lib/railAlerts";
import { alertLinesAt, arrivalGroups, headTo, linesAt, stopIndex, timeText, twins, type StopBoard } from "../src/lib/stops";
import { decodeAlert, encodeAlert, type Rep } from "../src/lib/tglink";
import type { Place, TripIndex } from "../src/lib/trip";
import type { LineLive, LineStatic } from "../src/lib/types";
import { fold } from "../src/lib/search";
import { headsignName, type V2Arrival, type V2Stop } from "../src/lib/v2";

export interface Fetched { status: number; body: unknown; date?: number }   // date: server time (ms)
export interface TgResult { ok: boolean; result?: unknown; error_code?: number; parameters?: { retry_after?: number } }
export interface BotDeps {
  urls: { trips: string; static: string; api: string };
  agency?: string;   // the bus operator the messages name (default ΟΑΣΑ: Athens)
  prefix?: string;   // Telegram: the city's code before its buttons' data ("pat:b:…", bot/router.ts); none for Athens
  now(): number;
  sleep(ms: number): Promise<void>;
  save(s: BotState): void | Promise<void>;
  tg(method: string, body: Record<string, unknown>): Promise<TgResult>;
  push(sub: PushSub, data: string): Promise<number>;   // the push service's HTTP status, 0 if unreachable
  apns?: ApnsSend;   // the iPhone app's pushes; none: APNs is not set up, and an apns alert is refused
  concurrency?: number;   // max concurrent Web Push / APNs sends per lane (default 16)
  city?: string;     // the city's slug in the app's open payload (default athens)
  apiFor?(city: string): string | undefined;   // another city's API, to check its shared trips
  get(url: string): Promise<Fetched>;
}
// A browser's push subscription (PushSubscription.toJSON()): all the bot keeps of the device.
export interface PushSub { endpoint: string; keys: { p256dh: string; auth: string } }
// The iPhone app's device (web#82): its APNs device token, the Live Activity's push token, its language.
export interface ApnsTarget { token: string; env: ApnsEnv; la?: string; lang: Lang }
// To one Telegram chat, one push subscription or one iPhone.
export interface SavedAlert {
  id: string; chat?: number; push?: PushSub; apns?: ApnsTarget; ver: string; spec: AlertSpec; label: string;
  rep?: Rep;   // recurring: spec.until is the end of the current window (or of the last one)
  watch: ReturnType<AlertWatch["snapshot"]>;
  everyBus?: boolean;   // push and iPhone: true fires for every bus; else the first bus ends the alert (hit)
  hit?: TrackedBus;      // iPhone, first bus: the bus that fired, followed until it passes (times Unix s)
  doneUntil?: number;   // recurring: done for the window that ends then (its spec.until)
  rule?: ApnsRule;      // iPhone v3: the app's own rule (minutes or stops, leave, delay, window); none: the link's n stops
  leaveSent?: LeaveSent; // leave: the first bus that fired (leave now), followed for one delayed update
}
// Leave: the locked bus, its variant and initial ETA (Unix s when it fired); seenAt: when it was last seen
// coming; delayedNotified: the quiet update went out.
export interface LeaveSent {
  vehicleId: string; line: string; variant: string; etaS: number; atS: number; seenAt?: number; delayedNotified: boolean;
}
// The app's alert rule (lib/core/rules.dart): fire n minutes or n stops before the stop, as "arrive" or "leave now",
// and a delay warning when the bus runs lateMin minutes late. window: its exact recurring window (Athens), which
// replaces the link's rounded one. Its fired trips are kept in watch, as AlertWatch keeps them.
export interface ApnsRule {
  mode: "minutes" | "stops"; n: number; kind?: "arrive" | "leave"; lateMin?: number | null;
  window?: { days: number; startMin: number; endMin: number };
  marginMin?: number; fallbackWalkMin?: number; dynamicWalk?: boolean;   // leave (lib/core/leave.dart)
}
// The bus an alert fired for: seenAt is when it was last seen coming to the stop.
export interface TrackedBus { vehicle: string; line: string; at: number; seenAt: number }
// A rail alert: one stop and one line and direction (railAlerts.ts), to one push subscription or one chat.
export interface SavedRail {
  id: string; push?: PushSub; chat?: number; spec: RailSpec;
  fired: [string, number][];   // arrival key → when it was sent (s)
  said?: boolean;              // "nothing is coming" was sent: say it once
}
export interface BotState { offset: number; alerts: SavedAlert[]; rails?: SavedRail[]; favs?: Record<string, FavStop[]> }
// A stop a chat saved (⭐): its GTFS id and its name as the index has it.
export interface FavStop { id: string; name: string }

interface Msg { chat: { id: number; type: string }; text?: string; location?: { latitude: number; longitude: number } }
interface Callback { id: string; from: { id: number }; data?: string; message?: { chat: { id: number }; message_id: number } }
interface Update { update_id: number; message?: Msg; callback_query?: Callback }

const ALERT_MS = 2 * 3600_000;
const PER_CHAT = 5;
const RAIL_PER_SUB = 5;        // rail alerts per push subscription or chat
const RAIL_LINK_MS = 15 * 60_000;   // a rail start payload is good this long
const MAX_RAIL_LINKS = 500;
const TRIP_LINK_MS = 2 * 60 * 60_000;   // a shared trip link is good this long
const MAX_TRIP_LINKS = 500;
const TRIP_URL = "https://staseis.gr/";

interface TripRide { label: string; headsign: string; from: string; to: string; at?: string }
interface TripLink { from: string; to: string; depart: string; arrive: string; mins: number; transfers: number; rides: TripRide[]; url: string; city?: string }
const REP_PER_CHAT = 5;        // recurring alerts per chat
const MAX_ALERTS = 200;
const MAX_LINES = 20;          // lines polled at once, for all chats
const MAX_RAIL_STOPS = 20;     // rail stops polled at once, for all subscriptions
const STOP_GAP_MS = 20_000;    // one /v2 stop board this often
const REFRESH_MS = 6 * 3600_000;
const MISMATCH_MS = 10 * 60_000;   // sooner while the stop index and the backend's data differ
const FORCE_GAP_MS = 60_000;   // a link newer than the bot's data reloads it, at most this often
const START_GAP_MS = 2000;     // one new alert per chat this often
const SEND_GAP_MS = 40;        // Telegram: about 30 messages a second in all
const DEFAULT_CONCURRENCY = 16;   // bounded worker pool per lane for Web Push and APNs
const MIN_POLL_MS = 5000;      // the contract's floor per line
const NEAR_M = 400;            // a location offers the stops this close to it
const FAV_MAX = 8;             // saved stops per chat
const BOARD_MS = 15_000;       // one stop board answers every chat this long
const BOARD_GAP_MS = 3000;     // one 🔄 per chat this often
const MAX_BUTTONS = 6;         // stops offered for one search or location
const LA_STALE_S = 180;        // a Live Activity not updated this long shows itself as old
const LA_KEEP_S = 120;         // resend an unchanged state before stale-date expires (e.g. while waiting for a bus)
const LA_DISMISS_S = 60;       // an ended Live Activity stays on the lock screen this long
const LA_PASSED_S = 90;        // "the bus passed" stays this long
const HIT_LOST_S = 180;        // a tracked bus not seen coming this long has passed (or its GPS dropped at the stop)
const HIT_MAX_S = 20 * 60;     // a tracked bus is followed at most this long after its push
const UNTIL_MIN_S = 60, UNTIL_MAX_S = 12 * 3600;   // an iPhone one-off alert's own end, from now
const RULE_KEEP_S = 2 * 3600;  // a rule's fired trip is not fired again for this long (as AlertWatch's)
const APNS_GONE = new Set(["BadDeviceToken", "Unregistered"]);
const APNS_RETRY_MS = [2000, 6000, 15_000];   // an alert push that met no answer, 429 or 5xx goes again this long after
const APNS_RETRY_MAX_MS = 5 * 60_000;         // never later than this after its first try
// Push services of the browsers: the bot sends only there, never to any other URL it is given.
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];

type TgQueued = { method: string; body: Record<string, unknown>; keep?: boolean };
type PushQueued = { alert: string; sub: PushSub; data: string; keep?: boolean };
type ApnsQueued = { alert?: string; push: ApnsPush; tries?: number; first?: number; keep?: boolean };
type Made = { ok: true; a: SavedAlert; n: number } | { ok: false; why: "data" | "bad" | "old" | "updating" | "soon" | "busy" | "full" };

// Bounded concurrent worker pool for a transport lane; serializes per target key (endpoint / device token)
// so a 404/410 cleanup cancels queued sends to the same target and Live Activity pushes stay ordered.
function takeUnblocked<T>(q: T[], key: (item: T) => string, busy: Set<string>): T | undefined {
  const i = q.findIndex(item => !busy.has(key(item)));
  return i < 0 ? undefined : q.splice(i, 1)[0];
}

class LanePool<T> {
  private active = new Set<Promise<void>>();
  private busy = new Set<string>();
  constructor(
    private limit: number,
    private key: (item: T) => string,
    private take: (busy: Set<string>) => T | undefined,
    private run: (item: T) => Promise<void>,
  ) {}
  start(): Promise<void> | null {
    while (this.active.size < this.limit) {
      const first = this.take(this.busy);
      if (first === undefined) break;
      this.busy.add(this.key(first));
      const w = (async () => {
        let item: T | undefined = first;
        while (item !== undefined) {
          const k = this.key(item);
          try { await this.run(item); } finally { this.busy.delete(k); }
          item = this.take(this.busy);
          if (item !== undefined) this.busy.add(this.key(item));
        }
      })().finally(() => { this.active.delete(w); });
      this.active.add(w);
    }
    return this.active.size ? Promise.all([...this.active]).then(() => {}) : null;
  }
}

// The bot's menu (setMyCommands, bot/main.ts calls init()) and the reply keyboard that comes with HELP.
export const COMMANDS = [
  { command: "stasi", description: "Αφίξεις σε μια στάση: όνομα ή 📍" },
  { command: "fav", description: "Οι στάσεις μου" },
  { command: "list", description: "Οι ειδοποιήσεις σου" },
  { command: "stop", description: "Σταμάτα όλες τις ειδοποιήσεις" },
  { command: "city", description: "Άλλαξε πόλη" },
];
const FAV_TEXT = "⭐ Οι στάσεις μου";
const KEYBOARD = {
  keyboard: [[{ text: "📍 Κοντά μου", request_location: true }, { text: FAV_TEXT }]],
  resize_keyboard: true, is_persistent: true,
};

const HELP = "Γεια! Σου γράφω όταν το λεωφορείο σου πλησιάζει τη στάση σου.\n\n" +
  "Στείλε μου όνομα στάσης ή πάτα 📍 Κοντά μου για να δεις τις αφίξεις.\n\n" +
  "Άνοιξε τον χάρτη https://bus.haroldpoi.dev, πάτα 🧭, διάλεξε από πού και προς τα πού, και μετά «Στο Telegram».\n\n" +
  "/stasi: οι αφίξεις σε μια στάση.\n" +
  "/fav: οι στάσεις σου.\n" +
  "/list: οι ειδοποιήσεις σου.\n" +
  "/stop: σταματάει όλες τις ειδοποιήσεις.\n" +
  "/city: άλλαξε πόλη.";

// A message button, or a row of them.
export interface Button { text: string; callback_data?: string; request_location?: boolean }
// Telegram takes at most 64 bytes of callback_data: a button that would not fit is left out.
const fits = (data: string) => new TextEncoder().encode(data).length <= 64;

// trips.json's places and search (src/lib/trip.ts) load on the first search.
type Trip = typeof import("../src/lib/trip");
let tripMod: Trip | null = null;
async function trip(): Promise<Trip> {
  tripMod ??= await import("../src/lib/trip");
  return tripMod;
}

// places() builds a place for every stop name; once per index.
const placeList = new WeakMap<TripIndex, Place[]>();

// The lines that call at stop k, short: the stop buttons.
const lineText = (ix: TripIndex, k: number) => linesAt(ix, k).map(l => l.line).slice(0, 5).join(", ");
const stopButton = (ix: TripIndex, k: number, data: string, tail?: string): Button => {
  const lines = lineText(ix, k);
  return { text: `${ix.s[k][0]}${tail ?? ""}${lines ? ` · ${lines}` : ""}`, callback_data: data };
};

// A stop's board: its name, one line per arrival group, and when this answer was made.
function boardText(ix: TripIndex, k: number, b: StopBoard, now: number): string {
  const out = [`🚏 ${b.stop.name || ix.s[k][0]}`];
  const groups = arrivalGroups(b.arrivals, now);
  for (const g of groups) out.push(`${g.line} → ${headTo(ix, g.line, g.variant, k, g.headsign).to}: ${g.times.map(timeText).join(", ")}`);
  if (!groups.length) out.push("Κανένα λεωφορείο καθ' οδόν τώρα.");
  out.push(`Ενημέρωση ${clock(Math.floor(now / 1000)).slice(0, 5)}`);
  return out.join("\n");
}

export class Bot {
  private state: BotState;
  private watches = new Map<string, AlertWatch>();
  private ix: TripIndex | null = null;
  private staticVer: string | null = null;
  private ixAt = -Infinity;
  private forcedAt = -Infinity;
  private fetching: Promise<{ ix: TripIndex; sv: unknown } | null> | null = null;
  private statics = new Map<string, LineStatic>();
  private lines = new Map<string, { next: number; busy: boolean; errors: number }>();
  private stops = new Map<string, { next: number; busy: boolean; errors: number }>();
  private lastStart = new Map<number | string, number>();
  private tgQueue: TgQueued[] = [];     // keep: goes out although the batch's save fails
  private pushQueue: PushQueued[] = [];
  private apnsHigh: ApnsQueued[] = [];  // priority 10: arrival alerts and Live Activity end
  private apnsLow: ApnsQueued[] = [];   // priority 5: Live Activity updates
  private retries: { at: number; m: ApnsQueued }[] = [];   // alert pushes to try again (apnsOne), queued by tick() once due
  private mark: ReturnType<Bot["snap"]> | null = null;
  private mutating: Promise<unknown> = Promise.resolve();
  private tgDraining: Promise<void> | null = null;
  private pushPool: LanePool<PushQueued>;
  private apnsPool: LanePool<ApnsQueued>;
  private railLinks = new Map<string, { spec: Omit<RailSpec, "until">; at: number }>();
  private tripLinks = new Map<string, { trip: TripLink; at: number }>();
  private boards = new Map<string, { at: number; b: Promise<StopBoard | null> }>();
  private lastBoard = new Map<number, number>();   // chat → its last 🔄
  private tasks = new Set<Promise<void>>();        // board work that runs apart from handle()
  private lastLive = new Map<string, { live: LineLive; stat: LineStatic; nowS: number; etaCache: SnapshotEtaCache }>();   // a line's last poll: the cards of alerts on several lines
  private cards = new Map<string, { state: CardState; json: string; at: number; vehicle?: string; start?: number }>();   // alert → its Live Activity's last state

  constructor(private d: BotDeps, saved?: BotState) {
    this.state = { offset: saved?.offset ?? 0, alerts: saved?.alerts ?? [], rails: saved?.rails ?? [], favs: saved?.favs ?? {} };
    for (const a of this.state.alerts) this.watches.set(a.id, new AlertWatch(a.watch));
    const limit = d.concurrency ?? DEFAULT_CONCURRENCY;
    const concurrency = Number.isSafeInteger(limit) && limit > 0 ? limit : DEFAULT_CONCURRENCY;
    const pushKey = (m: PushQueued) => m.sub.endpoint;
    const apnsKey = (m: ApnsQueued) => m.push.token;
    this.pushPool = new LanePool(concurrency, pushKey, busy => takeUnblocked(this.pushQueue, pushKey, busy), m => this.pushOne(m.sub, m.data));
    this.apnsPool = new LanePool(
      concurrency,
      apnsKey,
      busy => takeUnblocked(this.apnsHigh, apnsKey, busy) ?? takeUnblocked(this.apnsLow, apnsKey, busy),
      m => this.apnsOne(m),
    );
  }

  private get rails(): SavedRail[] { return (this.state.rails ??= []); }
  private get agency(): string { return this.d.agency ?? "ΟΑΣΑ"; }
  private get favs(): Record<string, FavStop[]> { return (this.state.favs ??= {}); }
  private get citybus(): boolean { return !["athens", "thessaloniki"].includes(this.d.city ?? "athens"); }
  // A button's data with the city's prefix ("all" stays bare: the router stops every city).
  private cb(data: string): string { return this.d.prefix ? `${this.d.prefix}:${data}` : data; }

  // The command menu, once at start.
  init() {
    this.tgQueue.push({ method: "setMyCommands", body: { commands: COMMANDS } });
  }

  // Waits for the stop boards started by handle(): the tests, and nothing left behind.
  async settle() {
    while (this.tasks.size) await Promise.all([...this.tasks]);
  }

  // A board runs as a task: a slow stop board must not hold up the other updates. Its messages are sent
  // as soon as it is done. It changes no saved state, so the update offset need not wait for it.
  private task(p: Promise<void>) {
    const t = p.catch(e => console.error("update:", (e as Error).message))
      .finally(() => { this.tasks.delete(t); void this.flush(); });
    this.tasks.add(t);
  }

  get offset() { return this.state.offset; }

  private mutate<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.mutating.then(fn, fn);
    this.mutating = run.then(() => {}, () => {});
    return run;
  }

  // Telegram updates (getUpdates), in order; the new offset is saved with what they changed.
  // False when that save failed: nothing of them stayed, and they must come again.
  // once (the router): skip the updates this bot saved already, which a crash before the router's save sends again.
  async handle(updates: Update[], once = false): Promise<boolean> {
    if (once) updates = updates.filter(u => u.update_id >= this.state.offset);
    if (!updates.length) return true;
    // What the batch starts from, moved on by every save inside it: a failed save at the end puts it back, so
    // nothing the batch changed or queued unsaved is left behind.
    this.mark = this.snap();
    let offset = this.state.offset;
    for (const u of updates) {
      offset = Math.max(offset, u.update_id + 1);
      try {
        if (u.message) await this.onMessage(u.message);
        else if (u.callback_query) await this.onCallback(u.callback_query);
      } catch (e) {
        console.error("update failed:", (e as Error).message);
      }
    }
    return this.mutate(async () => {
      const before = this.state.offset;
      this.state.offset = offset;
      const ok = await this.save();
      if (!ok) {   // Telegram sends them again: so nothing of them may stay or go out
        this.state.offset = before;
        const m = this.mark!;
        this.state.alerts = m.alerts; this.state.rails = m.rails; this.state.favs = m.favs;
        this.watches = m.watches;
        this.tgQueue = this.tgQueue.filter(q => q.keep || m.tg.has(q));
        this.pushQueue = this.pushQueue.filter(q => q.keep || m.push.has(q));
        this.apnsHigh = this.apnsHigh.filter(q => q.keep || m.apnsHigh.has(q));
        this.apnsLow = this.apnsLow.filter(q => q.keep || m.apnsLow.has(q));
      }
      this.mark = null;
      return ok;
    });
  }

  // For the router (bot/router.ts): a message of its own, sent with this bot's.
  out(method: string, body: Record<string, unknown>) {
    this.tgQueue.push({ method, body });
  }

  // /stop for the router: ends the chat's alerts here, saved now. "failed": the save failed, all is as before.
  async stopChat(chat: number): Promise<"none" | "stopped" | "failed"> {
    return this.mutate(async () => {
      const had = this.state.alerts.some(a => a.chat === chat) || this.rails.some(a => a.chat === chat);
      if (!had) return "none";
      const alerts = this.state.alerts, rails = this.state.rails, watches = new Map(this.watches);
      this.remove(a => a.chat === chat);
      this.state.rails = this.rails.filter(a => a.chat !== chat);
      if (await this.save()) return "stopped";
      this.state.alerts = alerts; this.state.rails = rails; this.watches = watches;
      return "failed";
    });
  }

  // The chat's alerts as /list shows them: one text line and one "Σταμάτα" button row each.
  chatAlerts(chat: number): { lines: string[]; buttons: Button[][] } {
    const mine = this.state.alerts.filter(a => a.chat === chat), rails = this.rails.filter(a => a.chat === chat);
    return {
      lines: [
        ...mine.map(a => (a.rep ? `🔁 ${repDays(a.rep.days)} ${hhmm(a.rep.start)}–${hhmm(a.rep.start + a.rep.len)}` : `🔔 έως ${clock(a.spec.until).slice(0, 5)}`) +
          ` · ${lineList(a)} · ${a.label}`),
        ...rails.map(a => `🚇 έως ${clock(a.spec.until).slice(0, 5)} · ${a.spec.label} προς ${a.spec.toward} · ${a.spec.name}`),
      ],
      buttons: [
        ...mine.map(a => [{ text: `Σταμάτα ${lineList(a)} ${a.rep ? hhmm(a.rep.start) : clock(a.spec.until).slice(0, 5)}`, callback_data: this.cb(`stop:${a.id}`) }]),
        ...rails.map(a => [{ text: `Σταμάτα ${a.spec.label} ${clock(a.spec.until).slice(0, 5)}`, callback_data: this.cb(`stop:${a.id}`) }]),
      ],
    };
  }

  private snap() {
    const { rails, favs } = this.state;
    return { alerts: [...this.state.alerts], rails: rails && [...rails], favs: favs && { ...favs },
      watches: new Map(this.watches), tg: new Set(this.tgQueue), push: new Set(this.pushQueue),
      apnsHigh: new Set(this.apnsHigh), apnsLow: new Set(this.apnsLow) };
  }

  // Once a second: end old alerts, ask the due lines.
  async tick() {
    const now = this.d.now(), nowS = now / 1000;
    const hasAlerts = await this.mutate(async () => {
      if (this.retries.length) {
        const due = this.retries.filter(r => now >= r.at);
        this.retries = this.retries.filter(r => now < r.at);
        for (const r of due) if (now - (r.m.first as number) < APNS_RETRY_MAX_MS) {
          (r.m.push.priority === 10 ? this.apnsHigh : this.apnsLow).push(r.m);
        }
      }
      // A tracked bus not seen coming for 3 minutes, 20 minutes after its push, or past the alert's end: done,
      // also when no poll answers.
      const lost = this.state.alerts.filter(a => a.hit && (nowS - a.hit.seenAt >= HIT_LOST_S || nowS - a.hit.at >= HIT_MAX_S || nowS > a.spec.until));
      if (lost.length) {
        const ends = this.close(lost.map(a => ({ a, passed: false })));
        await this.save();
        ends();
      }
      let rested = false;
      for (const a of this.state.alerts) if (a.rep) {   // a new window is a new alert for the watch: each day fires again
        const end = windowEnd(a.rep, now);
        if (end != null && a.spec.until !== end) {
          a.spec.until = end;
          delete a.leaveSent;
          if (a.doneUntil != null) { delete a.doneUntil; rested = true; }
        }
      }
      if (rested) await this.save();
      const over = this.state.alerts.filter(a => !a.rep && now > a.spec.until * 1000);
      if (over.length) {
        this.remove(a => over.includes(a));
        if (await this.save()) for (const a of over) {
          if (a.chat != null)   // a push alert ends quietly: the page shows its end
            this.send(a.chat, `⌛ Τέλος ειδοποίησης για ${lineList(a)} (2 ώρες). Για νέα, πάτα πάλι 🔔 στον χάρτη.`);
          this.endOwnCard(a);
        }
      }
      // A recurring alert's window is over: its Live Activity ends with it (the next window needs a new one).
      const shut = this.state.alerts.filter(a => a.rep && a.apns?.la && this.cards.has(a.id) && windowEnd(a.rep, now) == null);
      if (shut.length) {
        for (const a of shut) this.endCard(a);
        for (const a of shut) delete a.apns!.la;
        await this.save();
      }
      return this.state.alerts.length > 0;
    });
    if (!hasAlerts) return;
    await this.loadData();
    const needed = new Set(this.state.alerts.filter(a => this.live(a, now)).flatMap(a => a.hit ? [a.hit.line] : a.spec.lines.map(l => l.line)));
    await Promise.all([...needed].map(l => this.poll(l)));
  }

  // Once a second too, on its own timer (bot/main.ts): a slow stop board must not hold up the buses.
  // End old rail alerts (quietly: the page shows the end), ask the due stops.
  async tickRails() {
    const now = this.d.now();
    const stops = await this.mutate(async () => {
      const over = this.rails.filter(a => now > a.spec.until * 1000);
      if (over.length) {
        this.state.rails = this.rails.filter(a => !over.includes(a));
        if (await this.save()) for (const a of over) if (a.chat != null)   // a push alert ends quietly: the page shows its end
          this.send(a.chat, `⌛ Τέλος ειδοποίησης για ${a.spec.label} στο ${a.spec.name} (2 ώρες). Για νέα, πάτα πάλι 🔔 στον χάρτη.`);
      }
      return [...new Set(this.rails.map(a => a.spec.stop))];
    });
    await Promise.all(stops.map(s => this.pollStop(s)));
  }

  // Sends what is queued across all transport lanes, resolving once every lane is empty and idle.
  async flush(): Promise<void> {
    while (true) {
      if (this.tgQueue.length && !this.tgDraining)
        this.tgDraining = this.drainTg().finally(() => (this.tgDraining = null));
      const pending = [this.tgDraining, this.pushPool.start(), this.apnsPool.start()].filter((p): p is Promise<void> => p !== null);
      if (!pending.length) return;
      await Promise.all(pending);
    }
  }

  private async drainTg() {
    while (this.tgQueue.length) {
      const m = this.tgQueue.shift()!;
      let r = await this.d.tg(m.method, m.body);
      if (!r.ok && r.error_code === 429) {   // too fast: wait as told, try once more
        await this.d.sleep((r.parameters?.retry_after ?? 5) * 1000);
        r = await this.d.tg(m.method, m.body);
      }
      if (!r.ok && r.error_code === 403 && typeof m.body.chat_id === "number") {   // blocked by the user
        const chat = m.body.chat_id;
        await this.mutate(async () => {
          this.remove(a => a.chat === chat);
          this.state.rails = this.rails.filter(a => a.chat !== chat);
          if (this.state.favs) delete this.state.favs[String(chat)];   // his saved stops go with him
          this.tgQueue = this.tgQueue.filter(q => q.body.chat_id !== chat);
          await this.save();
        });
      } else if (!r.ok) console.error(`telegram ${m.method}: ${r.error_code ?? "network"}`);
      await this.d.sleep(SEND_GAP_MS);
    }
  }

  private async onMessage(m: Msg) {
    const chat = m.chat.id;
    if (m.chat.type !== "private") return this.send(chat, "Δουλεύω μόνο σε προσωπική συζήτηση.");
    const text = (m.text ?? "").trim();
    const [cmd, ...words] = text ? text.split(/\s+/) : [""];
    const arg = words[0];
    if (cmd === "/stop") {
      const had = this.state.alerts.some(a => a.chat === chat) || this.rails.some(a => a.chat === chat);
      this.remove(a => a.chat === chat);
      this.state.rails = this.rails.filter(a => a.chat !== chat);
      return this.send(chat, had ? "Σταμάτησαν όλες οι ειδοποιήσεις." : "Δεν είχες ειδοποιήσεις.");
    }
    if (cmd === "/list") return this.list(chat);
    if (cmd === "/start" && arg?.startsWith("t")) return this.startTripChat(chat, arg);
    if (cmd === "/start" && arg?.startsWith("r")) return this.startRailChat(chat, arg);
    if (cmd === "/start" && arg) return this.start(chat, arg);
    if (m.location) return this.near(chat, m.location.latitude, m.location.longitude);
    if (cmd === "/stasi") {   // a name, or a location from the keyboard
      const q = words.join(" ");
      return q ? this.find(chat, q) : this.say(chat, "Γράψε όνομα στάσης ή πάτα 📍 Κοντά μου.", { reply_markup: KEYBOARD });
    }
    if (cmd === "/fav" || text === FAV_TEXT) return this.favList(chat);
    if (text && !cmd.startsWith("/")) return this.find(chat, text);
    // /start alone, and anything else: what the bot is and how to use it.
    this.say(chat, HELP, { reply_markup: KEYBOARD });
  }

  // One-off alerts, and recurring ones inside their window, are polled; the data must be the alert's own.
  private live(a: SavedAlert, now: number) {
    if (a.doneUntil != null && a.doneUntil === a.spec.until) return false;   // done for this window
    if (!a.rep) return true;
    return this.staticVer === this.ix?.v && windowEnd(a.rep, now) != null;
  }

  private list(chat: number) {
    const { lines, buttons } = this.chatAlerts(chat);
    if (!lines.length) return this.send(chat, "Δεν έχεις ειδοποιήσεις.");
    const inline_keyboard = [...buttons, [{ text: "Απεγγραφή από όλα", callback_data: "all" }]];
    this.tgQueue.push({ method: "sendMessage", body: { chat_id: chat, text: lines.join("\n"), disable_web_page_preview: true, reply_markup: { inline_keyboard } } });
  }

  // A plain message, with the reply keyboard or inline buttons when given.
  private say(chat: number, text: string, extra: { reply_markup?: unknown } = {}) {
    this.tgQueue.push({ method: "sendMessage", body: { chat_id: chat, text, disable_web_page_preview: true, ...extra } });
  }

  // Stops by name: the index's places (src/lib/trip.ts), each of its stops to its own board.
  private async find(chat: number, q: string) {
    await this.loadData();
    const ix = this.ix;
    if (!ix) return this.send(chat, "Δεν φορτώνουν τα δεδομένα των στάσεων. Δοκίμασε σε λίγο.");
    const t = await trip();
    const cached = placeList.get(ix);
    const list = cached ?? t.places(ix);
    if (!cached) placeList.set(ix, list);
    const rows: Button[][] = [];
    for (const p of t.searchPlaces(list, q, MAX_BUTTONS)) {
      const key = fold(p.label);
      for (let k = 0; k < ix.s.length && rows.length < MAX_BUTTONS; k++) {
        const [name, lat, lon, sid] = ix.s[k];
        if (!sid || fold(name) !== key || !p.pts.some(x => t.distM(x, [lat, lon]) <= 1) || !fits(this.cb(`b:${sid}`))) continue;
        rows.push([stopButton(ix, k, this.cb(`b:${sid}`))]);
      }
      if (rows.length >= MAX_BUTTONS) break;
    }
    if (!rows.length) return this.send(chat, `Δεν βρήκα στάση «${q}». Δοκίμασε άλλο όνομα.`);
    this.say(chat, "Ποια στάση;", { reply_markup: { inline_keyboard: rows } });
  }

  // Stops around a location: the nearest ones, each to its board.
  private async near(chat: number, lat: number, lon: number) {
    await this.loadData();
    const ix = this.ix;
    if (!ix) return this.send(chat, "Δεν φορτώνουν τα δεδομένα των στάσεων. Δοκίμασε σε λίγο.");
    const t = await trip();
    const near = ix.s.map((x, k) => ({ k, sid: x[3], m: t.distM([lat, lon], [x[1], x[2]]) }))
      .filter((x): x is { k: number; sid: string; m: number } => !!x.sid && x.m <= NEAR_M && fits(this.cb(`b:${x.sid}`)))
      .sort((a, b) => a.m - b.m).slice(0, MAX_BUTTONS);
    if (!near.length) return this.send(chat, `Καμία στάση σε ${NEAR_M} μ. Δοκίμασε όνομα στάσης.`);
    this.say(chat, "Οι κοντινότερες στάσεις:", { reply_markup: { inline_keyboard: near.map(x => [stopButton(ix, x.k, this.cb(`b:${x.sid}`), ` · ${Math.round(x.m)} μ`)]) } });
  }

  // ⭐ and /fav: the chat's saved stops, each to its board.
  private favList(chat: number) {
    const mine = this.favs[String(chat)] ?? [];
    if (!mine.length) return this.send(chat, "Δεν έχεις αποθηκευμένες στάσεις. Γράψε όνομα στάσης ή πάτα 📍 Κοντά μου.");
    this.say(chat, "Οι στάσεις σου:", { reply_markup: { inline_keyboard: mine.filter(f => fits(this.cb(`b:${f.id}`))).map(f => [{ text: f.name, callback_data: this.cb(`b:${f.id}`) }]) } });
  }

  // b:<sid> sends the board, r:<sid> (🔄) edits the message it came from; one 🔄 per chat per 3 s.
  private async showBoard(q: Callback, edit: boolean, sid: string) {
    const chat = q.from.id;
    if (edit) {
      const now = this.d.now();
      if (now - (this.lastBoard.get(chat) ?? -Infinity) < BOARD_GAP_MS) return this.answer(q.id, "Μόλις ανανέωσες. Δοκίμασε σε λίγο.");
      this.lastBoard.set(chat, now);
    }
    await this.loadData();
    const ix = this.ix;
    const k = ix ? stopIndex(ix, sid) : -1;
    if (!ix || k < 0) return this.answer(q.id, "Δεν βρήκα αυτή τη στάση.");
    const board = await this.boardOf(sid);
    if (!board) {
      this.send(chat, "Δεν φορτώνουν οι αφίξεις. Δοκίμασε σε λίγο.");
      return this.answer(q.id);
    }
    const text = boardText(ix, k, board, this.d.now());
    const reply_markup = { inline_keyboard: this.boardButtons(chat, ix, k, sid) };
    if (edit && q.message && q.message.chat.id === chat)
      this.tgQueue.push({ method: "editMessageText", body: { chat_id: chat, message_id: q.message.message_id, text, reply_markup } });
    else this.tgQueue.push({ method: "sendMessage", body: { chat_id: chat, text, disable_web_page_preview: true, reply_markup } });
    this.answer(q.id);
  }

  // One stop's /v1 board, cached 15 s for every chat; chats asking at once share the request in flight.
  // Old answers go, so the cache stays small.
  private boardOf(sid: string): Promise<StopBoard | null> {
    const now = this.d.now();
    for (const [key, v] of this.boards) if (now - v.at >= BOARD_MS) this.boards.delete(key);
    const hit = this.boards.get(sid);
    if (hit) return hit.b;
    const b = this.d.get(`${this.d.urls.api}/v1/stops/${encodeURIComponent(sid)}`).then(r => {
      const body = r.body as StopBoard | null;
      return r.status === 200 && body && Array.isArray(body.arrivals) && typeof body.stop?.name === "string" ? body : null;
    }, () => null);
    this.boards.set(sid, { at: now, b });
    return b;
  }

  // The board's buttons: 🔄, ⭐ or ★, a 🔔 per line, and the stop across the street.
  private boardButtons(chat: number, ix: TripIndex, k: number, sid: string): Button[][] {
    const saved = (this.favs[String(chat)] ?? []).some(f => f.id === sid);
    const top = [
      { text: "🔄 Ανανέωση", callback_data: this.cb(`r:${sid}`) },
      { text: saved ? "★ Αφαίρεση" : "⭐ Αποθήκευση", callback_data: this.cb(`f:${sid}`) },
    ].filter(b => fits(b.callback_data));
    const rows: Button[][] = top.length ? [top] : [];
    const bells: Button[] = [];
    const room = 64 - this.cb("a:").length;
    for (const l of linesAt(ix, k)) {
      const data = encodeAlert(ix, 3, alertLinesAt(ix, k, [l.line]), undefined, room);
      if (!data || !fits(this.cb(`a:${data}`))) continue;
      bells.push({ text: `🔔 ${l.line}`, callback_data: this.cb(`a:${data}`) });
    }
    for (let i = 0; i < bells.length; i += 4) rows.push(bells.slice(i, i + 4));
    const twin = twins(ix, k)[0];
    const tid = twin ? ix.s[twin.i][3] : undefined;
    if (twin && tid && fits(this.cb(`b:${tid}`))) rows.push([{ text: `↔ Απέναντι στάση · ${twin.m} μ`, callback_data: this.cb(`b:${tid}`) }]);
    return rows;
  }

  // f:<sid>: save or remove a stop (at most FAV_MAX), and flip its star on the board.
  private async star(q: Callback, sid: string) {
    const chat = q.from.id;
    await this.loadData();
    return this.mutate(async () => {
      const ix = this.ix;
      const k = ix ? stopIndex(ix, sid) : -1;
      if (!ix || k < 0) return this.answer(q.id, "Δεν βρήκα αυτή τη στάση.");
      const key = String(chat), mine = this.favs[key] ?? [];
      const at = mine.findIndex(f => f.id === sid);
      if (at < 0 && mine.length >= FAV_MAX) return this.answer(q.id, `Έχεις ${FAV_MAX} αποθηκευμένες στάσεις. Αφαίρεσε μία πρώτα.`);
      const list = at < 0 ? [...mine, { id: sid, name: ix.s[k][0] }] : mine.filter((_, i) => i !== at);
      const before = this.state.favs;
      const favs = { ...this.favs, [key]: list };
      if (!list.length) delete favs[key];
      this.state.favs = favs;
      // Saved before the answer: a ⭐ must survive a restart.
      if (!await this.save()) { this.state.favs = before; this.answer(q.id, "Δεν αποθηκεύτηκε. Δοκίμασε σε λίγο.", true); return; }
      if (q.message && q.message.chat.id === chat)
        this.tgQueue.push({ method: "editMessageReplyMarkup", body: { chat_id: chat, message_id: q.message.message_id, reply_markup: { inline_keyboard: this.boardButtons(chat, ix, k, sid) } } });
      this.answer(q.id, at < 0 ? "Αποθηκεύτηκε." : "Αφαιρέθηκε.");
    });
  }

  // 🔔 on a board: the same alert a map link would start, saved with the update offset as /start is.
  private async alert(q: Callback, payload: string) {
    await this.start(q.from.id, payload);
    this.answer(q.id);
  }

  private answer(id: string, text?: string, keep = false) {
    this.tgQueue.push({ method: "answerCallbackQuery", body: { callback_query_id: id, ...(text ? { text } : {}) }, ...(keep && { keep: true }) });
  }

  private async start(chat: number, payload: string) {
    const m = await this.create(payload, chat, { chat });
    if (!m.ok) {
      if (m.why !== "soon") this.send(chat, {
        data: "Δεν φορτώνουν τα δεδομένα των στάσεων. Δοκίμασε σε λίγο.",
        old: "Ο σύνδεσμος είναι από παλιότερα δεδομένα στάσεων. Φτιάξε νέο από τον χάρτη.",
        bad: "Ο σύνδεσμος δεν είναι σωστός. Φτιάξε νέο από τον χάρτη: 🧭 → «Στο Telegram».",
        updating: `Τα δεδομένα του ${this.agency} ενημερώνονται. Δοκίμασε ξανά αργότερα.`,
        busy: "Πολλές ειδοποιήσεις αυτή τη στιγμή. Δοκίμασε σε λίγο.",
        full: `Έχεις ήδη ${REP_PER_CHAT} επαναλαμβανόμενες ειδοποιήσεις. Δες τες με /list και σταμάτα μία.`,
      }[m.why]);
      return;
    }
    const { a, n } = m, spec = a.spec;
    const at = [...new Set(spec.lines.flatMap(l => l.variants.map(v => `• ${l.line} στη στάση ${v.name}`)))].join("\n");
    const near = n === 1 ? "στην προηγούμενη στάση" : `έως ${n} στάσεις πριν`;
    const leave = a.rule?.kind === "leave" || a.spec.kind === "leave";
    const lineListText = [...new Set(spec.lines.map(l => l.line))].join(", ");
    if (a.rep) this.send(chat, `🔁 ${repDays(a.rep.days)} ${hhmm(a.rep.start)}–${hhmm(a.rep.start + a.rep.len)} θα σου γράφω όταν ένα λεωφορείο είναι ${near}:\n${at}\n` +
      "Σταμάτα με το κουμπί ή με /stop.", a.id);
    else if (leave) this.send(chat, `🔔 Θα σου πούμε πότε να φύγεις για το ${lineListText}:\n${at}\nΈως ${clock(spec.until).slice(0, 5)}.`, a.id);
    else this.send(chat, `🔔 Θα σου γράψω όταν ένα λεωφορείο είναι ${near}:\n${at}\nΈως ${clock(spec.until).slice(0, 5)}.`, a.id);
  }

  // The page's push API, behind bot/main.ts (which adds CORS, size and rate limits):
  //   POST /alerts {p: link payload, sub: PushSubscription, everyBus?} → 201 {id, until}; DELETE /alerts/{id} → 204.
  //   POST /alerts {rail: rail spec, sub: PushSubscription} → the same, for a rail alert.
  //   POST /alerts {p, apns: {token, env, la?, lang?}} → the same, for the iPhone app (recurring links too).
  // The id is random and is the only way to stop an alert from outside.
  async web(req: { method: string; path: string; body: unknown }): Promise<{ status: number; body?: unknown }> {
    if (req.method === "POST" && req.path === "/alerts") {
      const b = req.body as { p?: unknown; rail?: unknown; trip?: unknown; sub?: unknown; tg?: unknown; apns?: unknown; everyBus?: unknown; until?: unknown; rule?: unknown } | null;
      if (b?.rule !== undefined && (b.rail !== undefined || b.tg === true)) return { status: 400, body: { error: "bad" } };   // a rule goes with the bus alert only
      if (b?.apns !== undefined) {
        if (!this.d.apns) return { status: 503, body: { error: "apns_disabled" } };
        const apns = apnsTarget(b.apns);
        if (!apns || typeof b.p !== "string" || b.sub !== undefined || b.rail !== undefined || b.tg !== undefined) return { status: 400, body: { error: "bad" } };
        if ((b.everyBus !== undefined && typeof b.everyBus !== "boolean") || (b.until !== undefined && !(typeof b.until === "number" && Number.isFinite(b.until))))
          return { status: 400, body: { error: "bad" } };
        const rule = b.rule === undefined ? undefined : apnsRule(b.rule);
        if (rule === null) return { status: 400, body: { error: "bad" } };
        const m = await this.create(b.p, `apns:${apns.token}`, { apns }, { everyBus: b.everyBus === true, until: b.until as number | undefined, rule });
        if (!m.ok) return { status: { data: 503, updating: 503, bad: 400, old: 409, soon: 429, busy: 503, full: 409 }[m.why], body: { error: m.why } };
        // A recurring alert does not end: its spec.until is only the current window's end (or the last one's).
        return { status: 201, body: { id: m.a.id, until: m.a.rep ? null : m.a.spec.until } };
      }
      if (b?.tg === true && b.trip !== undefined && b.rail === undefined && b.sub === undefined) return await this.tripLink(b.trip);
      if (b?.tg === true && b.rail !== undefined && b.sub === undefined) return await this.railLink(b.rail);
      const sub = pushSub(b?.sub);
      if (!sub) return { status: 400, body: { error: "bad" } };
      if (b?.everyBus !== undefined && typeof b.everyBus !== "boolean") return { status: 400, body: { error: "bad" } };
      if (b?.rail !== undefined) return this.startRail(b.rail, sub);
      if (typeof b?.p !== "string") return { status: 400, body: { error: "bad" } };
      const rule = b.rule === undefined ? undefined : apnsRule(b.rule);
      if (rule === null) return { status: 400, body: { error: "bad" } };
      const m = await this.create(b.p, sub.endpoint, { push: sub }, { everyBus: b.everyBus === true, rule });
      if (!m.ok) return { status: { data: 503, updating: 503, bad: 400, old: 409, soon: 429, busy: 503, full: 409 }[m.why], body: { error: m.why } };
      // A recurring alert does not end: its spec.until is only the current window's end (or the last one's).
      return { status: 201, body: { id: m.a.id, until: m.a.rep ? null : m.a.spec.until } };
    }
    const id = req.method === "DELETE" && /^\/alerts\/([^/]{1,64})$/.exec(req.path)?.[1];
    if (id) {
      return this.mutate(async () => {
        const buses = this.state.alerts, rails = this.state.rails;
        const gone = buses.find(a => a.id === id && (a.push || a.apns)), bus = !!gone, rail = !!rails?.some(a => a.id === id && a.push);
        if (bus || rail) {
          if (bus) this.state.alerts = buses.filter(a => a.id !== id);
          if (rail) this.state.rails = rails!.filter(a => a.id !== id);
          // Not saved: a restart would bring it back, so it stays, and the page tries again.
          if (!await this.save()) { this.state.alerts = buses; this.state.rails = rails; return { status: 503, body: { error: "save" } }; }
          if (gone) this.endOwnCard(gone);
        }
        // A first-bus alert leaves the list when its hit is queued: a stop still takes that push back.
        this.watches.delete(id);
        this.pushQueue = this.pushQueue.filter(q => q.alert !== id);   // its pushes not sent yet
        this.apnsHigh = this.apnsHigh.filter(q => q.alert !== id);
        this.apnsLow = this.apnsLow.filter(q => q.alert !== id);
        this.retries = this.retries.filter(r => r.m.alert !== id);
        return { status: 204 };
      });
    }
    return { status: 404, body: { error: "not found" } };
  }

  // A rail alert: the page's own stop, line and direction, valid only as it stands (a new one is a new alert).
  private async startRail(raw: unknown, sub: PushSub): Promise<{ status: number; body?: unknown }> {
    const spec = railSpec(raw);
    if (!spec) return { status: 400, body: { error: "bad" } };
    return this.mutate(async () => {
      const now = this.d.now();
      if (now - (this.lastStart.get(sub.endpoint) ?? -Infinity) < START_GAP_MS) return { status: 429, body: { error: "soon" } };
      // The oldest rail alerts of this subscription make room; then the limits for everyone.
      const mine = this.rails.filter(a => a.push?.endpoint === sub.endpoint);
      const drop = new Set(mine.slice(0, Math.max(0, mine.length - RAIL_PER_SUB + 1)));
      const rest = this.rails.filter(a => !drop.has(a));
      const stops = new Set([...rest.map(a => a.spec.stop), spec.stop]);
      if (rest.length >= MAX_ALERTS || stops.size > MAX_RAIL_STOPS) return { status: 503, body: { error: "busy" } };
      this.lastStart.set(sub.endpoint, now);
      const before = this.state.rails;
      const a: SavedRail = { id: crypto.randomUUID().replaceAll("-", ""), push: sub, spec: { ...spec, until: Math.floor((now + ALERT_MS) / 1000) }, fired: [] };
      this.state.rails = [...rest, a];   // a new array: a failed save puts the old one back as it was
      if (!await this.save()) { this.state.rails = before; return { status: 503, body: { error: "busy" } }; }
      return { status: 201, body: { id: a.id, until: a.spec.until } };
    });
  }

  // A rail start payload for Telegram: the spec waits here until a chat sends /start with it. Anyone may share
  // the link, so what the bot will write must not be the page's own text: the stop's and the line's names come
  // from the server, and the direction from the line's head signs.
  private async railLink(raw: unknown): Promise<{ status: number; body?: unknown }> {
    const page = railSpec(raw);
    if (!page) return { status: 400, body: { error: "bad" } };
    const r = await this.d.get(`${this.d.urls.api}/v2/stops/${encodeURIComponent(page.stop)}`);
    if (r.status === 404) return { status: 400, body: { error: "bad" } };
    const b = r.body as { stop?: { name?: unknown }; lines?: { id?: unknown; label?: unknown; name?: unknown }[]; arrivals?: { line?: unknown; headsign?: unknown }[] } | null;
    if (r.status !== 200 || typeof b?.stop?.name !== "string" || !Array.isArray(b.lines)) return { status: 503, body: { error: "busy" } };
    const line = b.lines.find(l => l.id === page.line);
    const label = line && (typeof line.label === "string" ? line.label : line.name);
    if (typeof label !== "string") return { status: 400, body: { error: "bad" } };
    // The direction: the page's, when it is the name of one of its head signs, else the first such name.
    const d = await this.d.get(`${this.d.urls.api}/v2/lines/${encodeURIComponent(page.line)}`);
    const det = d.body as { patterns?: { headsign?: unknown }[]; stops?: Record<string, V2Stop> } | null;
    if (d.status !== 200 || !Array.isArray(det?.patterns)) return { status: 503, body: { error: "busy" } };
    // Head signs the server shows: the line's directions, its runs at this stop now (a short run), its stops.
    const shown = [...det.patterns.map(p => p.headsign), ...(Array.isArray(b.arrivals) ? b.arrivals.filter(x => x.line === page.line).map(x => x.headsign) : []),
      ...Object.values(det.stops ?? {}).map(x => x?.name)];
    const signs = new Set(shown.filter((h): h is string => typeof h === "string").map(h => fold(h.trim())));
    const names = page.heads.filter(h => signs.has(fold(h.trim()))).map(h => headsignName(h, det.stops));
    if (!names.length) return { status: 400, body: { error: "bad" } };
    const spec = { ...page, name: b.stop.name, label, toward: names.includes(page.toward) ? page.toward : names[0] };
    const now = this.d.now();
    for (const [k, v] of this.railLinks) if (now - v.at > RAIL_LINK_MS) this.railLinks.delete(k);
    if (this.railLinks.size >= MAX_RAIL_LINKS) return { status: 503, body: { error: "busy" } };
    const p = "r" + crypto.randomUUID().replaceAll("-", "").slice(0, 20);
    this.railLinks.set(p, { spec, at: now });
    return { status: 201, body: { p } };
  }

  // A shared trip: the page posts {trip, tg: true}. The names and directions come from the server's line data,
  // never from the page's text (anyone may share the link); the trip waits here for 15 minutes for /start t….
  private async tripLink(raw: unknown): Promise<{ status: number; body?: unknown }> {
    const page = tripSpec(raw);
    if (!page) return { status: 400, body: { error: "bad" } };
    type LineDetail = { status: number; body: { line?: { label?: unknown; name?: unknown }; patterns?: { headsign?: unknown }[]; stops?: Record<string, V2Stop> } | null };
    // Athens' bot gets every city's trips: each is checked against its own city's lines.
    const api = !page.city || page.city === (this.d.city ?? "athens") ? this.d.urls.api : this.d.apiFor?.(page.city);
    if (!api) return { status: 400, body: { error: "city" } };
    const details = new Map<string, LineDetail>();
    const lines = [...new Set(page.rides.map(r => r.line))];
    const fetched = await Promise.all(lines.map(async line => [line, await this.d.get(`${api}/v2/lines/${encodeURIComponent(line)}`)] as const));
    for (const [line, d] of fetched) details.set(line, d as LineDetail);
    const rides: TripRide[] = [];
    for (const r of page.rides) {
      const d = details.get(r.line)!;
      if (d.status === 404) return { status: 400, body: { error: "bad" } };
      const det = d.body as { line?: { label?: unknown; name?: unknown }; patterns?: { headsign?: unknown }[]; stops?: Record<string, V2Stop> } | null;
      if (d.status !== 200 || !Array.isArray(det?.patterns) || !det.stops) return { status: 503, body: { error: "busy" } };
      const label = det.line && (typeof det.line.label === "string" && det.line.label ? det.line.label : det.line.name);
      if (typeof label !== "string" || !label) return { status: 400, body: { error: "bad" } };
      // Stops and head signs the server shows for this line: the page's must be one of them.
      const names = new Map<string, string>();
      for (const s of Object.values(det.stops)) if (typeof s?.name === "string") names.set(key(s.name), s.name.trim());
      const from = names.get(key(r.from)), to = names.get(key(r.to));
      if (!from || !to) return { status: 400, body: { error: "bad" } };
      const hs = det.patterns.map(p => p.headsign).filter((h): h is string => typeof h === "string" && !!h.trim());
      const want = key(r.headsign);
      const picked = hs.find(h => key(headsignName(h, det.stops)) === want || key(h) === want) ?? hs[0] ?? "";
      const headsign = picked ? headsignName(picked, det.stops) : "";
      rides.push({ label, headsign, from, to, at: r.at });
    }
    const now = this.d.now();
    for (const [k, v] of this.tripLinks) if (now - v.at > TRIP_LINK_MS) this.tripLinks.delete(k);
    if (this.tripLinks.size >= MAX_TRIP_LINKS) return { status: 503, body: { error: "busy" } };
    const p = "t" + crypto.randomUUID().replaceAll("-", "").slice(0, 20);
    const trip: TripLink = {
      from: rides[0].from, to: rides[rides.length - 1].to,
      depart: page.depart, arrive: page.arrive, mins: page.mins, transfers: page.transfers, rides,
      url: safeTripUrl(page.url), city: page.city,
    };
    this.tripLinks.set(p, { trip, at: now });
    return { status: 201, body: { p } };
  }

  // /start t…: the shared trip under that payload. It is not an alert: nothing is saved or watched.
  private startTripChat(chat: number, p: string) {
    const link = this.tripLinks.get(p);
    const now = this.d.now();
    if (!link || now - link.at > TRIP_LINK_MS)
      return this.send(chat, "Ο σύνδεσμος έληξε. Πάτα πάλι «Στείλε το στο Telegram» στη διαδρομή.");
    const t = link.trip;
    const text = [
      `Διαδρομή: ${t.from} → ${t.to}`,
      `${t.depart} → ${t.arrive} · ${t.mins}′ · ${changesText(t.transfers)}`,
      "",
      ...t.rides.map(r => `${r.at ? `${r.at} ` : ""}${r.label}: ${r.from} → ${r.to}${r.headsign ? ` (προς ${r.headsign})` : ""}`),
      "",
      "Τα δεδομένα μπορεί να έχουν καθυστέρηση.",
    ].join("\n");
    this.say(chat, text, { reply_markup: { inline_keyboard: [[{ text: "Άνοιξε τη διαδρομή", url: t.url }]] } });
  }

  // /start r…: the rail alert the page left under that payload, for this chat. Its id is the payload, so the
  // same link again is the same alert.
  private async startRailChat(chat: number, p: string) {
    return this.mutate(async () => {
      const now = this.d.now();
      const link = this.railLinks.get(p);
      if (this.rails.some(a => a.id === p && a.chat === chat)) return;
      if (!link || now - link.at > RAIL_LINK_MS || this.rails.some(a => a.id === p))
        return this.send(chat, "Ο σύνδεσμος έληξε. Πάτα πάλι 🔔 στη στάση στον χάρτη.");
      if (now - (this.lastStart.get(chat) ?? -Infinity) < START_GAP_MS) return;
      const mine = this.rails.filter(a => a.chat === chat);
      const drop = new Set(mine.slice(0, Math.max(0, mine.length - RAIL_PER_SUB + 1)));
      const rest = this.rails.filter(a => !drop.has(a));
      const stops = new Set([...rest.map(a => a.spec.stop), link.spec.stop]);
      if (rest.length >= MAX_ALERTS || stops.size > MAX_RAIL_STOPS) return this.send(chat, "Πολλές ειδοποιήσεις αυτή τη στιγμή. Δοκίμασε σε λίγο.");
      this.lastStart.set(chat, now);
      const a: SavedRail = { id: p, chat, spec: { ...link.spec, until: Math.floor((now + ALERT_MS) / 1000) }, fired: [] };
      const before = this.state.rails;
      this.state.rails = [...rest, a];
      // Saved now, before the confirmation: a confirmed alert must survive a restart.
      if (!await this.save()) {
        this.state.rails = before;
        this.lastStart.delete(chat);
        this.send(chat, "Δεν αποθηκεύτηκε. Δοκίμασε ξανά σε λίγο.", undefined, undefined, true);
        return;
      }
      const s = a.spec;
      this.send(chat, `🚇 Θα σου γράψω όταν το ${s.label} προς ${s.toward} είναι ${s.min}′ πριν από το ${s.name}.\nΈως ${clock(s.until).slice(0, 5)}.`, a.id);
    });
  }

  // A new alert from a link payload, for one chat or push subscription (owner: what the limits count).
  // opts (iPhone): everyBus, a one-off alert's own end (Unix s, kept 1 minute to 12 hours away), and the app's rule,
  // whose window makes the alert recurring on its exact times (also from a one-off link: a "2" link has 5-minute steps).
  private async create(payload: string, owner: number | string, to: { chat: number } | { push: PushSub } | { apns: ApnsTarget },
    opts?: { everyBus: boolean; until?: number; rule?: ApnsRule }): Promise<Made> {
    await this.loadData();
    if (!this.ix) return { ok: false, why: "data" };
    let d = decodeAlert(this.ix, payload);
    if (!d.ok && d.why === "old" && this.d.now() - this.forcedAt > FORCE_GAP_MS) {   // the page may be newer than the bot
      this.forcedAt = this.d.now();
      await this.loadData(true);
      d = decodeAlert(this.ix, payload);
    }
    if (!d.ok) return { ok: false, why: d.why };
    const decoded = d;
    return this.mutate(async () => {
      let cur = decoded;
      const w = opts?.rule?.window;
      if (w) cur = { ...cur, rep: { days: w.days, start: w.startMin, len: w.endMin - w.startMin } };
      // A leave link carries its walk and margin; the bot follows the fix with the app's leave rule.
      const rule = opts?.rule ?? (cur.leave ? {
        mode: "minutes" as const, n: cur.n, kind: "leave" as const, marginMin: cur.leave.marginMin, fallbackWalkMin: cur.leave.walkMin, dynamicWalk: true,
      } : undefined);
      const ix = this.ix;
      if (!ix) return { ok: false, why: "data" };
      if (this.staticVer !== ix.v) return { ok: false, why: "updating" };
      const now = this.d.now();
      if (now - (this.lastStart.get(owner) ?? -Infinity) < START_GAP_MS) return { ok: false, why: "soon" };
      // The oldest one-off alerts of this owner make room (recurring ones have their own limit); then the limits for everyone.
      const mine = this.state.alerts.filter(a => owns(a, owner));
      if (cur.rep && mine.filter(a => a.rep).length >= REP_PER_CHAT) return { ok: false, why: "full" };
      const oneOff = mine.filter(a => !a.rep);
      const drop = new Set(cur.rep ? [] : oneOff.slice(0, Math.max(0, oneOff.length - PER_CHAT + 1)));
      const rest = this.state.alerts.filter(a => !drop.has(a));
      const lines = new Set([...rest.flatMap(a => a.spec.lines.map(l => l.line)), ...cur.lines.map(l => l.line)]);
      if (rest.length >= MAX_ALERTS || lines.size > MAX_LINES) return { ok: false, why: "busy" };
      this.lastStart.set(owner, now);
      const before = this.state.alerts;
      this.remove(a => drop.has(a));
      const name = (line: string, id: string, i: number) => ix.s[ix.l[line][id][i]][0];
      const nowS = Math.floor(now / 1000);
      const until = cur.rep ? windowEnd(cur.rep, now) ?? nowS
        : opts?.until != null ? Math.floor(Math.min(Math.max(opts.until, nowS + UNTIL_MIN_S), nowS + UNTIL_MAX_S)) : Math.floor((now + ALERT_MS) / 1000);
      const spec: AlertSpec = {
        n: cur.n, until,
        lines: cur.lines.map(l => ({ line: l.line, variants: l.variants.map(v => ({ ...v, name: name(l.line, v.id, v.i) })) })),
        ...(cur.leave && { kind: "leave" as const, marginMin: cur.leave.marginMin, walkMin: cur.leave.walkMin }),
      };
      const id = "chat" in to ? Math.random().toString(36).slice(2, 10) : crypto.randomUUID().replaceAll("-", "");
      const a: SavedAlert = { id, ...to, ver: ix.v, spec, label: spec.lines[0].variants[0].name!, ...(cur.rep && { rep: cur.rep }), watch: new AlertWatch().snapshot(),
        ...(("push" in to || "apns" in to) && { everyBus: opts?.everyBus === true }), ...(rule && { rule }) };
      this.state.alerts.push(a);
      this.watches.set(a.id, new AlertWatch());
      // Telegram saves it with the update offset (handle()); a push alert is answered now, so saved now.
      // On a failed save all is as before (the dropped alerts' watches come back from their snapshots).
      if (!("chat" in to) && !await this.save()) { this.watches.delete(a.id); this.state.alerts = before; return { ok: false, why: "busy" }; }
      for (const x of drop) this.endOwnCard(x);
      return { ok: true, a, n: cur.n };
    });
  }

  // Boards run apart (task()); 🔔 and ⭐ change state, so they finish here, in update order.
  private async onCallback(q: Callback) {
    const user = q.from.id, data = q.data ?? "";
    if (data.startsWith("b:")) return this.task(this.showBoard(q, false, data.slice(2)));
    if (data.startsWith("r:")) return this.task(this.showBoard(q, true, data.slice(2)));
    if (data.startsWith("f:")) return this.star(q, data.slice(2));
    if (data.startsWith("a:")) return this.alert(q, data.slice(2));
    let text = "Τίποτα για σταμάτημα.";
    if (data === "all" || data.startsWith("stop:")) {
      const id = data.slice(5);
      const mine = (a: { chat?: number; id: string }) => a.chat === user && (data === "all" || a.id === id);
      await this.mutate(async () => {
        if (this.state.alerts.some(mine) || this.rails.some(mine)) {
          this.remove(mine);
          this.state.rails = this.rails.filter(a => !mine(a));
          text = data === "all" ? "Σταμάτησαν όλες." : "Σταμάτησε.";
          if (q.message && q.message.chat.id === user)
            this.tgQueue.push({ method: "editMessageReplyMarkup", body: { chat_id: user, message_id: q.message.message_id, reply_markup: { inline_keyboard: [] } } });
        }
      });
    }
    this.tgQueue.push({ method: "answerCallbackQuery", body: { callback_query_id: q.id, text } });
  }

  // trips.json and the backend's static version, every 6 h (now, when forced). A new version ends the
  // alerts made from the old one: their stop positions may not hold.
  private async loadData(force = false): Promise<void> {
    if (!force && this.d.now() - this.ixAt < (this.ix && this.staticVer !== this.ix.v ? MISMATCH_MS : REFRESH_MS)) return;
    this.fetching ??= (async () => {
      const [t, s] = await Promise.all([this.d.get(this.d.urls.trips), this.d.get(`${this.d.urls.static}/lines.json`)]);
      if (t.status !== 200 || s.status !== 200 || !isIndex(t.body)) return null;
      return { ix: t.body, sv: (s.body as { gtfs_version?: unknown }).gtfs_version };
    })().catch(e => { console.error("data:", (e as Error).message); return null; }).finally(() => (this.fetching = null));
    const fetched = await this.fetching;
    if (!fetched) return;
    await this.mutate(async () => {
      this.ix = fetched.ix;
      this.ixAt = this.d.now();
      if (typeof fetched.sv === "string" && fetched.sv !== this.staticVer) { this.staticVer = fetched.sv; this.statics.clear(); }
      const ix = this.ix, same = this.staticVer === ix.v;
      const old: SavedAlert[] = [];
      let carried = false;
      for (const a of this.state.alerts) {
        if (a.rep && !same) continue;   // left as it is until the static data catches up
        if (a.ver === ix.v && same) continue;
        if (a.rep && carry(a, ix)) {
          this.watches.set(a.id, new AlertWatch());
          a.watch = new AlertWatch().snapshot();
          carried = true;
        } else old.push(a);
      }
      if (old.length || carried) {
        this.remove(a => old.includes(a));
        if (await this.save()) for (const a of old) {
          if (a.apns) this.apnsAlert(a, pushTitle(a.apns.lang), changedText(lineList(a), this.agency, a.apns.lang));
          else this.tell(a, `Τα δρομολόγια του ${this.agency} άλλαξαν: η ειδοποίηση για ${lineList(a)} σταμάτησε. Φτιάξε νέα από τον χάρτη.`);
          this.endOwnCard(a);
        }
      }
    });
  }

  // One line: one request at a time, at the line's next update (2 s after), never within 5 s.
  private async poll(line: string) {
    const now = this.d.now();
    let st = this.lines.get(line);
    if (!st) this.lines.set(line, (st = { next: 0, busy: false, errors: 0 }));
    if (st.busy || now < st.next) return;
    st.busy = true;
    try {
      let stat = this.statics.get(line);
      if (!stat) {
        const r = await this.d.get(`${this.d.urls.static}/lines/${encodeURIComponent(line)}.json`);
        if (r.status !== 200 || !r.body || typeof r.body !== "object") throw new Error(`static ${r.status}`);
        this.statics.set(line, (stat = r.body as LineStatic));
      }
      const r = await this.d.get(`${this.d.urls.api}/v1/lines/${encodeURIComponent(line)}`);
      const body = r.body as LineLive | null;
      if (r.status !== 200 || !body || !Array.isArray(body.vehicles)) throw new Error(`live ${r.status}`);
      const after = this.d.now(), skew = r.date != null ? r.date - after : 0;
      st.errors = 0;
      st.next = Math.max(body.next_update_at * 1000 - skew + 2000, after + MIN_POLL_MS);
      await this.check(line, body, stat, (after + skew) / 1000);
    } catch (e) {
      st.errors++;
      st.next = this.d.now() + Math.min(60_000, 10_000 * 2 ** (st.errors - 1));
      console.error(`line ${line}:`, (e as Error).message);
    } finally {
      st.busy = false;
    }
  }

  private async check(line: string, live: LineLive, stat: LineStatic, nowS: number) {
    return this.mutate(async () => {
      const etaCache = createSnapshotEtaCache();
      this.lastLive.set(line, { live, stat, nowS, etaCache });
      const out: { a: SavedAlert; h: RuleHit; name: string; text: string; title?: string; body?: string; url?: string }[] = [];
      const cards: SavedAlert[] = [];
      const done: { a: SavedAlert; passed: boolean }[] = [];
      let seen = false;   // a tracked bus seen coming: saved, so a restart does not count it lost
      for (const a of this.state.alerts) {   // read now: alerts stopped during the request are gone
        if (!a.spec.lines.some(l => l.line === line) || !this.live(a, this.d.now())) continue;
        if (a.rule?.kind === "leave" || a.spec.kind === "leave") {
          const r = this.leaveCheck(a, line, live, stat, nowS, etaCache);
          if (r.changed) seen = true;
          if (r.passed) { done.push({ a, passed: true }); continue; }
          for (const h of r.hits) {
            const stop = stat.stops[h.stop], name = stop?.name.trim() ?? a.label;
            const w = h.late ? ruleHitAlert(h, "leave", name, "el") : alertHitWording(h, name);
            out.push({ a, h, name, text: `🚌 ${hitText(h, name)}`, title: w.title, body: w.body, url: stop ? walkUrl([stop.lat, stop.lon]) : undefined });
          }
          if (a.apns?.la && a.leaveSent) cards.push(a);
          continue;
        }
        const first = (!!a.push || !!a.apns) && !a.everyBus;
        if (first && a.hit) {   // its bus fired already: no more pushes, only that bus on the card
          const was = a.hit.seenAt;
          if (a.hit.line === line && this.follow(a, live, stat, nowS)) { done.push({ a, passed: true }); continue; }
          seen ||= a.hit.seenAt !== was;
          if (a.apns?.la) cards.push(a);
          continue;
        }
        let hits: (RuleHit & { key?: string })[];
        if (a.rule) {
          const before = a.watch.fired.length;
          hits = this.ruleCheck(a, a.rule, line, live, stat, nowS, etaCache);
          if (a.watch.fired.length !== before) seen = true;
        } else {
          const w = this.watches.get(a.id) ?? new AlertWatch(a.watch);
          this.watches.set(a.id, w);
          hits = w.check(a.spec, { [line]: live }, { [line]: stat }, nowS, this.citybus);
          a.watch = w.snapshot();
        }
        // The first bus: the nearest arrival alone; without a card the alert is done. A delay warning is not the
        // bus's arrival: it goes out, and neither ends the alert nor follows a bus (endsRule in the app's rules.dart).
        const arrivals = hits.filter(x => !x.late);
        if (first && arrivals.length) {
          const r = a.rule;
          const h = r ? arrivals.reduce((b, x) => (nearer(r.mode, x, b) ? x : b)) : arrivals.reduce((b, x) => (x.left < b.left ? x : b));
          const dropped = new Set(arrivals.filter(x => x !== h).map(x => x.key));
          if (r && dropped.size) a.watch = { ...a.watch, fired: a.watch.fired.filter(([k]) => !dropped.has(k)) };   // those buses may alert later
          hits = hits.filter(x => x.late || x === h);
          if (a.apns?.la) a.hit = { vehicle: h.vehicle, line: h.line, at: Math.floor(nowS), seenAt: Math.floor(nowS) };
          else done.push({ a, passed: false });
        }
        for (const h of hits) {
          const stop = stat.stops[h.stop], name = stop?.name.trim() ?? a.label;
          out.push({ a, h, name, text: `🚌 ${hitText(h, name)}`, url: stop ? walkUrl([stop.lat, stop.lon]) : undefined });
        }
        if (a.apns?.la) cards.push(a);
      }
      const ends = this.close(done);
      if ((out.length || done.length || seen) && await this.save()) for (const m of out) {
        if (m.a.apns) this.apnsHit(m.a, m.h, m.name, live, stat);
        else if (m.title != null) {
          if (m.a.push) this.tell(m.a, m.body ?? m.text, m.url, m.title);
          else this.tell(m.a, `${m.title}\n${m.body ?? m.text}`, m.url);
        } else this.tell(m.a, m.text, m.url, alertTitle(m.h.line, m.name));
      }
      ends();
      for (const a of cards) this.updateCard(a, nowS);
    });
  }

  // «Πες μου πότε να φύγω» (RuleKind.leave): the first bus within n minutes fires once ("leave now"); the bot
  // holds that bus (a.leaveSent) and sends one delayed update when its ETA slips by 3 minutes or more; when
  // the bus passes the stop the alert is done. Every-bus and Telegram alerts fire each eligible bus once,
  // without a lock (AlertWatch and the app's everyBus rule).
  private leaveCheck(a: SavedAlert, line: string, live: LineLive, stat: LineStatic, nowS: number, etaCache?: SnapshotEtaCache): { hits: RuleHit[]; passed: boolean; changed: boolean } {
    const none = { hits: [] as RuleHit[], passed: false, changed: false };
    if (nowS > a.spec.until) return none;
    const l = a.spec.lines.find(x => x.line === line);
    if (!l) return none;
    // A lock belongs to its own line: other-line polls neither clear it nor fire a bus of another line.
    if (a.leaveSent && a.leaveSent.line !== line) return none;
    const etaAt = (v: LineLive["vehicles"][number], at: AlertSpec["lines"][number]["variants"][number], variant: LineStatic["variants"][string]) => {
      const stops = variant.stops;
      const left = approaching(stops, at.i, v, nowS, stat);
      if (left == null || left < 1) return null;
      const recovered = stops[at.i - left + 1];
      const vEta = recovered && recovered !== v.next_stop_id ? { ...v, next_stop_id: recovered } : v;
      const eta_s = etaTo(at.id, variant, stat, vEta, at.i, nowS, this.citybus, etaCache);
      return eta_s == null ? null : { left, eta_s, stop: stops[at.i] };
    };
    let changed = false;
    if (a.leaveSent) {
      const s = a.leaveSent, v = live.vehicles.find(x => x.id === s.vehicleId);
      const fresh = !!v && nowS - v.position_at <= MAX_FIX_AGE_S;
      if (fresh && v!.variant) {
        const at = l.variants.find(x => x.id === v!.variant), variant = at && stat.variants[at.id];
        if (v!.variant !== s.variant || !at || !variant) {
          delete a.leaveSent; changed = true;   // off its variant or unknown data: resume selection
        } else {
          if (pastStop(stat, variant.stops, at.i, v!)) { delete a.leaveSent; return { hits: [], passed: true, changed: true }; }
          if (at.name != null && stat.stops[variant.stops[at.i]]?.name.trim() !== at.name) return none;
          const seenSec = Math.floor(nowS);
          if (s.seenAt !== seenSec) { s.seenAt = seenSec; changed = true; }
          // The Live Activity's tracked bus is the same bus: keep its lost timer fresh too, or tick() ends it.
          if (a.hit && a.hit.line === line && a.hit.seenAt !== Math.max(a.hit.seenAt, seenSec)) {
            a.hit.seenAt = Math.max(a.hit.seenAt, seenSec); changed = true;
          }
          const got = etaAt(v!, at, variant);
          if (!got) return { hits: [], passed: false, changed };
          const slip = leaveDelaySlipS({ initialEtaS: s.etaS, initialAtS: s.atS, currentEtaS: got.eta_s, nowS, alreadyNotified: s.delayedNotified });
          if (slip == null) return { hits: [], passed: false, changed };
          s.delayedNotified = true;
          return { hits: [{ line, vehicle: v!.id, left: got.left, stop: got.stop, delay_s: v!.delay_s, eta_s: got.eta_s, leaveDelayS: slip }], passed: false, changed: true };
        }
      } else {
        const seenAt = s.seenAt ?? s.atS;
        if (nowS - seenAt < HIT_LOST_S && nowS - s.atS < HIT_MAX_S) return none;
        delete a.leaveSent; changed = true;   // lost for 3 minutes or followed 20 minutes: resume selection
      }
    }
    const n = a.rule?.n ?? a.spec.n;
    const fired = new Map(a.watch.until === a.spec.until ? a.watch.fired : []);
    for (const [k, t] of fired) if (nowS - t > RULE_KEEP_S) fired.delete(k);
    const ready: { key: string; variant: string; hit: RuleHit }[] = [];
    const late: RuleHit[] = [];
    let lateChanged = false;
    for (const v of live.vehicles) {
      if (!(nowS - v.position_at <= MAX_FIX_AGE_S) || !v.variant) continue;
      const at = l.variants.find(x => x.id === v.variant), variant = at && stat.variants[at.id];
      if (!at || !variant) continue;
      if (at.name != null && stat.stops[variant.stops[at.i]]?.name.trim() !== at.name) continue;
      if (pastStop(stat, variant.stops, at.i, v)) continue;
      const got = etaAt(v, at, variant);
      if (!got) continue;
      const key = alertKey(line, v, at.i), olds = legacyAlertKeys(line, v, at.i);
      // The rule's separate delay warning (RuleWatcher.check in the app): before the lock only, once per bus.
      const lateKey = `late|${key}`;
      const lateMin = a.rule?.lateMin;
      if (lateMin != null && got.eta_s <= 3600 && (v.delay_s ?? 0) >= lateMin * 60 && !fired.has(lateKey)) {
        fired.set(lateKey, nowS);
        late.push({ line, vehicle: v.id, left: got.left, stop: got.stop, delay_s: v.delay_s, eta_s: got.eta_s, late: true });
        lateChanged = true;
      }
      if (got.eta_s > n * 60) continue;
      if (fired.has(key) || olds.some(k => fired.has(k))) continue;
      ready.push({ key, variant: v.variant, hit: { line, vehicle: v.id, left: got.left, stop: got.stop, delay_s: v.delay_s, eta_s: got.eta_s, leaveNow: true } });
    }
    const watchChanged = a.watch.until !== a.spec.until;
    if (!ready.length) {
      if (watchChanged || changed || lateChanged) a.watch = { until: a.spec.until, fired: [...fired] };
      return { hits: late, passed: false, changed: changed || watchChanged || lateChanged };
    }
    const firstOnly = (!!a.push || !!a.apns) && !a.everyBus;
    if (firstOnly) {
      const best = ready.reduce((b, x) => ((x.hit.eta_s ?? Infinity) < (b.hit.eta_s ?? Infinity) ? x : b));
      fired.set(best.key, nowS);
      a.watch = { until: a.spec.until, fired: [...fired] };
      a.leaveSent = { vehicleId: best.hit.vehicle, line, variant: best.variant, etaS: best.hit.eta_s!, atS: nowS, seenAt: Math.floor(nowS), delayedNotified: false };
      if (a.apns?.la) a.hit = { vehicle: best.hit.vehicle, line, at: Math.floor(nowS), seenAt: Math.floor(nowS) };
      return { hits: [...late, best.hit], passed: false, changed: true };
    }
    for (const x of ready) fired.set(x.key, nowS);
    a.watch = { until: a.spec.until, fired: [...fired] };
    return { hits: [...late, ...ready.map(x => x.hit)], passed: false, changed: true };
  }

  // The hits of an alert with the app's rule on a poll of its line (RuleWatcher.check in the app's rules.dart):
  // each trip fires once as an arrival (n minutes or n stops before the stop) and once as a delay warning. The
  // fired trips live in a.watch, saved with the alert, and clear with a new spec.until as AlertWatch's do.
  private ruleCheck(a: SavedAlert, r: ApnsRule, line: string, live: LineLive, stat: LineStatic, nowS: number, etaCache?: SnapshotEtaCache): (RuleHit & { key: string })[] {
    const fired = new Map(a.watch.until === a.spec.until ? a.watch.fired : []);
    for (const [k, t] of fired) if (nowS - t > RULE_KEEP_S) fired.delete(k);
    const hits: (RuleHit & { key: string })[] = [];
    if (nowS <= a.spec.until) for (const l of a.spec.lines) if (l.line === line) for (const v of live.vehicles) {
      // As RuleWatcher.check: a fresh fix of unknown variant says nothing; another variant or a stop
      // passed by both next_stop_id and position ends the run, so its next one alerts again.
      if (!(nowS - v.position_at <= MAX_FIX_AGE_S) || !v.variant) continue;
      const at = l.variants.find(x => x.id === v.variant);
      const drop = () => { for (const x of l.variants) {
        for (const k of [alertKey(line, v, x.i), ...legacyAlertKeys(line, v, x.i, x.id)]) {
          fired.delete(k); fired.delete(`late|${k}`);
        }
      } };
      if (!at) { drop(); continue; }
      const variant = stat.variants[at.id], stops = variant?.stops;
      if (!variant || !stops || (at.name != null && stat.stops[stops[at.i]]?.name.trim() !== at.name)) continue;
      if (pastStop(stat, stops, at.i, v)) { drop(); continue; }
      const left = approaching(stops, at.i, v, nowS, stat);
      if (left == null) continue;
      const recovered = stops[at.i - left + 1];
      const vEta = recovered && recovered !== v.next_stop_id ? { ...v, next_stop_id: recovered } : v;
      const eta_s = etaTo(at.id, variant, stat, vEta, at.i, nowS, this.citybus, etaCache);
      const key = alertKey(line, v, at.i), olds = legacyAlertKeys(line, v, at.i);
      const old = olds.find(k => fired.has(k)), oldLate = olds.map(k => `late|${k}`).find(k => fired.has(k));
      if (old != null && !fired.has(key)) fired.set(key, fired.get(old)!);
      if (oldLate != null && !fired.has(`late|${key}`)) fired.set(`late|${key}`, fired.get(oldLate)!);
      const h = { line, vehicle: v.id, left, stop: stops[at.i], delay_s: v.delay_s, eta_s };
      // Within the hour only: a bus waiting at its start grows a delay long before it matters.
      if (r.lateMin != null && eta_s != null && eta_s <= 3600 && (v.delay_s ?? 0) >= r.lateMin * 60 && !fired.has(`late|${key}`)) {
        fired.set(`late|${key}`, nowS);
        hits.push({ ...h, late: true, key: `late|${key}` });
      }
      const fire = r.mode === "minutes" ? eta_s != null && eta_s <= r.n * 60 : left >= 1 && left <= r.n;
      if (!fire || fired.has(key)) continue;
      fired.set(key, nowS);
      hits.push({ ...h, key });
    }
    a.watch = { until: a.spec.until, fired: [...fired] };
    return hits;
  }

  // The tracked bus on a poll of its line: true when it passed the stop (on another variant, or both its next
  // stop and position are past the boarding stop, pastStop); seenAt moves on while it is still coming.
  private follow(a: SavedAlert, live: LineLive, stat: LineStatic, nowS: number): boolean {
    const hit = a.hit!, v = live.vehicles.find(x => x.id === hit.vehicle);
    const l = a.spec.lines.find(x => x.line === hit.line);
    if (!v || !l || !(nowS - v.position_at <= MAX_FIX_AGE_S)) return false;
    const mine = l.variants.filter(x => x.id === v.variant);
    if (v.variant && !mine.length) return true;
    for (const at of mine) {
      const stops = stat.variants[at.id]?.stops;
      if (!stops) continue;
      if (pastStop(stat, stops, at.i, v)) return true;
      if (approaching(stops, at.i, v, nowS, stat) != null) {
        hit.seenAt = Math.max(hit.seenAt, Math.floor(nowS));
        return false;
      }
    }
    return false;
  }

  // Ends alerts whose bus came: a one-off alert goes, a recurring one rests until its window's end (and its Live
  // Activity goes). Changes the state only: the caller saves, then calls what this returns to end the cards.
  private close(done: { a: SavedAlert; passed: boolean }[]): () => void {
    if (!done.length) return () => {};
    const ends = done.map(({ a, passed }) => {
      const t = a.apns && { ...a.apns }, line = a.hit?.line;
      return () => this.endOwnCard(a, passed, t, line);
    });
    const gone = new Set(done.filter(x => !x.a.rep).map(x => x.a));
    this.remove(a => gone.has(a));
    for (const { a } of done) if (a.rep) {
      a.doneUntil = a.spec.until;
      delete a.hit;
      delete a.leaveSent;
      if (a.apns) delete a.apns.la;
    }
    return () => { for (const f of ends) f(); };
  }

  // An alert push of a hit, with what the app opens on a tap (parseOpen in the app's background/service.dart).
  private apnsHit(a: SavedAlert, h: RuleHit, name: string, live: LineLive, stat: LineStatic) {
    const stop = stat.stops[h.stop], v = live.vehicles.find(x => x.id === h.vehicle);
    const { title, body } = h.leaveDelayS != null
      ? alertHitWording(h, name, a.apns!.lang)
      : a.rule ? ruleHitAlert(h, a.rule.kind, name, a.apns!.lang)
      : a.spec.kind === "leave" ? ruleHitAlert(h, "leave", name, a.apns!.lang) : hitAlert(h, name, a.apns!.lang);
    const open = { line: h.line, vehicle: h.vehicle, stop: name, lat: stop?.lat ?? 0, lon: stop?.lon ?? 0,
      busLat: v?.lat ?? null, busLon: v?.lon ?? null, variant: v?.variant ?? null, city: this.d.city ?? "athens" };
    this.apnsAlert(a, title, body, open);
  }

  private apnsAlert(a: SavedAlert, title: string, body: string, open?: Record<string, unknown>) {
    const t = a.apns!;
    const push: ApnsPush = { token: t.token, env: t.env, type: "alert", priority: 10,
      payload: { aps: { alert: { title, body }, sound: "default" }, ...(open && { open }) } };
    this.apnsHigh.push({ alert: a.id, push });
  }

  // The Live Activity's state now: the bus nearest the boarding stop on any of the alert's lines (each from
  // its last poll). Sent only when it changed.
  private updateCard(a: SavedAlert, nowS: number) {
    const t = a.apns!, hit = a.hit;
    let best: (CardBus & { vehicle: string }) | null = null;
    for (const l of a.spec.lines) {
      const got = this.lastLive.get(l.line);
      if (got && (!hit || hit.line === l.line)) for (const b of nearBuses(l, got.live, got.stat, got.nowS, this.citybus, got.etaCache))
        if (hit ? b.vehicle === hit.vehicle : !best || (b.eta_s ?? Infinity) < (best.eta_s ?? Infinity) || (b.eta_s == null && best.eta_s == null && b.left < best.left)) best = b;
    }
    if (hit && !best) return;   // the bus that fired is out of sight for now: the card stays as it was
    const prev = this.cards.get(a.id);
    const start = best && (prev?.vehicle === best.vehicle && prev.start ? prev.start : best.left + 1);
    const progress = best && start ? Math.round(100 * (start - best.left) / start) : -1;
    const state = cardState(best, { line: a.spec.lines[0].line, stop: a.label }, nowS, progress, t.lang);
    const json = JSON.stringify(state);
    const ts = Math.floor(this.d.now() / 1000);
    if (prev?.json === json && ts - prev.at < LA_KEEP_S) return;
    this.cards.set(a.id, { state, json, at: ts, ...(best && { vehicle: best.vehicle, start: start! }) });
    // keep: a card update changes no saved state, so a failed save of Telegram updates must not drop it
    this.apnsLow.push({ keep: true, alert: a.id, push: { token: t.la!, env: t.env, type: "liveactivity", priority: 5,
      payload: { aps: { timestamp: ts, event: "update", "stale-date": ts + LA_STALE_S, "content-state": state } } } });
  }

  // The Live Activity's end: its last state, the bar full; it leaves the lock screen a minute later. passed:
  // "the bus passed", for 90 s. t, line: the device and the tracked line as they were (close() drops them).
  private endCard(a: SavedAlert, passed = false, t = a.apns, line = a.hit?.line ?? a.spec.lines[0].line) {
    const prev = this.cards.get(a.id);
    this.cards.delete(a.id);
    if (!t?.la) return;
    const ts = Math.floor(this.d.now() / 1000);
    const state = passed ? passedState({ line, stop: a.label }, t.lang) : endState(prev?.state ?? null, { line, stop: a.label }, t.lang);
    // Drop any queued priority-5 update for this Live Activity so it cannot race with the end event.
    this.apnsLow = this.apnsLow.filter(q => q.push.token !== t.la);
    this.apnsHigh.push({ keep: true, push: { token: t.la, env: t.env, type: "liveactivity", priority: 10,
      payload: { aps: { timestamp: ts, event: "end", "dismissal-date": ts + (passed ? LA_PASSED_S : LA_DISMISS_S), "content-state": state } } } });
  }

  // A stopped alert's Live Activity ends, unless an alert left still drives it (the app made a new alert for the
  // same card): then only this alert's last state goes.
  private endOwnCard(a: SavedAlert, passed = false, t = a.apns, line = a.hit?.line ?? a.spec.lines[0].line) {
    const la = t?.la;
    if (la && this.state.alerts.some(x => x !== a && x.apns?.la === la)) this.cards.delete(a.id);
    else this.endCard(a, passed, t, line);
  }

  // One rail stop's board: one request at a time, never within 20 s. On an error, back off as poll() does.
  private async pollStop(stop: string) {
    const now = this.d.now();
    let st = this.stops.get(stop);
    if (!st) this.stops.set(stop, (st = { next: 0, busy: false, errors: 0 }));
    if (st.busy || now < st.next) return;
    st.busy = true;
    try {
      const r = await this.d.get(`${this.d.urls.api}/v2/stops/${encodeURIComponent(stop)}`);
      const after = this.d.now(), skew = r.date != null ? r.date - after : 0;
      // The server does not know the stop: its alerts are of nothing. Any other 404 (an edge, a proxy) is an error.
      if (r.status === 404 && (r.body as { error?: unknown } | null)?.error === "unknown_stop") {
        await this.mutate(async () => {
          this.state.rails = this.rails.filter(a => a.spec.stop !== stop);
          await this.save();
        });
        st.next = after + STOP_GAP_MS;
        return;
      }
      const body = r.body as { arrivals?: unknown; sources?: unknown } | null;
      if (r.status !== 200 || !body || !Array.isArray(body.arrivals)) throw new Error(`stop ${r.status}`);
      // The stop's own source still loading or without data answers empty arrivals: no train is not a strike then.
      const own = stop.slice(0, stop.indexOf(":"));
      const src = Array.isArray(body.sources) ? (body.sources as { id?: unknown; state?: unknown }[]).find(x => x?.id === own) : undefined;
      if (src?.state === "warming_up" || src?.state === "down") throw new Error(`stop ${own} ${src.state}`);
      st.errors = 0;
      st.next = after + STOP_GAP_MS;
      await this.checkStop(stop, body.arrivals as V2Arrival[], (after + skew) / 1000);
    } catch (e) {
      st.errors++;
      st.next = this.d.now() + Math.min(60_000, 10_000 * 2 ** (st.errors - 1));
      console.error(`stop ${stop}:`, (e as Error).message);
    } finally {
      st.busy = false;
    }
  }

  private async checkStop(stop: string, arrivals: V2Arrival[], nowS: number) {
    return this.mutate(async () => {
      const out: { a: SavedRail; text: string }[] = [];
      for (const a of this.rails) {   // read now: alerts stopped during the request are gone
        if (a.spec.stop !== stop) continue;
        const fired = new Map(a.fired);
        const r = railCheck(a.spec, arrivals, nowS, fired);
        a.fired = [...fired];
        for (const h of r.hits) out.push({ a, text: `🚇 ${railHitText(a.spec, h, nowS)}` });
        if (r.none && !a.said && !a.spec.run) {
          a.said = true;
          out.push({ a, text: `⚠️ ${railNoneText(a.spec)}` });
        }
      }
      if (out.length && await this.save())   // as check(): nothing goes out when the save fails
        for (const { a, text } of out) {
          if (a.push) this.pushQueue.push({ alert: a.id, sub: a.push, data: JSON.stringify({ title: a.spec.label, body: text, tag: a.id }) });
          else if (a.chat != null) this.send(a.chat, text, a.id);
        }
    });
  }

  // To the alert's chat (with its stop buttons) or push subscription. The push title names the line and stop.
  private tell(a: SavedAlert, text: string, url?: string, title = alertTitle(a.spec.lines[0].line, a.label)) {
    if (a.push) this.pushQueue.push({ alert: a.id, sub: a.push, data: JSON.stringify({ title, body: text, tag: a.id }) });
    else if (a.chat != null) this.send(a.chat, text, a.id, url);
  }

  // 404/410: the browser dropped the subscription, so its alerts go.
  private async pushOne(sub: PushSub, data: string) {
    const status = await this.d.push(sub, data);
    if (status === 404 || status === 410) {
      await this.mutate(async () => {
        this.remove(a => a.push?.endpoint === sub.endpoint);
        this.state.rails = this.rails.filter(a => a.push?.endpoint !== sub.endpoint);
        this.pushQueue = this.pushQueue.filter(q => q.sub.endpoint !== sub.endpoint);
        await this.save();
      });
    } else if (status < 200 || status >= 300) console.error(`push: ${status || "network"}`);
  }

  // 410, BadDeviceToken or Unregistered: the device token's alerts go (as a web push 404/410); the same of a
  // Live Activity token ends only the card: the alerts go on as pushes.
  // An alert push that met no answer, 429 or 5xx goes again, at most 3 times (APNS_RETRY_MS). A card update
  // does not: the next poll sends a newer one.
  private async apnsOne(m: ApnsQueued) {
    if (!this.d.apns) return;
    const p = m.push;
    const r = await this.d.apns(p);
    if (r.status === 410 || (r.reason && APNS_GONE.has(r.reason))) {
      await this.mutate(async () => {
        if (p.type === "alert") {
          for (const a of this.state.alerts) if (a.apns?.token === p.token) this.cards.delete(a.id);
          this.remove(a => a.apns?.token === p.token);
          this.apnsHigh = this.apnsHigh.filter(q => q.push.token !== p.token);
          this.apnsLow = this.apnsLow.filter(q => q.push.token !== p.token);
          this.retries = this.retries.filter(x => x.m.push.token !== p.token);
        } else {
          for (const a of this.state.alerts) if (a.apns?.la === p.token) { delete a.apns.la; this.cards.delete(a.id); }
          this.apnsHigh = this.apnsHigh.filter(q => q.push.token !== p.token);
          this.apnsLow = this.apnsLow.filter(q => q.push.token !== p.token);
        }
        await this.save();
      });
    } else if (r.status < 200 || r.status >= 300) {
      console.error(`apns ${p.type}: ${r.status || "network"} ${r.reason ?? ""}`);
      const tries = m.tries ?? 0, now = this.d.now();
      if (p.type === "alert" && (r.status === 0 || r.status === 429 || r.status >= 500) && tries < APNS_RETRY_MS.length)
        this.retries.push({ at: now + APNS_RETRY_MS[tries], m: { ...m, keep: true, tries: tries + 1, first: m.first ?? now } });
    }
  }

  private send(chat: number, text: string, alertId?: string, url?: string, keep = false) {
    const body: Record<string, unknown> = { chat_id: chat, text, disable_web_page_preview: true };
    if (alertId) body.reply_markup = { inline_keyboard: [
      ...(url ? [[{ text: "🚶 Πώς πάω στη στάση", url }]] : []),
      [
        { text: "Σταμάτα", callback_data: this.cb(`stop:${alertId}`) }, { text: "Απεγγραφή από όλα", callback_data: "all" },
      ],
    ] };
    this.tgQueue.push({ method: "sendMessage", body, ...(keep && { keep: true }) });
  }

  private remove(f: (a: SavedAlert) => boolean) {
    for (const a of this.state.alerts) if (f(a)) this.watches.delete(a.id);
    this.state.alerts = this.state.alerts.filter(a => !f(a));
  }

  private async save(): Promise<boolean> {
    try {
      await this.d.save(this.state);
      if (this.mark) this.mark = this.snap();
      return true;
    } catch (e) {
      console.error("save failed:", (e as Error).message);
      return false;
    }
  }
}

const owns = (a: SavedAlert, owner: number | string) =>
  typeof owner === "number" ? a.chat === owner : a.push ? a.push.endpoint === owner : !!a.apns && `apns:${a.apns.token}` === owner;

// The iPhone app's device as the bot keeps it: hex tokens of a sane length, a known APNs host, a known language.
export function apnsTarget(x: unknown): ApnsTarget | null {
  const t = x as Record<string, unknown> | null;
  if (!t || typeof t !== "object") return null;
  if (typeof t.token !== "string" || !/^[0-9a-fA-F]{64,256}$/.test(t.token) || (t.env !== "prod" && t.env !== "sandbox")) return null;
  if (t.la !== undefined && (typeof t.la !== "string" || !/^[0-9a-fA-F]{64,512}$/.test(t.la))) return null;
  if (t.lang !== undefined && t.lang !== "el" && t.lang !== "en") return null;
  return { token: t.token.toLowerCase(), env: t.env, ...(t.la !== undefined && { la: (t.la as string).toLowerCase() }), lang: (t.lang as Lang | undefined) ?? "el" };
}

interface SnapshotEtaCache {
  projections: Map<string, ProjectedCandidate[]>;
  arrivals: Map<string, number | null>;
}

function createSnapshotEtaCache(): SnapshotEtaCache {
  return { projections: new Map(), arrivals: new Map() };
}

// The buses of one alert line that are coming to its boarding stop: stops left, and seconds to it when the
// line's shape gives a time.
// citybus: a citybus.gr city, whose time comes from the vehicle's own speed (no path_speeds; src/lib/eta.ts).
function nearBuses(l: AlertSpec["lines"][number], live: LineLive, stat: LineStatic, nowS: number, citybus: boolean, etaCache?: SnapshotEtaCache): (CardBus & { vehicle: string })[] {
  const out: (CardBus & { vehicle: string })[] = [];
  for (const v of live.vehicles) {
    const at = l.variants.find(x => x.id === v.variant), variant = at && stat.variants[at.id];
    const stops = variant?.stops;
    if (!at || !variant || !stops || (at.name != null && stat.stops[stops[at.i]]?.name.trim() !== at.name)) continue;
    const left = approaching(stops, at.i, v, nowS, stat);
    if (left == null || left < 1) continue;
    out.push({ vehicle: v.id, line: l.line, stop: stat.stops[stops[at.i]]?.name ?? at.name ?? "", left, delay_s: v.delay_s,
      eta_s: etaTo(at.id, variant, stat, v, at.i, nowS, citybus, etaCache) });
  }
  return out;
}

// Seconds from nowS until the vehicle reaches stop i of its variant, or null when the shape gives no time.
function etaTo(
  variantId: string,
  variant: LineStatic["variants"][string],
  stat: LineStatic,
  v: LineLive["vehicles"][number],
  i: number,
  nowS: number,
  citybus: boolean,
  cache?: SnapshotEtaCache,
): number | null {
  if (v.next_stop_id === null) return null;
  let at: number | null | undefined;
  let etaKey: string | undefined;
  if (cache) {
    etaKey = `${variantId}\0${v.id}\0${v.next_stop_id}\0${i}`;
    at = cache.arrivals.get(etaKey);
    if (at !== undefined) return at == null ? null : Math.max(0, at - nowS);
  }
  let cands: ProjectedCandidate[] | undefined;
  if (cache) {
    const projKey = `${variantId}\0${v.id}`;
    cands = cache.projections.get(projKey);
    if (!cands) {
      cands = projectVehicle(variant, v);
      cache.projections.set(projKey, cands);
    }
  }
  at = stopEtaAt(variant, stat.stops, v, i, citybus, cands);
  if (cache && etaKey !== undefined) cache.arrivals.set(etaKey, at);
  return at == null ? null : Math.max(0, at - nowS);
}

// A rule's first bus (firstHits in the app's rules.dart): by the rule's own measure first, then the other; a
// missing time counts as far.
const nearer = (mode: ApnsRule["mode"], a: RuleHit, b: RuleHit) => {
  const s = a.left - b.left, e = (a.eta_s ?? Infinity) - (b.eta_s ?? Infinity);
  const [first, then] = mode === "stops" ? [s, e] : [e, s];
  return first !== 0 && !Number.isNaN(first) ? first < 0 : then < 0;
};

// The app's rule as the bot keeps it, or null: whole numbers in range (minutes 1..60, stops 1..30, late 1..60
// minutes), and a window of weekdays (bit 0 Monday) and Athens minutes, at least one minute long.
function apnsRule(x: unknown): ApnsRule | null {
  const r = x as Record<string, unknown> | null;
  if (!r || typeof r !== "object" || Array.isArray(r)) return null;
  const int = (v: unknown, lo: number, hi: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;
  const { mode, n, kind, lateMin } = r;
  if ((mode !== "minutes" && mode !== "stops") || (kind !== undefined && kind !== "arrive" && kind !== "leave")) return null;
  if (kind === "leave" && mode !== "minutes") return null;
  if (!int(n, 1, kind === "leave" ? 120 : mode === "minutes" ? 60 : 30)) return null;
  if (lateMin !== undefined && lateMin !== null && !int(lateMin, 1, 60)) return null;
  const { marginMin, fallbackWalkMin, dynamicWalk } = r;
  if ((marginMin !== undefined || fallbackWalkMin !== undefined || dynamicWalk !== undefined) && kind !== "leave") return null;
  if (marginMin !== undefined && !int(marginMin, 1, 10)) return null;
  if (fallbackWalkMin !== undefined && !int(fallbackWalkMin, 1, 60)) return null;
  if (dynamicWalk !== undefined && typeof dynamicWalk !== "boolean") return null;
  let window: ApnsRule["window"];
  if (r.window !== undefined) {
    const w = r.window as Record<string, unknown> | null;
    if (!w || typeof w !== "object" || Array.isArray(w) || !int(w.days, 1, 127) || !int(w.startMin, 0, 1438) || !int(w.endMin, w.startMin + 1, 1440)) return null;
    window = { days: w.days, startMin: w.startMin, endMin: w.endMin };
  }
  return { mode, n, ...(kind !== undefined && { kind }), ...(lateMin != null && { lateMin }), ...(window && { window }),
    ...(marginMin !== undefined && { marginMin: marginMin as number }),
    ...(fallbackWalkMin !== undefined && { fallbackWalkMin: fallbackWalkMin as number }),
    ...(dynamicWalk !== undefined && { dynamicWalk: dynamicWalk as boolean }) };
}

// A subscription the bot may send to: https, a known push service, keys of the right size.
function pushSub(x: unknown): PushSub | null {
  const s = x as PushSub | null;
  if (!s || typeof s.endpoint !== "string" || s.endpoint.length > 1024 || !s.keys) return null;
  const { p256dh, auth } = s.keys;
  if (typeof p256dh !== "string" || !/^[A-Za-z0-9_-]{87}$/.test(p256dh) || typeof auth !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(auth)) return null;
  let u: URL;
  try { u = new URL(s.endpoint); } catch { return null; }
  if (u.protocol !== "https:" || u.port || u.username || !PUSH_HOSTS.some(h => h.test(u.hostname))) return null;
  return { endpoint: s.endpoint, keys: { p256dh, auth } };
}

// A shared trip from the page, or null: a start and end label, clock times, duration, changes and 1..8 rides.
function tripSpec(x: unknown): { from: string; to: string; depart: string; arrive: string; mins: number; transfers: number;
  rides: { line: string; from: string; to: string; headsign: string; at?: string }[]; url?: string; city?: string } | null {
  const r = x as Record<string, unknown> | null;
  if (!r || typeof r !== "object" || Array.isArray(r)) return null;
  const text = (v: unknown, min: number, max: number) => typeof v === "string" && v.length >= min && v.length <= max;
  const clock = (v: unknown) => typeof v === "string" && /^([01]?\d|2[0-3]):[0-5]\d$/.test(v);
  if (!text(r.from, 1, 120) || !text(r.to, 1, 120) || !clock(r.depart) || !clock(r.arrive)) return null;
  if (typeof r.mins !== "number" || !Number.isInteger(r.mins) || r.mins < 1 || r.mins > 2880) return null;
  if (typeof r.transfers !== "number" || !Number.isInteger(r.transfers) || r.transfers < 0 || r.transfers > 20) return null;
  if (r.url !== undefined && !text(r.url, 0, 2048)) return null;
  if (r.city !== undefined && !text(r.city, 1, 40)) return null;
  const rides = r.rides;
  if (!Array.isArray(rides) || rides.length < 1 || rides.length > 8) return null;
  const out: { line: string; from: string; to: string; headsign: string; at?: string }[] = [];
  for (const item of rides) {
    const q = item as Record<string, unknown> | null;
    if (!q || typeof q !== "object" || Array.isArray(q)) return null;
    if (!text(q.line, 1, 120) || !/^[A-Za-z0-9_-]+:\S+$/.test(q.line as string)) return null;
    if (!text(q.from, 1, 120) || !text(q.to, 1, 120) || !text(q.headsign, 0, 120)) return null;
    if (q.at !== undefined && !clock(q.at)) return null;
    out.push({ line: q.line as string, from: q.from as string, to: q.to as string, headsign: q.headsign as string, ...(q.at !== undefined && { at: q.at as string }) });
  }
  return { from: r.from as string, to: r.to as string, depart: r.depart as string, arrive: r.arrive as string,
    mins: r.mins, transfers: r.transfers, rides: out, ...(r.url !== undefined && { url: r.url as string }), ...(r.city !== undefined && { city: r.city as string }) };
}

// A link in a shared trip's button: https on staseis.gr (or a subdomain), else the site's front page.
function safeTripUrl(x: unknown): string {
  if (typeof x !== "string" || x.length > 2048) return TRIP_URL;
  try {
    const u = new URL(x);
    if (u.protocol !== "https:" || u.username || u.password || u.port) return TRIP_URL;
    if (u.hostname !== "staseis.gr" && !u.hostname.endsWith(".staseis.gr")) return TRIP_URL;
    return u.href;
  } catch { return TRIP_URL; }
}

// A rail alert's spec from the page, or null: its own stop and line (the /v2 ids), a head sign or two, 1..20 min.
function railSpec(x: unknown): Omit<RailSpec, "until"> | null {
  const r = x as Record<string, unknown> | null;
  if (!r || typeof r !== "object") return null;
  const text = (v: unknown, max: number) => typeof v === "string" && v.length >= 1 && v.length <= max;
  const ref = /^(stasy|proastiakos):/;
  if (!text(r.stop, 120) || !ref.test(r.stop as string) || !text(r.line, 120) || !ref.test(r.line as string)) return null;
  if (!text(r.name, 80) || !text(r.label, 80) || !text(r.toward, 80)) return null;
  const heads = r.heads;
  if (!Array.isArray(heads) || heads.length < 1 || heads.length > 12 || !heads.every(h => text(h, 80))) return null;
  if (typeof r.min !== "number" || !Number.isInteger(r.min) || r.min < 1 || r.min > 20) return null;
  if (r.run !== undefined && !text(r.run, 120)) return null;
  return {
    stop: r.stop as string, name: r.name as string, line: r.line as string, label: r.label as string,
    toward: r.toward as string, heads: heads as string[], min: r.min, ...(r.run !== undefined && { run: r.run as string }),
  };
}

const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const DAYS = ["Δευ", "Τρί", "Τετ", "Πέμ", "Παρ", "Σάβ", "Κυρ"];
const repDays = (days: number) => days === 31 ? "Τις καθημερινές" : days === 127 ? "Κάθε μέρα" : days === 96 ? "Τα Σαββατοκύριακα" :
  "Κάθε " + DAYS.filter((_, k) => days & (1 << k)).join(", ");

const athens = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Athens", weekday: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
const WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const ymd = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Athens", year: "numeric", month: "2-digit", day: "2-digit" });
const parts = (f: Intl.DateTimeFormat, t: number) => Object.fromEntries(f.formatToParts(t).map(x => [x.type, x.value]));

// Athens wall time (that day, `min` minutes after midnight) as Unix s. One answer for a time that
// comes twice when the clocks go back, so a window keeps one end (the watch would fire again).
function athensAt(day: { year: string; month: string; day: string }, min: number): number {
  const wall = Date.UTC(+day.year, +day.month - 1, +day.day, 0, min);
  const offset = (t: number) => {   // Athens minus UTC at t
    const d = parts(ymd, t), h = parts(athens, t);
    return Date.UTC(+d.year, +d.month - 1, +d.day, +h.hour, +h.minute) - Math.floor(t / 60_000) * 60_000;
  };
  let t = wall - 2 * 3600_000;   // Athens is UTC+2 or +3
  t = wall - offset(t);
  return Math.floor((wall - offset(t)) / 1000);
}

// The end (Unix s) of the recurring alert's window if it is in it at `now` (ms), else null.
export function windowEnd(r: Rep, now: number): number | null {
  const p = parts(athens, now);
  const day = WEEK.indexOf(p.weekday), min = +p.hour * 60 + +p.minute;
  if (day < 0 || !(r.days & (1 << day)) || min < r.start || min >= r.start + r.len) return null;
  return athensAt(parts(ymd, now) as { year: string; month: string; day: string }, r.start + r.len);
}

// A recurring alert on the new index: every entry keeps its line, variant and stop name (at its old
// position if the name is still there, else the first stop of that name). False, and unchanged, if not.
function carry(a: SavedAlert, ix: TripIndex): boolean {
  const lines: AlertSpec["lines"] = [];
  for (const l of a.spec.lines) {
    const variants: AlertSpec["lines"][number]["variants"] = [];
    for (const v of l.variants) {
      const seq = ix.l[l.line]?.[v.id];
      if (!seq || v.name == null) return false;
      const at = (i: number) => ix.s[seq[i]]?.[0] === v.name;
      const i = v.i < seq.length && at(v.i) ? v.i : seq.findIndex((_, k) => at(k));
      if (i < 0) return false;
      variants.push({ ...v, i });
    }
    lines.push({ line: l.line, variants });
  }
  a.spec.lines = lines;
  a.ver = ix.v;
  return true;
}

const lineList = (a: SavedAlert) => a.spec.lines.map(l => l.line).join(", ");
const key = (s: string) => fold(s).replace(/\s+/g, " ").trim();

function isIndex(b: unknown): b is TripIndex {
  const x = b as TripIndex | null;
  return !!x && typeof x.v === "string" && Array.isArray(x.s) && !!x.l && typeof x.l === "object";
}
