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

## Phase 7 spike result — Excel library (2026-11-27)
**Decision:** `write-excel-file` **4.1.1** (MIT, published 2026-06-08, one dependency: `fflate`), behind the `ExcelWriter` port (`modules/exports`).

**Candidates evaluated** (`npm view` / `npm audit` on 2026-11-27):

| Library | Licence | Last release | Dependencies | Audit | Verdict |
|---|---|---|---|---|---|
| write-excel-file 4.1.1 | MIT | 2026-06-08 | 1 (fflate) | clean | **chosen** |
| exceljs 4.4.0 | MIT | 2023-10-19 (no release since) | 9 | 2 moderate (vulnerable `uuid`, no fixed exceljs) | rejected for production; kept as a **test-only** reader |
| xlsx (SheetJS) 0.18.5 on npm | Apache-2.0 | stale on npm (newer builds only off-registry) | 7 | known advisories without a fixed npm release | rejected |
| xlsx-populate 1.21.0, excel4node 1.8.2 | MIT | 2025 | 4 / 11 | not needed | not pursued |

**Spike evidence** (prototype in a scratch folder, then the adapter in the repo; both files read back with exceljs):
- **Cells:** text cells keep leading zeros (`0912345678`); money is an exact integer cell with format `#,##0`; multi-line cells wrap; Vietnamese stays NFC; formula-looking text is stored as text with a leading `'`.
- **Layout:** multiple sheets, bold header, frozen header row.
- **Autofilter and sheet protection** are not built into the library. They are added by a 20-line "feature" that inserts `<autoFilter>` / `<sheetProtection>` in ECMA-376 element order; exceljs reads both back.
- **Scale:** 10,000 rows in 259 ms, about +20 MB heap, 334 KB file.

**Trade-offs accepted:**
1. **Not row-streaming:** the library builds the sheet in memory before zipping. 10k orders are far inside budget, and EXP-09 guards time and heap in CI. The port allows a streaming adapter later if live sizes demand it.
2. **Whole-sheet protection** (no password, sorting and filtering allowed) instead of per-column locking. Protection is a deterrent, not security (EXCEL §5).
3. **Two Excel libraries:** exceljs is a devDependency only. Production code cannot import it, and `npm audit --omit=dev` stays clean.
