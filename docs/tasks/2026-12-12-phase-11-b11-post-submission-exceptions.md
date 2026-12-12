# Task Record — 11.B.11: post-submission COD change on carrier result rows (O-07, ONE-25)

## Founder decision
- Plan approved on 2026-12-12 ("Duyệt theo đề xuất", Q1–Q4):
  - Q1: minimal for ONE-25 and CNF-20; the outbox for status changes, the periodic sweep and ONE-60 … ONE-63 come later.
  - Q2: a new table attached to the result row; `shipment_exceptions` is not changed.
  - Q3: no web screen; the R-13 switch stays off (`R13_SWITCHED_ON = false`).
  - Q4: one PR; commit and push after green local CI and the fixed review.
- Correction to the plan text: the order and payment events already reach `CheckPostSubmissionChange` through the worker's outbox consumers (not inside their transactions); only the policy activation was missing, and it now runs the check from its outbox consumer.

## What changed
- Migration `0051_carrier_result_exceptions.sql`: table `carrier_result_exceptions` (result_id, order_id, kind, detail, dedupe_key, status, resolution), composite FKs, RLS, grants `SELECT, INSERT`; no update (the closing grant comes with ONE-62); no trigger, no function. The only locking foreign key goes to the carrier row and carries the order id (Round 27 lock order: no `FOR KEY SHARE` on the order).
- `CheckPostSubmissionChange` also reads the live carrier rows that no live shipment covers (REQUESTING, SUCCEEDED without shipment, FAILED_RETRYABLE, UNKNOWN, MANUAL_RECONCILIATION, MANUAL_SUBMITTING), compares the live COD with `cod_sent` and with `cod_accepted` when known, opens one exception per row and cause, audits it (`carrier.post_submission_change`) and enqueues `carrier.exception_opened` in the same transaction.
- `CheckPostSubmissionChangeForTenant`: every order with a live row, in pages of 200 by order id, each order in its own transaction; one failing order does not stop the others (the first error is thrown at the end); called by the `policy.activated` consumer in the worker.
- Tests: `post-submission-rows.test.ts` (12 tests); migration counts 0001–0051 in `migration-plan.test.ts`, `migration-0042.test.ts`, `verify-migrations.ts`.
- Docs: TEST_STRATEGY ONE-25 ✅, CNF-20 "Partly executed" (the worker wiring is not run end to end); DATABASE_DESIGN; ADR-016 O-07 row. Gate: 62 ✅ and 9 open of 71 (ONE-06, 13, 18, 22, 30, ROL-36, STP-01, 05, 08).

## Limits stated
- Rows are written directly in the tests; the paths that produce each status are tested elsewhere.
- A row that has any shipment is left to the shipment check (no second exception).
- The lock order is argued from the schema (one locking foreign key, to the carrier row) and not shown by a forced-interleaving test.
- No closing route and no web screen for these exceptions; the dedupe key makes a reappearing cause with the same values skip, as ONE-62 will need to refine.
- The tenant check pages through every order; the periodic sweep for a lost event is later (ONE-61).
- A SUCCEEDED row whose only shipment is CANCELLED or RETURNED is covered by neither path (stated in ADR-016).
- The comparison is with both the COD sent and the COD accepted (O-07 wording); a SUCCEEDED row whose accepted COD equals the live COD but differs from the COD sent opens an exception (tested).
- Migration 0051 is applied only on disposable databases; `lsc_dev` is untouched.
- GitHub CI not yet run.

## Local CI
- `npm run ci` exit 0 (db 283, API 831 passed with 6 skipped, web 6) after the review fixes; the first run found two failures (the worker handler for the new topic and a placeholder migration name), both fixed.

## Reviews
- Separate-context review (Sonnet): "Ready after fixes", no HIGH.
  - M1 (fixed): the foreign key to the order was dropped (it locked the order row after the result row, against Round 27); the key to the carrier row now carries the order id.
  - M2 (fixed): this record is filled; the shipment wording is exact. M3 (fixed): paged by order id, a failing order does not stop the rest.
  - L1 stated in ADR-016; L2 pinned by a test; L4 the update grant removed; L5 the test renamed and the status column checked; L6 the DATABASE_DESIGN row completed. L3 and the worker wiring stay as stated.
