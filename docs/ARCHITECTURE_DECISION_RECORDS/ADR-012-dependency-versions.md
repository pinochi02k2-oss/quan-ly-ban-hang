# ADR-012 — Dependency versions, upgrade to NestJS 12, Excel library evaluation

**Status:** Accepted · 2026-11-27 · Directive §3 ("use current stable versions and verify compatibility")

## Context
Versions checked with `npm view` on 2026-11-27:
- **NestJS:** `@nestjs/core` latest is **12.6.3**. 11.2.12 is tagged `legacy`. Phase 0 installed 11.x by mistake.
- **`@nestjs/swagger`:** 12.1.3 requires NestJS 12.
- **Others:** next 16.4.6 · react 19.3.1 · bullmq 6.7.10 · ioredis 6.1.0 · pino 10.4.0 · nestjs-pino 5.3.2 · drizzle-orm 0.45.4 (1.0 in RC) · fast-check 4.11.0 · @playwright/test 1.65.1 · @stryker-mutator/core 10.1.1 · @opentelemetry/sdk-node 0.301.2 · zod 4.6.7 · vitest 5.1.2 · TypeScript 5.9 (6.x evaluated in Phase 5) · Node.js 24 LTS target (dev machine runs 26).
- **`exceljs`:** 4.4.0, last published **2024-12** (about 2 years without a release).

## Decision
1. **Phase 5:** upgrade to NestJS 12 before writing new modules, then add `@nestjs/swagger` 12. The existing test suite must pass unchanged.
2. **Pinning:** exact versions via `package-lock.json`. Renovate (or Dependabot) proposes updates weekly, and CI gates every update.
3. **Excel library:** in the Phase 7 spike, evaluate `exceljs` (maintenance risk) against alternatives. Criteria:
   - streaming write of large workbooks;
   - cell types (text phone numbers);
   - sheet protection;
   - licence;
   - maintenance activity;
   - security advisories.

   The `ExcelWriter` port isolates the choice.
4. **Load tests:** k6 is a standalone binary (not an npm package). CI installs it via its official GitHub Action.

## Verification
CI runs `npm audit --audit-level=high`. A version table is maintained in SYSTEM_ARCHITECTURE.md §9.
