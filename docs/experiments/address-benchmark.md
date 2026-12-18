# Address geocode benchmark — 2026-12-18

A frozen 100-case public-address benchmark for the Staseis web geocoder. It compares
the working tree (Step 3 guarded aliases, variants and descriptors) with baseline
`c891223`. The fixture, sanitized Tachyon responses and gate live in `tests/fixtures/geocode/`
and `scripts/benchmark-geocode.ts`.

## Run and verify

```sh
npm run benchmark:geocode -- --replay
npm run benchmark:geocode -- --live --port 18789
```

`--replay` makes zero network requests. `--live` uses only the pinned local Tachyon
service (`127.0.0.1:18789/api`); no Photon or paid provider is involved. `--record`
updates the sanitized fixture from that local service after changing the case file.

Provider: Tachyon `0.2.1`, binary SHA-256
`104ff0adf1fe0875285c3cb66966ff0b511358fa038d9e4409db6e8c25ba4766`.
Index: Greece v4, data 2026-12-06, SHA-256
`3a5a9eb7304a814a24faeac84bc742b11f51e34e4f9865737e75f165e3b2408d`.
Fixture retrieved 2026-12-18. Responses are sanitized to parser fields and keyed
`city|q|layer`.

## Frozen case set

| Item | Count |
|---|---:|
| Cases | 100 |
| Athens / Thessaloniki | 50 / 50 |
| Positive / negative | 75 / 25 |
| Ordinary / alias / title / greeklish | 40 / 15 / 10 / 10 |
| Reserved cases | 20 |
| Unique positive locations | 52 |
| Independent coordinates (Wikidata P625) | 35 |
| Official evidence URL | 41 |
| Negative controls | 25 |

Negative controls: 10 duplicate-name, 4 impossible number, 3 wrong locality, 2 suffix,
2 range, 2 alias guard, 1 ambiguous, 1 misspelling.

Negative controls never require a miss; they require no automatic exact destination.
A positive passes only when the exact result matches the target canonical street, number
and locality. Street/number correctness is scored separately from pinpoint distance.

## Results

| Metric | Baseline `c891223` | Working tree |
|---|---:|---:|
| Correct exact positives | 60/75 (80.0%) | 75/75 (100.0%) |
| Wrong/false exact | 0/100 | 0/100 |
| Negative outcomes (ambiguous/preview/miss/exact/error) | 11/12/2/0/0 | 11/12/2/0/0 |
| Unique locations resolved exact | 49/52 | 52/52 |
| Reserved positive correct exact | 15/16 | 16/16 |
| Reserved negative false exact | 0/4 | 0/4 |

Improved positive IDs (15): `T02, S01, S03, S04, S05, S06, S07, G05, S09, S10,
S11, S12, S13, S14, G07`. Lost baseline-correct IDs: none. Gate: PASS (0 findings).

### Pinpoint distance vs independent coordinates

Only the 35 locations with independent Wikidata P625 coordinates are measured; 17
locations lack them and are listed by the script. Distances are not used for the pass
gate and missing coordinates are never filled with interpolation.

- Unique locations (n=35): median 16.5 m, P95 97.1 m, ≤30 m 26/35 (74.3%).
- Positive queries with independent coordinates (56/75): median 13.4 m, P95 97.1 m,
  ≤30 m 42/56 (75.0%).

Locations without independent coordinates: `A15, A17, A19, A20, H09, H14, H15, H16,
H17, H19, H20, P01, P03, P04, P05, S11, T01`.
Locations without a separate official URL (11) rely on their OSM/Wikidata evidence in
`cases.json`: `H04, H08, H14, H15, H17, H18, H19, P03, P04, P05, T05`.

## What this does and does not prove

This is a public-address regression gate for Athens and Thessaloniki, not proof of
nationwide accuracy. The 100 cases were deliberately split into ordinary, alias,
title, greeklish and negative controls, and 20 are reserved; a larger unseen sample
and more municipalities are still needed before claiming broad coverage. Coordinates
are independent but come from one public source, and 17 locations lack them. Some
official sites do not publish a street address or coordinates, so those rows cite
OSM/Wikidata instead.

## Gate checks

The command exits nonzero on any of: missing fixture key or execution error; any
negative exact result; any positive that is not exact, or exact with wrong canonical
street/number/locality; any loss of a baseline-correct positive exact; no improved
positive coverage; or missing data/metadata invariants. A failure prints the case ID,
expected vs actual result, rationale and evidence links.
