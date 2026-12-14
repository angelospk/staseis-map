# Tachyon branch trial — Refs #92

Production update (2026-12-14): Angelos approved deployment after the film.
The production service and rollback are documented in `ops/tachyon/README.md`.
The following describes the earlier branch trial, not the production setup.

This experiment is confined to `feat/tachyon-geocoder`. Do not merge or deploy it to
production before Angelos approves the film. The normal build still uses Photon.
Only this branch's preview workflow sets `VITE_GEOCODE_URL` to Tachyon.

## Run and verify

The existing evaluation artifacts on the mini PC are outside Git:
`/home/harold/tachyon-evaluation/{bin/tachyon,shards/gr.idx}`. The official v0.2.1
binary uses the v4-gr index (2026-12-06, SHA-256
`3a5a9eb7304a814a24faeac84bc742b11f51e34e4f9865737e75f165e3b2408d`).
The code is MIT; the index uses OpenStreetMap data under ODbL. The app already
credits OpenStreetMap. No index or binary is committed here.

The trial service runs on the mini PC, not the backend or production host:

```sh
systemd-run --user --unit=staseis-tachyon-trial --property=MemoryMax=512M \
  /home/harold/tachyon-evaluation/bin/tachyon serve \
  --data /home/harold/tachyon-evaluation/shards \
  --listen 127.0.0.1:18789 --workers 2 --cors-origin '*'
tailscale serve --bg --https=10466 http://127.0.0.1:18789
```

The HTTPS endpoint is tailnet-only. CORS permits the preview and local builds;
it grants no network access outside the tailnet. No Funnel, public geocoder,
production config, or backend change is involved. The transient service lasts
until stopped or the mini PC restarts. The preview needs Tailscale and this
service. An unavailable service follows the existing geocoder error behavior;
there is no silent Photon fallback that could hide a failed experiment.

```sh
export VITE_GEOCODE_URL=https://minipc.tail11f3d4.ts.net:10466/api
npm test
npm run check
npm run e2e
npm run e2e:video -- -g 'Tachyon'
```

Without the variable, builds and tests use the original Photon endpoint.
The E2E fixture is the full real response from the prior experiment for
`Διονυσιου Αρεοπαγιτου 15`, not a fabricated best-case result. E2E replays transit
responses and uses a fixed clock; it does not call real accounts or services.
It checks the configured endpoint, unchanged query, address icon, map pin, and
planner destination. Unit tests cover address versus named POI classification.

## What the experiment does and does not prove

The existing geocoder client already supports an endpoint override. Tachyon uses
`osm_key=place,type=house` for addresses. The parser now gives these a street icon
(or a POI icon for a named building) instead of an area icon. Existing city bounds,
nearby bias, cache and street fallback stay in use. No new UI control is needed.

The prior 15-address test found 12/15 strict first-result matches for Tachyon both
with and without accents; Photon gave 12/15 and 6/15. This measures street and
house-number labels, not building coordinates. At Rizari 2, the engines differ by
481 m. The film demonstrates selection and use in the planner, not coordinate
accuracy across Athens. No production recommendation follows from the film alone.
The test uses the Acropolis Museum address, not the disputed Rizari point.

Measured index size: 42.4 MiB. Measured RSS after the prior 30 queries: 47.8 MiB.
512 MiB is a trial service limit, not a proven minimum under load. A future stable
service, data refresh policy and independent coordinate audit need a separate
decision before production.

## Review ledger

- R1, important, fixed: dedicated `athens-tachyon` recording includes zoomed
  map/font answers; the scenario asserts `net.missing` is empty.
- R2, important, fixed: shared geocoder matcher covers both endpoints in search,
  feedback and planner scenarios.
- CR1, minor, fixed: compare normalized expected and actual URL origin/path.

Validation: 1,637 unit tests, zero Svelte diagnostics, production build and all
26 E2E scenarios with the Tachyon override (two workers). The first eight-worker
run hit four timeouts under high host load; all passed with two workers.
A browser fetch to the live tailnet endpoint returned the expected first address;
the same endpoint returned HTTP 200 from the MacBook.

## Stop the trial

```sh
tailscale serve --https=10466 off
systemctl --user stop staseis-tachyon-trial
```

This removes only this experiment's listener and proxy. The other Tailscale Serve
ports are unaffected. No service is installed to start at boot.
