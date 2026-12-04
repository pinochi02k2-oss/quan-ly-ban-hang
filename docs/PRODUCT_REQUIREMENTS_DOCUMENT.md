# Product Requirements Document (PRD)

Version 1.0 · 2026-11-27 · Source: Master Engineering Directive §1, §4–§13, §16 · Approved assessment: [DISCOVERY_AND_ARCHITECTURE_ASSESSMENT_v2.md](DISCOVERY_AND_ARCHITECTURE_ASSESSMENT_v2.md)

## 1. Vision
An intelligent operating platform that runs the full livestream-commerce order lifecycle for Vietnamese sellers. It removes manual comment-to-order transcription, COD mistakes and unapproved shipments, and it keeps every shop's data isolated.

## 2. Operating modes
| Mode | Customer | Value |
|---|---|---|
| **SaaS** | An independent shop subscribes and operates itself | Automation, accuracy, control |
| **Central Managed Operations** | A shop authorizes **our company** to operate parts of its workflow | Outsourced operations at scale, with scoped and audited access |

## 3. Personas and roles
| Persona | Side | Main jobs |
|---|---|---|
| Shop Owner | Shop | Subscribe, connect channels, configure policies, grant/revoke managed operations, approve |
| Shop Admin | Shop | Staff, settings, integrations |
| Shop Manager (approver) | Shop | Review and approve export batches; handle exceptions |
| Customer Service Agent | Shop / Operator | Confirm orders with customers, send approved messages, fix addresses |
| Order Processing Staff | Shop / Operator | Turn comments into orders, consolidate, prepare batches |
| Finance Reviewer | Shop / Operator | Verify and reconcile payments, refunds, discrepancies |
| Live Host Assistant | Shop | Review comment captures during the live |
| Auditor | Shop / Operator | Read-only access, including the audit log |
| Operations Administrator | Platform | Assign operators to authorized shops; monitor the operations center |
| System Administrator | Platform | Platform configuration; **no shop data access** |

## 4. Functional requirements
IDs: `FR-<module>-<n>`. Priority **M** = MVP (needed for the first pilot), **S** = soon after, **L** = later.

### 4.1 Tenant Management (TEN)
- **FR-TEN-1** (M) Provision a tenant with default roles, policies and plan.
- **FR-TEN-2** (M) Suspend or reactivate a tenant; suspension blocks all logins and jobs.
- **FR-TEN-3** (M) The owner grants or revokes a managed-operations authorization with scopes and a validity period (ADR-005).
- **FR-TEN-4** (S) Tenant settings: timezone (default Asia/Ho_Chi_Minh), language, branding.

### 4.2 Authentication & Authorization (AUTH)
- **FR-AUTH-1** (M) Email + password login; 2FA mandatory for privileged roles. *(Implemented in Phase 0.)*
- **FR-AUTH-2** (M) RBAC with a permission catalog; custom roles (S).
- **FR-AUTH-3** (M) Operator access = assignment ∩ authorization scopes; re-evaluated per request.
- **FR-AUTH-4** (M) Staff invitation by email; deactivation takes effect immediately.
- **FR-AUTH-5** (S) Session management: list and revoke sessions.

### 4.3 Social Media Integrations (SOC)
- **FR-SOC-1** (M) Connect a Facebook Page (OAuth) once the app is approved; until then use the simulator or manual mode.
- **FR-SOC-2** (S) Connect TikTok Shop (partner OAuth) where available.
- **FR-SOC-3** (M) Credentials encrypted; token-expiry monitoring with alerts.
- **FR-SOC-4** (M) Webhook intake with signature verification and replay protection.

### 4.4 Livestream Management (LIVE)
- **FR-LIVE-1** (M) Create, schedule, start and end a livestream (manual, or detected from the platform).
- **FR-LIVE-2** (M) Livestream product lineup with live codes (e.g. `A12`).
- **FR-LIVE-3** (M) Ending a livestream (manually or via the platform) triggers consolidation automatically.

### 4.5 Live Comment Ingestion (CMT)
- **FR-CMT-1** (M) Ingest comments through: platform API (where permitted) · manual entry · CSV paste · assisted capture.
- **FR-CMT-2** (M) Store the original platform comment ID, the original platform timestamp, author platform ID, raw text and edit history.
- **FR-CMT-3** (M) Order comments by the **original platform timestamp** when available (directive §6). Arrival time is only a recorded fallback and is flagged as such.
- **FR-CMT-4** (M) Duplicate-event detection (same platform comment ID); edited comments re-evaluated without creating a second order.
- **FR-CMT-5** (M) Rule-based parser first (codes, sizes, colours, quantities, phone numbers); AI extraction with confidence where enabled; uncertain cases go to the review queue.

### 4.6 Products & Variants (PRD)
- **FR-PRD-1** (M) Products, variants (colour/size), price, weight, live codes, sellable quantity.
- **FR-PRD-2** (M) Sellable quantity is reserved first come, first served, by platform comment timestamp; a waitlist is kept when stock runs out. **No warehouse features.**

### 4.7 Customer Management (CUS)
- **FR-CUS-1** (M) Tenant-scoped customer profile; identities (FB PSID / TikTok ID / phone); addresses.
- **FR-CUS-2** (M) History views: orders, deliveries, payments, deposits, service interactions, failed deliveries, returns.
- **FR-CUS-3** (M) Consent records for contact channels.
- **FR-CUS-4** (S) Duplicate-customer merge proposals (staff confirm).
- **FR-CUS-5** (M) Never share customer history across unrelated tenants.

### 4.8 Customer Risk (RSK)
- **FR-RSK-1** (S) Explainable indicators (e.g. failed-delivery ratio over N orders, unanswered confirmations), with configurable weights and thresholds.
- **FR-RSK-2** (S) Never label a customer fraudulent automatically; a single failed delivery never sets high risk by itself; high-risk actions (e.g. require deposit) need human review.

### 4.9 Order Management (ORD)
- **FR-ORD-1** (M) Create an order from a comment, review item or manual entry; idempotent per source comment.
- **FR-ORD-2** (M) Edit items, recipient and address (audited; invalidates batch versions per the approval spec).
- **FR-ORD-3** (M) Exception codes and on-hold reasons.
- **FR-ORD-4** (M) Cancel an order, with refund handling if money was received.

### 4.10 Payments & Deposits (PAY)
- **FR-PAY-1** (M) Record payment transactions with evidence; verify, reject, dispute; refunds, reversals and chargebacks as separate events — see FINANCIAL_AND_COD_RULES.md.
- **FR-PAY-2** (M) VietQR code per order containing the order reference.
- **FR-PAY-3** (M) Deposit requests per policy.

### 4.11 Payment Reconciliation (REC)
- **FR-REC-1** (M) Import bank statements (CSV/Excel) and match them to transactions; mismatches go to review.
- **FR-REC-2** (S) Provider/aggregator feeds where contracted.
- **FR-REC-3** (M) Import carrier COD remittance and classify MATCHED / SHORT / OVER / MISSING.

### 4.12 Customer Messaging (MSG)
- **FR-MSG-1** (M) Message templates (Vietnamese) with variables; per-tenant.
- **FR-MSG-2** (S) Send through approved channels only (Messenger within policy, Zalo ZNS when contracted); otherwise copy-to-clipboard for staff.
- **FR-MSG-3** (S) AI drafts are allowed; sending needs a human or a tenant policy that explicitly allows auto-send for low-risk templates.

### 4.13 AI Processing (AI)
- **FR-AI-1** (S) Provider-independent adapter, structured outputs, confidence thresholds, review queue (ADR-009).
- **FR-AI-2** (M) The AI never confirms payments, changes money, approves batches, overrides COD, bypasses authorization or deletes audit history.

### 4.14 Excel Export & Import (EXP) — see EXCEL_EXPORT_SPECIFICATION.md
- **FR-EXP-1** (M) File A (shop summary, 7 sheets) and File B (per-carrier import) generated from immutable snapshots.
- **FR-EXP-2** (M) Stale detection and regeneration; download with checksum.
- **FR-EXP-3** (M) Import tracking codes from carrier result files.

### 4.15 Order Approval (APR) — see ORDER_APPROVAL_WORKFLOW.md
- **FR-APR-1** (M) Approve all eligible, approve selected, reject selected, reject the version; edit and flag during review.
- **FR-APR-2** (M) Backend-enforced checks V-1..V-9; approval history; invalidation.

### 4.16 Shipping Integrations (SHP)
- **FR-SHP-1** (M) Per-tenant shipping accounts (encrypted credentials).
- **FR-SHP-2** (M) Submit approved items only; idempotent; per-order results; retry failed only.
- **FR-SHP-3** (M) First carrier via API (GHN or GHTK sandbox); all other carriers via File B.

### 4.17 Shipment Tracking (TRK)
- **FR-TRK-1** (M) Normalized statuses (11) with a carrier mapping table; webhook or polling.
- **FR-TRK-2** (M) A state machine rejects impossible transitions; unknown carrier statuses go to review.

### 4.18 Shipper Follow-up (FUP)
- **FR-FUP-1** (S) Trigger at a configured status (default AT_DELIVERY_HUB / OUT_FOR_DELIVERY with no progress for X hours).
- **FR-FUP-2** (S) Up to 3 escalation levels with configurable waits; official channels or legitimately provided contact details only; never impersonate carrier staff.
- **FR-FUP-3** (S) Stop on DELIVERED / CANCELLED / RETURNED / resolved by staff / authorization withdrawn; never contact after stopping.

### 4.19 Voice & Notifications (NTF)
- **FR-NTF-1** (M) In-app and email notifications for: livestream ended, export complete, address issues, payment discrepancy, approval required, carrier submission complete/failed, follow-up intervention.
- **FR-NTF-2** (L) Voice/SMS/Zalo through adapters once contracted.

### 4.20 Analytics & Reporting (ANA)
- **FR-ANA-1** (M) Shop dashboard: live sessions, comments, orders, payment and deposit status, fully paid count, COD totals, batch status, awaiting approval, address issues, carrier results, tracking, delivery exceptions, follow-ups.
- **FR-ANA-2** (S) Central Ops dashboard across authorized shops: shop performance, operational costs, subscription usage.

### 4.21 Subscription & Billing (BIL)
- **FR-BIL-1** (S) Plans, limits (orders/month, staff seats, channels), usage records.
- **FR-BIL-2** (L) Invoicing and payment collection (provider TBD; e-invoice integration).

### 4.22 Audit Logging (AUD)
- **FR-AUD-1** (M) Hash-chained, append-only log of every sensitive action, including operator actions and dashboard reads. *(Implemented in Phase 0.)*

### 4.23 Automation Policies (POL)
- **FR-POL-1** (M) Per-tenant versioned policies: deposit requirement, shipping fee, blocking rules, consolidation merge, AI thresholds, follow-up timings, auto-send rules.
- **FR-POL-2** (M) Hard rules (approval gate, fully paid ⇒ COD 0, AI limits) are not configurable.

### 4.24 Data Privacy & Retention (PRV)
- **FR-PRV-1** (M) Consent records; privacy notice versioning.
- **FR-PRV-2** (S) Data-subject requests: export, correct, erase (financial and audit records pseudonymised, not deleted).
- **FR-PRV-3** (S) Retention schedule enforced by jobs (`data_retention_records`).

### 4.25 Advertising Management (ADV) — optional, L
Out of the MVP; a separate module later.

## 5. Non-functional requirements
| ID | Requirement |
|---|---|
| NFR-1 | Tenant isolation: zero cross-tenant reads/writes (proved by the generated suites) |
| NFR-2 | Comment ingestion: 50 comments/s per tenant sustained, p95 API < 300 ms, zero loss |
| NFR-3 | File A/B for 2,000 orders in < 60 s |
| NFR-4 | Availability target 99.5 % (pilot), 99.9 % (growth) |
| NFR-5 | RPO ≤ 5 min, RTO ≤ 4 h |
| NFR-6 | Vietnamese-first UI; accessible (WCAG 2.1 AA target); responsive ≥ 360 px |
| NFR-7 | Every sensitive action audited; audit chain verifiable |
| NFR-8 | No secrets in Git; credentials encrypted at rest |

## 6. MVP definition (pilot with 3–5 shops)
- **Included:** all **M** requirements, with Facebook via API **if** Meta approval is granted (otherwise manual/CSV), one carrier via API (sandbox → production after contract) plus File B for the others, and manual payment verification with bank-statement import.
- **Pilot success metrics:**
  - 0 platform-caused COD discrepancies against carrier remittance;
  - ≥ 60 % time reduction from live end to approved batch;
  - 100 % of carrier orders traceable to an approval.

## 7. Out of scope
Warehouse receiving and storage · holding customer funds · card acquiring · native mobile apps (v1) · scraping of platforms without authorization.
