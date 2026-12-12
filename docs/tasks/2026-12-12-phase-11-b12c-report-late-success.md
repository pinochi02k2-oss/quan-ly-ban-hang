# Task Record — 12c: reporting a late carrier success

## Founder decision
- Plan approved 2026-12-12 ("Duyệt theo đề xuất", Q1–Q5): permission `shipments.reconciliation.report_late_success` in `shop_owner` and `shop_manager` (not a dedicated role); the reporter may not resolve the hold (applied in 12d); no step-up for the report; the report carries carrier code, waybill and reason, no file; 12c then 12d, and 12c is not to be given to real users before 12d.

## What changed
- ADR-016 amendment of 2026-12-12 (H-1 … H-5). The existing A-7 (grant and revoke) is untouched, so the new clauses are H-*.
- Migration `0053`: the permission, the template rows for `shop_owner` and `shop_manager`, and the same rows for the existing tenants (`ON CONFLICT DO NOTHING`, as `0009` did).
- `POST /orders/:id/hold-reports` (`OrderHoldsController`), use case `ReportLateSuccess` (calls `OpenOrderHold`); `OpenOrderHold` now answers 404 for an order that is not in the tenant (`lockOrderExclusive` returns whether the order exists).
- `OrderHoldOpenError`: the hold trigger's database error (23000, message HD-3) is turned into `ORDER_HOLD_OPEN` (409) by `guardOneLive`, and the File B start and the result import answer it as a whole-request refusal.
- Tests: `order-hold-report.test.ts` (4), HOLD-13 in `file-b-start.test.ts`, HOLD-14 in `result-import.test.ts`; inventories moved to 0053; OpenAPI regenerated.
- Docs: TEST_STRATEGY HOLD-09 … 14, SECURITY_AND_PRIVACY, ADR-016.

## Limits
- **A hold still cannot be released by the application** (12d). Do not give the route to real users before 12d.
- H-3 (the reporter is not the resolver) is written but enforced only in 12d.
- An import with a line for a held order fails as a whole; it does not list the line for review.
- The tracking and lookup paths are not run under a hold. HOLD-07 still covers a submission and a payment only.
- The permission is added to the roles of the existing tenants by the migration; a database with tenants was not migrated here (disposable databases only).
- Gate unchanged: 71 rows, 62 ✅, 9 open.

## Local CI
- `npm run ci` exit 0 (db 283, API 846 passed with 6 skipped, web 6), run again after the review fixes (also exit 0, same counts). The first run found three failures caused by 0053 (counts of 52 files in `migration-plan.test.ts`, and the 0042 test that compares effective permissions): fixed, nothing loosened except filtering the new permission out of that comparison, with a positive assertion that 0053 reached exactly the `shop_owner` and `shop_manager` roles of the existing tenants.

## Reviews
- Separate-context review (Sonnet): "Ready after fixes", no HIGH. Fixed: the amendment block moved after the 2026-12-11 amendment's "Not changed" bullets; the A-7 citations replaced by H-1 … H-3; a test of the existing-tenant branch of 0053; the missing-Idempotency-Key assertion is exactly 400; the route is in `API_SPECIFICATION.md`.
- Stated, not changed: File B start and import take no order lock, so one racing the opener can insert a placeholder before the hold commits (it shows as in-flight evidence); the HD-3 mapping matches on the message prefix `HD-3:` (HOLD-13 and 14 fail if it is renamed); `restart` is not wrapped by the mapping and `SubmitApprovedItem` would show an unmapped error if the trigger ever fired there, which the order lock and the hold check make unreachable.
