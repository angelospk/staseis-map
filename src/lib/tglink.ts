// The Telegram bot's start link (https://t.me/<bot>?start=<payload>): which lines, variants and boarding
// stops to watch, in at most 64 characters of [A-Za-z0-9_-]. Indexes refer to the trip index
// (public/trips.json), whose version the payload carries: the bot refuses a link made from other data.
//
//   "1" · version (3, base36 days since 2020-01-01) · n (1) · entries of 5:
//   line (2, index in the sorted line ids) · variant (1, index in the line's sorted variant ids) · i (2)
//
// A recurring alert (Telegram only) starts with "2" instead and has a schedule before the entries:
//   "2" · version (3) · n (1) · days (2, bit 0 = Monday … bit 6 = Sunday) · start/5 (2, minutes after midnight,
//   Athens) · len/15 (1, minutes) · entries of 5, as above
//
// For a suspended index, the version is the same 3 digits followed by "-" · base64url of the
// complete escaped ID list · "_". The alert kind stays "1"/"2".
//
// A leave alert ("Πες μου πότε να φύγω") uses "5"/"6" (plain, one-off or weekly) or "7"/"8" (closed) and
// carries the walk (2, 1..60 min) and margin (1, 1..10 min) instead of n:
//   kind · version · walkMin (2) · marginMin (1) · [weekly schedule (5)] · entries of 5

import type { TripIndex } from "./trip";
import { TG_CITIES } from "../../bot/cities";

export const MAX_PAYLOAD = 64;
// How many stops ahead an alert may fire (one base-36 digit holds up to 35).
export const MAX_N = 7;
const EPOCH = Date.UTC(2020, 0, 1);
const b36 = (n: number, w: number) => (n >= 0 && n < 36 ** w ? n.toString(36).padStart(w, "0") : null);
const un36 = (s: string) => (/^[0-9a-z]+$/.test(s) ? parseInt(s, 36) : NaN);
function ver(v: string): string | null {
  const match = /^(\d{4}-\d{2}-\d{2})(?:-closed-([A-Za-z0-9._~+%,-]+))?$/.exec(v);
  if (!match) return null;
  const [, dateText, closed] = match;
  const date = Date.parse(`${dateText}T00:00:00Z`);
  if (!Number.isFinite(date) || new Date(date).toISOString().slice(0, 10) !== dateText) return null;
  const day = b36((date - EPOCH) / 86_400_000, 3);
  if (!day || !closed) return day;
  const key = btoa(closed).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  return `${day}-${key}_`;
}
const lineIds = (ix: TripIndex) => Object.keys(ix.l).sort();
const variantIds = (ix: TripIndex, line: string) => Object.keys(ix.l[line]).sort();

export interface AlertLines { line: string; variants: { id: string; i: number }[] }

// When a recurring alert watches: on the days of the bit set, from start for len minutes.
export interface Rep { days: number; start: number; len: number }

const validRep = (r: Rep) => Number.isInteger(r.days) && r.days >= 1 && r.days <= 127 && Number.isInteger(r.start) && r.start >= 0 && r.start % 5 === 0 &&
  Number.isInteger(r.len) && r.len >= 15 && r.len <= 240 && r.len % 15 === 0 && r.start + r.len <= 1440;

const REP_WEEKDAYS = ["Δευ", "Τρί", "Τετ", "Πέμ", "Παρ", "Σάβ", "Κυρ"];
const REP_DAY_NAMES = ["Δευτέρα", "Τρίτη", "Τετάρτη", "Πέμπτη", "Παρασκευή", "Σάββατο", "Κυριακή"];
const repSingleDay = (days: number): string | null => {
  const k = REP_DAY_NAMES.findIndex((_, i) => days === 1 << i);
  return k >= 0 ? REP_DAY_NAMES[k] : null;
};
// The days of a repeating alert on their own: «Κάθε μέρα», «Καθημερινές», «Δευ, Τετ».
export function repDaysLabel(days: number): string {
  if (days === 127) return "Κάθε μέρα";
  if (days === 31) return "Καθημερινές";
  if (days === 96) return "Σαββατοκύριακο";
  const day = repSingleDay(days);
  return day ? `Κάθε ${day}` : REP_WEEKDAYS.filter((_, k) => days & (1 << k)).join(", ");
}
// The same days inside a sentence, after «Ειδοποίησέ με» or «Στο Telegram,»: «κάθε μέρα», «τις καθημερινές».
export function repDaysPhrase(days: number): string {
  if (days === 127) return "κάθε μέρα";
  if (days === 31) return "τις καθημερινές";
  if (days === 96) return "κάθε Σαββατοκύριακο";
  const day = repSingleDay(days);
  return `κάθε ${day ?? REP_WEEKDAYS.filter((_, k) => days & (1 << k)).join(", ")}`;
}
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
// «Καθημερινές 10:30–11:30»; the bot's /list has its own wording.
export function repText(r: Rep): string {
  return `${repDaysLabel(r.days)} ${hhmm(r.start)}–${hhmm(r.start + r.len)}`;
}

// max: the room the payload has (a city prefix takes some of the 64).
export function encodeAlert(ix: TripIndex, n: number, lines: AlertLines[], rep?: Rep, max = MAX_PAYLOAD): string | null {
  const v = ver(ix.v);
  if (!v || !Number.isInteger(n) || n < 1 || n > MAX_N) return null;
  let head = `1${v}${n}`;
  if (rep) {
    if (!validRep(rep)) return null;
    head = `2${v}${n}${b36(rep.days, 2)}${b36(rep.start / 5, 2)}${b36(rep.len / 15, 1)}`;
  }
  const ids = lineIds(ix);
  let out = head, entries = 0;
  for (const l of lines) {
    const li = b36(ids.indexOf(l.line), 2);
    if (!li) continue;
    const vids = variantIds(ix, l.line);
    for (const x of l.variants) {
      const vi = b36(vids.indexOf(x.id), 1), seq = ix.l[l.line][x.id];
      const i = seq && x.i < seq.length ? b36(x.i, 2) : null;
      if (!vi || !i || out.length + 5 > max) continue;
      out += li + vi + i;
      entries++;
    }
  }
  return entries ? out : null;
}

// The start parameter of a city's link: Athens's payload as it always was, any other city's after its
// prefix ("pat_…", bot/router.ts), all in Telegram's 64 characters. Null for a city the bot does not know.
export function tgStart(city: string, ix: TripIndex, n: number, lines: AlertLines[], rep?: Rep): string | null {
  const c = TG_CITIES.find(x => x.slug === city);
  if (!c) return null;
  if (city === "athens") return encodeAlert(ix, n, lines, rep);
  const p = encodeAlert(ix, n, lines, rep, MAX_PAYLOAD - c.code.length - 1);
  return p && `${c.code}_${p}`;
}

// The leave alert payload: walk 1..60 min, margin 1..10 min, optional weekly schedule.
export function encodeLeave(ix: TripIndex, walkMin: number, marginMin: number, lines: AlertLines[], rep?: Rep, max = MAX_PAYLOAD): string | null {
  const v = ver(ix.v);
  if (!v || !Number.isInteger(walkMin) || walkMin < 1 || walkMin > 60 || !Number.isInteger(marginMin) || marginMin < 1 || marginMin > 10) return null;
  const closed = v.length !== 3, weekly = !!rep;
  const kind = closed ? (weekly ? "8" : "7") : (weekly ? "6" : "5");
  let head = `${kind}${v}${b36(walkMin, 2)}${b36(marginMin, 1)}`;
  if (rep) {
    if (!validRep(rep)) return null;
    head += `${b36(rep.days, 2)}${b36(rep.start / 5, 2)}${b36(rep.len / 15, 1)}`;
  }
  const ids = lineIds(ix);
  let out = head, entries = 0;
  for (const l of lines) {
    const li = b36(ids.indexOf(l.line), 2);
    if (!li) continue;
    const vids = variantIds(ix, l.line);
    for (const x of l.variants) {
      const vi = b36(vids.indexOf(x.id), 1), seq = ix.l[l.line][x.id];
      const i = seq && x.i < seq.length ? b36(x.i, 2) : null;
      if (!vi || !i || out.length + 5 > max) continue;
      out += li + vi + i;
      entries++;
    }
  }
  return entries ? out : null;
}

export function tgStartLeave(city: string, ix: TripIndex, walkMin: number, marginMin: number, lines: AlertLines[], rep?: Rep): string | null {
  const c = TG_CITIES.find(x => x.slug === city);
  if (!c) return null;
  if (city === "athens") return encodeLeave(ix, walkMin, marginMin, lines, rep);
  const p = encodeLeave(ix, walkMin, marginMin, lines, rep, MAX_PAYLOAD - c.code.length - 1);
  return p && `${c.code}_${p}`;
}

export type Decoded = { ok: true; n: number; lines: AlertLines[]; rep?: Rep; leave?: { walkMin: number; marginMin: number } } | { ok: false; why: "bad" | "old" };

export function decodeAlert(ix: TripIndex, p: string): Decoded {
  if (p.length > MAX_PAYLOAD) return { ok: false, why: "bad" };
  const kind = p[0];
  const leave = kind === "5" || kind === "6" || kind === "7" || kind === "8";
  const weekly = kind === "2" || kind === "6" || kind === "8";
  const versionMatch = new RegExp(`^${leave ? "[5678]" : "[12]"}([0-9a-z]{3}(?:-[A-Za-z0-9_-]+_)?)([0-9a-z]+)$`).exec(p);
  if (!versionMatch) return { ok: false, why: "bad" };
  const [, version, body] = versionMatch;
  if (version !== ver(ix.v)) return { ok: false, why: "old" };
  const head = leave ? 3 + (weekly ? 5 : 0) : weekly ? 6 : 1;
  if (body.length < head + 5 || (body.length - head) % 5) return { ok: false, why: "bad" };
  let n: number, walkMin = 0, marginMin = 0;
  let rep: Rep | undefined;
  if (leave) {
    walkMin = un36(body.slice(0, 2));
    marginMin = un36(body[2]);
    if (!(walkMin >= 1 && walkMin <= 60) || !(marginMin >= 1 && marginMin <= 10)) return { ok: false, why: "bad" };
    n = walkMin + marginMin;
    if (weekly) {
      rep = { days: un36(body.slice(3, 5)), start: un36(body.slice(5, 7)) * 5, len: un36(body[7]) * 15 };
      if (!validRep(rep)) return { ok: false, why: "bad" };
    }
  } else {
    n = un36(body[0]);
    if (!(n >= 1 && n <= MAX_N)) return { ok: false, why: "bad" };
    if (weekly) {
      rep = { days: un36(body.slice(1, 3)), start: un36(body.slice(3, 5)) * 5, len: un36(body[5]) * 15 };
      if (!validRep(rep)) return { ok: false, why: "bad" };
    }
  }
  const ids = lineIds(ix), lines: AlertLines[] = [];
  for (let k = head; k < body.length; k += 5) {
    const line = ids[un36(body.slice(k, k + 2))];
    const id = line ? variantIds(ix, line)[un36(body[k + 2])] : undefined;
    const i = un36(body.slice(k + 3, k + 5));
    if (!line || !id || !(i < ix.l[line][id].length)) return { ok: false, why: "bad" };
    const at = lines.find(l => l.line === line);
    if (at) at.variants.push({ id, i });
    else lines.push({ line, variants: [{ id, i }] });
  }
  return { ok: true, n, lines, ...(rep && { rep }), ...(leave && { leave: { walkMin, marginMin } }) };
}
