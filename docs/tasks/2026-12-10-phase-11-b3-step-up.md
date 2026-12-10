# Task Record: phase-11-b3-step-up (2026-12-10)

## Task ID, agent identity and role
- Task ID: `phase-11-b3-step-up` (Phase 11 step 11.B.3: O-22 step-up TOTP infrastructure, migration `0043`)
- Agent: Claude (model `claude-opus-5-5`), Claude Code desktop side session started by session `local_116e33c4-76b8-4aa9-a3f0-6252f40f7a97`
- Roles: Implementer. Reviewer: a separate-context AI agent on model Sonnet (OP-5). Not Human Review; the founder reviews the diff (FQ-2, P4: authentication).

## Original request (founder's words, quoted)
- "ok làm theo đề xuất đi" (2026-12-10), after PR #68 was merged: the agent read the O-22 design and proposed the 11.B.3 plan with Q1–Q4.
- "Duyệt theo đề xuất" (2026-12-10): approved with Q1–Q4 as recommended:
  - Q1: infrastructure only now; the real protected actions come with R-13.
  - Q2: issuing a challenge checks the permission and TOTP, not the target's existence.
  - Q3: STP-01, STP-05 and STP-08 are recorded as not `PASS`.
  - Q4: table names `step_up_challenges` and `step_up_failed_verifications`, migration `0043`.

## Task scope
- Migration: `packages/db/migrations/0043_step_up_challenges.sql`; `packages/db/src/cli/verify-migrations.ts` expects `0043` last.
- Code (identity module):
  - new: `domain/step-up.ts`, `application/use-cases/step-up.ts` (`IssueStepUpChallenge`, `StepUpVerifier`), `infrastructure/pg-step-up.repository.ts`, `interface/http/step-up.controller.ts`;
  - changed: `application/ports.ts` (`StepUpRepository`), `application/totp-checker.ts` (`verifyAndConsume`), `identity.module.ts`.
- Generated: `docs/api/openapi.json`, `apps/web/src/lib/api-types.ts`.
- Tests:
  - new: `step-up.test.ts`;
  - changed: `function-privileges.test.ts`, `migration-plan.test.ts`, `migration-0042.test.ts`, `temp-shadowing-runtime.test.ts` (listed below).
- Docs: `TEST_STRATEGY.md`, `DATABASE_DESIGN.md`, `SECURITY_AND_PRIVACY.md`, `API_SPECIFICATION.md`, `EVENT_CATALOG.md`, this record.
- Out of scope:
  - the three protected actions (R-13, carrier resolution);
  - STP-01, STP-05, STP-08;
  - the shared side of the role lock;
  - `HANDOFF.md` and `PROJECT_STATUS.md` (only after asking);
  - any persistent database.

## Granted permissions, gates and resource limits
- The plan above; standing G-SCHEMA (P3) for `0043` on disposable databases only. No commit, push, PR or merge without the founder's permission for each. No `npm run db:*`, no `lsc_dev`, no Docker.
- Work happened in the shared working tree on branch `phase-11/b2-dedicated-roles` (merged into `main`); a new branch is to be created at commit time.

## What changed
1. **Migration 0043.**
   - `step_up_challenges` uses the columns decided in Rounds 25–26, with RLS and a tenant policy.
     - A trigger keeps the binding immutable, lets `attempt_count` grow by one at a time, and lets `consumed_at` be set once.
     - `lsc_app` may update only `attempt_count`, `consumed_at` and `quota_refusal_audited_at`.
   - `step_up_failed_verifications` holds failures only (`WRONG_CODE`, `STEP_ALREADY_USED`).
     - It has a composite foreign key to its challenge, RLS, and SELECT/INSERT grants.
     - It is append-only through the existing `forbid_mutation()` trigger (also for the owner, and on TRUNCATE), with no purge.
   - Times are written from the application clock, so they compare with it.
   - EXECUTE on the new guard function is revoked from PUBLIC.
2. **Policy (D8).** `domain/step-up.ts` holds the code constants:
   - the three protected actions with their permission and target type;
   - one `step_up_policy_id` per action, equal to the action;
   - policy version `SU-1`;
   - limits: 5 minutes per challenge, 5 attempts per challenge, 5 failures per actor and tenant per 15 minutes, 3 new challenges per action per 15 minutes.
3. **`IssueStepUpChallenge`** (`POST /step-up/challenges`).
   - It checks the action, the target type, no operator (O-19), the action's permission and TOTP enabled. It does not check that the target exists (Q2).
   - It locks the actor's `users` row and takes no challenge row lock (D6). An unexpired challenge of the same binding is returned and not counted.
   - Beyond the quota: the first refusal of the window is audited (`auth.step_up.quota_exceeded`, marked on the latest challenge, Round 26). That transaction commits before the refusal is thrown (`429 STEP_UP_QUOTA_EXCEEDED`).
   - The quota marker is written with `SKIP LOCKED`. If a running verification holds that row, this refusal is not audited rather than inverting the lock order. This is an addition found while implementing; Round 26 did not cover it.
   - Every new challenge is audited (`auth.step_up.challenge_issued`).
4. **`StepUpVerifier`.**
   - `run(auth, req, work)` runs the check and `work` in one transaction (D1). `verify(t, …)` is the check alone.
   - Order: lock the challenge row (rank 1), check the binding, consumption, expiry and attempts; lock the `users` row (rank 2); check the actor's failures in the window; count the attempt; check the code with `TotpChecker.verifyAndConsume` (no `mfa:` counter, Round 24; replay state shared with login, D5); consume the challenge.
   - A wrong or used code writes the failure row and `auth.step_up.verification_failed`, the transaction commits, and only then `401 STEP_UP_REQUIRED` is thrown.
   - Every refusal gives the same answer. A rolled-back `work` also rolls back the step and challenge consumption.
5. **`TotpChecker`** gains `verifyAndConsume`. Login MFA and enrolment keep `check` with the counter, unchanged in behaviour.

## Fixes to existing tests (each listed; no rule loosened)
- `function-privileges.test.ts`: lists the new guard function as not executable by the application.
- `migration-plan.test.ts`: there are 43 files; the files after 0040 are 0041–0043; the example later file is `0044_later.sql`.
- `migration-0042.test.ts`: its last run checks that 0042 is applied first, because 0043 may follow. The permission snapshot still compares everything.
- `temp-shadowing-runtime.test.ts` SHD-02: the named list of triggers added after 0040 now includes the three of 0043. Every earlier binding must still be unchanged.

## Actual tests, reviews, CI results and evidence
- `tsc` (API and tests): clean.
- New tests, Windows, disposable PostgreSQL 16.16: `step-up.test.ts` **8/8**.
  - The challenge route.
  - STP-02, plus the rollback case.
  - STP-03 and STP-09.
  - The challenge quota.
  - STP-04, STP-06, STP-07.
- First run: one failure in the test's own assertion (STP-02 had legitimately left a `STEP_ALREADY_USED` failure row). Fixed.
- Related suites rerun: `function-privileges`, `rls`, `migration-plan`, `migration-0041`, `migration-0042`, `auth`, `temp-shadowing-runtime`, all passed.
- **STP-07** is "Executed", not `PASS`: only the two 50-run series were run (same challenge twice, two challenges with one code), plus login × step-up as forced cases in both orders.
- **STP-01, STP-05, STP-08** stay not `PASS` (Q3).

## Local CI
- Two `npm run ci` runs, both exit 0, on the disposable PostgreSQL 16.16 on Windows with the schema at 0043 ("43 recorded … last 0043_step_up_challenges.sql; nothing held"):

| Run | `@lsc/db` | API | web |
|---|---|---|---|
| First, before the review fixes | 283/283 | 735 passed, 6 skipped (Redis); 74 files | 6/6 |
| **Second, after the review fixes** | 283/283 | 735 passed, 6 skipped | 6/6 |

## Reviews
- **AI review** (separate context, model Sonnet, OP-5; read-only; no database tests run). Not Human Review.
- Verdict: **Ready after fixes**. No HIGH finding and no bypass found. It confirmed:
  - commit-then-refuse;
  - rollback of a failing action;
  - binding and replay checks;
  - the races (row lock on the challenge, conditional step consumption, the failure count re-read after the user lock);
  - the lock order without a cycle;
  - unchanged login behaviour;
  - RLS and grants;
  - uniform refusals.
- MEDIUM, fixed:
  - `Retry-After` of the quota is computed from the challenge that frees the slot (the third newest in the window), not from the newest;
  - `consumed_at` is written as `GREATEST(now, issued_at)`, so clock skew between instances cannot turn a correct verification into a CHECK error.
- LOW, fixed or documented:
  - the verifier's comment and SECURITY_AND_PRIVACY say what it does not check: permission, eligibility, operator, target. **Each protected action must re-check these.**
  - SECURITY_AND_PRIVACY also notes that the failure limit is per tenant, that pre-code refusals write no failure row, and that the quota audit can be skipped under contention;
  - `migration-0042.test.ts` asserts the exact list `[0042, 0043]` again instead of "0042 first";
  - API_SPECIFICATION lists every response field.
- LOW, no change:
  - a foreign challenge id is locked for a moment before the binding check is refused. This is milliseconds of contention, and changing it would change the decided lock order.
- The fixes were not reviewed again.

## Errors, warnings, denied actions and stop reasons
- Found while implementing:
  - Issuing (users row, then the latest challenge row) and verification (challenge row, then users row) could take locks in opposite orders.
  - Fixed: issuing never locks a challenge row, and the quota marker uses `SKIP LOCKED`.

## Warning after the merge
- `db:migrate`, `db:seed` or `db:local` on a persistent database would apply 0040 to 0043. Not approved.
- The protected actions must use `StepUpVerifier.run`, or `verify` with commit-then-refuse. They must also re-check the dedicated role's eligibility at action time (O-21, O-37, W-4; carried over from 11.B.2).

## Proposed follow-ups (for the founder; none done by the agent)
1. R-13 with the File B start, and the carrier resolution actions, on this infrastructure (STP-01, STP-05, STP-08; ROL-20, ROL-28 with the shared role lock).
2. The remaining STP-07 series (login × step-up, 50 runs, rolled-back first, overlap counts).

## Never recorded, never fabricated
- No secret, token, TOTP code or credential is recorded here. `docs/evidence/migration-0040/` and `apps/web/next-env.d.ts` were not read or changed. Test counts are from the runs above.
