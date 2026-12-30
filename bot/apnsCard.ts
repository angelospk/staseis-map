// What the iPhone app (web#82, app#37) shows of an APNs alert: the alert's title and body, and the Live
// Activity's content-state. The state is the Swift LiveCardAttributes.ContentState of the app
// (ios/StaseisLive/LiveCardAttributes.swift), key for key: title, text, sub, progress, chip, stale.

import { hitText, type AlertHit } from "../src/lib/alerts";
import { clock, LATE_DELAY_THRESHOLD_S } from "../src/lib/format";
import { titleCase } from "../src/lib/nearby";

export type Lang = "el" | "en";
export interface CardState { title: string; text: string; sub: string | null; progress: number; chip: string | null; stale: string | null }
// The bus nearest the boarding stop: seconds to it, stops left (1 = its next stop is yours), delay.
export interface CardBus { line: string; stop: string; eta_s: number | null; left: number; delay_s: number | null }   // eta_s null: no time, only stops

const STOP_MAX = 18;   // the lock screen's line: a longer stop name is cut, so the minutes always show

const T = {
  el: { title: "Λεωφορείο", now: "τώρα", in: "σε", arrives: "φτάνει", next: "επόμενη στάση", stops: (n: number) => n === 1 ? "1 στάση" : `${n} στάσεις`,
    onTime: "στην ώρα του", none: "Δεν φαίνεται ακόμη λεωφορείο με GPS.", stale: "Δεν ενημερώνεται · άνοιξε την εφαρμογή", ended: "Τέλος ειδοποίησης", passed: "Το λεωφορείο πέρασε" },
  en: { title: "Bus", now: "now", in: "in", arrives: "arrives", next: "next stop", stops: (n: number) => n === 1 ? "1 stop" : `${n} stops`,
    onTime: "on time", none: "No bus with GPS in sight yet.", stale: "Not updating · open the app", ended: "Alert ended", passed: "The bus passed" },
};

export const pushTitle = (lang: Lang) => T[lang].title;

// A stop's name as the card shows it: title case, cut to fit.
export const shortStop = (name: string) => {
  const t = titleCase(name.trim());
  return t.length > STOP_MAX ? `${t.slice(0, STOP_MAX - 1).trimEnd()}…` : t;
};

const late = (d: number | null, lang: Lang) => (d ?? 0) >= LATE_DELAY_THRESHOLD_S ? `+${Math.round(d! / 60)}′` : T[lang].onTime;

// The alert of a hit: the web push's title and body ("🚌 Το 622 είναι 3 στάσεις πριν από …"), in the app's language.
export function hitAlert(h: AlertHit, stop: string, lang: Lang): { title: string; body: string } {
  if (lang === "el") return { title: T.el.title, body: `🚌 ${hitText(h, stop)}` };
  const d = h.delay_s != null && h.delay_s >= LATE_DELAY_THRESHOLD_S ? ` (${Math.round(h.delay_s / 60)}′ late)` : "";
  return { title: T.en.title, body: h.left === 1 ? `🚌 The ${h.line} is coming: its next stop is ${stop}${d}.` : `🚌 The ${h.line} is ${h.left} stops before ${stop}${d}.` };
}

// A hit of an alert with the app's own rule (v3): seconds to the stop, and late: a delay warning on the way.
export type RuleHit = AlertHit & { eta_s?: number | null; late?: boolean };

// The alert of a rule's hit, word for word the app's (ruleHitText and hitText in lib/core/rules.dart, app_*.arb).
export function ruleHitAlert(h: RuleHit, kind: "arrive" | "leave" | undefined, stop: string, lang: Lang): { title: string; body: string } {
  const em = h.eta_s != null && Math.round(h.eta_s / 60) > 0 ? Math.round(h.eta_s / 60) : null;   // none under half a minute
  const stops = T[lang].stops, el = lang === "el";
  if (h.late) {
    const d = Math.round((h.delay_s ?? 0) / 60), left = h.left != null ? ` (${stops(h.left)})` : "";
    return el ? { title: `${h.line} αργεί ${d}′`, body: `Για τη στάση ${stop}${em ? `: φτάνει σε ~${em}′` : ""}${left}.` }
      : { title: `${h.line} is running ${d} min late`, body: `For ${stop}${em ? `: arrives in ~${em} min` : ""}${left}.` };
  }
  if (kind === "leave") return el
    ? { title: `Φύγε τώρα για το ${h.line}`, body: `Για να είσαι στη στάση ${stop} πριν έρθει${em ? ` (σε ~${em}′)` : ""}.` }
    : { title: `Leave now for the ${h.line}`, body: `To be at ${stop} before it arrives${em ? ` (in ~${em} min)` : ""}.` };
  const dm = h.delay_s != null && h.delay_s >= LATE_DELAY_THRESHOLD_S ? Math.round(h.delay_s / 60) : null;
  const late = dm == null ? "" : el ? ` (καθυστέρηση ${dm}′)` : ` (${dm} min late)`;
  const title = `${h.line} → ${stop}`;
  if (h.left === 1) return { title, body: el ? `Το ${h.line} έρχεται: επόμενη στάση ${stop}${late}.` : `The ${h.line} is coming: next stop ${stop}${late}.` };
  return { title, body: el ? `Το ${h.line} είναι ${stops(h.left)} πριν από ${stop}${late}${em ? `, σε ~${em}′` : ""}.`
    : `The ${h.line} is ${stops(h.left)} away from ${stop}${late}${em ? `, in ~${em} min` : ""}.` };
}

// The live card: "040 · Σύνταγμα σε 3′" / "φτάνει 20:15 · 2 στάσεις · στην ώρα του", or no bus yet.
// nowS: Unix s; progress: 0..100 of the way since the bus was first seen, or -1.
export function cardState(bus: CardBus | null, fallback: { line: string; stop: string }, nowS: number, progress: number, lang: Lang): CardState {
  const t = T[lang];
  if (!bus) return { title: `${fallback.line} · ${shortStop(fallback.stop)}`, text: t.none, sub: "live", progress: -1, chip: null, stale: t.stale };
  const eta = bus.eta_s, soon = eta != null && eta < 45, m = eta == null ? null : soon ? t.now : `${Math.round(eta / 60)}′`;
  const text = [
    ...(eta == null || soon ? [] : [`${t.arrives} ${clock(nowS + eta).slice(0, 5)}`]),
    bus.left === 1 ? t.next : t.stops(bus.left),
    late(bus.delay_s, lang),
  ].join(" · ");
  const when = m == null ? "" : soon ? ` ${t.now}` : ` ${t.in} ${m}`;
  return { title: `${bus.line} · ${shortStop(bus.stop)}${when}`, text, sub: "live", progress, chip: m, stale: t.stale };
}

// The last state, sent with the end: the bar full, no minutes.
export function endState(last: CardState | null, fallback: { line: string; stop: string }, lang: Lang): CardState {
  return { title: last?.title ?? `${fallback.line} · ${shortStop(fallback.stop)}`, text: last?.text ?? T[lang].ended, sub: null, progress: 100, chip: null, stale: null };
}

// The last state when the tracked bus passed the stop: no minutes, the bar full.
export function passedState(fallback: { line: string; stop: string }, lang: Lang): CardState {
  return { title: `${fallback.line} · ${shortStop(fallback.stop)}`, text: T[lang].passed, sub: null, progress: 100, chip: null, stale: null };
}

// The text of an alert that ended because the stop data changed.
export function changedText(lines: string, agency: string, lang: Lang): string {
  return lang === "el" ? `Τα δρομολόγια του ${agency} άλλαξαν: η ειδοποίηση για ${lines} σταμάτησε. Φτιάξε νέα στην εφαρμογή.`
    : `The timetables changed: the alert for ${lines} stopped. Set a new one in the app.`;
}
