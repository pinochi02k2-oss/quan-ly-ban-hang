# Task Record — 11.B.10, the order `FOR SHARE` lock of the API submission (R-10 S1), gate package 2b

## Founder decision
- Plan approved on 2026-12-11 ("Duyệt theo đề xuất", Q1–Q4):
  - Q1: the order is locked before the carrier result row (Round 27 rank); ADR-016 R-10 amended.
  - Q2: the package covers ONE-18 and the "payment after REQUESTING" part of ONE-13.
  - Q3: stop and report if a write path does not lock the order first.
  - Q4: one PR.
- Q3 fired: the auto-verifying statement import locked the payment first and reached the order only at the end. The founder chose "lock the order first" ("theo đề xuất") for that path too.

## What changed
- **Code (3 small changes, no migration, no API change; `R13_SWITCHED_ON` stays `false`):**
  - `ExportRepository.lockOrderShared` (`SELECT 1 FROM orders WHERE id = $1 FOR SHARE`), exposed as `SubmissionGate.lockOrderShared`.
  - `SubmitApprovedItem.plan` calls it as soon as the approval facts name the order, before `forExportItem … FOR UPDATE`.
  - `ReconcileStatement` (the import): a line that may verify its payment locks the order (`FOR UPDATE`) before `setMatch` points the item at the payment.
- **Tests (`submission.test.ts`):**
  - ONE-18: a submission held after it took the order lock makes a refund, an order edit and a new payment on that order wait; on release all complete and the sent COD is the approved one. Mutation check: without the lock the test times out.
  - ONE-18, statement import: the auto-verifying import waits for a held order row and holds no lock on its payment row meanwhile.
  - ONE-13: a verified payment after a FAILED_RETRYABLE end refuses the retry `STALE_ITEM`, zero carrier calls.
- **Docs:** ADR-016 R-10 lock order amended; TEST_STRATEGY rows ONE-18 and ONE-13 are "Partly executed". The gate stays 50 ✅, 21 open of 71.

## Findings
- The R-10 S1 lock was not implemented at all in the API submission.
- The ADR hypothesis (carrier row first, order second) is the reverse of the File B start and the resolution; the amendment fixes the order.
- A statement line that matches a payment takes a share lock on the payment row through the foreign key of `setMatch`, which conflicts with the `FOR UPDATE` of the other payment writers. The first version of the fix (the order lock just before `applyPolicy`) was too late; the test showed it and the lock moved before `setMatch`.
- A pending payment makes the item stale, so a payment *verification* cannot be held inside the window by an approved, fresh order. The test uses a refund and a new payment.

## Limits stated
- Two statement imports that touch the same orders in a different line order can still wait on each other (not tested, not changed). The branch that creates a payment now also locks the order first (review M1); no test runs two imports at once.
- The import test uses a raw transaction holding the order row, not a real submission.
- The SUCCEEDED → exception branch of ONE-13 and the closing of a live FAILED_RETRYABLE row (O-08) are not covered.
- The reconciliation policy is activated for the test shop (auto-verify exact match); no other test in the file depends on it.

## Local CI
- First run before the review fixes: `npm run ci` exit 0 (db 283/283, API 813 passed with 6 skipped, web 6/6). Re-run after the review fixes: exit 0, same counts (db 283/283, API 813 passed with 6 skipped, web 6/6).

## Reviews
- Separate-context review (Sonnet): "Ready after fixes", no HIGH.
  - M1 (fixed): two imports each creating a payment for the same order could deadlock (the insert's key share, then FOR UPDATE). The creating branch now locks the order first.
  - M2 (fixed): the waiter count was database-wide and could be satisfied by other test files; it now follows the waiters of the holder transitively. Mutation check re-run: the test fails without the lock.
  - L1 (fixed): the hold is released in finally. L2 (fixed): the ADR no longer claims a proposal-only line does not wait. L3, L4 and the File B start against an API submission cycle (unreachable today) are stated in the ADR or here; no change.
