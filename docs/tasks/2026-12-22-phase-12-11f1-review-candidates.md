# Task Record: Phase 12 — 11.F part 1, review items accept only allowed variants

Date: 2026-12-22. Branch: `phase-12/11f-1-review-candidates`, with `fix/idempotency-path-params` (`8ae6628`) merged in. Plan: [STEP_11F1_PLAN.md](../phase-12/STEP_11F1_PLAN.md), approved on 2026-12-22 (D-1 to D-6 (a), D-7 (b) by the coordinating session; FQ-1 and FQ-2 by the founder, "Đồng ý cả hai", relayed by it). Governing text: ADR-016 §3.3 point 7. The R-13 switch stays off, and nothing is deployed.

## What was built
- **The rule:** `ResolveReviewItem` accepts one of the parser's `candidateVariantIds`, or, when there are none, a variant whose product is in the livestream's lineup. Otherwise `409 REVIEW_VARIANT_NOT_ALLOWED` with `meta.allowed`, and nothing is written. The state of the item is checked before, and whether the variant can be sold after.
- **The route** needs an `Idempotency-Key`, for `DISMISS` too.
- **A smaller answer:** ids, states and times only, because it is kept with the key. The review queue itself is unchanged.
- No migration, permission, audit, outbox, OpenAPI or web change.

## Known limits
- **Accepting an AI proposal** may pick a variant outside the candidates; it always comes from the lineup (FQ-2, accepted for now).
- **After a livestream has ended,** a buyer with no order in it cannot get a livestream order for a variant that is not allowed (FQ-1, rule kept). An order made by hand has no livestream and enters no export batch. A proper route, if needed, belongs to part 2.
- An item whose sure parse was refused because the buyer's order is no longer a draft can only be dismissed, as before.

## Files changed
- Code: `live/domain/review-variants.ts` (new), `live/application/use-cases.ts`, `live/interface/http/live.controller.ts`.
- Tests: `review-candidates.test.ts` (new, own database), `review-candidates-unit.test.ts` (new, no database, listed in `vitest.nodb.config.ts`), `live.test.ts` (REV-01 sends keys; its assertions are unchanged).
- Docs: `API_SPECIFICATION.md`, `AUTOMATION_WORKFLOWS.md`, `TEST_STRATEGY.md` (RVW-01, 04 to 08), `PROJECT_STATUS.md`, the plan, this record.

## Tests actually executed (in this worktree, no database)
- **Before the change:** `review-candidates-unit.test.ts` failed 7 of 8, for the expected reasons: every variant was accepted, and the answer held the buyer's data. The eighth checks refusals that existed before.
- **After it:** no-database suite 18 files, 245 tests passed.
- `tsc` (app and tests), `eslint` on the changed files, the architecture check, `openapi:check` (no difference, so `api-types.ts` stays) and the documentation tests: passed.

## Database tests (main checkout)
Run and reported by the coordinating session on 2026-12-22 at `bd52fbb`, on disposable PostgreSQL 16.16:
- `review-candidates.test.ts`, `review-candidates-unit.test.ts`, `live.test.ts`, `payments.test.ts`, `dispatch.test.ts`: 5 files, 52/52 passed.
- Full API suite, which includes the cross-tenant test: 100 files passed, 1 skipped; 986 tests passed, 6 skipped, 0 failed.
- The database tests were never seen failing before the change, because this worktree has no PostgreSQL. The no-database test was.

After that run, the idempotency branch (`c90a46b`) was merged in and the results were recorded. Only documentation changed after `bd52fbb`.

## Review
Sonnet, read-only, separate context: "Ready with fixes", nothing HIGH and no defect in the rule. It traced every database test against the code and expects all to pass. Fixed: claims in the RVW rows, a variant of another shop and an archived lineup variant in the tests, a stricter stand-in, clearer webhook assertions, the API table. Not changed: an id sent in capitals is still stored as sent, as before. The fixes were not reviewed again.

## Follow-up, not changed
- **File B panel (web):** `FileBPanel` can keep its Idempotency-Key when the batch gets a new current version. Since the idempotency fix the API answers with `409 IDEMPOTENCY_CONFLICT` and the screen asks for a reload; before, it showed the old version's success. `key={v.id}` on the panel (`apps/web/src/app/app/batches/[id]/page.tsx`) would avoid it.
