# Database Design

Version 1.0 · 2026-11-27 · PostgreSQL 16+ · Decisions: ADR-003 (money), ADR-004 (names), ADR-005 (operators), ADR-011 (data access)

## 1. Conventions
- **Keys and tenancy:**
  - PK `id uuid` (UUIDv7, generated in the app, or `gen_random_uuid()` for platform rows);
  - tenant-owned tables have `tenant_id uuid NOT NULL`, `UNIQUE (tenant_id, id)`, and **composite FKs** `(tenant_id, x_id) → x(tenant_id, id)`.
- **Money:** `numeric(19,0)` plus a `currency char(3) DEFAULT 'VND' CHECK (currency = 'VND')` column on the same table.
- **Timestamps:** `timestamptz`. Platform-origin times are kept separately (`platform_created_at`).
- **Common columns:** `created_at`, `updated_at` (trigger), `created_by`, `version int` (optimistic locking) on mutable aggregates.
- **Append-only tables** (marked **AO** below) get INSERT/SELECT grants only, plus the `forbid_mutation` trigger.
- **RLS classes** (enforced by the classification test):
  - **T** — tenant-isolated, the standard policy;
  - **G** — global or platform tables;
  - **TV** — tenant-isolated base table that also has an operator multi-tenant summary view.
- **Simulation:** tables that can receive external or simulated data carry `is_simulated boolean NOT NULL DEFAULT false` (ADR-010).

## 2. Table catalog
Status: ✅ exists (Phase 0) · 🔁 rename (ADR-004) · 🆕 to create (phase noted).

### 2.1 Tenancy, identity, access
| Table | RLS | Key columns / constraints | Status |
|---|---|---|---|
| tenants | G (self-row policy) | slug UNIQUE, status | ✅ |
| users | G (self + same-tenant read) | lower(email) UNIQUE, password_hash/totp_secret_enc not grantable | ✅ |
| tenant_members | T | UNIQUE(tenant_id,user_id), status | 🔁 memberships |
| roles / permissions / role_permissions | T / G / T | catalog-driven; `is_privileged` | ✅ |
| tenant_member_roles | T | composite FKs; `exclusive_group` set only by trigger, partial UNIQUE(tenant_id, membership_id, exclusive_group) (DB-12); a dedicated role is inserted only with granted_by = the acting user, a shop_owner, never the recipient, to an eligible recipient (0042) | 🔁 membership_roles, 0042 |
| dedicated_roles / dedicated_role_permissions | G (read-only for lsc_app) | the three dedicated carrier roles (exclusive group, eligible recipient roles, grantor role) and each dedicated permission with its only role; read by the 0042 triggers and mirrored in `identity/domain/dedicated-roles.ts` | ✅ 0042 |
| refresh_tokens | T | token_hash UNIQUE, family_id | ✅ |
| step_up_challenges | T | actor, step_up_policy_id (= the protected action), policy_version, permission, target_type/target_id, action, attempt_count 0–5, issued_at/expires_at (application clock), consumed_at (once), correlation_id, quota_refusal_audited_at; binding immutable (trigger); lsc_app updates only attempt_count, consumed_at, quota_refusal_audited_at (ADR-016 §3.4, O-22) | ✅ 0043 |
| step_up_failed_verifications | T **AO** | actor, challenge (composite FK), step_up_policy_id, occurred_at, reason_code WRONG_CODE / STEP_ALREADY_USED, correlation_id; failures only, append-only for the owner too (`forbid_mutation`), no purge (O-22, STP-09) | ✅ 0043 |
| platform_operators | G | user_id UNIQUE, status | 🆕 P5 |
| operator_roles / operator_role_permissions | G | — | 🆕 P5 |
| service_authorizations | T | scopes text[], valid_from/until, status, granted_by, revoked_by/at, terms_version; CHECK valid_until > valid_from; since 0045 grant_reason, revoke_reason, previous_authorization_id (re-grant), never re-activated after revocation, valid_until never extended by an update, every write serialised with the File B result import (DB-14) | 🆕 P5, 0045 |
| operator_assignments | T | (tenant_id, operator_id, service_authorization_id) FK; validity within the authorization (trigger) | 🆕 P5 |
| break_glass_grants | T | requested_by, approved_by, reason, expires_at ≤ 2 h | 🆕 P10 |
| idempotency_keys | T | UNIQUE(tenant_id, scope, key), request_hash, response_body jsonb (the whole answer in clear text; an erasure replaces an order's ship-to in it), expires_at (24 h; expired rows are deleted by the next new key of the shop, 50 at a time, by an erasure and by a retention run) | ✅ 0008 |
| audit_logs | T **AO** | hash chain (seq, prev_hash, hash), actor_kind; `data._trace {id, eventId}` on rows written by a request or a job (reserved key, covered by the hash; ADR-022 WO-2) | 🔁 audit_events |
| outbox_events | T | status, attempts, available_at; since 0058 trace_id (uuid, NULL = none; filled from the setting `app.trace_id`); since 0059 replay_count (int, 0 = never replayed; raised only by `outbox_replay`) | 🔁 outbox |

### 2.2 Integrations and livestreams
| Table | RLS | Key columns / constraints | Status |
|---|---|---|---|
| social_accounts | T | platform (FACEBOOK_PAGE, TIKTOK_SHOP, MANUAL), external_id, display_name, status active/disconnected, is_simulated (SIM-02 guard); **UNIQUE(platform, external_id) among active accounts across shops** (webhook routing) | ✅ 0016 |
| integration_credentials | T | owner_kind + owner_id, purpose, ciphertext (AES-256-GCM, `CREDENTIAL_ENCRYPTION_KEY`, AAD = tenant + id), key_id, expires_at, revoked_at; one live secret per owner+purpose. lsc_app has **column-level** SELECT without `ciphertext`; only `credential_reveal()` returns it and writes `credential_access_log` | ✅ 0016 |
| credential_access_log | T **AO** | credential_id, actor_user_id (null for webhooks), reason, accessed_at | ✅ 0016 |
| integration_readiness | G | provider, level (ADR-010), evidence, verified_at | 🆕 P5 |
| webhook_events | T | provider, provider_event_id UNIQUE per (tenant, provider), social_account_id, event_type, sent_at, payload_hash, payload, is_simulated, status, processed_at. **Changed (6.3):** only verified, routed events are stored, so tenant_id is NOT NULL; unknown accounts and bad signatures are logged and rate-limited, never stored (flood protection) | ✅ 0016 |
| livestreams | T | social_account_id, platform_live_id, title, status SCHEDULED/LIVE/ENDED, scheduled/started/ended_at, UNIQUE(tenant_id, social_account_id, platform_live_id); `orders.livestream_id` FK added | ✅ 0017 |
| livestream_items | T | livestream_id, **product_id** (changed: a code names a product; the parser picks the variant from size/colour words), live_code `^[A-Z]{1,3}[0-9]{1,4}# Database Design

Version 1.0 · 2026-11-27 · PostgreSQL 16+ · Decisions: ADR-003 (money), ADR-004 (names), ADR-005 (operators), ADR-011 (data access)

## 1. Conventions
- **Keys and tenancy:**
  - PK `id uuid` (UUIDv7, generated in the app, or `gen_random_uuid()` for platform rows);
  - tenant-owned tables have `tenant_id uuid NOT NULL`, `UNIQUE (tenant_id, id)`, and **composite FKs** `(tenant_id, x_id) → x(tenant_id, id)`.
- **Money:** `numeric(19,0)` plus a `currency char(3) DEFAULT 'VND' CHECK (currency = 'VND')` column on the same table.
- **Timestamps:** `timestamptz`. Platform-origin times are kept separately (`platform_created_at`).
- **Common columns:** `created_at`, `updated_at` (trigger), `created_by`, `version int` (optimistic locking) on mutable aggregates.
- **Append-only tables** (marked **AO** below) get INSERT/SELECT grants only, plus the `forbid_mutation` trigger.
- **RLS classes** (enforced by the classification test):
  - **T** — tenant-isolated, the standard policy;
  - **G** — global or platform tables;
  - **TV** — tenant-isolated base table that also has an operator multi-tenant summary view.
- **Simulation:** tables that can receive external or simulated data carry `is_simulated boolean NOT NULL DEFAULT false` (ADR-010).

## 2. Table catalog
Status: ✅ exists (Phase 0) · 🔁 rename (ADR-004) · 🆕 to create (phase noted).

### 2.1 Tenancy, identity, access
| Table | RLS | Key columns / constraints | Status |
|---|---|---|---|
| tenants | G (self-row policy) | slug UNIQUE, status | ✅ |
| users | G (self + same-tenant read) | lower(email) UNIQUE, password_hash/totp_secret_enc not grantable | ✅ |
| tenant_members | T | UNIQUE(tenant_id,user_id), status | 🔁 memberships |
| roles / permissions / role_permissions | T / G / T | catalog-driven; `is_privileged` | ✅ |
| tenant_member_roles | T | composite FKs; `exclusive_group` set only by trigger, partial UNIQUE(tenant_id, membership_id, exclusive_group) (DB-12); a dedicated role is inserted only with granted_by = the acting user, a shop_owner, never the recipient, to an eligible recipient (0042) | 🔁 membership_roles, 0042 |
| dedicated_roles / dedicated_role_permissions | G (read-only for lsc_app) | the three dedicated carrier roles (exclusive group, eligible recipient roles, grantor role) and each dedicated permission with its only role; read by the 0042 triggers and mirrored in `identity/domain/dedicated-roles.ts` | ✅ 0042 |
| refresh_tokens | T | token_hash UNIQUE, family_id | ✅ |
| step_up_challenges | T | actor, step_up_policy_id (= the protected action), policy_version, permission, target_type/target_id, action, attempt_count 0–5, issued_at/expires_at (application clock), consumed_at (once), correlation_id, quota_refusal_audited_at; binding immutable (trigger); lsc_app updates only attempt_count, consumed_at, quota_refusal_audited_at (ADR-016 §3.4, O-22) | ✅ 0043 |
| step_up_failed_verifications | T **AO** | actor, challenge (composite FK), step_up_policy_id, occurred_at, reason_code WRONG_CODE / STEP_ALREADY_USED, correlation_id; failures only, append-only for the owner too (`forbid_mutation`), no purge (O-22, STP-09) | ✅ 0043 |
| platform_operators | G | user_id UNIQUE, status | 🆕 P5 |
| operator_roles / operator_role_permissions | G | — | 🆕 P5 |
| service_authorizations | T | scopes text[], valid_from/until, status, granted_by, revoked_by/at, terms_version; CHECK valid_until > valid_from; since 0045 grant_reason, revoke_reason, previous_authorization_id (re-grant), never re-activated after revocation, valid_until never extended by an update, every write serialised with the File B result import (DB-14) | 🆕 P5, 0045 |
| operator_assignments | T | (tenant_id, operator_id, service_authorization_id) FK; validity within the authorization (trigger) | 🆕 P5 |
| break_glass_grants | T | requested_by, approved_by, reason, expires_at ≤ 2 h | 🆕 P10 |
| idempotency_keys | T | UNIQUE(tenant_id, scope, key), request_hash, response_body jsonb (the whole answer in clear text; an erasure replaces an order's ship-to in it), expires_at (24 h; expired rows are deleted by the next new key of the shop, 50 at a time, by an erasure and by a retention run) | ✅ 0008 |
| audit_logs | T **AO** | hash chain (seq, prev_hash, hash), actor_kind; `data._trace {id, eventId}` on rows written by a request or a job (reserved key, covered by the hash; ADR-022 WO-2) | 🔁 audit_events |
| outbox_events | T | status, attempts, available_at; since 0058 trace_id (uuid, NULL = none; filled from the setting `app.trace_id`); since 0059 replay_count (int, 0 = never replayed; raised only by `outbox_replay`) | 🔁 outbox |

### 2.2 Integrations and livestreams
| Table | RLS | Key columns / constraints | Status |
|---|---|---|---|
| social_accounts | T | platform (FACEBOOK_PAGE, TIKTOK_SHOP, MANUAL), external_id, display_name, status active/disconnected, is_simulated (SIM-02 guard); **UNIQUE(platform, external_id) among active accounts across shops** (webhook routing) | ✅ 0016 |
| integration_credentials | T | owner_kind + owner_id, purpose, ciphertext (AES-256-GCM, `CREDENTIAL_ENCRYPTION_KEY`, AAD = tenant + id), key_id, expires_at, revoked_at; one live secret per owner+purpose. lsc_app has **column-level** SELECT without `ciphertext`; only `credential_reveal()` returns it and writes `credential_access_log` | ✅ 0016 |
| credential_access_log | T **AO** | credential_id, actor_user_id (null for webhooks), reason, accessed_at | ✅ 0016 |
| integration_readiness | G | provider, level (ADR-010), evidence, verified_at | 🆕 P5 |
| webhook_events | T | provider, provider_event_id UNIQUE per (tenant, provider), social_account_id, event_type, sent_at, payload_hash, payload, is_simulated, status, processed_at. **Changed (6.3):** only verified, routed events are stored, so tenant_id is NOT NULL; unknown accounts and bad signatures are logged and rate-limited, never stored (flood protection) | ✅ 0016 |
| livestreams | T | social_account_id, platform_live_id, title, status SCHEDULED/LIVE/ENDED, scheduled/started/ended_at, UNIQUE(tenant_id, social_account_id, platform_live_id); `orders.livestream_id` FK added | ✅ 0017 |
, UNIQUE(tenant_id, livestream_id, live_code) | ✅ 0017 |
| live_comments | T | livestream_id, platform, platform_comment_id, author_platform_id, author_name, raw_text, platform_created_at, received_at, ordering_source (PLATFORM \| ARRIVAL), order_key (generated), edit_seq, parse_status PENDING/NO_INTENT/NEEDS_REVIEW/ORDERED/DISMISSED, parse_result, customer_id, order_item_id, webhook_event_id, is_simulated (SIM-02 guard; the social account's flag since 11.G, older imported rows may hold `false` on a simulated account); UNIQUE(tenant_id, platform, platform_comment_id); once `redacted_at` is set, text, author name, author id and parse result are final (triggers `live_comments_redaction`, `live_comments_redacted_final`) | ✅ 0017, 0037, 0057 |
| live_comment_edits | T **AO** except one final redaction of both texts (trigger `live_comment_edits_redaction`; `lsc_app` may update only the texts and `redacted_at`) | comment_id, edit_seq, previous_text, new_text, edited_at, redacted_at | ✅ 0017, 0057 |
| review_queue_items | T | kind COMMENT_PARSE/COMMENT_EDITED, comment_id, reasons, status OPEN/RESOLVED/DISMISSED, resolution, resolved_by; one OPEN item per (comment, kind). **Moved forward from P9** (the parser needs it); AI review items join it in P9 | ✅ 0017 |

### 2.3 Catalog, customers, risk
| Table | RLS | Key columns / constraints | Status |
|---|---|---|---|
| products | T | name, status | ✅ 0012 |
| product_variants | T | product_id, sku, attributes jsonb (color/size), price numeric(19,0), weight_g, sellable_qty int ≥ 0, UNIQUE(tenant_id, sku) | ✅ 0012 |
| stock_reservations | T | variant_id, order_item_id, quantity ≥ 1, status RESERVED/RELEASED; at most one RESERVED per item. Reserving decrements `product_variants.sellable_qty` with a guarded UPDATE (never oversells); releasing adds it back | ✅ 0014 |
| customers | T | display_name, phone_enc, phone_hmac (tenant-bound HMAC, non-unique index: households share phones), note, status, version | ✅ 0013 |
| customer_identities | T | customer_id, platform, platform_user_id, UNIQUE(tenant_id, platform, platform_user_id); platform ∈ FACEBOOK_PAGE, TIKTOK, MANUAL; insert-only | ✅ 0013 |
| customer_addresses | T | recipient_name, phone_enc + phone_hmac, province_code (2 digits), district_code (nullable, legacy), ward_code (5 digits), line_enc, validation_status (reset to `unverified` when the location changes), is_default (at most one per customer), status, version | ✅ 0013 |
| customer_risk_events | T **AO** | customer_id, order_id, kind, source_type (SHIPMENT/MANUAL), source_ref (unique per kind), reason, occurred_at, recorded_by; weights come from the `risk` policy at read time; no label column | ✅ 9.4 |
| consent_records | T **AO** | customer_id, purpose ORDER_UPDATES/MARKETING, channel MESSENGER/ZALO/SMS/PHONE/EMAIL, action GRANTED/WITHDRAWN, notice_version, evidence_ref, recorded_by; latest per (customer, purpose, channel) = current state | ✅ 0016 |

### 2.4 Orders and money
| Table | RLS | Key columns / constraints | Status |
|---|---|---|---|
| orders | T | customer_id, livestream_id (FK added in 6.4), source MANUAL/COMMENT/REVIEW + source_ref UNIQUE per tenant (idempotent creation), status DRAFT/CONFIRMED/CANCELLED, ship_address_enc (frozen encrypted snapshot) + clear province/ward codes + phone HMAC, shipping_fee, order_discount, notes, exception_codes text[], cancel_reason/cancelled_at, version | ✅ 0014 |
| order_items | T | order_id, variant_id, sku + product_name snapshots, quantity 1..10000, unit_price numeric(19,0) (copied from the variant, never from the client), line_discount ≤ qty×price, source_comment_id UNIQUE per tenant (🔒 one comment → one item), status ACTIVE/WAITLISTED/REMOVED | ✅ 0014 |
| payment_transactions | T (facts immutable — trigger `payment_transactions_guard`; only status/reconciliation/verification/evidence change, along allowed transitions; no DELETE) | see FINANCIAL §3; UNIQUE(tenant_id, provider, provider_transaction_ref) WHERE ref IS NOT NULL; amount > 0; CHECK verified_by ≠ recorded_by; the guard also refuses a move to REJECTED by the recorder (acting user = `recorded_by`, ADR-016 D3; 0056, pinned `search_path`); refunds/reversals carry `original_transaction_id`, capped by trigger `payment_transactions_refund_cap` | ✅ 0015, 0056 |
| payment_transaction_events | T **AO** | transaction_id, from/to status, from/to reconciliation, actor, reason, evidence_ref (text until the files table exists) | ✅ 0015 |
| ~~refunds~~ | — | **Folded into `payment_transactions.original_transaction_id`** (6.6): a refund is itself a ledger row, so a separate link table added nothing; the cap Σ undo ≤ original is the refund-cap trigger | ✅ 0015 (changed) |
| order_payment_summaries | T | (tenant_id, order_id) PK, merchandise_total, net_verified_paid, outstanding_merchandise, final_cod, payment_status, blocks_submission, reason_codes, calc_version, input_hash, computed_at — rebuilt by `OrderService.refresh` in the same transaction as every order or ledger change | ✅ 0015 |
| reconciliation_runs | T | source (BANK_STATEMENT now; PROVIDER, CARRIER_REMITTANCE later), format, filename, file_sha256 UNIQUE per tenant, line/credit/proposed/duplicate counts, uploaded_by | ✅ 0018 (carrier remittance P8) |
| reconciliation_items | T | run_id, line_no, line_key UNIQUE per tenant (bank ref, or hash) = D-3, bank_ref, amount > 0, occurred_at, description, status UNMATCHED/PROPOSED/CONFIRMED/REJECTED/MISMATCH, match_rule ORDER_REF/AMOUNT_TIME, order_id, transaction_id (one live line per transaction), created_transaction, decided_by/at | ✅ 0018 |
| payee_accounts | T | bank_bin (6), account_number, account_name (upper-case ASCII), is_default (one per shop), status — printed in VietQR | ✅ 0018 |
| automation_policies | T | key (shipping_fee, payment_rules, reconciliation — more keys with later phases), version, value jsonb (strict Zod schema), status PROPOSED/ACTIVE/SUPERSEDED/REJECTED, reason, proposed_by/at, decided_by/at (shop owner), active_from; UNIQUE(tenant_id, key, version); one ACTIVE and one PROPOSED per key; value immutable (trigger) | ✅ 0019 |

### 2.5 Export, approval, shipping
| Table | RLS | Key columns / constraints | Status |
|---|---|---|---|
| consolidation_runs | T | livestream_id, run_no UNIQUE per livestream, trigger LIVESTREAM_ENDED (once per livestream) / MANUAL, status, stats, started_by/at, completed_at | ✅ 0020 |
| order_export_batches | T | livestream_id, run_id (one batch per consolidation run), current_version_id | ✅ 0022 |
| order_export_versions | T (facts immutable by trigger; status along ORDER_APPROVAL §3.1 only) | batch_id, version_no, status, content_hash, calc_version, order_count, order_ids uuid[], is_simulated (SIM-02 guard), generated_by; submission_channel NULL / API / FILE_B (R-13): born NULL, set once, never changed, refused on a version holding rows of the other source; NULL for every version while R-13 is off (DB-13) | ✅ 0022, 0044 |
| order_export_version_events | T **AO** | version_id, from/to status, reason, actor | ✅ 0022 |
| order_export_items | T **AO** (no UPDATE/DELETE grant) | version_id, position, order_id, order_version, order_ref, frozen money (merchandise, deposits, net paid, outstanding, final_cod numeric(19,0)), payment_status, blocks_submission, calc_version, address_result, exception_codes, reason_codes, row_enc (EXCEL §3 row sealed: PII field `export.row`), item_hash; UNIQUE(tenant_id, id, order_id), the target of the carrier result's composite FK | ✅ 0022, 0041 |
| export_files | T **AO** (no UPDATE/DELETE grant) | version_id, kind (SHOP_SUMMARY/CARRIER_IMPORT), carrier_code, template_id/version, storage_key, sha256, byte_size, row_count, excluded_count; one per (version, kind, carrier) | ✅ 0023 |
| stored_files | T **AO** (no UPDATE/DELETE grant) | storage_key `t/{tenant}/…` (PK with tenant), content bytea, sha256, byte_size; interim store behind `FileStore` until an object store exists | ✅ 0023 |
| carrier_templates | G (SELECT only) | (template_id, version) PK, carrier_code, definition jsonb (sheetName, codMax, columns), readiness, source; seeded GENERIC_CARRIER v1 (NOT_VERIFIED) | ✅ 0023 |
| carrier_templates | G (platform-published) + T overrides | carrier_code, schema_version, definition jsonb, published_at | 🆕 P7 |
| admin_unit_datasets / admin_provinces / admin_wards | G | versioned post-2025 dataset (34 provinces, 3,321 wards in vnpd-v5.2.0), source, licence, SHA-256, readiness NOT_VERIFIED/VERIFIED, one active; loaded by `npm run db:load-admin-units`; read-only for lsc_app | ✅ 0021 |
| carrier_area_mappings | G | carrier_code, dataset_version, ward_code → carrier ids, verified; empty until a carrier mapping is obtained (Phase 8) | ✅ 0021 |
| address_validation_logs | T **AO** | order_id, order_version, run_id, dataset_version, carrier_code, result VALID/NEEDS_REVIEW/INVALID, reasons | ✅ 0021 |
| order_approval_requests | T | batch_id, version_id UNIQUE, status OPEN→DECIDED/CLOSED (guarded), close_reason, created_at, closed_at | ✅ 0024 |
| approval_decisions | T **AO** | see APPROVAL §5, plus resulting_status and reason; one per version; insert trigger requires the batch's current version in PENDING_APPROVAL with the same hash | ✅ 0024 |
| approval_items | T **AO** | decision_id, version_id, export_item_id, order_id, outcome, reason; UNIQUE(decision_id, export_item_id); composite FKs keep the item inside the decision's version (V-7) | ✅ 0024 |
| approval_invalidations | T **AO** | decision_id UNIQUE (whole decision), cause, created_at | ✅ 0024 |
| (approval history) | — | since 0044 `approval_decisions`, `approval_items` and `approval_invalidations` refuse UPDATE, DELETE and TRUNCATE by trigger, for the owner too (O-44, O-45: the File B start reads the whole decision history of a batch) | ✅ 0044 |
| shipping_accounts | T | carrier_code GHN/GHTK, display_name UNIQUE per carrier, is_simulated (guarded), status, pickup_enc (PII `shipping.pickup`), pickup province/ward, default_service; real-carrier credentials go to the vault (owner `shipping_account`) in 8.7 | ✅ 0026 |
| carrier_sim_orders / carrier_sim_faults | T (simulated only) | the simulator's accepted orders (UNIQUE client code per account, waybill) and scripted faults (consumed once) | ✅ 0026 |
| carrier_batch_jobs | T | decision_id NOT NULL, carrier_code, status | 🆕 P8 |
| carrier_batch_results | T | approval_item_id, decision_id, version_id, export_item_id (UNIQUE: the idempotency key), order_id, shipping_account_id, carrier_code, client_order_code UNIQUE, status (REQUESTING / SUCCEEDED / FAILED_RETRYABLE / FAILED_FINAL / UNKNOWN_NEEDS_RECONCILIATION / MANUAL_RECONCILIATION / MANUAL_SUBMITTING since 0046), cod_sent, cod_accepted, waybill (UNIQUE per carrier), last_error_code, exception_code, attempts, lease_until, is_simulated; **partial UNIQUE(tenant_id, export_item_id) WHERE status = 'SUCCEEDED'** (DB-5); **partial UNIQUE(tenant_id, order_id) WHERE status <> 'FAILED_FINAL'** (DB-11, `carrier_batch_results_one_live_per_order`); composite FK (tenant_id, export_item_id, order_id) → order_export_items, so order_id is the export item's own; trigger DB-4/DB-6, facts immutable, SUCCEEDED/FAILED_FINAL final; source API / MANUAL_IMPORT (0030); since 0046 status MANUAL_SUBMITTING (File B placeholder: MANUAL_IMPORT only, born with uncertain_at, left only for SUCCEEDED), uncertain_at (never cleared) and absence_verified_at with the R-12 backstop `status <> 'FAILED_FINAL' OR uncertain_at IS NULL OR absence_verified_at IS NOT NULL`, and the starter backstop (DB-15) ; since 0047 `completed_import_id` (the import that completed a placeholder: same version, holding a MATCHED line for the row with its waybill; set once; a placeholder leaves MANUAL_SUBMITTING only with it until the resolution of 11.B.9) | ✅ 0027, 0030, 0041, 0046, 0047, 0048 (UPDATE of `uncertain_at` and `absence_verified_at` granted to lsc_app, written by SubmitApprovedItem since 11.B.8a; `duplicate_code_seen_at`, set once when the carrier answers DUPLICATE_CLIENT_ORDER_CODE, never cleared, so a later ABSENT is no evidence), 0049 (`last_sent_at`, `lookups_since_send`, `next_lookup_at`, `lookup_lease_until`: the lookup schedule of an UNKNOWN row, written with the application clock; due index on UNKNOWN rows) |
| cod_remittance_runs / cod_remittance_lines | T **AO** | carrier COD statements (file_sha256 UNIQUE, totals collected / fees / net with CHECK) and one line per row (expected, collected, fee, difference CHECKed = collected − expected, outcome); one settlement per shipment (partial unique) | ✅ 0031 |
| carrier_result_imports / carrier_result_import_rows | T **AO** | portal result files (format, filename, file_sha256 UNIQUE per version, stored file, counts) and one row per line with its outcome (MATCHED → result_id) | ✅ 0030 |
| carrier_reconciliation_requests | T | result_id, requested_by (NULL = opened by the system when a row enters MANUAL_RECONCILIATION), reason, status OPEN / RESOLVED, resolved_at, resolved_by, resolution_id; at most one OPEN per row; opened by the acting user for a MANUAL_RECONCILIATION or MANUAL_SUBMITTING row, or without a requester only in the transaction that moved the row to MANUAL_RECONCILIATION; resolved only by the acting user who wrote its resolution; `resolved_by <> requested_by`; facts immutable, no delete (11.B.9a, ADR-016 O-13) | ✅ 0050 |
| order_holds | T | order_id (unique per tenant), state OPEN / RESOLVED (CLEAR = no row), case_no, opened_at, resolved_at, resolved_by; guard trigger: created OPEN as case 1, OPEN→RESOLVED only with a RESOLVED event of the case by the resolver, RESOLVED→OPEN as the next case, never deleted; `lsc_app` may update only its state columns (12b, design HOLD_DESIGN_12A) | ✅ 0052 |
| order_hold_events | T **AO** | hold_id, case_no, kind OPENED / REOPENED / EVIDENCE_ADDED / RESOLVED, actor, reason, detail (evidence, in-flight rows), evidence file; a RESOLVED event needs actor, reason and a stored file (12b) | ✅ 0052 |
| carrier_result_exceptions | T | result_id, order_id, kind POST_SUBMISSION_FINANCIAL_CHANGE (O-07), detail, dedupe_key (one per row and cause: live COD, COD sent, COD accepted), status OPEN / RESOLVED with resolution, resolved_by, resolved_at (no closing route yet); `lsc_app` may only read and insert (0051); one composite FK to the carrier row (with the order id), no lock on the order | ✅ 0051 |
| carrier_result_resolutions | T **AO** | result_id (one per row), request_id, outcome FOUND (waybill, cod_accepted) / CONFIRMED_ABSENT (API rows only, W-2), reason, evidence file (stored_files, SHA-256), resolved_by = the acting user, step-up time step; append-only (11.B.9a, ADR-016 MR2) | ✅ 0050 |
| carrier_dispatches / carrier_dispatch_items | T | a round (INITIAL or RETRY_FAILED) per version with its items, try counter, outcome; one open round per version, one INITIAL per version | ✅ 0028 |
| late_waybill_adoptions | T **AO** | the keep of a late waybill (ADR-016 K-1): order (UNIQUE, K-4.7), hold and case, the RESOLVED event (UNIQUE), the FAILED_FINAL source row (UNIQUE) and its attempt identity (attempts, last_sent_at, uncertain_at, absence_verified_at), version, export item, account, carrier and waybill (UNIQUE per carrier), cod_sent snapshot and cod_accepted with its source, live COD, payment review flag and acknowledgement (CHECK: acknowledged unless the live COD equals the snapshot), evidence grade, file and hash, attested cancelled waybills, reason, resolver; insert guard re-checks K-1 … K-4 and the separation of duties; deferred checks: the hold RESOLVED by the resolver in the case and the shipment exist at commit | ✅ 0055 |
| shipments | T | result_id UNIQUE, version_id, export_item_id, order_id, shipping_account_id, carrier_code, waybill UNIQUE per carrier, status (11, guarded by `shipment_transition_allowed`), cod_amount, last_event_at, is_simulated; facts immutable. Since 0055: `origin` CARRIER_RESULT or LATE_WAYBILL_ADOPTION, `adoption_id` (UNIQUE), `result_id` nullable, exactly one origin (CHECK); origin and adoption immutable; an adoption-origin shipment carries the adoption's facts and starts CREATED (insert trigger; ordinary shipments not checked on insert, Q10) | ✅ 0029, 0055 |
| shipment_events | T **AO** | shipment_id, source (WEBHOOK/POLL/MANUAL), carrier_event_id (UNIQUE per shipment: dedupe), carrier_status_raw, normalized_status, occurred_at, outcome (APPLIED/NO_CHANGE/OUT_OF_ORDER/INVALID_TRANSITION/UNKNOWN_STATUS) | ✅ 0029 |
| shipment_exceptions | T | shipment_id, kind (INVALID_TRANSITION / UNKNOWN_CARRIER_STATUS / CARRIER_COD_MISMATCH / POST_SUBMISSION_FINANCIAL_CHANGE), detail, dedupe_key UNIQUE per shipment, OPEN→RESOLVED with resolution and resolver | ✅ 0029 |
| carrier_status_mappings | G | (profile, raw_status) → normalized; only the simulator profile `SIM` is seeded | ✅ 0029 |

### 2.6 Automation, messaging, notifications, billing, privacy
| Table | RLS | Key columns / constraints | Status |
|---|---|---|---|
| followup_policies / followup_tasks / followup_attempts | T (attempts **AO**) | trigger status, wait durations, level 1–3, stop reason; UNIQUE active task per shipment | 🆕 P9 |
| message_templates | T | key, version, locale, purpose, risk (marketing never LOW), body, variables, status (one ACTIVE per key); immutable per version | ✅ 9.3 |
| shipment_followups | T | shipment, status ACTIVE/HANDED_TO_STAFF/STOPPED, level 0–3, next_due_at, stop_reason, resolved_by; one open per shipment; stopped is final, level never decreases | ✅ 9.5 |
| followup_attempts | T **AO** | followup, level, kind MESSAGE/STAFF_TASK/HANDED_TO_STAFF, channel, message (no buyer data), is_simulated; refused by trigger once stopped or the shipment is final | ✅ 9.5 |
| messages | T | customer, order, template, purpose, contact_channel, delivery (CLIPBOARD/SIMULATED), body_enc (PII), ai_drafted, status DRAFT→SENT/REFUSED/CANCELLED, sent_by XOR sent_automatically, never automatic when AI-drafted; immutable, final once decided | ✅ 9.3 (outbound only; conversations later) |
| notifications | T | recipient_user_id, kind, title, body, link, entity_type/id, source_event_id; UNIQUE(tenant, source_event_id, recipient); guard: only read_at, once | ✅ 0025 |
| ai_requests | T **AO** | task, provider, model, prompt_version, input_sha256 (never the text), output_sha256, pii_masked, confidence, outcome, latency, tokens, subject, is_simulated (guarded) | ✅ 0032 |
| ai_review_items | T | request_id UNIQUE, task, subject, proposal (immutable), confidence, reason (LOW_CONFIDENCE / INVALID_OUTPUT), status OPEN→ACCEPTED/REJECTED once; an INVALID_OUTPUT can never be ACCEPTED (CHECK) | ✅ 0032 |
| subscription_plans | G | code, name, orders_per_month / staff_seats / channels (NULL = no limit), price_vnd (NULL until the founder sets it), status; seeded: UNLIMITED only | ✅ 9.7 |
| tenant_subscriptions / usage_records | T (usage **AO**) | plan, status (one ACTIVE per shop; new shops get UNLIMITED by trigger); metric ORDER_CREATED / MESSAGE_SENT / AI_REQUEST, quantity, source_ref (unique per metric), occurred_at — written only by database meters; seats and channels over the limit refused by trigger | ✅ 9.7 |
| data_retention_records | T **AO** | category LIVE_COMMENT_TEXT / WEBHOOK_PAYLOAD / MESSAGE_BODY / IDEMPOTENCY_KEY, cutoff, affected, policy_version (NULL for IDEMPOTENCY_KEY: no policy period), run_at | ✅ 0037, 0057 |
| dsr_requests | T | type (EXPORT/CORRECT/ERASE), subject, status, handled_by | 🆕 P10 |

## 3. Key invariants enforced in the database
| ID | Invariant | Mechanism |
|---|---|---|
| DB-1 | No cross-tenant references | composite FKs |
| DB-2 | One record per provider transaction | partial unique index |
| DB-3 | Ledger, audit, snapshots, decisions immutable | grants + trigger |
| DB-4 | Carrier result requires an APPROVED, non-invalidated approval item of the **current**, non-stale version | trigger on `carrier_batch_results` |
| DB-5 | At most one successful waybill per export item | partial unique index |
| DB-6 | `cod_sent = order_export_items.final_cod` | trigger |
| DB-7 | Comment uniqueness | unique index |
| DB-8 | No simulated rows in production | trigger reading `app.environment` |
| DB-9 | Refunds never exceed the counted original | trigger |
| DB-10 | Operator assignment valid only within an active authorization | trigger + guard re-check |
| DB-15 | A File B placeholder (MANUAL_SUBMITTING) and the FILE_B channel are written only by the acting user, recorded as created_by, who neither created the version nor decided on any version of its batch; placeholders only in a FILE_B version (ADR-016 O-41, O-43, O-45) | triggers on `carrier_batch_results` and `order_export_versions` with `file_b_starter_refusal()` (0046) |
| DB-16 | A carrier row leaves MANUAL_RECONCILIATION only with a resolution of that row (`resolution_id`), and a placeholder leaves MANUAL_SUBMITTING only with the import (0047) or a resolution; the resolver is the acting user and differs from the row's creator, every dispatch requester of its item and the request's requester (ADR-016 MR2, O-13, A-5) | triggers on `carrier_batch_results` and `carrier_result_resolutions` (0050) |
| DB-17 | No carrier row is inserted, and no row is restarted into REQUESTING, while the hold of its order is OPEN (triggers `carrier_batch_results_hold_insert_guard` and `_hold_restart_guard`); lookups, resolutions and the completion of an existing row are not blocked (12b, HD-3) | ✅ 0052 |
| DB-19 | K-2 (0055): the hold guard of 0052 also refuses a new carrier row, or a restart into REQUESTING, for an order with an adoption of a late waybill (message `K-2:`); an adopted waybill is never put on a carrier row (`carrier_batch_results_adopted_waybill_guard`); a KEEP_LATE_WAYBILL RESOLVED event commits only with its adoption (deferred). The 0041 index and DB-4/DB-6 are unchanged | ✅ 0055 |
| DB-18 | A role change made by the system (tenant provisioning, seed, migration) is audited through `system_role_change_audit()` (0054): `membership.roles_changed` with `actor_user_id` NULL and, in the hashed data, a `principal` (`system:provisioning`, `system:seed`, `system:migration`), a fixed `reasonCode` and a `source`; unknown principals, mismatched pairs and a missing source are refused. A migration from 0054 on that writes `tenant_member_roles` must call it (static test). Not back-filled before 0054 (ROL-36, Z-2) |
| DB-14 | No File B result import row while the shop has an effective `shipments.dispatch` authorization (active, not expired); every write of `service_authorizations` and every import are serialised on the shop's lock, so a grant and an import never both pass (ADR-016 O-40, O-42) | triggers on `service_authorizations` (exclusive) and `carrier_result_imports` (shared, re-check) (0045) |
| DB-13 | One submission channel per export version, set once and never changed; a version's carrier rows match its channel (API rows in an API version, MANUAL_IMPORT rows in a FILE_B version, either in a NULL-channel version) (ADR-016 §3.4, R-13) | triggers on `order_export_versions` and `carrier_batch_results` (0044) |
| DB-12 | A member holds at most one dedicated carrier role; the four dedicated permissions exist only in their own dedicated role, which holds nothing else and cannot be renamed or deleted; a dedicated role is granted only by a shop owner, never to oneself, only to an eligible member (ADR-016 A-1 to A-4, O-20) | partial unique index + triggers on `tenant_member_roles`, `role_permissions`, `roles` (0042) |
| DB-11 | At most one live carrier submission per order (a row is live unless FAILED_FINAL), across export items, versions, batches and both sources (ADR-016 D2.2) | partial unique index + composite FK on `carrier_batch_results` (0041); preflight R-14 inside the migration and as the read-only `npm run db:preflight-0041` |

## 4. Indexing strategy (initial)
- Every FK is indexed, prefixed with `tenant_id`.
- `live_comments (tenant_id, livestream_id, platform_created_at, platform_comment_id)` supports ordered replay.
- `orders (tenant_id, livestream_id, status)`.
- `payment_transactions (tenant_id, order_id)`, `(tenant_id, status) WHERE status <> 'VERIFIED'`.
- `shipments (tenant_id, status)`; `followup_tasks (status, due_at)` for schedulers.
- `customers (tenant_id, phone_hmac)`.

## 5. Migrations
- Plain SQL, forward-only, one transaction per file; `schema_migrations` records them.
- **Expand/contract** for zero-downtime changes; destructive steps need an explicit founder-approved migration.
- Every migration is covered by the RLS classification test, so a new table without tenant classification fails CI.
- **Next migration:** `0006_rename_to_directive_names.sql` (ADR-004), then `0007_operator_access.sql` (ADR-005), in Phase 5.

## 6. Backup
Managed PITR (point-in-time recovery) ≥ 14 days, daily snapshots for 35 days, and a quarterly restore drill (DEPLOYMENT_AND_OPERATIONS.md §5).
