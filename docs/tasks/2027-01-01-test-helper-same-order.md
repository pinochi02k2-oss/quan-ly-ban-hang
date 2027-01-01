# Task Record: two calls of a test helper could get the same order

Date: 2027-01-01. Branch: `fix/test-helper-same-order`, on top of `main` (`6fd4bdb`). Only the support code of the tests changes: no code of LSC, no migration, no expected value of a test.

## Why
CI on `main` was red after the merge of PR #174 (run #698): 2,302 API tests passed and one failed, CHG-33 in `cancellation-parcel.test.ts`, with `duplicate key value violates unique constraint "carrier_batch_results_tenant_id_export_item_id_key"`. PR #174 changes only the base images of the containers, and its own run (#696) was green with the same tests.

**The cause is the helper `approved()` in `test/support/changes.ts`.** It keeps a list of approved orders and hands them out. It asked the database whether an order can still be used, and took it off the list only after the answer. CHG-33 asks for two orders of the same kind at the same moment. When both calls saw the same order before one of them had taken it, two things went wrong:
- both got that order, so the test sent one order twice at the same moment;
- the second call took another order off the list, the last one, and nobody ever got it.

Whether this happens depends on how long the database takes, so the test had passed in every run on `main` before.

**LSC did what it should:** the database let only one of the two submissions write its row, and that happens before the call to the carrier. The other one ended with an error; in the real worker its job is tried again and finds the row (WRK-13, PR #154).

## What changed
After the answer of the database, `approved()` looks whether the order is still on the list. If another call has taken it, it goes on to the next one. `HANDOFF.md` names the repair.

## Tests actually executed
On disposable PostgreSQL 16.16, on the development machine:
- A throwaway test, not in the repository, asked for two orders of the same kind at the same moment. Before the change both calls got the same order, and one other order was lost. After it each call got its own, and none was lost.
- The twelve test files that use the helper: 353 passed, 0 failed.
- Types and lint of the tests: no errors.

Nothing else ran: no code of the product changed. CI runs the full suites.

## Limits
- CHG-33 is the only test that asks this helper for two orders of the same kind at once (searched on 2027-01-01).
