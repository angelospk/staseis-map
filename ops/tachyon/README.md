# Production geocoder — Refs #92

Approved for production by Angelos on 2026-12-14. Runs on `oracle-vm`
(x86_64), independently of the mini PC. Public endpoint:
`https://geocode.haroldpoi.dev/api`. Cloudflare tunnel `oracle-vm` routes this
hostname to `http://127.0.0.1:18789`; the server only listens on loopback.
Only `/api` (and `/api/`) is routed; other paths, including batch requests,
return 404. Other tunnel routes are unchanged. The previous tunnel config is
backed up as `/etc/cloudflared/config.yml.bak-tachyon-20261214-*` on the host.

Files in `/opt/staseis-geocode`, root-owned and read-only to the service:

- `tachyon`: official v0.2.1 Linux x86_64 binary, SHA-256
  `104ff0adf1fe0875285c3cb66966ff0b511358fa038d9e4409db6e8c25ba4766`.
- `shards/gr.idx`: Greece v4, data 2026-12-06, SHA-256
  `3a5a9eb7304a814a24faeac84bc742b11f51e34e4f9865737e75f165e3b2408d`.
- `LICENSE`: upstream MIT license. Index data is OpenStreetMap / ODbL.

Install the adjacent unit in `/etc/systemd/system/staseis-geocode.service`;
`systemctl enable --now staseis-geocode`. It restarts on failure and at boot,
with two workers, a 256 MiB memory limit and a 50% CPU limit. CORS allows
browser queries; this is a public, read-only API with no account data.

Health: query `/api?q=Διονυσιου%20Αρεοπαγιτου%2015&bbox=23.35,37.65,24.15,38.25&limit=1`
and check the first result's street and house number. Inspect
`systemctl status staseis-geocode` and `journalctl -u staseis-geocode` on the host.
The immutable index and binary can be restored from the checksummed evaluation
artifacts at `/home/harold/tachyon-evaluation` on the mini PC. Updates are manual:
validate a replacement with the 15-address benchmark before installing it and
restarting the service. No unattended upstream data or binary updates.
The v0.2.1 server source and a journal check after real queries confirm that
search text and coordinates are not logged. The public privacy page describes
Cloudflare transit and the browser's two-decimal location bias separately
from the Android/iOS app, which still uses Photon with the city centre.

Both production build and E2E tests use `VITE_GEOCODE_URL` from `deploy.yml`.
To roll back to Photon, remove this variable and rebuild/deploy. Do not stop
the geocoder until clients with the preceding build have had time to update.

The benchmark verifies result labels, not all building coordinates. Rizari 2
has two OSM address entries in different neighbourhoods; the first-result
discrepancy is a ranking ambiguity, not proof of wrong coordinates. No claim
of improved coordinate accuracy is made; see `docs/experiments/tachyon.md`.

## Production review ledger

- A1, high, fixed: privacy now separates web Tachyon and mobile Photon,
  describes rounded location, recipients and the observed absence of query logs.
- A2, medium, verified: public HTTPS/CORS, bounding box and location bias
  queries in Athens and Thessaloniki; existing vault, fleet and carpool routes
  still return 200. No automatic Photon fallback is claimed.
- A3, medium, accepted limitation: two Rizari 2 OSM entries cause ranking
  ambiguity. Keep the coordinate-accuracy limitation explicit.
- CR2: CodeRabbit reviewed the deployment workflow, service and matcher with
  zero findings. Privacy wording receives a separate check after A1.
- CR3, reported major, disagreed (verification question): v0.2.1 `src/serve.rs`
  has no request logging; the production journal has no new entries after real
  address/location queries. Cloudflared's normal info log has connection events,
  not request URLs. The policy's statement about Tachyon is supported.
- CR4, reported major, disagreed (verification question): both native apps use
  the shared Flutter `lib/data/api.dart:449` request, whose lat/lon come only from
  `city.centre`, not device location. `placesUrl` has no other request producer.
- CR5, reported major, disagreed (verification question): web
  `src/lib/geocode.ts:49` rounds both coordinates with `toFixed(2)` before lines
  58–59 put them in the URL. No unrounded near-point parameter is sent.

Observed pre-deploy validation: 1,637 unit tests, no Svelte errors/warnings,
production build, 26 E2E scenarios, and the 9.7-second synthetic-data film.
Public Athens and Thessaloniki requests return HTTP 200 with CORS; the endpoint
also returns 200 from the MacBook. The unit is enabled at boot and passed a
manual restart. No query entries appeared in the service journal.
