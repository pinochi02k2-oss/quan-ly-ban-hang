# Task Record: phase-11-b5-import-operator-block (2026-12-10)

## Task ID, agent identity and role
- Task ID: `phase-11-b5-import-operator-block` (Phase 11 step 11.B.5: operator block of the transition File B result import, O-36, O-39, O-40, O-42; migration `0045`)
- Agent: Claude (model `claude-opus-5-5`), Claude Code desktop side session started by session `local_116e33c4-76b8-4aa9-a3f0-6252f40f7a97`
- Roles: Implementer. Reviewer: a separate-context AI agent on model Sonnet (OP-5). Not Human Review; the founder reviews the diff (FQ-2).

## Original request (founder's words, quoted)
- "tiếp tục quy trình tiép theo" (2026-12-10): the agent proposed the 11.B.5 plan with Q1–Q5.
- "Duyệt theo đề xuất" (2026-12-10): approved, all as recommended.
  - Q1: OPR-15 in full.
  - Q2: an operator assignment means an active assignment in this shop.
  - Q3: grant and revoke require a reason.
  - Q4: refusals are audited in a fresh transaction.
  - Q5: a re-grant names the shop's latest revoked or expired authorization.

## Task scope
- **Migration:** `packages/db/migrations/0045_import_operator_block.sql`. `verify-migrations.ts` now expects `0045` last.
- **Code:**
  - `operations/application/ports.ts`, `use-cases.ts` (reason, re-grant);
  - `operations/infrastructure/pg-operations.repository.ts`;
  - `operations/interface/http/operations.controller.ts` (`reason` on grant and revoke);
  - `shipping/application/result-import-ports.ts` (`ImportBlockRepository`), `result-import.ts` (the block, refusal audit);
  - `shipping/infrastructure/pg-result-import.repository.ts` (`PgImportBlockRepository`);
  - `shipping/shipping.module.ts`.
- **Generated:** `docs/api/openapi.json`, `apps/web/src/lib/api-types.ts`.
- **Tests:**
  - new: `import-operator-block.test.ts`;
  - changed: `operations.test.ts`, `function-privileges`, `migration-plan`, `migration-0042`, `temp-shadowing-runtime` (listed below).
- **Docs:** `TEST_STRATEGY.md`, `DATABASE_DESIGN.md` (DB-14), `SECURITY_AND_PRIVACY.md`, `EXCEL_EXPORT_SPECIFICATION.md`, `API_SPECIFICATION.md`, `EVENT_CATALOG.md`, this record.
- **Out of scope:**
  - OPR-01 … OPR-03 (dedicated roles, 11.B.2);
  - OPR-05 (no import interface exists);
  - the residual risk of direct writes to `carrier_batch_results` (A1, kept);
  - `HANDOFF.md`, `PROJECT_STATUS.md`;
  - any persistent database;
  - lifting PC-3, which happens on deployment, not in this change.

## Granted permissions, gates and resource limits
- The plan above, and the standing G-SCHEMA (P3) for `0045` on disposable databases only.
- No commit, push, PR or merge without the founder's permission for each.
- No `npm run db:*`, `lsc_dev` or Docker.

## What changed
1. **Migration 0045.**
   - `service_authorizations` gains `grant_reason`, `revoke_reason` and `previous_authorization_id` (composite FK). Old rows keep NULL.
   - A trigger refuses re-activating a revoked authorization, extending `valid_until` by an update, and changing the grant facts. An earlier end and scope changes stay possible, and are serialised.
   - A row trigger on every INSERT, UPDATE and DELETE of `service_authorizations` takes the shop's lock `hashtextextended('svc-auth:' || tenant)` exclusively.
   - A trigger on `carrier_result_imports` takes that lock shared and refuses the row while an effective `shipments.dispatch` authorization exists (O-40).
   - EXECUTE on the three new functions is revoked from PUBLIC.
2. **Plan adjustment, from reading the design and the existing tests.**
   - The plan said "reason required on new grants" by trigger. The design only asks the routes for it (O-42: "this changes both routes"), and OPR-17 tests it through the API. So the reason is enforced by the API, and the database has no reason rule. Fixtures that insert authorizations directly (`world.ts`, SHD) are therefore unchanged.
   - The plan said "no change of valid_until/scopes outside a new grant". The design refuses only *extending* `valid_until`. A scope change is one of the OPR-15 writes to be *serialised*, not refused.
3. **The import.**
   - Its first statement takes the shop's lock shared.
   - An active operator assignment of the caller in this shop (by `users.id`) → `OPERATOR_NOT_ALLOWED`.
   - An effective delegation → `IDENTITY_UNVERIFIED`.
   - An operator actor is refused before anything is read or written.
   - Every refusal is audited as `carrier.import_refused` in its own transaction, then thrown as 403.
4. **Grant and revoke** require `reason` (3–500 characters). A grant names the latest revoked or expired authorization of the shop and is audited `REGRANT`. The revocation audit carries the reason and the scopes.

## Fixes to existing tests (each listed; no rule loosened)
- `operations.test.ts`: its three grant calls and one revoke call send a reason. Every assertion is unchanged; 11/11 passed.
- `function-privileges`: the three new functions are listed.
- `migration-plan`, `migration-0042`: 0045 is added to the counts and the lists; the example later file is `0046_later.sql`.
- `temp-shadowing-runtime` SHD-02: the three new triggers of 0045 are named.

## Actual tests, reviews, CI results and evidence
- **New tests** (Windows, disposable PostgreSQL 16.16): `import-operator-block.test.ts` **9/9**.
  - It covers OPR-04, 06, 07, 08, 09, 10, 11, 12, 13, 14, 15, 16, 17, 18, TRN-05 and TRN-07.
  - **OPR-15:** two series of 50 valid runs, GRANT 1 and REGRANT 49 each. Every run is forced into its order, and that order is shown with `pg_blocking_pids`. The whole series takes 3.3 s, so it stays in the default suite.
  - **OPR-15 forced direct SQL cases**, in both orders: INSERT and UPDATE adding the scope, UPDATE revoking, owner DELETE, and a direct import row against the grant flow. All behaved as the design states.
- **Problems in my own test code, fixed:**
  - Supertest requests are lazy, so the "first" request of a forced run was never sent and the run hung until the timeout. The helpers now send immediately.
  - The OPR-11 email change broke the later member login. The new email is now kept.
  - `undefined` fell back to the default reason, so "no reason" was never sent. It now uses `null`.
- **Related suites passed:** `operations` 11/11; `function-privileges`, `migration-plan`, `migration-0042`, `temp-shadowing-runtime`, `result-import`, `one-live-submission`, `submission-channel` and `cross-tenant` 127/127.

## Local CI
Both runs exited 0 on Windows with the disposable PostgreSQL 16.16 provider, schema at 0045 ("45 recorded … last 0045_import_operator_block.sql; nothing held").

| `npm run ci` run | `@lsc/db` | API | web |
|---|---|---|---|
| First, before the review fixes | 283/283 | 749 passed, 6 skipped (Redis), 76 files | 6/6 |
| **Second, after the review fixes** | 283/283 | 749 passed, 6 skipped | 6/6 |

## Reviews
- **AI review** (separate context, model Sonnet, OP-5; read-only; ran `tsc`, no database tests). Not Human Review.
- **Verdict: Ready after fixes.** It found no HIGH bypass. It confirmed that the app and trigger lock keys are equal, the shared/exclusive modes, no deadlock cycle with the import's later locks, the refusal path (nothing written but the audit), coverage of future-dated authorizations and direct SQL writes, and that no existing test was loosened.
- **MEDIUM, fixed:**
  - The OPR-15 row overclaimed. It now states that the OD-7 late-completion cases are not covered (that path is not built).
  - The re-grant test asserted only "some id". It now asserts the exact predecessor, with a revoked-then-expired and an expired-then-revoked case for the ordering.
  - TRN-07 is now marked "definition only" (the ADR's query, run as written; no shipped script).
- **LOW, fixed:**
  - The grant takes the shop's lock before reading the predecessor, so a concurrent revoke cannot make it stale.
  - The guard also freezes `tenant_id`, and freezes the revocation facts once a row is revoked.
  - The test's order proof now requires a backend waiting on an advisory lock.
  - The app lock key casts `::uuid::text`.
  - OPR-06's status states that an operator without the scope gets a plain 403 with no `carrier.import_refused` record.
- **LOW, accepted, no change:**
  - A member holding `shipments.dispatch` can make many refused imports while a delegation is effective, and each is audited. There is no per-actor dedupe; the API rate limiter applies.
  - TRUNCATE of `service_authorizations` is owner-only and not covered.
- The fixes were not reviewed again. After the fixes: OPR tests 9/9 (one assertion in my new ordering case was wrong and was corrected: it set the expiry to "now − 1 s", which can fall before the revocation it was compared with); `operations` 11/11.

## Warning after the merge
- **Breaking API change:** `POST /service-authorizations` and `.../revoke` need `reason`.
- `db:migrate`, `db:seed` or `db:local` on a persistent database would apply 0040 to 0045. Not approved.
- PC-3 lifts only once this is deployed and its tests pass. For a shop with an effective delegation, it stays blocked for good (O-40).

## Proposed follow-ups (for the founder; none done by the agent)
1. 11.B.6: the File B start.
2. OPR-05, when an import interface exists.

## Never recorded, never fabricated
- No secret or credential is recorded here. `docs/evidence/migration-0040/` and `apps/web/next-env.d.ts` were not read or changed. Test counts are from the runs above.
