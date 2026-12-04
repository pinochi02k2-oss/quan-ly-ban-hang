# Order Approval Workflow

> **Authoritative document** for the mandatory human approval gate before carrier submission (Directive §10, §11). Money values come from FINANCIAL_AND_COD_RULES.md. File content comes from EXCEL_EXPORT_SPECIFICATION.md.

## 1. The non-negotiable rule
**No carrier order is created unless an authorized manager has approved that specific order, inside a specific, current, unchanged version of an export batch.**
- No automation policy, AI action, operator role or API parameter can bypass this. The rule is hard-coded.
- The UI is a convenience only; enforcement lives in the backend and the database.

## 2. Actors and permissions
| Actor | Permission | Notes |
|---|---|---|
| Shop Manager / Owner | `batches.approve` | The usual approver |
| Operator (Central Ops) | assignment with scope `batches.approve` | Only for shops that granted that scope (ADR-005) |
| Order Processing Staff | `batches.generate`, `orders.manage` | Can prepare and edit, cannot approve |
| System (`system:workflow`) | — | Generates batches and versions; can never approve |

**Separation of duties (SoD-2):** the approver must not be the user who generated the version (default on). A shop owner can waive this for single-person shops. The waiver is audited and shown on every approval made under it.

## 3. Lifecycle

### 3.1 Export batch version states
`GENERATED` → `PENDING_APPROVAL` → (`APPROVED` | `PARTIALLY_APPROVED` | `REJECTED`) → `SUBMITTING` → (`SUBMITTED` | `PARTIALLY_SUBMITTED`)
Side states: `STALE` (data changed) · `SUPERSEDED` (a newer version exists).

### 3.2 Steps
| Step | Who | What happens | Guard |
|---|---|---|---|
| 1 | system | `livestream.ended` → consolidation → financial summaries → address validation | idempotent per livestream run |
| 2 | system | Snapshot v1 + File A + File B generated, checksums stored | files exist before step 4 is possible |
| 3 | system | `order_approval_requests` row created; manager notified (in-app + configured channels) | — |
| 4 | manager | Opens the batch: per order sees recipient, phone, address + validation, items, quantities, payment status, merchandise total, verified paid, COD, warnings | read-only snapshot view |
| 5 | manager | **Edit** (address, recipient, notes) or **flag** an order | an edit changes the **order**, never the snapshot; the version becomes STALE; the system regenerates v2 automatically |
| 6 | manager | Decision on the current version: approve all eligible · approve selected · reject selected (with reason) · reject the version | §4 checks |
| 7 | backend | Validates the decision, writes `approval_decisions` + `approval_items`, audit + outbox `approval.granted` | §4 |
| 8 | system | Carrier submission queued for **approved items only** | SHIPPING per INTEGRATION_SPECIFICATION §3 |

## 4. Backend validation of a decision (all must pass, in one DB transaction)
| ID | Check | Failure code |
|---|---|---|
| V-1 | Request tenant = batch tenant (RLS + explicit check) | `NOT_FOUND` (no existence leak) |
| V-2 | Actor has `batches.approve` (or an operator assignment with that scope, active) | `FORBIDDEN` |
| V-3 | SoD-2 satisfied or waived | `SOD_VIOLATION` |
| V-4 | Version is the batch's current version and its state is PENDING_APPROVAL | `VERSION_NOT_CURRENT` |
| V-5 | `content_hash_seen` (sent by the client) equals the version's stored hash, **and** a fresh recomputation from live data still equals it (nothing changed underneath) | `STALE_VERSION` |
| V-6 | Every approved item: no critical error (`ADDRESS_INVALID`, `PAYMENT_REVIEW_REQUIRED`, `REFUND_PENDING`, `DEPOSIT_REQUIRED_MISSING` when blocking, `STOCK_CONFLICT`, `DUPLICATE_ORDER_SUSPECTED`) | `ITEM_NOT_ELIGIBLE` (lists the items) |
| V-7 | Approved item IDs ⊆ version items | `UNKNOWN_ITEM` |
| V-8 | File A and File B exist with checksums for this version | `FILES_MISSING` |
| V-9 | Request idempotency key not already used with different content | `IDEMPOTENCY_CONFLICT` |

## 5. Approval record (directive §10 "every approval must record")
`approval_decisions` (append-only):
- `id`, `tenant_id`, `export_batch_id`, `export_version_id`, `version_no`
- `decision` (APPROVE_ALL / APPROVE_SELECTED / REJECT_VERSION)
- `approved_by`, `actor_kind` (shop_user | operator), `sod_waived`, `approved_at`
- `content_hash_seen`, `financial_snapshot jsonb` (per approved item: order ID, final COD, net verified paid, payment status, calc version; plus totals)
- `ip`, `user_agent`, `session_id`, `idempotency_key`

`approval_items`: `(decision_id, export_item_id, order_id, outcome APPROVED|REJECTED, reason)`.
Each decision also writes the audit log events `approval.decided` and `approval.item_rejected` (one per rejected item).

## 6. Invalidation (directive §10 last paragraph, COD-12)
These events mark the affected version **STALE**. If it was approved, they also add an `approval_invalidations` row and set the decision's effective state to INVALIDATED:
- an order, item, recipient or address change;
- a ledger change that alters the financial summary (including verification of a pending payment, a refund or a reversal);
- a policy change that alters `final_cod`;
- order cancellation.

Detection works two ways:
1. domain events → an invalidation handler;
2. defence in depth: re-hash at approval time (V-5) and again before each carrier call (§7).

Already-succeeded carrier results stay valid. Only items not yet submitted are affected. Items already shipped that later have a financial change raise a `POST_SUBMISSION_FINANCIAL_CHANGE` exception for staff (e.g. update the COD with the carrier, or refund).

## 7. Enforcement at carrier submission (four layers)
1. **Job service:** loads the item, its decision and the version. It requires decision APPROVE*, the item APPROVED, the decision not invalidated, and the version not STALE.
2. **Per-item recheck:** it recomputes the financial summary from live data. If the result ≠ the frozen `final_cod`, or the order version ≠ the frozen one, it aborts, marks the version STALE, and makes zero carrier calls.
3. **Database:** inserting `carrier_batch_results` requires a valid `approval_item_id`. A trigger verifies APPROVED, not invalidated, version current, and `cod_sent = order_export_items.final_cod` (DB-4, DB-6).
4. **Architecture test:** the carrier adapters' `createOrder` is importable only from `shipping/application/submit-approved-item.ts`.

### Built in 8.2
- **Layer 1:** `SubmissionGate.load` (exports module) refuses an item that is not APPROVED, a non-approving or invalidated decision, a version that is not current, or a version that is not in APPROVED / PARTIALLY_APPROVED / SUBMITTING / PARTIALLY_SUBMITTED.
- **Layer 2:** `SubmissionGate.stillFresh` rebuilds the order from live data and compares the order version, the final COD and the item hash with the frozen item. On a mismatch: zero calls, refusal `STALE_ITEM`, then `MarkStaleVersions` (the decision is invalidated).
- **Layer 3:** a trigger on `carrier_batch_results` (insert, and every restart to REQUESTING) enforces DB-4 and DB-6. DB-5 is a partial unique index. The submission facts are immutable, and SUCCEEDED and FAILED_FINAL are final.
- **Layer 4:** ESLint forbids calling `createOrder` anywhere except `shipping/application/submit-approved-item.ts`.
- **Exception:** a lost answer (UNKNOWN, or REQUESTING after its lease) is looked up even if the approval was invalidated since, because the order may already exist at the carrier. Nothing new is ever created without layers 1–3.

## 8. UI requirements
- Batch list with status chips: awaiting approval, stale, approved, partially submitted.
- Version diff (vN vs vN-1) on regeneration.
- Filters: has warnings, payment review, address issues, COD = 0, deposit.
- Totals bar: order count, Σ merchandise, Σ verified paid, Σ COD. These are read from the snapshot, not calculated in the browser.
- File A / File B downloads with their checksums shown.
- Approval history timeline: decisions, invalidations, regenerations.
- Approve buttons disabled when V-checks would fail, as a convenience only.

## 8a. Built in 7.6
- **Request:** `export.files_generated` → `OpenApprovalRequest` (current version only, once): GENERATED → PENDING_APPROVAL, audit `approval.requested`, outbox `approval.requested` (notifications in 7.8).
- **Decision:** `POST /export-versions/{id}/approval-decisions` (Idempotency-Key, `batches.approve`), body `{decision, contentHashSeen, approveItemIds?, rejectItems?, reason?}`.
  - The checks run in one transaction with the batch and the version locked in the same order as invalidation, in this order: V-1, V-2, V-3, V-4, V-5 (seen hash, then live re-hash), V-7/V-6, V-8. V-9 is the idempotency interceptor.
  - APPROVE_ALL approves the eligible items and rejects the rest as `NOT_ELIGIBLE: …`. With APPROVE_SELECTED, unlisted items are REJECTED as `NOT_SELECTED`. Every item gets an outcome, and a decision with nothing approved is refused (`NOTHING_TO_APPROVE`).
  - Eligibility (V-6) is hard-coded in `exports/domain/approval.ts`: the critical exceptions of §4 or a calculator block. File B uses the same rule, so the approvable set and File B agree. ADDRESS_NEEDS_REVIEW is approvable (the manager has reviewed it).
  - Outcomes: APPROVED / PARTIALLY_APPROVED / REJECTED; the request becomes DECIDED; audit `approval.decided` + `approval.item_rejected` per rejected item; outbox `approval.granted` (approved items) or `approval.rejected`.
- **SoD-2:** the generator of a version (`generated_by`; system-generated versions have none) cannot approve it unless the owner-approved policy `approval.sodWaiver` is active; `sod_waived` is recorded.
- **Invalidation:** when a version becomes STALE or SUPERSEDED, `ApprovalLifecycle` closes its open request and, for an approved decision, adds an `approval_invalidations` row (audit `approval.invalidated`), in the same transaction.
- **Database:** one decision per version; an insert trigger requires the batch's current version in PENDING_APPROVAL with the same hash; composite FKs keep items inside the version; decisions, items and invalidations are append-only.
- **Not yet:** `session_id` is stored empty (the access token carries no session id yet). Carrier submission and the four enforcement layers of §7 are Phase 8. The UI of §8 is 7.7.

## 8b. Built in 7.7 (web)
- **Inbox** `/app/batches` (permission `batches.read`; API `GET /export-batches?status=…`): one row per batch with the current version's status chip; filters for awaiting approval, approved and rejected.
- **Review** `/app/batches/{id}`:
  - shows the current version's frozen snapshot read-only: recipient, phone, address with its validation status, items, payment status, merchandise, verified paid, COD, warnings;
  - shows the totals bar and per-item eligibility, both computed by the API (`totals`, `ineligibleReasons`), never in the browser; money is shown as text from the decimal string;
  - lists File A/B with their SHA-256; downloads pass through the BFF, and the API audits them;
  - shows the decision with its invalidation, and the version history.
- **Decision controls** (only with `batches.approve` while the request is OPEN): approve all eligible, approve selected (ineligible orders cannot be ticked), reject the version with a reason. The browser sends an Idempotency-Key per click through `/bff/approvals`; the API re-checks everything, and its refusal codes are shown in Vietnamese.
- **Not yet:** version diff (vN vs vN-1) and the warning filters inside a batch. Notifications were added in 7.8 (AUTOMATION_WORKFLOWS §8).

## 9. Tests
APR-01 no approval → 0 carrier calls · APR-02 invalid approval (wrong permission, SoD, ineligible item) → 0 calls · APR-03 stale approval → 0 calls · APR-04 tenant A cannot approve tenant B's batch (404) · APR-05 retrying a successful submission → no new waybill · APR-06 partial failure → only failed items retried · APR-07 every decision and invalidation is in the audit log, and the chain verifies · APR-08 an operator without `batches.approve` scope is refused · APR-09 an edit during review → STALE → v2 generated · APR-10 concurrent approve + payment verify → exactly one of {approval rejected as stale, approval invalidated}; never approved with a stale COD.
