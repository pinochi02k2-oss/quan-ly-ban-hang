# Project Status

_Last updated: 2026-11-27_

## Current gate
**Directive Phase 5 — Foundation: in progress on branch `phase-5/foundation` (nothing committed yet).**
⚠ **Blocked locally:** Windows Application Control blocks the rolldown native module that vitest needs, so tests cannot currently run on the dev machine (details below). Phases 2–4 were accepted on 2026-11-27.

## Phase tracker (Master Engineering Directive §19)
| Phase | Status | Evidence |
|---|---|---|
| 1 Discovery | ✅ Accepted 2026-11-27 | [Assessment v2](docs/DISCOVERY_AND_ARCHITECTURE_ASSESSMENT_v2.md) |
| 2–4 Specification, ADRs, plan | ✅ Accepted 2026-11-27 | docs/ (15/15 documents), ADR-001..012, [IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md) |
| 5 Foundation | 🔄 In progress | Steps below |
| 6–10 | Not started | |

## Phase 5 step status
| Step | Status | Verification actually executed |
|---|---|---|
| 5.1 NestJS 11 → 12.6.3 | ✅ | 52/52 tests passed unchanged (2026-11-27) |
| 5.2 Clean Architecture refactor + typed repositories | ✅ | Modules `identity`, `audit`, `outbox`, `platform`, `tenancy`; ports as abstract classes; Zod-parsed rows (0 untyped query sites in src); problem+json errors. Type-aware lint 0 errors; dependency-cruiser 0 violations; **negative control**: an injected cross-module + `pg` import in an application file was reported as 3 violations. 52/52 tests passed |
| 5.3 Money value object | ✅ | `apps/api/src/shared/domain/money.ts` (moved from the planned `packages/money`: the API's tsc `rootDir` cannot compile a sibling TS package; the web app never does money arithmetic). MONEY-01..06 passed (property tests at 10,000 runs; DB round trip at ±(10^19−1)). No-float lint rule; **negative control**: 3 violations reported (interface field, parameter, class field), `qty: number` not flagged |
| 5.4 Rename tables (ADR-004) | ✅ | Migration `0006_rename_to_directive_names.sql` (4 tables renamed, 8 functions recreated, because PostgreSQL stores function bodies as text). New regression test: no function body references an old table name. 60/60 tests passed |
| 5.5 Structured logging, request IDs, problem+json, OpenTelemetry | 🟡 Implemented, **tests not executed** | pino via nestjs-pino with redaction; request ID middleware; `/api/v1` prefix; OTel wiring (enabled only with `OTEL_EXPORTER_OTLP_ENDPOINT`; export **not verified**, no collector). Lint, typecheck and arch pass. Tests LOG-01, ERR-01/02 written, **not run** (blocker) |
| 5.6 Code-first OpenAPI + drift check | 🟡 Implemented, **tests not executed** | `docs/api/openapi.json` generated (15 paths). `npm run openapi:check` passes (it is in `npm run ci`). Tests API-01/02 written, **not run**. Note: @nestjs/swagger emits **OpenAPI 3.0.0**, not 3.1 as API_SPECIFICATION.md said; schemas generated with Zod's `openapi-3.0` target. Doc correction pending |
| 5.7–5.14 | Not started | |

## Findings during Phase 5
1. **Runtime bug introduced in 5.1, caught in 5.6:**
   - **Problem:** after the NestJS 12 upgrade, npm installed `@nestjs/platform-express` and `@nestjs/testing` under `apps/api/node_modules`, while `@nestjs/core` sat at the root. The compiled API (`npm run dev`) therefore could not load its HTTP driver.
   - **Why the tests missed it:** vitest resolves modules differently, so the tests kept passing.
   - **Fix:** clean reinstall → both packages hoisted. Verified by booting the compiled app in the OpenAPI CLI.
   - **Follow-up:** add a CI smoke step that boots `dist/main.js`.
2. **Local test blocker (open):**
   - **Symptom:** `node_modules/@rolldown/binding-win32-x64-msvc/rolldown-binding.win32-x64-msvc.node` fails with `ERR_DLOPEN_FAILED: An Application Control policy has blocked this file`. vitest 5 → vite 8 → rolldown needs it. Other native modules (@swc/core, lightningcss) load fine.
   - **Ruled out:**
     - an npm optional-dependency bug (a clean reinstall still fails);
     - the version being too new (pinning 1.3.2, published 2026-11-11, is also blocked);
     - the WebAssembly binding as a workaround (it loads, but cannot resolve Windows paths).

   No security setting was changed. The founder decides how to proceed.
3. `npm` install scripts are blocked by default on this machine (embedded-postgres, @swc/core); neither is needed so far.

## Test results (actually executed)
| Date | Command | Result |
|---|---|---|
| 2026-11-27 | `npm run ci` before Phase 5 | 52 passed (7 files) |
| 2026-11-27 | Phase 5 after step 5.4 (lint, arch, typecheck, vitest) | **60 passed, 0 failed (8 files)** |
| 2026-11-27 | Phase 5 after step 5.6: lint, arch, typecheck, openapi:check | All pass |
| 2026-11-27 | Phase 5 after step 5.6: vitest | **Did not start**: rolldown binding blocked by Windows Application Control (see Findings 2). 0 tests executed |
| — | GitHub Actions CI | Never executed (no remote repository) |

## Known technical debt / open risks
- Local test execution is blocked (Findings 2).
- API_SPECIFICATION.md / ADR-007 say OpenAPI 3.1; the reality is 3.0.0 → docs to correct.
- Static TOTP key (KMS in Phase 10); audit-chain tail truncation not detectable (anchoring in Phase 10).
- Local machine: no WSL2/Docker; the repository path exceeds the Windows 260-character limit (workaround in place).
- **The repository lives in a temporary session folder: move it to a permanent location.**
- No third-party integration exercised against a real sandbox.

## Founder actions outstanding
1. Decide how to unblock local tests (options presented 2026-11-27).
2. Create a remote git repository (also gives a Linux CI where tests run unaffected).
3. Hosting decision + Vietnamese counsel (before Phase 10).
4. Sandbox / partner accounts per IMPLEMENTATION_PLAN "Founder dependencies".
