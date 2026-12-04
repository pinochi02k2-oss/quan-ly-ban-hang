# R report — K6b-2 main run on PostgreSQL 16.16, commit `cad5718`

**Status: internal, NOT ACCEPTED.** Classified by hand by the coding agent, who also wrote the tested code, against the approved `PRE-RUN.md`. It is not an independent review. Acceptance, citation in ADR-016, C tests and Phase 11 are not approved.

**K6b-2 is a variant of K6b (input `[D, C, E]`). It is not K6b**; K6b of the main run stays `NO R RESULT`.

## 1. Run

| Item | Value |
|---|---|
| Approval | `APPROVAL-RUN.md`: reply 2026-11-29 22:45:48 +07 |
| Approved files | `PRE-RUN.md` `9045599925eb690e14e5b3105fff884881f074686fe06798ba9c164f1aab1817`; `run.sh` `4c1880c28ccebe52d34ecc15634fe8612b08b4d08b04dc9766ab6a63e184d5ea` |
| Run | once, `run.sh --run`, 22:46:06 to 22:46:16; not repeated |
| Commit | `cad57187e62ec16a86b817cd7829225b125342cc`; uncommitted and not part of the tested code: `apps/web/next-env.d.ts`, `package.json` |
| Server | PostgreSQL 16.16 (`160016`), `logs/k6b2.log:54`; database `lsc_test_1795967166759_edd6ed` |
| Log | `logs/k6b2.log`, SHA-256 `0fb3bbcab3c16d85276ac75026c161bb01f0d0d12c5689765bf92264411fb3b9` |
| Technical | wrapper exit 0, 1 test passed; no `NOT MEASURED`, no `NOT REACHED`. **The exit code is not an R result** |

The ids are on `logs/k6b2.log:60`, the state before and after on lines 63 and 66, the full record on line 67.

## 2. Result

| Scenario | R result | Row of section 6 | Victim of `40P01` | Survivor, commit seen by query |
|---|---|---|---|---|
| K6b-2 | **`REPRODUCED`**, cycle matched at **PID and lock-type level only** | 5a | T2 | T1: row E (absent before, present after) |

`REPRODUCED` means: in this forced interleaving, on this commit and server, exactly one of the two transactions ended with `40P01`, the other committed, and the evidence matches the predicted cycle at the level above. It says nothing about frequency or other interleavings. No fix exists and no C was run.

## 3. Walk through section 6

| Row | Check | Observed | Applies |
|---|---|---|---|
| 1a | Points reached; procedure; server 16 | P1: T1 (PID 25976) blocked by S (19260). P2: T2 (23792) blocked by T1. S rolled back and both calls ended. Server 16.16. One run | no |
| 1b | E exists before S opens | the reading before succeeded and returned C and D only | no |
| 1c | T1 error other than `40P01` | T1 returned without error | no |
| 1d | E exists with another `parse_status` | `NO_INTENT` | no |
| 2a | A Q-COMMENTS reading failed | both succeeded, each with Q-CONN | no |
| 2b | E absent although T1 returned without error | E present | no |
| 2 | No deadlock | one `40P01` | no |
| 3, 4 | Cycle not determinable, or another | see section 4: matches | no |
| **5a** | Cycle confirmed and the survivor's marker verified | yes | **yes** |

## 4. The cycle

`detail` of T2's error, as logged (`//` stands for the line break):

```text
Process 23792 waits for ShareLock on transaction 851; blocked by process 25976. // Process 25976 waits for ShareLock on transaction 852; blocked by process 23792.
```

`where`: `while locking tuple (0,3) in relation "livestreams"`.

| Edge | Observed | Level |
|---|---|---|
| E1: T2 waits for T1 | at P2 and in `detail` | PID and lock type; `where` names `livestreams` |
| E2: T1 waits for T2 | in `detail` only | **PID and lock type only** |

- Both edges are `ShareLock on transaction`: **this evidence cannot tell the predicted cycle apart from another cycle of the same lock type between the same two transactions.** No operation or row is claimed as verified for E2.
- The statement texts are cut at 200 characters. At P1 and P2 the logged text shows neither the table nor the locking clause; the statements are identified by their column lists, plus `where` for E1.

## 5. Markers

Each reading was made once, on the admin pool, after Q-CONN on the same client (PID 28268, user `postgres`, the run's database, empty `application_name`; none of S, T1 or T2). SQL, parameters, connection, times and rows are in the log.

| Reading | Before | After |
|---|---|---|
| Q-COMMENTS: E | absent | present, `NO_INTENT`, no order line |
| Q-COMMENTS: C, D | `NEEDS_REVIEW`; `ORDERED` | unchanged |
| Order lines of C (T2's marker) | 0 | 0 |
| Q-REVIEW (T2's marker) | `OPEN` | `OPEN` |

**Q-XMIN (supporting):** E's `xmin` is `851`, the transaction number T2 waited for in `detail` (blocked by T1's PID). As expected by section 5.

**What T1 returned (supporting):** `["duplicate","duplicate","new"]`, `ordered` 0, `review` 0, `noIntent` 1: as expected.

**Levels.**

- **`VERIFIED (run)`:** the waits at P1 and P2; the `40P01` and its `detail`; E absent before and present after, from a connection that is none of the three.
- **`INFERRED`:** that a query of another connection shows only committed data (PostgreSQL); that E was inserted after T2 had aborted (order of the code and of the waits); that the cycle is the predicted one beyond PID and lock type.

## 6. Invariants and business state

| Invariant | Record |
|---|---|
| I-AUDIT, before and after | holds (14 events, same head hash) |
| I-STOCK | holds (sellable 19, reserved 1, unchanged) |
| At most one order line for C | holds (0) |

**All three hold trivially**, as stated in advance (section 7): T2 was rolled back, and T1 wrote only E, with no order, stock or audit write. They say nothing about correctness under concurrent writes.

Business state after: C still `NEEDS_REVIEW`, its review item `OPEN`, no line for C; T2's writes are absent.

## 7. Limits and deviations

- The result is about the input `[D, C, E]`, **not** about the input `[D, C]` of K6b.
- **O8 (form):** the tenant's audit key was read before S opened but is printed in the final line only. No advisory lock is part of this cycle.
- The times are those of the test process; several readings share a millisecond and the order of steps rests on `seq`.
- The wrapper's rejection paths were not exercised; it does not check the three referenced documents, which were checked by hand (`APPROVAL-RUN.md`).
- That the cycle's victim is T2 is an observation of this run only.

## 8. Other runs

| Run | Record |
|---|---|
| Shake-down on `cad5718` | approved ("Cho làm bước 2"); wrapper exit 0, 1 test passed, server 16.16; log SHA-256 `d90585e87f711f9835be24c4f3cb046ef1ecc699300b8b40d82928512fd80969`; **not evidence**; only the form of its log was checked (`../phase-11-k6b2-shakedown-cad5718/DECLARATION.md`) |

## 9. Not claimed

Nothing about other PostgreSQL versions, CI or production. No business outcome is judged. No fix, no C.
