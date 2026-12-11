# Task Record: phase-11-b7-file-b-import (2026-12-11)

## Task ID, agent identity and role
- Task ID: `phase-11-b7-file-b-import` (Phase 11 step 11.B.7: the File B result import completes placeholders, with the late path of OD-7; migration `0047`)
- Agent: Claude (model `claude-opus-5-5`), Claude Code desktop side session started by session `local_116e33c4-76b8-4aa9-a3f0-6252f40f7a97`
- Roles: Implementer. Reviewer: a separate-context AI agent on model Sonnet (OP-5). Not Human Review; the founder reviews the diff (FQ-2).

## Original request (founder's words, quoted)
- "Trình kế hoạch 11.B.7", then "Duyệt theo đề xuất" (2026-12-11), with every question answered as recommended:
  - Q1: with R-13 on, an import into a version with no channel is refused `VERSION_CHANNEL_NOT_FILE_B`; File B must be started first.
  - Q2: the current SUBMITTING version becomes SUBMITTED when no placeholder is left, and otherwise stays SUBMITTING. A STALE or SUPERSEDED version is unchanged.
  - Q3: migration 0047 adds `completed_import_id`; a placeholder leaves MANUAL_SUBMITTING only with it, and the resolution path comes in 11.B.9.
  - Q4: the OD-8 warning is not part of 11.B.7.
  - Q5: one PR.

## Task scope
- Migration: `packages/db/migrations/0047_file_b_completion.sql`. `verify-migrations.ts` now expects `0047` last.
- Code:
  - `ImportCarrierResults` (completion path);
  - `CarrierResultRepository.placeholdersForVersion` and `completePlaceholder`;
  - `SubmissionGate.versionState` (lock and channel) and `r13On`;
  - the worker's `carrier.item_succeeded` handler (late result: the post-submission COD check);
  - the controller doc.
- Tests:
  - new: `file-b-import.test.ts`;
  - changed: `submission-channel`, `file-b-placeholder`, `function-privileges`, `migration-plan`, `migration-0042`, `temp-shadowing-runtime`.
- Docs: `EXCEL_EXPORT_SPECIFICATION.md` §7, `API_SPECIFICATION.md`, `DATABASE_DESIGN.md`, `EVENT_CATALOG.md`, `TEST_STRATEGY.md`, this record. The OpenAPI document and the web API types were regenerated; neither changed.
- The `HANDOFF.md` commit of 11.B.6b (`e3f4307`) is on this branch already.
- Out of scope:
  - the R-13 switch;
  - `ResolveCarrierOutcome` and ABSENT (11.B.9);
  - R-12 lookups (11.B.8);
  - the OD-8 warning;
  - any persistent database.

## Granted permissions, gates and resource limits
- The plan above; standing G-SCHEMA for `0047` on disposable databases only.
- No commit, push, PR or merge without the founder's permission for each. No `npm run db:*`, no `lsc_dev`, no Docker.

## What changed
1. **Migration 0047.**
   - New column `completed_import_id`, with a composite foreign key to `carrier_result_imports`. It is allowed only on a `MANUAL_IMPORT` row that is SUCCEEDED.
   - Trigger `carrier_batch_results_completion_guard`:
     - a placeholder leaves MANUAL_SUBMITTING only with an import of its own version;
     - the column is set only in that move and never changed.
   - Column grant: UPDATE on `completed_import_id` to `lsc_app`.
2. **The import while R-13 is on.**
   - **Kept:** the permission, O-36, O-39, O-40 with MT-1, and the same-file check.
   - **Channel first:**
     - API → `VERSION_CHANNEL_API`;
     - no channel → `VERSION_CHANNEL_NOT_FILE_B` (Q1);
     - FILE_B → the completion path.
3. **Completion path (OD-7 A).**
   - **Not checked:** the version being current, the decision being effective, the importable status.
   - **Locks:** the version row, then the placeholders by id.
   - **Carrier:** the file's carrier must be the one named at the start (`CARRIER_CODE_MISMATCH`).
   - **Each line:**
     - unknown reference → `UNKNOWN_ORDER_REF`;
     - duplicate → `DUPLICATE_IN_FILE`;
     - no placeholder → `ALREADY_SUBMITTED` (the item is done) or `NOT_APPROVED`;
     - waybill already used → `WAYBILL_IN_USE`;
     - otherwise `MATCHED`.
   - **Writes:**
     1. The file and the import are written first.
     2. Each match completes its placeholder: SUCCEEDED, waybill, `cod_accepted`, `CARRIER_COD_MISMATCH` when the COD differs, and `completed_import_id`.
     3. One `carrier.item_succeeded` event per match, with `orderId` and `late`.
   - **Version status (Q2):** the current SUBMITTING version becomes SUBMITTED when no placeholder is left.
   - **Audit:** `shipping.results_imported` with `path: FILE_B_COMPLETION`, `stillWaiting` and `approvalEffective`.
4. **Worker.** For a late result, the `carrier.item_succeeded` handler runs `CheckPostSubmissionChange` after creating the shipment (OD-7 (5), O-07).
5. **While R-13 is off,** the import is unchanged (TRN-01; the existing import suites pass).

## Fixes to existing tests (each listed; no rule loosened)
- `submission-channel.test.ts` ONE-16:
  - With R-13 on, the channel is now checked before the status, so the SUBMITTING API version answers `VERSION_CHANNEL_API` (it answered `VERSION_NOT_IMPORTABLE` before).
  - The "version with rows imported while its channel was NULL" fixture now imports with the switch off (the transition case), because an import into a NULL-channel version is refused while it is on.
- `file-b-placeholder.test.ts`: the direct move of a placeholder to SUCCEEDED is now refused without an import (asserted), then done with an import of the same version.
- Catalogue tests (`function-privileges`, `migration-plan`, `migration-0042`, SHD-02): 0047 and its trigger added.

## Actual tests, reviews, CI results and evidence
- **New tests** (Windows, disposable PostgreSQL 16.16, R-13 on in this file only): `file-b-import.test.ts` **5/5**. It covers:
  - partial completion, a later file, the same file again, `ALREADY_SUBMITTED`, `WAYBILL_IN_USE` and `NOT_APPROVED`, a COD mismatch, and SUBMITTED at the end;
  - Q1 and the carrier mismatch;
  - a late result after a regeneration (version not current), with an audit saying the approval is not effective, the version status unchanged, and the post-submission COD check opening one exception;
  - the 0047 database rules;
  - MT-1 blocking and then allowing.
- `submission-channel.test.ts` passes with the fixes above.
- **Catalogue statuses** in `TEST_STRATEGY.md`, all **partly executed**, with what is missing:
  - ONE-22: `ResolveCarrierOutcome` and ABSENT wait for 11.B.9.
  - ONE-15: the database part only.
  - ONE-73: an invalidated approval was not built. A SUBMITTING version cannot become STALE or SUPERSEDED under the 0028 transitions, so "late" in practice means not current or not effective.
  - ONE-74: concurrent imports or a concurrent regeneration were not forced.

## Local CI
- **First run: exit 0.** db 283/283; API 771 passed, 6 skipped (Redis), 79 files; web 6/6.
- **Second run, after the review fixes: exit 0.** db 283/283; API 771 passed, 6 skipped, 79 files; web 6/6.
- `npm run openapi:check`: up to date. `npm run api-types -w @lsc/web`: no change to `apps/web/src/lib/api-types.ts`. This is the GitHub step that local CI does not run.
- `file-b-import.test.ts` is 5/5.

## Reviews
- **AI review** (separate context, model Sonnet, OP-5; read-only; ran no tests). Not Human Review.
- **Verdict: Ready after fixes.** No HIGH finding.
- **The review confirmed:**
  - the old path is unchanged while R-13 is off;
  - the trigger firing order against the 0027, 0044 and 0046 guards;
  - RLS and the grants inside the SECURITY INVOKER trigger;
  - no other code path leaves MANUAL_SUBMITTING;
  - the import rows are consistent (`result_id`, the outcome CHECK, the counts);
  - OD-7 conditions (1) to (5);
  - the COD handling;
  - the lock order: the import never locks the batch, so it does not invert the File B start's batch-then-version order;
  - the test statuses do not overclaim.
- **Fixed (MEDIUM):** the 0047 trigger now also requires the completing import to hold a MATCHED line for that row with the same waybill. The evidence "completed by import N" can no longer be false. The 6a fixture writes such a line, and a test checks the refusal.
- **Fixed (LOW):**
  - The same-file check is repeated under the version lock, so a concurrent identical upload gets 409 `FILE_ALREADY_IMPORTED`, not a 500.
  - `ALREADY_SUBMITTED` now counts only SUCCEEDED rows.
  - The expected carrier is read from every row of the version, so it also holds when no placeholder is left.
  - The old path's channel checks, unreachable while R-13 is on, are commented.
  - The ONE-22 test adds a `DUPLICATE_IN_FILE` line.
- **Stated, not changed:** in the completion path a line refused for review writes no `shipping.import_row_refused` audit row. The old path writes one for ORDER_ALREADY_SUBMITTED. A FILE_B version cannot have that case, because its orders were checked at the start (Q5).
- The fixes were not reviewed again.

## Proposed follow-ups (for the founder; none done by the agent)
1. 11.B.8: the R-12 marking and lookup rules (and the UPDATE grant on `uncertain_at` and `absence_verified_at`).
2. A forced concurrency test of two imports completing the same placeholder (ONE-74).
3. The OD-8 operational warning (Q4).

## Never recorded, never fabricated
- No secret or credential is recorded here. `docs/evidence/migration-0040/` and `apps/web/next-env.d.ts` were not read or changed. Test counts are from the runs above.
