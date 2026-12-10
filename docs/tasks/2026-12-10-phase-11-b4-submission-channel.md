# Task Record: phase-11-b4-submission-channel (2026-12-10)

## Task ID, agent identity and role
- Task ID: `phase-11-b4-submission-channel` (Phase 11 step 11.B.4, the first sub-step of R-13: submission channel, R-13 switch, immutable decision history; migration `0044`)
- Agent: Claude (model `claude-opus-5-5`), Claude Code desktop side session started by session `local_116e33c4-76b8-4aa9-a3f0-6252f40f7a97`
- Roles: Implementer. Reviewer: a separate-context AI agent on model Sonnet (OP-5). Not Human Review; the founder reviews the diff (FQ-2).

## Original request (founder's words, quoted)
- "tiếp tục quy trình tiép theo" (2026-12-10): the agent proposed splitting R-13 into 11.B.4 … 11.B.9 and a detailed plan for 11.B.4, with Q1–Q4.
- "Duyệt theo đề xuất" (2026-12-10): approved with every answer as recommended.
  - **Q1:** the breakdown and its order: 11.B.4 channel; 11.B.5 operator block of the old import; 11.B.6 File B start; 11.B.7 import completing placeholders; 11.B.8 R-12; 11.B.9 resolutions.
  - **Q2:** a dormant switch. It is a code constant `false`, pinned by TRN-06; tests turn it on through the provider.
  - **Q3:** the decision-history triggers are added now.
  - **Q4:** 11.B.5 comes before the File B start.

## Task scope
- **Migration:** `packages/db/migrations/0044_submission_channel.sql`. `packages/db/src/cli/verify-migrations.ts` now expects `0044` as the last migration.
- **Code:**
  - `exports/application/r13-switch.ts` (new);
  - `exports/application/submission-gate.ts` (`claimApiChannel`, `importRefusedByChannel`);
  - `exports/application/ports.ts`, `exports/infrastructure/pg-export.repository.ts` (`submissionChannel`, `setSubmissionChannel`, `versionHasResultsOfSource`);
  - `exports/exports.module.ts`;
  - `shipping/application/dispatch.ts`, `shipping/application/result-import.ts`.
- **Generated:** `apps/web/src/lib/api-types.ts`, regenerated with no change.
- **Tests:**
  - new: `submission-channel.test.ts`;
  - changed: `function-privileges`, `migration-plan`, `migration-0042`, `temp-shadowing-runtime` (listed below).
- **Docs:** `TEST_STRATEGY.md`, `DATABASE_DESIGN.md` (DB-13), `ORDER_APPROVAL_WORKFLOW.md`, `EXCEL_EXPORT_SPECIFICATION.md`, `API_SPECIFICATION.md`, this record.
- **Out of scope:**
  - setting `FILE_B` (the File B start, 11.B.6);
  - what an import does to a FILE_B version (11.B.7);
  - whether an import into a NULL-channel version stays allowed once R-13 is on. **This is open and decided with 11.B.7.**
  - switching R-13 on (PC-5);
  - `HANDOFF.md` and `PROJECT_STATUS.md`;
  - any persistent database.

## Granted permissions, gates and resource limits
- The plan above, and the standing G-SCHEMA (P3) for `0044` on disposable databases only.
- No commit, push, PR or merge without the founder's permission for each.
- No `npm run db:*`, no `lsc_dev`, no Docker.

## What changed
1. **Migration 0044.**
   - `order_export_versions.submission_channel` (NULL/API/FILE_B). It is granted to `lsc_app` for update.
   - A trigger enforces the channel:
     - a version is born NULL;
     - the channel is set once and never changes;
     - it is refused on a version that already holds rows of the other source.
   - A trigger on `carrier_batch_results` insert: the row's `source` must match the channel. NULL accepts both.
   - `forbid_mutation` triggers on `approval_decisions`, `approval_items` and `approval_invalidations` refuse UPDATE, DELETE and TRUNCATE, for the owner too.
   - EXECUTE on the two new functions is revoked from PUBLIC.
2. **The switch.** `R13_SWITCHED_ON = false` and the `R13Switch` provider. Production never writes it.
3. **Channel rules, only while the switch is on.**
   - **Dispatch:** after `beginSubmission`, in the same transaction, `claimApiChannel` sets `API`. It refuses `VERSION_CHANNEL_FILE_B` for a FILE_B version or one holding imported rows; the status change then rolls back.
   - **Import:** refuses `VERSION_CHANNEL_API` for an API version.
4. **Version views** now carry `submissionChannel`.

## Fixes to existing tests (each listed; no rule loosened)
- `function-privileges`: the two new functions are listed.
- `migration-plan`: the counts and the list of files after 0040 include 0044; the example later file is now `0045_later.sql`.
- `migration-0042`: the exact list of applied files now ends with 0044.
- `temp-shadowing-runtime` SHD-02: the named list of triggers added after 0040 now includes the eight of 0044, and earlier bindings are still required unchanged.

## Actual tests, reviews, CI results and evidence
- **First setup run:** migration 0044 failed with "syntax error at end of input". The cause was a `CASE … WHEN … THEN` inside a PL/pgSQL `IF` condition, which ends the condition early. Fixed by computing the expected source into a variable first.
- **New tests** (Windows, disposable PostgreSQL 16.16): `submission-channel.test.ts` **5/5**. It covers TRN-06, TRN-02, ONE-16 (API half), the database rules, and the history triggers.
  - The first run had one wrong assertion in the test: the scenario's version is PARTIALLY_APPROVED. The test now compares the status before and after. Fixed.
- **Related suites:** `function-privileges`, `migration-plan`, `migration-0042`, `temp-shadowing-runtime` and `rls` passed.
- **ONE-16** is partly executed; the FILE_B half waits for 11.B.6. **TRN-02 and TRN-06 are ✅ locally.**
- **A formatting mistake during the work:** running prettier with its default config reformatted `exports.module.ts`. The file was restored from HEAD and only the intended three lines were re-applied (the diff shows 3 insertions, 1 deletion).

## Local CI
Both runs exited 0, schema at 0044 ("44 recorded … last 0044_submission_channel.sql; nothing held"), Windows, disposable PostgreSQL 16.16.

| `npm run ci` run | `@lsc/db` | API | web |
|---|---|---|---|
| First, before the review fixes | 283/283 | 740 passed, 6 skipped (Redis), 75 files | 6/6 |
| **Second, after the review fixes** | 283/283 | 740 passed, 6 skipped | 6/6 |

## Reviews
- **AI review** (separate context, model Sonnet, OP-5; read-only; ran `tsc`, no database tests). Not Human Review.
- **Verdict: Ready after fixes.** With the switch off it found no behaviour change; the only visible difference is the additive `submissionChannel: null` in version views. It found no loosened test and no existing path that writes the approval tables.
- **MEDIUM, fixed: a race in the import.** The channel was checked before the version lock. A concurrent dispatch claiming `API` would then have made the import fail with a 500 from the 0044 trigger, not a 409. Change: the import re-checks under the version lock taken by `beginSubmission`. The early unlocked check stays, for the precise answer when nothing would match.
- **LOW, fixed:**
  - The insert trigger on `carrier_batch_results` reads the channel `FOR SHARE`.
  - The migration comment now states that the channel is set and rows are inserted only under the version lock. The File B start (11.B.6) must do the same.
  - The `r13-switch.ts` comment named a test file that does not exist.
  - TRN-06 no longer asserts `false` first: the gate check itself decides, so the constant may become true only when every gate row is ✅.
- **Not changed:** `R13Switch.on` is a public field that production never writes. This is a convention, as the comment says.
- The fixes were not reviewed again.

## Warning after the merge
- `db:migrate`, `db:seed` or `db:local` on a persistent database would apply 0040 to 0044. Not approved.
- R-13 stays off. Turning it on is a reviewed code change, and TRN-06 blocks it while any gate test is not ✅.

## Proposed follow-ups (for the founder; none done by the agent)
1. 11.B.5: the operator block of the old import (O-36, O-40, O-42).
2. In 11.B.7: decide whether an import into a NULL-channel version stays allowed once R-13 is on.

## Never recorded, never fabricated
- No secret or credential is recorded here. `docs/evidence/migration-0040/` and `apps/web/next-env.d.ts` were not read or changed. Test counts are from the runs above.
