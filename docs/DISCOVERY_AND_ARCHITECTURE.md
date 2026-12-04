# Livestream Commerce Operating Platform — Discovery & Architecture Assessment

| | |
|---|---|
| Status | **SUPERSEDED by docs/DISCOVERY_AND_ARCHITECTURE_ASSESSMENT_v2.md (Master Engineering Directive received 2026-11-27).** Kept for history. |
| Date | 2026-11-27 |
| Author | Founding CTO / Principal Architect (Claude) |
| Inputs | Founder brief (critical financial + operational rules) only. The founder chose to **proceed without the Master Engineering Directive** (2026-11-27); this document is the governing spec. Places where a default was adopted in its absence are marked `◆ DEFAULT` and can be changed by founder decision. |

---

## 0. Discovery findings (repository & environment)

### 0.1 Repository
- The working folder is **empty**: no source, no git repo, no existing schema, no existing integrations. This is a greenfield build. Nothing to migrate, no legacy constraints.

### 0.2 Development machine
| Tool | Found | Assessment |
|---|---|---|
| OS | Windows 11 Pro, 12 logical CPUs, 15.8 GB RAM | Adequate. WSL2 is installed — recommended for Docker performance. |
| git | 2.56.1 | OK |
| Node.js | v26.13.1 | OK (current LTS line). Project will pin via `.nvmrc` / `engines`. |
| npm | 11.20.0 | OK. **pnpm not installed** — will be enabled via `corepack` (no global install). |
| Docker | 29.9.3 CLI installed, **daemon not running** | Must start Docker Desktop (WSL2 backend) before Phase 0. |
| Python | 3.15.2 via `py` launcher (`python` resolves to the Windows Store stub) | Only needed for optional data tooling. |
| PostgreSQL / Redis | Not installed natively | Will run in Docker — do not install natively. |
| Java / .NET / Go | Not installed | Not required by the proposed stack. |

### 0.3 Nothing was installed, deployed, or connected during discovery.

---

## 1. Product requirements & scope

### 1.1 Problem
Vietnamese livestream sellers (Facebook Live, TikTok LIVE) take orders from comments ("chốt đơn"), collect partial deposits via bank transfer, then manually consolidate orders, compute the COD amount the carrier must collect, type everything into carrier portals or Excel, and ship. Errors in COD amounts directly lose money (over-collection angers customers; under-collection is unrecoverable revenue). The platform turns this into a controlled, auditable pipeline.

### 1.2 Core value chain
```
Live session → Claims/comments → Draft orders → Consolidated orders → Payments verified
→ COD computed → Export batch (versioned, Excel) → Manager approval → Carrier submission
→ Tracking → COD remittance reconciliation
```

### 1.3 In scope for v1 (MVP)
1. Multi-tenant SaaS with centralized platform operations console.
2. Product catalog with live "codes" (e.g. `A12`), variants, stock reservation.
3. Live session management; order capture by **manual entry and CSV paste first**, platform comment ingestion when approved (§13).
4. Customer records (name, phone, address in VN administrative structure).
5. Payment ledger: record, verify, reject, reverse; VietQR generation per order.
6. Deterministic COD engine.
7. Post-live consolidation (merge/split, per customer).
8. Versioned export batches, Excel generation, manager approval.
9. One carrier API integration (choice pending) + Excel-template manual fallback for all others.
10. Audit trail for every financial and approval action.

### 1.4 Out of scope for v1 (explicit)
Payment gateway card acquiring, automated refunds, marketplace storefront, AI comment parsing beyond rule-based patterns, mobile native apps, e-invoice issuance (integration later), multi-currency (VND only), multi-warehouse routing.

### 1.5 Success metrics (product)
- 0 COD discrepancies attributable to the platform in pilot (measured against carrier remittance reports).
- Time from end of live → approved batch reduced ≥ 60% vs. tenant's current manual baseline (measured in pilot).
- 100% of carrier orders traceable to an approved batch version.

---

## 2. Functional requirements & user roles

### 2.1 Roles (RBAC, permission-based, tenant-scoped unless stated)
| Role | Scope | Key permissions |
|---|---|---|
| Platform Super Admin | Platform | Tenant provisioning, plans, feature flags, integration registry. **No routine access to tenant data.** |
| Platform Support | Platform | Read tenant data only through time-boxed, reason-logged **break-glass** grant approved by tenant owner or super admin. |
| Tenant Owner | Tenant | Everything in tenant; manage staff, integrations, carrier credentials, billing. |
| Tenant Admin | Tenant | Staff & settings, no billing / ownership transfer. |
| Operations Manager (**Approver**) | Tenant | `batch.approve`, `batch.reject`. Holds the only permission that unlocks carrier submission. |
| Live Operator / Host assistant | Tenant | Create sessions, capture claims, manage live product list. |
| Order Staff / CS | Tenant | Edit draft orders, customers, consolidation, record (not verify) payments. |
| Accountant / Payment Verifier | Tenant | `payment.verify`, `payment.reject`, `payment.reverse`, reconciliation. |
| Warehouse / Packer | Tenant | View approved batches, pick lists, print labels. |
| Auditor (read-only) | Tenant | Read everything incl. audit log; no writes. |

Roles are bundles of fine-grained permissions; tenants may create custom roles from the permission catalog (v1.1).

**Separation-of-duties rules (configurable, defaults ON):**
- SoD-1: The user who **recorded** a payment cannot **verify** it.
- SoD-2: The user who **generated** a batch version cannot **approve** it (four-eyes). Tenants with a single operator can disable this only as Owner, and the waiver is audited. `◆ DEFAULT`

### 2.2 Functional requirement groups (summary — full FR list to be ID'd `FR-xxx` in Phase 0)
- **FR-TEN** tenant signup, plan, staff invitation, 2FA enforcement.
- **FR-CAT** products, variants, live codes, price, weight/dimensions (needed by carriers), stock.
- **FR-LIVE** sessions per channel (FB page / TikTok account / other), claim capture, live dashboard.
- **FR-ORD** draft → confirmed → consolidated → in-batch → dispatched → delivered/returned/cancelled.
- **FR-PAY** payment records, proof upload, verification, ledger, VietQR.
- **FR-COD** centralized calculation, explanations ("why is COD 350,000₫").
- **FR-BAT** export batch creation, versions, Excel, approval, dispatch.
- **FR-CAR** carrier accounts per tenant, fee quote, create order, label, tracking webhooks, cancellation, COD remittance import.
- **FR-AUD** immutable audit log, exports for audit.
- **FR-OPS** platform console: tenant health, integration status, job queues, support break-glass.

---

## 3. SaaS & centralized operations architecture

### 3.1 Control plane vs data plane (logical, single deployment in v1)
```
┌──────────────── Control plane (platform) ────────────────┐
│ Tenant registry · Plans/limits · Feature flags · Billing │
│ Integration registry (carrier/FB/TikTok app configs)     │
│ Platform ops console · Break-glass · Global job monitor  │
└──────────────────────────────────────────────────────────┘
┌──────────────── Data plane (tenant-scoped) ──────────────┐
│ Catalog · Live · Orders · Payments/Ledger · COD engine   │
│ Batches/Approvals · Carrier dispatch · Audit             │
└──────────────────────────────────────────────────────────┘
```
- v1: **one shared database, shared schema, `tenant_id` on every row, PostgreSQL Row-Level Security** (pool model). Cheapest to operate; RLS gives defence in depth.
- Design allows promoting a large tenant to a **dedicated database (silo)** later: all tenant data access goes through a `TenantContext` that resolves a connection; no cross-tenant joins in the data plane.

### 3.2 "Centralized operations"
Platform operators need fleet-wide visibility without reading tenant PII:
- Aggregated, non-PII metrics per tenant (orders/day, failed jobs, integration token expiry, batch backlog).
- Integration health board (carrier API error rates, FB webhook lag).
- Support access only via break-glass (§4.5).
`◆ DEFAULT` (pool-model SaaS, tenants operate themselves). If "centralized operations" means a central fulfilment/ops team that processes orders **on behalf of** many tenants, that is a different model (agency/multi-tenant operator role spanning tenants) and changes RBAC; this would be a scope change.

### 3.3 Tenancy hierarchy
`Tenant (company) → Shops/Brands (optional, v1.1) → Channels (FB page, TikTok account) → Live sessions`. v1 ships Tenant → Channel; `shop_id` column reserved.

---

## 4. Multi-tenant security architecture

### 4.1 Isolation layers (all mandatory)
1. **AuthN**: email/password + mandatory TOTP 2FA for Owner/Admin/Approver/Accountant; OIDC-ready. Sessions as short-lived access token (≤15 min) + rotating refresh token (httpOnly, SameSite=Strict cookie).
2. **Tenant resolution**: from the authenticated membership, **never** from a client-supplied header/body field alone.
3. **Application guard**: every repository call requires `TenantContext`; lint rule forbids raw queries outside the data-access layer.
4. **Database RLS**: every tenant table has `tenant_id NOT NULL` and policy `tenant_id = current_setting('app.tenant_id')::uuid`. The app connects as a role **without `BYPASSRLS`**; `SET LOCAL app.tenant_id` is issued inside each transaction.
5. **Composite foreign keys** `(tenant_id, id)` so a row can never reference another tenant's row even if application code is wrong.
6. **Object storage**: tenant-prefixed keys (`t/{tenant_id}/...`), presigned URLs ≤ 5 min, no public buckets.
7. **Queues/jobs**: job payload carries `tenant_id`; worker re-establishes `TenantContext` and RLS before touching data.
8. **Caches**: keys namespaced by tenant.

### 4.2 Authorization
Permission checks at API layer (decorators) **and** domain layer for financial/approval actions (defence against new endpoints forgetting a guard).

### 4.3 Secrets
- Carrier/FB/TikTok tokens: envelope-encrypted (per-tenant data key, wrapped by KMS / Vault master key). Never logged, never returned to the frontend after entry (write-only fields).
- Platform secrets in a secret manager; `.env` only for local dev with fake values.

### 4.4 PII
- Phone numbers: stored encrypted + an HMAC (keyed) column for exact-match lookup / dedupe.
- Address: encrypted at rest at column level for full address line; province/district/ward codes kept in clear for routing/analytics.
- Logs scrub PII by structured-logging redaction rules; tests assert redaction.

### 4.5 Break-glass
Support requests access → tenant Owner (or super admin for emergencies) approves → time-boxed (default 2 h), read-only by default, every query session tagged and audited, tenant notified.

### 4.6 Mandatory security tests (CI gate)
- Cross-tenant suite: for every API endpoint, request tenant B's resource with tenant A's token ⇒ 404/403. Generated from the route table so new endpoints are covered automatically.
- RLS suite: direct SQL as app role without `app.tenant_id` ⇒ zero rows.

---

## 5. Backend & frontend architecture

### 5.1 Recommended stack (decision for approval)
| Layer | Choice | Rationale |
|---|---|---|
| Language | **TypeScript** end-to-end | One language for API, workers, web; shared types for the COD engine and DTOs. |
| Monorepo | pnpm workspaces + Turborepo | Fast, simple. |
| API | **NestJS** (modular monolith) on Node LTS | Modules map to bounded contexts; DI aids testing; mature. |
| DB | **PostgreSQL 16+** | RLS, transactional integrity, JSONB for raw webhook payloads. |
| Data access | **Drizzle ORM** + SQL migrations | Explicit SQL, works with `SET LOCAL` RLS pattern; Prisma's connection model makes RLS awkward. |
| Queue | Redis + **BullMQ**, plus **transactional outbox** table | Reliable at-least-once side effects (carrier calls, Excel generation, webhooks). |
| Files | S3-compatible object storage | Excel exports, payment proofs, labels. |
| Web app | **React + Vite + TanStack Router/Query**, shadcn/ui, Vietnamese-first i18n | Back-office SPA; SEO not needed. |
| Realtime | WebSocket (Socket.IO or native WS) | Live session claim feed. |
| Validation | Zod schemas shared FE/BE | |
| Observability | OpenTelemetry → Grafana stack (or vendor), structured JSON logs | |

Alternatives considered: Go/Java backend (stronger typing for money, but splits language; mitigated by integer money + finance-core tests); microservices (premature; modular monolith with strict module boundaries is the right v1).

### 5.2 Bounded contexts (Nest modules / packages)
```
packages/
  finance-core/      # PURE functions: COD, totals, ledger projections. No I/O. 100% tested.
  domain-types/      # shared enums, Zod schemas
  carrier-sdk/       # adapter interface + per-carrier adapters
  excel-export/      # template definitions + streaming writer
apps/
  api/               # NestJS: identity, tenancy, catalog, live, orders, payments,
                     #         batches, approvals, carriers, audit, platform-ops
  worker/            # BullMQ consumers: outbox relay, excel, carrier dispatch, webhooks
  web/               # tenant back-office SPA
  ops-console/       # platform operator SPA (may be a route group of web in v1)
```

### 5.3 Key patterns
- **Transactional outbox**: domain change + outbox row in one DB transaction → relay → queue. No "DB committed but carrier call lost" gaps.
- **Idempotency keys** on all mutating API calls from the UI and on every outbound carrier request.
- **Optimistic concurrency** (`version` column) on orders, batches.
- **Append-only** tables for ledger, audit, approvals (UPDATE/DELETE revoked at DB role level).

---

## 6. Database schema & entity relationships

### 6.1 Conventions
- PK `id uuid` (UUIDv7 for index locality); every tenant table has `tenant_id uuid NOT NULL`; unique `(tenant_id, id)`; FKs composite.
- **Money: `bigint` in whole VND (đồng)**. No floats, no decimals in application code. VND has no minor unit in circulation.
- Timestamps `timestamptz`, stored UTC, displayed `Asia/Ho_Chi_Minh`.
- Soft-delete only where business requires; financial tables never deleted.

### 6.2 Core entities
```mermaid
erDiagram
  TENANT ||--o{ MEMBERSHIP : has
  USER ||--o{ MEMBERSHIP : has
  MEMBERSHIP }o--o{ ROLE : granted
  TENANT ||--o{ CHANNEL : owns
  CHANNEL ||--o{ LIVE_SESSION : hosts
  TENANT ||--o{ PRODUCT : sells
  PRODUCT ||--o{ VARIANT : has
  LIVE_SESSION ||--o{ LIVE_SESSION_ITEM : features
  LIVE_SESSION ||--o{ CLAIM : receives
  CUSTOMER ||--o{ CUSTOMER_IDENTITY : "fb psid / tiktok id / phone"
  CUSTOMER ||--o{ ADDRESS : has
  CLAIM }o--|| CUSTOMER : by
  CLAIM }o--o| ORDER_LINE : becomes
  ORDER ||--o{ ORDER_LINE : contains
  ORDER }o--|| CUSTOMER : for
  ORDER ||--o{ PAYMENT : receives
  PAYMENT ||--o{ LEDGER_ENTRY : posts
  ORDER ||--o{ LEDGER_ENTRY : "receivable entries"
  EXPORT_BATCH ||--o{ BATCH_VERSION : versions
  BATCH_VERSION ||--o{ BATCH_VERSION_LINE : "frozen snapshot"
  BATCH_VERSION_LINE }o--|| ORDER : references
  BATCH_VERSION ||--o| EXPORT_FILE : "Excel + sha256"
  BATCH_VERSION ||--o{ APPROVAL_DECISION : decided
  BATCH_VERSION_LINE ||--o| SHIPMENT : dispatched_as
  CARRIER_ACCOUNT ||--o{ SHIPMENT : used_by
  SHIPMENT ||--o{ TRACKING_EVENT : has
  SHIPMENT ||--o| COD_REMITTANCE_LINE : reconciled_by
```

### 6.3 Key tables (abridged columns)
| Table | Notable columns / constraints |
|---|---|
| `orders` | `status`, `customer_id`, `ship_address_snapshot jsonb`, `merchandise_total bigint` (derived, cached), `version int`, `consolidated_into_order_id` (nullable, for merges) |
| `order_lines` | `variant_id`, `qty int CHECK>0`, `unit_price bigint CHECK>=0`, `line_discount bigint CHECK>=0`, `source_claim_id` |
| `payments` | `order_id`, `amount bigint CHECK>0`, `method` (bank_transfer, cash, ewallet, platform, other), `status` (PENDING, VERIFIED, REJECTED, REVERSED), `external_ref`, `proof_file_id`, `recorded_by`, `verified_by`, `verified_at` |
| `ledger_entries` | append-only; `order_id`, `payment_id`, `entry_type`, `amount bigint` (signed), `created_by`, `reason`, `prev_hash`, `hash` |
| `export_batches` | `status`, `current_version_id`, `carrier_code` |
| `batch_versions` | `batch_id`, `version_no`, `status` (DRAFT/GENERATED/PENDING_APPROVAL/APPROVED/REJECTED/SUPERSEDED/DISPATCHING/DISPATCHED), `content_hash`, `generated_by`, unique `(batch_id, version_no)` |
| `batch_version_lines` | frozen: `order_id`, `order_version`, `merchandise_total`, `verified_paid_total`, `cod_amount`, `calc_input_hash`, `engine_version`, recipient snapshot |
| `approval_decisions` | append-only; `batch_version_id`, `decision` (APPROVE/REJECT), `decided_by`, `content_hash_seen`, `comment` |
| `shipments` | `batch_version_line_id NOT NULL`, `approval_decision_id NOT NULL`, `idempotency_key UNIQUE`, `carrier_order_code`, `cod_amount_sent` |
| `audit_events` | append-only, hash-chained per tenant; actor, action, entity, before/after diff (PII-redacted) |
| `outbox` | `topic`, `payload`, `tenant_id`, `status`, `attempts` |

---

## 7. Payment transaction ledger & financial calculation rules

### 7.1 Principles
1. **Single source of truth**: all money math lives in `packages/finance-core` as pure, deterministic functions. API, worker, Excel generator and carrier dispatcher all call it; no other code computes COD.
2. **Integers only** (VND `bigint`); inputs validated as safe integers; any non-integer amount is rejected at the boundary.
3. **Append-only ledger**: corrections are reversing entries, never edits.
4. **Versioned engine**: `engine_version` stored with every frozen calculation so historical results are reproducible.
5. **Explainable**: the engine returns the result *and* a breakdown used by UI and Excel.

### 7.2 Payment state machine
```
PENDING ──verify──▶ VERIFIED ──reverse──▶ REVERSED
   │
   └──reject──▶ REJECTED
```
- Only `VERIFIED` payments count toward paid totals.
- `REVERSED` (e.g. bank chargeback, mistaken verification) posts a negative ledger entry; it re-opens COD and **invalidates** any batch version containing that order (§11).
- Verification requires `payment.verify` permission, SoD-1, and evidence (proof file or matched bank transaction ref).

### 7.3 Definitions
```
merchandise_total   = Σ (qty × unit_price − line_discount)  − order_discount     (≥ 0)
verified_paid_total = Σ amount of payments with status = VERIFIED (net of reversals)
cod_amount          = max(0, merchandise_total − verified_paid_total)
payment_status      = UNPAID   if verified_paid_total = 0
                      PARTIAL  if 0 < verified_paid_total < merchandise_total
                      PAID     if verified_paid_total = merchandise_total
                      OVERPAID if verified_paid_total > merchandise_total
```
This satisfies the critical rules:
| Rule | How it is enforced |
|---|---|
| Partial deposit ⇒ COD = total − verified payments | formula above |
| Fully paid ⇒ COD = 0 | `max(0, …)`; PAID ⇒ 0 |
| Unpaid ⇒ COD = full merchandise amount | verified_paid_total = 0 |
| Pending/unverified never reduces COD | only VERIFIED summed; PENDING shown separately as "awaiting verification" |
| Fully paid orders stay in export/approval | batch eligibility is based on fulfilment status, **never** on COD > 0; tested explicitly |
| OVERPAID | COD = 0 **and** a blocking exception "refund/credit required" that the approver must acknowledge; amount owed to customer tracked in ledger |

### 7.4 Open financial questions (must answer before Phase 1 sign-off)
- **Q-F1 Shipping fee**: Does the buyer pay shipping? If yes, is it added to the COD amount? The brief says "merchandise total"; I will model `buyer_shipping_fee` as a separate, explicit, tenant-configurable component (default **0 / excluded**) rather than silently including it. `◆ DEFAULT`
- **Q-F2 Discounts/vouchers**: line-level and order-level only in v1?
- **Q-F3 Carrier fee deduction**: carriers usually deduct shipping/COD fees from remittance; this affects reconciliation, not the COD amount on the label.
- **Q-F4 Carrier COD limits / insurance value**: some carriers cap COD or require declared value; adapter validates and blocks with a clear error.
- **Q-F5 Payments split across consolidated orders**: when orders merge, payments move with ledger transfer entries (auditable), never by editing `order_id`.

### 7.5 Testing of finance-core (gate for every release)
- 100% line + branch coverage on `finance-core`.
- Golden decision table (≥ 40 cases) covering unpaid, partial, exact paid, overpaid, pending-only, verified+pending mix, reversed, rejected, zero-price lines, discounts, merges.
- Property-based tests (fast-check, ≥ 10 000 runs): `0 ≤ cod ≤ merchandise_total`; pending payments never change cod; order of payments irrelevant; `cod + min(paid,total) = total`.
- Mutation testing (Stryker) score ≥ 90% on `finance-core`.

---

## 8. COD calculation & verification rules

1. COD is computed **at three points** with the same engine: live preview in UI, at batch version generation (frozen into `batch_version_lines`), and **re-verified immediately before carrier submission**.
2. Pre-submission check: recompute from current DB state; if `cod_now ≠ cod_frozen` or `order.version ≠ order_version_frozen` ⇒ abort that line, mark the version **STALE**, require a new version + re-approval. Carrier never receives a COD amount that differs from what the manager approved.
3. The value sent to the carrier is stored in `shipments.cod_amount_sent`; a DB `CHECK`/trigger asserts it equals the frozen `batch_version_lines.cod_amount`.
4. After carrier creation, the adapter reads back the carrier's stored COD (where the API supports it) and flags mismatch.
5. **Reconciliation**: import carrier COD remittance (API or Excel statement) → match per shipment → classify `MATCHED / SHORT / OVER / MISSING`, surfaced to Accountant.
6. Excel and UI show the explanation: `Tổng hàng 1.200.000₫ − Đã cọc (xác minh) 300.000₫ = COD 900.000₫ (Chờ xác minh: 200.000₫ – không trừ)`.

---

## 9. Post-livestream order consolidation

### 9.1 Flow
1. **Capture** during live: claims = (customer identity, live code, qty, timestamp, source comment id/raw text).
2. **Parse**: rule-based parser for common patterns (`A12`, `A12 x2`, `chốt A12 size M`, phone numbers). Unparsed → manual queue. Raw text always preserved.
3. **Resolve customer**: platform identity → existing customer; else create provisional customer to complete via chat/phone.
4. **Close session** → system proposes **draft orders**: one per (tenant, customer) per session; stock reserved FIFO by claim time, overflow claims become waitlist.
5. **Consolidation across sessions** (configurable window, e.g. unshipped orders of same customer + same address within N days) → *proposals* only; staff confirm merge. Merge = new consolidated order referencing children; payments transferred via ledger entries.
6. **Split** supported (e.g. partial stock) with payment allocation rules explicitly chosen by staff, never automatic.
7. Order becomes **READY_FOR_EXPORT** when address valid, items confirmed, no blocking exception. **Payment status is not a readiness criterion** (fully paid and unpaid orders alike are exported).

### 9.2 Acceptance points
- No claim is ever lost: `claims` count = orders' source claims + waitlist + rejected (with reason). Invariant test.
- Merge/split preserves `Σ merchandise_total` and `Σ verified payments` across affected orders (property test).

---

## 10. Excel export architecture

- Library: **ExcelJS streaming writer** in the worker (not the API process). Large batches don't block requests.
- Generated **from the frozen `batch_version_lines` snapshot only** — never from live order tables — so the file always equals what is approved.
- Templates as code: `internal-review` template (full breakdown, payment status, warnings) and **per-carrier bulk-upload templates** (manual fallback where API isn't available). Template version stored with the file.
- File stored in object storage; **SHA-256 recorded** on `export_files` and shown in the approval screen ("You are approving version 3, file hash 9f2c…").
- Safety: CSV/formula-injection neutralisation (cells starting `= + - @` prefixed), phone numbers as text (preserve leading 0), Unicode NFC normalisation for Vietnamese, VND formatted without decimals, sheet protection on calculated columns (deterrent, not security).
- Re-importing an edited Excel **does not** change data; edits must be made in the system → new version. (Optional v1.1: diff-import that proposes changes for review.)

---

## 11. Human approval workflow before carrier submission

### 11.1 Batch version lifecycle
```
           generate                submit            approve (Manager, ≠ generator)
 DRAFT ───────────▶ GENERATED ───────────▶ PENDING_APPROVAL ───────────▶ APPROVED ──dispatch──▶ DISPATCHING ─▶ DISPATCHED
   ▲                    │                        │  reject                      │                       │
   │                    ▼                        ▼                              ▼                       ▼
   └──── any change ─ SUPERSEDED ◀────────── REJECTED                 STALE (order/payment changed)  PARTIALLY_FAILED
```
- Any change to an included order, its payments, recipient, or line set ⇒ current version → `SUPERSEDED`/`STALE`; a new version must be generated and approved. **Approvals never carry over between versions.**
- Approval records `content_hash_seen`; approval is rejected if the hash differs from the version's current hash (prevents approving a screen that was out of date).

### 11.2 Hard enforcement (the critical operational rule)
Carrier creation is gated at **four independent layers**:
1. **Domain service**: `DispatchService` accepts only `batch_version_id`; checks `status = APPROVED`, `batch.current_version_id = version.id`, latest approval decision = APPROVE, hash match, approver had `batch.approve` at decision time.
2. **Per-line re-verification** (§8.2) immediately before each carrier call.
3. **Database**: `shipments.approval_decision_id NOT NULL` + trigger verifying the decision is an APPROVE for the same `batch_version_id` and that version is the batch's current version. A shipment row must exist (status `REQUESTING`) **before** the HTTP call is made.
4. **Code structure**: carrier adapters' `createOrder` is only reachable from the dispatch worker; architecture test (dependency-cruiser) fails the build if any other module imports it.

Plus: idempotency key `= batch_version_line_id` sent to carriers that support it and checked locally for those that don't; failed lines can be retried **within the same approved version** only if their data is unchanged.

### 11.3 Acceptance tests (non-negotiable)
- Attempt dispatch on DRAFT / GENERATED / PENDING / REJECTED / SUPERSEDED / STALE version ⇒ refused, zero carrier HTTP calls (verified with a carrier mock asserting no request).
- Approve v2, then change a payment ⇒ dispatch refused.
- Approver = generator with SoD-2 on ⇒ refused.
- Direct SQL insert into `shipments` without valid approval ⇒ DB error.

---

## 12. Carrier integration architecture

### 12.1 Adapter interface
```ts
interface CarrierAdapter {
  code: CarrierCode;
  capabilities: { quote; createOrder; cancel; label; trackingWebhook; codReadback; idempotency };
  validate(line): ValidationResult;          // address, weight, COD limits
  quote(req): Promise<Quote>;
  createOrder(req, idempotencyKey): Promise<CarrierOrderRef>;
  cancel(ref): Promise<void>;
  getLabel(ref): Promise<FileRef>;
  parseWebhook(headers, body): TrackingEvent[];   // signature verified
}
```
- Address normalisation to official VN province/district/ward codes; per-carrier mapping tables (carriers use their own ID systems). Note: Vietnam's 2025 administrative restructuring (merged provinces, removal of district level) means carrier address master data must be **re-verified per carrier** — high-risk item.
- Per-tenant carrier credentials (tenant's own contract) in v1. Platform-aggregated contracts are a commercial decision (`◆ DEFAULT`).
- Rate limiting, retry with backoff (only for idempotent/safe failures), circuit breaker per carrier, raw request/response stored (PII-redacted) for 90 days for dispute resolution.
- **Manual fallback for every carrier**: export carrier-template Excel from the approved version; staff uploads in the carrier portal; then imports tracking codes back. The approval gate applies identically.

### 12.2 Integration classification
Legend: **V** = verified & technically available · **C** = requires account approval/credentials · **K** = requires commercial agreement · **U** = not yet verified · **M** = requires manual fallback.

**Important honesty note:** the classifications below are based on my knowledge of publicly documented developer programmes as of my training data. **None were re-verified live during this discovery** (no web access used, no accounts touched). Phase 0 includes a verification spike for each, with sandbox credentials supplied by you.

| Integration | Expected classification | Notes / what Phase 0 must confirm |
|---|---|---|
| GHN (Giao Hàng Nhanh) | **C** (+ U until verified) | Public developer docs and a test environment have existed; production needs shop account + token. Confirm webhook, COD limits, new address codes. |
| GHTK (Giao Hàng Tiết Kiệm) | **C** + U | Public API historically documented; token issued per shop. Confirm current access policy. |
| Viettel Post | **C/K** + U | API documented for partners; confirm whether merchant self-serve or partner agreement needed. |
| J&T Express VN | **K** + U | Typically partner/commercial onboarding. |
| SPX Express, Ninja Van, VNPost, BEST | **U** | Unknown; default to **M** (Excel) until verified. |
| Carrier COD remittance data | **U** → **M** | Often only via portal statements; plan Excel import. |
| Address master data (post-2025 merger) | **U** | Must source official dataset + carrier mappings. |

---

## 13. Facebook & TikTok integration feasibility

| Capability | Expected classification | Notes |
|---|---|---|
| FB Page Live video comments (read) via Graph API | **C** + U | Requires a Meta app, Page-level permissions (e.g. page read-engagement/user-content scopes), **App Review and Business Verification**. Real-time via webhooks/polling to be confirmed. Only **Pages** — not personal-profile lives. |
| FB personal-profile / group lives | **M** | No supported API to my knowledge. Manual entry/CSV. |
| Messenger reply to commenter (private reply / order confirmation) | **C** + U | Messaging permissions + App Review; messaging-window and policy restrictions apply. Confirm current rules before designing notification flows. |
| FB Pay / in-platform payments in VN | **U** | Assume not available. |
| TikTok Shop Open API (products, orders, fulfillment) for VN sellers | **C/K** + U | Partner Center app registration and approval; for sellers using TikTok Shop checkout, orders/shipping may be governed by TikTok Shop logistics — our COD/carrier flow may **not** apply to those orders. Major scoping question. |
| TikTok LIVE comments (read) for third-party apps | **U** → **M** | I am not aware of an official public API granting third parties live comment streams. **Unofficial scrapers/reverse-engineered websockets will not be used** (ToS, account-ban and legal risk). Fallback: manual/assistant entry, CSV, or a browser-overlay helper — design decision later. |
| Zalo (OA messages / ZNS notifications) | **K** + U | ZNS is commercial and template-approved. |
| Bank transfer auto-matching (VietQR, bank webhooks) | VietQR payload generation: **V** (open NAPAS/EMVCo QR spec). Auto-detection of incoming transfers: **C/K** + U (bank open-API agreement or third-party aggregator; legal/data review needed) | v1: VietQR with order reference in transfer description + **manual verification** by Accountant; auto-match proposals later — still requiring human verify unless tenant opts in under defined rules. |

**Architecture consequence:** the product must be fully usable with **zero** platform integrations (manual + CSV + Excel). Integrations are accelerators, not dependencies.

---

## 14. Security & Vietnamese data protection considerations

> Not legal advice. Engage Vietnamese counsel in Phase 0; items below are the questions to put to them.

- **Personal Data Protection Law (Law No. 91/2025/QH15, effective 1 Jan 2026)** and its implementing **Decree 356/2025/NĐ-CP** (same effective date, replaces Decree 13/2023/NĐ-CP — see docs/phase-0/INTEGRATION_VERIFICATION.md): roles of *controller* (tenant/seller) vs *processor* (platform) — we need a **Data Processing Agreement** in tenant ToS; consent and notice for buyers whose data sellers enter; data-subject rights (access, correction, deletion) workflows; breach notification timelines; **impact assessment dossiers** for processing and for **cross-border transfer**. Confirm current obligations and any SME exemptions with counsel.
- **Cybersecurity Law 2018 + Decree 53/2022/NĐ-CP**: data localisation obligations for certain data categories/enterprises. Hosting outside Vietnam (e.g. Singapore) may be permissible but triggers cross-border transfer obligations — **hosting jurisdiction is a decision for you + counsel** (§17).
- **E-commerce & tax regulations**: platform obligations (registration/notification with the Ministry of Industry and Trade if we're classed as an e-commerce service), and any tax-withholding/reporting obligations for platforms — classification depends on whether we only provide software (SaaS) or intermediate sales/payments. Keeping the platform as **software that does not hold funds** materially reduces regulatory exposure; we will not hold customer money.
- **E-invoicing** (Decree 123/2020 and amendments): out of scope v1; integration with licensed e-invoice providers later.
- Technical controls: TLS 1.2+, encryption at rest, column-level PII encryption, least-privilege IAM, MFA, audit, retention policies (configurable per tenant, defaults defined with counsel), DSR tooling (export/erase buyer data while preserving financial records in pseudonymised form), annual third-party penetration test, OWASP ASVS L2 as target baseline.

---

## 15. Testing & QA strategy

| Level | Tooling | Gate |
|---|---|---|
| Unit | Vitest | ≥ 85% overall; **100% line+branch for finance-core and approval/dispatch guards** |
| Property-based | fast-check | ≥ 10k runs per finance invariant in CI |
| Mutation | Stryker | ≥ 90% score on finance-core |
| Integration | Testcontainers (real Postgres + Redis) | RLS, migrations, outbox, triggers |
| Contract | Recorded carrier sandbox responses + Pact-style contract tests per adapter | Each adapter has mock server; nightly run against real sandbox when credentials exist |
| Security | Cross-tenant generated suite, dependency audit, SAST (Semgrep), secret scanning | Block merge on failure |
| E2E | Playwright | Golden path: live → orders → payments → batch → approve → mock dispatch; and all refusal paths |
| Excel | Parse generated file back and compare to snapshot cell-by-cell | Byte-stable template tests |
| Load | k6 | Live session: 50 claims/sec/tenant sustained, p95 API < 300 ms |
| UAT | Pilot tenants with real-shaped anonymised data | Sign-off checklist |

Definition of Done includes: tests, audit events for state changes, permission checks, i18n strings (vi primary, en), docs updated.

---

## 16. Local development environment

- Prerequisites: Docker Desktop (WSL2 backend) **running**, Node LTS via `corepack enable` → pnpm, git.
- `docker compose up` services: `postgres:16`, `redis:7`, `minio` (S3), `mailpit` (email), **carrier-mock** (our own server emulating adapter APIs), **meta-mock** (webhook emulator).
- `pnpm dev` runs api + worker + web with hot reload.
- Seed script: 2 tenants, all roles, sample products, a live session with claims, orders in every payment state (unpaid/partial/paid/overpaid/pending-only) — doubles as the manual QA matrix.
- **No real credentials in local env, ever.** `.env.example` only with fake values; real sandbox credentials only in a secret manager for the nightly contract job.
- Recommend working inside WSL2 filesystem for Docker volume performance on Windows.

---

## 17. Deployment architecture

### 17.1 Target (v1)
```
Cloudflare / CDN + WAF
   ├── web & ops-console (static, CDN)
   └── API (2+ containers, autoscaled)  ─┐
       Worker (2+ containers)            ├─ PostgreSQL (managed, HA, PITR backups)
                                         ├─ Redis (managed)
                                         ├─ Object storage (versioned, encrypted)
                                         └─ Secret manager / KMS
   Observability: OTel collector → metrics/logs/traces; alerting on-call
```
- Containers on a managed platform (e.g. AWS ECS Fargate or equivalent on a Vietnamese cloud). IaC with Terraform/OpenTofu. Environments: `dev`, `staging` (sandbox integrations only), `prod`.
- CI/CD: GitHub Actions → build, test gates, image scan, migrate (expand/contract migrations), blue-green or rolling deploy.
- Backups: PITR ≥ 14 days, daily snapshot retained 35 days, quarterly restore drill. Targets **RPO ≤ 5 min, RTO ≤ 4 h** (v1).

### 17.2 Hosting jurisdiction decision (needs your call)
| Option | Pros | Cons |
|---|---|---|
| A. Vietnamese cloud (Viettel IDC, VNG Cloud, FPT Cloud, CMC) | Simplest localisation story; low latency to users | Fewer managed services; more ops effort; vendor maturity varies |
| B. AWS/GCP Singapore | Mature managed services; fastest delivery | Cross-border transfer dossier; localisation review |
| C. Hybrid: PII DB in VN, compute anywhere | Compliance-friendly | Complexity; not for v1 |

Recommendation: **decide after counsel review in Phase 0**; architecture is cloud-portable (containers + Postgres + S3 API + Redis).

---

## 18. Cost & infrastructure estimates

*Rough order-of-magnitude, USD/month, list prices, excluding team salaries, tax, and third-party commercial fees. To be refined with real quotes.*

| Stage | Assumed load | Infra estimate |
|---|---|---|
| Dev + staging | team only | $100 – $300 |
| Pilot (≤ 20 tenants, ≤ 2k orders/day) | small HA DB, 2 API + 2 worker containers | $400 – $900 |
| Growth (≤ 300 tenants, ≤ 30k orders/day) | larger HA DB + read replica, autoscaling | $1,500 – $4,000 |

Other recurring costs: error tracking / observability SaaS ($0–$300), email/SMS/ZNS (usage-based, commercial), penetration test (one-off, typically several thousand USD), legal counsel (one-off + retainer), Meta Business Verification (free but time cost).
Vietnamese cloud options are frequently cheaper at list price for compute/storage; managed-service gaps may add ops headcount.

**Team estimate for the roadmap (§20):** 1 tech lead, 2–3 full-stack engineers, 1 QA/automation, 0.5 designer, 0.5 DevOps; ~5–7 months to production-grade v1 with pilot.

---

## 19. Technical risks & unresolved assumptions

### 19.1 Risks
| # | Risk | Impact | Mitigation |
|---|---|---|---|
| R1 | FB App Review / Business Verification delayed or denied | No automated comment capture | Manual/CSV first; apply in Phase 0 |
| R2 | No official TikTok LIVE comment API | Manual capture for TikTok | Design assistant-entry UX; no scraping |
| R3 | TikTok Shop orders use TikTok logistics/payment | COD/carrier flow doesn't apply | Treat as separate order source with "external fulfilment" mode |
| R4 | Carrier API access needs commercial contracts; address master changes after 2025 restructuring | Delayed integrations, failed deliveries | Excel fallback; address dataset verification spike |
| R5 | Regulatory misclassification (PDP, localisation, e-commerce/tax) | Fines, forced re-hosting | Counsel in Phase 0; portable infra; never hold funds |
| R6 | COD error from concurrent payment edits during dispatch | Financial loss | Frozen snapshot + pre-dispatch recheck + DB triggers |
| R7 | Cross-tenant data leak | Existential | RLS + composite FKs + generated cross-tenant suite |
| R8 | Scope creep (AI parsing, storefront, payments) | Delay | Locked v1 scope; change control |
| R9 | Live-session traffic spikes | Lost claims | Queue-buffered ingestion, idempotent claim ids, load tests |

### 19.2 Unresolved assumptions — need your answers
1. ~~Master Engineering Directive~~ — founder decided to proceed without it; this document governs.
2. Q-F1 shipping fee in COD? Q-F2 discount types? (§7.4)
3. Which carrier first? (I'd suggest the one most of your pilot sellers already use.)
4. Hosting jurisdiction preference / budget (§17.2).
5. Four-eyes approval mandatory, or waivable for single-operator shops?
6. Does "centralized operations" mean a platform team operating *on behalf of* tenants? (§3.2)
7. Do tenants bring their own carrier contracts, or does the platform aggregate?
8. Target tenant count/order volume in the first 12 months (sizes §18).
9. Pricing model (per seat, per order, tiered) — affects metering design.
10. Are you prepared to hold a Meta Business account + TikTok Partner registration in the company's name for app review?
11. Return/failed-delivery handling in v1 (status only, or restock + refund workflow)?
12. Languages: Vietnamese-only UI acceptable for v1 with English as secondary?

---

## 20. Phased implementation roadmap (with measurable acceptance criteria)

Durations assume the team in §18; they are estimates and will be re-planned at each phase gate. **Each phase ends with a demo and your sign-off.**

### Phase 0 — Foundations & verification (2–3 weeks)
Monorepo, CI, local env, IaC skeleton, identity/tenancy/RBAC/RLS, audit log, outbox; integration verification spikes; legal counsel engaged.
**AC**
- `docker compose up && pnpm dev` works from a clean clone in ≤ 15 min on Windows/WSL2 and macOS.
- CI pipeline runs lint, typecheck, unit, integration in ≤ 10 min.
- Cross-tenant + RLS suites green; a deliberately injected tenant-bypass bug is caught by the suite (negative test).
- Every integration in §12.2/§13 has a written verification note with classification updated to V/C/K/U/M based on evidence.
- 2FA enforced for privileged roles; audit hash chain verifiable by a CLI command.

### Phase 1 — Catalog, customers, orders, payments & COD engine (4–5 weeks)
**AC**
- finance-core: 100% line/branch, mutation ≥ 90%, ≥ 40 golden cases, property tests ≥ 10k runs — all green.
- Pending payment never alters COD (property test + E2E).
- Payment verify/reject/reverse with SoD-1 enforced; every action produces ledger + audit entries.
- UI shows COD breakdown matching the engine for all seed scenarios.

### Phase 2 — Live sessions, claim capture & consolidation (3–4 weeks)
Manual + CSV capture, rule-based parser, draft orders, stock reservation, merge/split.
**AC**
- Claim conservation invariant holds on 10k randomized sessions.
- Merge/split preserves totals and verified payments (property tests).
- Live capture sustains 50 claims/sec per tenant with p95 < 300 ms and zero loss (k6).
- Parser ≥ 95% accuracy on a labelled sample of ≥ 500 real-shaped comments (sample supplied by you, anonymised).

### Phase 3 — Export batches, Excel & approval workflow (3 weeks)
**AC**
- All §11.3 refusal tests pass; carrier mock records **zero** requests for unapproved/stale versions.
- Excel round-trip test: parsed file equals frozen snapshot for 100% of cells; formula-injection test cases neutralised.
- Fully-paid orders (COD 0) present in batch, Excel and approval screen (explicit test).
- Approval stores hash; approving with stale hash is refused.

### Phase 4 — First carrier integration + manual fallback + reconciliation (3–4 weeks)
**AC**
- Adapter passes contract tests against carrier sandbox; idempotent retry creates exactly one carrier order (tested by forced timeout).
- Pre-dispatch recheck aborts and marks STALE when an included payment changes after approval.
- Carrier-template Excel accepted by carrier portal in a sandbox/manual test.
- Remittance import classifies MATCHED/SHORT/OVER/MISSING correctly on a 200-row fixture.

### Phase 5 — Platform integrations (parallel, gated on approvals) (3–6 weeks)
FB Page live comments (post App Review), TikTok Shop order import (post partner approval), VietQR + optional bank-match proposals.
**AC**
- Webhook signature verification and replay protection tested.
- Duplicate webhook deliveries create no duplicate claims (idempotency test).
- Integration outage degrades to manual mode with operator alert within 5 min.

### Phase 6 — SaaS hardening & pilot (4 weeks)
Billing/metering, onboarding, platform ops console, observability/alerting, backups & restore drill, DSR tooling, pen test, pilot with 3–5 sellers.
**AC**
- Restore drill meets RPO ≤ 5 min / RTO ≤ 4 h.
- Pen test: zero open critical/high findings at go-live.
- Pilot: ≥ 2 weeks of real operations, 0 platform-caused COD discrepancies vs carrier remittance, ≥ 60% time reduction vs baseline.
- Counsel sign-off on PDP/hosting posture and tenant DPA.

---

## 21. Decisions requested from you
1. Approve / amend the **stack** (§5.1) and **tenancy model** (§3.1).
2. Answer the **unresolved assumptions** (§19.2), especially shipping-fee-in-COD, first carrier, and hosting.
3. Approve the **roadmap and Phase 0 scope**.

**No implementation will begin until you approve.**
