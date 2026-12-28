// ETA lab scorer: read the sampler's JSONL and score every pred against the real passes.
//   bun lab/eta/score.ts <data dir> [from YYYY-MM-DD] [to YYYY-MM-DD]
// Writes <dir>/report.json next to the printed table.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { passesFor, score, scoreShown, type ShownGroup } from "./eta";
import { dates, load } from "./load";
import { loadRoutes } from "./routes";

const [dir, fromArg, toArg] = process.argv.slice(2);
if (!dir) throw new Error("usage: bun lab/eta/score.ts <data dir> [from YYYY-MM-DD] [to YYYY-MM-DD]");

const all = dates(dir);
const from = fromArg || all[0] || "", to = toArg || all[all.length - 1] || "";
const { preds, fixesByVehicle, stops, end } = load(dir, from, to);

const passes = passesFor(preds, fixesByVehicle, stops, await loadRoutes(dir, preds));
const res = score(preds, passes, end), shown = scoreShown(preds, passes, end);

const sec = (x: number | null) => (x === null ? "—" : String(Math.round(x)));
const pct = (x: number | null) => (x === null ? "—" : `${Math.round(100 * x)}%`);
console.log(`bucket       n  median    p90   mean    ≤1′    ≤2′`);
for (const b of [res.all, ...res.buckets]) {
  console.log([
    b.label.padEnd(8), String(b.n).padStart(4), sec(b.median_abs_s).padStart(6), sec(b.p90_abs_s).padStart(6),
    sec(b.mean_s).padStart(6), pct(b.within_60).padStart(5), pct(b.within_120).padStart(5),
  ].join(" "));
}
console.log(`matched ${res.matched}  phantom ${res.phantom}  unresolved ${res.unresolved}  (${from} → ${to})`);

// By the minutes the user saw. The error is actual − predicted here: + = later than we said.
const MIN_N = 200;   // smaller groups are only in the report file
const table = (title: string, groups: ShownGroup[]) => {
  const rows = groups.filter(g => g.n >= MIN_N);
  if (!rows.length) return;
  console.log(`\n${title}\nshown        n    p15 median    p85    ≤2′  range   seen`);
  for (const g of rows) {
    console.log([
      g.label.padEnd(6), String(g.n).padStart(7), sec(g.p15_s).padStart(6), sec(g.median_s).padStart(6), sec(g.p85_s).padStart(6),
      pct(g.within_120).padStart(6), pct(g.in_range).padStart(6), pct(g.coverage).padStart(6),
    ].join(" "));
  }
};
table("all stops", shown.all);
for (const [k, g] of Object.entries(shown.by_stop)) table(`stop ${k}`, g);
for (const [k, g] of Object.entries(shown.by_line)) table(`line ${k}`, g);
console.log();

const report = { ...res, shown, from, to, stops: new Set(preds.map(p => p.stop)).size, preds: preds.length };
writeFileSync(join(dir, "report.json"), JSON.stringify(report, null, 1) + "\n");
console.log(`report: ${join(dir, "report.json")}`);
