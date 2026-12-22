# Task Record: statement import and item rejection, missing events and a missing permission check

Date: 2026-12-22. Branch: `fix/statement-payment-events`, from `origin/main` at `67670da`. Closes follow-ups F-1 and F-2 of [STEP_11C_PLAN.md](../phase-12/STEP_11C_PLAN.md) §6. No migration, no route change. Nothing is deployed, and the R-13 switch stays off.

## The two faults
- **F-1, missing events.** A bank statement import created PENDING payments without a `payment.recorded` event, and `POST /reconciliation/items/:id/reject` rejected them without `payment.rejected`. The payment routes write both. The worker uses these events to re-check the order's export version and its COD after submission.
  - **Effect:** an approved version stayed APPROVED after such a payment, with nothing to warn a person who gives its File B to the carrier outside the app. For an order already at the carrier nothing was lost: a PENDING payment, or its rejection, does not change the COD, so the check after submission opens no exception for it, before or after this change.
  - **What still protected the shop:** a carrier call by the app and the start of a File B submission compare the live content with the approved one and refuse a difference. So no wrong COD could be sent through those two paths.
- **F-2, missing permission check.** The item route needs `reconciliation.manage` only. A user without `payments.verify`, for example the default `shop_admin`, could reject an import-created payment there, while `POST /payments/:id/reject` answers `403 FORBIDDEN`. Migration 0004 describes `payments.verify` as "Verify or reject payments".

## What changed
- `ImportBankStatement` writes `payment.recorded` for each payment it creates. A policy that verifies it at once still writes `payment.verified` as before.
- `RejectReconciliationItem` writes `payment.rejected` when, and only when, it rejects a payment.
- `RejectReconciliationItem` answers `403 FORBIDDEN` when it would reject a payment and the user has no `payments.verify`. This comes before the recorder rule (`403 SEPARATION_OF_DUTIES`), as on the payment route. Nothing is written.

## Decision on F-2
The 11.C plan left F-2 open ("it needs a decision"). The coordinating session decided it on 2026-12-22 under the founder's delegation of technical decisions; the founder is told afterwards.
- **Chosen:** ask for `payments.verify` only when the rejection also rejects a payment.
- **Not chosen:** `payments.verify` on the whole route. A user with `reconciliation.manage` could then no longer clear a proposal that changes no money.
- **What a shop notices:** a `shop_admin` without the finance role can no longer reject a proposal whose payment came from the import. A holder of `payments.verify` other than the importer does it. No web screen uses this route yet.

## Files changed
- Code: `apps/api/src/modules/payments/application/reconciliation.ts`; a comment in `interface/http/reconciliation.controller.ts`.
- Tests: `reconciliation.test.ts` (REC-08, REC-09), `approvals.test.ts` (REC-07), `policies.test.ts` (POL-07 also checks both events).
- **Changed on purpose:** SOD-R08 expected no `payment.rejected` event after a successful rejection, because 11.C recorded the old behaviour. It expects one now.
- **Unrelated test fix:** `rbac.test.ts` read two audit rows without an order and took the last one. It failed once on CI (run #594, another branch). It now has `ORDER BY seq`.
- Docs: `FINANCIAL_AND_COD_RULES.md` (L-4 and an implementation note), `API_SPECIFICATION.md`, `EVENT_CATALOG.md`, `TEST_STRATEGY.md`, `PROJECT_STATUS.md`, this record.

## Tests actually executed (main checkout, disposable PostgreSQL 16.16)
- **Before the fix of F-1:** `reconciliation`, `approvals` and `policies`: 4 failed (REC-07, REC-08, SOD-R08, POL-07), each because the event was missing; 32 passed.
- **Before the fix of F-2:** `reconciliation`: REC-09 failed with 200 instead of 403; 13 passed.
- **After both:** `reconciliation`, `approvals`, `policies`, `payments` and `rbac`: 64/64 passed.
- **Full API suite:** 102 files passed, 1 skipped; 1009 tests passed, 6 skipped (they need Redis), 0 failed.
- `tsc` (app and tests), `eslint` on the changed code, the architecture check and `openapi:check` (no difference): passed.

## Review
Sonnet, read-only, separate context: "Ready with fixes", nothing HIGH, no finding in the code or the tests. It found no other path that rejects such a payment without `payments.verify`.
- **MEDIUM, fixed:** this record said that orders at the carrier had missed an exception. They had not (see the effect of F-1 above).
- **LOW, fixed:** L-4 and the API table did not say which refusal an importer without `payments.verify` gets. It is `403 FORBIDDEN` while the payment is PENDING.
- **LOW, recorded:** the cost of a large import (see Limits).
The corrected wording was not reviewed again.

## Limits
- **Approvals lapse more often, as intended:** when a statement line adds a payment to an order of an approved version, the version becomes STALE and the next one needs a new approval, as after a payment recorded by hand. Before, the approval looked valid, and the app refused that order only when it was sent.
- **Large imports.** Each payment sends its own event, and for each event the worker rebuilds every order of the livestream's current version to compare the content. A few hundred matched lines for a livestream with a few hundred orders mean tens of thousands of rebuilt orders, which can delay other events. Not measured. It is not a loop, and a payment recorded by hand costs the same per payment. **Follow-up, before the first shop:** compare only the changed order with its stored row, and rebuild the version only when that row differs.
- Payments imported or rejected before this change are not announced afterwards. Nothing is deployed, so no such row exists outside development databases.
- An item rejection whose payment was already VERIFIED still marks the item REJECTED and leaves the payment counted, as before (D-2 (a) of the 11.C plan).
