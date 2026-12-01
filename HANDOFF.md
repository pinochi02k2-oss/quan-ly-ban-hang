# HANDOFF — LSC (2026-11-30)

Multi-tenant livestream commerce platform for Vietnamese sellers. Not deployed; every external integration is a simulator. Details: `PROJECT_STATUS.md`, rules: `CLAUDE.md`.

## Tech stack
- Node ≥ 24, TypeScript strict, npm workspaces: `apps/api`, `apps/web`, `packages/db`
- API: NestJS 12, Zod, `pg`, BullMQ/Redis, pino, OpenTelemetry
- Database: PostgreSQL with RLS; CI uses 16, local embedded default is 19.0
- Web: Next.js 16, React 19 (Vietnamese UI)
- Tests/CI: Vitest 5, Playwright, Stryker, GitHub Actions, gitleaks

## Done (Phases 5–10 Part A accepted)
- Tenancy, RBAC, 2FA, hash-chained audit, outbox
- Catalog, customers, orders, stock, payment ledger, reconciliation, VietQR
- Livestream comments, parser, review queue
- Excel export, approval gate, shipping (simulator only), COD remittance
- AI proposals, messaging, risk, follow-ups, dashboard, plans
- Envelope encryption, data privacy, load/recovery/restore tests

## Recently fixed
Committed (CI #119 green at `197f266`):
- `0039`: PUBLIC could execute database functions
- Flaky outbox tests: own database
- Gitleaks false positive: narrow allowlist

`16ba255` (docs), `58c70c9`, `e087aea` (docs), `580a810` (docs) and `366ef1f` are pushed. CI #121 green at `366ef1f` (2026-12-01): 4/4 jobs — verify (API 487/487, Web 6/6, secret scan: no leaks), e2e (pass), load (5/5), mutation (pass).

**In `58c70c9`:**
- `0040`: temporary tables or types could bypass database guards (approval, COD, redaction, audit hash, RLS session functions). Fixed with `public.`, `search_path` and a qualified cast
- `temp-shadowing.test.ts`, `support/migrate-with-lock.ts`, `isolated-database.ts`, `TEST_STRATEGY.md`, `PROJECT_STATUS.md`, `HANDOFF.md`
- On PostgreSQL 16.16, before the last corrections: full suite API 470 passed, 6 skipped (Redis), web 6/6; lint, arch, typecheck, `openapi:check` pass
- After correcting one test title, comments and documents (`0040` unchanged): `temp-shadowing.test.ts` and `outbox.test.ts` 68/68, lint and typecheck pass. The full suite was not rerun
- PostgreSQL 19 and `db:verify-migrations` not run (CI runs neither). `0040` is not applied to any persistent database
- Current SQL reviewed from the source by a fresh agent of the same model: PASS WITH CONDITIONS, nothing executed by the reviewer. No human review
- **Open, H1 (HIGH):** `0040` does not cover the application's own unqualified queries; a temporary object can outlive a request on a pooled connection. The application's pool is not tested

**In `366ef1f`:** migration runner fixes
- F1: the runner sets `search_path = public, pg_temp`; a schema ahead of `public` made it start over from `0001`
- F2: `db:migrate` no longer rewrites the `lsc_app` password; use `db:reset-app-password`. Operational change: ADR-017 (Proposed), awaiting founder acceptance
- F13: the stale-name check of `db:verify-migrations` now works
- Tests MIG-01..11 (6 failed before the fixes) pass locally. CI #121: API 487/487; individual MIG-08 execution on Linux not verified from job logs (logs not opened).
- `db:verify-migrations` passes on 16.16 and 19.0 (empty database only; no upgrade or shadowing test on 19)

Note: the shadowing test fails on non-16 servers; set `LSC_EMBEDDED_PG_BIN_DIR` locally. Leave `apps/web/next-env.d.ts` unstaged.

## Next (each needs founder approval)
1. Accept or change ADR-017 (Proposed)
2. Human review of `0040`
3. Apply migration `0040` to the dev database (pending separate Founder approval). `lsc_dev` is PostgreSQL 19; check the runner's target, `search_path` and schemas first, and take a backup
4. Decide remaining hardening: `REVOKE TEMPORARY`, app queries on pooled connections (H1), `platform_*` functions, a catalog guard for `search_path`, empty `deployment_environment`, default function privileges
5. Phase 11 (ADR-016 still Proposed)
6. Phase 10 Part B: hosting, pen test, staging, counsel
7. Phase 8.7: real carrier sandbox
8. Merge phase branches into `main`

## Commands
`npm install` · `npm run db:local` · `npm run db:migrate` · `npm run db:seed` · `npm run dev` · `npm run ci`
