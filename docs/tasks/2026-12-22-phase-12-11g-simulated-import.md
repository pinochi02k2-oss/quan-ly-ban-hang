# Task Record: Phase 12 — 11.G, simulated flag on imported comments (ADR-016 §3.9)

Date: 2026-12-22. Branch: `phase-12/11g-simulated-import`, from `docs/phase-12-adr-acceptance` at `3acb36f`. Plan: [STEP_11G_PLAN.md](../phase-12/STEP_11G_PLAN.md). The founder accepted ADR-016 §3.9 on 2026-12-22 ("Duyệt cả hai", relayed by the coordinating session). The coordinating session approved going straight to code. The R-13 switch stays off, and nothing is deployed.

## What was built
- **`ImportComments`** stores the social account's `isSimulated` on every imported comment, CSV and JSON alike. Before, it always stored `false`.
- **`PgLiveRepository.insertComment`** turns the refusal of the database's simulation guard into `409 SIMULATION_NOT_ALLOWED`. It checks SQLSTATE `42501` and the guard's message; any other `42501` stays an internal error.
- No migration, route, permission or web change. Existing rows and the webhook path are untouched.

## Files changed
- Code: `apps/api/src/modules/live/application/use-cases.ts`, `apps/api/src/modules/live/infrastructure/pg-live.repository.ts`.
- Tests: `apps/api/test/simulated-import.test.ts` (new, own database), `simulated-import-unit.test.ts` (new, no database, listed in `vitest.nodb.config.ts`), `support/flows.ts` (optional `beforeEnd` step).
- Docs: `INTEGRATION_SPECIFICATION.md` §8, `DATABASE_DESIGN.md` (`live_comments`), `API_SPECIFICATION.md` (import route), `TEST_STRATEGY.md` (SIMC-01 … 08), `PROJECT_STATUS.md`, the step plan, this record.

## Tests actually executed (in this worktree, no database)
- **Before the change:** `simulated-import-unit.test.ts` failed 2 of 5, for the expected reasons: the flag was `false`, and the guard's refusal came through as a raw `42501`.
- **After it:** no-database suite 16 files, 231 tests passed.
- `tsc` (app and tests), `eslint` on the changed files, the architecture check and the documentation tests: passed.
- `openapi:check`: up to date, so `api-types.ts` needs no regeneration.

## Database tests (main checkout)
Run and reported by the coordinating session on 2026-12-22 at `7ecc80c`, on disposable PostgreSQL 16.16:
- `simulated-import.test.ts`, `live.test.ts`, `dispatch.test.ts`, `submission.test.ts`: 4 files, 47/47 passed.
- Full API suite: 97 files passed, 1 skipped; 959 tests passed, 6 skipped, 0 failed.
- `packages/db` was not rerun, because nothing changed there.
- The database tests were never seen failing before the change, because this worktree has no PostgreSQL. The two no-database tests were.

After that run, `docs/phase-12-adr-acceptance` (`acac9ca`) was merged into this branch, which changed only `HANDOFF.md`, and the results were recorded. No code changed after `7ecc80c`.

## Review
Sonnet, read-only, separate context: "Ready with fixes", no HIGH or MEDIUM finding. It read the database tests against the code and found nothing that should make them fail. It also checked the acceptance commit `3acb36f`. Four LOW findings, all fixed: a contradiction in `PROJECT_STATUS.md`; the SIMC-07 set-up now asserts that it changed a row; stale wording in the proposal's status line; acceptance criteria and risks added to the plan. The fixes were not reviewed again.

## Follow-up, not changed
- `pg-integrations.ts:104` still reports every `42501` as `SIMULATION_NOT_ALLOWED` when a social account is connected. It could be narrowed in the same way.

## Notes
- `SIMULATED_DATA_TO_REAL_CARRIER` cannot be reached through the API today: no adapter is bound for a real account, so `CARRIER_ADAPTER_UNAVAILABLE` refuses first. SIMC-07 checks that, then uses a stand-in adapter to reach the check itself.
- In a database labelled `production`, importing an already stored comment into a simulated account is refused too, because the trigger fires before the duplicate is recognised. That matches G-5.
