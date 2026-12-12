# Task Record — 12b: the durable order hold (HD-1 … HD-8)

## Founder decision
- Design accepted on 2026-12-12 (`docs/phase-11/HOLD_DESIGN_12A.md` §8a). Plan 12b approved on 2026-12-12 ("Duyệt theo đề xuất", Q1–Q4):
  - Q1: 12b is the foundation (storage, gate, trigger, internal opener, tests); 12c the permission, the report route and the ADR amendment; 12d the resolution.
  - Q2 and Q3 (permission name and home, no step-up for the report) are for 12c.
  - Q4: one PR; commit and push after green local CI and the fixed review; no route yet, so the opener is called only in tests.
- This branch is stacked on `phase-11/b12a-hold-design` (the design PR was not merged when 12b started); merge 12a first.

## What changed
- Migration `0052_order_holds.sql`: `order_holds` (one row per order; CLEAR = no row), `order_hold_events` (append-only; a RESOLVED event needs a person, a reason and stored evidence), RLS, composite FKs, grants (read, insert, update of the state columns), guard `order_holds_guard` (OPEN→RESOLVED only with the RESOLVED event of the case by the resolver; RESOLVED→OPEN as the next case; no delete), trigger `carrier_batch_results_hold_guard` for INSERT and for a restart into REQUESTING.
- `OpenOrderHold` (internal use case; order `FOR UPDATE`, hold row, live rows as in-flight evidence, event, audit `order.hold_opened`, outbox `order.hold_opened`), `OrderHoldRepository` and its Pg implementation, `SubmissionGate.lockOrderExclusive`, the worker handler for the new topic.
- `SubmitApprovedItem`: after the lookup branch and the live-row check, before the draft: a hold OPEN refuses `ORDER_HOLD_OPEN`.
- Tests: `order-hold.test.ts` (8 tests); inventories: function privileges, trigger list of the temp-shadowing test, migration counts 0001–0052.
- Docs: TEST_STRATEGY HOLD-01 … 08, DATABASE_DESIGN (two tables, DB-17), the design document's "built in 12b" note.

## Limits stated
- No route, no permission: nobody can open a hold in production yet (12c). R-13 switch stays off.
- HOLD-04 (no audit read) is a source check, not a run-time proof. HOLD-07 covers the submission and a payment only. HOLD-08: the code-gate mutation was run once (three tests fail); the trigger mutation was not run.
- The version independence of the hold is by schema (no version column); no second version of an order is created in the tests.
- The lookup, File B and resolution paths take no order lock, so they cannot yet open a hold safely; 12c adds the route (which locks the order) and any other source needs it.
- An import or a File B start for an order under an OPEN hold fails with the database error of the trigger (code 23000, message HD-3), not a mapped refusal like `ORDER_HOLD_OPEN`: the design asked for the trigger only (Q3); mapping it in `result-import.ts` and `file-b-start.ts` is for 12c. The same trigger also refuses a new imported row, which the design chose (§8a).
- The hold row is read right after the order lock in `SubmitApprovedItem` (order, hold, carrier rows). The opener reads it `FOR UPDATE` (no share-to-update upgrade).
- `duplicateRisk` means a live row whose send is not settled as SUCCEEDED. The guard does not pin `opened_at` and `resolved_at`, and does not tie an event's case and kind to the hold's state: only the use cases write; 12d must keep them right.
- Migration 0052 applied only to disposable databases; `lsc_dev` untouched. GitHub CI not yet run.

## Local CI
- `npm run ci` exit 0 (db 283, API 840 passed with 6 skipped, web 6) after the review fixes; `order-hold.test.ts` passed three times (9/9). A first run found a failure of the migration hygiene test (the HD-4 test read a migration file): replaced by a catalog check.

## Reviews
- Separate-context review (Sonnet): "Ready after fixes", no HIGH.
  - Fixed: the dispatch-route check was vacuous (now each item is processed and the refusal of the held order is matched by entity); the HD-3 database assertions match the HD-3 message; hooks are released and restored in `afterEach`; the hold is read right after the order lock; the opener reads it `FOR UPDATE`; vague rejections matched; HOLD-08 reworded.
  - Stated: raw database error on import and File B start under a hold; HD-7 covers the submission and a payment only; `duplicateRisk` definition; unpinned timestamps.
