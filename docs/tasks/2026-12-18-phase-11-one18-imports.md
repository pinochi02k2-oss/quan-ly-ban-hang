# Task Record — ONE-18: statement imports against a real submission and against each other

## Plan
Founder (2026-12-18, "làm tiếp những việc theo thứ tự em đề ra"): after ONE-13, the open parts of ONE-18 that can be tested locally.

## What changed
- Two tests in `submission.test.ts`: (1) an auto-verifying statement import against a real held submission; (2) two imports naming the same two orders in opposite line order, five rounds, with the same transfers and with different transfers.
- **Bug found by test (2) and fixed:** `ImportBankStatement` inserted the statement items (unique `line_key`) and locked the orders in file order, so two imports of statements in opposite order deadlocked (PostgreSQL `40P01`, reported as a 500 to one of the shop's finance users; nothing was half-written, the transaction rolled back). Now: items are inserted in line-key order, then every order named by a line's reference is locked FOR UPDATE in id order, before any payment row is touched; matching keeps the file order. `apps/api/src/modules/payments/application/reconciliation.ts`.
- TEST_STRATEGY ONE-18 row.
- ADR-016 §3.2 still lists "two statement imports that touch the same orders in a different line order" under **Not covered**. It is an accepted ADR, so the line was **not** edited; the founder may approve updating it.

## Local CI
- `npx vitest run test/submission.test.ts -t ONE-18`: 4 passed, twice. Against the old import code: the two-import test fails in both variants (500, deadlock), twice.
- Full `npm run ci` exit 0 (db 283, API 876 passed with 6 skipped, web 29).

## Reviews
Sonnet: "Ready after fixes", no HIGH. Checked: the lock order holds for reference lines; a payment key (provider_ref = line_key) never contends because only the item's winner inserts it; a submission locks one order, so no cycle with the multi-order pre-lock; output order, duplicate counting and which line claims a payment are unchanged.
- MEDIUM, **left as a follow-up** (it predates this change): a line matched by amount and time takes its payment's foreign-key key share in `setMatch` before `refresh` locks the order at the end, so a writer holding that order and then asking for the payment FOR UPDATE could deadlock with the import. Locking that order at match time is not a fix: it would take an order lock outside the id order of the pre-lock and reopen the deadlock between imports. A proper fix needs the candidate orders of amount-and-time lines resolved before the pre-lock (a read), then locked with the others.
- Cost, accepted: an import now waits on a submission's order lock for every order named by a reference, even when the policy does not auto-match; before, only the auto-verify path waited. The wait is as short as the submission's first transaction.
- LOW, left: `ordersByRef` runs twice for each reference line; CANCELLED orders are locked although nothing is written to them.

## Limits
- A line matched by amount and time (no order reference) is not pre-locked: it takes its payment's key share before `refresh` locks the order at the end. Not shown to deadlock; not tested.
- Five rounds are not a proof of the absence of a deadlock; the lock order is the argument, the test is the evidence.
- GitHub CI not yet run.
