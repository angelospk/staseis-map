# Production geocoder — Refs #92

Approved for production by Angelos on 2026-12-14. Runs on `oracle-vm`
(x86_64), independently of the mini PC. Public endpoint:
`https://geocode.haroldpoi.dev/api`. Cloudflare tunnel `oracle-vm` routes this
hostname to `http://127.0.0.1:18789`; the server only listens on loopback.
Only `/api` (and `/api/`) is routed; other paths, including batch requests,
return 404. Other tunnel routes are unchanged. The previous tunnel config is
backed up as `/etc/cloudflared/config.yml.bak-tachyon-20261214-*` on the host.

The public port runs `geocode_hint.py`, a small proxy in front of Tachyon.
Tachyon listens on `127.0.0.1:18790`. A request without `hint=1` gets Tachyon's
response unchanged. With `layer=address&hint=1` and no Tachyon house hit, the
proxy returns a street feature with `properties.declaration` (municipality,
street and number from the Cadastre, plus candidate coordinates). The client
only pre-positions the manual confirmation pin; declarations never become
exact or routable addresses. The proxy adds CORS and never logs query text.

Phase 0 resilience and Phase 1 performance safeguards:

- Cadastre load is optional at startup and fail-open at lookup. A missing or
  broken database logs one query-free warning (`Cadastre hint disabled`) and
  the proxy keeps serving Tachyon. Hint lookup or secondary-backend failures
  return the original response instead of an error.
- Primary upstream errors, including truncated `HTTPException` responses,
  return `502` with `Cache-Control: no-store`. Rewritten hint responses strip
  upstream `ETag`, `Last-Modified`, `Cache-Control`, `Expires` and `Age` and
  send `Cache-Control: no-store`.
- At most 4 hint enrichments run at once (non-blocking semaphore). Extra hint
  requests return the original response immediately. Secondary Tachyon timeout
  is 3 s; SQLite lookup timeout is 0.5 s; primary timeout stays 10 s.
- A bounded in-process cache holds up to 2,000 responses or 16 MiB for 10
  minutes (entries up to 64 KiB). It caches only validated FeatureCollection
  bodies and definitive negatives; transient hint errors, malformed responses
  and busy-slot responses are not cached. It is memory-only, per-process, and
  never persisted. Do not enable Cloudflare/edge caching for `/api`: URLs
  contain user queries. A stale pooled Tachyon connection retries once on a
  fresh connection before response headers; timeouts and dropped bodies do
  not retry. Invalid Cadastre coordinates fail open and are not cached.
- Each client thread keeps a read-only SQLite connection, uses a municipality
  lookup map, reuses a keep-alive connection to Tachyon, and disables Nagle on
  client responses. Thread resources close with the client connection.

Files in `/opt/staseis-geocode`, root-owned and read-only to the services:

- `tachyon`: official v0.2.1 Linux x86_64 binary, SHA-256
  `104ff0adf1fe0875285c3cb66966ff0b511358fa038d9e4409db6e8c25ba4766`.
- `shards/gr.idx`: Greece v4, data 2026-12-06, SHA-256
  `3a5a9eb7304a814a24faeac84bc742b11f51e34e4f9865737e75f165e3b2408d`.
- `geocode_hint.py`: local proxy and Cadastre declaration lookup.
- `addresses.sqlite`: Cadastre declarations index (111.6 MB, shipped from the
  mini PC evaluation artifact `~/tachyon-evaluation/cadastre/addresses.sqlite`).
- `LICENSE`: upstream MIT license. Index data is OpenStreetMap / ODbL.
- Cadastre declarations: Ελληνικό Κτηματολόγιο, «Στοιχεία οδών δηλώσεων
  Ελληνικού Κτηματολογίου», CC BY 4.0, via the OpenAddresses Greece conversion
  of 2026-09-29. The index is rebuilt on the mini PC with
  `cadastre.py`; declarations are owner records, not verified entrances.

Install both units in `/etc/systemd/system/` (`staseis-geocode-tachyon.service`
for Tachyon on 18790 and `staseis-geocode.service` for the proxy on 18789);
`systemctl enable --now staseis-geocode-tachyon staseis-geocode`. Both restart
on failure and at boot, with loopback-only listeners, 256 MiB for Tachyon and
128 MiB for the proxy. CORS allows browser queries; this is a public, read-only
API with no account data.

Health: query `/api?q=Διονυσιου%20Αρεοπαγιτου%2015&bbox=23.35,37.65,24.15,38.25&limit=1`
and check the first result's street and house number. For the hint, query
`/api?q=Φωτομάρα%2056,%20Αθήνα&layer=address&hint=1&bbox=23.35,37.65,24.15,38.25&limit=8`
and expect one street feature with `declaration.count=2` and two candidates. Inspect
`systemctl status staseis-geocode staseis-geocode-tachyon` and their journal on
the host. The immutable index and binary can be restored from the checksummed
evaluation artifacts at `/home/harold/tachyon-evaluation` on the mini PC.
Updates are manual: validate a replacement with the 15-address benchmark before
installing it and restarting the service. No unattended upstream data or binary
updates. Search text and coordinates are not logged by Tachyon or the proxy.
The public privacy page describes Cloudflare transit and the browser's
two-decimal location bias separately from the Android/iOS app, which still uses
Photon with the city centre.

Both production build and E2E tests use `VITE_GEOCODE_URL` from `deploy.yml`.
To roll back to Photon, remove this variable and rebuild/deploy. To roll back
to Tachyon alone at the same hostname, keep the Cloudflare tunnel unchanged:

1. `sudo systemctl disable --now staseis-geocode` (so the proxy does not
   restart on boot or compete for port 18789).
2. Change the `staseis-geocode-tachyon.service` `ExecStart` listener to
   `127.0.0.1:18789`; it already passes `--cors-origin *`.
3. `sudo systemctl daemon-reload && sudo systemctl restart staseis-geocode-tachyon`.

Do not stop the geocoder until clients with the preceding build have had time
to update.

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
