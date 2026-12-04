# ADR-005 — Central Operations Mode: shop authorizations + operator assignments

**Status:** Accepted · 2026-11-27 · Directive §4B

## Context
Our company must operate shops that have **explicitly authorized** us. A central operator must not automatically gain access to every shop, every sensitive action must be logged, and cross-tenant leakage is a critical failure.

## Decision
1. **Platform operator organization:** a single platform-level organization whose users are *operators*. Operators have **no tenant membership by default**.
2. **`service_authorizations`** (tenant-owned, RLS):
   - records the shop's consent;
   - fields: `scopes text[]` (from a fixed catalog, e.g. `orders.manage`, `payments.review`, `messaging.send`, `batches.approve`, `shipping.submit`, `analytics.read`), `valid_from`, `valid_until`, `status` (ACTIVE/REVOKED/EXPIRED), `granted_by` (must hold the shop-owner role), `revoked_by/at`, `terms_version`;
   - granting and revoking are audited in the tenant's audit log.
3. **`operator_assignments`:** `(operator_user_id, tenant_id, operator_role, service_authorization_id, valid_from, valid_until)`.
   - **Effective permission** = permissions(operator_role) ∩ authorization.scopes.
   - It is evaluated on every request, so revocation or expiry takes effect immediately.
4. **Writes** always run in a single-tenant RLS context `(tenant_id, actor)`, exactly as for shop staff. Audit records carry `actor_kind = 'operator'`.
5. **Central dashboard reads:**
   - a whitelisted set of read-only summary views honors a multi-tenant context `app.tenant_ids` (a uuid array);
   - the server computes it as the tenants with an active authorization **and** assignment for that operator, filtered to scopes that include `analytics.read` or the view's required scope;
   - base tables never honor `app.tenant_ids`;
   - every dashboard query writes an `ops.dashboard_read` audit record to each tenant whose data was included.
6. **System administrators** manage platform configuration only. They get no data access through this path. Support uses break-glass (time-boxed, owner-approved, audited) as a separate mechanism.

## Alternatives
- Operators as ordinary tenant members: hides consent and scope, and is hard to revoke centrally. Rejected.
- Per-shop queries only for the dashboard: safest, but N queries per page. Kept as the fallback if the multi-tenant view tests ever fail.

## Consequences
New tables: `platform_operators`, `service_authorizations`, `operator_assignments`, `operator_roles`, plus the `ops_*` summary views.

## Verification
The operator cross-tenant suite (OPS-01..08 in TEST_STRATEGY.md) proves each of these is refused: unassigned shop, revoked authorization, expired authorization, out-of-scope action, a dashboard aggregate including an unauthorized shop, direct base-table access with `app.tenant_ids`.

## Refinement — 2026-11-27 (implemented in Phase 5.10; migration 0010)
Two implementation details differ from the original text. The intent (explicit shop consent, scope ∩ role, per-request evaluation, audit in the shop) is unchanged.

1. **Operators are members of a single platform tenant** (`tenants.kind = 'platform'`), not a separate organization concept.
   - They log in like any user, reusing sessions, 2FA and audit.
   - Platform operators are always forced into 2FA (`auth_find_membership`).
   - To act in a shop they send `X-Tenant-Id`. The guard then calls `auth_operator_access(user, home, target)`, which requires: home tenant = platform, active operator, active assignment in validity, active authorization in validity, and target `kind = 'shop'`.
2. **No `app.tenant_ids` multi-tenant context.**
   - `ops_operator_shops()` and `ops_shop_summaries()` are SECURITY DEFINER functions that derive the allowed shops **from the caller (`app.user_id`) alone**, so a bug that passes a wrong tenant list cannot widen access.
   - Base tables keep single-tenant policies only.
   - OPS-06 asserts that setting `app.tenant_ids` has no effect.

**Additional decisions:**
- **Delegable scopes:** a fixed `delegable_scopes` catalog. Owner-level powers (members, roles, settings, integrations, carrier credentials, authorizations) are never delegable.
- **Operator roles:** `ops_shop_manager`, `ops_cs_agent`, `ops_order_staff`, `ops_finance_reviewer`, `ops_auditor`.
- **Assignments:** only operations admins (`platform_operators.is_operations_admin`) can create them.
- **Audit:** every operator request writes an `ops.request` audit record in the shop.

**Verification:** OPS-01..10, passed in CI run #4 (2026-11-27).
