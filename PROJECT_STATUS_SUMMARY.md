# LSC — Project Status Summary

Date: 2026-11-28 · Branch `phase-10/readiness` · Commit `ecd04bf` · Latest CI: run #115 (success).
Sources: the code, migrations, tests, CI results and `docs/`. A feature is listed as implemented only when code for it exists.

**Status codes**

| Code | Meaning |
|---|---|
| **T** | Implemented and tested: an automated test runs it in CI. "(sim)" = against a simulator only |
| **P** | Implemented but not fully tested, or only part of the requirement is built (the note says which) |
| **D** | Designed (in the requirements or specs) but not implemented |
| **N** | Not started and not designed beyond a mention |
| **B** | Blocked by an external dependency |

**Headline:** the backend is broad and well tested against simulators. The web UI covers a small part of it. No real external service is connected, nothing is deployed, and a full local run has not been verified recently.

## 1. Overview and architecture
A multi-tenant SaaS for Vietnamese livestream sellers, with a central managed-operations mode. Flow: live comments → orders → payments/COD → Excel export → human approval → carrier submission → tracking → COD remittance.

- **Shape:** modular monolith (ADR-001), Clean Architecture enforced by dependency-cruiser.
- **Backend:** NestJS 12 (`apps/api`, 23 module folders), outbox worker, BullMQ/Redis (optional in development).
- **Frontend:** Next.js 16 (`apps/web`), server-side session, BFF routes.
- **Database:** PostgreSQL 16, row-level security per shop, composite foreign keys (`packages/db`).
- **Invariants:** money is bigint / `numeric(19,0)`; audit and outbox in the same transaction; simulators are refused in production.
- **Decisions:** ADR-001 to ADR-015.

## 2. Development phases

| Phase | State |
|---|---|
| 1 Discovery; 2–4 Specification, ADRs, plan | Accepted 2026-11-27 |
| 5 Foundation | Accepted 2026-11-27 |
| 6 Core commerce | Accepted 2026-11-27, with deviations |
| 7 Export and approval | Accepted 2026-11-28, with deviations |
| 8 Shipping | Accepted 2026-11-28 **with the carrier simulator only** |
| 9 Automation and AI | Accepted 2026-11-28; rules-only AI, no live demo |
| 10 Security/QA, Part A (10.1–10.8) | Accepted 2026-11-28 with ADR-014/015 |

**Incomplete**

| Item | State | Blocker |
|---|---|---|
| 8.7 real GHN/GHTK adapter and sandbox contract test | B | Carrier sandbox account and sample files |
| 10 Part B: penetration test | B | Vendor, staging |
| 10 Part B: staging deployment rehearsal | B | Hosting decision |
| 10 Part B: legal sign-off | B | Vietnamese counsel |
| Production deployment | Not authorized | Founder authorization |

## 3. Features

### 3.1 Platform, identity, operations
| Feature | Status | Note |
|---|---|---|
| Login, TOTP 2FA, refresh rotation, rate limits | T | |
| RBAC with fixed system roles; change a member's roles | T | |
| Custom roles | D | Roles are read-only through the API |
| Staff invitation, add or deactivate a member | D | No API. A membership disabled in the database is cut off at once (tested) |
| Session list and revoke | D | Logout only |
| Tenant provisioning with default roles, policies, plan | P | Database function used by the seed and tests; no operator API or CLI |
| Tenant suspend/reactivate | P | Login honours `status`; no way to set it; jobs not verified to stop |
| Tenant settings (timezone, language, branding) | D | Vietnam time is hard-coded |
| Managed-operations authorization and operator access | T | |
| Hash-chained append-only audit log | T | |
| Tenant isolation (RLS, cross-tenant route suite) | T | |
| Idempotency keys, outbox, queues, dead letters | T | The `queue:replay` command itself is untested |
| Versioned, owner-approved policies | T | A configurable consolidation-merge policy (FR-POL-1) is not present |

### 3.2 Catalog, customers, orders, live
| Feature | Status | Note |
|---|---|---|
| Products, variants, sellable quantity, stock reservation, waitlist | T | |
| Customers, identities, addresses, encrypted PII, consent records | T | |
| Customer history views | D | The data exists; there is no history endpoint (only the data-subject export) |
| Duplicate-customer merge proposals | D | |
| Orders: create, edit, confirm, cancel | T | |
| Exception codes | T | Manual on-hold with reasons (part of FR-ORD-3): D |
| Address validation (34 provinces / 3,321 wards) | P | Logic tested; the dataset is marked NOT_VERIFIED |
| Livestreams, lineup, start/end, automatic consolidation | T | Platform-detected start/end: B |
| Comment intake: signed webhook and CSV import | T (sim) | |
| Rule-based Vietnamese comment parser, review queue | P | Tested with constructed examples; quality on real comments unverified |
| Assisted comment capture | D | |

### 3.3 Messaging, AI, analytics, privacy, billing
| Feature | Status | Note |
|---|---|---|
| AI port, masking, guardrails, review queue | T (sim) | |
| A real AI provider | B | Provider choice and account; production is rules-only |
| Message templates, consent-checked drafts and sends | T (sim) | Clipboard and simulator only |
| Real messaging channel (Zalo, SMS, Messenger) | B | Contracts and accounts |
| Customer risk indicators | T | |
| Shipper follow-up escalation | T (sim) | No real carrier channel; schedule not wired |
| In-app notifications | P | Only approval (3 kinds) and follow-up hand-off. Livestream ended, export complete, address issue, payment discrepancy, carrier result notices: D |
| E-mail notifications | D | |
| Voice/SMS/Zalo notifications | N | |
| Shop dashboard | T | |
| Central-ops dashboard | P | Plan and orders per shop; operational costs not measured |
| Plans, limits, usage metering | T | Only the internal UNLIMITED plan; no way to change plans in the product |
| Invoicing, payment collection, e-invoice | N | |
| Data-subject export and erase; retention jobs | T | Periods need counsel; schedule not wired. Correction uses ordinary updates |
| Privacy-notice versioning | P | Consent records store a notice version string only |
| Advertising management | N | Out of MVP |

## 4. Database and backend
- **Migrations:** `0001`–`0038`; they apply to an empty database in CI. Final schema about 93 tables (restore-drill count).
- **Unverified:** upgrading a **populated** database through the newer migrations; the state of the local database on this machine.
- **API:** 133 operations on 116 paths, OpenAPI at `docs/api/openapi.json` (drift-checked in CI).
- **Envelope encryption (ADR-014):** T with local and simulated key providers; real KMS: B.
- **Audit anchoring (ADR-015):** T with a simulated store; real write-once store: B; **disabled by default in production**.
- **Backup/restore:** logical dump and restore drill T; point-in-time recovery and RPO/RTO: B.
- **Operator CLIs** (`db:seed`, `keys`, `audit:anchor`, `audit:verify`, `queue:replay`): P. The logic underneath is mostly tested; the commands are not run by any automated test.
- **Scheduled jobs:** handlers exist; **no schedule is wired**.
- **File storage:** export files live in PostgreSQL; object storage: D.

## 5. Frontend
Vietnamese only.

| Screen | Actions | Status |
|---|---|---|
| Login and 2FA enrolment | Full | T (E2E) |
| Role-based navigation | — | T |
| Dashboard, members, audit log | View only | T (E2E) |
| Export batches: review, download, approve, dispatch | Yes | T (E2E, sim) |
| Notifications | View, mark read | T (E2E, approval notice) |
| Shipments; central operations (with shop switcher) | View | P (no E2E visit) |
| Products, customers, orders, payments, reconciliation, livestreams, comment review, policies, shipping accounts, messaging, AI review, data-subject requests, plan | None | D: **API only** |

Also: no session refresh in the web app (re-login after 15 minutes); accessibility and small-screen targets (NFR-6) unverified.

## 6. Payments and COD

| Feature | Status | Note |
|---|---|---|
| `OrderFinancialCalculator` (only source of money and COD) | T | Property tests; mutation score 95.01 % |
| Record, verify, reject, with separation of duties | T | A reference to evidence is stored; there is no evidence file upload |
| Refunds and reversals | T | |
| Disputes and chargebacks | P | The calculator and schema know them; no API to record them |
| Bank statement import and matching | T | Generic CSV only; Excel import: D; real bank formats unverified |
| Bank/aggregator feeds | B | Agreement |
| VietQR per order | P | Payload and CRC tested; not scanned in real banking apps |
| Deposit **requirement** by policy | T | Sending a deposit **request** to the buyer (FR-PAY-3): D |
| COD remittance import and classification | T (sim) | Generic CSV; real carrier statements unverified |
| Payment gateway / card acquiring / holding funds | N | Out of scope by design |

## 7. Excel export and approval

| Feature | Status | Note |
|---|---|---|
| File A (shop summary, 7 sheets) from immutable snapshots | T | |
| File B (carrier import), template `GENERIC_CARRIER` v1 | T | Golden-file test. **Real carrier templates: B** |
| Version staleness and regeneration; checksum download | T | |
| Formula-injection protection; 10,000-row budget | T | Opening in desktop Excel not verified here |
| Approval: all / selected / reject, checks V-1..V-9, invalidation, history | T | |
| No carrier call without a valid approval (code and database) | T (sim) | |
| Dispatch, idempotency, retry of failed items only | T (sim) | |
| Import of carrier portal results (tracking codes) | T | Generic CSV |

## 8. Integrations
**None is connected to a real provider.** No outbound HTTP client was found in the API code; OpenTelemetry export is optional and off by default.

| Integration | Registry level | Status |
|---|---|---|
| Facebook Page Live comments, OAuth | DOCUMENTED | B (Meta app review); simulator and CSV only |
| TikTok Shop / TikTok Live | NOT_VERIFIED | B (no verified official access); CSV only |
| Social token-expiry monitoring | — | D |
| GHN, GHTK | DOCUMENTED | B (sandbox); simulator and File B |
| Viettel Post, J&T, SPX | NOT_VERIFIED | N (File B path only, generic template) |
| VietQR | DOCUMENTED | P (see §6) |
| Bank API, AI provider, Zalo ZNS | NOT_VERIFIED | B |
| Carrier tracking webhooks | — | D (polling only) |

## 9. Testing and CI/CD

**CI run #115** (commit `ecd04bf`): all four jobs succeeded.

| Suite | Result |
|---|---|
| API unit and integration (51 files) | 396 / 396 |
| Web unit | 6 / 6 |
| Load, connection-loss and restore tests | 5 / 5 |
| E2E (Playwright) | Job succeeded (6 tests in the specs) |
| Mutation, financial calculator | 95.01 % (419/441); 22 mutants survive |

- **No failing test.** The many red marks in the mutation job summary are expected: a killed mutant appears as a failed test run.
- **Load (CI runner, 2 vCPU, not production capacity):** 50 comments/s with p95 about 17 ms in #115; File A/B for 2,250 orders under 1 s (#112).
- **Also in CI:** secret scan, dependency audit, lint, architecture rules, typecheck, OpenAPI drift, web build.
- **Locally:** vitest cannot start (Windows Application Control blocks a native module); CI is the test runner.
- **CD:** none. No staging, no deployment pipeline.
- **Availability target (NFR-4):** not measured.

## 10. Security and known risks
**In place and tested:** RLS and cross-tenant suite, 2FA for privileged roles, CSRF/origin checks, CSP and HSTS, PII encryption with per-shop keys, PII-free audit and logs, formula-injection protection, webhook signature and replay checks. The internal review found 0 critical/high; 3 medium were fixed.

**Risks and gaps**
- No third-party penetration test.
- CSP still allows `'unsafe-inline'`.
- TOTP seeds, integration credential vault and lookup-hash keys are static keys; no real KMS.
- Production audit anchoring is off, so a database superuser could rewrite history undetected.
- 7 moderate dependency advisories accepted.
- Idempotency does not cover a crash between commit and recording the response.
- A follow-up reminder can be sent twice in one failure case (ADR-013).
- `main` holds only Phase 0; Phases 5–10 (115 commits) live on the phase branches, pushed to `origin` but not merged. The repository is now at `C:\Projects\LiveCommerce`; `.env`, the local database and demo passwords exist only on this machine.
- Local Node is 26; the target is 24. The Docker daemon is not running.

**Documentation defects found (not fixed)**
- `CLAUDE.md`, `README.md`, `SYSTEM_ARCHITECTURE.md` name `Db.withTenant()`; no such method exists (it is `inTenant`). The ESLint rule seen only restricts importing `pg` outside infrastructure.
- `SECURITY_REVIEW.md` calls the `exceljs` path production; `exceljs` is a development dependency.
- `TEST_STRATEGY.md` status cells are stale for several rows (for example APR-01..10).
- `PROJECT_STATUS.md` "Test results" table stops at CI #7.
- `PROJECT_STATUS.md` (debt list, founder action 2) still says the repository is in a temporary session folder, and `CLAUDE.md` still says the path exceeds 260 characters; both are stale since the move to `C:\Projects\LiveCommerce`.

## 11. Outstanding decisions and blockers

| Needed | Unblocks |
|---|---|
| Hosting (Vietnamese cloud or Singapore region) | Staging, PITR, KMS, anchor store, pen-test target |
| Vietnamese counsel | Privacy notice, consent wording, retention, DSR deadline, cross-border transfer |
| Pen-test vendor | Phase 10 acceptance criteria |
| First carrier, sandbox, File B sample, result and remittance files | 8.7 |
| Official administrative data check (Decision 19/2025) | Address dataset verification |
| Sample bank statements; VietQR check in three banking apps | Payments verification |
| Meta Business Verification (optional) | Facebook comments |
| Plans and prices; soft or hard order limit | Billing |
| AI provider; messaging channel | Real AI and sending |
| Merge to `main` | Safety of the work |

## 12. Run locally
**Not verified today.** The last recorded full smoke run was in Phase 5. `.env`, `node_modules` and seed credentials exist on this machine. **Do not overwrite `.env`.** Commands are for PowerShell, from the repository root.

```powershell
npm install
npm run db:local               # window 1: PostgreSQL without Docker, keep running
npm run db:migrate
npm run db:load-admin-units    # administrative dataset for address checks
npm run db:seed                # first time only; fails if the demo shops already exist
npm run dev                    # window 2: API on http://localhost:3000
npm run worker                 # window 3: outbox worker (inline without Redis)
npm run dev -w @lsc/web        # window 4: web on http://localhost:3001
```
- On a new machine only, first run `Copy-Item .env.example .env` and replace the placeholder secrets.
- Demo accounts are in `.seed-credentials.local.json`. Owners must enrol 2FA with an authenticator app.
- The seed creates shops and users only: no products, orders or livestreams.

Checks that run on this machine:
```powershell
npm run lint
npm run arch
npm run typecheck
npm run openapi:check
npm run db:verify-migrations
```
Tests (blocked on this machine; run in CI): `npm test`, `npm run test:load -w @lsc/api`, and `npx playwright test` in `apps/web`.

## 13. Recommended next steps
1. **Protect the work:** merge the phase branches to `main` through a pull request.
2. **Prove it runs:** a local run and a walk-through of the main flow; record what breaks.
3. **Decide the web UI scope for a pilot.** This is the largest gap: products, livestream and comment review, orders, payments first.
4. **Start the external items with long lead times:** carrier sandbox, counsel, hosting, Meta verification.
5. **Close small product gaps needed by a pilot:** staff invitation and deactivation, tenant provisioning tool, job schedules, missing notices.
6. **Fix the documentation defects** in §10.
7. **After hosting:** staging, real KMS and anchor store, penetration test. Deploy to production only with explicit authorization.

Each step needs founder approval before work starts.
