# ADR-011 — Data access: SQL migrations + Drizzle query builder behind repositories

**Status:** Accepted · 2026-11-27

## Decision
- **Migrations:** they stay **plain SQL** files (`packages/db/migrations`). RLS policies, triggers, grants and functions are first-class SQL, and ORM-generated migrations handle them poorly.
- **Queries:** written with **Drizzle ORM 0.45.x** (current stable). The 1.0 release candidate will be evaluated once it ships as stable. Drizzle schema definitions live in `packages/db/schema` and are checked against the live database by a test (introspection diff), so schema and migrations cannot drift.
- **Repositories:** Drizzle is used **only** inside repository implementations. Every repository takes the transaction `Tx` from `Db.withTenant()`, so the RLS context is always set.
- **Escape hatch:** raw SQL is allowed for complex reporting queries, with typed result parsing.

## Alternatives
- **Prisma:** its connection and transaction model makes per-transaction `SET LOCAL` RLS awkward.
- **Raw `pg` only:** untyped rows (the current Phase 0 debt).

## Verification
- Schema-drift test.
- The existing ESLint rule extends to forbid `drizzle-orm` imports outside `infrastructure/`.
