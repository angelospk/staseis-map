# Transit trust review, 15 December 2026

[Feedback and acceptance criteria](https://github.com/angelospk/athens-transit-app/issues/74)

## Stop positions

The reviewed platform nodes are from OpenStreetMap. Distances below compare the public index, report targets, historical GPS halts in [measured.csv](../../lab/stops/measured.csv) and the independently mapped platform. OpenStreetMap contributors supply the platform data under ODbL. These are map and route-relation checks. No current street-level inspection was performed.

| Stop | Decision | Evidence |
| --- | --- | --- |
| 340047 ΣΧΟΛΕΙΟ | Move 27 m to the mapped platform | Exact ref and routes 136/137 toward Συγγρού Φιξ. The mapped platform is 5 m from the GPS halt and 4 m from the reported point. The opposite platform has ref 340033. [OSM platform](https://www.openstreetmap.org/node/3316702668) |
| 340048 ΠΑΛ. ΤΕΡΜΑ | Move 48 m to the mapped platform | Exact ref and routes 136/137 toward Συγγρού Φιξ. The platform is approximately 20 m from the GPS halt and 11 m from the reported point. The same-name platform to the west is ref 340032. [OSM platform](https://www.openstreetmap.org/node/3316699688) |
| 61606 ΠΑΡΚΟ ΕΥΕΛΠΙΔΩΝ | Move 66 m to the mapped platform | OSM ref 061606 matches the stop, and the platform belongs to the 140 relation toward Πολύγωνο. It is 2 m from the 140 GPS halt. [OSM platform](https://www.openstreetmap.org/node/3229420295) |
| 160327 Γ. ΓΕΝΝΗΜΑΤΑ | Hold the reported 54 m move | The exact ref on route 124 puts the platform 8 m from the current index and 54 m from the historical GPS cluster. The report ledger supplies the offset but lacks target coordinates. Confirm the current pole before acting on the apparent discrepancy. [OSM platform](https://www.openstreetmap.org/node/2786682105) |
| 220008 10η ΗΡΑΚΛΕΙΟΥ | Hold the 43 m request | The OSM route platform is 11 m from the index and 44 m from the GPS halt. The mapped same-name platform farther west belongs to the same loop. A current pole photo or trace tied to this platform is needed. [OSM platform](https://www.openstreetmap.org/node/2786694828) |
| 60683 ΣΤ. ΜΕΤΡΟ ΚΑΤΕΧΑΚΗ | Hold pending the 046 boarding point | The OSM platform on the 046 route is about 2 m from the report and 62 m from the GPS halt. Establish where the 046 actually boards today. [OSM platform](https://www.openstreetmap.org/node/12794492722) |
| 200041 5η ΙΛΙΣΙΩΝ | Reject the reported move | The same-ref 220/221 platform is about 10 m from the index and the GPS halt is about 2 m from the index. The reported move points away from both. [OSM platform](https://www.openstreetmap.org/node/2786700090) |
| 390017 3η ΑΓΙΑΣ ΤΡΙΑΔΟΣ | Hold both reports | Reports are 52–57 m from the GPS halt. Nearby mapped platforms have different names and supply no confirmation. Check the physical pole and 307/308 direction. |
| 90020 ΙΩΑΝΝΙΔΟΥ | Hold | Exact ref 090020 confirms the identity but its mapped platform is 46 m from the historical halt. Check whether boarding moved. [OSM platform](https://www.openstreetmap.org/node/2786684840) |
| 770020 ΝΤΑΛΙΑ | Hold | Exact ref on the mapped platform, but it is 71 m from the low-confidence halt and differs from the report. Recent imagery or a field check is needed. [OSM platform](https://www.openstreetmap.org/node/3182629785) |
| Lamia 006027 ΜΥΤΙΛΗΝΗΣ | Hold | The local OSM extract supplies no matching platform. Confirm with the Lamia operator or a current pole image. |

The already-corrected or sub-5 m points remain as recorded in the [original feedback audit](https://github.com/angelospk/athens-transit-app/blob/main/docs/feedback/2026-12-15-feedback.md). Rebuilding the Athens index changed coordinates for only 340047, 340048 and 61606. Stop IDs, order and line membership are identical. The browser regression opens each stop and checks the coordinates it saves from the built index when the board is unavailable. The app’s deep-link resolver was also tested against the regenerated index and returned the same three platform coordinates and their expected lines.

## 910 in Kallithea

On 15 December the live recording reproduced both links, `/athens/?l=910,5` and `/athens/?l=910`. Both showed the 910's 55 departures, including 09:40, and stop 240039 (13η Καλλιθέας) listed 910. The replay fixes the Athens clock to 09:30 and checks both entry points. [OASA-derived schedule](https://transit.haroldpoi.dev/v1/lines/910/schedule)

## M1 through Moschato

The backend emits **timetable** segments. `from` is the scheduled departure and `to` the scheduled arrival. During a scheduled dwell both point to the same station. The web already interpolates timestamps along the route, using the run's motion knots when present. Its map legend labels these positions as from the timetable. The production sample included both Κηφισιά and Πειραιάς headsigns with `indicative: true`, meaning the backend used a representative service day. STASY's published ordering is Φάληρο → Μοσχάτο → Καλλιθέα toward Κηφισιά and the reverse toward Πειραιά. [Backend position calculation](https://github.com/angelospk/staseis-rt/blob/main/internal/rail/stasy_vehicles.go) · [Official M1 timetable](https://www.stasy.gr/en/timetables/line-1/)

The feed contains no observed station arrivals. Compare the same run's scheduled and observed station arrival/departure in both directions before changing the estimator. A fixed station shift would change correctly timed runs too.

## Coastal alignment and direction membership

Compared the published static variant with the matching OASA route code and ordered stop list. Within 500 m of Markomichelakio, the current OASA geometry is within about 1 m of the published shape for every audited coastal variant, including all three 040 variants. The express uses the corridor and bypasses both platforms. Outside this coastal window, four variants warrant a separate alignment review before any regeneration. The largest OASA-to-static differences were about 134 m on 229 variant 5565, 147 m on 860 variant 4384, and 174 m and 167 m on Χ96 variants 4382 and 4383. Those discrepancies provide no evidence for a correction at Markomichelakio.

| Line | OASA variants at 320023 | OASA variants at 320024 |
| --- | --- | --- |
| 040 | 3922, 3924 toward Σύνταγμα | 3923 toward Πειραιά |
| Α1 | 2045 toward Βούλα | 4377, 4451 toward Πειραιά |
| Β1 | 1881, 4051 toward Άνω Γλυφάδα | 4378, 4379 toward Πειραιά |
| 130 | 5205 circular | 5205 circular |
| 217 | 1979 toward Δάφνη | 4380 toward Πειραιά |
| 229 | 5565 toward Δάφνη | 5564 toward Πειραιά |
| 860 | 2141, 5152 toward Παλαιό Φάληρο | 4384 toward Σχιστό |
| Χ96 | — | — |

The public stop index agrees for these lines. 320 and 870 are listed and serve neither platform. Temporary works notices were date-limited. Six matching variants did reveal a different stop-list mismatch at 400507 ΚΟΥΝΤΟΥΡΙΩΤΟΥ, which OASA temporarily suspended. [Official 040 route geometry](https://telematics.oasa.gr/api/?act=webGetRoutesDetailsAndStops&p1=3922) · [Official 040 reverse geometry](https://telematics.oasa.gr/api/?act=webGetRoutesDetailsAndStops&p1=3923) · [Published 040 variants](https://angelospk.github.io/staseis-rt/static/v1/lines/040.json) · [Separate closure issue](https://github.com/angelospk/staseis-rt/issues/236)
