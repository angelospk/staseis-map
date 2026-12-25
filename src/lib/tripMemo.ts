// The planner's ends and drawn trip, kept while it is closed (TripPlanner.svelte); «Διαγραφή διαδρομής»
// forgets them, also when the planner is not loaded.
import type { Place } from "./trip";

export interface TripEnd { text: string; place: Place | null }
const empty = (): TripEnd => ({ text: "", place: null });

export const tripMemo = { from: empty(), to: empty(), radius: 500, applied: "", plan: null as { key: string; at: string } | null };

export function forgetTrip() {
  tripMemo.from = empty();
  tripMemo.to = empty();
  tripMemo.applied = "";
  tripMemo.plan = null;
}
