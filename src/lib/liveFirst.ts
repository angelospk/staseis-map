// The planner's answer is the timetable (/v2/plan). Where a bus is tracked, its real time takes the
// timetable's place: the live arrivals of the boarding stops move each trip, and trips with tracked buses
// come first. Metro, tram and suburban stay on the timetable. Pure: no fetch, no DOM.
import { isRailMode, matchesLiveRide, rankPlans, rideKind, type Itinerary, type PlanLeg, type PlannerArrival } from "./plan";

export type Arrival = PlannerArrival;

// `key` is the planner's own times: it stays while the live times move.
export type LiveItinerary = Itinerary & { key: string };

const GRACE_S = 60;            // a bus due a minute before the walk ends is still worth running for
const FAR_S = 30 * 60;         // a tracked bus this much after the planned one: an untracked one may come first
const UNTRACKED_S = 12 * 60;   // ranking cost of a bus ride known only from the timetable (more than a change)
const MISSED_S = 15 * 60;      // ranking cost of a connection that has probably gone

const isBus = (l: PlanLeg) => l.kind === "ride" && !isRailMode(l.mode ?? "");
export const planItKey = (it: Itinerary & { key?: string }) => it.key ?? `${it.depart_at}-${it.arrive_at}-${it.transfers}`;

// The boarding stops whose live arrivals can move a trip.
export function boardStops(its: readonly Itinerary[]): string[] {
  const out = new Set<string>();
  for (const it of its) for (const l of it.legs) if (isBus(l) && l.from.stop) out.add(l.from.stop);
  return [...out];
}

// Trips that board the same lines at the same stops take successive buses, not the same one.
const pathOf = (it: Itinerary) => it.legs.filter(l => l.kind === "ride").map(l => `${l.line}@${l.from.stop}>${l.to.stop}`).join("|");

export function liveAdjust(its: readonly Itinerary[], boards: Record<string, readonly Arrival[]>, nowS: number): LiveItinerary[] {
  const taken = new Map<string, number>();   // path and leg → the last live time given out
  const out = new Array<LiveItinerary>(its.length);
  const order = its.map((_, k) => k).sort((a, b) => its[a].depart_at - its[b].depart_at || a - b);
  for (const k of order) out[k] = adjust(its[k], boards, nowS, taken);
  return out;
}

function adjust(it: Itinerary, boards: Record<string, readonly Arrival[]>, nowS: number, taken: Map<string, number>): LiveItinerary {
  const key = planItKey(it);
  const first = it.legs.findIndex(l => l.kind === "ride");
  if (first < 0) return { ...it, key };
  const path = pathOf(it);
  const walkIn = it.legs.slice(0, first).reduce((s, l) => s + (l.arrive_at - l.depart_at), 0);
  let ready = nowS + walkIn;   // when the rider can be at the next boarding
  const legs: PlanLeg[] = [];
  let rideIndex = 0;
  let liveBefore = false;
  for (let n = first; n < it.legs.length; n++) {
    const l = it.legs[n], dur = l.arrive_at - l.depart_at;
    if (l.kind !== "ride") {
      const depart = n === first ? l.depart_at : ready;
      legs.push({ ...l, depart_at: depart, arrive_at: depart + dur });
      ready = depart + dur;
      continue;
    }
    const slot = `${path}#${rideIndex++}`;
    // A little early is useful only for the first boarding, while the rider is still walking
    // to the route. A transfer cannot use a bus that leaves before the rider reaches the stop.
    const grace = n === first ? GRACE_S : 0;
    const after = Math.max(ready - grace, (taken.get(slot) ?? -Infinity) + 1);
    const planned = Math.max(l.depart_at, ready);
    const live = isBus(l) && l.from.stop
      ? (boards[l.from.stop] ?? []).filter(a => a.at >= after && a.at <= planned + FAR_S && matchesLiveRide(l, a))
          .sort((a, b) => a.at - b.at)[0]
      : undefined;
    // Allow time for the walk when the first bus was just due, before looking up the next ride.
    // Moving the whole trip afterwards would also move the connection's tracked departure.
    const depart = live ? (n === first && live.at < nowS ? ready : live.at) : n === first ? l.depart_at : planned;
    if (live) taken.set(slot, live.at);
    const swap = live && live.line !== l.line
      ? {
          line: live.line,
          alt_lines: [l.line, ...(l.alt_lines ?? [])].filter((x): x is string => !!x && x !== live.line),
          ...(live.headsign ? { headsign: live.headsign } : {}),
          ...(live.run ? { run: live.run } : {}),
        }
      : null;
    // A later ride with no tracker that has left before the rider gets there: the next one's time is not known.
    // Metro and tram come often enough to take the next one as read; a bus and a suburban train do not.
    const kind = rideKind(l.mode ?? "");
    const transferGrace = kind === "bus" && liveBefore ? 0 : GRACE_S;
    const missed = !live && n !== first && kind !== "metro" && kind !== "tram"
      && ready > l.depart_at + transferGrace;
    if (live) liveBefore = true;
    legs.push({ ...l, ...swap, depart_at: depart, arrive_at: depart + dur, source: live ? "live" : "timetable", ...(missed && { missed }) });
    ready = depart + dur;
  }
  // The walk to the first stop ends at the boarding, and never starts in the past.
  let end = legs[0].depart_at;
  const before: PlanLeg[] = [];
  for (let n = first - 1; n >= 0; n--) {
    const l = it.legs[n], dur = l.arrive_at - l.depart_at;
    before.unshift({ ...l, depart_at: end - dur, arrive_at: end });
    end -= dur;
  }
  const all = [...before, ...legs];
  // Nothing tracked and nothing moved: the planner's answer stands as it came.
  if (all.every((l, n) => l.depart_at === it.legs[n].depart_at && l.source !== "live")) return { ...it, key };
  // A first ride the rider can no longer reach keeps its past start, so the list drops it.
  const boarding = legs.find(l => l.kind === "ride")!;
  const gone = boarding.source !== "live" && nowS + walkIn > boarding.depart_at + GRACE_S;
  const start = Math.max(nowS, all[0].depart_at);
  const depart_at = gone ? all[0].depart_at : start;
  // A live bus within the grace window can pull the first leg before now: start it at the clamped departure
  // and keep the leg timeline ordered so planSteps and the time breakdown still span depart_at..arrive_at.
  if (!gone && depart_at > all[0].depart_at) {
    all[0] = { ...all[0], depart_at, arrive_at: Math.max(depart_at, all[0].arrive_at) };
    let prev = all[0].arrive_at;
    for (let n = 1; n < all.length; n++) {
      const l = all[n];
      if (l.depart_at < prev) {
        const dur = Math.max(0, l.arrive_at - l.depart_at);
        all[n] = { ...l, depart_at: prev, arrive_at: prev + dur };
      }
      prev = all[n].arrive_at;
    }
  }
  const arrive_at = all.at(-1)!.arrive_at;
  return { ...it, key, legs: all, depart_at, arrive_at, duration_s: arrive_at - depart_at };
}

// Tracked buses first: every bus known only from the timetable costs, however far ahead. The metro, tram and
// suburban run to their timetable, so they cost nothing.
export const rankLive = <T extends Itinerary>(its: readonly T[]): T[] => rankPlans(its, it =>
  it.legs.filter(l => isBus(l) && l.source !== "live").length * UNTRACKED_S
    + (it.legs.some(l => l.missed) ? MISSED_S : 0));
