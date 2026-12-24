# Task Record: a failed order of a version that was replaced

Date: 2026-12-24. Branch: `fix/failed-row-of-an-old-version`, on top of PR #155. No migration, no route change, no OpenAPI difference. Nothing is deployed, and the R-13 switch stays off.

## The problem
An order that did not reach the carrier keeps a live carrier row (`FAILED_RETRYABLE`), so that nobody sends it twice through another version. "Retry failed" settles that row: it sends the order again, or closes the row when the order has changed since the approval (ADR-016 O-08).

That path was missing in one case:
1. A round ends with a failed order, so the version is `PARTIALLY_SUBMITTED`.
2. Staff make a new version of the batch (`POST /export-batches/:id/regenerate`; an API call, the web has no button for it).
3. "Retry failed" on the old version answers `409 VERSION_NOT_CURRENT` before it looks at any order, so O-08 is never reached.
4. The new version lists the order as `ALREADY_SUBMITTED`.

The order could be neither sent nor approved again, and nothing in the product could free it. The same happened when the carrier's answer was unknown at first and the scheduled lookup found the absence only after the new version was made. It was found on 2026-12-24 while the plan of 11.E was checked against the code.

There was never a second carrier order, and no money was wrong.

## What changed
- `shipping/application/dispatch.ts`: a "retry failed" that is refused with `VERSION_NOT_CURRENT` or `APPROVAL_INVALIDATED` first closes the failed rows of that version, then answers with the same refusal. Nothing is sent.
- `shipping/application/submit-approved-item.ts`: `closeFailedOf` does that by the rules O-08 already has: only `FAILED_RETRYABLE` rows, only when nothing can be at the carrier (C-2), never while the order has an open hold. The row ends `FAILED_FINAL` with `STALE_AFTER_FAILURE`, with the same audit entry and event as before (C-3).
  - All orders are locked first, by ascending id, then all rows by ascending id, and only then the first audit entry is written (Round 27, DL-1).
  - The current version is checked again once, after the commit. If it has not been sent yet, the check makes a new version, and the order can be approved there. If it has been sent already, nothing is made by itself: staff regenerate the batch, and the order is free in that version.
  - The check also runs when nothing was closed, so it makes good one that was lost when an earlier call died.
- **A second, small fault repaired with it:** the check after a refused item made the new version in the name of whoever had sent the order. Whoever makes a version may not approve it (SoD-2), so that person was shut out of the approval. The new version is now the system's, as after any other change of an order.
- `shipping/application/pre-send-errors.ts`: the question "which errors does this row's adapter raise before the carrier is reached" was in `adopt-late-waybill.ts`; both use it from one place now.

## How this fits ADR-016
O-08 C-1 speaks of a refused retry of an item. "Retry failed" of a version is the retry of each of its failed items, so the reading is that a refusal of the whole call counts for each of them. The trigger is still a person who asks for a retry, the reasons are two of the four that C-1 names, and the text of ADR-016 is not changed.

Closing the rows already when the new version is made would be a new trigger, so it was not done: that is a decision for the founder (follow-up 1).

## Files changed
- Code: the three files above, `adopt-late-waybill.ts` (it uses the shared function), a comment in `dispatch.controller.ts`.
- Tests: `apps/api/test/dispatch.test.ts` (SHP-06, 15 tests).
- Docs: `ORDER_APPROVAL_WORKFLOW.md`, `INTEGRATION_SPECIFICATION.md`, `API_SPECIFICATION.md`, `TEST_STRATEGY.md` (SHP-06; a wrong statement in ONE-13 corrected), `PROJECT_STATUS.md`, `HANDOFF.md`, this record.

## Tests actually executed (main checkout, disposable PostgreSQL 16.16)
- **Against the old code:** eight of the first nine tests failed. The ninth (without the permission nothing is closed) passed, as it should.
- **With the repair:** `dispatch.test.ts` 29 of 29, 15 of them new.
- **Deliberate faults:** fourteen, one at a time (the hold not looked at or looked at too early, the orders not sorted or not locked, a row closed before the next one is locked, a row read without its lock, the evidence not asked for, the new version made in a person's name, no check afterwards, another answer, and so on). Every one was found. The sources were restored byte for byte.
- **Full API suite:** 1,142 passed, 16 skipped (they need Redis, which only CI has), 0 failed.
- `npm run lint`, `typecheck`, `arch` and `openapi:check`: all passed. The first lint run found one import that was no longer used; it is removed.
- **Not run:** `npm run db:verify-migrations` (this change has no migration), end-to-end and load tests (CI only).

## Review
One review by a second agent (Sonnet, read-only): "Ready with fixes". It found no path to a second carrier order. Worked in:
1. **A possible deadlock.** The first version closed one row and then waited for the next one. Closing writes an audit entry, and that takes the audit lock of the whole shop. A job of the old round that holds the next row and wants to write its own entry would have waited for us, and we for it. All rows are locked before the first entry now. A forced test failed before this change and passes since.
2. **The documents promised too much:** no new version is made when the current one has been sent already. Corrected in three documents, with a test of that case.
3. **The refusal `APPROVAL_INVALIDATED`** cannot come from the product today, because an invalidated approval always means that the version has been replaced. The code handles it all the same; the test writes it by hand and now says so.
4. A test for a retry while the round of the old version is still running was missing.

The changes after the review were not reviewed again; the forced test and the deliberate faults cover them.

## Limits
- An order whose answer from the carrier is unknown waits for the scheduled lookup, as before. That schedule is not switched on anywhere yet.
- The web page shows only the current version, so this path is an API call. The regeneration that leads to it is one as well.
- Simulated carrier only; no real carrier account is connected.

## Follow-ups
1. When the web gets a button for making a new version, it should ask for "retry failed" first, or close the failed rows itself. The second one is a new trigger for O-08 and therefore a decision for the founder.
2. "Make a new version" does not look at the status of the current one, so it can also be called while a round is running. The orders that are still waiting in that round are then refused (`VERSION_NOT_CURRENT`) and come back in the new version. Nothing is sent twice, but it surprises. A refusal while a round is running would be simpler.
