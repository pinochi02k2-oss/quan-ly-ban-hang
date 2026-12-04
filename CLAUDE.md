# CLAUDE.md — working agreement for AI agents in this repository

## Project
LSC: a multi-tenant livestream commerce operating platform (SaaS + Central Managed Operations) for Vietnamese sellers.
- **Governing spec:** the Master Engineering Directive, as captured in `docs/DISCOVERY_AND_ARCHITECTURE_ASSESSMENT_v2.md` (approved 2026-11-27).
- **Status and gates:** `PROJECT_STATUS.md`.
- **Communication:** talk with the founder in **Vietnamese**. Code, identifiers and docs are in English.

## Phase discipline (directive §19–§20)
- Work only inside the current approved phase.
- Before a phase: explain what will be built, decisions, risks, assumptions and acceptance criteria.
- After a phase: report files changed, migrations, tests **actually executed** (with counts) and failures; update `PROJECT_STATUS.md`; then **stop and wait for founder acceptance**.
- Never make silent architectural changes. A change needs an ADR in `docs/ARCHITECTURE_DECISION_RECORDS/`.
- Never deploy, connect real customer/payment/social/carrier accounts, or commit or push without explicit permission.

## Handoff file
- Each time a major feature is completed or an important bug is fixed, proactively ask the founder whether to update `HANDOFF.md`. Ask in Vietnamese.
- Do not create or edit `HANDOFF.md` until the founder says yes.

## Commands
```sh
npm install
npm run ci                 # lint + typecheck + all tests (starts a throwaway PostgreSQL)
npm run db:local           # PostgreSQL without Docker (or docker compose up -d)
npm run db:provision-role  # first: creates lsc_app (superuser DATABASE_ADMIN_URL); db:migrate refuses without it
npm run db:migrate:status  # read-only: what a run would do
# db:migrate refuses while the held migration 0040 is pending (ADR-018, Proposed). To reach 0039 it takes the option
# --stop-before-held; the npm form `db:migrate -- -- --stop-before-held` was not run. db:seed and db:local call
# db:migrate without it and are refused by design until a decision on 0040. Neither option nor file applies 0040.
npm run dev                # API :3000
npm run audit:verify -- --tenant demo-a
```

## Non-negotiable rules (each has an authoritative doc — read it before touching the area)
| Area | Rule | Doc |
|---|---|---|
| Money | Only `OrderFinancialCalculator` computes money/COD. `numeric(19,0)` + bigint `Money`; **never `number` or float for money** | docs/FINANCIAL_AND_COD_RULES.md, ADR-003 |
| COD | Partial deposit ⇒ remaining merchandise balance; fully paid ⇒ 0 (shipping never added); only VERIFIED + reconciled transactions count; uncertain ⇒ PAYMENT_REVIEW_REQUIRED + blocked | FINANCIAL §4–5 |
| Approval | No carrier call without an APPROVED, non-invalidated item of the current, non-stale version. Hard-coded, not configurable | docs/ORDER_APPROVAL_WORKFLOW.md |
| Export | Fully paid orders always appear. Files are generated from immutable snapshots only | docs/EXCEL_EXPORT_SPECIFICATION.md |
| Tenancy | All DB access via `Db.withTenant()`; every tenant table has RLS + composite FKs; every route declares `@Public/@SelfScoped/@TenantCollection/@TenantResource` | docs/SECURITY_AND_PRIVACY.md |
| Central Ops | Operator access = assignment ∩ shop authorization, checked per request | ADR-005 |
| AI | Proposals only. It never confirms payments, changes money, approves, bypasses authz or deletes audit | ADR-009 |
| Integrations | Never claim a capability that isn't verified. Simulators are marked `isSimulated` and refused in production | docs/INTEGRATION_SPECIFICATION.md, ADR-010 |
| Architecture | Clean layers; no business logic or SQL in controllers; no `any` without a written reason | ADR-002 |
| Audit | Append-only, hash-chained; never update or delete | — |

## Coding conventions
- TypeScript strict. Zod at all boundaries. Money is a decimal string in the API.
- One use case per class. Controllers call exactly one use case.
- Every new tenant table needs: `tenant_id`, `UNIQUE (tenant_id, id)`, composite FKs, an RLS policy, grants, a test classification (the RLS test fails otherwise).
- Every mutating use case writes an audit record and, where others react, an outbox event in the same transaction.
- Tests first for financial and approval logic. Add each new rule to the catalog in docs/TEST_STRATEGY.md.
- Keep the docs in sync with the code in the same change.

## Known environment quirks
- Docker Desktop with WSL2 is installed on the dev machine (client and engine 29.9.3) but the engine may be stopped: starting it needs the founder's permission. Tests on Windows use the disposable PostgreSQL 16.16 provider; `npm run e2e:disposable` and the Docker provider need the engine. Playwright is refused on Windows (ADR-018 D8.3), so end-to-end tests run on CI only.
- The repository is at `C:\Projects\LiveCommerce`. `packages/db/src/embedded.ts` still copies the embedded PostgreSQL binaries to `%TEMP%\lsc-pg-native`, but only when their path is 240 characters or longer, which this location does not reach.
- Node 26 locally; the target is Node 24 LTS (`.nvmrc`).
