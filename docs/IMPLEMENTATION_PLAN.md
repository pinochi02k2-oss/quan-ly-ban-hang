# Implementation Plan (Directive Phase 4)

Version 1.0 · 2026-11-27. Each phase ends with a **review gate**: a demo, a test report in PROJECT_STATUS.md and founder acceptance. Work on the next phase starts only after that acceptance. Phases are sliced into small, testable steps, and each step leaves `npm run ci` green.

## Phase 5 — Foundation (compliance + missing platform capabilities)
**Depends on:** approval of this document set. A remote git repository is recommended so that CI can run.

| Step | Deliverable | Acceptance criteria |
|---|---|---|
| 5.1 | Upgrade to NestJS 12 (ADR-012) | All 52 existing tests pass unchanged |
| 5.2 | Clean Architecture refactor of auth/members/audit (ADR-002) | No SQL in controllers; repositories typed; type-aware lint (`no-unsafe-*`) at 0 errors; dependency-cruiser rules pass |
| 5.3 | `packages/money` (ADR-003) | MONEY-01..05 pass; no-float lint rule active |
| 5.4 | Migration 0006 renames (ADR-004) | Full suite passes; RLS classification covers the renamed tables |
| 5.5 | Structured logging (pino), correlation IDs, problem+json errors, OpenTelemetry wiring | Log redaction test; error-shape contract test |
| 5.6 | Code-first OpenAPI + drift check (ADR-007) | `docs/api/openapi.json` generated; CI fails on drift |
| 5.7 | Redis + BullMQ + outbox fan-out, DLQ, schedules (ADR-008) | QUE-01..05 pass |
| 5.8 | Rate limiting, login lockout, MFA attempt limit | RATE-01..03 pass |
| 5.9 | Idempotency-key middleware + `idempotency_keys` | Replay returns the same response; a different body → 409 |
| 5.10 | Central Operations: operators, service authorizations, assignments, multi-tenant summary views (ADR-005) | OPS-01..08 pass |
| 5.11 | Role catalog re-mapped to the directive; `warehouse` removed | RBAC tests updated and passing |
| 5.12 | Simulator registry + production guard (ADR-010) | SIM-01, SIM-02 pass |
| 5.13 | Next.js shell: login, 2FA, tenant switcher, ops console skeleton, generated API client | Playwright: login + 2FA + role-based nav |
| 5.14 | CI green on GitHub Actions; gitleaks; SBOM | One recorded successful run (requires a remote) |

**Risks:** the NestJS 12 upgrade may have breaking changes (mitigation: do it first, on its own); the scope of the Central Ops views. **Gate:** demo of login, operator scoping and the queue; test report.

## Phase 6 — Core commerce
**Depends on:** Phase 5. Optionally Meta app approval (otherwise simulator + manual).
**Steps:**
1. Products, variants and live codes.
2. Customers, identities, addresses, consent.
3. Social accounts + credential vault + webhook intake (simulated FB).
4. Livestreams + comment ingestion (manual/CSV/simulated platform) + rule parser + review queue.
5. Orders (idempotent per comment) + stock reservation.
6. Payment ledger + transaction events + refunds/reversals/transfers.
7. `OrderFinancialCalculator` + summaries projector.
8. Bank-statement import + reconciliation + VietQR.
9. Policies module.

**Acceptance:**
- COD-01..08 and COD-13/14 pass; F-1..F-8 property tests pass at ≥ 10k runs; mutation score ≥ 90 % on financial;
- CMT-01..05 and ORD-01..02 pass;
- the cross-tenant suite covers every new route automatically.

**Gate:** demo of comment → order → payment → COD breakdown.

## Phase 7 — Export and approval
**Depends on:** Phase 6. Carrier sample templates from the founder for File B (otherwise only GHN/GHTK from their public docs, marked `NOT_VERIFIED`).
**Steps:**
1. Livestream-close workflow + consolidation job.
2. Address dataset + validation + carrier mappings.
3. Excel library spike (ADR-012) → `ExcelWriter` port.
4. Snapshots (versions/items/files) + hashing + staleness.
5. File A + File B + carrier templates.
6. Approval decisions/items/invalidations + backend checks V-1..V-9.
7. Approval UI (batch list, review grid, diff, history, downloads).
8. Notifications (in-app + email).

**Acceptance:** EXP-01..12, ADDR-01..04, APR-01..04 and APR-07..10, COD-09..12 all pass; Playwright review → approve flow.
**Gate:** live end → approval demo with simulated data clearly marked.

## Phase 8 — Shipping
**Depends on:** Phase 7. A **GHN or GHTK sandbox account** from the founder for `SANDBOX_VERIFIED` (otherwise the simulator only, and the phase gate says so).
**Steps:**
1. Carrier port + simulator with a waybill store.
2. First real adapter (sandbox).
3. Submission job (write-before-call, idempotency, lookup-before-retry).
4. Tracking (webhook/poll) + status mapping + state machine.
5. Retry failed items only.
6. Manual tracking import.
7. Carrier COD remittance reconciliation.

**Acceptance:** APR-05/06, SHP-01..04, TRK-01..03 pass, plus the items moved from Phase 7 at its acceptance (EXP-12, APR-01, and the "0 carrier calls" halves of APR-02/03 and COD-11/12); the sandbox contract test is recorded with its CI run ID.
**Gate:** an approved batch → sandbox waybills; no duplicates under fault injection.

**Accepted 2026-11-28 with the carrier simulator only.** Step 2 (first real adapter) and the sandbox contract test remain open and are done as soon as a sandbox account exists; they do not block Phase 9.

## Phase 9 — Automation and AI
**Depends on:** Phase 8. An AI provider account (otherwise rules-only, behind the same port).
**Steps:**
1. AI port + structured outputs + thresholds + review queue.
2. AI-assisted comment extraction.
3. Messaging templates + approved channels + consent checks.
4. Customer risk (explainable).
5. Shipper follow-up escalation.
6. Operational dashboards (shop + central).
7. Subscription plans + usage metering.

**Acceptance:** AI-01..06, RSK-01..03, FUP-01..04 pass; dashboard numbers reconcile with the source tables (test).
**Gate:** demo + guardrail test report.

**Accepted 2026-11-28** on the guardrail report and CI (no live demo), with rules-only AI and simulated channels. A real AI provider, messaging channel, plan list and prices are founder decisions still open; they do not block Phase 10.

## Phase 10 — Security, QA and production readiness
**Steps:**
1. Internal security review + third-party penetration test.
2. Load tests (NFR-2/3).
3. Failure-recovery tests.
4. Backup/restore drill BKP-01.
5. DSR and retention jobs.
6. KMS envelope encryption.
7. Audit head-hash anchoring.
8. Documentation review.
9. Deployment rehearsal on staging.
10. Legal sign-off.

**Acceptance:** 0 open critical/high pen-test findings; NFRs met; restore drill within RPO/RTO; counsel sign-off.
**Gate:** **explicit founder authorization** before any production deployment.

**Status 2026-11-28:** Part A (steps 1 internal review, 2–8) is done, green on CI and **accepted on 2026-11-28** with ADR-014/015 ([PHASE_10_REPORT](phase-10/PHASE_10_REPORT.md)). The pen test, step 9 (staging) and step 10 (legal sign-off) need the hosting decision, a vendor and counsel.

## Founder dependencies (blocking, by phase)
| Needed by | Item |
|---|---|
| P5 | Remote git repository (CI) · permanent repository location |
| P6 | Meta Business Verification + app review (optional; manual fallback otherwise) · sample bank statements |
| P7 | Carrier Excel templates/sample files |
| P8 | GHN or GHTK sandbox credentials (in a secret manager, not chat) |
| P9 | AI provider account (optional) · Zalo/SMS contracts (optional) |
| P10 | Hosting decision · Vietnamese counsel · pen-test vendor |
