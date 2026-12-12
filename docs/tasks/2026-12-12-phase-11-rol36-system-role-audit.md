# Task Record — ROL-36: audit of role changes made by the system (Z-2)

## Founder decision
- Plan approved 2026-12-12 ("Duyệt theo đề xuất", Q1–Q4): one SQL helper for the three paths; keep `membership.created` beside the new event; a static test for future migrations; then STP-08, `PROJECT_STATUS.md`, and one `HANDOFF.md` update.

## What changed
- Migration `0054_system_role_change_audit.sql`: `system_role_change_audit()` (known principals `system:provisioning`, `system:seed`, `system:migration`; reason codes `TENANT_PROVISIONED`, `PLATFORM_MEMBER_ADDED`, `SEED`, `MIGRATION_<name>`, only the pairs that belong together; a source of 1–200 characters; `actor_user_id` NULL; action `membership.roles_changed`; `EXECUTE` revoked from PUBLIC). `platform_provision_tenant` calls it for the owner's role and its `tenant.provisioned` event now also carries the principal and reason code.
- `addMember` calls the helper (default `PLATFORM_MEMBER_ADDED`; the seed passes `SEED` and its run id) and keeps the `membership.created` event. A database without the helper is refused unless the caller says `schemaBefore0054` (only `migration-0042.test.ts` and the pre-remediation world of `temp-shadowing-runtime.test.ts`, which build an older schema on purpose).
- Tests: `system-role-audit.test.ts` (4) and `system-role-audit-static.test.ts` (3). Inventories moved to 0054 (`migration-plan.test.ts`, `migration-0042.test.ts`, `verify-migrations.ts`, `function-privileges.test.ts`).
- Docs: ADR-016 §3.6 note, TEST_STRATEGY ROL-36 ✅, DATABASE_DESIGN DB-18. No route, so no OpenAPI change.

## Limits (stated, not hidden)
- Role changes before 0054 (0006, 0009, 0010, 0042) are not back-filled (ADR-016 §3.6).
- Only the roles of members are covered, not the permissions of roles (for example migration 0053).
- The seed CLI itself was not run (it needs a persistent database; it calls the same `addMember`).
- The static check reads text; it does not prove what a migration does at run time, and it misses dynamic SQL and cascade deletes from `tenant_members` or `roles`. No real migration calls the helper yet: the migration path is shown only by calling it with an invented name.
- `addMember` is not atomic when the caller passes a pool (the seed wraps it in a transaction).
- The migration changes a platform function: the whole suite that opens tenants ran again.

## Gate
- ROL-36 ✅: 71 rows, 66 ✅, 5 open (ONE-06, 13, 18, 22, STP-08).

## Local CI
- `npm run ci` exit 0 (db 283, API 864 passed with 6 skipped, web 6), run again after the review fixes (also exit 0). The first run failed two suites that build a schema older than 0054 on purpose and called `addMember`: fixed with the explicit `schemaBefore0054` option, nothing loosened.

## Reviews
- Separate-context review (Sonnet): "Not ready" (no HIGH). Fixed: a NULL principal, reason code, tenant or membership slipped through the guard of `system_role_change_audit` (now refused, with tests); the silent skip of the audit on an older schema became an explicit option; the static regex now sees `MERGE`, `ONLY`, quoted names and `TRUNCATE`; the migration-path claim in TEST_STRATEGY is stated as shown only with an invented name. Not changed: `addMember` is atomic only inside the caller's transaction; the static check still misses dynamic SQL and cascade deletes.
