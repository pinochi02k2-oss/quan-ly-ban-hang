# Phase 11 — R evidence (concurrency defect reproduction)

Managed copy of evidence reports, in the location the Founder approved (`docs/TEST_STRATEGY.md` §6.9). Copied 2026-11-30 from `.local/reports/`, byte for byte; directory names are kept so that relative references inside the files still resolve. Checksums: `SHA256SUMS` (paths relative to this directory).

**Storing a report here changes no status.** A commit is not acceptance, and acceptance is not permission to cite. Citation in ADR-016, C tests, Phase 11 and push are **not** approved by anything in this directory.

## Status of each scenario

| Scenario | Tested commit | R result | Accepted by the Founder | Record |
|---|---|---|---|---|
| K4a, K4b1, K4b2, K4d, K5a, K5b, K6d | `58a4d8a` | `REPRODUCED` | 2026-11-30 | `phase-11-r-main-58a4d8a/ACCEPTANCE.md` |
| K4c, K6c | `58a4d8a` | `REPRODUCED`, PID and lock-type level only | 2026-11-30 | the same |
| K1a | `e0b168c` | `REPRODUCED`, writers `INFERRED` | 2026-11-29 | `phase-11-k1a-run-e0b168c/ACCEPTANCE.md` |
| K6b-2 (a variant of K6b, input `[D, C, E]`) | `cad5718` | `REPRODUCED`, PID and lock-type level only | 2026-11-30 | `phase-11-k6b2/ACCEPTANCE.md` |
| K6b | `58a4d8a` | `NO R RESULT` | — | `phase-11-r-main-58a4d8a/REPORT.md` |
| K1a (first run) | `58a4d8a` | `NO R RESULT` | — | `phase-11-r-main-58a4d8a/CORRECTIONS.md` C8 |

All runs: PostgreSQL 16.16, one forced interleaving each. No fix exists and no C was run. Not covered here: K0; K6a, which is not designed; the earlier series on `f0bbd21`, which is not accepted.

## How to read the files

- Status lines inside reports, run definitions and corrections ("not accepted", "draft", "not approved") describe the time they were written. The `ACCEPTANCE.md` of a directory is the later record. Those files are not edited, so that their recorded hashes stay valid.
- In the main run's `REPORT.md`, the K1a line is superseded by `CORRECTIONS.md` C8. Read `REPORT.md` together with `CORRECTIONS.md` and `CORRECTIONS-2.md`.
- Limitations of each accepted result are listed in its `ACCEPTANCE.md`. In every case the author of the tests, the operator, the classifier and the reviewer were the same agent: the review was **not independent in personnel**.
- `phase-11-*shakedown*/DECLARATION.md` record trial runs that are **not evidence**; their logs are not stored here.
- Paths such as `.local/pg16/` inside the files refer to the machine of the run and are not part of this repository.

## Dependence on commits

The reports name the tested commits `58a4d8a`, `e0b168c` and `cad5718` (and `de619f0` for the first harness change). They must stay reachable: **do not squash or rebase** the branch that holds them.
