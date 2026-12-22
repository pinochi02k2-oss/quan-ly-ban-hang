# Task Record: faster bank statement import

Date: 2026-12-22. Branch: `fix/statement-import-speed`, on top of `fix/version-check-speed` at `08ff34c` (PR #139). Closes follow-up 1 of [2026-12-22-version-check-speed.md](2026-12-22-version-check-speed.md). No migration, no route change, no OpenAPI difference. Nothing is deployed, and the R-13 switch stays off.

## The problem
The import handled a statement line by line, about 16 SQL statements for each line. For every line that names an order it also read all orders of the shop, twice. 300 lines took 20 seconds in a shop with 20,000 orders and 87 seconds with 100,000. All that time the import kept its orders locked, so payments and edits of those orders waited.

## What changed
- The import reads, matches and writes the whole file at once. By default it takes the same few SQL statements for any number of lines.
- An order is found by the first digits of its id through the index, no longer by reading every order.
- The matching rules moved into one pure function (`statement-matching.ts`). The rules are the same.
- **Every line gets the same outcome as before.** How this was checked is below.

## What is different on purpose
1. **A payment decided while the import waits is not proposed.** The old import read a line's payments before it waited for the order, so it could propose a payment that was rejected in the meantime (REC-15).
2. **Two imports at once no longer end in an error.** When both found the same transfer by amount and time, one of them answered 500. Now the second finds the transfer taken (REC-16).
3. **A line that is matched by amount and time locks its order** like a line that names one. Such an import now waits for a carrier submission of that order. ADR-016 §3.2 lists "an import line that only proposes" as not covered; its text is not changed here.
4. **References are looked up once,** before the locks. An order created while the import runs is not found, as if the import had started a moment earlier.
5. **Audit entries of automatically verified payments** come after all lines are matched. Their order among themselves is the same.

## Is the outcome really the same?
- **REC-10** pins 33 lines that cover every rule, under each of the three policy settings, down to each stored row. It passes on the old code and on the new.
- **Old code beside new code.** 480 random statements with 4,483 lines, under the three policy settings, went through both versions: the answers, items, payments, events, outbox events, audit entries and summaries were identical. Left out of the comparison: times of writing, and the summaries' input hash, which depends on random ids (REC-10 compares it with a separate recalculation). The temporary script is in no commit.
- **REC-14** compares the matching function with the same rules written line by line, on 3,000 random cases.
- **Faults put in on purpose:** 26, one at a time, for example payments not read again after the locks, or a taken payment offered a second time. The tests notice every one. Two of them showed gaps first: REC-10 did not cover both ends of the time window, and REC-15 did not cover a line that names its order. Both tests were extended.

## Measurements (local, disposable PostgreSQL 16.16, made-up data)
| 300 lines | Before | After |
|---|---|---|
| naming orders, shop of 2,000 orders | 4.8 s | 0.25 s |
| naming orders, 20,000 orders | 20.2 s | 0.29 s |
| naming orders, 100,000 orders | 87.3 s | 0.36 s |
| without a reference, 20,000 orders | 2.8 s | 0.07 s |
| SQL statements, naming orders | 4,822 | 37 |

LOAD-04, 20,000 orders: 10,000 lines that name orders take 3.9 s, 10,000 lines without a reference 1.2 s, and 1,000 lines that the policy verifies 4.4 s. Other programs were running on the machine at the time; an earlier run took 2.8, 0.8 and 2.2 s.

## Files changed
- Code: `payments/domain/statement-matching.ts` (new), `payments/application/reconciliation.ts`, `reconciliation-ports.ts` and `ports.ts`, `payments/infrastructure/pg-reconciliation.repository.ts` and `pg-payment.repository.ts`, `orders/application/order-service.ts` and `ports.ts`, `orders/infrastructure/pg-order.repository.ts`, `outbox/application/outbox.port.ts`, `outbox/infrastructure/pg-outbox.ts`. In `exports/application/snapshot-builder.ts` a helper gave way to `Map.groupBy`, and `tsconfig.base.json` names the library that has its type (Node 24 has the function).
- Tests: the new `statement-import.test.ts` (REC-10…13, REC-15…17) and `statement-matching-unit.test.ts` (REC-14), `load/nfr.load.ts` (LOAD-04), a comment in `submission.test.ts`, `vitest.nodb.config.ts`.
- Docs: `TEST_STRATEGY.md`, `INTEGRATION_SPECIFICATION.md` §5, `PROJECT_STATUS.md`, this record.

## Tests actually executed (main checkout)
- Full API suite, final code: 1028 passed, 6 skipped, 0 failed. **The run before it had 2 failures.** REC-14 went over its time limit on the busy machine; it now counts the work instead of the seconds. ONE-18 met the deadlock described under Limits.
- No-database suite: 256 passed. Load tests LOAD-01 to LOAD-04: 4 passed.
- `statement-import.test.ts` against the old code: 7 passed, 3 failed as intended (REC-11, the case of REC-15 without a reference, REC-16).
- Lint, type checks, architecture rules and the OpenAPI check: clean.

## Review
One independent agent reviewed the design before the code was written, another the finished code (Sonnet, read only): "Ready with small fixes", no functional defect. Its two findings are fixed: the missing case of REC-15, and the ONE-18 row of the test strategy, which still described the old way of locking.

## Limits
- **Automatic verification is still done line by line,** about 6 statements for each line, because each one writes its own audit entry. The policy is off by default. 2,000 such lines took 7.5 s.
- **A deadlock is still possible in two cases.** PostgreSQL then ends one of the two transactions with an error, and nothing of it is stored.
  - *With the check of export versions* (ADR-016 §6, finding DL-1). That check holds the shop's audit lock and waits for an order that the import has locked, while the import waits for the audit lock. The ONE-18 test ran into it once, in a full test run on a busy machine. Forcing the same sequence of events gives `deadlock detected` on the old import as well, so this change did not bring it in. The fix belongs to the version check: [2026-12-22-version-check-deadlocks.md](2026-12-22-version-check-deadlocks.md), made the same day.
  - *When a payment changes while the import waits for its locks.* The import may then have to lock another order afterwards, out of the usual sequence. This case is rare.
- **Outdated statistics.** If PostgreSQL last collected its statistics when the tables were almost empty, its own foreign key checks use the wrong index: 10,000 lines then took 24 s. It collects them again by itself after about 50 new rows, so this concerns at most the first large statement of a new installation. The query for open payments is written so that it does not suffer from this too. No test guards that: with normal statistics both ways of writing it are equally fast.
- The figures are from one local machine, not from staging.

## For the merge with 11.H.2a
That branch adds `trace_id` to the outbox INSERT. Here the single INSERT in `pg-outbox.ts` became one for many events, so the two branches conflict there. `trace_id` belongs in this one INSERT, which `enqueue` and `enqueueAll` share.

## Follow-ups
1. Consolidation and the refresh after a policy change still compute summaries order by order. `OrderService.refreshAll` can do that at once, but only for a caller that holds the order locks.
2. `reconciliation_items` has no index by import run; the answer of an import reads the shop's lines once.
