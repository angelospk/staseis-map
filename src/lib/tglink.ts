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
// complete escaped ID list · "_". Everything after that delimiter is lowercase alphanumeric.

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
  const [, date, closed] = match;
  const ms = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== date) return null;
  const day = b36((ms - EPOCH) / 86_400_000, 3);
  if (!day || !closed) return day;
  // staseis-rt sends comma-separated QueryEscape IDs (ASCII). No hashing or truncation:
  // two sets of closures on the same day can put a different stop at exactly the same index.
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

export type Decoded = { ok: true; n: number; lines: AlertLines[]; rep?: Rep } | { ok: false; why: "bad" | "old" };

export function decodeAlert(ix: TripIndex, p: string): Decoded {
  if (p.length > MAX_PAYLOAD) return { ok: false, why: "bad" };
  const match = /^([12])([0-9a-z]{3}(?:-[A-Za-z0-9_-]+_)?)([0-9a-z]+)$/.exec(p);
  if (!match) return { ok: false, why: "bad" };
  const [, kind, version, body] = match;
  const head = kind === "1" ? 1 : 6;
  if (body.length < head + 5 || (body.length - head) % 5) return { ok: false, why: "bad" };
  if (version !== ver(ix.v)) return { ok: false, why: "old" };
  const n = un36(body[0]);
  if (!(n >= 1 && n <= MAX_N)) return { ok: false, why: "bad" };
  let rep: Rep | undefined;
  if (kind === "2") {
    rep = { days: un36(body.slice(1, 3)), start: un36(body.slice(3, 5)) * 5, len: un36(body[5]) * 15 };
    if (!validRep(rep)) return { ok: false, why: "bad" };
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
  return rep ? { ok: true, n, lines, rep } : { ok: true, n, lines };
}
