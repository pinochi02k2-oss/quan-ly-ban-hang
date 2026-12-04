# R report — main run on PostgreSQL 16.16, commit `58a4d8a`

**Status: internal, NOT ACCEPTED.** Classified by hand by the coding agent against the approved PRE-RUN (`PRE-RUN.md`, SHA-256 `e10c71cc…8a90`). Acceptance, citation in ADR-016, C tests and Phase 11 are not approved.

## 1. Run

- Date: 2026-11-29. One run per scenario file, `run.sh --run`, wrapper SHA-256 `a1ff6d96…9775`. Nothing was repeated.
- Server: 16.16 in each of the four clusters (`SERVER` line). Node v24.22.3. Uncommitted, not part of the tested code: `apps/web/next-env.d.ts`, `package.json`.
- `run.sh` reported exit 0 for every file; 11 tests passed. **The exit code is not an R result.**
- No `NOT MEASURED` and no `NOT REACHED` line.

| Log | Database | SHA-256 |
|---|---|---|
| `logs/k1a.log` | `lsc_test_1795961393704_da5405` | `e1b9062fe698133daf33607bef104b502beb9f07ad5e47cb8ad42076dd95ce56` |
| `logs/k4.log` | `lsc_test_1795961403513_6c18fc` | `bfd9edc3729ae54a7aef9125d5a0c72be43b5ab9614d846270abbb6708e16d23` |
| `logs/k5.log` | `lsc_test_1795961418924_6c1b89` | `6ea1950cf1b1d199948c6fe6b0a1a310fd9df3d8cb2cb4e5fff28dead475a180` |
| `logs/k6.log` | `lsc_test_1795961431517_0effa9` | `5b69ab9ad76e050942b19da37d0497ca7ccc40c1ab142ca7a28749b939d7b64f` |

## 2. Results

| Scenario | R result | Row / step | Victim of `40P01` | Survivor, commit seen by query |
|---|---|---|---|---|
| K4a | `REPRODUCED` | 5a | T1 | T2: notes of order B became `TEST K4a` (absent before) |
| K4b1 | `REPRODUCED` | 5a | T1 | T2: a line of variant V on order C (0 → 1) |
| K4b2 | `REPRODUCED` | 5a | T1 | T2: the comment of the other livestream (0 → 1) |
| K4c | `REPRODUCED` | 5a | T2 | T1: the two comments of the batch (0 → 2) |
| K4d | `REPRODUCED` | 5a | T1 | T2: a payment of 43003 on order B (0 → 1) |
| K5a | `REPRODUCED` | 5a | T1 | T2: notes of order O became `TEST K5a` (absent before) |
| K5b | `REPRODUCED` | 5a | T1 | T2: one `APPROVE_ALL` decision on batch 2 (0 → 1) |
| K6b | **`NO R RESULT`** | 5c, decision 37 | T2 | T1 writes no row: its commit cannot be verified |
| K6c | `REPRODUCED` | 5a | T2 | T1: the reconciliation run of the file (0 → 2 rows) |
| K6d | `REPRODUCED` | 5a | T1 | T2: the run of file 2 (absent before) |
| K1a | `REPRODUCED`, attribution to A and B **`INFERRED`** | 4a | — | see §4 |

`REPRODUCED` means: in this forced interleaving, on this commit and server, the predicted failure occurred. It says nothing about frequency or other interleavings. No fix exists and no C was run.

## 3. K4–K6: why the cycle counts as the predicted one

In every scenario: P1 (`first` blocked by S) and P2 (`second` blocked by `first`) were seen in `pg_stat_activity` with the statement of the predicted side; exactly one transaction ended with `40P01`; the `detail` shows both waits with the PIDs seen at P1 and P2.

| Scenario | E1 (observed waiting, and in `detail`) | E2 (in `detail` only) | Level |
|---|---|---|---|
| K4a | T1 waits for T2, row of `orders` | T2 waits for the advisory lock held by T1 | advisory numbers equal the tenant's audit key |
| K4b1, K4b2 | T1 waits for T2, `product_variants` | T2 → advisory lock of T1 | same |
| K4d | T1 waits for T2, key share on `orders` | T2 → advisory lock of T1 | same |
| K5a | T1 waits for T2, key share on `orders` | T2 → advisory lock of T1 | same |
| K5b | T1 waits for T2, `order_export_batches` | T2 → advisory lock of T1 | same |
| K6d | T1 waits for T2, index tuple of `reconciliation_items` | T2 → advisory lock of T1 | same |
| K4c | T2 waits for T1, `product_variants` | T1 → `ShareLock` on T2's transaction | **PID and lock type only** |
| K6b | T2 waits for T1, `livestreams` | T1 → `ShareLock` on T2's transaction | **PID and lock type only** |
| K6c | T2 waits for T1, `orders` | T1 → `ShareLock` on T2's transaction | **PID and lock type only** |

Limits:
- For K4c, K6b and K6c both edges are `ShareLock on transaction`: **this evidence cannot tell the predicted cycle apart from another cycle of the same lock type between the same two transactions**, and no operation or row is claimed as verified for E2.
- No particular row (order B, batch B2, variant V) is claimed from `detail` or `where`.
- E2 was not observed while waiting.
- Statement texts are cut at 200 characters; where the cut falls before the locking clause, the statement is identified by its column list and by the `where` field of the error.
- That a query of another connection shows only committed data is PostgreSQL behaviour (`INFERRED`).

**K6b.** The cycle is recorded as matching at PID and lock-type level. The scenario hypothesis is neither confirmed nor refuted: T1 only takes row locks, so no query can show that it committed. Remedy named by the PRE-RUN: none adopted (`pg_xact_status` is research only, decision 37).

## 4. K1a

Synchronisation points: P1 (A, PID 8416, waiting on S, row `REQUESTING`), P2 (the `UPDATE` changed one row), K1a-P3 (all five conditions, one reading), P4 (S's `ROLLBACK` returned, A's call ended). All reached.

Q-POOL: part (a) — `track_activities` on, default source, no pending restart, no configuration-file or role/database entry, `lsc_app` cannot set it and is not a superuser, `PGOPTIONS` not set. Part (b) — one reading: the backend of P1 is present, `state = 'idle'`, `xact_start` NULL.

| Link | `status` | `waybill` | `cod_accepted` | `last_error_code` | `exception_code` |
|---|---|---|---|---|---|
| L1 | `REQUESTING` | NULL | NULL | NULL | NULL |
| L2 (X) | `FAILED_RETRYABLE` | NULL | NULL | `ABSENT_AFTER_UNKNOWN` | NULL |
| L3 (Y) | `SUCCEEDED` | `SIMGHTK4109669639` | `0` | NULL | NULL |

L2 differs from L1, so X is a result recorded in B's window; Y differs from X.

- **`VERIFIED (run)`:** the three readings and that the persisted result changed from X to Y.
- **`INFERRED`:** that B wrote X and A wrote Y (order of execution and code); that only A used pool T1 and opened nothing after its call; that `idle` implies `track_activities` was on (PostgreSQL source, read for the branch, not the minor version).
- Supporting observations, none contradicting: B returned `FAILED_RETRYABLE` after one lookup; A returned `SUCCEEDED` with the waybill of L3 after one create; simulator orders 0 after B and 1 at the end, with that waybill; 0 rows of S's waybill; audit events `submission_requested`, then `FAILED_RETRYABLE`, then `SUCCEEDED`.

## 5. Invariants

| Invariant | Scenarios | Record |
|---|---|---|
| I-AUDIT, with at least one event, before and after | all K4–K6, K1a | holds |
| I-STOCK | K4a, K4b1, K4b2, K4c, K6b, K6c | holds |
| At most one line per comment | K4c | holds (one line for each of the two comments) |
| At most one line per comment | K4a, K4b1, K4b2 | holds trivially: no comment of the batch was stored |
| At most one decision on B2 | K5b | holds |
| At most one line for C | K6b | holds |
| Rows of S never committed | K6c | holds |
| At most one row with the key of line Y | K6d | holds |
| One simulator order; at most one `SUCCEEDED` row | K1a | holds |

## 6. What this report does not claim

- Nothing about PostgreSQL versions other than 16.16, about CI or production, or about real carriers: K1a uses the simulator.
- Nothing about K6a (not designed) or K0.
- No business outcome is judged (open point h).
- The earlier series on `f0bbd21` (19.0) and both shake-downs are not part of these results.
