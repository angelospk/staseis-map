import type { ApnsSend } from "./apns";
import { apnsTarget, type ApnsTarget, type Fetched } from "./bot";

const minute = 60;
const freshness = 20 * minute;
const cooldown = 6 * 60 * minute;
const lease = 30 * 24 * 60 * minute;
const maxAge = 48 * 60 * minute;
const lineId = /^oasa:[\p{Lu}]?\d{1,3}[\p{Lu}]?$/u;
const capability = /^[0-9a-f]{64}$/;
const serviceDay = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Athens", year: "numeric", month: "2-digit", day: "2-digit" });
const isoDate = /^\d{4}-\d{2}-\d{2}$/;
export const disruptionPath = "/line-disruptions";

type Sub = {
  apns: ApnsTarget;
  lines: string[];
  since: number;
  expires: number;
  lastSent?: number;
  sent: [string, number][];
};
export type DisruptionState = Record<string, Sub>;
type Request = { method: string; path: string; body: unknown };
type Notice = { id: string; title: string; published: number; until: string; lines: string[] };

function currentNotices(body: unknown, now: number): { fetched: number; notices: Notice[] } | null {
  const block = (body as { line_disruptions?: { fetched_at: number; notices?: unknown[] } } | null)?.line_disruptions;
  const fetched = block?.fetched_at;
  if (typeof fetched !== "number" || !Number.isSafeInteger(fetched) || fetched <= 0 ||
      now - fetched < 0 || now - fetched >= freshness || !Array.isArray(block?.notices)) return null;
  const notices = block.notices.filter((entry): entry is Notice => {
    const n = entry as Partial<Notice> | null;
    return !!n && typeof n.id === "string" && /^oasa:\d+$/.test(n.id) &&
      typeof n.title === "string" && n.title.trim().length > 0 &&
      typeof n.published === "number" && Number.isSafeInteger(n.published) &&
      now - n.published >= 0 && now - n.published <= maxAge &&
      typeof n.until === "string" && isoDate.test(n.until) &&
      Array.isArray(n.lines) && n.lines.length > 0 && n.lines.every(l => typeof l === "string" && lineId.test(l));
  });
  return { fetched, notices: notices.sort((a, b) => b.published - a.published) };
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

  web(req: Request) {
    if (req.method === "DELETE" && req.path.startsWith(disruptionPath + "/")) {
      const id = req.path.slice(disruptionPath.length + 1);
      if (!capability.test(id)) return { status: 400 };
      if (!Object.hasOwn(this.state, id)) return { status: 204 };
      const next = { ...this.state };
      delete next[id];
      return { status: this.commit(next) ? 204 : 503 };
    }
    if (req.method !== "POST" || req.path !== disruptionPath) return { status: 404 };
    if (!this.deps.apns) return { status: 503 };
    const b = req.body as { id?: unknown; apns?: unknown; lines?: unknown } | null;
    const apns = apnsTarget(b?.apns), id = b?.id, lines = b?.lines;
    if (typeof id !== "string" || !capability.test(id) || !apns || apns.la !== undefined ||
        !Array.isArray(lines) || lines.length === 0 || lines.length > 30 ||
        !lines.every(l => typeof l === "string" && lineId.test(l))) return { status: 400 };
    const now = this.deps.now();
    const next = Object.fromEntries(Object.entries(this.state).filter(([, s]) => s.expires > now));
    const prior = next[id];
    for (const [other, sub] of Object.entries(next)) {
      if (other !== id && sub.apns.token === apns.token && sub.apns.env === apns.env) {
        // App reinstallation may use a new key even when APNs kept its token.
        delete next[other];
        if (!prior) next[id] = sub;
      }
    }
    if (!next[id] && Object.keys(next).length >= 1000) return { status: 503 };
    const kept = next[id];
    next[id] = { apns, lines: [...new Set<string>(lines)], since: kept?.since ?? now,
      expires: now + lease, lastSent: kept?.lastSent, sent: kept?.sent ?? [] };
    return this.commit(next) ? { status: 201 } : { status: 503 };
  }

  async tick() {
    const now = this.deps.now();
    if (this.running || now < this.due) return;
    this.running = true;
    this.due = now + 5 * minute;
    try {
      const next = Object.fromEntries(Object.entries(this.state).filter(([, s]) => s.expires > now));
      if (Object.keys(next).length !== Object.keys(this.state).length && !this.commit(next)) return;
      const send = this.deps.apns;
      if (!send || !Object.keys(this.state).length) return;
      const answer = await this.deps.get();
      const feed = answer.status === 200 ? currentNotices(answer.body, this.deps.now()) : null;
      if (!feed) return;
      for (const id of Object.keys(this.state)) {
        const at = this.deps.now();
        if (at - feed.fetched >= freshness) break;
        const sub = this.state[id];
        if (!sub || sub.expires <= at || at - (sub.lastSent ?? -Infinity) < cooldown) continue;
        const seen = sub.sent.filter(([, published]) => at - published <= maxAge);
        const today = serviceDay.format(at * 1000);
        const notice = feed.notices.find(n => n.published >= sub.since && at - n.published <= maxAge && n.until >= today &&
          n.lines.some(l => sub.lines.includes(l)) && !seen.some(([key]) => n.id === key));
        if (!notice) continue;
        const line = notice.lines.find(l => sub.lines.includes(l))!;
        seen.push([notice.id, notice.published]);
        // Reserve delivery before APNs. Unknown delivery is never retried.
        if (!this.commit({ ...this.state, [id]: { ...sub, lastSent: at, sent: seen } })) return;
        const result = await send({
          token: sub.apns.token, env: sub.apns.env, type: "alert", priority: 10, expires: 0,
          payload: { aps: { alert: {
            title: sub.apns.lang === "el" ? "Ανακοίνωση ΟΑΣΑ" : "OASA service notice",
            body: Array.from(notice.title.trim()).slice(0, 180).join(""),
          } }, open: "disruption:" + line },
        });
        if ((result.status === 410 || result.reason === "BadDeviceToken") && this.state[id]?.apns === sub.apns) {
          this.web({ method: "DELETE", path: disruptionPath + "/" + id, body: null });
        }
      }
    } finally {
      this.running = false;
    }
  }
}
