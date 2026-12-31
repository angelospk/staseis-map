import { createHash } from "node:crypto";
import type { ApnsSend } from "./apns";
import { apnsTarget, type ApnsTarget, type Fetched } from "./bot";

const minute = 60;
const freshness = 20 * minute;
const cooldown = 6 * 60 * minute;
const lease = 30 * 24 * 60 * minute;
const maxAge = 48 * 60 * minute;
const lineId = /^oasa:[\p{Lu}]?\d{1,3}[\p{Lu}]?$/u;
const noticeId = /^(?:oasa|stasy):[A-Za-z0-9:_-]+$/;
const metroId = /^oasa:[MΜ][1-3]$/;
const tramId = /^oasa:[TΤ][67]$/;
const capability = /^Bearer ([0-9a-f]{64})$/;
const clockWindow = 10 * minute;
const serviceDay = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Athens", year: "numeric", month: "2-digit", day: "2-digit" });
const isoDate = /^\d{4}-\d{2}-\d{2}$/;
export const disruptionPath = "/line-disruptions";

function lineMatchesModes(line: string, modes: string[]): boolean {
  if (metroId.test(line)) return modes.includes("metro");
  if (tramId.test(line)) return modes.includes("tram");
  return modes.includes("bus") || modes.includes("trolley");
}

type Sub = {
  apns: ApnsTarget;
  lines: string[];
  revision: number;
  retry?: { id: string; attempts: number; after: number };
  since: number;
  expires: number;
  lastSent?: number;
  sent: [string, number][];
};
export type DisruptionState = Record<string, Sub | { expires: number }>;
const safeInt = (x: unknown): x is number => typeof x === "number" && Number.isSafeInteger(x);

// State is read from disk: reject malformed records before a tick or request can throw on them.
export function validDisruptionState(x: unknown): x is DisruptionState {
  if (!x || typeof x !== "object" || Array.isArray(x)) return false;
  return Object.values(x).every(entry => {
    const s = entry as Partial<Sub> & { apns?: unknown } | null;
    if (!s || typeof s !== "object" || Array.isArray(s) || !safeInt(s.expires)) return false;
    if (!("apns" in s)) return Object.keys(s).every(k => k === "expires");
    const apns = apnsTarget(s.apns);
    return !!apns && apns.la === undefined && safeInt(s.revision) && safeInt(s.since) &&
      (s.lastSent === undefined || safeInt(s.lastSent)) &&
      Array.isArray(s.lines) && s.lines.length > 0 && s.lines.length <= 30 &&
      s.lines.every(l => typeof l === "string" && lineId.test(l)) &&
      Array.isArray(s.sent) && s.sent.every(e => Array.isArray(e) && e.length === 2 &&
        typeof e[0] === "string" && noticeId.test(e[0]) && safeInt(e[1])) &&
      (s.retry === undefined || (!!s.retry && typeof s.retry === "object" &&
        typeof s.retry.id === "string" && noticeId.test(s.retry.id) &&
        safeInt(s.retry.attempts) && s.retry.attempts >= 0 && safeInt(s.retry.after)));
  });
}
type Request = { method: string; path: string; authorization?: string; body: unknown };
type Notice = { url: string; id: string; title: string; published: number; until: string; lines: string[]; kind: "disruption" } |
  { url: string; id: string; title: string; from: string; until: string; modes: string[]; kind: "service" };

function isStasyLink(url: string): boolean {
  return /^https:\/\/(www\.)?stasy\.gr\//.test(url);
}

function officialLink(url: unknown): url is string {
  if (typeof url !== "string" || Buffer.byteLength(url) > 2000 || !/^https:\/\/((www\.)?oasa\.gr\/blog\/|(www\.)?stasy\.gr\/)/.test(url)) return false;
  return !/[\s|\\]/.test(url);
}

function currentNotices(body: unknown, now: number): { fetched: number | null; notices: Notice[] } {
  const payload = body as {
    line_disruptions?: { fetched_at: number; notices?: unknown[] };
    service_notices?: unknown[];
  } | null;
  const block = payload?.line_disruptions;
  const fetched = block?.fetched_at;
  const freshDisruptions = typeof fetched === "number" && Number.isSafeInteger(fetched) && fetched > 0 &&
    now - fetched >= 0 && now - fetched < freshness && Array.isArray(block?.notices);
  const disruptions: Notice[] = freshDisruptions
    ? (block!.notices as unknown[]).filter((entry): entry is Omit<Extract<Notice, { kind: "disruption" }>, "kind"> => {
      const n = entry as Partial<Extract<Notice, { kind: "disruption" }>> | null;
      return !!n && officialLink(n.url) && typeof n.id === "string" && /^oasa:\d+$/.test(n.id) &&
        typeof n.title === "string" && n.title.trim().length > 0 &&
        typeof n.published === "number" && Number.isSafeInteger(n.published) &&
        now - n.published >= 0 && now - n.published <= maxAge &&
        typeof n.until === "string" && isoDate.test(n.until) &&
        Array.isArray(n.lines) && n.lines.length > 0 && n.lines.every(l => typeof l === "string" && lineId.test(l));
    }).map(n => ({ ...n, kind: "disruption" as const })).sort((a, b) => b.published - a.published)
    : [];
  const today = serviceDay.format(now * 1000);
  const service: Notice[] = Array.isArray(payload?.service_notices)
    ? payload!.service_notices.filter((entry): entry is Omit<Extract<Notice, { kind: "service" }>, "kind"> => {
      const n = entry as Partial<Extract<Notice, { kind: "service" }>> | null;
      return !!n && officialLink(n.url) && typeof n.id === "string" && noticeId.test(n.id) &&
        typeof n.title === "string" && n.title.trim().length > 0 &&
        typeof n.from === "string" && isoDate.test(n.from) && n.from <= today &&
        typeof n.until === "string" && isoDate.test(n.until) && n.until >= today &&
        Array.isArray(n.modes) && n.modes.length > 0 && n.modes.every(m => typeof m === "string" && m.length > 0);
    }).map(n => ({ ...n, kind: "service" as const }))
    : [];
  return { fetched: freshDisruptions ? fetched! : null, notices: [...disruptions, ...service] };
}

export class DisruptionPush {
  private due = 0;
  private running = false;

  constructor(private deps: {
    now(): number;
    get(): Promise<Fetched>;
    save(state: DisruptionState): void;
    apns?: ApnsSend;
  }, private state: DisruptionState = {}) {}

  private commit(next: DisruptionState): boolean {
    try {
      this.deps.save(next);
      this.state = next;
      return true;
    } catch (e) {
      console.error("disruption subscriptions could not be saved", (e as Error).message);
      return false;
    }
  }

  private live(now: number): DisruptionState {
    return Object.fromEntries(Object.entries(this.state).filter(([, s]) => s.expires > now));
  }

  web(req: Request) {
    if (req.path !== disruptionPath || (req.method !== "DELETE" && req.method !== "POST")) return { status: 404 };
    const key = capability.exec(req.authorization ?? "")?.[1];
    if (!key) return { status: 401 };
    const id = createHash("sha256").update(key).digest("hex");
    const now = this.deps.now();
    const next = this.live(now);
    const kept = next[id];
    if (req.method === "DELETE") {
      // A timed-out POST can arrive even after DELETE, including the first POST.
      // Keep just the key hash until every previously valid revision is too old.
      if (kept && !("apns" in kept)) return { status: 204 };
      if (!kept && Object.keys(next).length >= 3000) return { status: 503 };
      next[id] = { expires: now + 2 * clockWindow + 1 };
      return { status: this.commit(next) ? 204 : 503 };
    }
    if (!this.deps.apns) return { status: 503 };
    const b = req.body as { revision?: unknown; apns?: unknown; lines?: unknown } | null;
    const apns = apnsTarget(b?.apns), revision = b?.revision, lines = b?.lines;
    if (typeof revision !== "number" || !Number.isSafeInteger(revision) || !apns || apns.la !== undefined ||
        !Array.isArray(lines) || lines.length === 0 || lines.length > 30 ||
        !lines.every(l => typeof l === "string" && lineId.test(l))) return { status: 400 };
    if (Math.abs(now - revision / 1000) > clockWindow) return { status: 408 };
    if (kept && !("apns" in kept)) return { status: 410 };
    if (kept && kept.revision >= revision) return { status: 409 };
    let active = 0;
    for (const [other, sub] of Object.entries(next)) {
      if (!("apns" in sub)) continue;
      active++;
      if (other !== id && sub.apns.token === apns.token && sub.apns.env === apns.env) return { status: 409 };
    }
    if (!kept && active >= 1000) return { status: 503 };
    next[id] = { apns, revision, lines: [...new Set<string>(lines)], since: kept?.since ?? now,
      expires: now + lease, lastSent: kept?.lastSent, sent: kept?.sent ?? [], retry: kept?.retry };
    return this.commit(next) ? { status: 201 } : { status: 503 };
  }

  async tick() {
    const now = this.deps.now();
    if (this.running || now < this.due) return;
    this.running = true;
    this.due = now + 5 * minute;
    try {
      const next = this.live(now);
      if (Object.keys(next).length !== Object.keys(this.state).length && !this.commit(next)) return;
      const send = this.deps.apns;
      if (!send || !Object.values(this.state).some(s => "apns" in s)) return;
      const answer = await this.deps.get();
      const feed = answer.status === 200 ? currentNotices(answer.body, this.deps.now()) : null;
      if (!feed || feed.notices.length === 0) return;
      for (const id of Object.keys(this.state)) {
        const at = this.deps.now();
        const freshDisruptions = feed.fetched !== null && at - feed.fetched < freshness;
        const sub = this.state[id];
        if (!sub || !("apns" in sub) || sub.expires <= at || at - (sub.lastSent ?? -Infinity) < cooldown) continue;
        const seen = sub.sent.filter(([, published]) => at - published <= maxAge);
        const today = serviceDay.format(at * 1000);
        const notice = feed.notices.find(n => {
          if (seen.some(([key]) => n.id === key)) return false;
          if (n.kind === "service") {
            return n.from <= today && n.until >= today && sub.lines.some(l => lineMatchesModes(l, n.modes));
          }
          return freshDisruptions && n.published >= sub.since && at - n.published <= maxAge && n.until >= today &&
            n.lines.some(l => sub.lines.includes(l));
        });
        if (!notice || (sub.retry?.id === notice.id && sub.retry.after > at)) continue;
        const line = notice.kind === "service"
          ? sub.lines.find(l => lineMatchesModes(l, notice.modes))!
          : notice.lines.find(l => sub.lines.includes(l))!;
        const sentAt = notice.kind === "service" ? at : notice.published;
        seen.push([notice.id, sentAt]);
        // Reserve delivery before APNs. Unknown delivery is never retried.
        const reserved = { ...sub, lastSent: at, sent: seen, retry: undefined };
        if (!this.commit({ ...this.state, [id]: reserved })) return;
        const stasy = isStasyLink(notice.url);
        const result = await send({
          token: sub.apns.token, env: sub.apns.env, type: "alert", priority: 10, expires: 0,
          payload: { aps: { alert: {
            title: sub.apns.lang === "el"
              ? (stasy ? "Ανακοίνωση STASY" : "Ανακοίνωση ΟΑΣΑ")
              : (stasy ? "STASY service notice" : "OASA service notice"),
            body: Array.from(notice.title.trim()).slice(0, 180).join(""),
          } }, open: "disruption:" + line + "|" + notice.url },
        });
        // A DELETE or device change may have completed while APNs was in flight.
        // A same-device refresh carries the reservation forward with its new lines.
        const current = this.state[id];
        if (!current || !("apns" in current) || current.sent !== reserved.sent ||
            current.apns.token !== sub.apns.token || current.apns.env !== sub.apns.env) continue;
        if (result.status === 410 || result.reason === "BadDeviceToken") {
          const remaining = { ...this.state };
          delete remaining[id];
          if (!this.commit(remaining)) return;
        } else if (result.status === 429 || result.status >= 500) {
          const attempts = sub.retry?.id === notice.id ? sub.retry.attempts + 1 : 1;
          // Only confirmed rejections release the cooldown. Give up after two retries.
          const delay = result.status === 429 ? attempts * 5 * minute : 15 * minute;
          const retry = attempts < 3 ? { id: notice.id, attempts, after: this.deps.now() + delay } : undefined;
          const updated = { ...current, lastSent: sub.lastSent, retry, sent: retry ? sub.sent : seen };
          if (!this.commit({ ...this.state, [id]: updated })) return;
        }
      }
    } finally {
      this.running = false;
    }
  }
}
