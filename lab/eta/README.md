# ETA accuracy lab

Measures how close the live arrival prediction (`at`) is to when the bus really passes the stop.
A pred is scored against the vehicle's GPS fixes: the bus passes when its place along the route crosses
the stop's place (15 m before its point), interpolated between two fixes at most 5 min apart. Where the
route uses a road both ways, the pair of places that agrees with the ground distance and the direction
wins, so the opposite stop is not a pass (`routePasses`).

The shapes come from `/static/v1/lines/<line>.json` and are kept in `<data dir>/routes.json` for 6 days
(`routes.ts`). A line without a route, and the first or last stop of a route, use the older rule: a fix
inside 40 m of the stop, or the crossing of the leg whose ends add up to about its length (`passTime`).

```sh
bun lab/eta/sample.ts data/eta      # runs forever: 6 stops every 60 s, vehicles every 30 s
bun lab/eta/score.ts data/eta       # table + data/eta/report.json, all days
bun lab/eta/score.ts data/eta 2026-10-29 2026-10-30
bunx vitest run tests/eta-lab.test.ts
```

The report has two views of the same preds:

- `all`, `buckets`: by the real time to arrival, `error = predicted − actual` (negative = we said earlier
  than it came). The weekly publish uses this one; its file keeps `v: 1`.
- `shown`: by the minutes the user saw (`τώρα` under 45 s, else rounded, at least 1), for all stops,
  `by_stop`, `by_line` and `by_stop_line`. Here **`error = actual − predicted`** (positive = the bus came
  later than we said), as p15 / median / p85. `within_120`: share inside 2 min. `coverage` (`seen` in the
  table): share of the preds whose pass we saw. `in_range`: share inside the server's `at_low`..`at_high`,
  empty until it sends them. The table hides groups under 200 preds; `report.json` has them all.

A user cannot know the real time to arrival, so calibrate from `shown`, not from `buckets`.

Rows: since 2026-12-28 a pred also keeps `stops_away`, `distance_m`, `trip_id` and `delay_s`, and `at_low`,
`at_high` and `waiting` when the server sends them. Older files have none of these and still load.
Restart `eta-lab` (systemd user service) after a change to `sample.ts`.

The `buckets` are by the real time to arrival (0-5′, 5-10′, 10-20′, 20′+), because the error grows
with the horizon. A bus stays in a stop's list until it passes, so a pred's pass must come
before 5 min after the last time that bus was listed (a later pass is its next lap).
`phantom`: no pass seen in that window, which also counts a pass the GPS missed.
`unresolved`: the data ends before the answer is known.

At a terminus (the 40 m rule), a bus that waits for 2 min or more passes when it leaves, because
the prediction there is the departure. Termini are still noisy: a parked bus drifts in and
out of the 40 m circle, so score them apart (ΠΕΙΡΑΙΑΣ 10183 is one).

Caveats: the stop coordinates come from the API, not GTFS, and a fix is a GPS point up to 30 s
old, so a pass can be off by tens of seconds on its own. Vehicles predicted before the sampler
started have no fixes; a bus that passes with no fix nearby (a tunnel, a gap) reads as phantom.

## Argyroupoli (590023): the lab was wrong, not the prediction (#148)

Until 2026-12-28 the lab said that buses reach ΣΤ. ΑΡΓΥΡΟΥΠΟΛΗ about 2.5 min before our prediction. Lines
171, 124 and 154 go past it twice: north past the opposite stop 110094 (171: 12.70 km), round the station,
then south to 590023 (13.45 km). The two stops are about 50 m apart, and the 40 m rule took the first pass.

Shown 6-10′, moving buses (100 m or more in the last 4 min), actual − predicted:

| Stop 590023 | 40 m rule: median (p15 / p85), ≤2′ | along the route |
|---|---|---|
| 10-26 Dec, all lines | −151 s (−268 / 0), 38% | **−7 s** (−121 / +145), 67% |
| 21-26 Dec, all lines | −161 s (−288 / −7), 37% | **−10 s** (−133 / +120), 67% |
| 21-26 Dec, line 171 | −205 s, 19% | +23 s, 69% |
| 21-26 Dec, line 124 | −184 s, 29% | −10 s, 60% |
| 21-26 Dec, line 154 | −186 s, 24% | −5 s, 69% |

Check: the same preds scored with the server's own place on the route (`s_m` in the backend fix history)
give −2 s for 10-26 Dec and −5 s for 21-26 Dec. Of 32,148 route passes at the five en-route stops, 27,907
have a server pass within 3 min, 90% of those within about a second. Some of the others are buses that the
server had not matched to a trip.

What is left at this stop:

- The spread is wider than elsewhere: 67% inside 2 min at 6-10′, against 77% for all five stops.
- Line Α3 comes early: median −49 s at 6-10′ (21-26 Dec).
- «τώρα» is often too soon: median +120 s and p85 +669 s, all buses. On 21-22 Dec, 531 of the 574 late cases
  were line 122, whose second stop this is: the bus still stood 300-500 m before it, near its start. This is
  the prediction, not the lab.
- December only. The shapes are today's, also for older days.

## Weekly publish (web#27)

`lab/eta/publish.sh` scores the last 7 complete days without termini and pushes `v1/latest.json` to the
`eta` branch; the ⓘ sheet (`src/lib/eta-accuracy.ts`) reads it from raw.githubusercontent.com. Only the
buckets under 20′ are published. It runs from the mini PC as the systemd user timer `eta-publish`
(Mondays 06:00), from the `~/athens-transit-map` checkout.
