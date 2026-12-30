// Service disruptions from /v2/alerts (staseis-rt docs/CONTRACT.md, rev 13): OASA notices and strikes.
// Pure: which alert applies to a line, a stop or the map today. (Not alerts.ts: those are the user's arrival alerts.)

import { fold } from "./search";

export interface Disruption {
  id: string; source: string; title: string; url: string; published: number;
  from: string | null; until: string | null; modes: string[]; lines: string[]; stops: string[]; urgent: boolean;
}

const NO_DATES_S = 3 * 86_400;   // an alert with no dates shows this long after it was published (contract)

const day = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Athens", year: "numeric", month: "2-digit", day: "2-digit" });
let dayBucket = -1, dayVal = "";
// The calendar day in Athens, YYYY-MM-DD: the dates of an alert are Athens days. Built from the parts: the
// shape of format() is not fixed.
export function athensDay(ms: number): string {
  const b = Math.floor(ms / 60_000);
  if (b === dayBucket) return dayVal;
  let y = "", m = "", d = "";
  for (const x of day.formatToParts(new Date(ms))) {
    if (x.type === "year") y = x.value;
    else if (x.type === "month") m = x.value;
    else if (x.type === "day") d = x.value;
  }
  dayBucket = b;
  return (dayVal = `${y}-${m}-${d}`);
}

const isDay = (v: unknown): v is string | null => v === null || (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v));
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === "string");

// The well-formed alerts of a /v2/alerts body. The link must be http(s): it goes into an href.
export function parseAlerts(body: unknown): Disruption[] {
  const list = (body as { alerts?: unknown } | null)?.alerts;
  if (!Array.isArray(list)) return [];
  return list.filter((a): a is Disruption => {
    const x = a as Record<string, unknown> | null;
    return !!x && typeof x.id === "string" && typeof x.title === "string" && typeof x.url === "string" && /^https?:\/\//.test(x.url)
      && typeof x.published === "number" && isDay(x.from) && isDay(x.until) && strings(x.lines) && strings(x.stops)
      && strings(x.modes) && typeof x.urgent === "boolean";
  });
}

// A notice's source link goes into an href only when it is HTTPS (the app's rule).
export const alertSafeUrl = (url: string) => (/^https:\/\//i.test(url) ? url : null);

// Shown from `from` to `until` (Athens days, both included; a missing one leaves that end open); with no dates,
// for 3 days after `published`.
export function isActive(a: Disruption, nowMs: number): boolean {
  if (!a.from && !a.until) return nowMs / 1000 - a.published <= NO_DATES_S;
  const today = athensDay(nowMs);
  return (!a.from || a.from <= today) && (!a.until || today <= a.until);
}

export const forLine = (alerts: Disruption[], line: string, nowMs: number) =>
  alerts.filter(a => a.lines.includes(line) && isActive(a, nowMs));

// A stop's alerts: those that name it or one of its lines.
export const forStop = (alerts: Disruption[], stop: string, lines: string[], nowMs: number) =>
  alerts.filter(a => (a.stops.includes(stop) || a.lines.some(l => lines.includes(l))) && isActive(a, nowMs));

// The strikes of today the user has not closed: the strip over the map.
export const strikes = (alerts: Disruption[], nowMs: number, closed: string[]) =>
  alerts.filter(a => a.urgent && !closed.includes(a.id) && isActive(a, nowMs));

const dm = (d: string) => `${+d.slice(8, 10)}/${+d.slice(5, 7)}`;
// «31/10–1/11», «4/11», or "" with no dates.
export function dateRange(a: Disruption): string {
  const from = a.from ?? a.until, until = a.until ?? a.from;
  if (!from || !until) return "";
  return from === until ? dm(from) : `${dm(from)}–${dm(until)}`;
}

// One word for the common notices; any other title as it is (the row cuts it).
export function shortTitle(a: Disruption): string {
  const t = fold(a.title);
  if (t.includes("απεργ")) return "Απεργία";
  if (/σταση εργασιασ|στασεισ εργασιασ/.test(t)) return "Στάση εργασίας";
  if (alertImpact(a) === "stopSkipped") return t.includes("μεταφορ") ? "Μεταφορά στάσης" : "Στάση εκτός";
  if (t.includes("τροποποιησ") || t.includes("εκτροπ")) return "Εκτροπή";
  return a.title;
}

// The app's short impact classification (lib/core/alerts.dart AlertImpact).
export type AlertImpact = "strike" | "stopSkipped" | "diversion" | "general";

export function alertImpact(a: Pick<Disruption, "urgent" | "source" | "title">): AlertImpact {
  const f = fold(a.title);
  if (a.urgent || a.source === "athenstransport" || f.includes("απεργ") || (f.includes("στασ") && f.includes("εργασ")) || f.includes("strike"))
    return "strike";
  if (f.includes("μη εξυπηρετ") || f.includes("δεν θα εξυπηρετ") || f.includes("δεν σταματ") ||
      (f.includes("καταργησ") && f.includes("στασ")) || f.includes("μεταφορα στασ") ||
      f.includes("stop skip") || f.includes("suspended stop")) return "stopSkipped";
  if (f.includes("τροποποιησ") || f.includes("εκτροπ") || f.includes("παρακαμψ") ||
      (f.includes("αλλαγ") && f.includes("διαδρομ")) || f.includes("diver") || f.includes("detour")) return "diversion";
  return "general";
}

export const alertImpactLabel = (impact: AlertImpact) =>
  ({ strike: "Απεργία", stopSkipped: "Δεν σταματά εδώ", diversion: "Εκτροπή", general: "Ανακοίνωση" })[impact];

const stripNs = (id: string) => {
  const i = id.indexOf(":");
  return i >= 0 && i < id.length - 1 ? id.slice(i + 1) : id;
};
const normLine = (id: string) => fold(stripNs(id).trim()).replace(/^0+(?=.)/, "");

// True when this notice affects any favourite line or stop (the app's ServiceAlert.affects).
export function alertAffects(a: Pick<Disruption, "lines" | "stops">, favLines: string[], favStops: string[]): boolean {
  if (favLines.length) {
    const want = new Set(favLines.map(normLine));
    if (a.lines.some(l => want.has(normLine(l)))) return true;
  }
  if (favStops.length) {
    const want = new Set(favStops.map(stripNs));
    if (a.stops.some(s => want.has(stripNs(s)))) return true;
  }
  return false;
}

// Favourite notices first, then strikes/urgent, then newest published (the app's sortAlertsForUser).
export function sortAlertsForUser(alerts: Disruption[], favLines: string[], favStops: string[]): Disruption[] {
  const out = [...alerts];
  const rank = (a: Disruption) => (alertAffects(a, favLines, favStops) ? 2 : 0) + (alertImpact(a) === "strike" ? 1 : 0);
  out.sort((a, b) => rank(b) - rank(a) || b.published - a.published);
  return out;
}

const clockFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Athens", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function athensClock(ms: number) {
  const p = Object.fromEntries(clockFmt.formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  const hh = String(p.hour), mm = String(p.minute);
  return { hm: `${hh}:${mm}`, dm: `${+p.day}/${+p.month}` };
}

// A notice's date: its period («2026-11-03 – 2026-11-05») or single date, else the published Athens
// clock of that day or «2/11 12:00» (dataClock in the app).
export function alertDateText(a: Disruption, nowMs: number): string | null {
  if (a.from && a.until) return a.from === a.until ? a.from : `${a.from} – ${a.until}`;
  if (a.from) return a.from;
  if (a.until) return a.until;
  if (!(a.published > 0)) return null;
  const ms = a.published * 1000, c = athensClock(ms);
  return athensDay(ms) === athensDay(nowMs) ? c.hm : `${c.dm} ${c.hm}`;
}
