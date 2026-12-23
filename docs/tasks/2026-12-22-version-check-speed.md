# Task Record: faster check of export versions

Date: 2026-12-22. Branch: `fix/version-check-speed`, on top of `fix/small-follow-ups` at `3b13dbc` (PR #138). Closes the follow-up "large imports" of [2026-12-22-statement-payment-events.md](2026-12-22-statement-payment-events.md). No migration, no route change, no OpenAPI difference. Nothing is deployed, and the R-13 switch stays off.

## The problem
For every order and payment event the worker rebuilds the whole livestream of that order and compares its hash with the current export version. It holds the batch while it does so. The rebuild used about 18 SQL statements per order, so one check of 300 orders took 1.2 seconds. Since PR #136 a bank statement import sends one event per payment: 300 matched lines would have kept the worker busy for about six and a half minutes (extrapolated from 40 events), while other events waited.

## What changed
- The rebuild now reads each kind of data once for all orders: orders, lines, payments, administrative units, carrier submissions. A check takes 16 statements, whatever the number of orders.
- **The frozen content is identical.** Any difference would make every current version STALE and drop its approval. How this was checked is below.
- The check before a carrier call, the approval check and the File B start use the same code, with one order or the whole livestream, as before.
- The address check of a single order (`POST /orders/:id/validate-address`) uses the same rules through the same function. It writes the same log rows.

## Decision
The follow-up proposed to compare only the changed order. The coordinating session decided otherwise, after a design review, under the founder's delegation of technical decisions; the founder is told afterwards.
- **Chosen:** still rebuild the whole livestream, but with a fixed number of statements.
- **Not chosen:** compare only the changed order. It would do less work, but some changes start no check of their own, and today the next check of the livestream finds them: an erasure of a buyer's data, new administrative units, a submission of an order through another batch, a late waybill that was kept.

## Is the content really the same?
- **EXP-13** pins thirteen different orders and their hash. The hash was produced by the old code, and the test passes on both.
- **Old code beside new code.** For one full run of the API suite, a temporary copy of the old code computed every rebuild a second time: 975 comparisons, 2,444 orders. One differed. Test ONE-18 lets a statement import verify a payment during the check, and the import committed between the two computations. A repeat of that test with a third computation confirmed it: 3 of 40 comparisons differed, and each time the new code, run again, gave the old code's result. The temporary code was removed and is in no commit.
- **Faults put in on purpose** were noticed: lines in another order (EXP-13), a carrier reason without a carrier (ADDR-06, ADDR-09), a version's own submissions counted as a lock (nine tests, among them ONE-01 and SHP-01), a finally failed submission counted as a lock (ONE-04), a kept late waybill not counted (LWK-04).

## Measurements (local, disposable PostgreSQL 16.16, made-up data)
| | Before | After |
|---|---|---|
| One check, 100 orders | 0.42–0.44 s, 1,810 statements | 0.01–0.03 s, 16 |
| One check, 300 orders | 1.19–1.28 s, 5,410 | 0.02 s, 16 |
| Creating a version, 300 orders | 1.3 s, 5,718 | 0.1 s, 324 |
| Creating a version, 2,000 orders | not measured | 0.9 s, 2,024 |
| Worker, payment events, livestream of 300 orders | 40 events: 52 s | 300 events: 6 s |
| LOAD-03: one check, 2,250 orders | 10.3 s | 0.11 s |
| LOAD-02: consolidation and first version, 2,250 orders | 20.1 s | 9.2 s |

Each run of the worker made one version STALE and created one new one.

## Files changed
- Code: `exports/application/snapshot-builder.ts` and `ports.ts`, `exports/infrastructure/pg-export.repository.ts`, `orders/application/address-validation.ts`, `order-service.ts` and `ports.ts`, `orders/infrastructure/pg-address.repository.ts` and `pg-order.repository.ts`.
- Tests: the new `export-snapshot.test.ts` (EXP-13, EXP-14), `addresses.test.ts` (ADDR-09), `load/nfr.load.ts` (LOAD-03).
- Docs: `EXCEL_EXPORT_SPECIFICATION.md` §6 and §8, `TEST_STRATEGY.md`, `PROJECT_STATUS.md`, this record.

## Tests actually executed (main checkout)
- **Full API suite** with the final production code: 103 files passed, 1 skipped; 1016 tests passed, 6 skipped (they need Redis), 0 failed. Afterwards only tests, comments and documents changed; the changed tests were run again: `export-snapshot` and `addresses` 12/12.
- **On the code before the change:** EXP-13 passed, EXP-14 failed (363 statements instead of 21), LOAD-03 failed (10.3 s, limit 3 s).
- **Load tests** LOAD-01…03: 3/3 passed.
- No-database suite: 19 files, 254 passed. Documentation tests: passed.
- `tsc` (API and tests), `eslint` on the changed code, the architecture check and `openapi:check` (no difference): passed.

## Review
- **Design,** Sonnet, read-only, before the final code: "Go", with the limits below.
- **Code,** Sonnet, read-only, separate context: "Ready". It found no input for which the item differs, and nothing HIGH or MEDIUM. Its five LOW findings were all about tests and are fixed: LOAD-03 and EXP-14 could have passed without measuring anything, EXP-14 used one ward for all orders, the name of EXP-13 promised more than it covers, and the comment at its hash did not say what else changes it. The fixes were not reviewed again.

## Limits
- **Still one check per event and per live batch.** A livestream with several live batches is rebuilt once for each. 2,000 events for 2,000 orders would take about 4 minutes (extrapolated from 300 events in 33 s).
- **No index on `orders` by livestream.** The query reads the shop's orders. Not a problem at the sizes measured.
- **As before:** a payment recorded while the first version of a livestream is being created can miss the check, because the event finds no version yet. The approval compares the content again.

## Follow-ups
1. The statement import itself uses 16 statements per line: 2,000 lines took 13 s in one request. That is long for a web request, and a proxy in front of the API may give up earlier.
2. An index on `orders` by shop and livestream, with the next migration that touches the table.
