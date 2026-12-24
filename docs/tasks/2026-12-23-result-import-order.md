# Task Record: importing carrier results no longer deadlocks with a consolidation

Date: 2026-12-23. Branch: `fix/result-import-order`, on top of the proof for 11.D. No migration, no route change, no OpenAPI difference. Nothing is deployed, and the R-13 switch stays off.

## The problem
The import of a carrier's result file (`POST /export-versions/{id}/carrier-results/import`) stored its rows in the order of the file. A new row refers to its order, so PostgreSQL takes a share lock on that order. A consolidation of the same livestream locks the orders by ascending id. If the file names two orders the other way round, each can hold the order that the other one needs. PostgreSQL then ends one of the two with an error: a person gets a 500, or the worker tries again. Nothing is half stored.

A review of the proof for 11.D found it by reading. Forced with two orders, it came up in 1 of 62 runs; the runs stop one side after each of its statements in turn, and only one of these points opens the gap.

## What changed
- `shipping/application/result-import.ts`: the matched rows are stored by ascending order id (ADR-016 R-05). The answer lists the rows by line of the file, as before.
- This is the path that is used while R-13 is off. With R-13 on, an import completes rows that exist already and takes no lock on an order.

## Files changed
- Code: `apps/api/src/modules/shipping/application/result-import.ts`.
- Tests: `apps/api/test/result-import.test.ts` (EXP-19, two cases).
- Docs: `EXCEL_EXPORT_SPECIFICATION.md` §7 and §8, `TEST_STRATEGY.md`, `PROJECT_STATUS.md`, `HANDOFF.md`, this record.

## Tests actually executed (main checkout, disposable PostgreSQL 16.16)
- The two new cases of EXP-19 against the old code: both failed, the second one with `40P01` (PostgreSQL ended one of the two transactions). The five older tests of the file passed.
- The same file with the change: 7 passed.
- Full API suite with the change, in two halves: 1,110 passed, 16 skipped (they need Redis and run in CI), 0 failed.
- `npm run lint`, `typecheck`, `arch` and `openapi:check` passed; the OpenAPI document did not change. The documentation tests: 4 passed.

## Review
- One review by a second agent (Sonnet) before the change was applied: "Ready with fixes". It found the code and the tests correct, and named five points in the documents: the bullet for `PROJECT_STATUS.md` was missing, the specification did not say that the rule only matters while R-13 is off, the pull request did not name the branch below it, one sentence claimed that every other flow already follows R-05, and the row in `TEST_STRATEGY.md` was written before the runs. All five are corrected. The corrected sentences were not reviewed again.

## Limits
- Found by reading and forced, not seen in real use.
- The list of flows in ADR-016 R-05 does not name this import yet. It is part of change A-5 of the proof for 11.D, which waits for the founder.
