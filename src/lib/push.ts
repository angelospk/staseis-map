// Web push for stop alerts: the bot on the VPS (bot/main.ts) watches the alert and pushes each hit, so it
// comes with the page closed. The link payload is the Telegram one (tglink.ts). Loaded with the planner.
// Rail alerts (railAlerts.ts) go the same way, with their own spec instead of a link.

import type { CityId } from "./cities";
import type { RailSpec } from "./railAlerts";

export const PUSH_URL = (import.meta.env.VITE_PUSH_URL || "https://push.staseis.gr").replace(/\/+$/, "");
// The bot's Telegram name (start links: t.me/<bot>?start=<payload>).
export const TG_BOT = "oasa_bus_bot";

// iPhones have PushManager only in a web app opened from the Home Screen.
export const canPush = () =>
  typeof navigator !== "undefined" && "serviceWorker" in navigator && typeof PushManager !== "undefined" &&
  typeof Notification !== "undefined" && Notification.permission !== "denied";

const bytes = (b64url: string) => Uint8Array.from(atob(b64url.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
const same = (a: ArrayBuffer | null | undefined, b: Uint8Array) => !!a && a.byteLength === b.length && new Uint8Array(a).every((x, k) => x === b[k]);

// The alert's id and end (Unix s), or null: no permission, no push service, or the server refused.
// A stop alert sends the link payload (p), a rail alert its spec (rail); the subscription goes with both.
async function startAlert(reg: ServiceWorkerRegistration, body: Record<string, unknown>): Promise<{ id: string; until: number | null } | null> {
  try {
    const signal = AbortSignal.timeout(15_000);
    const k = await fetch(`${PUSH_URL}/key`, { signal });
    const key = k.ok ? ((await k.json()) as { key?: unknown }).key : null;
    if (typeof key !== "string") return null;
    const want = bytes(key);
    let sub = await reg.pushManager.getSubscription();
    if (sub && !same(sub.options.applicationServerKey, want)) { await sub.unsubscribe(); sub = null; }   // the server's key changed
    sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: want });
    const r = await fetch(`${PUSH_URL}/alerts`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...body, sub: sub.toJSON() }), signal,
    });
    if (r.status !== 201) return null;
    const b = (await r.json()) as { id?: unknown; until?: unknown };
    return typeof b.id === "string" && (b.until === null || typeof b.until === "number") ? { id: b.id, until: b.until } : null;
  } catch {
    return null;
  }
}

// The app's alert rule (lib/core/rules.dart) as the bot keeps it; the page sends it for leave alerts.
export interface PushRule {
  mode: "minutes" | "stops"; n: number; kind?: "arrive" | "leave"; lateMin?: number | null;
  marginMin?: number; fallbackWalkMin?: number; dynamicWalk?: boolean;
  window?: { days: number; startMin: number; endMin: number };
}

// The bot watches each city on its own data: the payload's indexes are of that city's stop index.
// everyBus: true alerts for every bus; false (default, as the app) for the first bus only.
export const startPush = (reg: ServiceWorkerRegistration, payload: string, city: CityId, everyBus = false, rule?: PushRule) =>
  startAlert(reg, { p: payload, city, everyBus, ...(rule && { rule }) });

// A metro, tram or suburban arrival alert (railAlerts.ts); until is the server's.
export async function startRailPush(reg: ServiceWorkerRegistration, rail: Omit<RailSpec, "until">) {
  const r = await startAlert(reg, { rail });
  return r && typeof r.until === "number" ? { id: r.id, until: r.until } : null;
}

// A metro, tram or suburban alert in Telegram: the bot keeps the spec for 15 minutes and gives the start
// payload for its link (t.me/<bot>?start=<payload>); null when the server refused or did not answer.
export async function railTelegram(rail: Omit<RailSpec, "until">): Promise<string | null> {
  try {
    const r = await fetch(`${PUSH_URL}/alerts`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ rail, tg: true }), signal: AbortSignal.timeout(15_000),
    });
    const p = r.status === 201 ? ((await r.json()) as { p?: unknown }).p : null;
    return typeof p === "string" && /^r[0-9a-f]{20}$/.test(p) ? p : null;
  } catch {
    return null;
  }
}

// A planned trip to share in Telegram: the bot checks the names against the line data, keeps the trip for 15
// minutes and gives a start payload ("t" + a random code).
export interface TripShareSpec {
  from: string;
  to: string;
  depart: string;
  arrive: string;
  mins: number;
  transfers: number;
  rides: { line: string; from: string; to: string; headsign: string; at?: string }[];
  url?: string;
  city?: string;
}

// A trip in Telegram: the bot validates and keeps the trip for 15 minutes, then gives a start payload (t…) for
// its link (t.me/<bot>?start=<payload>); null when the server refused, did not answer or sent another payload.
export async function tripTelegram(trip: TripShareSpec): Promise<string | null> {
  try {
    const r = await fetch(`${PUSH_URL}/alerts`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ trip: { ...trip, city: trip.city }, tg: true }), signal: AbortSignal.timeout(15_000),
    });
    const p = r.status === 201 ? ((await r.json()) as { p?: unknown }).p : null;
    return typeof p === "string" && /^t[0-9a-f]{20}$/.test(p) ? p : null;
  } catch {
    return null;
  }
}

// Opens Telegram: the bot's start link when the trip reached it, else Telegram's share link (also before the
// bot has the trip protocol). `pre` is a window opened synchronously in the click, so popup blockers allow it.
export async function shareTripTelegram(trip: TripShareSpec, text: string, href: string, pre?: Window | null): Promise<boolean> {
  const p = await tripTelegram(trip);
  const url = p
    ? `https://t.me/${TG_BOT}?start=${p}`
    : `https://t.me/share/url?url=${encodeURIComponent(href)}&text=${encodeURIComponent(text)}`;
  if (pre) {
    try { pre.opener = null; pre.location.href = url; return !!p; } catch { /* closed: open another */ }
  }
  window.open(url, "_blank", "noopener,noreferrer");
  return !!p;
}

// keepalive: the request goes out even when the page is closing. Each stop is written down first and
// crossed out when the server confirms it; one left over is sent again on the next load (retryStops),
// until its alert would have ended anyway. A recurring alert's stop has no such end: keep it until confirmed.
const STOPS = "pushStops", KEEP_MS = 2 * 3600_000;
type PendingStop = [string, number, boolean?];
const pending = (): PendingStop[] => {
  try {
    const v = JSON.parse(localStorage.getItem(STOPS) ?? "[]");
    return Array.isArray(v) ? v.filter(x => Array.isArray(x) && typeof x[0] === "string" &&
      (x[2] === true || Date.now() - x[1] < KEEP_MS)) as PendingStop[] : [];
  } catch { return []; }
};
const keep = (list: PendingStop[]) => { try { localStorage.setItem(STOPS, JSON.stringify(list)); } catch { /* private mode */ } };

// Read again after each answer: another stop may have been written down meanwhile.
async function send(id: string) {
  try {
    const r = await fetch(`${PUSH_URL}/alerts/${encodeURIComponent(id)}`, { method: "DELETE", keepalive: true });
    if (r.ok) keep(pending().filter(x => x[0] !== id));
  } catch { /* offline: kept for the next load */ }
}

export async function stopPush(id: string, persistent = false) {
  keep([...pending().filter(x => x[0] !== id), [id, Date.now(), persistent]]);
  await send(id);
}

export async function retryStops() {
  try { if ((localStorage.getItem(STOPS) ?? "[]") === "[]") return; } catch { return; }
  const list = pending();
  keep(list);   // drops the expired ones
  for (const [id] of list) await send(id);
}
