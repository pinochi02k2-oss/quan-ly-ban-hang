# HANDOFF — LSC (2026-12-03)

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

`16ba255` (docs), `58c70c9`, `e087aea` (docs), `580a810` (docs), `366ef1f`, `ea4885f` (docs), `eefd1ee` (docs), `e2181c7` and `d0a9849` (docs) are pushed. CI #124 green at `d0a9849` (2026-12-01): 4/4 jobs — verify (API 493/493, Web 6/6, secret scan: no leaks), e2e (pass), load (5/5), mutation (pass).

**In `58c70c9`:**
- `0040`: temporary tables or types could bypass database guards (approval, COD, redaction, audit hash, RLS session functions). Fixed with `public.`, `search_path` and a qualified cast
- `temp-shadowing.test.ts`, `support/migrate-with-lock.ts`, `isolated-database.ts`, `TEST_STRATEGY.md`, `PROJECT_STATUS.md`, `HANDOFF.md`
- On PostgreSQL 16.16, before the last corrections: full suite API 470 passed, 6 skipped (Redis), web 6/6; lint, arch, typecheck, `openapi:check` pass
- After correcting one test title, comments and documents (`0040` unchanged): `temp-shadowing.test.ts` and `outbox.test.ts` 68/68, lint and typecheck pass. The full suite was not rerun
- PostgreSQL 19 and `db:verify-migrations` not run (CI runs neither). `0040` is not applied to any persistent database
- Current SQL reviewed from the source by a fresh agent of the same model: PASS WITH CONDITIONS, nothing executed by the reviewer. No human review
- **Open, H1 (HIGH):** `0040` does not cover the application's own unqualified queries. Inferred from the source: a temporary object could outlive a request on a pooled connection. This has not been reproduced against the application's actual connection pool or across real tenant requests

**Founder decision, 2026-12-01 (option A): independent human review of `0040` deferred**
- Seeking or hiring an independent human reviewer is **deferred**. The review is **neither completed nor waived**: no human review is recorded, and AI review, CI and automated tests do not replace it
- Independent human review is not a project blocker; other LSC work continues, under the existing approval gates
- `docs/evidence/migration-0040/HUMAN_REVIEW_DRAFT.md` (not committed) stays `DRAFT — Pending Independent Human Review`
- `0040` is **NOT approved** for application to any persistent database
- H1 remains **HIGH / Open**
- ADR-017 remains **Proposed**; this decision does not accept it
- This decision authorizes no database operation, migration execution, deployment or production use

**In `366ef1f`:** migration runner fixes
- F1: the runner sets `search_path = public, pg_temp`; a schema ahead of `public` made it start over from `0001`
- F2: `db:migrate` no longer rewrites the `lsc_app` password; use `db:reset-app-password`. Operational change: ADR-017 (Proposed), awaiting founder acceptance
- F13: the stale-name check of `db:verify-migrations` now works
- Tests MIG-01..11 (6 failed before the fixes) pass locally. CI #121: API 487/487; individual MIG-08 execution on Linux not verified from job logs (logs not opened).
- `db:verify-migrations` passes on 16.16 and 19.0 (empty database only; no upgrade or shadowing test on 19)

**In `e2181c7`:** `db:migrate:status` (phase not assigned)
- Read-only: prints the target (host, port, database, user, server version) and the pending migrations; applies nothing
- MIG-12..17 pass locally (PostgreSQL 16.16). CI #124: API 493/493; individual execution of MIG-12..17 on Linux not verified from job logs (logs not opened). Not run against any long-lived database
- At `e2181c7` it did not stop an unwanted apply. **Superseded:** since `55ec9b9` (below) `db:migrate` refuses while `0040` is pending, and the status output has more fields

## ADR-018 Phase 1 (ADR-018 is **Proposed**; not accepted): held migrations and disposable databases
Local branch `phase-10/readiness`, seven commits ahead of origin, **none pushed** (founder decision: NO PUSH; ADR §D9.2). No CI has run on them, and the CI jobs that start a database would fail on them (S8).
- `7ce7393` (docs): Phase 1 plan decisions and the Docker probe recorded in ADR-018
- `7d51215` S1: registry of held migrations (`0040`, pinned SHA-256 `018630dd…`) and a pure planner that never lists a held migration
- `234b015` S2a: refusal checks for a disposable PostgreSQL (environment, platform, manifest of the whole PostgreSQL tree)
- `1432675` S2b: Windows-only provider of a disposable PostgreSQL 16.16 server (`packages/db/src/disposable.ts`), exercised by its own harness only
- `55ec9b9` S3 (S3a + S3b + S3c), 2026-12-03:
  - `migrate()` runs in **one transaction**: search path, a per-database advisory lock, standby and replication-role refusals, server fingerprint, history-table check, planner, then writes, lock check, `COMMIT`. A connection lost after `COMMIT` was sent is `OUTCOME_UNKNOWN`, never retried
  - `db:migrate:status` shares those reads in one read-only transaction and reports the held files, the session and what a run would do with and without the option
  - `db:migrate` accepts only `--stop-before-held`; nothing in the environment turns it on. Exit codes: 0 ok (a stop before the held file included), 1 error, 2 usage, 3 refused, 4 outcome unknown. After a stop it says the database is **not** up to date
  - Test-only execution barrier (`apps/api/test/support/held-barrier.ts`, and a preload for child processes): every test that reaches a server asserts it never sent the SQL of `0040`. A negative control shows it stops the name of `0040` in a child
  - Evidence (local, Windows, PostgreSQL 16.16 disposable): `migrate-status.harness` 17/17, `migrate-cli.harness` 8/8, no-database configuration 172/172, `docs.test` 4/4. `migrate-run.harness` and `migrate-guard.harness` (76/76) last ran before the S3b/S3c test changes; the runner has not changed since

- `8c609f5` (docs): this file, for S3
- `ebe8297` S2c, 2026-12-03:
  - The global setup of the default API configuration starts the disposable provider (S2b) instead of the embedded PostgreSQL 19 or `TEST_DATABASE_ADMIN_URL`, migrates the shared database with `stopBeforeHeld`, and prints the server version number, system identifier, port, data directory and the migration history before the setup, after it and after the run. `isolated-database` and MIG-01..03 use `stopBeforeHeld`; MIG-08 moved to `app-role-password.harness.ts`
  - The execution barrier is also installed in every worker (`held-barrier-setup.ts`) and in the setup process. `support/leftovers.ts` reports, read only, what an earlier disposable server left behind (it removes, signals and connects to nothing)
  - **The whole API suite ran once** (local, Windows, PostgreSQL 16.16 disposable, 0040 barred): **596 passed, 0 failed, 6 skipped**. The 6 skipped need Redis (QUE-01..05, RATE-04) and are **not** passed. History of the shared database: none before the setup, 39 files after it and after the run, `0040` not recorded. MIG-13 and MIG-14 ran again for the first time since they were rewritten, and passed. It is not the gate of S6, and no Phase 11 reproduction or load test was run. No test was found that depends on `0040`

**Operational change:** `db:migrate` now **refuses** while `0040` is pending. A database is brought to `0039` with `db:migrate --stop-before-held`, which is **not** approval of `0040`. The npm wrapper, its `--env-file-if-exists` and the forwarding of `-- --stop-before-held` on Windows were **not run**; the tests start `node` on the CLI file. CI, `db:local` and `db:seed` still call `db:migrate` without the flag and are refused by design (S8, S10).

**Not done / not verified:**
- The default API suite runs only on Windows, through the provider (S2c). Linux and CI cannot start it until S8, and the CI jobs that start a database stay red until then. Queues and the Redis rate limiter have no evidence from the S2c run (Redis was not available). The Phase 11 concurrency and load configurations share the global setup and were not run; BKP-01 calls `pg_dump` through Docker, which this machine does not have
- The `CLEANUP_FAILED` path of the teardown was not made to happen; the leftovers report tells a PostgreSQL process from another only on Windows. Review nits of S2c left open: N1 (a confusing message if the barrier cannot be installed), N3 (a line printed on every run), N4 (`tasklist` found by name), N5 (an old comment in the concurrency configuration)
- ADR-018's own text is **stale**: its Status line still says the planner is not integrated and no runtime guard is active; D5.7, the S2/S3 decisions, the PID-reuse acceptance and the order change are not recorded in it (S10). `PROJECT_STATUS.md`, `README.md` and `DEPLOYMENT_AND_OPERATIONS.md` also still describe the old `db:migrate` (S10)
- `ensureAppRole` still runs inside `migrate()` (S4: role policy and provisioning). Exit code 4 and a migration that fails halfway were not produced through the CLI. No real standby or pooler was used
- Review nits left open: the flag is named twice in the refusal output (N1), status prints "nothing was applied" in a prediction (N2), a test depends on the wording of the library message (N3)

Remaining steps, each needing founder approval: S4, S5 (`verify-migrations`), S6 gate, S7 (backup, e2e-disposable, real hold), S8 (CI), S9 (side-branch push), S10 (documents).

Note: the shadowing test fails on non-16 servers; set `LSC_EMBEDDED_PG_BIN_DIR` locally. Leave `apps/web/next-env.d.ts` unstaged.

## Next (each needs founder approval)
1. Accept or change ADR-017 (Proposed)
2. Independent human review of `0040`: still pending; seeking a reviewer is deferred (founder decision, 2026-12-01). Not a blocker for other work
3. Apply migration `0040` to the dev database: **not approved** (pending separate Founder approval). `lsc_dev` is PostgreSQL 19; check the runner's target, `search_path` and schemas first, and take a backup
4. Decide remaining hardening: `REVOKE TEMPORARY`, app queries on pooled connections (H1), `platform_*` functions, a catalog guard for `search_path`, empty `deployment_environment`, default function privileges
5. Phase 11 (ADR-016 still Proposed)
6. Phase 10 Part B: hosting, pen test, staging, counsel
7. Phase 8.7: real carrier sandbox
8. Merge phase branches into `main`
9. ADR-018 Phase 1, next steps: S4–S10 (see above); accept or change ADR-018 (Proposed); decide about pushing the seven local commits (not approved)

## Commands
`npm install` · `npm run db:local` · `npm run db:migrate:status` · `npm run db:migrate` · `npm run db:seed` · `npm run dev` · `npm run ci`

**Warning:** since `55ec9b9`, `db:migrate` **refuses** while `0040` is pending: it applies nothing, whatever the database. `--stop-before-held` applies only the files before `0040`; it is not approval of `0040`. This protection is in the code, not a security boundary against `psql`, a restore or edited code, and `0040` is still **not approved** for any persistent database. Do not run `db:migrate` on `lsc_dev` (PostgreSQL 19) without founder approval: the runner's changes are untested there.
