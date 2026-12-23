# Task Record: consolidation decides on orders it has locked

Date: 2026-12-23. Branch: `fix/consolidation-order-locks`, on top of `main` at `c5d7ba7` (PR #137). Builds decision X-2 of ADR-016 §3.1, which was accepted with that ADR but was not in the code yet. No migration, no route change, no OpenAPI difference. Nothing is deployed, and the R-13 switch stays off.

## The problem
After a livestream, consolidation shares the stock out again: the buyer who wrote first gets the unit first. It read the orders and their lines, made its decision, then locked the orders, and wrote the decision without looking at them again. If a member of staff was changing one of these orders at that moment, their change was overruled:

| Staff did this | What was stored |
|---|---|
| Confirmed the order that had the unit | The confirmed order lost the unit. Its line went to the waiting list, and the amount to collect became 0 |
| Cancelled the order that waited for the unit | The cancelled order got the unit and kept it, so the unit could not be sold any more |
| Removed the line that waited for the unit | The line came back, and the buyer was charged 200,000 đ for it |

It takes a change at the same moment, so it is rare. But nobody would have been told.

Consolidation and comment processing could also deadlock with an order edit or a bank statement import (ADR-016 §6, CONS-1a, CONS-1c and CONS-1d). PostgreSQL then ended one of the two with an error.

The independent review of a proposal about locks found the first problem on 2026-12-22 by reading the code. The tests below then proved it.

## What changed
- **Consolidation locks every order of the livestream first,** by ascending id, before it reads or decides anything. A change by staff is either finished before that, and then counts, or it waits.
- **Comment processing locks the orders its buyers already have first,** by ascending id, before it takes stock or writes an audit entry.
- **A consolidation handles all orders with the same few SQL statements.** Only a line that gets or loses its unit still takes a few statements of its own. Without this, the new locks would have stopped every edit in the livestream for many seconds.
- **The new summaries after a policy change** are written with the orders locked, 500 orders at a time. This was needed because the first version of this change could deadlock with it (see Review). It also closes a gap: a payment that was being verified at that moment could be missing from the stored summary, which the dashboard shows. A fully paid order was stored as "payment needs review" until its next change.

Without a change at the same moment, every outcome is the same as before. Both flows still lock the livestream first, and while they hold it nobody can add an order to it.

## Measured
A livestream with 2,000 orders on the local machine, no stock to move, three runs each:

| | Before | Only the new locks | Now |
|---|---|---|---|
| Time of a consolidation | 12.1–13.6 s | 6.6–9.0 s | 0.25–0.35 s |
| An order stays locked for | 12 s (first of the list), 6 s (middle), 0 s (last) | 6.5–9.0 s, every order | 0.24–0.32 s, every order |

The same livestream with 400 lines that get or lose their unit, one run each: 10.4 s before, 1.4 s now. With 100 such lines it is 0.6 s now.

## Different on purpose
1. **A comment waits a little more often.** The orders of all buyers in a batch of comments are locked before the comments are read. So a comment that is only chat also waits while somebody changes that buyer's order.
2. **The new summaries after a policy change are no longer all or nothing.** Each part of 500 orders has its own transaction. If one fails, the worker does all of them again.

## Files changed
- Code: `live/application/consolidation.ts`, `comment-processor.ts` and `ports.ts`, `live/infrastructure/pg-live.repository.ts`; `orders/application/order-service.ts`, `use-cases.ts`, `address-validation.ts` and `ports.ts`, `orders/infrastructure/pg-order.repository.ts` and `pg-address.repository.ts`; `customers/application/ports.ts`, `customers/infrastructure/pg-customer.repository.ts`.
- Tests: `consolidation.test.ts` (CON-01, CON-05 extended; CON-06…CON-10), `policies.test.ts` (POL-08, POL-09), the new `support/locks.ts`, which `stale-version-locks.test.ts` now uses too, `addresses.test.ts` (one name).
- Docs: `TEST_STRATEGY.md`, `AUTOMATION_WORKFLOWS.md` §1, §3 and §9, `PROJECT_STATUS.md`, this record. ADR-016 is not changed.

## Tests actually executed (main checkout, disposable PostgreSQL 16.16)
- **On the old code** (`c5d7ba7`), `consolidation.test.ts` and `policies.test.ts`: 11 failed, 14 passed. The 11 are CON-06 (three), CON-07, CON-08, CON-09 (four), CON-10 and POL-08. The other new cases describe what must stay as it was. One of them, the fifth case of CON-09 (a policy change at the same moment), failed on the first version of this change (see Review).
- **On the new code:** full API suite 1061 passed, 0 failed, 13 skipped, because this machine has no Redis (CI runs them). Load tests 4 passed. Tests without a database, docs tests, `lint`, `typecheck`, `arch` and `openapi:check` passed.
- **15 deliberate faults,** each put into the code alone and then removed: a lock missing, in the wrong order, on too many or on too few orders; orders read too early; a summary or a log entry left out or mixed up; orders lost between two parts. Each one made at least one test fail.
- GitHub CI: see the pull request.

## Review
Two independent reviews (Sonnet, read only), of the first version and of the final one. Both: "Ready with small fixes". What came of their findings:
- **A new deadlock** between consolidation and the new summaries after a policy change. Reproduced with a test, then fixed (CON-09).
- The docs were missing at that time. Written.
- Two rare cases in which an order is still locked late, and one with an erasure. See the limits.
- The final review found no fault in the code. It found one claim too broad ("the same few statements" also when stock moves). Corrected above and measured.

## Limits
- **Every order of the livestream stays locked until the consolidation ends.** That is short when little stock moves. It grows by about 2.6 ms for each line that gets or loses its unit, and with every comment that is still waiting to be processed. An edit of such an order waits that long.
- **Two findings of ADR-016 §6 remain.** CONS-1b: comments and an edit of any other order with the same product can still deadlock. CONS-1e: the same for a comment that arrives again while its review is being resolved. Both need rules that no decision covers yet (follow-up 1).
- **An order can still be locked late,** when a buyer's account is linked to a customer at that very moment, or when staff made the order by hand with the reference of a live order (follow-up 3). It is read fresh then, so nothing is overruled; only a deadlock stays possible.
- **An erasure of a buyer's data** changes their orders without this order of locks, as before. If the same buyer comments at that moment, the two can deadlock.
- **Once an AI provider is connected,** its answers are awaited while the orders of the batch are locked. Today none is connected.
- **No evidence run (C) in the sense of `TEST_STRATEGY.md` §6 was made.** CNF-24 is covered only in part.

## Follow-ups
1. The ADR proposal on audit entries and locks. It goes to the founder.
2. A note in ADR-016 §6 that CONS-1a, CONS-1c and CONS-1d are fixed, if the founder agrees.
3. `POST /orders` accepts the reference of a live order (`live:…`) for an order made by hand. It should refuse it.
