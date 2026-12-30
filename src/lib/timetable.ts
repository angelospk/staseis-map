// A line's timetable of today: GET /v1/lines/{line_id}/schedule. With `source: "oasa-daily"` the
// times are OASA's daily schedule, and `seen` (today only) tells whether a bus left the start for
// that run: true, false (missed), or missing while not known yet.

import { API_BASE } from "./config";
import { fold } from "./search";

// `live` (a citybus.gr city): a bus is on that run now.
export interface ScheduleDeparture { t: string; trip: string; seen?: boolean; live?: boolean }
export interface ScheduleDirection { direction: number; headsign: string; departures: ScheduleDeparture[] }
export interface Schedule { line: string; date: string; expired: boolean; source?: string; directions: ScheduleDirection[] }

export const scheduleUrl = (line: string) => `${API_BASE}/v1/lines/${encodeURIComponent(line)}/schedule`;

// "ΠΕΙΡΑΙΑΣ - ΣΥΝΤΑΓΜΑ(ΠΡΟΣΩΡΙΝΗ ΛΟΓΩ ΕΡΓΩΝ)" → "συνταγμα": the part after the last dash, no brackets, accents or
// spaces (the two sources space "Ν. ΣΜΥΡΝΗ" differently).
// OASTH puts the days of a variant at the end ("ΑΓ. ΑΝΑΡΓΥΡΟΙ - ΚΟΡΔΕΛΙΟ-ΣΑΒΒΑΤΟ-ΚΥΡΙΑΚΗ"): left out, unless the
// day is the only place after the first one ("ΧΑΛΑΝΔΡΙ - ΠΑΡΑΣΚΕΥΗ").
const DAY = /\s*-\s*(δευτερα|τριτη|τεταρτη|πεμπτη|παρασκευη|σαββατο|κυριακη)\s*$/;
const endOf = (headsign: string) => {
  let s = fold(headsign.replace(/\([^)]*\)/g, ""));
  for (let m = DAY.exec(s); m && s.slice(0, m.index).includes("-"); m = DAY.exec(s)) s = s.slice(0, m.index);
  return s.slice(s.lastIndexOf("-") + 1).replace(/\s+/g, "");   // "ΣΤ. ΑΤΤΙΚΗ-ΖΩΦΡΙΑ" too
};

// The timetable direction going where the variant goes: the same last place, else the one direction
// whose name contains it or is contained in it (the backend matches them alike). A timetable of one
// direction (a circular line, "Ν. ΚΥΨΕΛΗ (ΚΥΚΛΙΚΗ)") is the one of every variant.
export function matchDirection(dirs: ScheduleDirection[], variantHeadsign: string): ScheduleDirection | null {
  const a = endOf(variantHeadsign);
  const ends = dirs.map(d => endOf(d.headsign));
  const exact = a ? dirs.find((_, i) => ends[i] === a) : undefined;
  const part = a ? dirs.filter((_, i) => ends[i] !== "" && (a.includes(ends[i]) || ends[i].includes(a))) : [];
  return exact ?? (part.length === 1 ? part[0] : dirs.length === 1 ? dirs[0] : null);
}

const ATHENS_CLOCK_FMT = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Athens", year: "numeric", month: "2-digit",
  day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
let clockBucket = -1, clockY = 0, clockMo = 0, clockD = 0, clockH = 0, clockMin = 0;

// Minutes since Athens midnight of `day` (the timetable's YYYY-MM-DD): past midnight a timetable of the
// day before counts on, as "24:10" does, until it is asked again.
export function athensClock(ms: number, day: string): number {
  const b = Math.floor(ms / 60_000);
  if (b !== clockBucket) {
    for (const x of ATHENS_CLOCK_FMT.formatToParts(ms)) {
      if (x.type === "year") clockY = +x.value;
      else if (x.type === "month") clockMo = +x.value;
      else if (x.type === "day") clockD = +x.value;
      else if (x.type === "hour") clockH = +x.value;
      else if (x.type === "minute") clockMin = +x.value;
    }
    clockBucket = b;
  }
  const days = Math.round((Date.UTC(clockY, clockMo - 1, clockD) - Date.parse(day + "T00:00:00Z")) / 86_400_000);
  return (Number.isFinite(days) ? days : 0) * 1440 + clockH * 60 + clockMin;
}

export type RunState = "gone" | "missed" | "next" | "later";
// `seen` on an item: a bus was seen on that run; `live`: one is on it now. `past`: the runs gone by now.
export interface TimetableView { items: { t: string; state: RunState; seen?: boolean; live?: boolean }[]; seen: number; known: number; past: number }

// The runs of one direction at `nowMin` (athensClock): the next three marked, a missed one apart from
// the others gone. A confirmed departure is gone whatever the clock says (the hour repeated when clocks
// go back). An unseen run is not missed until its scheduled time has passed. "24:10" (GTFS style, after midnight)
// shows as "00:10". Before 03:00 on a new calendar day's schedule, its "24:xx" runs belong to the next
// service day (~24 h away), so they stay "later" instead of being marked "next". `missed` false (a citybus.gr city: we
// see only some of the buses, so a run with no bus seen is not known, never missed): seen false reads as
// no flag.
export function timetableView(dir: ScheduleDirection, nowMin: number, next = 3, missed = true): TimetableView {
  let left = next;
  const minutes = (d: ScheduleDeparture) => { const [h, m] = d.t.split(":").map(Number); return h * 60 + m; };
  const flag = (d: ScheduleDeparture) => (d.seen === false && (!missed || minutes(d) >= nowMin) ? undefined : d.seen);
  const items = dir.departures.map(d => {
    const [h, m] = d.t.split(":").map(Number);
    const min = h * 60 + m;
    const t = `${String(h % 24).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
    const seen = flag(d);
    const nextDay = nowMin < 180 && min >= 24 * 60;
    const state: RunState = min < nowMin || seen != null ? (seen === false ? "missed" : "gone") : !nextDay && left-- > 0 ? "next" : "later";
    return { t, state, ...(seen ? { seen } : {}), ...(d.live ? { live: true } : {}) };
  });
  const known = dir.departures.filter(d => flag(d) != null);
  return { items, seen: known.filter(d => d.seen).length, known: known.length,
    past: items.filter(i => i.state === "gone" || i.state === "missed").length };
}
