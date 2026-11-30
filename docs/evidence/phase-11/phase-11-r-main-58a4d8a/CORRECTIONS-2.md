# Corrections 2 — main R run, PostgreSQL 16.16, commit `58a4d8a`, K4–K6

**Status: DRAFT, internal, not approved.** Written 2026-11-30 by the coding agent, who also wrote the tested code, ran it and classified it. It is not an independent review.

- It adds to `REPORT.md` (SHA-256 `f0d022073a1a4fd104364110e38acf1aab806ce9b15c21ee0fa98622d4ea5e32`) and `CORRECTIONS.md` (SHA-256 `b38e81969f44eaad16ab14e3ab6bdad38ca2a3ee3c520c4dda684a8630fe7df9`). Neither is edited, nor are `PRE-RUN.md`, `APPROVAL.md`, `run.sh` or the logs.
- It concerns the nine K4–K6 scenarios reported `REPRODUCED`: K4a, K4b1, K4b2, K4c, K4d, K5a, K5b, K6c, K6d. It changes **no R result** and accepts nothing. K6b and K1a are not touched.
- No scenario, test or database query was run to write it.

## D1. The marker readings: query and time taken from the code

The logs of K4–K6 hold no SQL text, parameters, connection or time for the marker readings. That the readings were made on the admin pool before S opened and after both transactions had ended is **read from the code at `58a4d8a`**.

**Founder decision (2026-11-30, in the conversation).** Asked whether, for the K4–K6 markers, a query and reading time inferred from the tested code are enough, the founder answered **"Coi là đủ"** (they are enough). The rows of the classification are therefore not reopened. The decision concerns K4–K6 only; it does not change the earlier decision on K1a, which rested on the words of PRE-RUN section 5.1.2.

## D2. Three records per transaction (PRE-RUN section 9.3; completes `REPORT.md` section 2)

| Scenario | Transaction | What the call returned | What the query shows (before → after) | Conclusion |
|---|---|---|---|---|
| K4a | T1 | error `40P01` | comments of the batch: `0` → `0` | not committed: `40P01` and the deadlock evidence; the absent marker is an observation |
| K4a | T2 | returned without error | note of order B: `null` → `"TEST K4a"` | committed: the marker is present |
| K4b1 | T1 | error `40P01` | comments of the batch: `0` → `0` | not committed: `40P01` and the deadlock evidence; the absent marker is an observation |
| K4b1 | T2 | returned without error | lines of variant V on order C: `0` → `1` | committed: the marker is present |
| K4b2 | T1 | error `40P01` | comments of T1's batch: `0` → `0` | not committed: `40P01` and the deadlock evidence; the absent marker is an observation |
| K4b2 | T2 | returned without error | comment of the other livestream: `0` → `1` | committed: the marker is present |
| K4c | T1 | returned without error | comments of the batch: `0` → `2` | committed: the marker is present |
| K4c | T2 | error `40P01` | lines of V on B without a comment: `0` → `0` | not committed: `40P01` and the deadlock evidence; the absent marker is an observation |
| K4d | T1 | error `40P01` | rows of the import run of the file: `0` → `0` | not committed: `40P01` and the deadlock evidence; the absent marker is an observation |
| K4d | T2 | returned without error | payment of 43003 on B: `0` → `1` | committed: the marker is present |
| K5a | T1 | error `40P01` | version numbers of the batch (no new version): `[1]` → `[1]` | not committed: `40P01` and the deadlock evidence; the absent marker is an observation |
| K5a | T2 | returned without error | note of order O: `null` → `"TEST K5a"` | committed: the marker is present |
| K5b | T1 | error `40P01` | version numbers of both batches (no new version): `[1, 1]` → `[1, 1]` | not committed: `40P01` and the deadlock evidence; the absent marker is an observation |
| K5b | T2 | returned without error | decisions on the version of batch 2: `[]` → `["APPROVE_ALL"]` | committed: the marker is present |
| K6c | T1 | returned without error | rows of the import run of the file: `0` → `2` | committed: the marker is present |
| K6c | T2 | error `40P01` | consolidation runs of the livestream: `0` → `0` | not committed: `40P01` and the deadlock evidence; the absent marker is an observation |
| K6d | T1 | error `40P01` | run of file 1 present: `0` → `0` | not committed: `40P01` and the deadlock evidence; the absent marker is an observation |
| K6d | T2 | returned without error | run of file 2 present: `0` → `1` | committed: the marker is present |

In all nine scenarios the victim's marker is absent after, and the survivor's marker is absent before and present after. That a query of another connection shows only committed data is PostgreSQL behaviour (`INFERRED`).

## D3. Invariants the schema already guarantees (qualifies `REPORT.md` section 5)

| Invariant | Scenarios | Why it cannot be violated |
|---|---|---|
| At most one order line per comment | K4a, K4b1, K4b2, K4c | unique index `order_items_source_comment_uq` (migration `0014`) |
| At most one decision on B2 | K5b | `UNIQUE (tenant_id, export_version_id)` of `approval_decisions` (migration `0024`) |
| At most one row with the key of line Y | K6d | unique index `reconciliation_items_line_uq` (migration `0018`) |
| Rows of S never committed | K6c | by construction: the test always rolls S back (already in `CORRECTIONS.md` C6) |

These records say nothing about concurrent safety. **Of the invariants of the nine scenarios only I-AUDIT and I-STOCK test something the schema or the set-up does not already fix**; K4d and K5a have I-AUDIT only, and K6d has I-AUDIT besides the row above.

## D4. Level of "S rolled back" (K46-P3; qualifies `REPORT.md` section 3)

No log holds a line or mark for S's `ROLLBACK`.

| Matter | Level |
|---|---|
| Both calls ended | read from the log (the two outcomes) |
| S released its lock | **`INFERRED`**: at P1 `first` was blocked by S's PID, and both calls later ended |
| That it did so by `ROLLBACK` | **from the code** (`runCycle`, `rollbackAndClose()`) |

What S held in each scenario is in PRE-RUN section 5.

## D5. Deviations of form, O6 and O8

O6 (ids of the set-up) and O8 (the tenant's audit key numbers) are to be recorded before S opens. They were collected then but printed only in the one final line of each scenario. This adds to the O3 deviation of `CORRECTIONS.md` C3.

## Unchanged

- K4c and K6c: the cycle matches at **PID and lock-type level only**.
- E2 is seen in `detail` only; the limits of statement identification of `CORRECTIONS.md` C5 stand.
- Results are about one forced interleaving each, on this commit and server.
- Nothing is accepted. Citation in ADR-016, C tests, Phase 11 and push are not approved.
