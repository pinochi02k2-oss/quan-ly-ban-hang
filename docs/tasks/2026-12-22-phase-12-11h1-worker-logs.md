# Task Record: Phase 12 — 11.H.1, worker logs, masked errors, one connection per job

Date: 2026-12-22. Branch: `phase-12/11h1-worker-logs`, with `origin/main` (`1572685`) merged in. Plan: [STEP_11H1_PLAN.md](../phase-12/STEP_11H1_PLAN.md), D-1 to D-8 approved on 2026-12-22 ("Approve all"). FQ-1 (five connection codes in the log): "Đồng ý" from the founder on the same day, relayed by the coordinating session; recorded in ADR-022 WO-1 and §7. Governing text: ADR-022 WO-1, WO-3 point 1. The R-13 switch stays off, and nothing is deployed.

## What was built
- **One log line per job attempt** with a fixed list of fields, for BullMQ and inline mode; also `relay.error` and `worker.error`.
- **Errors:** masked in `outbox_events.last_error`; class and code only in Redis. The whole job processor is covered, completing the row included.
- **Connection codes:** `ECONNREFUSED`, `ECONNRESET`, `ETIMEDOUT`, `ENOTFOUND` and `EPIPE` are shown; any other is `UNCLASSIFIED`.
- **F-9, first part:** a job that BullMQ has given up is marked dead, whatever its attempt count.
- **One connection per job:** handlers no longer get a transaction; each use case opens its own, as it already did.
- **Three problems found while planning:** a database error in the failure listener no longer ends the process; BullMQ's own errors are no longer printed raw; a failed publish now leaves a line.
- **Lookup command:** prints the shop's id, and class and code of an error. Its start refusals keep fixed sentences.
- `maskPii` moved to `shared/domain`; `buildHandlers` moved to `worker-handlers.ts` (own commit, no change). No migration, route or OpenAPI change.

## Differences from the plan
- The relay turn is a function in `outbox-relay.ts`, not a module of its own: importing that file starts nothing.
- The lookup command reads its configuration before it connects, so a wrong configuration is reported first.

## Tests actually executed (in this worktree: no PostgreSQL, no Redis)
- No-database suite: 20 files, 261 tests passed.
- `tsc` (app and tests), `eslint`, the architecture check, `openapi:check` (no difference) and the documentation tests: passed.
- **Except for the connection codes (seen failing first), the new unit tests were written after the code, not before.** This departs from plan §6. To show that they detect the faults, four were put back one at a time: no masking, a line that copies the whole job, a raw relay error, a raw error in the lookup command. Each made exactly one test fail.

## Database and Redis tests
Run or read, and reported, by the coordinating session on 2026-12-22.
- **CI run #594 at `6557499`** (job "verify", real Redis and PostgreSQL): 1015 of 1018 API tests passed, 3 failed, none skipped. The other jobs did not start, because they need "verify".
  - **WRK-04** failed as intended (next section).
  - **WRK-28** failed because of the test: a query without a shop filter also found shop B's shipment, and nothing in the flow produces `order.created`. The coordinating session corrected both lines (`0835612`).
  - **`rbac.test.ts:54`** failed for a reason outside this step: it reads two audit rows without an order. It is fixed in another pull request.
  - Passed: QUE-01 to 05, WRK-01, 02, 03, 09, 29 and 30.
- **Main checkout, disposable PostgreSQL 16.16:** WRK-28 with its two corrections, `outbox.test.ts` and `followup.test.ts` passed.

- **CI run #596 at `99fe97e`, with the fix:** all five jobs passed. Job "verify": API 105 files, 1030 of 1030 tests, none skipped; db 286 of 286; the third report (10 files) 33 of 33. "e2e", "images", "load" and "mutation" passed too. This is also the full API suite; it was not repeated locally.

After that run, only documentation changed.

## Proof of the stalled-job fix (D-7)
Two pushes. The first had everything except the new condition in the failure listener.
- **Before the fix (CI #594):** WRK-04 timed out waiting for the row to become `dead`. Both worker crashes and the first stall line had already passed, so the row stayed `processing`: this is F-9.
- **After it (`775d49d`, CI #596 at `99fe97e`):** WRK-04 passed.

## Review
Sonnet, read-only, separate context. It traced the database and Redis tests against the code, the migrations and BullMQ 6.7.6.
- **HIGH, fixed:** nestjs-pino keeps the first logger of a process, so the log lines of WRK-04, 28, 29 and 30 would have stayed empty. WRK-04 would then have failed for the wrong reason. A small test showed the problem before the correction and passed after it.
- **LOW, fixed:** in inline mode a failure on a row that was already done was logged as `job.retry`; it is `job.dead` now.
- No other fault found in the code, and the pending F-9 condition was judged correct.

**Second review** (Sonnet, read-only, separate context), of everything after the first: the F-9 condition, the connection codes, `JobFailure`, the corrections, the WRK-28 lines and the merge of main. Nothing HIGH or MEDIUM. It followed every way BullMQ 6.7.6 reports a failed job and found none where a row is marked dead while the job would still run.
- **LOW, fixed:** an error with a property that throws when read could have put its own raw text into Redis. A test failed before the correction and passes after it. The coordinating session read this last correction and all code changes since `6557499`, and had no finding.
- **LOW, not changed:** a row can still stay `processing` when the process or the database stops just as the job is given up. That is the second part of F-9 (11.H.2).

## Follow-ups, not changed
- `queue-replay.ts` still prints a raw error, and the queues it opens (`dead-letters.ts`) have no `error` listener; the command is replaced later in 11.H.
- An error while the worker starts is still printed raw by Node (`void main()`).
- `Db` reports a dropped idle connection with the driver's message, in the worker too.
- Failed jobs already in a Redis keep their raw text.
