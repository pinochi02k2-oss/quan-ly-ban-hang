# Task Record: three small follow-ups (data export, simulation refusal, File B panel)

Date: 2026-12-22. Branch: `fix/small-follow-ups`, from `origin/main` at `9842a54`. No migration, no route change, no OpenAPI difference. Nothing is deployed, and the R-13 switch stays off.

## What changed
1. **Data export for a buyer (`POST /customers/:id/dsr/export`).** It left out the buyer's comments that never became an order line, and every edit. Found beside the erasure repair ([STEP_ERASURE_GAPS_PLAN.md](../phase-12/STEP_ERASURE_GAPS_PLAN.md) §7).
   - It now returns the same set of comments that an erasure reaches (one shared SQL condition), each with `edits` (both texts and the time). The recorded counts have a new `commentEdits`.
   - **New mark `authorKnownByNameOnly`.** An imported comment without an author id is matched by name, ignoring accents and capitals. The export now shows more of these than before, so another person's comment, with their phone number in it, could reach a buyer with such a name. The mark tells staff which comments to check before the package leaves the shop (runbook 10).
2. **Connecting a social account.** Every database refusal with SQLSTATE `42501`, also one from row-level security or a missing grant, was answered as `409 SIMULATION_NOT_ALLOWED`. Now only the simulation guard's own refusal is; the others stay internal errors. Found in 11.G. The check moved to `shared/infrastructure/db/simulation-guard.ts`, and the comment import uses the same one.
3. **File B panel.** The panel kept its state when the batch page changed to a new version: the chosen file, the messages and the idempotency keys of the old one. It now starts fresh for each version (`key={v.id}`). A refresh of the same version keeps its state, as before.

## Files changed
- Code: `modules/privacy/application/privacy.ts`, `modules/privacy/infrastructure/pg-privacy.repository.ts`, `modules/integrations/infrastructure/pg-integrations.ts`, `modules/live/infrastructure/pg-live.repository.ts`, the new `shared/infrastructure/db/simulation-guard.ts`, and `apps/web/src/app/app/batches/[id]/page.tsx`.
- Tests: `erasure.test.ts` (DSR-11, two tests), `simulated-import-unit.test.ts` (SIMC-09).
- Docs: `SECURITY_AND_PRIVACY.md` §5, `DEPLOYMENT_AND_OPERATIONS.md` runbook 10, `TEST_STRATEGY.md`, `PROJECT_STATUS.md`, this record. Runbook 10 said that an erasure needs `customers.manage`; the code asks for `tenant.settings_manage`, and the text now says so.

## Tests actually executed (main checkout, disposable PostgreSQL 16.16)
- **Before the changes:** DSR-11 and SIMC-09 failed (one comment instead of four; a row-level security refusal reported as `SIMULATION_NOT_ALLOWED`). The mark was added in a second round and failed first too.
- **After:** `erasure` and `privacy`: 18/18 passed.
- **Full API suite:** 102 files passed, 1 skipped; 1012 tests passed, 6 skipped (they need Redis), 0 failed. Only comments and documents changed after it.
- No-database suite: 19 files, 254 passed. Web: 10 files, 33 passed.
- `tsc` (API, tests, web), `eslint` on the changed code, the architecture check and `openapi:check` (no difference): passed.

## Review
Sonnet, read-only, separate context: "Ready with fixes", no defect in the code; it ran no tests.
- **MEDIUM, fixed:** the list of what the export leaves out was incomplete, and said that every raw webhook payload repeats a comment. One that could not be processed does not.
- **LOW, fixed:** the documents spoke of "the same name", but names are matched without accents and capitals.
- **LOW, not changed:** an erasure reads the same rows only to check that the customer exists, so it now also loads the comments and edits. The result is the same; a small query of its own would avoid it.

The corrected wording was not reviewed again.

## Limits
- **The File B change has no automated test.** The web package has no component tests, and the end-to-end tests do not cover the panel. It was checked by reading, type check and lint only, not in a browser.
- **The export does not hold everything stored about a buyer.** What it holds and what stays out is listed in `SECURITY_AND_PRIVACY.md` §5. Whether more must be in it is a question for counsel.
- After an erasure the export shows only the ordered comments, as markers. The link to the others is cut on purpose.
- No screen uses the export route yet; the mark is a field in the JSON package.
