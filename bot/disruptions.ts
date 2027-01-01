import { createHash } from "node:crypto";
import type { ApnsPush, ApnsResult, ApnsSend } from "./apns";
import { apnsTarget, type ApnsTarget, type Fetched } from "./bot";

const minute = 60;
const freshness = 20 * minute;
const cooldown = 6 * 60 * minute;
const lease = 30 * 24 * 60 * minute;
const maxAge = 48 * 60 * minute;
const lineId = /^oasa:[\p{Lu}]?\d{1,3}[\p{Lu}]?$/u;
const serviceNoticeId = /^oasa:[A-Za-z0-9:_-]+$/;
const capability = /^Bearer ([0-9a-f]{64})$/;
const clockWindow = 10 * minute;
const serviceDay = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Athens", year: "numeric", month: "2-digit", day: "2-digit" });
const athensTime = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Athens", hour: "2-digit", minute: "2-digit", hour12: false });
const isoDate = /^\d{4}-\d{2}-\d{2}$/;
const serviceStartHour = 9;
const defaultConcurrency = 32;
export const disruptionPath = "/line-disruptions";

type Retry = { id: string; attempts: number; after: number };
type Sub = {
  apns: ApnsTarget;
  lines: string[];
  revision: number;
  retry?: Retry;
  since: number;
  expires: number;
  lastSent?: number;
  sent: [string, number][];
  // Separate optional fields keep state compatible with older bot validators on rollback.
  serviceLastSent?: number;
  serviceSent?: [string, string][];
  serviceRetry?: Retry;
};
export type DisruptionState = Record<string, Sub | { expires: number }>;
const safeInt = (x: unknown): x is number => typeof x === "number" && Number.isSafeInteger(x);
const validRetry = (r: unknown, pattern: RegExp): r is Retry =>
  !!r && typeof r === "object" &&
  typeof (r as Retry).id === "string" && pattern.test((r as Retry).id) &&
  safeInt((r as Retry).attempts) && (r as Retry).attempts >= 0 && safeInt((r as Retry).after);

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
      (s.serviceLastSent === undefined || safeInt(s.serviceLastSent)) &&
      Array.isArray(s.lines) && s.lines.length > 0 && s.lines.length <= 30 &&
      s.lines.every(l => typeof l === "string" && lineId.test(l)) &&
      Array.isArray(s.sent) && s.sent.every(e => Array.isArray(e) && e.length === 2 &&
        typeof e[0] === "string" && /^oasa:\d+$/.test(e[0]) && safeInt(e[1])) &&
      (s.serviceSent === undefined || (Array.isArray(s.serviceSent) && s.serviceSent.every(e =>
        Array.isArray(e) && e.length === 2 &&
        typeof e[0] === "string" && serviceNoticeId.test(e[0]) &&
        typeof e[1] === "string" && isoDate.test(e[1])))) &&
      (s.retry === undefined || validRetry(s.retry, /^oasa:\d+$/)) &&
      (s.serviceRetry === undefined || validRetry(s.serviceRetry, serviceNoticeId));
  });
}

type Request = { method: string; path: string; authorization?: string; body: unknown };
type DisruptionNotice = { url: string; id: string; title: string; published: number; until: string; lines: string[]; kind: "disruption" };
type ServiceNotice = { url: string; id: string; title: string; from: string; until: string; cutoff_at: number; modes: string[]; kind: "service" };

function officialLink(url: unknown): url is string {
  if (typeof url !== "string" || Buffer.byteLength(url) > 2000 || !/^https:\/\/(www\.)?oasa\.gr\/blog\//.test(url)) return false;
  return !/[\s|\\]/.test(url);
}

function athensHour(unixSeconds: number): number {
  const parts = athensTime.formatToParts(unixSeconds * 1000);
  const hour = Number(parts.find(p => p.type === "hour")?.value);
  return Number.isFinite(hour) ? hour : -1;
}

function formatAthensClock(unixSeconds: number): string {
  return athensTime.format(unixSeconds * 1000);
}

function currentFeed(body: unknown, now: number): { fetched: number | null; disruptions: DisruptionNotice[]; services: ServiceNotice[] } {
  const payload = body as {
    line_disruptions?: { fetched_at: number; notices?: unknown[] };
    service_notices?: unknown[];
  } | null;
  const block = payload?.line_disruptions;
  const fetched = block?.fetched_at;
  const freshDisruptions = typeof fetched === "number" && Number.isSafeInteger(fetched) && fetched > 0 &&
    now - fetched >= 0 && now - fetched < freshness && Array.isArray(block?.notices);
  const disruptions: DisruptionNotice[] = freshDisruptions
    ? (block!.notices as unknown[]).filter((entry): entry is Omit<DisruptionNotice, "kind"> => {
      const n = entry as Partial<DisruptionNotice> | null;
      return !!n && officialLink(n.url) && typeof n.id === "string" && /^oasa:\d+$/.test(n.id) &&
        typeof n.title === "string" && n.title.trim().length > 0 &&
        typeof n.published === "number" && Number.isSafeInteger(n.published) &&
        now - n.published >= 0 && now - n.published <= maxAge &&
        typeof n.until === "string" && isoDate.test(n.until) &&
        Array.isArray(n.lines) && n.lines.length > 0 && n.lines.every(l => typeof l === "string" && lineId.test(l));
    }).map(n => ({ ...n, kind: "disruption" as const })).sort((a, b) => b.published - a.published)
    : [];
  const today = serviceDay.format(now * 1000);
  const services: ServiceNotice[] = Array.isArray(payload?.service_notices)
    ? payload!.service_notices.filter((entry): entry is Omit<ServiceNotice, "kind"> => {
      const n = entry as Partial<ServiceNotice> | null;
      return !!n && officialLink(n.url) && typeof n.id === "string" && serviceNoticeId.test(n.id) &&
        typeof n.title === "string" && n.title.trim().length > 0 &&
        typeof n.from === "string" && isoDate.test(n.from) && n.from <= today &&
        typeof n.until === "string" && isoDate.test(n.until) && n.until >= today &&
        typeof n.cutoff_at === "number" && Number.isSafeInteger(n.cutoff_at) && n.cutoff_at > now &&
        // Only notices covering both bus and trolley can safely match OASA line IDs without false positives.
        Array.isArray(n.modes) && n.modes.includes("bus") && n.modes.includes("trolley");
    }).map(n => ({ ...n, kind: "service" as const }))
    : [];
  return { fetched: freshDisruptions ? fetched! : null, disruptions, services };
}

async function runPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const idx = next++;
      results[idx] = await fn(items[idx]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export class DisruptionPush {
  private due = 0;
  private running = false;
  private mutating: Promise<unknown> = Promise.resolve();
  private readonly concurrency: number;

  constructor(private deps: {
    now(): number;
    get(): Promise<Fetched>;
    save(state: DisruptionState): void | Promise<void>;
    apns?: ApnsSend;
    concurrency?: number;
  }, private state: DisruptionState = {}) {
    const limit = deps.concurrency ?? defaultConcurrency;
    this.concurrency = Number.isSafeInteger(limit) && limit > 0 ? limit : defaultConcurrency;
  }

  private mutate<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.mutating.then(fn, fn);
    this.mutating = run.then(() => {}, () => {});
    return run;
  }

  private async commit(next: DisruptionState): Promise<boolean> {
    try {
      await this.deps.save(next);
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

  async web(req: Request): Promise<{ status: number }> {
    if (req.path !== disruptionPath || (req.method !== "DELETE" && req.method !== "POST")) return { status: 404 };
    const key = capability.exec(req.authorization ?? "")?.[1];
    if (!key) return { status: 401 };
    const id = createHash("sha256").update(key).digest("hex");
    return this.mutate(async () => {
      const now = this.deps.now();
      const next = this.live(now);
      const kept = next[id];
      if (req.method === "DELETE") {
        // A timed-out POST can arrive even after DELETE, including the first POST.
        // Keep just the key hash until every previously valid revision is too old.
        if (kept && !("apns" in kept)) return { status: 204 };
        if (!kept && Object.keys(next).length >= 3000) return { status: 503 };
        next[id] = { expires: now + 2 * clockWindow + 1 };
        return { status: await this.commit(next) ? 204 : 503 };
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
      next[id] = {
        apns,
        revision,
        lines: [...new Set<string>(lines)],
        since: kept?.since ?? now,
        expires: now + lease,
        lastSent: kept?.lastSent,
        sent: kept?.sent ?? [],
        retry: kept?.retry,
        serviceLastSent: kept?.serviceLastSent,
        serviceSent: kept?.serviceSent,
        serviceRetry: kept?.serviceRetry,
      };
      return await this.commit(next) ? { status: 201 } : { status: 503 };
    });
  }

  // A queued broadcast may outlive an unsubscribe: check the subscription is still current and active
  // right before sending so a finished DELETE never gets a late notification.
  private async activeForDelivery(job: { id: string; sub: Sub; reserved: Sub }, field: "sent" | "serviceSent"): Promise<boolean> {
    return this.mutate(async () => {
      const cur = this.state[job.id];
      if (!cur || !("apns" in cur) || cur.expires <= this.deps.now()) return false;
      if (cur[field] === job.reserved[field] &&
          cur.apns.token === job.sub.apns.token && cur.apns.env === job.sub.apns.env) return true;
      // A concurrent POST rotated the device token after we reserved this notice: nothing was sent,
      // so drop our reservation and let the new target receive it on the next tick.
      if (cur[field] === job.reserved[field]) {
        const restored = field === "sent"
          ? { ...cur, sent: job.sub.sent, lastSent: job.sub.lastSent, retry: job.sub.retry }
          : { ...cur, serviceSent: job.sub.serviceSent, serviceLastSent: job.sub.serviceLastSent, serviceRetry: job.sub.serviceRetry };
        await this.commit({ ...this.state, [job.id]: restored });
      }
      return false;
    });
  }

  private async deliverDisruptions(feed: ReturnType<typeof currentFeed>, send: ApnsSend): Promise<boolean> {
    const at = this.deps.now();
    if (feed.disruptions.length === 0 || feed.fetched === null || at - feed.fetched >= freshness) return true;
    const today = serviceDay.format(at * 1000);
    type Job = { id: string; sub: Sub; reserved: Sub; notice: DisruptionNotice; push: ApnsPush };
    const jobs = await this.mutate(async (): Promise<Job[] | null> => {
      const nextState: DisruptionState = { ...this.state };
      const list: Job[] = [];
      for (const [id, sub] of Object.entries(this.state)) {
        if (!sub || !("apns" in sub) || sub.expires <= at) continue;
        if (at - (sub.lastSent ?? -Infinity) < cooldown) continue;
        const seen = sub.sent.filter(([, published]) => at - published <= maxAge);
        const notice = feed.disruptions.find(n =>
          n.published >= sub.since && at - n.published <= maxAge && n.until >= today &&
          n.lines.some(l => sub.lines.includes(l)) && !seen.some(([key]) => n.id === key));
        if (!notice || (sub.retry?.id === notice.id && sub.retry.after > at)) continue;
        const line = notice.lines.find(l => sub.lines.includes(l))!;
        seen.push([notice.id, notice.published]);
        // Reserve delivery before APNs. Unknown delivery is never retried.
        const reserved: Sub = { ...sub, lastSent: at, sent: seen, retry: undefined };
        nextState[id] = reserved;
        list.push({
          id, sub, reserved, notice,
          push: {
            token: sub.apns.token, env: sub.apns.env, type: "alert", priority: 10, expires: 0,
            payload: { aps: { alert: {
              title: sub.apns.lang === "el" ? "Ανακοίνωση ΟΑΣΑ" : "OASA service notice",
              body: Array.from(notice.title.trim()).slice(0, 180).join(""),
            } }, open: "disruption:" + line + "|" + notice.url },
          },
        });
      }
      if (list.length === 0) return [];
      if (!await this.commit(nextState)) return null;
      return list;
    });
    if (jobs === null) return false;
    if (jobs.length === 0) return true;
    const rawOutcomes = await runPool(jobs, this.concurrency, async (job): Promise<{ job: Job; result: ApnsResult; finishedAt: number } | null> => {
      if (!await this.activeForDelivery(job, "sent")) return null;
      const result = await send(job.push);
      return { job, result, finishedAt: this.deps.now() };
    });
    const outcomes = rawOutcomes.filter((o): o is NonNullable<typeof o> => o !== null);
    return this.mutate(async () => {
      let changed = false;
      const merged: DisruptionState = { ...this.state };
      for (const { job, result, finishedAt } of outcomes) {
        const current = merged[job.id];
        if (!current || !("apns" in current) || current.sent !== job.reserved.sent ||
            current.apns.token !== job.sub.apns.token || current.apns.env !== job.sub.apns.env) continue;
        if (result.status === 410 || result.reason === "BadDeviceToken") {
          delete merged[job.id];
          changed = true;
        } else if (result.status === 429 || result.status >= 500) {
          const attempts = job.sub.retry?.id === job.notice.id ? job.sub.retry.attempts + 1 : 1;
          const delay = result.status === 429 ? attempts * 5 * minute : 15 * minute;
          const retry = attempts < 3 ? { id: job.notice.id, attempts, after: finishedAt + delay } : undefined;
          merged[job.id] = { ...current, lastSent: job.sub.lastSent, retry, sent: retry ? job.sub.sent : job.reserved.sent };
          changed = true;
        }
      }
      return changed ? await this.commit(merged) : true;
    });
  }

  private async deliverServiceNotices(services: ServiceNotice[], send: ApnsSend): Promise<boolean> {
    const at = this.deps.now();
    if (services.length === 0 || athensHour(at) < serviceStartHour) return true;
    const today = serviceDay.format(at * 1000);
    type Job = { id: string; sub: Sub; reserved: Sub; notice: ServiceNotice; push: ApnsPush };
    const jobs = await this.mutate(async (): Promise<Job[] | null> => {
      const nextState: DisruptionState = { ...this.state };
      const list: Job[] = [];
      for (const [id, sub] of Object.entries(this.state)) {
        if (!sub || !("apns" in sub) || sub.expires <= at) continue;
        if (at - (sub.serviceLastSent ?? -Infinity) < cooldown) continue;
        const seen = (sub.serviceSent ?? []).filter(([, until]) => until >= today);
        const notice = services.find(n =>
          n.from <= today && n.until >= today && n.cutoff_at > at &&
          !seen.some(([key]) => n.id === key));
        if (!notice || (sub.serviceRetry?.id === notice.id && sub.serviceRetry.after > at)) continue;
        const line = sub.lines[0];
        if (!line) continue;
        seen.push([notice.id, notice.until]);
        const reserved: Sub = { ...sub, serviceLastSent: at, serviceSent: seen, serviceRetry: undefined };
        nextState[id] = reserved;
        const cutoff = formatAthensClock(notice.cutoff_at);
        const body = sub.apns.lang === "el"
          ? `Λήξη δρομολογίων λεωφορείων & τρόλεϊ στις ${cutoff} · ${notice.title.trim()}`
          : `Bus & trolley service ends at ${cutoff} · ${notice.title.trim()}`;
        list.push({
          id, sub, reserved, notice,
          push: {
            token: sub.apns.token, env: sub.apns.env, type: "alert", priority: 10, expires: 0,
            payload: { aps: { alert: {
              title: sub.apns.lang === "el" ? "Εορταστικό ωράριο ΟΑΣΑ" : "OASA holiday hours",
              body: Array.from(body).slice(0, 180).join(""),
            } }, open: "disruption:" + line + "|" + notice.url },
          },
        });
      }
      if (list.length === 0) return [];
      if (!await this.commit(nextState)) return null;
      return list;
    });
    if (jobs === null) return false;
    if (jobs.length === 0) return true;
    const rawOutcomes = await runPool(jobs, this.concurrency, async (job): Promise<{ job: Job; result: ApnsResult; finishedAt: number } | null> => {
      if (!await this.activeForDelivery(job, "serviceSent")) return null;
      const result = await send(job.push);
      return { job, result, finishedAt: this.deps.now() };
    });
    const outcomes = rawOutcomes.filter((o): o is NonNullable<typeof o> => o !== null);
    return this.mutate(async () => {
      let changed = false;
      const merged: DisruptionState = { ...this.state };
      for (const { job, result, finishedAt } of outcomes) {
        const current = merged[job.id];
        if (!current || !("apns" in current) || current.serviceSent !== job.reserved.serviceSent ||
            current.apns.token !== job.sub.apns.token || current.apns.env !== job.sub.apns.env) continue;
        if (result.status === 410 || result.reason === "BadDeviceToken") {
          delete merged[job.id];
          changed = true;
        } else if (result.status === 429 || result.status >= 500) {
          const attempts = job.sub.serviceRetry?.id === job.notice.id ? job.sub.serviceRetry.attempts + 1 : 1;
          const delay = result.status === 429 ? attempts * 5 * minute : 15 * minute;
          const serviceRetry = attempts < 3 ? { id: job.notice.id, attempts, after: finishedAt + delay } : undefined;
          merged[job.id] = { ...current, serviceLastSent: job.sub.serviceLastSent, serviceRetry, serviceSent: serviceRetry ? job.sub.serviceSent : job.reserved.serviceSent };
          changed = true;
        }
      }
      return changed ? await this.commit(merged) : true;
    });
  }

  async tick() {
    const now = this.deps.now();
    if (this.running || now < this.due) return;
    this.running = true;
    this.due = now + 5 * minute;
    try {
      const active = await this.mutate(async () => {
        const next = this.live(now);
        if (Object.keys(next).length !== Object.keys(this.state).length && !await this.commit(next)) return false;
        return Object.values(this.state).some(s => "apns" in s);
      });
      const send = this.deps.apns;
      if (!send || !active) return;
      const answer = await this.deps.get();
      const feed = answer.status === 200 ? currentFeed(answer.body, this.deps.now()) : null;
      if (!feed || (feed.disruptions.length === 0 && feed.services.length === 0)) return;
      if (!await this.deliverDisruptions(feed, send)) return;
      await this.deliverServiceNotices(feed.services, send);
    } finally {
      this.running = false;
    }
  }
}
