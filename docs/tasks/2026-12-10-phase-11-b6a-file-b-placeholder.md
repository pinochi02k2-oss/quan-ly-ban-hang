# Task Record: phase-11-b6a-file-b-placeholder (2026-12-10)

## Task ID, agent identity and role
- Task ID: `phase-11-b6a-file-b-placeholder` (Phase 11 step 11.B.6a, the database foundation of the File B start; migration `0046`)
- Agent: Claude (model `claude-opus-5-5`), Claude Code desktop side session started by session `local_116e33c4-76b8-4aa9-a3f0-6252f40f7a97`
- Roles: Implementer. Reviewer: a separate-context AI agent on model Sonnet (OP-5). Not Human Review; the founder reviews the diff (FQ-2).

## Original request (founder's words, quoted)
- "tiếp tục quy trình tiép theo" (2026-12-10): the agent proposed the 11.B.6 plan with Q1–Q6.
- "Duyệt theo đề xuất" (2026-12-10): approved with every answer as recommended:
  - Q1: split into 6a (database) and 6b (use case), one PR each.
  - Q2: `uncertain_at`, `absence_verified_at` and the R-12 backstop are added in 6a.
  - Q3: the version moves to SUBMITTING at the start.
  - Q4: the start is refused while an effective delegation exists.
  - Q5: an order with a live row refuses the whole start.
  - Q6: the R-13 switch is turned on only in tests.

  Q3–Q6 apply to 6b.

## Task scope
- Migration: `packages/db/migrations/0046_file_b_placeholder_rows.sql`. `verify-migrations.ts` now expects `0046` last.
- Code (status lists only; no new behaviour): `shipping/application/ports.ts` (`ResultStatus`), `shipping/infrastructure/pg-carrier-result.repository.ts` (zod enum), `shipping/application/submit-approved-item.ts` (an item with a placeholder is reported, never sent).
- Tests:
  - new: `file-b-placeholder.test.ts`;
  - changed: `submission-channel.test.ts` (FILE_B fixture), `function-privileges`, `migration-plan`, `migration-0042`, `temp-shadowing-runtime`.
- Docs: `TEST_STRATEGY.md`, `DATABASE_DESIGN.md` (DB-15), this record.
- Out of scope:
  - the use case and route (6b);
  - the import completing placeholders (11.B.7);
  - the R-12 lookup rules (11.B.8);
  - the resolutions (11.B.9);
  - `HANDOFF.md` and `PROJECT_STATUS.md`;
  - any persistent database.

## Granted permissions, gates and resource limits
- The plan above; standing G-SCHEMA (P3) for `0046` on disposable databases only.
- No commit, push, PR or merge without the founder's permission for each. No `npm run db:*`, no `lsc_dev`, no Docker.

## What changed
1. **Statuses and constraints of `carrier_batch_results`.**
   - New status `MANUAL_SUBMITTING`.
   - `carrier_batch_results_import_succeeded` is replaced by `carrier_batch_results_import_status`: `source = 'API' OR status IN ('SUCCEEDED', 'MANUAL_SUBMITTING', 'FAILED_FINAL')`.
   - A MANUAL_SUBMITTING row must be MANUAL_IMPORT and carry `uncertain_at`. The waybill CHECK is unchanged.
2. **R-12 marker.** `uncertain_at` and `absence_verified_at`, with the backstop `status <> 'FAILED_FINAL' OR uncertain_at IS NULL OR absence_verified_at IS NOT NULL`. `uncertain_at` is never cleared or moved. No new update grant: the lookup logic that sets these is 11.B.8.
3. **Placeholder lifecycle.** A placeholder leaves MANUAL_SUBMITTING only for SUCCEEDED. It never becomes FAILED_FINAL (W-2), and no row becomes MANUAL_SUBMITTING after it was written.
4. **Starter backstop.**
   - `file_b_starter_refusal(tenant, version, actor)` refuses a NULL actor, the version's generator (when set; O-43), and anyone who decided on any version of the batch (O-45).
   - It is applied on placeholder inserts, which also need `created_by = app_current_user()` and a FILE_B version, and on setting a version's channel to FILE_B.
   - The function is granted to `lsc_app` because SECURITY INVOKER triggers call it (rule of 0039). The three trigger functions are not granted.
5. **Code.**
   - The new status is accepted where statuses are listed.
   - `SubmitApprovedItem` treats an item with a placeholder as done: it reports the placeholder and calls no carrier.

## Fixes to existing tests (each listed; no rule loosened)
- `submission-channel.test.ts`: its ONE-16 fixture set FILE_B directly as the admin with no acting user. The new backstop refuses that, as intended. It now sets FILE_B with the staff member as the acting user; staff never decided on the batch.
- `function-privileges`: `file_b_starter_refusal` is added to the executable list, with its reason. The three trigger functions are added to the not-executable list.
- `migration-plan`, `migration-0042`: 0046 is added to the counts and lists; the example later file is `0047_later.sql`.
- `temp-shadowing-runtime` SHD-02: the three new triggers are named.

## Actual tests, reviews, CI results and evidence
- New tests (Windows, disposable PostgreSQL 16.16): `file-b-placeholder.test.ts` **4/4**. Database side of ONE-21, ONE-14, ONE-35, ONE-36 and ONE-45:
  - the placeholder shape and the per-order index;
  - `SubmitApprovedItem` reports a placeholder and makes no call;
  - the lifecycle;
  - the R-12 backstop;
  - the starter backstop, on the triggers and on the function.
- Related suites: `submission-channel`, `function-privileges`, `migration-plan`, `migration-0042`, `temp-shadowing-runtime`, `submission`, `one-live-submission`. All 129 tests passed, together with the new file.
- In my own test draft, an insert of a duplicate decision was swallowed by a `catch`. It proved nothing and was removed; the whole-batch rule is checked on the function itself.

## Local CI
Both runs exited 0, schema at 0046 ("46 recorded … last 0046_file_b_placeholder_rows.sql; nothing held"), on Windows with the disposable PostgreSQL 16.16.

| `npm run ci` run | `@lsc/db` | API | web |
|---|---|---|---|
| First, before the review fixes | 283/283 | 753 passed, 6 skipped (Redis), 77 files | 6/6 |
| **Second, after the review fixes** | 283/283 | 753 passed, 6 skipped | 6/6 |

The OpenAPI document is unchanged.

## Reviews
- **AI review** (separate context, model Sonnet, OP-5; read-only; ran no tests and no `tsc`). Not Human Review.
- **Verdict: Ready after fixes.** No HIGH finding. The review confirmed:
  - the dropped constraint names exist, and existing rows satisfy the new CHECKs;
  - the interplay with the 0027 DB-4/DB-6 guard and with the 0041 index;
  - the trigger order (the 0044 channel guard reads `FOR SHARE` first);
  - the lifecycle and starter backstop logic: O-43 substitutes nothing for a NULL `generated_by`; O-45 covers every decision of the batch, rejections included;
  - the EXECUTE grant;
  - the dispatch lists;
  - the fixture change in `submission-channel.test.ts` loosens nothing.
- **MEDIUM, fixed:**
  - The web status label map (`apps/web/src/app/app/batches/[id]/review-table.tsx`) now has `MANUAL_SUBMITTING`.
  - `absence_verified_at` is frozen once set, like `uncertain_at`, and a test checks it.
  - The UPDATE grant for these two columns is left to 11.B.8, which first needs it. This is now stated in the migration header.
- **LOW, fixed:**
  - the dispatch comment;
  - the status list in DATABASE_DESIGN;
  - the TEST_STRATEGY status text: the "11.B.8" clause now appears only on ONE-14.
- **LOW, not changed: residual risk, for the founder to know.** `lsc_app` may INSERT a `MANUAL_IMPORT` row directly with status `FAILED_FINAL` and no `uncertain_at`. Such a row is not live, so it would not count in the per-order index. ADR-016 allows `FAILED_FINAL` for that source (§3.3). Forbidding it (for example `source = 'API' OR status <> 'FAILED_FINAL' OR absence_verified_at IS NOT NULL`) would be stricter than the ADR and needs a decision. It is the same class of risk as the accepted A1: direct writes by the application role outside its use cases.
- **LOW, noted for 6b:**
  - 6b must set `app.user_id` in its transaction before setting the channel.
  - The placeholder trigger re-checks the deciders on every insert, so a decision made after the channel was set is still caught.
- The fixes were not reviewed again.

## Warning after the merge
- `db:migrate`, `db:seed` or `db:local` on a persistent database would apply 0040 to 0046. Not approved.

## Proposed follow-ups (for the founder; none done by the agent)
1. 11.B.6b: `StartFileBSubmission` on this foundation.

## Never recorded, never fabricated
- No secret or credential is recorded here. `docs/evidence/migration-0040/` and `apps/web/next-env.d.ts` were not read or changed. Test counts are from the runs above.
