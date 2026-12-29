import type { PollState } from "./poller";

// First vehicle load on the map (MapLoadStatus.svelte): reveal after a short threshold, never on later polls.
export const MAP_LOAD_REVEAL_MS = 400;

export type MapLoadKind = "hidden" | "loading" | "error" | "done";

export interface MapLoadInput {
  eligible: boolean;
  city: unknown;
  cityState: PollState | null;
}

export function mapLoadKind({ eligible, city, cityState }: MapLoadInput): MapLoadKind {
  if (!eligible || cityState === "unknown") return "hidden";
  if (city) return "done";
  if (cityState === "backoff") return "error";
  return "loading";
}
