# Discovery & Architecture Assessment — v2.0

| | |
|---|---|
| Status | **APPROVED by founder 2026-11-27 with all §17 recommendations.** |
| Date | 2026-11-27 |
| Governing input | **MASTER ENGINEERING DIRECTIVE** (received 2026-11-27). It supersedes the founder brief and `docs/DISCOVERY_AND_ARCHITECTURE.md` (v1.0) wherever they conflict. |
| Relationship to existing code | Foundation code ("Phase 0", commit `65991e8`) was built **before** the directive arrived. §A records exactly where it complies and where it must change. |

Abbreviations used: **COD** cash on delivery · **RLS** PostgreSQL Row-Level Security · **RBAC** role-based access control · **DDD** Domain-Driven Design · **ADR** Architecture Decision Record · **PDP** personal data protection · **DSR** data-subject request · **SoD** separation of duties · **TOTP** time-based one-time password · **SSE** server-sent events · **ISV** independent software vendor.

---

## A. Repository inspection and directive conformance

**Repository state:** one commit, 69 files. It has npm workspaces `packages/db` (5 SQL migrations, migration runner, local PostgreSQL) and `apps/api` (NestJS API, outbox worker, platform CLIs), plus 52 automated tests (last executed 2026-11-27, 52 passed) and documentation in `docs/`.

| Directive requirement | Current state | Verdict | Action |
|---|---|---|---|
| Modular monolith, NestJS, TypeScript strict, PostgreSQL + RLS | Yes | ✅ Compliant | — |
| Tenant isolation, server-side permissions | RLS on all tenant tables, composite FKs, generated cross-tenant suite with negative control | ✅ Compliant | Extend to every new module |
| Audit logging | Append-only hash-chained `audit_events` | ✅ Compliant | Rename → `audit_logs` (ADR-004) |
| Outbox for event-driven flows | `outbox` table + relay | ✅ Compliant | Add Redis/BullMQ fan-out (§4) |
| Clean Architecture: no business logic in controllers | `MeController` and `HealthController` run SQL directly; services mix SQL (infrastructure) with rules (application) | ❌ **Gap** | Introduce domain/application/infrastructure layers with repository ports (ADR-002) |
| No `any` without justification | `pg` query rows are implicitly `any` (28 query sites) | ❌ **Gap** | Typed repository results + Zod row parsing; lint rule `no-unsafe-*` |
| OpenAPI / Swagger | None | ❌ Gap | `@nestjs/swagger` + contract tests |
| Redis, BullMQ, scheduled jobs, dead letters | DB-polled outbox only | ⚠ Partial | Phase 5 completion |
| Centralized logs, metrics, tracing | Nest default logger only | ❌ Gap | Structured JSON logs (pino), correlation IDs, OpenTelemetry |
| Error handling | Nest default | ⚠ Partial | RFC 9457 problem+json, error codes catalog |
| Rate limiting | None | ❌ Gap | Redis-backed limiter (login, MFA, webhooks, API) |
| Central Operations Mode with explicit shop authorization | Not designed in code (single-tenant memberships only) | ❌ **Gap** | §3.2, ADR-005 |
| Roles per directive (ops admin, shop manager, CS agent, order staff, finance reviewer, system admin, auditor) | 8 roles incl. `warehouse`, `live_operator` | ⚠ Partial | Re-map roles (§11.2). Remove `warehouse` (directive: not a warehouse business) |
| Money: decimal-safe, DB numeric, money abstraction | No money tables yet. v1 proposed `bigint` VND | ⚠ Decision | ADR-003: `numeric(19,0)` + `Money` value object (§7.1) |
| Next.js frontend | v1 proposed React + Vite | ⚠ Decision | Switch to Next.js (ADR-006) |
| Documentation set (CLAUDE.md, PROJECT_STATUS.md, 12 specs, ADRs) | Partial (3 docs) | ❌ Gap | Directive Phase 2 deliverable |
| CI/CD on GitHub Actions | Workflow written, **never executed** (no remote) | ⚠ Partial | Needs a remote repository |
| Docker | Compose file present. Docker cannot run on this machine (no WSL2) | ⚠ Partial | Docker-free fallback exists; CI uses containers |

**Conclusion:** the Phase 0 code is a sound base for directive Phase 5 (Foundation), but it is **not yet compliant** with the Clean-Architecture, typing, observability and Central-Operations requirements. I propose keeping it and bringing it into compliance in Phase 5, rather than rewriting it.

---

## 1. Product scope

**Mission:** run the whole livestream-commerce order lifecycle for Vietnamese sellers, both as self-serve SaaS and as a Managed Operations Center operated by our company for shops that authorize it.

**In scope**
- **Channels:** Facebook Page lives and TikTok lives (subject to §12), plus manual and CSV capture for all channels.
- **Comments to orders:** comment ingestion, customer identification, product and variant recognition (rules + AI with confidence), order creation, duplicate prevention.
- **Money:** payment and deposit ledger, reconciliation, centralized COD engine, refunds and reversals.
- **Post-live pipeline:** consolidation, address validation, two Excel files (shop summary + carrier import), immutable export snapshots.
- **Approval:** mandatory human approval gate, backend-enforced.
- **Shipping:** multi-carrier adapters, idempotent submission, tracking, normalized statuses, shipper follow-up escalation.
- **Communication:** customer messaging (templates, approved channels only), notifications, voice/notification services through adapters.
- **Customer risk:** explainable, configurable risk indicators with human review.
- **Analytics and business:** dashboards, analytics, subscription and billing, usage metering.
- **Governance:** automation policies, audit, privacy (consent, retention, export/deletion).
- **Optional later:** advertising management services (a separate module, out of the MVP).

**Explicit non-goals:** warehouse receiving, storage and bin management (directive §1). Inventory is limited to **sellable quantity per variant**, used for live allocation (assumption A-7). Also out: holding customer funds, card acquiring, marketplace storefront, native mobile apps (v1).

---

## 2. Business workflows

### 2.1 End-to-end lifecycle
```
Livestream ─► Comment ingestion ─► Customer identification ─► Product recognition ─► Order (draft)
   ─► Customer communication (confirm / request deposit) ─► Payment & deposit verification
   ─► Livestream ends ─► Consolidation ─► COD calculation ─► Address validation
   ─► Excel (File A + File B) ─► Immutable export batch ─► Manager approval
   ─► Carrier submission (approved orders only) ─► Tracking ─► Shipper follow-up ─► Delivery / return
   ─► Reconciliation (carrier COD remittance) ─► Analytics
```

### 2.2 Key state machines (authoritative definitions go in AUTOMATION_WORKFLOWS.md)
| Aggregate | States |
|---|---|
| Livestream | SCHEDULED → LIVE → ENDED → CONSOLIDATING → CONSOLIDATED (→ ARCHIVED) |
| Live comment | RECEIVED → PARSED (rule/AI) → {MATCHED_ORDER, NEEDS_REVIEW, IGNORED, DUPLICATE} |
| Order | DRAFT → CONFIRMED → READY_FOR_EXPORT → IN_BATCH → APPROVED → SUBMITTED → SHIPPED → {DELIVERED, RETURNED, CANCELLED} (+ ON_HOLD with exception codes) |
| Order payment status | 10 statuses, derived only, never set by hand (§7.3) |
| Export batch version | DRAFT → GENERATED → PENDING_APPROVAL → {APPROVED, PARTIALLY_APPROVED, REJECTED} → SUBMITTING → {SUBMITTED, PARTIALLY_SUBMITTED}; any change ⇒ STALE / SUPERSEDED |
| Carrier batch job item | QUEUED → REQUESTING → {SUCCEEDED, FAILED_RETRYABLE, FAILED_FINAL, UNKNOWN_NEEDS_RECONCILIATION} |
| Shipment | CREATED, PICKUP_PENDING, PICKED_UP, IN_TRANSIT, AT_DELIVERY_HUB, OUT_FOR_DELIVERY, DELIVERED, DELIVERY_FAILED, RETURNING, RETURNED, CANCELLED |
| Follow-up task | SCHEDULED → SENT(n) → AWAITING_RESPONSE → {ESCALATED(n+1), RESOLVED, STOPPED, HANDED_TO_STAFF} |

---

## 3. Multi-tenant architecture

### 3.1 SaaS mode (pool model)
- One database and shared schema. Every tenant-owned table has `tenant_id NOT NULL`, composite FKs `(tenant_id, id)`, and an RLS policy for the runtime role `lsc_app` (NOSUPERUSER, NOBYPASSRLS, owns no tables). This is already implemented and tested.
- Tenant context is set per transaction (`set_config(..., true)`) from the signed token, never from client input.
- Each tenant owns its own users, social connections, livestreams, customers, products, orders, payments, shipping accounts, automation rules, templates, reports, subscription and usage, as the directive's §4A list requires.

### 3.2 Central Operations Mode (new — ADR-005)
The company operates as a **platform operator organization**. Operators are platform users who get **no tenant access by default**.

| Entity | Purpose | Key rules |
|---|---|---|
| `service_authorizations` (tenant-owned) | The shop's explicit consent to managed operations | Granted by the shop owner. Lists scopes (e.g. `orders`, `payments.review`, `messaging`, `shipping`), `valid_from`/`valid_until`, revocable at any time. Changes are audited in the tenant's own log. |
| `operator_assignments` | Which operator works on which authorized shop, in which operator role | Valid only while a matching authorization is active. Effective permissions = role permissions ∩ authorized scopes. |
| Operator roles | Operations administrator, shop manager (operator side), customer-service agent, order-processing staff, finance reviewer, system administrator, auditor | System administrator has platform-config rights only. Never implicit tenant data access. |

**Enforcement**
1. **Writes:** always in a single-tenant context, exactly as for shop staff. The guard resolves `(operator, tenant)` → assignment ∩ authorization and loads permissions fresh on every request. Revoking takes effect on the next request.
2. **Central dashboard reads:** a request may open a *multi-tenant read context* (`app.tenant_ids` = the server-computed set of tenants this operator is authorized for). Only specific SELECT-only RLS policies on summary views honor it. All base tables keep single-tenant policies. Each such query is audited.
3. **Support break-glass** is separate from managed operations. It is time-boxed, reason-logged and approved by the owner (v1 §4.5).
4. **Tests:** the operator-specific cross-tenant suite proves an unassigned shop, an expired or revoked authorization, and an out-of-scope action are each refused, both on writes and in dashboard aggregates.

---

## 4. System architecture

```
                  ┌──────────── Next.js web (tenant app + central ops console) ────────────┐
                  │  role-based UI · Vietnamese-first i18n · calls REST API only            │
                  └───────────────────────────────┬────────────────────────────────────────┘
                                                  │ HTTPS (REST, OpenAPI 3.0)
┌─────────────────────────────── NestJS modular monolith (apps/api) ───────────────────────────────┐
│ interface layer   controllers · DTO validation (Zod) · guards (auth, tenant, permission, rate)   │
│ application layer use cases · transactions · policies · publishes domain events → outbox         │
│ domain layer      entities · value objects (Money, Phone, Address) · domain services             │
│                   (OrderFinancialCalculator, ApprovalPolicy, ShipmentStateMachine) — no I/O      │
│ infrastructure    repositories (pg/Drizzle) · adapters: social, AI, carriers, payments,          │
│                   messaging, voice, storage, Excel · simulators (clearly flagged)                │
└───────────────┬──────────────────────────────┬────────────────────────────┬──────────────────────┘
                │                              │                            │
         PostgreSQL 16+                 Redis + BullMQ                S3-compatible storage
   (RLS, numeric money, outbox)   (queues, schedules, DLQ, limits)   (exports, proofs, labels)
                                               │
                         apps/worker: outbox relay → queues → job handlers
                         (consolidation, Excel, carrier submission, tracking, follow-up, AI)
Observability: pino JSON logs + correlation IDs → OpenTelemetry (traces, metrics) → backend TBD
```

**Rules (enforced by lint and architecture tests):**
- The domain layer imports nothing from Nest, pg or vendors.
- Controllers call exactly one use case.
- Vendor adapters may only be imported by the infrastructure layer.
- Carrier `createOrder` is reachable only from the carrier-submission job.
- `OrderFinancialCalculator` is the only code that computes money totals.

**Repository layout (target)**
```
apps/web            Next.js
apps/api            NestJS HTTP + module wiring
apps/worker         BullMQ consumers (same modules, different entrypoint)
packages/domain     pure domain per module (entities, value objects, domain services)
packages/money      Money value object + rounding policy (no float)
packages/db         migrations, migration runner, local PostgreSQL
packages/contracts  OpenAPI-generated types shared with web
packages/adapters/* one package per external provider + simulator
```

---

## 5. Module boundaries (24 modules, directive §5)

| # | Module | Owns (entities) | Core use cases | Emits events | Depends on |
|---|---|---|---|---|---|
| 1 | Tenant Management | tenants, service_authorizations, tenant_settings | provision, suspend, grant/revoke managed ops | tenant.*, authorization.* | Audit |
| 2 | AuthN & AuthZ | users, tenant_members, roles, permissions, operator_assignments, sessions | login, 2FA, RBAC, operator scoping | auth.* | Tenant |
| 3 | Social Integrations | social_accounts, integration_credentials, webhook_events | connect page/account, token refresh, webhook intake | social.connected, webhook.received | Privacy |
| 4 | Livestream Management | livestreams, livestream_items | schedule, start, end, product lineup | livestream.ended | Products |
| 5 | Live Comment Ingestion | live_comments | ingest (webhook/SSE/poll/manual), dedupe, order by platform timestamp | comment.received | Social |
| 6 | Products & Variants | products, product_variants, live_codes, stock_levels | CRUD, codes, sellable quantity | product.* | — |
| 7 | Customer Management | customers, customer_identities, addresses, consent_records | identify, merge, history | customer.* | Privacy |
| 8 | Customer Risk | customer_risk_events, risk_policies | explainable indicators, review | risk.flagged | Customers, Shipments |
| 9 | Order Management | orders, order_items, order_exceptions | create from comment, edit, consolidate, cancel | order.* | Products, Customers, Financial |
| 10 | Payments & Deposits | payment_transactions, refunds, payment_evidence | record, verify, reject, refund, reverse | payment.* | Financial |
| 11 | Payment Reconciliation | reconciliation_runs, reconciliation_items, order_payment_summaries | match bank/provider statements, carrier COD remittance | reconciliation.* | Payments, Shipments |
| 12 | Customer Messaging | message_templates, conversations, messages | draft (AI), approve, send via approved channel | message.* | Social, AI |
| 13 | AI Processing | ai_requests, ai_extractions, review_queue_items | extract intent/product/qty, draft text, classify exceptions | ai.extraction.* | — (adapter only) |
| 14 | Excel Export & Import | order_export_batches, order_export_versions, order_export_items, export_files, carrier_templates | generate File A/B, checksum, stale detection, tracking import | export.* | Financial, Orders |
| 15 | Order Approval | order_approval_requests, approval_decisions, approval_items | review, approve all/selected, reject, invalidate | approval.* | Export |
| 16 | Shipping Integrations | shipping_accounts, carrier_batch_jobs, carrier_batch_results | submit approved orders, cancel, label | carrier.* | Approval |
| 17 | Shipment Tracking | shipments, shipment_events, carrier_status_mappings | webhooks/polling, normalize, state machine | shipment.* | Shipping |
| 18 | Shipper Follow-up | followup_tasks, followup_attempts, followup_policies | trigger at hub, escalate 1-2-3, stop rules | followup.* | Tracking, Notifications |
| 19 | Voice & Notifications | notifications, notification_channels, voice_calls | in-app/email/Zalo/SMS/voice via adapters | notification.* | — |
| 20 | Analytics & Reporting | read models / materialized views | dashboards, KPIs, cost | — | read-only on others |
| 21 | Subscription & Billing | subscription_plans, subscriptions, usage_records, invoices | plans, metering, limits | billing.* | Tenant |
| 22 | Audit Logging | audit_logs | append, verify chain, export | — | — |
| 23 | Automation Policies | automation_policies | per-tenant switches (auto-confirm, deposit rules, shipping-fee policy, follow-up timings) | policy.changed | Audit |
| 24 | Data Privacy & Retention | consent_records, data_retention_records, dsr_requests | consent, retention jobs, export/erase | privacy.* | all (via ports) |

Each module lives in its own folder with `domain/ application/ infrastructure/ interface/`. Modules talk to each other only through application-layer ports or domain events, never through another module's tables.

---

## 6. Database schema

### 6.1 Conventions
- PKs are UUIDv7. Every tenant table has `tenant_id`, `UNIQUE (tenant_id, id)` and composite FKs.
- `created_at`/`updated_at` are `timestamptz` (UTC).
- Optimistic locking uses a `version` column.
- **Money:** `numeric(19,0)` for VND amounts (CHECK `scale(amount) = 0`) plus a `currency char(3)` column (CHECK = 'VND' in v1). Application code uses the `Money` value object (ADR-003).
- Append-only tables (`audit_logs`, `payment_transactions`, `refunds`, `approval_decisions`, `shipment_events`, `order_export_versions`, `order_export_items`) get no UPDATE/DELETE grants, plus the mutation-blocking trigger already proven in Phase 0.
- Naming follows directive §14 (ADR-004 renames `memberships→tenant_members`, `audit_events→audit_logs`, `outbox→outbox_events`).

### 6.2 Core relationships
```mermaid
erDiagram
  tenants ||--o{ tenant_members : has
  users ||--o{ tenant_members : joins
  tenants ||--o{ service_authorizations : grants
  service_authorizations ||--o{ operator_assignments : scopes
  tenants ||--o{ social_accounts : connects
  social_accounts ||--o{ livestreams : hosts
  livestreams ||--o{ live_comments : receives
  live_comments }o--o| order_items : "becomes (source)"
  customers ||--o{ orders : places
  orders ||--o{ order_items : contains
  orders ||--o{ payment_transactions : "ledger"
  payment_transactions ||--o{ refunds : "reversed by (separate events)"
  orders ||--|| order_payment_summaries : "derived projection"
  livestreams ||--o{ order_export_batches : consolidates
  order_export_batches ||--o{ order_export_versions : versions
  order_export_versions ||--o{ order_export_items : "frozen snapshot"
  order_export_versions ||--o{ export_files : "File A / File B + sha256"
  order_export_versions ||--o{ order_approval_requests : reviewed_in
  order_approval_requests ||--o{ approval_decisions : decided
  approval_decisions ||--o{ carrier_batch_jobs : authorizes
  carrier_batch_jobs ||--o{ carrier_batch_results : per_order
  carrier_batch_results ||--o| shipments : creates
  shipments ||--o{ shipment_events : tracks
  shipments ||--o{ followup_tasks : triggers
  customers ||--o{ customer_risk_events : explains
```

### 6.3 Important invariants (enforced in the database)
| ID | Invariant | Mechanism |
|---|---|---|
| DB-1 | A row never references another tenant's row | composite FKs |
| DB-2 | A provider transaction is recorded once per tenant | `UNIQUE (tenant_id, provider, provider_transaction_ref)` |
| DB-3 | Ledger rows are never updated or deleted | grants + trigger |
| DB-4 | A carrier batch job requires an APPROVE decision for the **current** version, and the order must be in the approved set | `carrier_batch_jobs.approval_decision_id NOT NULL` + trigger verifying version currency and item membership |
| DB-5 | One waybill per approved export item | `UNIQUE (tenant_id, export_item_id)` on `carrier_batch_results` where status = SUCCEEDED; idempotency key unique |
| DB-6 | COD sent equals approved COD | trigger: `carrier_batch_results.cod_sent = order_export_items.cod_amount` |
| DB-7 | Comment uniqueness | `UNIQUE (tenant_id, platform, platform_comment_id)` |
| DB-8 | Simulated data never mixes with production data | `is_simulated boolean NOT NULL`; CHECK via environment setting that rejects `is_simulated = true` in production |

---

## 7. Payment and COD domain rules

### 7.1 Money representation (ADR-003 — decision requested)
- DB: `numeric(19,0)`, currency `VND`. VND has no minor unit in circulation, so amounts are whole đồng.
- Code: `Money` value object backed by **`bigint`** (exact integer arithmetic, no `number`). Values are parsed from and serialized to strings at the DB and API boundary. Operations: add, subtract, compare, `max0`, allocate (for splits, largest-remainder method). Mixing currencies is a type error.
- Floats are banned: a lint rule forbids `number`-typed money fields, and tests cover very large amounts.
- *Why not decimal.js:* no fractional VND exists, so `bigint` is exact, faster and dependency-free. If a fractional currency is ever added, `Money` switches to a scaled-integer representation behind the same interface.

### 7.2 Ledger model
`payment_transactions` is append-only. Each row has:
- **type:** PAYMENT · REFUND · REVERSAL · CHARGEBACK
- **purpose:** DEPOSIT · BALANCE · FULL · OTHER
- **status:** PENDING · VERIFIED · FAILED · REJECTED · DISPUTED
- **reconciliation_status:** UNRECONCILED · MATCHED · MISMATCH · MANUALLY_CONFIRMED
- all fields required by directive §8.2.

Status changes are recorded as new **transaction events** (an append-only `payment_transaction_events` history); the current status is a projection.

**Counted transaction** (the only kind that affects money): status = VERIFIED **and** reconciliation_status ∈ {MATCHED, MANUALLY_CONFIRMED}. MANUALLY_CONFIRMED requires a finance reviewer, attached evidence, and SoD (recorder ≠ verifier). AI output, customer messages and screenshots can never produce a counted transaction (directive §8.1, §13).

### 7.3 `OrderFinancialCalculator` (single authoritative domain service)
**Input:** order items, discounts, the order's ledger, the shipping policy and the calculation version.
**Output:** the full summary below plus reason codes. It is pure, deterministic and has no I/O.

```
merchandise_total      = Σ(qty × unit_price − line_discount) − order_discount            (≥ 0)
verified_paid          = Σ counted PAYMENT
verified_refunded      = Σ counted REFUND + REVERSAL + CHARGEBACK
net_verified_paid      = verified_paid − verified_refunded
outstanding_merch      = max(0, merchandise_total − net_verified_paid)
overpayment            = max(0, net_verified_paid − merchandise_total)
shipping_fee_to_collect= policy(…)  — ALWAYS 0 when outstanding_merch = 0          (directive §8.4)
final_cod              = outstanding_merch + shipping_fee_to_collect + approved_other_charges_to_collect
                         (other charges only under an explicitly configured, approved policy)
```

**Payment status derivation** (first matching rule wins; the status is never stored as user input):
| # | Condition | Status | Blocks submission? |
|---|---|---|---|
| 1 | Any REFUND with status PENDING | REFUND_PENDING | Yes |
| 2 | Any uncertainty: PENDING / DISPUTED / MISMATCH / VERIFIED-but-UNRECONCILED transaction, suspected duplicate, or overpayment > 0 | PAYMENT_REVIEW_REQUIRED | Yes (Rule D) |
| 3 | Counted refunds exist and net_verified_paid = 0 | REFUNDED | Yes, until order cancelled or re-confirmed by staff |
| 4 | Counted refunds exist and net_verified_paid > 0 | PARTIALLY_REFUNDED | No (COD recomputed; approval invalidated if COD changed — Rule E) |
| 5 | net_verified_paid = merchandise_total | FULLY_PAID (COD 0) | No |
| 6 | 0 < net < total and every counted payment has purpose DEPOSIT | DEPOSIT_PAID | No |
| 7 | 0 < net < total otherwise | PARTIALLY_PAID | No |
| 8 | net = 0 and the latest payment attempt FAILED | PAYMENT_FAILED | Policy (default: no — ships as unpaid COD) |
| 9 | net = 0 and the shop's policy requires a deposit and none received | DEPOSIT_PENDING | Policy (default: yes) |
| 10 | net = 0 | UNPAID (COD = full merchandise, Rule C) | No |

**Reason codes** (examples): `COD_REMAINING_BALANCE`, `COD_ZERO_FULLY_PAID`, `COD_FULL_UNPAID`, `PENDING_TXN_IGNORED`, `UNRECONCILED_TXN_IGNORED`, `DUPLICATE_PROVIDER_REF`, `OVERPAYMENT_DETECTED`, `REFUND_APPLIED`, `SHIPPING_FEE_EXCLUDED_FULLY_PAID`.

**Duplicates:** prevented at three layers — the API idempotency key, `UNIQUE (tenant, provider, provider_ref)`, and calculator detection of same amount/ref/time patterns (rule 2).

### 7.4 Worked examples (become the golden test cases of directive §17)
| # | Situation | Merch | Ledger | net | Status | COD |
|---|---|---|---|---|---|---|
| 1 | Partial deposit | 800,000 | 200,000 DEPOSIT counted | 200,000 | DEPOSIT_PAID | **600,000** |
| 2 | Fully paid | 800,000 | 800,000 counted | 800,000 | FULLY_PAID | **0** |
| 3 | No payment | 800,000 | — | 0 | UNPAID | **800,000** |
| 4 | Pending | 800,000 | 200,000 PENDING | 0 | PAYMENT_REVIEW_REQUIRED | 800,000 (not reduced) · blocked |
| 5 | Duplicate provider ref | 800,000 | 200,000 ×2 same ref | 200,000 | second insert rejected (DB-2) | 600,000 |
| 6 | Reversal | 800,000 | 200,000 counted − 200,000 REVERSAL | 0 | REFUNDED | 800,000 · prior approval invalidated |
| 7 | Partial refund | 800,000 | 800,000 counted − 100,000 REFUND | 700,000 | PARTIALLY_REFUNDED | 100,000 · re-approval required |
| 8 | Overpayment | 800,000 | 900,000 counted | 900,000 | PAYMENT_REVIEW_REQUIRED | 0 · flagged |
| 9 | Fully-paid order in export | — | — | — | — | present in File A sheet *Fully Paid* and in File B with COD 0 |

---

## 8. Post-livestream Excel export workflow

1. **Trigger:** event `livestream.ended`. The trigger is automatic; staff can also re-run it.
2. **Consolidation job** (idempotent per livestream + run number):
   - collect every non-cancelled order linked to the livestream;
   - merge same-customer/same-address orders **only under policy**, and always as a proposal shown to staff;
   - compute the financial summary with `OrderFinancialCalculator`;
   - validate addresses against the official post-2025 administrative dataset and carrier mappings (`address_validation_logs`);
   - attach exception codes.
3. **Snapshot:** create `order_export_versions` (immutable) with one `order_export_items` row per order. Each row holds every field of directive §9.1 **frozen as values**, plus `financial_calc_version`, the `order_version` it was taken from, and a content hash.
4. **File A — Shop Order Summary** (workbook):
   - sheets *All Orders*, *Fully Paid*, *Deposit*, *Unpaid*, *Address Issues*, *Payment Review*, *Statistics*;
   - **every order appears in All Orders**, whatever its status;
   - the category sheets partition All Orders and the totals reconcile, which is a tested invariant.
5. **File B — Carrier Import Workbook:**
   - one per carrier from **versioned, schema-validated `carrier_templates`** (column map, formats, required fields, max lengths);
   - only orders that pass validation are included; excluded orders are listed with reasons in File A.
6. **Integrity:**
   - each file is generated **only from the snapshot**;
   - each file's SHA-256 is stored with tenant, livestream, batch, version, order count, order IDs, calc version, creator and status;
   - protections: formula-injection neutralisation, phones kept as text, Unicode NFC.
7. **Staleness:** any later change to an included order, its ledger or its address marks the version **STALE** (via domain events plus a re-hash check before approval and before submission). The version must be regenerated or explicitly reconciled.

---

## 9. Human approval workflow (directive §10)

```
GENERATED ─► notify manager ─► PENDING_APPROVAL ─► review (names, phones, addresses, items, payment status, COD, warnings)
   │  edit / flag an order ─► change is applied to the ORDER (audited) ─► version becomes STALE ─► regenerate v(n+1)
   ▼
manager decision on version n: approve all eligible | approve selected | reject selected | reject version
   ▼
backend validation ─► APPROVED / PARTIALLY_APPROVED ─► carrier submission may start for approved items only
```

- **Approval record:**
  - approver, tenant, batch ID, **version**, the list of **approved order IDs**;
  - a financial snapshot (per-order COD, totals) and the content hash the approver saw;
  - timestamp, plus audit metadata (IP, user agent, session).
- **Backend checks:**
  1. the version is current and not stale;
  2. the hash seen equals the current hash;
  3. the approver has `batches.approve` for this tenant (or an operator assignment with that scope);
  4. SoD: the approver is not the generator (the default; a single-operator waiver is audited);
  5. no approved item carries a critical error (address invalid, PAYMENT_REVIEW_REQUIRED, REFUND_PENDING, stock conflict);
  6. the tenant context matches the batch tenant (RLS + check).
- **Invalidation:** any modification to the financial data or items of an approved version marks the approval **INVALIDATED** for that version. Invalidation is also an audit event. Directive test #12.
- **UI:** the approval screen is a convenience only. Every rule above is enforced in the application service and the database (DB-4/5/6).

---

## 10. Carrier integration strategy

- **Port:** `CarrierAdapter` with `validate`, `quote`, `createOrder(idempotencyKey)`, `cancel`, `label`, `getOrder`, `parseWebhook`, `mapStatus`. Responses are normalized into `CarrierOrderResult` and `ShipmentEvent`.
- **Submission job** (one job item per approved export item):
  1. Re-check DB-4 (approval current, item approved) and recompute COD. Any mismatch → abort and mark STALE.
  2. Write a `carrier_batch_results` row with status REQUESTING and idempotency key = `export_item_id` **before** the HTTP call.
  3. Call the carrier, passing the idempotency key where the carrier supports one (or the carrier's client order code = our export item reference).
  4. If the outcome is unclear (timeout, 5xx): status `UNKNOWN_NEEDS_RECONCILIATION`. **Do not resend.** Look the order up by its client order code first; resend only if the carrier confirms the order does not exist.
  5. Results are per order: partial batch success is normal, and retry targets FAILED items only (DB-5 prevents a second waybill).
- **Simulators:** each adapter has a `Simulated<Carrier>Adapter` for development and tests. Every row it produces has `is_simulated = true` and the UI shows a **SIMULATED** badge. Production configuration refuses simulators (DB-8).
- **Readiness levels** for each carrier (shown in the UI and docs):
  `DOCUMENTED` → `SANDBOX_VERIFIED` → `CONTRACT_SIGNED` → `PRODUCTION_VERIFIED`.
  No carrier is called production-ready before `PRODUCTION_VERIFIED`. **Every carrier is `DOCUMENTED` or lower today.**

---

## 11. Security model

### 11.1 Controls
| Area | Control | Status |
|---|---|---|
| AuthN | Passwords (scrypt), TOTP 2FA mandatory for privileged roles, rotating refresh tokens with reuse detection | Implemented, tested |
| AuthZ | RBAC with fresh permission load per request; operator assignment ∩ shop authorization | RBAC done; operator scoping to build |
| Isolation | RLS on every tenant table, composite FKs, generated cross-tenant suite + negative control | Implemented, tested |
| Secrets | Envelope encryption (KMS / Vault) for social, banking and carrier credentials; write-only API fields; no secrets in Git (secret scan in CI) | AES-GCM static key today → KMS in Phase 10 |
| Webhooks | Signature verification per provider, timestamp window, replay store (`webhook_events` unique on provider event ID) | To build |
| Rate limiting | Login, MFA, webhook and API, per IP / user / tenant | To build |
| Audit | Hash-chained, append-only, every sensitive action incl. operator dashboard reads | Implemented; head-hash anchoring later |
| Data protection | PII column encryption + HMAC lookup (phone), consent records, retention jobs, DSR export/erase with financial records pseudonymised | To build |
| Files | Tenant-prefixed object keys, presigned URLs ≤ 5 min, MIME sniffing, size limits, malware-scan hook | To build |
| Transport and storage | TLS 1.2+, encrypted volumes and backups | Deployment |

### 11.2 Roles (re-mapped to the directive)
- **Shop side:** Shop Owner, Shop Admin, Shop Manager (approver), Customer Service Agent, Order Processing Staff, Finance Reviewer (payment verify/reconcile), Auditor (read-only), and optionally a Live Host Assistant (comment review only).
- **Platform side:** System Administrator, Operations Administrator, plus operator variants of CS agent / order staff / finance reviewer / auditor (scoped through §3.2).
- The `warehouse` role is removed.

### 11.3 Legal
- **Law:** Law 91/2025/QH15 on Personal Data Protection and Decree 356/2025/NĐ-CP (both effective 2026-01-01); Cybersecurity Law and Decree 53/2022 (data localisation); e-commerce and tax rules.
- **Our role:** the platform acts as **data processor** for shops (which need a DPA, a data processing agreement) and as controller for its own operator data.
- **Before commercial deployment:** professional legal review is mandatory (directive §15).

---

## 12. API integration feasibility (desk research 2026-11-27; details in `docs/phase-0/INTEGRATION_VERIFICATION.md`)

| Integration | Class | Readiness | Fallback |
|---|---|---|---|
| GHN | Requires credentials (public docs, staging gateway) | DOCUMENTED | Excel import |
| GHTK | Requires credentials (public docs, staging host) | DOCUMENTED | Excel import |
| Viettel Post | Not verified (likely commercial) | — | Excel |
| J&T Express, SPX Express | Not verified | — | Excel |
| Facebook Page live comments | Requires app review + business verification. Read via `/{live-video-id}/comments`, real-time via SSE `live_comments`. Webhook delivery **not documented** | DOCUMENTED | Manual / CSV |
| Facebook profile / group lives | Not available | — | Manual |
| Messenger replies to commenters | Not verified (messaging-window and policy limits) | — | Manual copy-paste templates |
| TikTok Shop Open API | Requires partner approval (ISV + seller OAuth); Vietnam availability **not verified** | — | Manual |
| TikTok LIVE comments | No official API found → **manual / assisted capture**. Unofficial scrapers are prohibited | — | Manual |
| VietQR payload | Technically available (EMVCo-based); exact NAPAS spec version not verified | — | — |
| Bank transfer auto-matching | Not verified (bank agreement or aggregator) | — | Finance reviewer verifies manually |
| AI provider (OpenAI or other) | Requires account / credentials; behind a provider-independent adapter | — | Rules-only parsing + human review |
| Zalo ZNS / SMS brandname / voice | Requires commercial agreement; not verified | — | In-app + email |
| Carrier shipper contact channel | Not verified per carrier | — | Notify shop staff to call (manual) |

---

## 13. Implementation roadmap (directive §19 phases, each ending with a review gate)

| Directive phase | Content | Status | Gate deliverable |
|---|---|---|---|
| 1 Discovery | Repo inspection, this assessment | **This document** | Founder approves v2 |
| 2 Specification | The full doc set of directive §18: CLAUDE.md, PROJECT_STATUS.md, PRD, SYSTEM_ARCHITECTURE, DATABASE_DESIGN, API_SPECIFICATION (OpenAPI draft), INTEGRATION_SPECIFICATION, SECURITY_AND_PRIVACY, AUTOMATION_WORKFLOWS, TEST_STRATEGY, DEPLOYMENT_AND_OPERATIONS, FINANCIAL_AND_COD_RULES, ORDER_APPROVAL_WORKFLOW, EXCEL_EXPORT_SPECIFICATION, ADRs 001–010 | Next | Founder reviews specs |
| 3 Architecture review | Trade-offs, vendor dependencies, integration readiness (merged with phase 2 output) | Partly here | Founder approves ADRs |
| 4 Implementation plan | Per-phase deliverables, dependencies, acceptance criteria, risks, test lists | Partly here (§15) | Founder approves plan |
| 5 Foundation | Phase 0 code **brought into compliance**: layering, typed repositories, OpenAPI, pino + OTel, problem+json, Redis/BullMQ, rate limits, ADR-004 renames, roles, Central Ops authorizations, Next.js shell, CI green on GitHub | ~45 % (Phase 0) | Demo + test report |
| 6 Core commerce | Social connections (simulators + real where approved), livestreams, comment ingestion, products, customers, orders, payment ledger, `OrderFinancialCalculator` | — | All 12 COD tests green |
| 7 Export & approval | Close-live workflow, consolidation, address validation, File A/B, snapshots, approval UI + enforcement + audit | — | All approval tests green |
| 8 Shipping | First carrier adapter (sandbox), submission, idempotency, tracking, reconciliation | — | No-duplicate-waybill tests green |
| 9 Automation & AI | Messaging, risk, follow-up, AI assistance, notifications, ops dashboard | — | AI guardrail tests green |
| 10 Production readiness | Security review, pen test, load/failure tests, backup/restore drill, docs review, deployment rehearsal | — | Founder authorizes production (explicitly) |

---

## 14. Risk register

| ID | Risk | L | I | Mitigation | Owner |
|---|---|---|---|---|---|
| R1 | Meta app review / business verification denied or delayed | M | H | Manual/CSV capture works fully; apply early | Founder |
| R2 | No official TikTok LIVE comment API | H | M | Assisted manual capture; no scraping | Product |
| R3 | TikTok Shop orders use TikTok logistics/checkout | M | M | "External fulfilment" order source, excluded from COD flow | Architect |
| R4 | Carrier APIs need contracts; address codes changed by 2025 restructuring | H | H | Excel templates; official address dataset + mapping tests | Eng |
| R5 | Cross-tenant leak via the Central Ops dashboard | L | Critical | Single-tenant writes, whitelisted multi-tenant read views, operator suite | Security |
| R6 | COD error from concurrent ledger change during submission | M | H | Snapshot + pre-call recheck + DB-4/6 + STALE | Eng |
| R7 | Duplicate waybills on timeouts | M | H | Write-before-call, idempotency, lookup-before-retry | Eng |
| R8 | AI extraction errors create wrong orders | M | M | Confidence thresholds, review queue, AI never touches money | AI |
| R9 | Regulatory misclassification (PDP, localisation, e-commerce/tax) | M | H | Counsel before commercial launch; portable infra; never hold funds | Founder |
| R10 | Scope (24 modules) vs team capacity | H | H | Strict phase gates, MVP cut per phase | Founder/CTO |
| R11 | Local environment limits (no Docker/WSL2, long paths) | H | L | Docker-free path; move repo to a short path | Founder |
| R12 | Phase 0 code drifts from the directive if not refactored | M | M | Phase 5 compliance items are acceptance criteria | CTO |

---

## 15. Testing and acceptance criteria

### 15.1 Directive mandatory COD tests (→ Phase 6, `packages/domain` + integration)
| Test | Expected | Mechanism |
|---|---|---|
| COD-01 | 800k, deposit 200k verified → COD 600k | §7.3 formula |
| COD-02 | 800k, paid 800k → COD 0 | `max0`, rule 5 |
| COD-03 | 800k, nothing → COD 800k | rule 10 |
| COD-04 | Pending 200k → COD unchanged, status REVIEW, submission blocked | counted-transaction definition, rule 2 |
| COD-05 | Duplicate provider ref → counted once | DB-2 + idempotency |
| COD-06 | Reversal → outstanding recomputed | REVERSAL events |
| COD-07 | Refund → summary reflects the refund | rule 3/4 |
| COD-08 | Overpayment → flagged | rule 2 |
| COD-09 | Fully paid → included in export | export eligibility ≠ COD |
| COD-10 | Partial deposit → correct COD in File A and File B | snapshot from calculator |
| COD-11 | Unresolved discrepancy → submission blocked | approval check 5 + job recheck |
| COD-12 | Any change to approved financial data → approval invalidated | STALE / INVALIDATED |
| COD-P | Property tests (≥ 10,000 runs): 0 ≤ COD ≤ merch; pending never changes COD; order independence; refunds monotonic | fast-check |

### 15.2 Directive mandatory approval tests (→ Phase 7/8)
APR-01 no approval → zero carrier calls · APR-02 invalid approval → zero calls · APR-03 stale approval → zero calls · APR-04 tenant A cannot approve tenant B's batch · APR-05 retrying a successful submission creates no new waybill · APR-06 partial failure retries only failed items · APR-07 every approval is auditable.
Carrier calls are counted by a mock adapter that asserts zero requests.

### 15.3 Other required tests
- **Isolation and access:** tenant isolation (existing), operator scoping, authorization.
- **Concurrency and messaging:** concurrency (ledger + approval races), webhook replay, duplicate comments, queue retry / DLQ.
- **Data:** data consistency (File A partitions), address validation.
- **Shipping:** carrier adapter failures (timeout, 5xx, malformed), shipment state transitions, follow-up termination.
- **Recovery:** backup / restore drill.
- **Rule for all tests:** no test is reported as passing unless it was actually executed, and its output is recorded in PROJECT_STATUS.md.

---

## 16. How the system guarantees the ten required properties

| # | Guarantee | Mechanism (layers) | Proven by |
|---|---|---|---|
| G1 | Partial deposit ⇒ COD = remaining merchandise balance | Single `OrderFinancialCalculator`; File A/B and carrier adapters read the frozen `cod_amount` and never compute it; DB-6 | COD-01, COD-10, COD-P |
| G2 | Fully paid ⇒ COD = 0 | `max0`; shipping fee forced to 0 when outstanding = 0 | COD-02 |
| G3 | Only verified transactions count | "Counted" = VERIFIED ∧ reconciled; AI and screenshots cannot produce one; SoD on manual confirmation | COD-04, COD-05, AI guardrail tests |
| G4 | Every order is visible in the post-live report | File A *All Orders* = every livestream order; eligibility never depends on COD; partition invariant | COD-09, EXP-partition |
| G5 | Excel exists before carrier submission | An approval can only reference a version whose File A/B checksums exist; DB-4 requires that approval | EXP-before-APR |
| G6 | A manager must approve | `batches.approve` permission + SoD + backend checks; no automation-policy switch can bypass it (hard-coded, not configurable) | APR-01..04 |
| G7 | No carrier order before valid approval | Four layers: job service check, per-item recheck, DB-4 trigger, architecture test restricting `createOrder` imports | APR-01..03 |
| G8 | Approved batches cannot silently change | Immutable snapshot tables; content hash; STALE/INVALIDATED on any change; re-hash before call | COD-12, APR-03 |
| G9 | Retries never duplicate waybills | Write-before-call, idempotency key = export item, lookup-before-resend, DB-5 unique | APR-05, APR-06 |
| G10 | Every shop's data stays isolated | RLS + composite FKs + token-derived context + generated cross-tenant and operator suites | XT suite (existing), OPS suite |

---

## 17. Decisions requested from you

1. **Approve keeping the Phase 0 code** and refactoring it in Phase 5, rather than discarding it (§A).
2. **ADR-003 Money:** `numeric(19,0)` in the database + `bigint`-backed `Money` in code (recommended). The alternative is `numeric(19,4)` + decimal.js.
3. **ADR-004:** rename tables to the directive's names (`tenant_members`, `audit_logs`, `outbox_events`). Recommended now, while no production data exists.
4. **ADR-005 Central Operations model** (§3.2). In particular: should central dashboard reads use whitelisted multi-tenant read views, or strictly per-shop queries?
5. **ADR-006:** switch the frontend to Next.js (directive).
6. **Payment status semantics (A-1):** DEPOSIT_PENDING = "deposit required by policy but none received". A *pending transaction* makes the order PAYMENT_REVIEW_REQUIRED (Rule D). Confirm.
7. **Reconciliation (A-2):** VERIFIED but UNRECONCILED is uncertain and does **not** reduce COD (the directive says "verified, successfully reconciled"). Manual confirmation by a finance reviewer counts as reconciliation. Confirm.
8. **Unpaid default (A-3):** the default policy for an unpaid order is shipping as full COD (Rule C), not blocking. Confirm.
9. **Next gate:** proceed to directive Phase 2 (the full specification document set) after approval.

### Assumptions register
- **A-1 … A-3:** as in decisions 6–8 above.
- **A-4:** VND only in v1.
- **A-5:** shipping fee is excluded from COD unless an approved policy says otherwise, and is never added when fully paid.
- **A-6:** each shop uses its own carrier contracts in v1.
- **A-7:** inventory is limited to sellable quantity per variant (no warehouse operations).
- **A-8:** advertising management is a post-MVP module.
- **A-9:** UI is Vietnamese first, English second.
