# Corrections to REPORT.md — K6b-2 main run, PostgreSQL 16.16, commit `cad5718`

**Status: DRAFT, internal, not approved.** Written 2026-11-30 by the coding agent, who also wrote the tested code, ran it and classified it. It is not an independent review.

- It adds to `REPORT.md` (SHA-256 `221f8ad2988112f7534b44c26bdd8b078dde3e20ec1a7f7ebeca5847eff8f7c5`). `REPORT.md`, `PRE-RUN.md`, the approved documents, the approval records, `run.sh` and the logs are not edited.
- It changes **no R result**: K6b-2 stays `REPRODUCED` at **PID and lock-type level only** (row 5a). It accepts no evidence and changes no criterion.
- No scenario, test or database query was run to write it. Sources: `logs/k6b2.log` (SHA-256 `0fb3bbcab3c16d85276ac75026c161bb01f0d0d12c5689765bf92264411fb3b9`), the code at `cad5718` and `PRE-RUN-DRAFT.md`.

## C1. Level of "S rolled back" (K46-P3; qualifies `REPORT.md` section 3, row 1a)

`REPORT.md` writes "S rolled back and both calls ended" as if both had been observed.

| Matter | Level |
|---|---|
| Both calls ended | read from the log (the two outcomes; marks `T2 ended`, `T1 ended`, `both ended`) |
| S released its lock on D | **`INFERRED`**: at P1 T1 was blocked by S's PID, and T1 later ran to its end |
| That S released it by `ROLLBACK` | **from the code**: `runCycle` calls `rollbackAndClose()` (`support/concurrency.ts` line 412) |

The log holds no line or mark for S's `ROLLBACK`, and P1 and P2 have no time mark.

## C2. How the interleaving was forced (adds to `REPORT.md` section 2)

- Before either call, the controller session S locked **comment D** with `SELECT … FOR UPDATE` (`k6b2.repro.ts` line 139).
- T1 `ImportComments` [D, C, E] was started first and parked behind S on D, holding the livestream. T2 `ResolveReviewItem` C was then started; it held comment C and parked behind T1 on the livestream.
- S then released D, T1 went on to C, and the cycle closed.

The interleaving is **forced** by this lock. It says nothing about how often it arises in operation. Which locks T1 and T2 held beyond what the waits show is read from the code.

## C3. The three `[NOT RUN]` items of the approved draft (adds to `REPORT.md` section 7)

| Item of the draft | After the main run |
|---|---|
| T2 is again the victim (section 9) | observed, in this run |
| E's `xmin` equals the transaction number in `detail` (section 5) | observed: `851` |
| **No statement for E waits on anything (section 4)** | **not established.** Only that T1 ended without error is observed; nothing measured whether a statement for E waited |

The approved files are not edited; their labels describe the time of writing.

## Unchanged from `REPORT.md`

- The result is about the input `[D, C, E]`, not about `[D, C]`. K6b of the main run stays `NO R RESULT`.
- The cycle cannot be told apart from another cycle of the same lock type between the same two transactions.
- The three invariants hold trivially.
- The O8 deviation of form it records.
- Nothing is accepted. Citation in ADR-016, C tests, Phase 11 and push are not approved.
