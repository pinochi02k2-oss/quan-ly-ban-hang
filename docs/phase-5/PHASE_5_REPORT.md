# Phase 5 Report — Foundation

Date: 2026-11-27 · Branch `phase-5/foundation` (not merged into `main`) · Repository `github.com/pinochi02k2-oss/quan-ly-ban-hang` (private).
Status: **presented for founder acceptance**. The acceptance criteria are those of [IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md) §Phase 5.

## 1. Results per step
| Step | Acceptance criterion | Result | Evidence (actually executed) |
|---|---|---|---|
| 5.1 NestJS 12 | Existing tests pass unchanged | ✅ | 52/52 locally (before the Windows block) |
| 5.2 Clean Architecture | No SQL in controllers; typed repositories; type-aware lint 0; dependency rules pass | ✅ | Lint 0 errors; dependency-cruiser 0 violations (85 modules); negative control: an injected violation was reported as 3 errors |
| 5.3 Money | MONEY tests; no-float lint | ✅ | MONEY-01..06 in CI #1–#5 (property tests 10,000 runs); negative control: 3 violations reported |
| 5.4 Rename tables | Suite passes; classification covers renamed tables | ✅ | Migration 0006 recreates 8 functions; regression test for stale function bodies |
| 5.5 Logging / errors / OTel | Redaction test; error-shape test | ✅ · OTel **export not verified** | LOG-01, ERR-01/02 in CI. No collector available, so OTel export has not been exercised |
| 5.6 OpenAPI | Generated document; CI drift check | ✅ | API-01/02 in CI; `openapi:check` in every CI run. The document is OpenAPI **3.0.0** (docs corrected) |
| 5.7 BullMQ | QUE-01..05 | ✅ | CI #4 with a real Redis 7 service (5/5) |
| 5.8 Rate limiting | RATE-01..03 | ✅ (+RATE-04 Redis) | CI #2 and #4 |
| 5.9 Idempotency | Replay / conflict | ✅ | IDEM-01..07 in CI #2 and #4 |
| 5.10 Central Operations | OPS-01..08 | ✅ (+OPS-09/10) | CI #4 (10/10) |
| 5.11 Roles | RBAC tests updated | ✅ | CI #4; the migration also upgraded the populated dev database correctly |
| 5.12 Simulators | SIM-01, SIM-02 | ✅ (+SIM-03, INT-01) | CI #4 |
| 5.13 Next.js shell | Playwright: login + 2FA + role nav | ✅ | **E2E-01..03 passed in CI #7** (Chromium, real API + web + PostgreSQL); NAV-01/02 unit tests; manual local smoke 12/12 |
| 5.14 CI on GitHub | One recorded successful run | ✅ | Runs #1, #4 and #7 green. #7 covers every gate: verify (lint, arch, typecheck, OpenAPI and web-types drift, 96 api + 2 web tests, web build) and e2e |

## 2. CI run history (all runs of this phase)
| Run | Commit | Result | Notes |
|---|---|---|---|
| #1 | `f9996a0` | ✅ 66/66 | First CI run ever |
| #2 | `ec79fca` | ❌ 78/82 | 4 queue tests used topic names with digits, which violates the DB topic constraint (a test bug; the constraint behaved correctly) |
| #3 | `7a73dcc` | ❌ 0 tests | Migration 0010 used a permission code violating `permissions_code_check`; migrations rolled back |
| #4 | `c72f261` | ✅ **96/96** (14 files, 0 skipped) | Includes QUE with Redis, OPS, SIM |
| #5 | `12fd597` | ❌ verify ✅ (96/96 + 2/2, web build) · e2e ❌ 0 tests | Playwright loaded the e2e files as CommonJS, so `import.meta` was not allowed |
| #6 | `e0ff871` | ❌ verify ✅ · e2e 1/3 | E2E-01/02: `getByRole('alert')` also matched Next.js's own route announcer (test selector bug; app output correct) |
| #7 | `8ad1126` | ✅ **verify + e2e (3/3)** | [run 45950040618](https://github.com/pinochi02k2-oss/quan-ly-ban-hang/actions/runs/45950040618) |

## 3. Migrations added in Phase 5
`0006_rename_to_directive_names` · `0007_outbox_queue_lifecycle` · `0008_idempotency_keys` · `0009_roles_per_directive` · `0010_central_operations` · `0011_simulation_guard_readiness`.
All 11 migrations apply to a fresh database (`npm run db:verify-migrations`, run locally). 0006–0011 also applied cleanly to the populated dev database.

## 4. Incidents and lessons (transparent record)
1. **NestJS 12 hoisting bug:**
   - **Introduced in 5.1, caught in 5.6:** the compiled API could not load its HTTP driver, but the tests did not detect it.
   - **Fixed:** with a clean install.
   - **Now guarded:** every CI run boots the compiled app (`openapi:check`).
2. **Windows Application Control blocks the rolldown native module**, so vitest cannot run on the dev machine.
   - No security setting was changed.
   - Tests run in GitHub Actions instead.
   - Migrations, the web build and end-to-end smoke tests still run locally.
3. **Four CI failures caused by my own mistakes** (runs #2, #3, #5, #6).
   - **Countermeasure:** `npm run db:verify-migrations` runs locally before every push that touches migrations.
4. **Stale background process:** an API process from the Phase 0 smoke test kept port 3000. It was verified as our own process and stopped. Smoke tests now stop servers by port.
5. **Dependency hygiene:** new dependencies are pinned to versions published at least 2 weeks earlier; GitHub Actions are pinned by commit SHA.

## 5. Deviations from the plan (for acceptance)
- `Money` lives in `apps/api/src/shared/domain/money.ts`, not `packages/money` (the API's tsc `rootDir` constraint; the web app never computes money).
- ADR-005 refinement: operators are members of a platform tenant. Multi-tenant reads go through SECURITY DEFINER functions that derive the shops from the caller, with no `app.tenant_ids`.
- Web session refresh is not implemented yet: after the 15-minute access token expires, the user logs in again. To do in Phase 6 (Next.js proxy / route-handler refresh).
- Web UI is Vietnamese only; English strings are not yet extracted.

## 6. Known technical debt / risks carried forward
- OpenTelemetry export not verified (needs a collector in staging).
- Idempotency keys cannot cover a crash between commit and recording the response; financial use cases must also enforce DB-level uniqueness (FINANCIAL L-2).
- Static TOTP encryption key (KMS in Phase 10); audit-chain tail truncation detection (anchoring in Phase 10).
- Local vitest blocked by Windows Application Control.
- The repository still lives in a temporary session folder.
- No third-party integration exercised against a sandbox (all `DOCUMENTED` / `NOT_VERIFIED`).

## 7. Decisions requested
1. Accept Phase 5 (§1), including the deviations (§5).
2. Merge `phase-5/foundation` into `main` (via a pull request on GitHub).
3. Proceed to **Phase 6 — Core commerce**.
