# staseis-map

<a href="https://deepwiki.com/angelospk/staseis-map"><img src="https://deepwiki.com/badge.svg" alt="Ask DeepWiki"></a>

**Live map:** https://staseis.gr · **Public API (no key), docs with try-it:**
[staseis.gr/api](https://staseis.gr/api) (OpenAPI 3.1, base URL `https://transit.haroldpoi.dev`)

https://github.com/user-attachments/assets/7949d8bc-1fb0-4a36-8a2c-bae249b19fcb

## At a glance

**The problem.** Athens buses (OASA) send GPS positions, but the only live source is an undocumented
endpoint that answers one route per request and does not answer data-centre addresses. There was no
map where you could see every bus of the city at once and follow your own lines.

**What I built**, beyond the upstream project
([foivospro/athens-gtfs-realtime](https://github.com/foivospro/athens-gtfs-realtime), whose matching ideas and viewer I started from):

- A Go backend ([staseis-rt](https://github.com/angelospk/staseis-rt)) that polls every active
  route under one request budget, matches vehicles to scheduled trips and serves a keyless JSON API,
  including map tiles of live vehicles across 30 Greek cities (Athens, Thessaloniki, and 28 `citybus.gr` cities).
- This map (Svelte 5, MapLibre): live vehicles across 30 cities, up to 5 followed lines in colourblind-safe
  colours, smooth motion along routes between GPS fixes, live service quality and daily stats, a trip planner
  (RAPTOR + MOTIS), stop alerts (web push and a Telegram bot), Athens rail and municipal buses, and typical street bus speeds.

**Three tradeoffs.**

1. *Backend at home, not in the cloud.* OASA times out for data-centre IPs (tested on five providers), so the
   backend runs in Docker on a home machine behind a Cloudflare Tunnel. Cost: uptime depends on that machine;
   the map shows a banner when it cannot reach it.
2. *Cloudflare cache and one request budget.* The backend asks OASA at most 4–5 requests per second in total,
   and every user gets the same cached answer (`max-age` 10 s), so more users add no load on OASA. Cost: lines
   nobody watches can be up to ~2.5 min behind.
3. *Static frontend on GitHub Pages.* No server code to run, pay for or secure. Cost: per-user features (alerts)
   run in the browser, or in a small separate bot.

**One measured result.** The motion model between GPS fixes was chosen offline on recorded fixes: on a held-out
test split, the median position error fell from 225 m to 122 m ([lab/motion/program.md](lab/motion/program.md)).

Try the API ([full reference](https://angelospk.github.io/staseis-rt/)): [`/v1/status`](https://transit.haroldpoi.dev/v1/status) ·
[`/v1/lines/040`](https://transit.haroldpoi.dev/v1/lines/040) (live vehicles of line 040).

---

Ζωντανός χάρτης αστικών συγκοινωνιών για 30 πόλεις της Ελλάδας: **https://staseis.gr**

The web map of [staseis.gr](https://staseis.gr): live buses across **30 Greek cities** — Athens (OASA buses and trolleys, STASY metro and tram, Proastiakos suburban rail, municipal buses), Thessaloniki (OSETH/OASTH), and 28 `citybus.gr` cities (Patras, Heraklion, Larissa, Volos, Ioannina, Chania, Corfu, and more, at `/{slug}/`). Every live vehicle of the city is on the map; click one to see its line and trip. Pick up to 5 lines to follow them in detail; each line gets its own colour (Okabe-Ito, colourblind-safe) on its route, vehicles, card and chip. Click a vehicle for its delay or headway level, trip, next stop and GPS age; click a route for its direction, stops and service quality. The chosen lines stay in the URL, so links can be shared (`https://staseis.gr/?l=040,Α1`).

This is the frontend. Data comes from the backend
[`angelospk/staseis-rt`](https://github.com/angelospk/staseis-rt). The interface between
the two is fixed in [`docs/CONTRACT.md`](docs/CONTRACT.md); the backend owns it.
The mobile app (Flutter, Android & iOS) lives in
[`angelospk/athens-transit-app`](https://github.com/angelospk/athens-transit-app); it reads the same API and
this site's `trips*.json`, `metro.json`, and `municipal-times.json`.
The UI started from the viewer of [foivospro/athens-gtfs-realtime](https://github.com/foivospro/athens-gtfs-realtime).

## Features

- **30 Greek cities**: Athens, Thessaloniki, and 28 `citybus.gr` cities (`/{slug}/`), with a city picker and automatic nearest-city detection. Stop indexes (`public/trips*.json`: Athens, Thessaloniki, `citybus.gr`) are rebuilt daily in CI (`thess-stops.yml`, `citybus-stops.yml`).
- **City layer & smooth motion**: the live vehicles of the map view, `GET /v1/vehicles/tiles/{z}/{x}/{y}` (cached snapshot for all users, ~30 s), drawn by the GPU with shared vehicle pictograms. Click a vehicle: its line is shown in detail until you click empty map or press Esc; the other vehicles stay, fade or hide (layers button). Vehicles glide smoothly along their route between GPS fixes (`speed`, `path`, smooth turns without backing up); during backend restarts or warmups, the last good vehicles stay marked on screen for up to 10 min (`src/lib/held.ts`).
- **Service quality & daily stats**: in Athens and Thessaloniki, followed lines show live quality levels vs the usual service for the hour (headway gap on frequent lines, schedule delay on sparse ones, plus slow road segments on the open line; `src/lib/liveQuality.ts`). Line cards show yesterday's service quality pill (mean wait vs usual, or origin on-time performance on `citybus.gr` lines with expandable 7-day charts; `src/lib/quality.ts`, `QualityPill.svelte`). Daily network stats pages are built at `/{city}/stats/` and in the ⓘ sheet.
- **Accented Greek names & direction labels**: Greek accents are restored on stop and line names (`scripts/accents.py`, lazy-loaded `src/lib/accents.json`), and stops show which way buses leave («προς …» + compass arrow; `src/lib/towards.ts`). Direction chips on the vehicle and line cards; ⇄ switches direction.
- **Metro, ISAP and tram (Athens)**: stations always shown (from the STASY GTFS on
  [data.gov.gr](https://data.gov.gr/dataset/4e897a75-975a-4ce7-af65-f32ea01f93b9)), static (no live data exists).
  A tapped station's card lists the next trains of the coming hour from the STASY timetable
  (`GET /v1/rail/stasy/departures`, not live; an interchange named twice in the feed asks both names).
  Pin a line in the layers menu or on a tapped station's card to draw its track. Rebuild
  `public/metro.json` with `bun scripts/metro.ts <unzipped GTFS dir>`, then `bun scripts/metro-osm.ts`:
  the feed has no shapes, so the tracks come from OpenStreetMap route relations (© OSM contributors, ODbL).
- **Suburban rail (Προαστιακός; layers menu, off by default)**: the corridors dashed and the stations; a tapped station
  shows its corridors and the next trains by destination, in minutes, from the Hellenic Train board, with the
  delay when it is not 0 (`GET /v1/rail/suburban/stations/{id}/departures`, railway.gov.gr through the backend,
  which has no CORS).
- **Trains on the map (layers menu → Τρένα, on by default)**: metro and tram trains placed from the STASY
  timetable and moved along their line's track between their two stops on the clock
  (`GET /v1/rail/stasy/vehicles`, an estimate: no live data exists), and the Proastiakos trains of the
  three Attica corridors snapped onto their corridor and run on along it at their GPS speed until the
  next fix (`GET /v1/rail/suburban/vehicles`; a fix older than 90 s is faded, older than 10 min left out).
  While the map rests at zoom 13 or closer, it loads the boards of the stations and the runs of the
  trains on screen, so a tap shows them at once (`src/lib/prefetch.ts`, `src/lib/swr.ts`). A tapped
  train draws its line and shows its stops with their times (`/v1/rail/stasy/trips/{id}`,
  `/v1/rail/suburban/trains/{no}`), and for the Proastiakos the GPS age, the speed and the delay.
  `public/suburban.json` is a copy of the mobile app's `assets/suburban.json` (railway.gov.gr corridors, places
  from OpenStreetMap; see that repo's `docs/research/rail-data.md`); copy it again when the app's file changes.
- **Municipal buses (Athens area)**: hand-transcribed timetables (`data/municipal/`, exported as `/municipal-times.json` at build time and checked weekly for upstream changes by `municipal-watch.yml`).
- **Bus and trolley stops** from zoom 15 (`public/trips*.json`, loaded when the map comes that close).
  A tapped stop, or a stop of a picked line, opens its card: the lines that call there (a tap shows the
  line in the direction through the stop), live arrivals on an amber-on-dark ETA board plate (`GET /v2/stops/{id}`,
  refreshed every 20 s), usual service (`usual[]`) or timetable fallback for lines with no live bus near,
  and «Απέναντι στάση», the stop of the same name within 200 m (the other direction; `src/lib/stops.ts`).
- **Trip planner (🧭 in the panel)**: works across all 30 cities via `/v2/plan` (RAPTOR / MOTIS with street-level
  walking steps; trip endpoints are rounded to a ~250 m grid cell for privacy). Areas and streets come from
  [Photon](https://photon.komoot.io) (OpenStreetMap data; `VITE_GEOCODE_URL` changes it).
- **Stop alerts (🔔)**: web push (via `public/sw.js` and `bot/`) and Telegram ([@oasa_bus_bot](https://t.me/oasa_bus_bot),
  one-off or weekly recurring) across all 30 cities, plus Athens rail alerts. The bot (`bot/`, no account; Σταμάτα and
  Απεγγραφή buttons) runs on a small VPS: `bun run bot:build`, `bot/deploy.sh`; its token stays on that machine.
- **Favourite lines**: ☆ in the search list (or `*` on the active row); the ★ chips under the search show or
  hide each one, "Όλες" shows them all (up to 5).
- **My location**: a blue dot with its accuracy, the map follows it until you drag.
  Polled every 5 s in a vehicle, 10 s walking, up to 30 s standing; paused while the tab is hidden.
- **Bus speed (layers menu, off by default)**: the typical (median) bus speed of each stop-to-stop segment, drawn thin
  under the bus lines, with a legend (period, sample count). It includes the time at stops, so it is bus speed,
  not car traffic. Built offline from the backend's fix history: `python3 lab/segspeed/build.py <history dir>
  public/speed/segments.geojson` (segments with under 20 samples are left out); loaded only when switched on.
- **Line & stop search**: Greek, accent-insensitive and Greeklish-friendly (`a1` finds `Α1`, `40` finds `040`,
  mid-word digraphs like `tagma` find `ΣΥΝΤΑΓΜΑ`).
- **Vehicle & line details**: delay/headway status, trip (marked «Πιθανό δρομολόγιο» when matched from the timetable
  via `trip_guess`), next stop, GPS age, nearest stop on the line, and "Δρομολόγια σήμερα" (`GET /v1/lines/{id}/schedule`).
- **Status banners & themes**: live health banners from `/v1/status`, mobile-first floating sheets on phones, light and dark map themes.

## Stack

Svelte 5 + Vite 8 (static build), MapLibre GL JS 6 with [OpenFreeMap](https://openfreemap.org) vector
tiles (free, no key) and automatic [VersaTiles](https://versatiles.org) fallback when OpenFreeMap fails.
GitHub Pages hosting. No backend of its own.
MapLibre's worker is built as a second entry (`vite.config.ts`), so it shares one chunk with the
main bundle (~445 KB of JS gzip for the initial load; accents, planner, info dialog and municipal timetables are lazy-loaded).

## Run locally

Needs [bun](https://bun.sh).

```bash
bun install
bun run dev:mock   # fixture data, no network calls to the backend
bun run dev        # real backend
bun run test       # unit tests (Vitest: pacing, URL state, quality, formatting, bot, …)
bun run check      # svelte-check / TypeScript
bun run build      # static site + 30-city SEO & stats pages in dist/
bun run e2e        # Playwright E2E tests on dist/ at phone size (recorded backend fixtures)
```

### Configuration (build-time env)

| Variable | Default | Meaning |
|---|---|---|
| `VITE_API_BASE` | `https://transit.haroldpoi.dev` | Athens live API (`/v1/...`, `/v2/...`) |
| `VITE_STATIC_BASE` | `https://angelospk.github.io/staseis-rt/static/v1` | Athens static data (`lines.json`, `lines/{id}.json`) |
| `VITE_API_BASE_THESSALONIKI` | `https://transit-thess.haroldpoi.dev` | Thessaloniki live + static API |
| `VITE_API_BASE_CITYBUS` | `https://staseis-rt.haroldpoi.dev` | Base URL for the 28 `citybus.gr` cities (`/{code}/...`) |
| `VITE_STATS_BASE` | `https://raw.githubusercontent.com/angelospk/staseis-rt/stats/v1` | Daily stats JSON branch |
| `SEO_STATS_DIR` | unset | Build from a local snapshot directory of the stats branch (CI checks it out once); unset reads `VITE_STATS_BASE` |
| `VITE_GEOCODE_URL` | `https://photon.komoot.io/api/` | Area and street search of the trip planner (Photon API) |
| `VITE_DEMO_VIDEO_URL` | `https://github.com/angelospk/staseis-map#readme` | Video linked from the "no connection" banner |
| `VITE_FEEDBACK_URL` | unset | Feedback form Apps Script endpoint (unset = text-only form) |
| `VITE_TURNSTILE_SITE_KEY` | unset | Cloudflare Turnstile widget key for feedback (unset = no widget) |
| `VITE_MOCK` | unset | `1` = answer every request from `src/fixtures/` (moving vehicles, 30 s cycle) |

Mock code and fixtures are not included in production builds.

## Request pacing

One request per chosen line: `GET /v1/lines/{id}` (or `/v2/lines/{id}/vehicles`), plus
`GET /v1/vehicles/tiles/{z}/{x}/{y}` for the city layer (same pacing rules; turning the layer off stops it).
A line opened by clicking a city vehicle is polled like a chosen one until it is closed. All users share the cached copy at Cloudflare,
so the app never adds cache-busting parameters. The rules, from the contract
(`src/lib/schedule.ts`, `src/lib/poller.ts`, tests in `tests/`):

- Refetch a line at its `next_update_at` + 1–3 s random jitter.
- Never start two requests for a line less than 5 s apart (also across deselect/reselect).
- While the tab is hidden: at most one request per line every 60 s. Back in view, the line is fetched
  as soon as it is due again; visibility changes never bypass a backoff.
- `429`, `5xx`, network errors, timeouts (15 s): back off 10 s, 20 s, 40 s … up to 120 s.
- `503 warming_up`: retry after 10–12 s. `404`: stop and remove the line.
- At most one request in flight per line.

The app needs server time for pacing and for the "πριν N" ages when the device clock is wrong
(`ClockOffset`). It estimates the offset from `updated_at` / `next_update_at`
and, when the API exposes it ([backend issue #3](https://github.com/angelospk/staseis-rt/issues/3)),
the HTTP `Date` header as a lower bound (cached copies keep an old `Date`). It trusts the client clock unless the responses
prove otherwise, follows measured clock jumps, and clamps waits to the line's update interval so a
wrong clock cannot stop polling. Known gaps: without `Date`, if the feed has stopped, a new tab can show a
too-small age for about 30 s; a fast device clock and a stopped feed together cannot be told apart.

Static files (`lines.json`, `lines/{id}.json`) are fetched once per page load.

## Arrival accuracy

How close the arrival times are, measured against the real passes (GPS) for 31/10 to 6/11/2026, 5 stops in
Athens, about 236,000 predictions with the bus up to 20 min away. "Typical" is the median error: half the
predictions were closer. For 12% of predictions we saw no pass (mostly a gap in the GPS); they are left out.

| Bus due in | Typical error | Within 2 min |
|---|---|---|
| up to 5 min | 37 s | 87% |
| 5 to 10 min | 65 s | 74% |
| 10 to 20 min | 1.7 min | 57% |

Further out the time is rougher, because the bus has often not left its start yet. The ⓘ sheet (Στατιστικά →
Μακροχρόνια) shows the latest week: `lab/eta/publish.sh` scores it each Monday and pushes it to the `eta`
branch. Method and caveats: `lab/eta/README.md`.

## Known limits

- The city layer can be up to ~2.5 min behind for lines nobody watches (backend polls them less often);
  clicking a vehicle fetches its line, which then refreshes every ~30 s.
- Six `citybus.gr` cities publish timetables only (no live GPS from their operators), and Athens metro/tram positions are timetable-estimated.

## Deploy

Push to `main` → GitHub Actions (`deploy.yml`) runs unit tests, `svelte-check`, production build (including 30-city SEO and stats pages), and Playwright E2E tests (`tests/e2e/`), then deploys `dist/` to GitHub Pages. Scheduled runs also rebuild twice daily to publish fresh daily stats pages.
`public/CNAME` sets the custom domain (`staseis.gr`).

## License

MIT. Map data © OpenStreetMap contributors, tiles by OpenFreeMap / VersaTiles / OpenMapTiles. Transit data: OASA, STASY, Hellenic Train, OSETH / OASTH, citybus.gr, and Greek municipalities.
