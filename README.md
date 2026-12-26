# LSC — Livestream Commerce Operating Platform

Multi-tenant SaaS for Vietnamese livestream sellers. - **Spec:** [docs/DISCOVERY_AND_ARCHITECTURE_ASSESSMENT_v2.md](docs/DISCOVERY_AND_ARCHITECTURE_ASSESSMENT_v2.md), approved 2026-11-27.
- **Progress and gates:** [PROJECT_STATUS.md](PROJECT_STATUS.md).
- **Operations and runbooks:** [docs/DEPLOYMENT_AND_OPERATIONS.md](docs/DEPLOYMENT_AND_OPERATIONS.md).
- **Not deployed anywhere:** every external integration is a simulator (ADR-010).

## Quick start (Windows / macOS / Linux, Node ≥ 24)

```sh
npm install
cp .env.example .env        # then replace the placeholder secrets (generator commands inside)
npm run db:local            # terminal 1: PostgreSQL without Docker (or: docker compose up -d)
npm run db:provision-role   # creates the role lsc_app (needs a superuser DATABASE_ADMIN_URL); db:migrate refuses without it
npm run db:migrate:status   # read-only report
# `npm run db:migrate` refuses while the held migration 0040 is pending (ADR-018, Accepted); with the option
# --stop-before-held it stops at 0039 (the npm form `-- -- --stop-before-held` was not run). `db:seed` calls
# db:migrate and is refused for the same reason until the founder decides about 0040. 0040 is not applied by any option.
npm run db:seed             # demo tenants; generated passwords -> .seed-credentials.local.json (git-ignored)
npm run dev                 # API on http://localhost:3000
npm run worker              # optional: outbox relay
```

## Checks
```sh
npm run ci                  # lint + typecheck + all tests (starts its own throwaway PostgreSQL)
npm run audit:verify -- --tenant demo-a   # chain + anchors (ADR-015)
```

## Operator commands
```sh
npm run audit:anchor -- [--tenant <slug>]                     # anchor the audit head (ADR-015)
npm run keys -- rotate|rewrap|reencrypt --tenant <slug>      # data keys (ADR-014)
npm run exports:recheck -- [--tenant <slug>]                  # compare every version that is not sent yet with the live data again
npm run queue:dead -- --tenant <shop id>                      # list the dead events of a shop
npm run queue:replay -- --tenant <shop id> --event <id> --actor <user id> --reason "<text>"   # replay one (audited)
```
See the runbooks in [DEPLOYMENT_AND_OPERATIONS §9](docs/DEPLOYMENT_AND_OPERATIONS.md).
Set `TEST_DATABASE_ADMIN_URL` to run tests against an existing PostgreSQL server instead (CI does this).

## Layout
- `packages/db` — SQL migrations (tenancy, RBAC, RLS, audit chain, outbox), migration runner, local Postgres.
- `apps/api` — NestJS API, outbox worker, platform CLIs (`src/cli`), tests (`test/`, load tests in `test/load/`).
- `apps/web` — Next.js web app (Vietnamese UI), Playwright E2E tests.
- `docs` — specifications, ADRs, phase reports.

## Rules that CI enforces
- Every route declares its tenant scope (`@Public`, `@SelfScoped`, `@TenantCollection`, `@TenantResource`). The cross-tenant suite fails on undeclared routes, and on any route that returns, leaks or changes another tenant's data.
- Application code reaches PostgreSQL only through `Db.withTenant()` (ESLint rule). The runtime DB role cannot bypass RLS.
- No real carrier, Meta, TikTok or bank credentials anywhere in the repository.
