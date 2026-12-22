# Task Record: Phase 12, step 1 — 11.C, the recorder cannot reject (ADR-016 D3, OPEN-9)

Date: 2026-12-22. Branch: `claude/dazzling-carson-1db547`. Plan: [STEP_11C_PLAN.md](../phase-12/STEP_11C_PLAN.md), approved on 2026-12-22 by the coordinating session at `eefaeb5`, under the founder's delegation of technical step-plan approval. D-1 to D-7 were approved as recommended. The Phase 12 plan was approved by the founder on 2026-12-21 (Q1–Q10 as proposed). The R-13 switch stays off.

## What was built
- **`RejectPayment`** (`apps/api/src/modules/payments/application/use-cases.ts`):
  - After the status check, it refuses the recorder with `403 SEPARATION_OF_DUTIES` before any write (D-1).
  - This covers payments, refunds and reversals.
  - `403 FORBIDDEN` for a caller without `payments.verify` is unchanged (route guard).
- **`RejectReconciliationItem`** (`reconciliation.ts`):
  - When the item's payment was created by the import (`created_transaction`) and the caller is that payment's `recorded_by`, the rejection is refused with `403 SEPARATION_OF_DUTIES`, whatever the payment's status (D-2 (a)). Nothing is written.
  - A proposal over a staff-recorded payment is not concerned, because that path never touches the payment.
- **Migration `0056_payment_reject_sod.sql`:**
  - `payment_transactions_guard` is restated with the 0015 body word for word, plus the D3 check: a move to REJECTED is refused when `public.app_current_user()` equals `OLD.recorded_by`. SQLSTATE `23000`, message `D3: …`.
  - The function gets `SET search_path = public, pg_temp`.
  - No grant, ACL or trigger-binding change. The error is not mapped to HTTP (D-4).
  - Disposable databases only (Phase 12 Q3); `lsc_dev` is untouched.
- **Audit and outbox:** unchanged.
  - A successful rejection writes what it wrote before, in the same transaction.
  - A refusal writes nothing (D-5).
  - No new permission, role, step-up, route or web screen (D-6).
- **Contract:** `docs/api/openapi.json` and `apps/web/src/lib/api-types.ts` were regenerated, with no difference (no route shape changed; the controllers' doc comments are not part of the document).
- **Docs:** FINANCIAL_AND_COD_RULES (L-4 and its enforcement note), API_SPECIFICATION (both reject routes), DATABASE_DESIGN (`payment_transactions` row), TEST_STRATEGY (SOD-R01…R08 annotated, REC-05 wording), PROJECT_STATUS, STEP_11C_PLAN (status, follow-up risks).

## Files changed
- Code: `apps/api/src/modules/payments/application/use-cases.ts`, `reconciliation.ts`; doc comments in `interface/http/payments.controller.ts` and `reconciliation.controller.ts`.
- Migration: `packages/db/migrations/0056_payment_reject_sod.sql`; `packages/db/src/cli/verify-migrations.ts`.
- Tests: `apps/api/test/payments.test.ts`, `reconciliation.test.ts`, `migration-0056.test.ts` (new), `migration-plan.test.ts`, `migration-0042.test.ts`; `apps/api/vitest.nodb.config.ts`.
- Docs: `docs/FINANCIAL_AND_COD_RULES.md`, `docs/API_SPECIFICATION.md`, `docs/DATABASE_DESIGN.md`, `docs/TEST_STRATEGY.md`, `docs/phase-12/STEP_11C_PLAN.md`, `PROJECT_STATUS.md`, this record.

## Tests
- **New:**
  - SOD-R01…R07 in `apps/api/test/payments.test.ts`, in a nested block that grants `finance_reviewer` to the staff user (idempotent) and uses the `shop_admin` user as the caller without `payments.verify`.
  - SOD-R08 in `apps/api/test/reconciliation.test.ts`.
  - `apps/api/test/migration-0056.test.ts` (no database, added to `vitest.nodb.config.ts`): the 0056 body is the 0015 body plus exactly the D3 block, the header only gains `OR REPLACE` and the search path, and the file holds one statement.
- **Changed:**
  - REC-05 rejects as the owner instead of the importing reviewer; its assertions are unchanged.
  - The migration lists: `migration-plan.test.ts` (`AFTER_0040`, 56 files, MIG-18/19), `migration-0042.test.ts`, `verify-migrations.ts` (`EXPECTED_LAST_MIGRATION`).
  - The synthetic later file in `migration-plan.test.ts` became `0057_later.sql`, since 0056 now exists.
- **Tests first:** the database tests were written before the use-case and migration changes. They could not be seen failing here, because this worktree has no disposable PostgreSQL.

## Tests actually executed
- **In this worktree** (no disposable PostgreSQL):
  - `tsc` (app and tests): passed.
  - `eslint` on the changed files: no findings.
  - `openapi:check`: up to date.
  - `api-types.ts` regenerated: no difference.
  - No-database suite: 15 files, 226 tests passed. Before the rename to `0057_later.sql`, one test failed because it added a synthetic `0056_later.sql` next to the real 0056.
- **Review:** a separate-context Sonnet review (read-only) found no blocker and five minor points (status legend, status date, the F-2 gap in the financial rule, this file list, a stronger SOD-R08 refusal assertion); all five were fixed before the commit.
- **In the main checkout**, run by the coordinating session on 2026-12-22 at `4358ddb` with disposable PostgreSQL 16.16:
  - `payments.test.ts`, `reconciliation.test.ts`, `migration-0042.test.ts`, `migration-0056.test.ts`, `temp-shadowing-runtime.test.ts`, `function-privileges.test.ts`: 6 files, 113/113 passed.
  - `packages/db`: 286/286 passed.
  - Full API suite: 95 files passed, 1 skipped; 946 tests passed, 6 skipped, 0 failed.
  - **Not run:** `db:verify-migrations` (the guard hook refuses `npm run db:*`). Migration 0056 was applied only by the test databases.
- **Before that run** (historical): `payments.test.ts`, `reconciliation.test.ts`, the migration tests on a database, SHD, RLS-11/12, and the full suite. The coordinating session runs them in the main checkout on disposable PostgreSQL 16.16. After that run the SOD rows were flipped to ✅ (docs-only commit); GitHub CI on PR #126 decides the merge.

## Follow-ups (not in 11.C, scheduled by the coordinating session)
- **F-1:** `RejectReconciliationItem` writes no `payment.rejected` outbox event, and the import writes no `payment.recorded` for the payment it creates. Risk: the worker does not re-check the export version or the post-submission COD after such a rejection.
- **F-2:** the item rejection route needs `reconciliation.manage`, not `payments.verify`. Risk: a user without `payments.verify` can reject an import-created payment, bypassing the gate of `RejectPayment`.
- The ADR-016 line references `reconciliation.ts:174` and `:114` are stale (now `:196` and `:134`). Only the founder edits the ADR.
