# Task Record: the check of export versions no longer deadlocks

Date: 2026-12-22. Branch: `fix/stale-version-deadlock`, on top of `fix/statement-import-speed` at `86855c8` (PR #140). Fixes findings DL-1 and DL-2 of ADR-016 §6. No migration, no route change, no OpenAPI difference. Nothing is deployed, and the R-13 switch stays off.

## The problem
After a change of an order, a payment or a policy, the worker compares the current export versions with the live data and replaces a version that no longer matches. This check and another action could wait for each other. PostgreSQL then ends one of the two with an error: a person gets a 500, or the worker tries the event again later.

The cause is the shop's audit lock. The first audit entry of a transaction takes it, and it is held until the transaction ends.
- **DL-1:** the check wrote an audit entry and then waited for an order. An edit, a payment or a statement import held that order and waited for the audit lock.
- **DL-2:** the check handled all batches in one transaction. It held the audit lock from the first batch and waited for the second. A decision held that second batch and waited for the audit lock.

ADR-016 found both by reading the code. On 2026-12-22 the test ONE-18 ran into DL-1 twice in full test runs.

## What changed
- **The orders are locked first,** by ascending id and before any audit entry, and the new version is read from them. This holds for all three ways to make a version: the check, a regeneration by staff, and the first version after a consolidation.
- **Each batch has its own transaction** in the check.
- The content of a version, the audit entries, the events and the answers stay the same.

## Decision
These are options A and C of ADR-016 §6 together; the ADR notes that neither is enough alone. The coordinating session decided it under the founder's delegation of technical decisions.
- **Not chosen:** write all audit entries at the end of a transaction (option B). It would remove this kind of deadlock everywhere, but it changes the audit mechanism. That needs an ADR and the founder's acceptance (follow-up 1).
- The text of ADR-016 is not changed here. Its §6 still describes both findings as open (follow-up 2).

## Different on purpose
1. **A check of several batches is no longer all or nothing.** If it fails at the second batch, the first one stays done and the next attempt does the rest (EXP-17).
2. **Edits and payments wait a little longer.** All orders of the livestream are now locked until the new version is stored. Before, they were locked one after the other while it was being written. Measured with 2,000 orders on the local machine: about 1 s for every order; before, 0.7 s for the first order of the list, 0.35 s for the middle one and 0.01 s for the last.

## Which locks are still taken in both orders
A temporary recorder wrote down every SQL statement of a full test run, and a script worked out which locks each transaction takes, and in which order. Two kinds of locks that are taken in both orders are a possible deadlock, not a proven one.

| | Before | After |
|---|---|---|
| Transactions recorded | 13,713 | 14,077 |
| Pairs taken in both orders | 65 | 58 |
| Pairs of the version check with the audit lock | 5 | 0 |

The other 58 are not part of this change. Half of them have two causes:
- **16 with the audit lock.** Most come from comment processing, which writes an audit entry for each comment and then goes on to the next order (ADR-016 §6, CONS-1).
- **13 with the acting person's own row.** See the first limit.

The recorder reads SQL by patterns and sees only what the tests run. It is in no commit.

## Files changed
- Code: `exports/application/versions.ts` and `snapshot-builder.ts`, `orders/application/ports.ts`, `orders/infrastructure/pg-order.repository.ts`.
- Tests: the new `stale-version-locks.test.ts` (EXP-15…EXP-18), `export-snapshot.test.ts` (one more comparison in EXP-13), `support/flows.ts` (`approvedScenario` split in two; it does the same as before).
- Docs: `EXCEL_EXPORT_SPECIFICATION.md` §6, `TEST_STRATEGY.md`, `PROJECT_STATUS.md`, the Limits of [the statement import's record](2026-12-22-statement-import-speed.md), this record.

## Tests actually executed (main checkout, disposable PostgreSQL 16.16)
- **Full API suite,** final code: 1037 passed, 6 skipped (they need Redis), 0 failed.
- **On the code before the change:** all 9 cases of `stale-version-locks.test.ts` failed, each for the reason it names: the audit lock held while waiting, the orders locked in the order of the list, and in EXP-18 a 500 or `40P01 deadlock detected`.
- **Faults put in on purpose:** 14, one at a time, for example all batches in one transaction, or the orders read as they were before the wait. The tests noticed 13. The one they missed was a lock without any order: PostgreSQL happened to go through the index on the id, which gives the right order by chance. EXP-16 now rules that out, and all 14 are noticed.
- No-database suite: 256 passed. Load tests LOAD-01 to LOAD-04: 4 passed.
- Lint, type checks, architecture rules and the OpenAPI check: clean.

## Review
One independent agent reviewed the finished code (Sonnet, read only): "Ready with small fixes", no blocker. It traced both cycles as removed. What came of its findings:
- Two comments and the export specification promised more than the lock gives. Corrected.
- No test covered an order that is cancelled while the check waits for it. Added to EXP-15.
- Two tests could run into the time limit on a slow machine. The limit of this file is now 60 seconds.
- Two actions of the same person can still deadlock. See the first limit.

## Limits
- **One person, two actions at the same moment.** The step-up (the extra code before a sensitive action) locks the row of the acting person, then the order. A new version now locks the orders first and that row afterwards. Someone who regenerates a batch while they resolve a hold on one of its orders can deadlock with themselves. The same goes for a submission that is refused and therefore starts the check. This is new in these two cases; payments, holds and submissions already had it. The lock mode of the step-up is the cause, and ADR-016 prescribes it (follow-up 1).
- **The other cycles of ADR-016 §6 remain,** above all CONS-1.
- **An erasure of a buyer's data does not wait.** It changes orders without locking them first, as before, so it can still fall between reading and storing a version. The next check of that livestream finds it.
- **No evidence run (C) in the sense of `TEST_STRATEGY.md` §6 was made** for K5a and K5b. Such a run needs the founder's approval. The new tests are regression tests.

## Follow-ups
1. An ADR proposal for the founder: audit entries at the end of the transaction, and a weaker lock on the person's row in the step-up. The lock map above is the evidence for it.
2. A note in ADR-016 §6 that DL-1 and DL-2 are fixed, if the founder agrees.
