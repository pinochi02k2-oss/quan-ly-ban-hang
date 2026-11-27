# ADR-004 — Table names aligned with the Master Directive

**Status:** Accepted · 2026-11-27 · Directive §14

## Context
Phase 0 used `memberships`, `audit_events` and `outbox`, while the directive names `tenant_members`, `audit_logs` and `outbox_events`. No production data exists yet.

## Decision
Migration `0006_rename_to_directive_names.sql` (Phase 5) renames:
- `memberships` → `tenant_members`
- `membership_roles` → `tenant_member_roles`
- `audit_events` → `audit_logs`
- `outbox` → `outbox_events`

Functions, policies, triggers and indexes are renamed with them. All new tables use the directive's names (DATABASE_DESIGN.md).

## Consequences
The rename is a one-off migration, plus test and code updates. Doing it later, with production data, would be costlier.

## Verification
The full test suite passes after the migration. The RLS table-classification test covers the renamed tables automatically.
