# Address search: research, decisions and changes — 2026-12-18

Report for the Staseis web address/place search work (`feat/address-anywhere`) and
the production geocoder proxy. It records what we investigated, what we chose,
what changed and the evidence behind it.

## Goal and constraints

- Make street and house-number search reliable in Athens and Thessaloniki, with
  no false exact destinations. A wrong exact match sends a rider to the wrong
  building; an unconfirmed number must open a preview and ask for a manual pin.
- Keep the web and the Android/iOS app in parity. The app and web use the same
  backend data; app port of the Cadastre hint is tracked in
  `angelospk/athens-transit-app#90`.
- Do not disrupt 360+ existing mobile users. Old builds use the Photon contract
  (`q`, `limit=8`, `lat`, `lon`, `bbox`, no `layer`/`hint`). The production
  geocoder must keep that contract unchanged while newer builds opt in to
  address layers and Cadastre hints.
- Use public/open data only. No private addresses, secrets, paid providers or
  precise user coordinates. Do not scrape Google or ArcGIS. Never log query text.
- Prefer the smallest change that meets the goal. No Go rewrite, Redis,
  Cloudflare edge caching for `/api`, or compare-and-swap machinery.

## What we investigated

### Tachyon instead of public Photon

- Production already runs self-hosted Tachyon v0.2.1 (Greece v4 index) behind
  `https://geocode.haroldpoi.dev/api`, with a small Python proxy in front.
- The frozen 100-case public-address benchmark compares baseline `c891223` with
  the guarded alias/variant/descriptor work: exact positives rose from 60/75
  (80.0%) to 75/75 (100.0%), with 0/100 false exact results. See
  `docs/experiments/address-benchmark.md`.
- Tachyon gives structured address fields (`street`, `housenumber`, `city`,
  `district`, `type=house`) that the web client can validate instead of trusting
  a display name or the first ranked result.
- Greeklish and Latin/Greek matching is shared with the app through
  `src/lib/addressRules.ts`; main also added the app-parity Athens bbox
  (`23.3,37.6,24.2,38.35`), default proxy URL and city-centre bias.

### Curated address rules

- Only deterministic normalization and reviewed full-street pairs live in
  `src/lib/addressRules.ts` (for example `28ης Οκτωβρίου` → `Πατησίων` in
  Athens). No phonetic substitutions, token removal or fuzzy matching.
- Descriptor handling (`Οδός`/`Λεωφόρος`) and house-number suffixes are literal:
  `30`, `30Α`, `30-32` are different searches; `30Η` matches `30H`, while
  `30Ι` does not match `30Y`.
- A miss in `layer=address` falls back once to an unfiltered street search, and
  the fallback stays preview-only.

### Cadastre pin hint (Option D)

- Investigated public Cadastre declarations from **Ελληνικό Κτηματολόγιο**
  («Στοιχεία οδών δηλώσεων Ελληνικού Κτηματολογίου», CC BY 4.0) via the
  OpenAddresses Greece conversion of 2026-09-29. These are owner declarations,
  not verified building entrances.
- Feasibility gate (`docs/experiments/cadastre-pin-hint.md`): filtering
  declarations by Tachyon's matched street and municipality removed wrong-
  municipality fixture hits (3/20 → 0/20) and kept 23/27 school single hits
  within 50 m (92% of prior within-50 hits). Max error was 109 m.
  `Φωτομάρα 56, Αθήνα` has two declarations 12.9 m apart.
- Options considered: return declarations as exact addresses (rejected: wrong
  municipality and low precision), skip declarations, or use them only to
  pre-position the manual pin. We chose **Option D**:
  - `layer=address&hint=1` is opt-in; other requests get Tachyon's response
    unchanged.
  - If Tachyon has no house hit, the proxy looks up the same street and number
    in Cadastre, filtered by the unique municipality from Tachyon's street and
    the query locality.
  - The client keeps all valid candidates on the preview place and uses the
    first to pre-position the manual confirmation pin. Declarations never
    become `address: "matched"`, never override exact or ambiguous Tachyon
    results, and never enable direct routing.
  - The visible hint keeps the warning (`Δεν επιβεβαιώθηκε ο αριθμός 56`) and
    city; the redundant `Δηλώσεις Κτηματολογίου (2)` source label was removed
    after review because it added a second line on phones.

### Production proxy resilience and performance

- Production proxy is `ops/tachyon/geocode_hint.py` on `oracle-vm`
  (`127.0.0.1:18789`) in front of Tachyon (`127.0.0.1:18790`). It is on a
  2-vCPU shared host with `CPUQuota=50%`.
- Reviewers split on rollout risk: Sol 6.2 high initially said not yet; Astra
  6.3 medium judged it safe with guards. Neon medium produced a prioritized
  Phase 0/1/2 plan. We took the guards and the cheap in-process optimizations;
  we did not rewrite the proxy in Go.
- Phase 0 (resilience):
  - Cadastre load is optional at startup and fail-open at lookup. A missing or
    broken database logs one query-free warning and the proxy still serves
    legacy traffic.
  - Primary upstream errors, including truncated `HTTPException` responses,
    return `502` with `Cache-Control: no-store`. Rewritten hint responses strip
    `ETag`, `Last-Modified`, `Cache-Control`, `Expires` and `Age`, and send
    `Cache-Control: no-store`.
  - At most 4 hint enrichments run at once (non-blocking semaphore); extra hint
    requests get the original response immediately. Secondary Tachyon timeout
    is 3 s; SQLite lookup timeout is 0.5 s; primary timeout is 10 s.
- Phase 1 (performance; implemented because the benchmark showed p95 > 50 ms):
  - Thread-local read-only SQLite connection, municipality lookup dict,
    per-thread Tachyon keep-alive connection, `TCP_NODELAY`, and resource
    cleanup when the client connection ends.
  - Bounded in-process LRU cache: 2,000 entries or 16 MiB, 10-minute TTL,
    entries up to 64 KiB. It caches only validated FeatureCollection bodies and
    definitive negatives; transient hint errors, malformed responses and busy
    slot responses are not cached. It is memory-only and never persisted.
  - A stale pooled Tachyon connection retries once on a fresh connection before
    response headers. Timeouts and incomplete bodies do not retry, so timeout
    budgets are not doubled.
  - Cache admission validates collection type, feature objects and `properties`
    dictionaries while preserving original legacy passthrough bytes.
  - Invalid SQLite coordinates fail open (`SKIP`) and are not cached.
- Do not enable Cloudflare/edge caching for `/api`: URLs contain user queries.

## Benchmark evidence

Synthetic loopback benchmark on `oracle-vm` (2 vCPU, c=10, shared host; noisy):

| Run | Legacy p50 / p95 | Hint p50 / p95 |
|---|---:|---:|
| Old proxy `3fe8869`, unique 300 | 49.3 / 105.8 ms | 94.9 / 145.6 ms |
| Phase 0+1, unique 300 | 42.0 / 94.0 ms | 50.1 / 113.8 ms |
| Phase 1 + `TCP_NODELAY`, unique 300 | 11.8 / 102.6 ms | 83.1 / 282.7 ms (noisy) |
| Cache hits, repeated 500 | 5.0 ms p50 | 1.9 ms p50, 455 RPS |

Cache hits dropped from roughly 40–100 ms to ~2–5 ms after removing delayed-ACK
effects with `TCP_NODELAY`. Residual synthetic p95 varies with shared VPS load
and `CPUQuota=50%`; real traffic was estimated at ~0.05–0.1 RPS.

## Reviews and fixes

- Cadastre Option D: GPT Sol 6.1 high and Astra 6.3 medium reviewed the change.
  Round 1 findings were fixed; round 2 both approved. Validation covers
  malformed declarations, municipality matching, descriptors and candidates.
- Phase 0+1 proxy: GPT Sol 6.1 high and Astra 6.3 medium round 1 found stale
  pooled-socket EOF, malformed legacy/secondary caching, unbounded cache-key
  memory, corrupt SQLite coordinates and rollback doc gaps. All were fixed.
  Round 2 found remaining malformed feature-entry cache admission and timeout
  retry behavior; those were fixed in `8c3c84b` with timeout/cleanup tests.
  No third round was run because the review round cap is two; the final fixes
  were verified with 21 proxy tests and live checks.
- A Sol 6.2 high rollout report and an Astra 6.3 second opinion were used for
  the deployment decision; Neon medium supplied the phased optimization plan.

## Verification

- Proxy unit tests: 21 passed with `-W error::ResourceWarning`.
- Web unit tests after merging main: 111 files, 1,734 tests passed.
- `npm run check`: 0 errors, 0 warnings.
- Full E2E after merging main: 77 scenarios passed with `--workers=1`.
- Live checks on `oracle-vm` after deploy: legacy old-app request returns 200
  `street`; hint request returns `count=2` with `Cache-Control: no-store`;
  20 rapid legacy requests return 200; journal has no query text; proxy RSS
  ~23 MB; `NRestarts=0`.
- Branch preview workflow passed; preview returned HTTP 200.

## Limits and follow-ups

- Cadastre declarations are owner records, not verified entrances. They can be
  tens of metres off and multiple candidates may exist; the manual pin is
  required. No claim of improved coordinate accuracy is made.
- App parity: port the Cadastre hint and manual pin behavior to
  `athens-transit-app#90`; until then the app stays on its existing contract.
- Index and binary updates are manual and checksummed; no unattended upstream
  data refresh. The 111.6 MB Cadastre index lives only on the production host
  and evaluation artifacts, not in Git.
- Rollback to Tachyon alone keeps the Cloudflare tunnel unchanged and follows
  `ops/tachyon/README.md`. Do not stop the geocoder until clients with the
  preceding build have had time to update.
