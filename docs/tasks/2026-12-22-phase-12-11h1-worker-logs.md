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

**Not run yet:** WRK-02, WRK-09 (inline half), WRK-28 and the full API suite (database); WRK-01, 03, 04, 09, 29, 30 and QUE-01 to 05 (Redis, CI only).

## Proof of the stalled-job fix (D-7)
Two pushes. The first has everything except the new condition in the listener, so WRK-04 should fail on CI. The second adds the condition. Results: not known yet.

## Review
Sonnet, read-only, separate context. It traced the database and Redis tests against the code, the migrations and BullMQ 6.7.6.
- **HIGH, fixed:** nestjs-pino keeps the first logger of a process, so the log lines of WRK-04, 28, 29 and 30 would have stayed empty. WRK-04 would then have failed for the wrong reason. A small test showed the problem before the correction and passed after it.
- **LOW, fixed:** in inline mode a failure on a row that was already done was logged as `job.retry`; it is `job.dead` now.
- No other fault found in the code, and the pending F-9 condition was judged correct. The corrections were not reviewed again.

## Follow-ups, not changed
- `queue-replay.ts` still prints a raw error, and the queues it opens (`dead-letters.ts`) have no `error` listener; the command is replaced later in 11.H.
- An error while the worker starts is still printed raw by Node (`void main()`).
- `Db` reports a dropped idle connection with the driver's message, in the worker too.
- Failed jobs already in a Redis keep their raw text.
