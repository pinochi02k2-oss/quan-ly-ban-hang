# Task Record: phase-11-b2-dedicated-roles (2026-12-10)

## Task ID, agent identity and role
- Task ID: `phase-11-b2-dedicated-roles` (Phase 11 step 11.B.2: single-role grant and revoke of the dedicated carrier roles, O-20; migration `0042`)
- Agent: Claude (model `claude-opus-5-5`), Claude Code desktop side session started by session `local_116e33c4-76b8-4aa9-a3f0-6252f40f7a97`
- Roles: Implementer. Reviewer: a separate-context AI agent on model Sonnet (OP-5: a different model). Not Human Review; the founder reviews the diff (FQ-2, P4 area: permissions).

## Original request (founder's words, quoted)
- "tiến hành bươcs tiếp theo" (2026-12-10), after PR #67 (11.B.1) was merged: the agent proposed 11.B.2 as the next step of the O-30 order (index, then O-20, then O-22, then R-13), with Q1–Q4.
- "theo đề xuất của em đi" (2026-12-10): the plan approved with Q1 (all four new permissions privileged), Q2 (a reason on `SetMemberRoles` now), Q3 (the exclusive side of the O-21 tenant role lock now), Q4 (ROL-36, system principal audit, as a separate step).

## Task scope
- Migration: `packages/db/migrations/0042_dedicated_carrier_roles.sql`; `packages/db/src/cli/verify-migrations.ts` expects `0042` last.
- Code: `apps/api/src/modules/identity/domain/dedicated-roles.ts` (new), `application/use-cases/dedicated-roles.ts` (new: `GrantMemberRole`, `RevokeMemberRole`, `RevokeOwnDedicatedRole`), `application/use-cases/members.ts` (`SetMemberRoles`), `application/ports.ts`, `infrastructure/pg-members.repository.ts`, `interface/http/members.controller.ts`, `interface/http/auth.controller.ts` (`MeController`), `identity.module.ts`, `shared/domain/permissions.ts`.
- Generated: `docs/api/openapi.json`, `apps/web/src/lib/api-types.ts`.
- Tests: new `dedicated-roles.test.ts`, `migration-0042.test.ts`; changed `rbac.test.ts`, `auth.test.ts`, `operations.test.ts`, `rls.test.ts`, `function-privileges.test.ts`, `migration-plan.test.ts`, `migration-0041.test.ts`, `temp-shadowing-runtime.test.ts` (listed below).
- Docs: `TEST_STRATEGY.md`, `DATABASE_DESIGN.md` (DB-12), `SECURITY_AND_PRIVACY.md`, `API_SPECIFICATION.md`, `EVENT_CATALOG.md`, this record.
- Out of scope: the X-1 roles `order_confirmer` and `order_change_approver` (ROL-30 … 34, 37 … 39; 11.D/11.E), ROL-20 and ROL-28 (need `ResolveCarrierOutcome` or the File B start and the shared side of the role lock), ROL-36 (Z-2, Q4), O-22, R-13, `HANDOFF.md` and `PROJECT_STATUS.md` (only after asking the founder), any persistent database.

## Granted permissions, gates and resource limits
- The plan above; standing G-SCHEMA (P3) for `0042` on disposable databases only.
- No commit, push, PR or merge without the founder's permission for each. No `npm run db:*`, no `lsc_dev`, no Docker.
- Worked in the shared working tree on branch `phase-11/b1-order-index` (content equal to `main` after PR #67); a new branch is to be created at commit time.

## What changed
1. **Migration 0042.**
   - A guard: a role with a dedicated code already in a tenant stops the migration.
   - Four permissions, all privileged (Q1). Three system role templates and their permissions.
   - Two global, read-only catalogue tables, `dedicated_roles` (exclusive group, eligible recipient roles, grantor role) and `dedicated_role_permissions`.
   - Three triggers:
     - on `role_permissions`: a dedicated permission only on its own system role, which holds nothing else (A-1, A-2);
     - on `roles`: the dedicated roles cannot be renamed, made custom or deleted;
     - on `tenant_member_roles`: sets `exclusive_group` (overwrites any supplied value) and, for a dedicated role, requires granted_by = `app_current_user()`, a shop owner of the tenant, not the recipient, and an eligible recipient (O-20, O-17, O-27, O-29, O-31, O-32).
   - Partial unique index `(tenant_id, membership_id, exclusive_group)` (O-34).
   - The roles are created in every existing tenant with no member; new tenants get them through `platform_provision_tenant` (unchanged; it copies the templates).
   - Revocation is not guarded in the database (it only removes a right; cascades also delete rows).
   - EXECUTE on the three new functions is revoked from PUBLIC; none is granted.
2. **Use cases.**
   - `GrantMemberRole` and `RevokeMemberRole` act on the dedicated roles only (`NOT_A_DEDICATED_ROLE` otherwise). They take the existing tenant role lock exclusively (rank 3 of Round 27, Q3), then the member row, and refuse an operator (`OPERATOR_NOT_ALLOWED`).
   - Grant refusals: `GRANTOR_NOT_OWNER`, `SELF_GRANT_NOT_ALLOWED`, `MEMBER_NOT_ACTIVE`, `ROLE_CONFLICT`, `RECIPIENT_NOT_ELIGIBLE`. A unique violation of the new index maps to `ROLE_CONFLICT`.
   - Both are idempotent (`changed: false`, no second audit). They are audited as `membership.role_granted` / `membership.role_revoked` with kind, role, recipient, roles before and after, and reason, and publish `membership.roles_changed`.
   - `RevokeOwnDedicatedRole` (`POST /me/dedicated-roles/revoke`) takes no member id and needs no permission. It is marked `MfaEnrollmentAllowed`, so it works with the restricted token of a member without TOTP (O-38), and it takes the same lock.
3. **`SetMemberRoles` (Q2, Y-3).** The body needs `reason` (3–500 characters), kept in the audit. A dedicated role in the list is refused `DEDICATED_ROLE_NOT_SETTABLE`. The repository deletes only ordinary rows, so the member's dedicated rows keep `granted_at` and `granted_by` whatever the list (ROL-23). The audit's `after` is read back from the database.
4. **Web.** No form changes roles today (the members page only lists them), so only the generated API types changed.

## Fixes to existing tests (each listed; no rule loosened)
- `rbac.test.ts`: the provisioned role list has the three new roles. Its `PUT /members/:id/roles` calls now send a reason.
- `auth.test.ts`, `operations.test.ts`: their role-change calls send a reason. The operations case is still refused for the permission (403), as before.
- `rls.test.ts`: the two new global tables are classified. `function-privileges.test.ts`: the three new trigger functions are listed as not executable by the application.
- `migration-plan.test.ts`: 42 files; plans after 0039 and 0040 list 0041 and 0042; the example later file is `0043_later.sql`.
- `migration-0041.test.ts` (ONE-07): its last step now applies 0041 alone (0042 held for that file), as before.
- `temp-shadowing-runtime.test.ts` SHD-02: "after" applies every pending migration, so 0042's three triggers appeared. The check is now: every binding that existed before is unchanged, and the only additions are exactly those three named triggers. A new trigger must be named on purpose. This is stricter, not looser.

## Actual tests, reviews, CI results and evidence
- `tsc` (API and test configuration): clean.
- New tests, Windows, disposable PostgreSQL 16.16: `dedicated-roles.test.ts` **16/16**, `migration-0042.test.ts` **2/2** (both again inside the second `npm run ci`, after the review fixes).
- ROL-21 printed the winner tally of its 50 runs (each role won some runs). Its overlap counts were not recorded, so it is "Executed", not `PASS`.
- Full API suite before the SHD-02 fix: 726 passed, 1 failed (SHD-02), 6 skipped. After the fix, `temp-shadowing-runtime`, `auth` and `operations`: 85/85.
- Not run: ROL-20, ROL-28 and the other out-of-scope rows; `db:verify-migrations`; Docker; GitHub CI.

## Local CI
- First `npm run ci`: exit 1, one lint error (an unnecessary type assertion in `pg-members.repository.ts`), fixed.
- **Second `npm run ci`, after the review fixes** (lint, arch, typecheck, openapi:check, tests), exit 0: `@lsc/db` 283/283; API 727 passed, 6 skipped (Redis), 73 files (72 passed, 1 skipped), schema at 0042 ("42 recorded … last 0042_dedicated_carrier_roles.sql; nothing held"); web 6/6. Disposable PostgreSQL 16.16 on Windows.

## Reviews
- **AI review** (separate context, model Sonnet, OP-5; read-only; it ran `tsc`, no database tests). Not Human Review.
- Verdict: **Ready after fixes**. It found no privilege-escalation path: custom roles, role renames, `role_permissions` writes, UPDATE of `tenant_member_roles`, `SetMemberRoles`, operators, restricted tokens, cross-tenant and new tenants were checked. It found no test loosened; the SHD-02 change is stricter.
- MEDIUM, kept by design and made visible: eligibility is checked when a role is granted. A member who later loses `order_staff` or `shop_manager` through `SetMemberRoles` keeps the dedicated role; ADR-016 O-21 and W-4 put the re-check at the time of the action, which does not exist yet. Change made: the `membership.roles_changed` audit now lists `dedicatedWithoutEligibility` (tested in ROL-04). **The step that first uses these permissions (R-13 or the carrier resolution) must re-check eligibility at action time.**
- LOW, addressed:
  - the trigger now refuses a recipient that is not an active member (tested);
  - the 0042 comments say "keeps its code and system flag" instead of "renamed";
  - `dedicatedRoleBody` moved to `interface/http/role-schemas.ts` (no controller imports another);
  - `GET /me` no longer documents 400/404;
  - the 0042 hash pins in two tests were updated.
- LOW, no change: SHD-02 matches the new triggers by name; that is acceptable for its purpose.
- The fixes were not reviewed again.

## Errors, warnings, denied actions and stop reasons
- First run of the new tests: the operator case failed because the use case threw before returning a promise; the three `execute` methods are now `async`.

## Warning after the merge
- `npm run db:migrate`, `db:seed` or `db:local` on `lsc_dev` or any persistent database would apply `0040` to `0042`. Not approved.
- After the merge, any client that calls `PUT /members/:id/roles` must send `reason`.

## Proposed follow-ups (for the founder; none done by the agent)
1. ROL-36 (system principal audit, Z-2) as its own step (Q4).
2. O-22 (step-up TOTP), then R-13, in the O-30 order; the shared side of the role lock with `ResolveCarrierOutcome` and the File B start (ROL-20, ROL-28).
3. A web form for role changes with the reason field, when wanted.

## Never recorded, never fabricated
- No secret, token or credential is recorded here. `docs/evidence/migration-0040/` and `apps/web/next-env.d.ts` were not read or changed. Test counts are from the runs above.
