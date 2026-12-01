# Project Status

_Last updated: 2026-12-01_

## Current gate
**Directive Phase 6 — Core commerce: accepted by the founder on 2026-11-27** ([PHASE_6_REPORT.md](docs/phase-6/PHASE_6_REPORT.md)), with the reported deviations and ORD-02 moved to the Phase 7 gate. Branch `phase-6/core-commerce` (from `phase-5/foundation`); neither is merged into `main` yet (founder to merge via a GitHub pull request).
**Phase 7 — Export and approval: accepted by the founder on 2026-11-28** ([PHASE_7_REPORT.md](docs/phase-7/PHASE_7_REPORT.md)), with deviations 1–10; EXP-12, APR-01 and the carrier-call halves of APR-02/03 and COD-11/12 move to the Phase 8 gate. Branch `phase-7/export-approval` is not merged into `main` yet (founder to merge via a GitHub pull request).
**Phase 8 — Shipping: accepted by the founder on 2026-11-28, with the carrier simulator only** ([PHASE_8_REPORT.md](docs/phase-8/PHASE_8_REPORT.md)), deviations 1–10 accepted. **8.7 stays open** (real GHN/GHTK adapter + sandbox contract test) until a sandbox account is provided. Branch `phase-8/shipping` is not merged into `main` yet.
**Phase 9 — Automation and AI: accepted by the founder on 2026-11-28** ([PHASE_9_REPORT.md](docs/phase-9/PHASE_9_REPORT.md)), with deviations 1–8 and ADR-013 accepted; the gate was met with the guardrail report and CI (no live demo). Defaults stay until the founder decides otherwise: rules-only AI, clipboard and simulated channels, only the UNLIMITED plan, orders/month a soft limit. Branch `phase-9/automation` is not merged into `main` yet. 
**Phase 10 — Security, QA and production readiness: Part A (10.1–10.8) accepted by the founder on 2026-11-28** ([PHASE_10_REPORT.md](docs/phase-10/PHASE_10_REPORT.md)), with deviations 1–8, ADR-014 and ADR-015. **The phase stays open:** Part B (pen test, staging rehearsal, legal sign-off) has not started and needs the hosting decision, a vendor and counsel. No production deployment is authorized. Branch `phase-10/readiness` is not merged into `main` yet.
Phase 5 was **accepted by the founder on 2026-11-27** ([PHASE_5_REPORT.md](docs/phase-5/PHASE_5_REPORT.md)). `phase-5/foundation` is not merged into `main` yet (founder to merge via a GitHub pull request).

## Phase tracker (Master Engineering Directive §19)
| Phase | Status | Evidence |
|---|---|---|
| 1 Discovery | ✅ Accepted 2026-11-27 | [Assessment v2](docs/DISCOVERY_AND_ARCHITECTURE_ASSESSMENT_v2.md) |
| 2–4 Specification, ADRs, plan | ✅ Accepted 2026-11-27 | docs/ (15/15 documents), ADR-001..012, [IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md) |
| 5 Foundation | ✅ Accepted 2026-11-27 | [PHASE_5_REPORT.md](docs/phase-5/PHASE_5_REPORT.md) |
| 6 Core commerce | ✅ Accepted 2026-11-27 | 6.7 calculator ✅ CI #11 · 6.1 catalog ✅ CI #11 · 6.2 customers ✅ CI #13 (146 api + 2 web tests, E2E) · 6.5 orders + stock ✅ CI #15 (156 api + 2 web tests, E2E) · 6.6 payment ledger ✅ CI #18 (166 api + 2 web tests, E2E) · 6.3 social accounts, vault, webhooks, consent ✅ CI #20 (174 api + 2 web tests, E2E) · 6.4 livestreams, comments, parser, review queue ✅ CI #22 (201 api + 2 web tests, E2E) · 6.8 statement import, reconciliation, VietQR ✅ CI #24 (212 api + 2 web tests, E2E) · 6.9 automation policies ✅ CI #26 (219 api + 2 web tests, E2E) · gate CI #28: 246 api + 2 web tests, E2E, mutation 94.78 %, DEMO-06 · [report](docs/phase-6/PHASE_6_REPORT.md) |
| 7 Export and approval | ✅ Accepted 2026-11-28 | 7.1 consolidation ✅ CI #31 (251 api + 2 web tests, E2E, mutation 94.78 %) · 7.2 addresses ✅ CI #33 (259 api + 2 web tests, E2E, mutation 95.01 %) · 7.3 Excel writer (ADR-012: write-excel-file 4.1.1) ✅ CI #35 (267 api + 2 web tests, E2E) · 7.4 export versions + staleness ✅ CI #38 (272 api + 2 web tests, E2E, mutation 94.78 %) · 7.5 File A/B, storage, audited download ✅ CI #42 (279 api + 2 web tests, E2E, mutation 94.78 %) · 7.6 approval gate (V-1..V-9, SoD-2, invalidation) ✅ CI #45 (291 api + 2 web tests, E2E, mutation 94.78 %) · 7.7 approval UI + E2E review → approve ✅ CI #47 (292 api + 5 web unit tests, 5 E2E incl. E2E-04/05, mutation 95.01 %) · 7.8 in-app notifications ✅ CI #49 (294 api + 5 web unit tests, 5 E2E, mutation 95.01 %) · gate CI #52: 295 api + 5 web unit tests, 5 E2E (E2E-04 on a simulated channel), mutation 94.78 % · [report](docs/phase-7/PHASE_7_REPORT.md) |
| 8 Shipping | ✅ Accepted 2026-11-28 (simulator only; 8.7 open) | 8.1 shipping accounts, carrier port, simulator ✅ CI #55 (302 api + 5 web unit tests, 5 E2E, mutation 95.01 %) · 8.2 submission of approved items, DB-4/5/6, layers 1–4 ✅ CI #57 (308 api + 5 web unit tests, 5 E2E, mutation 94.78 %) · 8.3 dispatch, retry failed only, UI, E2E-06 under faults ✅ CI #59 (312 api + 5 web unit tests, 6 E2E incl. E2E-06, mutation 95.01 %) · 8.4 shipments, tracking state machine, exceptions ✅ CI #61 (321 api + 5 web unit tests, 6 E2E, mutation 94.78 %) · 8.5 manual import of portal results (EXP-12) ✅ CI #64 (325 api + 5 web unit tests, 6 E2E, mutation 94.78 %) · 8.6 carrier COD remittance reconciliation ✅ CI #66 (329 api + 5 web unit tests, 6 E2E, mutation 95.01 %) · 8.7 real adapter ⛔ no sandbox · gate: E2E-06 with the simulator · [report](docs/phase-8/PHASE_8_REPORT.md) |
| 9 Automation and AI | ✅ Accepted 2026-11-28 | 9.1 AI port, guardrails, review queue ✅ CI #71 (338 api + 5 web unit tests, 6 E2E, mutation 94.78 %) · 9.2 AI-assisted comment extraction (AI-01) ✅ CI #74 (343 api + 5 web unit tests, 6 E2E, mutation 94.78 %) · 9.3 message templates, consent-checked sends, automatic sends (MSG-01..04) ✅ CI #78 (351 api + 5 web unit tests, 6 E2E, mutation 94.78 %) · 9.4 explainable customer risk (RSK-01..03) ✅ CI #81 (357 api + 5 web unit tests, 6 E2E, mutation 94.78 %) · 9.5 shipper follow-up (FUP-01..04) ✅ CI #84 (365 api + 5 web unit tests, 6 E2E, mutation 94.78 %) · 9.6 shop dashboard with reconciliation tests (DSH-01..03) ✅ CI #87 (369 api + 5 web unit tests, 6 E2E, mutation 95.01 %) · 9.7 plans and usage metering (BIL-01..04) ✅ CI #89 (373 api + 5 web unit tests, 6 E2E, mutation 95.01 %) |
| 10 Security, QA, readiness | ⏸ Part A accepted 2026-11-28 ([report](docs/phase-10/PHASE_10_REPORT.md)); Part B (pen test, staging, counsel, hosting) not started, phase open | 10.1 internal security review (SR-01..06: 0 critical/high, 3 medium fixed) ✅ CI #93 (377 api + 6 web unit tests, 6 E2E, mutation 94.78 %) · 10.2 load tests NFR-2/3 (LOAD-01/02; deadlock found and fixed, WHK-02) ✅ CI #96 (378 api + 6 web unit tests, 6 E2E; on a 2-vCPU runner: 50 comments/s, p95 16 ms, 0 lost, backlog 1.8 s; File A/B for 2,250 orders 0.9 s) · 10.3 failure recovery (FAIL-01..03; 3 crash/outage bugs found and fixed) ✅ CI #99 (379 api + 6 web unit tests, 6 E2E, load + chaos: 105 connections killed, 400/400 events once, stock and audit chain intact) · 10.4 restore drill BKP-01 ✅ CI #101 (dump 0.6 s / restore 2.2 s for 90 tables, 43,350 rows, 5.3 MB; 4 audit chains verify; RLS holds; orders recompute on the restored copy; PITR/RPO awaits hosting) · 10.5 DSR and retention (DSR-01..03, RET-01/02) ✅ CI #105 (384 api + 6 web unit tests, 6 E2E, load/chaos/restore green; E2E TOTP-step flake fixed) · 10.6 envelope encryption (KMS-01..04, ADR-014 proposed) ✅ CI #108 (388 api + 6 web unit tests, 6 E2E with an explicit DATA_KEKS across API and worker; load/chaos/restore green) · 10.7 audit head anchoring (ANC-01..04, ADR-015 proposed; rewrite and cut tail detected) ✅ CI #110 (392 api + 6 web unit tests, 6 E2E; load/chaos/restore green) · 10.8 documentation review: runbooks, pre-production checklist, `queue:replay` CLI, doc-sync tests DOC-01..04 ✅ CI #112 (396 api + 6 web unit tests, 6 E2E; load/chaos/restore green). **Part A complete; [Phase 10 report](docs/phase-10/PHASE_10_REPORT.md) accepted 2026-11-28** |

## Where tests run
- **GitHub Actions CI** (ubuntu, Node 24, PostgreSQL 16, Redis 7) is the authoritative test runner. It runs:
  - gitleaks (8.24.3, the default of the pinned `gitleaks-action`; repository config `.gitleaks.toml`), npm audit, type-aware lint, dependency-cruiser, typecheck;
  - OpenAPI and web-types drift checks;
  - vitest (api + web);
  - web build;
  - Playwright E2E.
- **Dev machine (Windows 11):** earlier, vitest could not start, because Windows Application Control blocked the rolldown native module. On 2026-11-29 it started and ran (see Test results); why this changed, and whether it can be blocked again, is not known. CI stays the authoritative runner. These also run locally:
  - lint, typecheck, arch, `openapi:check`;
  - `npm run db:verify-migrations`;
  - `next build`;
  - manual end-to-end smoke runs.

## Test results (actually executed)
| Date | Where | Commit | Result |
|---|---|---|---|
| 2026-11-27 | local | Phase 0 | 52/52 |
| 2026-11-27 | local | after 5.4 | 60/60 |
| 2026-11-27 | CI #1 | `f9996a0` | ✅ 66/66 (9 files) |
| 2026-11-27 | CI #2 | `ec79fca` | ❌ 78/82: 4 queue tests used invalid topic names (test bug) |
| 2026-11-27 | CI #3 | `7a73dcc` | ❌ migration 0010 failed (invalid permission code); 0 tests ran |
| 2026-11-27 | CI #4 | `c72f261` | ✅ **96/96 (14 files, 0 skipped)**, gitleaks clean, audit 0 vulnerabilities, arch 0 violations |
| 2026-11-27 | local | `12fd597` (pre-push) | `db:verify-migrations` 11/11 on a fresh DB; `next build` OK; manual web+API+DB smoke 12/12 |
| 2026-11-27 | CI #5 / #6 | `12fd597` / `e0ff871` | ❌ e2e (test-harness bugs, see report §2); verify ✅ |
| 2026-11-27 | CI #7 | `8ad1126` | ✅ **all gates**: 96 api + 2 web unit tests, web build, **E2E 3/3** (Chromium) |
| 2026-11-29 | local (Windows 11, Node v24.22.3, vitest 5.1.2, embedded PostgreSQL from `embedded-postgres` 19.0.0-beta.20, temporary database) | `653e367` + uncommitted changes (QR-02 raised from 1,000 to 10,000 runs) | ✅ **11/11 (1 file: `reconciliation.test.ts` only)**, QR-02 10,000 runs. No other test, typecheck, lint or CI was run. Command, from `apps/api`: `node ../../node_modules/vitest/vitest.mjs run test/reconciliation.test.ts --reporter=verbose` |
| 2026-11-30 | local (Windows 11, Node v24.22.3, embedded PostgreSQL from `embedded-postgres` 19.0.0-beta.20, temporary databases) | `ebbdca4` + uncommitted changes | Function privileges (RLS-11/12). `function-privileges.test.ts` without migration `0039`: ❌ **0/12** (expected: PUBLIC executed 30 functions; usage was forged for another tenant through a temporary table). With `0039`: ✅ **12/12** |
| 2026-11-30 | same | same | With `0039`. `npm run ci`: lint, arch (0 violations), typecheck, `openapi:check` OK; api ❌ **400 passed, 2 failed, 6 skipped** (`outbox.test.ts`, see open risks); web ✅ 6/6. `db:verify-migrations` ✅ 39/39. api vitest rerun twice: ❌ 400/2/6, then ✅ **402 passed, 0 failed, 6 skipped** |
| 2026-11-30 | same | same | api vitest without the new test file: with `0039` ❌ 388/2/6 (1 run); without `0039` ✅ 390/0/6, ❌ 388/2/6, ✅ 390/0/6. The two outbox failures happen without this change |

The three 2026-11-30 rows above ran the **first revision** of `0039` and of `function-privileges.test.ts` (global default-privilege revoke, `REVOKE ... ON ALL FUNCTIONS`, 12 tests). Both files were revised later the same day (30 listed signatures, no default-privilege change). Results of the revised versions:

| Date | Where | Commit | Result |
|---|---|---|---|
| 2026-11-30 | local (Windows 11, Node v24.22.3, temporary databases), PostgreSQL **19.0** (`embedded-postgres` 19.0.0-beta.20) and **16.16** (`@embedded-postgres/windows-x64` 16.16.0-beta.19 from `.local/pg16/`, via `LSC_EMBEDDED_PG_BIN_DIR`) | `ebbdca4` + uncommitted changes | `function-privileges.test.ts` alone, same on both: without `0039` ❌ **3 passed, 11 failed** (expected); with `0039` ✅ **14/14** |
| 2026-11-30 | same, PostgreSQL 19.0 | same | `npm run ci`: api ❌ **402 passed, 2 failed, 6 skipped** (the two `outbox.test.ts` tests); web ✅ 6/6; the steps before the tests passed. `db:verify-migrations` ✅ 39/39 |
| 2026-11-30 | same, PostgreSQL 16.16 | same | `npm run ci` ✅ **all steps**: lint, arch (0 violations), typecheck, `openapi:check`, api **404 passed, 0 failed, 6 skipped**, web 6/6. `db:verify-migrations` ✅ 39/39 |
| 2026-11-30 | local (Windows 11, temporary databases; Node v24.22.3 read on the machine afterwards, not recorded in the run logs), PostgreSQL 19.0 and 16.16 (**INFERRED** from the embedded package and the environment setting; the run logs do not print the version) | `3e2c3c4` + uncommitted changes (later `40e5a1d`, `7d55bfc`) | `npm run test -w @lsc/api` (16.16 selected with `LSC_EMBEDDED_PG_BIN_DIR`): api ✅ 405 passed, 0 failed, 6 skipped: twice on 19.0, once on 16.16. Skip reason **INFERRED**, not verified: `TEST_REDIS_URL` not set |
| 2026-11-30 | CI #118 | `7d55bfc` | ❌ verify failed at Secret scan: `generic-api-key`, `k5.log` line 64, commit `ebbdca4`; no test ran |
| 2026-11-30 | CI #119 (ubuntu, Node 24, PostgreSQL 16, Redis 7) | `197f266` | ✅ 4/4 jobs: verify (api 411/411, web 6/6), e2e, load (5/5), mutation. Secret scan covered 1 commit only |
| 2026-11-30 | local (Windows 11, embedded PostgreSQL **16.16**, `server_version_num` 160016, via `LSC_EMBEDDED_PG_BIN_DIR`) | `16ba255` + uncommitted changes (`0040`, shadowing test, lock helper) | `npm run test -w @lsc/api -- test/temp-shadowing.test.ts test/outbox.test.ts --reporter=verbose`: ✅ **51/51** (shadowing 48/48, outbox 3/3), no skip, run once. Comments and one test title in the shadowing file changed afterwards and were not rerun. The full suite, `npm run ci`, `db:verify-migrations` and CI were not run with `0040` at that point (see the next row) |
| 2026-11-30 | same, embedded PostgreSQL **16.16** via `LSC_EMBEDDED_PG_BIN_DIR` | same, with the current shadowing file | Full suite, run once: `npm run test -w @lsc/api -- --reporter=verbose` ✅ **453 passed, 0 failed, 6 skipped** (459; QUE-01..05 and RATE-04, which need `TEST_REDIS_URL`); `npm run test -w @lsc/web -- --reporter=verbose` ✅ 6/6. Then `lint`, `arch`, `typecheck`, `openapi:check` ✅, each run once. These are the steps of `npm run ci`, run separately, not one `npm run ci` invocation. `db:verify-migrations`, CI, e2e, load, mutation, the concurrency tests and PostgreSQL 19.0 were not run with `0040` |
| 2026-11-30 | same, PostgreSQL 16.16 | `16ba255` + uncommitted changes; `0040` revised (`search_path` on eight functions and `audit_event_hash`) | A review and a proof of concept showed that temp types `record` and `text` still got past the first revision. New tests against it: ❌ 13 failed, 40 passed (53, expected). Revised: shadowing ✅ 53/53, api ✅ 458 passed, 6 skipped, web 6/6; `lint`, `arch`, `typecheck`, `openapi:check` ✅ |
| 2026-11-30 | same, PostgreSQL 16.16 | same; `0040` revised again (`redaction_once`, `app_current_tenant`, `app_current_user`) | New tests against the previous revision: ❌ 11 failed, 54 passed (65; one of the 11 a wrong expected count in the test, corrected). Revised: shadowing ✅ **65/65**, api ✅ **470 passed, 0 failed, 6 skipped**, web 6/6; `lint`, `arch`, `typecheck`, `openapi:check` ✅, each run once. Not run: `db:verify-migrations`, CI, e2e, load, mutation, concurrency tests, PostgreSQL 19.0 |
| 2026-11-30 | same, PostgreSQL 16.16 | committed afterwards as `58c70c9` | After correcting one test title, comments and documents (`0040` unchanged): `temp-shadowing.test.ts` and `outbox.test.ts` ✅ **68/68**, `lint` and `typecheck` ✅. The full suite was not rerun after those corrections |
| 2026-12-01 | CI #120 (ubuntu, Node 24, PostgreSQL 16, Redis 7) | `e087aea` | ✅ 4/4 jobs: verify (api 476/476 in 53 files, web 6/6, secret scan: no leaks), e2e, load (5/5), mutation. Read from the run summary page; job logs not opened. CI runs neither `db:verify-migrations` nor PostgreSQL 19 |

### Migration `0039` applied to the long-lived dev database (2026-11-30, founder-approved; no tests or CI run as part of this operation)
"No tests or CI run" describes only the application to the long-lived dev database. CI #119 later applied `0039` in its `e2e` job, to that job's own database.

- **Target:** `lsc_dev`, PostgreSQL 19.0, port 54329, cluster `.local/pgdata`. Before: 38 migrations, `0039` never applied (neither revision), `pg_default_acl` empty.
- **Backup (retained, git-ignored, contains dev data, taken before `0039`):** cold physical copy of the whole cluster, `.local/backups/pgdata-pre-0039-20261130-160605`, with `.manifest.tsv` beside it. 1855 files matched the original by size and SHA-256 (manifest SHA-256 `ff3c00f522b357df74cc97d0decfcb972f80156a741d8298c93fe34a3287489d`); a copy of the backup started, held 38 migrations and had all 93 tables read. No `pg_dump` is available on the machine.
- **Apply:** `npm run db:migrate`, exit 0, only `0039` (SHA-256 `321bd600e54fb17517bcb5a9504c5aaf4a630c4eca6b2735a42249b603ceb116`, as in `a23f055`). The runner also re-ran `ALTER ROLE lsc_app` (approved): attributes unchanged, login with the existing credentials verified before and after.
- **Read-only catalog check afterwards, all passed:** 39 migrations; functions executable by PUBLIC 30 → **0**; by `lsc_app` 45 → **19** (exactly the allowlist, each granted directly); only the 30 listed functions changed; table and column grants, policies, triggers, roles, memberships and `pg_default_acl` unchanged. The server was stopped cleanly. The application was not run against this database.

## Known technical debt / open risks
- `outbox.test.ts` was intermittent, most likely because it shared the run's database while `outbox_claim()` takes any tenant's events. Since `40e5a1d` it uses its own database (confirmed from the source and test setup; the CI log does not show it). No failure in 3 local full runs; in CI #119 its 3 tests ran and passed. The cause is a hypothesis from source inspection, not the result of an instrumented reproduction.
- Migration `0039`: run locally on PostgreSQL 19.0 and 16.16. In CI #119 the `Migrate` step of the `e2e` job logged it as applied (PostgreSQL 16 per `ci.yml`); the `verify` job log prints no migration line. `db:verify-migrations` is not part of CI.
- New functions are still executable by PUBLIC by default; each migration must revoke it (`function-privileges.test.ts` detects an omission). Changing the global default is not approved.
- A persistent database that applied the first revision of `0039` would not re-apply the file and could retain the global default revoke. The long-lived dev database never applied that revision; it applied the corrected revision on 2026-11-30. Other persistent databases have not been checked.
- Secret scanning: on a push, the pinned action scans only that push: `--log-opts=-1` (the latest commit) when it has one commit, as in CI #119, and `--no-merges --first-parent <first>^..<last>` when it has several, as in CI #118 (9 commits). `ebbdca4` was outside CI #119's scan, so the `.gitleaks.toml` exception has not been exercised in GitHub Actions. Verified locally with Gitleaks 8.24.3 (131 commits at `7d55bfc`). CI does not set `GITLEAKS_VERSION`. A pull-request scan may cover only the first 30 commits (read from the action source and the GitHub API default; not tested).
- Temporary-object shadowing: SQL run as `lsc_app` could take over relation or type names used by database functions (guards for approval, COD, refunds, delegated scopes, follow-ups, redaction and the simulation rule; the audit chain; the two session functions behind RLS). On PostgreSQL 16.16, proofs of concept reproduced it for the simulation rule, the approval and COD guards, the audit hash, redaction and the session functions; the other cases, refunds among them, were observed only in the test file; no SQL injection path has been looked for or shown. Migration `0040` covers eleven functions plus `audit_event_hash`. It is committed (`58c70c9`) and pushed; CI #120 passed at `e087aea`. It is **not applied to any persistent database**. SHD-01/02 in TEST_STRATEGY; not Phase 11 evidence and not accepted by the founder. The current SQL was reviewed from the source by a fresh agent of the same model, not by a person: PASS WITH CONDITIONS, nothing executed by the reviewer.
- Not covered by `0040`: **H1 (rated HIGH by that review, open)**, the application's own unqualified queries (a temporary object can outlive a request on a pooled connection; the application's pool itself is not tested); also `TEMPORARY` still granted to `lsc_app`, the owner-only `platform_*` functions, the simulation guard passing when `deployment_environment` has no row, and no catalog test stops a new function from omitting a `search_path`. The other 18 functions without a pinned `search_path` were judged not affected through `lsc_app` from the source only.
- `temp-shadowing.test.ts` fails on any server other than PostgreSQL 16, so a local `npm test` on the default 19.0 is expected to fail (from the source; not run). `migrate()` calls from test files are serialised by an advisory lock; its error paths are not tested.
- OpenTelemetry export not verified (no collector yet).
- Web session refresh not implemented (re-login after 15 min).
- Web UI is Vietnamese only.
- Idempotency keys cannot cover a crash between commit and recording the response; financial flows also need DB uniqueness.
- TOTP seeds and the credential vault keep static keys (moving them under ADR-014 is a follow-up); audit tail truncation and consistent rewrites detectable only with an anchor store (10.7, ADR-015; simulated today, production disabled until hosting).
- Local vitest was blocked once by Windows Application Control; it has run since 2026-11-29, cause unknown.
- The repository is at its permanent location, `C:\Projects\LiveCommerce` (moved 2026-11-28); local-only files (`.env`, `.local/`, seed credentials) are not in git and are not backed up.
- No third-party integration exercised against a sandbox (readiness: `DOCUMENTED` or `NOT_VERIFIED`).
- Export files are stored in PostgreSQL (no object store / presigned URLs yet); notifications are in-app only; no real carrier template (see PHASE_7_REPORT §6–§7).

## Founder actions outstanding
1. Merge the phase branches (`phase-5/foundation` … `phase-10/readiness`) into `main` via a GitHub pull request.
2. To close 8.7:
   - choose the first carrier (GHN or GHTK); provide a sandbox account; send its File B sample, a portal result file and a COD remittance statement;
   - check the administrative dataset against Decision 19/2025;
   - still open: sample bank statements, VietQR check in three banking apps, (optional) Meta Business Verification.
3. Phase 10 Part B (external; DEPLOYMENT_AND_OPERATIONS §10):
   - hosting decision, which also gives the real KMS (ADR-014) and the write-once anchor store (ADR-015);
   - Vietnamese counsel, with sign-off on the privacy notice, consent wording, retention periods and cross-border transfer;
   - an external penetration-test vendor;
   - a staging environment.
4. Product decisions still open:
   - plans and prices;
   - whether the order limit is soft or hard;
   - the AI provider;
   - the messaging channel.
5. Temporary-object shadowing:
   - decide on applying `0040` to the dev database; a human review is still open;
   - decide on `REVOKE TEMPORARY` (or `DISCARD TEMP` on release), the `platform_*` functions, a catalog guard, PostgreSQL 19, and which phase this work belongs to.
