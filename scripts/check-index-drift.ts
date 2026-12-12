// Daily check: the stop index the site serves (staseis.gr/trips.json, field `v`) must be the same GTFS version as
// the backend's static lines (…/static/v1/lines.json, field `gtfs_version`). When they differ, the push server
// answers 503 "updating" (issue #89).
// `bun scripts/check-index-drift.ts` prints nothing and exits 0 on a match; on drift or a failed read it prints a
// Markdown report (first line: the issue title, then the body) and exits 1.
export const TRIPS_URL = "https://staseis.gr/trips.json";
export const LINES_URL = "https://angelospk.github.io/staseis-rt/static/v1/lines.json";

export type Version = { ok: true; version: string } | { ok: false; error: string };
export type Decision = { drift: false } | { drift: true; title: string; body: string };

// A usable version is a non-empty string; anything else (missing field, a number, an empty string) is an error.
export function versionOf(json: unknown, field: string): Version {
  const v = json && typeof json === "object" ? (json as Record<string, unknown>)[field] : undefined;
  return typeof v === "string" && v.trim() ? { ok: true, version: v.trim() } : { ok: false, error: `field "${field}" missing or not a string` };
}

export function decide(trips: Version, lines: Version): Decision {
  if (trips.ok && lines.ok && trips.version === lines.version) return { drift: false };
  const show = (v: Version) => (v.ok ? v.version : "unreadable");
  const row = (name: string, url: string, field: string, v: Version) =>
    `- \`${name}\` (${url}, \`${field}\`): ${v.ok ? `\`${v.version}\`` : `**${v.error}**`}`;
  return {
    drift: true,
    title: `Stop index drift: trips.json ${show(trips)} vs lines.json ${show(lines)}`,
    body: [
      "The stop index served by the site is not the backend's GTFS version (the push server answers 503 \"updating\" while they differ, see #89).",
      "",
      row("trips.json", TRIPS_URL, "v", trips),
      row("lines.json", LINES_URL, "gtfs_version", lines),
      "",
      "Fix: run the Deploy workflow (it rebuilds `trips.json`). If the versions still differ, check the backend's static export.",
    ].join("\n"),
  };
}

async function fetchVersion(url: string, field: string): Promise<Version> {
  let error = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) { error = `HTTP ${res.status}`; continue; }
      return versionOf(await res.json(), field);
    } catch (e) { error = `fetch failed: ${(e as Error).message}`; }
  }
  return { ok: false, error };
}

if ((import.meta as ImportMeta & { main?: boolean }).main === true) {
  const [trips, lines] = await Promise.all([fetchVersion(TRIPS_URL, "v"), fetchVersion(LINES_URL, "gtfs_version")]);
  const d = decide(trips, lines);
  if (!d.drift) process.exit(0);
  console.log(`${d.title}\n\n${d.body}`);
  process.exit(1);
}
