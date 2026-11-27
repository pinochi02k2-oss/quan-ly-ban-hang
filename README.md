# LSC — Livestream Commerce Operating Platform

Multi-tenant SaaS for Vietnamese livestream sellers. The spec is [docs/DISCOVERY_AND_ARCHITECTURE.md](docs/DISCOVERY_AND_ARCHITECTURE.md); progress is in [docs/phase-0/PHASE_0_REPORT.md](docs/phase-0/PHASE_0_REPORT.md).

## Quick start (Windows / macOS / Linux, Node ≥ 24)

```sh
npm install
cp .env.example .env        # then replace the placeholder secrets (generator commands inside)
npm run db:local            # terminal 1: PostgreSQL without Docker (or: docker compose up -d)
npm run db:migrate
npm run db:seed             # demo tenants; generated passwords -> .seed-credentials.local.json (git-ignored)
npm run dev                 # API on http://localhost:3000
npm run worker              # optional: outbox relay
```

## Checks
```sh
npm run ci                  # lint + typecheck + all tests (starts its own throwaway PostgreSQL)
npm run audit:verify -- --tenant demo-a
```
Set `TEST_DATABASE_ADMIN_URL` to run tests against an existing PostgreSQL server instead (CI does this).

## Layout
- `packages/db` — SQL migrations (tenancy, RBAC, RLS, audit chain, outbox), migration runner, local Postgres.
- `apps/api` — NestJS API, outbox worker, platform CLIs (`src/cli`), tests (`test/`).

## Rules that CI enforces
- Every route declares its tenant scope (`@Public`, `@SelfScoped`, `@TenantCollection`, `@TenantResource`). The cross-tenant suite fails on undeclared routes, and on any route that returns, leaks or changes another tenant's data.
- Application code reaches PostgreSQL only through `Db.withTenant()` (ESLint rule). The runtime DB role cannot bypass RLS.
- No real carrier, Meta, TikTok or bank credentials anywhere in the repository.
