// The Telegram bot's start link (https://t.me/<bot>?start=<payload>): which lines, variants and boarding
// stops to watch, in at most 64 characters of [A-Za-z0-9_-]. Indexes refer to the trip index
// (public/trips.json), whose version the payload carries: the bot refuses a link made from other data.
//
// With stop suspensions, "3"/"4" replace "1"/"2" and carry a 13-digit FNV-1a 64 fingerprint
// of the full ASCII version. Plain dates keep their original wire format.
//   "1" · version (3, base36 days since 2020-01-01) · n (1) · entries of 5:
//   line (2, index in the sorted line ids) · variant (1, index in the line's sorted variant ids) · i (2)
//
// A recurring alert (Telegram only) starts with "2" instead and has a schedule before the entries:
//   "2" · version (3) · n (1) · days (2, bit 0 = Monday … bit 6 = Sunday) · start/5 (2, minutes after midnight,
//   Athens) · len/15 (1, minutes) · entries of 5, as above

import type { TripIndex } from "./trip";
import { TG_CITIES } from "../../bot/cities";

export const MAX_PAYLOAD = 64;
// How many stops ahead an alert may fire (one base-36 digit holds up to 35).
export const MAX_N = 7;
const EPOCH = Date.UTC(2020, 0, 1);
const b36 = (n: number, w: number) => (n >= 0 && n < 36 ** w ? n.toString(36).padStart(w, "0") : null);
const un36 = (s: string) => (/^[0-9a-z]+$/.test(s) ? parseInt(s, 36) : NaN);
function ver(v: string): string | null {
  const match = /^(\d{4}-\d{2}-\d{2})(?:-closed-(.+))?$/.exec(v);
  if (!match) return null;
  const date = Date.parse(`${match[1]}T00:00:00Z`);
  if (!Number.isFinite(date) || new Date(date).toISOString().slice(0, 10) !== match[1]) return null;
  if (!match[2]) return b36(Math.round((date - EPOCH) / 86_400_000), 3);
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < v.length; i++) hash = BigInt.asUintN(64, (hash ^ BigInt(v.charCodeAt(i))) * 0x100000001b3n);
  return hash.toString(36).padStart(13, "0");
}
const lineIds = (ix: TripIndex) => Object.keys(ix.l).sort();
const variantIds = (ix: TripIndex, line: string) => Object.keys(ix.l[line]).sort();

export interface AlertLines { line: string; variants: { id: string; i: number }[] }

// When a recurring alert watches: on the days of the bit set, from start for len minutes.
export interface Rep { days: number; start: number; len: number }

const validRep = (r: Rep) => Number.isInteger(r.days) && r.days >= 1 && r.days <= 127 && Number.isInteger(r.start) && r.start >= 0 && r.start % 5 === 0 &&
  Number.isInteger(r.len) && r.len >= 15 && r.len <= 240 && r.len % 15 === 0 && r.start + r.len <= 1440;

const REP_WEEKDAYS = ["Δευ", "Τρί", "Τετ", "Πέμ", "Παρ", "Σάβ", "Κυρ"];
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
// «Τις καθημερινές 10:30–11:30» (bot/bot.ts says the same in /list).
export function repText(r: Rep): string {
  const days = r.days === 31 ? "Τις καθημερινές" : r.days === 127 ? "Κάθε μέρα" : r.days === 96 ? "Τα Σαββατοκύριακα" :
    "Κάθε " + REP_WEEKDAYS.filter((_, k) => r.days & (1 << k)).join(", ");
  return `${days} ${hhmm(r.start)}–${hhmm(r.start + r.len)}`;
}

// max: the room the payload has (a city prefix takes some of the 64).
export function encodeAlert(ix: TripIndex, n: number, lines: AlertLines[], rep?: Rep, max = MAX_PAYLOAD): string | null {
  const v = ver(ix.v);
  if (!v || !Number.isInteger(n) || n < 1 || n > MAX_N) return null;
  let head = `${v.length === 3 ? 1 : 3}${v}${n}`;
  if (rep) {
    if (!validRep(rep)) return null;
    head = `${v.length === 3 ? 2 : 4}${v}${n}${b36(rep.days, 2)}${b36(rep.start / 5, 2)}${b36(rep.len / 15, 1)}`;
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

export type Decoded = { ok: true; n: number; lines: AlertLines[]; rep?: Rep } | { ok: false; why: "bad" | "old" };

export function decodeAlert(ix: TripIndex, p: string): Decoded {
  const weekly = p[0] === "2" || p[0] === "4";
  const pos = p[0] === "3" || p[0] === "4" ? 14 : 4;
  const head = pos + (weekly ? 6 : 1);
  if (!/^[1-4]/.test(p) || p.length > MAX_PAYLOAD || p.length < head + 5 || (p.length - head) % 5 || !/^[0-9a-z]+$/.test(p)) return { ok: false, why: "bad" };
  if (p.slice(1, pos) !== ver(ix.v)) return { ok: false, why: "old" };
  const n = un36(p[pos]);
  if (!(n >= 1 && n <= MAX_N)) return { ok: false, why: "bad" };
  let rep: Rep | undefined;
  if (weekly) {
    rep = { days: un36(p.slice(pos + 1, pos + 3)), start: un36(p.slice(pos + 3, pos + 5)) * 5, len: un36(p[pos + 5]) * 15 };
    if (!validRep(rep)) return { ok: false, why: "bad" };
  }
  const ids = lineIds(ix), lines: AlertLines[] = [];
  for (let k = head; k < p.length; k += 5) {
    const line = ids[un36(p.slice(k, k + 2))];
    const id = line ? variantIds(ix, line)[un36(p[k + 2])] : undefined;
    const i = un36(p.slice(k + 3, k + 5));
    if (!line || !id || !(i < ix.l[line][id].length)) return { ok: false, why: "bad" };
    const at = lines.find(l => l.line === line);
    if (at) at.variants.push({ id, i });
    else lines.push({ line, variants: [{ id, i }] });
  }
  return rep ? { ok: true, n, lines, rep } : { ok: true, n, lines };
}
