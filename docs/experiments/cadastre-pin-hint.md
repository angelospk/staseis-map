# Cadastre pin hint · 18 December 2026

**Verdict — build the server-side pin hint (option D).** The gate from Neon passes:
filtering Cadastre declarations by Tachyon's matched street and municipality removes
the wrong-municipality fixture hits, while keeping most of the within-50 m school
hits. Declarations remain preview-only and always need manual pin confirmation.

## Gate

Ran the local proxy (`ops/tachyon/geocode_hint.py`) against local Tachyon 0.2.1
(Greece v4) and the 111.6 MB Cadastre SQLite index from the earlier experiment.
No production endpoint was queried.

| Check | Before filter | With Tachyon street + municipality filter |
|---|---:|---:|
| Fixture single hits, wrong municipality | 3/20 | **0/20** |
| Fixture single hits kept | 20 | 16 (4 none) |
| School misses with one declaration | 29 | 27 |
| School single hits within 50 m | 25/29 (86.2%) | 23/27 (85.2%) |
| School single hits ≥50 m | 4/29 (max 109 m) | 4/27 (max 109 m) |
| School misses with multiple declarations | 6 | 4 (hint keeps all candidates) |
| `Φωτομάρα 56, Αθήνα` candidates | two declarations | 2 candidates, 12.9 m apart |

Of the 25 raw school hits within 50 m, 23 (92%) survive the filter. The one
filtered fixture result that fails the official street name, H11
(`30ής Οκτωβρίου 2`), is Tachyon's street alias `28ης Οκτωβρίου` in the correct
municipality; Tachyon already returns an exact address hit for that fixture, so
the declaration fallback never runs for it.

The filter requires:

1. `layer=address&hint=1` in the request. Other requests get Tachyon's response
   unchanged.
2. An empty Tachyon address layer.
3. A simple 1–4 digit house number and an explicit locality in the query.
4. Tachyon's fallback street feature with the same normalized street name and a
   unique municipality match against both Tachyon's city/district and the
   query locality.
5. At least one Cadastre declaration with that exact normalized street, number
   and municipality code. No interpolation, averaging or fuzzy matching.

The proxy returns Tachyon's street feature with `properties.declaration`:
`{source: "cadastre", count, candidates: [[lat, lon], ...]}`. The web client
stores all valid candidates on the preview place, uses the first to pre-position
the manual pin. The declaration source label stays out of the visible hint. It
never sets `address: "matched"` and never enables the direct route button.

## Source and licence

Declarations come from **Ελληνικό Κτηματολόγιο**, «Στοιχεία οδών δηλώσεων
Ελληνικού Κτηματολογίου» (CC BY 4.0), via the OpenAddresses Greece conversion
of 2026-09-29. They are owner declarations, not verified building entrances.

## Reproduce

```sh
cd ops/tachyon
python3 -m unittest test_geocode_hint -v
```

Local integration and the gate script were run from the mini PC worktree with
`~/tachyon-evaluation/cadastre/addresses.sqlite`; the server proxy was started on
`127.0.0.1:19877` in front of Tachyon on `127.0.0.1:19876`. The proxy never logs
query text.
