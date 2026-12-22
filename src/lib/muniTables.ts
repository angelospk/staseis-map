// The municipal timetables we transcribed by hand, fetched from the single /municipal-times.json
// asset emitted by vite.config.ts (checked by tests/muniData.test.ts), loaded with the «Δημοτικά»
// layer. An entry that fails parseTimetable is left out, never shown half.
import { parseTimetable, type MuniTimetable } from "./muniTimes";

export async function loadTimetables(url = `${import.meta.env.BASE_URL}municipal-times.json`): Promise<MuniTimetable[]> {
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`municipal-times: HTTP ${res.status}`);
  const body = await res.json() as { tables?: unknown };
  if (!body || !Array.isArray(body.tables)) return [];
  return body.tables
    .map(raw => {
      if (raw && typeof raw === "object" && !Array.isArray((raw as { watch?: unknown }).watch)) {
        return parseTimetable({ ...(raw as Record<string, unknown>), watch: [] });
      }
      return parseTimetable(raw);
    })
    .filter((t): t is MuniTimetable => t !== null);
}
