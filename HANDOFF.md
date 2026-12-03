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
- F2: `db:migrate` no longer rewrites the `lsc_app` password; use `db:reset-app-password` (since `2b1fc0e` that command changes only the password of a compliant role, and `db:migrate` creates no role either: see ADR-018 Phase 1 below). Operational change: ADR-017 (Proposed), awaiting founder acceptance
- F13: the stale-name check of `db:verify-migrations` now works
- Tests MIG-01..11 (6 failed before the fixes) pass locally. CI #121: API 487/487; individual MIG-08 execution on Linux not verified from job logs (logs not opened).
- `db:verify-migrations` passes on 16.16 and 19.0 (empty database only; no upgrade or shadowing test on 19). **Superseded in S5 (`f183b38`):** the command now uses the disposable PostgreSQL 16.16 provider only, stops before `0040`, and no longer runs on 19.0 (see S5 below)

**In `e2181c7`:** `db:migrate:status` (phase not assigned)
- Read-only: prints the target (host, port, database, user, server version) and the pending migrations; applies nothing
- MIG-12..17 pass locally (PostgreSQL 16.16). CI #124: API 493/493; individual execution of MIG-12..17 on Linux not verified from job logs (logs not opened). Not run against any long-lived database
- At `e2181c7` it did not stop an unwanted apply. **Superseded:** since `55ec9b9` (below) `db:migrate` refuses while `0040` is pending, and the status output has more fields

## ADR-018 Phase 1 (ADR-018 is **Proposed**; not accepted): held migrations and disposable databases
Local branch `phase-10/readiness`, eighteen commits ahead of the locally known `origin/phase-10/readiness` (`3f21465`; read from the local reference, **not fetched**, so not a fresh check of the remote) **as of `HEAD 60822a4`, before the commit that records them in this file; each later commit adds one**, **none pushed** (founder decision: NO PUSH; ADR §D9.2). No CI has run on them, and the CI jobs that start a database would fail on them (S8).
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
- `874fd13` (docs): this file, for S2c
- `48c448e` S4.1 + S4.2A, 2026-12-03: a pure policy of the role `lsc_app` (`role-policy.ts`: LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT, no membership in either direction; data that is missing or malformed is "unassessable", never compliant) and a read-only reader of the catalog (`role-catalog.ts`: one SELECT in a savepoint, inside the transaction of the caller). Not connected to `migrate()` or to the status by this commit
  - Evidence (local, Windows, PostgreSQL 16.16 disposable): the superuser, a non-superuser with CREATEROLE and `lsc_app` itself read the same 1,109 membership rows; `REVOKE SELECT ON pg_auth_members FROM PUBLIC` gives "not assessable" and the ACL was restored exactly. RC-11 (the automatic grant of a non-superuser creator) was **not** run
- `2b1fc0e` S4.2B + S4.3, 2026-12-03:
  - `migrate()` no longer creates, alters or repairs `lsc_app` and takes no password; `ensureAppRole`, `appPassword` and `resetAppPassword` are gone. `inspectTarget` reads the role after the identity of the server and before the history and the planner, and refuses anything but a compliant role as `ROLE_POLICY` (exit 3). `db:migrate` does not read `APP_DB_PASSWORD`
  - `db:provision-role [--repair-attributes]` (new): superuser only; one transaction on the `postgres` database under the advisory lock `(1280525056, 2)`. It creates the role when it is missing, and restates the attributes only with the option and only when every problem is a wrong attribute or INHERIT; a membership in either direction, or a catalog that is incomplete or cannot be assessed, is refused and never repaired. The role is read again after a write and the transaction is rolled back unless it is compliant. The password is asked for only when the role is created. It reaches the server as a SCRAM-SHA-256 verifier built with the `scram_iterations` of the server (accepted only from the configuration of the server, at most 100,000, the `scramMaxIterations` limit of the installed `pg` 8.23.1), never as text. `db:reset-app-password` changes only the password of a compliant role
  - `db:migrate:status` has a `role` field of its own, read also when another refusal came first. A SQL error of its inspection is recovered at a savepoint and reported as `INSPECTION_FAILED` with the SQLSTATE only; the history is then printed as `unknown`, with a warning. **The exit code stays 0 in every case: it means that the command completed, not that the database is ready to migrate.** Read the output
  - Evidence (local, Windows, PostgreSQL 16.16 disposable, `0040` barred; results of the runs made during this work, not rerun to write this file): `packages/db` 244/244, the no-database API configuration 183/183, `provision-role.harness` 23/23, `migrate-run.harness` 51/51, `migrate-status.harness` 37/37, `migrate-cli.harness` 12/12, `role-catalog.harness` 17 passed and 1 skipped (RC-11), `disposable-server.harness` 11/11, `migrate-guard.harness` 36/36, `docs.test` 4/4. The default configuration ran on single files only (`rls`, `outbox`, `migrate-runner`, `migrate-status`). **The whole API suite was not run after S4.3**
  - Mutation testing (Stryker 10.1.1, already installed; diagnostic, not a gate): `packages/db` 1,039 of 1,065 mutants killed (97.56%) and `cli/args.ts` 120 of 120. Not killed in `packages/db`: 12 equivalent (reasons in `docs/TEST_STRATEGY.md`), 2 survivors not shown to be equivalent (`provision.ts:113`, `role-catalog.ts:155`), 10 without coverage (9 in `provision.ts`, which only the provisioning harness runs, and 1 in `scram.ts`) and 2 timeouts (a timeout is not counted as killed). Of 12 manual mutations of `migrate-inspect.ts`, `status.ts` and `migrate.ts`, 11 were killed and 1 survives (M12: `SET LOCAL search_path` before each migration). **Not every mutant is killed**
- `7a87538` (docs): this file, for S4.1 to S4.3
- `c56869b` (docs): one sentence of `docs/TEST_STRATEGY.md`: the npm form of `db:migrate -- -- --stop-before-held` is said to be **not run**, as in this file; the two documents no longer differ
- `1122929` (docs): this file, for `7a87538` and `c56869b`, and the count of local commits
- `f183b38` S5, 2026-12-03: `db:verify-migrations` no longer uses the embedded PostgreSQL package. It starts the disposable provider (PostgreSQL 16.16 only; Windows only; no fallback), creates `lsc_test_verify_<hex>`, provisions `lsc_app` with `provisionRole` (the result must be `created`), runs `migrate()` with `stopBeforeHeld`, and fails unless the last recorded migration is `0039_function_execute_privileges` and no held migration is recorded. It also checks `server_version_num` 160016 on its own connection. `OK:` is printed only after the database client and the server have both been stopped; a recorded client error, a failed cleanup (`CLEANUP_FAILED`) or any failed check exits with 1. The held migration is neither applied nor approved, and the run does not verify it
  - Evidence (local, Windows, PostgreSQL 16.16 disposable): **one real run, exit code 0**: role `created`, 39 migrations, last `0039_function_execute_privileges.sql`, `0040` "not applied", the 8 system roles, admin units 34 provinces / 3,321 wards (second load a no-op), no stale function; afterwards no `lsc-disposable-*` directory remained and nothing listened on the port of the run. **A first real run failed** (exit code 1: the version was read from a wrong column name, so it stopped before provisioning); typecheck and ESLint had passed on that code, the fix was made, typecheck and ESLint were run again (exit 0) and the run above followed. `packages/db` 244/244 was run once, before the fix, and does not run this script
  - **Not run / not verified:** the failure paths of the script (a client error while idle, `CLEANUP_FAILED`, a failed connection); no automated test of the script (decision D4 of S5); PostgreSQL 19 and an upgrade from existing data; CI (a Linux job needs the Docker provider, not written); **the whole API suite after S4.3 and S5**
- `e15d649` (docs): `docs/TEST_STRATEGY.md`: S5 removed from the commands that fail by design, a note on S5 (the passing run, the failed first run, what is not covered), and the S4.2B/S4.3 note says it is now committed as `2b1fc0e`
- `bcd38d4` (docs): this file, for `f183b38` and `e15d649`
- `673668b` (docs): `docs/TEST_STRATEGY.md`: the note of the S6 gate
  - **S6 gate (ADR-018 D9.5), 2026-12-03, run once: PASS WITH 6 SKIPPED.** `npm run test -w @lsc/api` on a disposable PostgreSQL 16.16 (`server_version_num` 160016), exit code 0, 151.85 s: **64 files (63 passed, 1 skipped); 605 tests: 599 passed, 0 failed, 6 skipped.** The six skipped need Redis (QUE-01..05, RATE-04; named from the source, not read from the output) and are **not** passed. History of the database: no history table before the setup, **39 recorded** (`0001` to `0039_function_execute_privileges.sql`) after the setup and after the run, `0040` never recorded. Nothing was left behind (no `lsc-disposable-*` directory, no PostgreSQL process, no new listening entry against a baseline taken before). The barrier count is not printed by the log: "none" rests on the teardown of the global setup and the `afterEach` of every worker, which would fail the run. 605 against 602 of S2c is arithmetic from the earlier figures (−4 `app-role-password.test.ts`, +7 in `migrate-cli-args.test.ts`), confirmed from the counts of `it(` per file, not by running
  - **Not covered by S6:** Redis (queues, rate limiter), Linux and CI, the Phase 11 concurrency and load configurations, `BKP-01` (CI only, see below), stability over repeated runs (one run), `0040`. It is the gate of D9.5 and nothing else: lint, typecheck, `arch` and `openapi:check` were not run for it
- `60822a4` S7a, 2026-12-03: the Docker provider of a disposable PostgreSQL 16.16 (`packages/db/src/docker-policy.ts`, `docker-provider.ts`, their test `docker-policy.test.ts` and `apps/api/test/docker-provider.harness.ts`). One container of the pinned image (`postgres@sha256:f2f98726…`) with PGDATA on a tmpfs, no volume or bind mount, a port on 127.0.0.1 only and a label with the nonce of the run; the server is identified over TCP (version, data directory, system identifier read a second way, a wrong password refused); only what the label of its own run finds is removed, then it shows that nothing is left and the volumes are the baseline; a failed cleanup is `CLEANUP_FAILED` with the original error. **Nothing uses it yet**: `global-setup`, `backup.load`, CI and the Windows provider are unchanged (S7b, S7c, S8)
  - Evidence (local, Windows, Docker Desktop with WSL2, context `desktop-linux`): `packages/db` **269/269** (25 new tests with a stand-in `docker`), typecheck of `packages/db` and of `apps/api`, ESLint on the four files; the harness with real containers **3/3**, run once (32.29 s); containers, volumes and images of the engine the same before and after, and the container and the volume that were already on the machine were not touched. Nothing was downloaded. A first check found that the reference `postgres:16.16-alpine@sha256:…` did not resolve on this engine (it holds the image under `16-alpine` only); the reference was changed to `postgres@sha256:…` before the harness ran
  - **Differences from the text of ADR-018, to be recorded in it (S10):** the context `desktop-linux` is accepted on Windows only (founder's decision, 2026-12-03); the image is checked by its digest and pulled only when absent and allowed (`allowPull` off by default); the reference has no tag; and by the founder's decision of 2026-12-03 (**S7 point 1, option A**) **no step of S7 applies `0040`, not even to a disposable end-to-end database** (D8.2, D9.4 deferred), and the provider is developed locally first (point 2, option A)
  - **Not run / not verified:** Linux and CI, a `docker pull` by digest, the paths `NOT_READY` and a wrong identity with a real container (stand-in only). Docker Desktop and the WSL2 distribution `docker-desktop` were started on 2026-12-03 and are still running

**Operational change:** `db:migrate` now **refuses** while `0040` is pending. A database is brought to `0039` with `db:migrate --stop-before-held`, which is **not** approval of `0040`. The npm wrapper, its `--env-file-if-exists` and the forwarding of `-- --stop-before-held` on Windows were **not run**; the tests start `node` on the CLI file. CI, `db:local` and `db:seed` still call `db:migrate` without the flag and are refused by design (S8, S10).

**Operational change (S4.3):** since `2b1fc0e`, `db:migrate` also **refuses** (`ROLE_POLICY`, exit 3) while `lsc_app` is missing or does not meet the policy, and it creates no role. A new server needs `npm run db:provision-role` (a superuser `DATABASE_ADMIN_URL`; `APP_DB_PASSWORD` is read only if the role has to be created) before `db:migrate`. A role made by the older `db:migrate` is expected to be INHERIT (the PostgreSQL default, unless it was changed afterwards; **no existing database was inspected** to check this) and would then be refused until its attributes are restated with the `--repair-attributes` option of `db:provision-role`; its password is not touched, and no membership is ever removed by the tool. **Passing an option through npm:** `npm run db:provision-role -- -- --repair-attributes` is the form that forwards it (checked in this work with an invalid option, so that no connection was made: one `--` did not forward the option, two did). The same form for `db:migrate -- -- --stop-before-held` was **not run** (the same checks were not made for `db:migrate`), and the wording `db:migrate --stop-before-held` above names the command and its option, not a verified npm command line.

**Not done / not verified:**
- The default API suite runs only on Windows, through the provider (S2c). Linux and CI cannot start it until S8, and the CI jobs that start a database stay red until then. Queues and the Redis rate limiter have no evidence from the S2c run (Redis was not available). The Phase 11 concurrency and load configurations share the global setup and were not run; BKP-01 calls `pg_dump` in a container named by `PG_TOOLS_CONTAINER` (set by CI) and skips without it, so it has not run on this machine. **Docker is installed here** (Docker Desktop with WSL2; client and engine 29.9.3): the statement "no WSL2, Docker cannot run" in `CLAUDE.md`, and "this machine does not have Docker" earlier in this file, were wrong or out of date; the engine was only stopped until 2026-12-03
- The `CLEANUP_FAILED` path of the teardown was not made to happen; the leftovers report tells a PostgreSQL process from another only on Windows. Review nits of S2c left open: N1 (a confusing message if the barrier cannot be installed), N3 (a line printed on every run), N4 (`tasklist` found by name), N5 (an old comment in the concurrency configuration)
- ADR-018's own text is **stale**: its Status line still says the planner is not integrated and no runtime guard is active; D5.7, the S2/S3 decisions, the PID-reuse acceptance and the order change are not recorded in it (S10). `PROJECT_STATUS.md`, `README.md` and `CLAUDE.md` also still describe the old `db:migrate`; `DEPLOYMENT_AND_OPERATIONS.md` §11 and `.env.example` were updated in `2b1fc0e`, and ADR-017 is not yet in line with it (S10; R2 deferred)
- Exit code 4 and a migration that fails halfway were not produced through the CLI. No real standby or pooler was used
- After S4: the log of the server was not looked at and no setting of its logging was changed (a server that logs DDL records the statement, verifier included); RC-11, the `command line` source of `scram_iterations`, a server other than 16.16, a server before 16 (fake answers only), a concurrent `GRANT` while the role is read and a hosted server were not exercised; the effect of `NOINHERIT` on a database that already exists (`lsc_dev`) was not looked at. The pg_hba proof of the SCRAM login holds for the connection of the harness only
- After S4: the CI end-to-end job runs `db:migrate` with no provisioning step and would be refused (S8). (`db:verify-migrations` was in this list until S5, `f183b38`.) `README.md` and `CLAUDE.md` still show `db:migrate` as the first step (R2, deferred to S10)
- `0040` is not touched by S4: nothing in it approves, applies or tests it
- Review nits left open: the flag is named twice in the refusal output (N1), status prints "nothing was applied" in a prediction (N2), a test depends on the wording of the library message (N3)

Remaining steps, each needing founder approval: S7b (`global-setup` chooses the provider by platform, `backup.load` gets the identity of the container by `provide`/`inject` and `PG_TOOLS_CONTAINER` goes), S7c (`scripts/e2e-disposable.ts` that stops before `0040`, and the minimum Playwright isolation; no application of `0040`), S8 (CI conversion), S9 (side-branch push), S10 (documents, the differences from ADR-018, and R2). S4 (S4.1, S4.2A, S4.2B, S4.3), S5 (`verify-migrations`), S6 (the API gate, PASS WITH 6 SKIPPED) and S7a (the Docker provider) are done and committed locally, not pushed.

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
9. ADR-018 Phase 1, next steps: S7b–S10 (see above); accept or change ADR-018 (Proposed); decide about pushing the local commits (eighteen as of `60822a4`, more after this file is updated; not approved)

## Commands
`npm install` · `npm run db:local` · `npm run db:provision-role` · `npm run db:reset-app-password` · `npm run db:migrate:status` · `npm run db:migrate` · `npm run db:verify-migrations` (Windows only, disposable PostgreSQL 16.16) · `npm run db:seed` · `npm run dev` · `npm run ci`

**Warning:** since `55ec9b9`, `db:migrate` **refuses** while `0040` is pending: it applies nothing, whatever the database. `--stop-before-held` applies only the files before `0040`; it is not approval of `0040`. This protection is in the code, not a security boundary against `psql`, a restore or edited code, and `0040` is still **not approved** for any persistent database. Do not run `db:migrate` on `lsc_dev` (PostgreSQL 19) without founder approval: the runner's changes are untested there. Since `2b1fc0e` a new database also needs `npm run db:provision-role` first: without a compliant `lsc_app`, `db:migrate` refuses. `db:migrate:status` exits 0 also when part of its inspection failed: read its output, not its exit code.
