# Task Record: a waybill that comes after its round has ended

Date: 2026-12-24 (begun on 2026-12-23). Branch: `fix/late-carrier-answer`, on top of PR #151. No migration, no route change, no OpenAPI difference. Nothing is deployed, and the R-13 switch stays off.

## The problem
The queue can deliver one `carrier.submit_item` event twice at once: after a replay, after a change of the queue, or when BullMQ takes a running job for lost. There is never a second carrier order, because the second delivery sees that the first one is at the carrier and sends nothing (`IN_PROGRESS`).

But both count tries on the same item, and the limit is five. If the carrier needs longer than about 14 seconds, the second delivery reaches its fifth try while the first still waits. Then:
- it closed the item as `IN_PROGRESS`, and with the last item the round as `PARTIALLY_SUBMITTED`;
- the first delivery stored the waybill, but found the round ended and changed nothing.

The version stayed `PARTIALLY_SUBMITTED` although every order had a waybill, and "Retry failed" answered `NOTHING_TO_DISPATCH`. In a round that was still open, the status came out right, but the item stayed `IN_PROGRESS` and the count of the round was one short.

The 11.H session found the first part by reading (plan of 11.H.4, §6). The second part came up while the tests were written.

## What changed
- `shipping/application/dispatch.ts`: the last step of a delivery locks the round first.
  - **The round has ended:** the version becomes `SUBMITTED` once every approved item has a waybill. This is the rule that the scheduled lookup already follows (ADR-016 OD-5). It is audited as `shipping.version_completed` with `by: LATE_ANSWER`. The counts of the ended round stay as they were.
  - **The round is open:** the real answer replaces `IN_PROGRESS` in the item, so the counts are right.
  - **A repeat of an event whose item is closed** locks the round and checks the version in the same way. This covers a worker that dies right after it has stored the waybill.
- `shipping/infrastructure/pg-dispatch.repository.ts`: `markDone` may replace the outcome `IN_PROGRESS`.

ADR-016 needs no change: OD-5 and ONE-68 already say that a later result updates the version.

## Files changed
- Code: the two files above.
- Tests: `apps/api/test/dispatch.test.ts` (SHP-05, 9 tests).
- Docs: `INTEGRATION_SPECIFICATION.md`, `ORDER_APPROVAL_WORKFLOW.md`, `EVENT_CATALOG.md`, `TEST_STRATEGY.md`, `PROJECT_STATUS.md`, `HANDOFF.md`, this record.

## Tests actually executed (main checkout, disposable PostgreSQL 16.16)
- **Against the old code:** three of the first five tests failed (the late waybill, the worker that dies, the end of a second round before the answer). The other two passed; they guard against doing too much. The other four tests were written with the fix.
- **With the fix:** `dispatch.test.ts` 14 of 14.
- **Deliberate faults:** five, one at a time, each found by the SHP-05 tests: the late answer never completes the version (6 failed), a repeat does not check (2), a repeat checks without locking the round (1), the round is read without its lock (2), the item keeps `IN_PROGRESS` (1). The code was restored and compared byte for byte.
- **Full API suite:** 578 + 541 = 1,119 passed, 16 skipped (they need Redis), 0 failed.
- `npm run lint`, `typecheck`, `arch` and `openapi:check`: passed.

## Review
One review by a second agent (Sonnet, read-only) of the first version: "Ready", no defect that needs a change, three small findings. Worked in:
- a repeat could miss the end of the round if it came in the very moment in which that end was being stored; it now locks the round;
- two tests that force this overlap, and one with two late waybills at once;
- the comment and the specification say "a settled answer", because a failure that may be sent again is left to "Retry failed".

The changes after the review were not reviewed again; the forced tests and the deliberate faults cover them.

## Limits
- Forced in tests, not seen in real use. With a real queue and Redis it was not run; WRK-13 of 11.H.4 covers a doubled event there, for the ordinary case.
- If the event is doubled and the worker also dies while the round is still open, the item keeps `IN_PROGRESS` and the count of that round is one short. The status of the version is right.

## Follow-ups
1. The scheduled lookup has a similar, smaller gap: it stores the waybill in one transaction and completes the version in the next one. If the process dies in between, the version stays `PARTIALLY_SUBMITTED`.
2. `idempotency.interceptor.ts` frees the key when the finished answer cannot be stored. A repeat then runs the operation a second time. Its own small fix.
