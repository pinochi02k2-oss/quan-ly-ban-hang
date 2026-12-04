# R report — K1a main run on PostgreSQL 16.16, commit `e0b168c`

**Status: internal, NOT ACCEPTED.** Classified by hand by the coding agent, who also wrote the tested code, against the approved `PRE-RUN.md`. It is not an independent review. Acceptance, citation in ADR-016, C tests and Phase 11 are not approved.

## 1. Run

| Item | Value |
|---|---|
| Approval | `APPROVAL.md`: reply 2026-11-29 21:50:37 +07; recorded 21:50:47 |
| Approved files | `PRE-RUN.md` `be1a7c889db869e588456af14c93fe8c49064365734158eac61c7e57ded4b7af`; `run.sh` `8cf52c27675100a8ac3fe39b9f35c66b2e715189868f18dc56284fb9d26782d6` |
| Run | once, `run.sh --run`, 21:50:53 to 21:51:02; not repeated |
| Commit | `e0b168cb8d43be674cb87f30d144b2e3f8e94e1f`; uncommitted and not part of the tested code: `apps/web/next-env.d.ts`, `package.json` |
| Server | PostgreSQL 16.16 (`160016`), `logs/k1a.log:54`; database `lsc_test_1795963854016_ef00b2` |
| Log | `logs/k1a.log`, SHA-256 `24ade8dc5b5a79acc3f657e5e49e9063ba6a7f5a743ad9ef9ad88512e3733581` |
| Technical | wrapper exit 0, 1 test passed; no `NOT MEASURED`, no `NOT REACHED`. **The exit code is not an R result** |

The full record of the scenario is `logs/k1a.log:64`.

## 2. Result

| Scenario | R result | Step of base 5.1.2 |
|---|---|---|
| K1a | **`REPRODUCED`**, attribution to A and B **`INFERRED`** | 4a |

`REPRODUCED` means: in this forced interleaving, on this commit and server, with the simulated carrier, the persisted result of one row was changed from X to Y after a worker whose lease had expired finished. It says nothing about frequency or other interleavings. No fix exists and no C was run.

## 3. Step 1: is the run valid? Yes

| Requirement | Observed |
|---|---|
| `server_version` is 16 | 16.16 |
| P1 | A (PID 19908) waiting on a lock, blocked by S (PID 7520); one row, `REQUESTING` |
| P2 | the lease `UPDATE` changed one row |
| K1a-P3 | same PID, same `xact_start`, same `query_start`, `wait_event_type = 'Lock'`, still blocked by 7520 |
| P4 | `S ROLLBACK returned` (seq 16) and `A ended` (seq 17) |
| Q-POOL once, after P4 | seq 18, one reading |
| Harness or environment failure | none seen |

## 4. Step 2: is any required observation missing? No

**The links.** Each records `link`, the SQL sent, its parameters (equal to the tenant and export item of `ids`), the connection and `sentAt`/`returnedAt`. All three used one admin connection: PID 12508, user `postgres`, the run's database, empty `application_name`; it is neither A's (19908) nor S's (7520). Q-CONN succeeded each time.

**Timing, by `seq`.**

| Link | Marks | Met |
|---|---|---|
| L1 | `P1 observed` 5, `P2 update returned` 6, `L1 returned` 8, then `B started` 9; no rollback before | yes |
| L2 | `B ended` 10, `L2 sent` 11, `L2 returned` 12, `K1a-P3 sent` 13 and `returned` 14, then `S ROLLBACK issued` 15 | yes |
| L3 | `S ROLLBACK returned` 16 and `A ended` 17, then `Q-POOL sent` 18, `returned` 19, then `L3 sent` 20 | yes |

**`track_activities`, part (a).** Q-TA1 `on`, source `default`, no pending restart; Q-TA2 and Q-TA3 returned no entry; Q-TA4 `can_set` false, `is_superuser` false; `PGOPTIONS` not set.

**Q-POOL, part (b).** One backend of A's pool, the one seen at P1 (19908): `state = 'idle'`, `xact_start` NULL.

## 5. Steps 3 and 4: the readings

| Link | `status` | `waybill` | `cod_accepted` | `last_error_code` | `exception_code` |
|---|---|---|---|---|---|
| L1 | `REQUESTING` | NULL | NULL | NULL | NULL |
| L2 (X) | `FAILED_RETRYABLE` | NULL | NULL | `ABSENT_AFTER_UNKNOWN` | NULL |
| L3 (Y) | `SUCCEEDED` | `SIMGHTK3495876885` | `0` | NULL | NULL |

- L2 differs from L1 (`status`, `last_error_code`): X is a result recorded in B's window. Step 3 does not apply.
- Y differs from X (`status`, `waybill`, `cod_accepted`, `last_error_code`): step 4a.

**Levels.**

- **`VERIFIED (run)`:** the three readings, and that the persisted result changed from X to Y.
- **`INFERRED`:** that B wrote X and A wrote Y (order of execution and code); that only A used its pool in the interval and opened nothing after its call; that `idle` implies `track_activities` was on (PostgreSQL source, branch, not the minor version); that a query of another connection shows only committed data.

**Supporting observations; none contradicts L1–L3.** B returned `FAILED_RETRYABLE` / `ABSENT_AFTER_UNKNOWN` after one lookup and no create. A returned `SUCCEEDED` with the waybill of L3 after one create. Simulator orders: 0 before S, 0 after B, 1 at the end with that waybill. Audit events: `shipping.submission_requested` (seq 36), then `submission_result` `FAILED_RETRYABLE` (37), then `SUCCEEDED` (38).

**Supplementary (decision 50).** A's carrier transaction: one simulator order whose waybill is not the one S inserted. S's rollback: 0 rows with S's waybill. Both were read.

## 6. Invariants

| Invariant | Record |
|---|---|
| One simulator order for the code | holds (1) |
| At most one `SUCCEEDED` row for the item | holds (1) |
| I-AUDIT, before and after | holds (35 events, then 38) |

## 7. Limits and deviations

- The marks are what the test process saw, not server commit times. Several share a millisecond; their order rests on `seq`.
- **O6 (form):** the set-up ids were collected before S opened but are printed in the final scenario line, not on a line written before S opened. The business state before and after is on its own lines (O3).
- The wrapper's rejection paths were not exercised.
- The shake-down on `e0b168c` is not part of this result.

## 8. Relation to the main run, and what is not claimed

- The main run's K1a (`58a4d8a`) stays `NO R RESULT` (`../phase-11-r-main-58a4d8a/CORRECTIONS.md`). This result belongs to `e0b168c`, which differs from `58a4d8a` in `k1a.repro.ts` only. Neither record replaces the other.
- Nothing about other PostgreSQL versions, CI, production or real carriers.
- No business outcome is judged (open point h).
- K4–K6 were not run again.
