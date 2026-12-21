# Task Record — reconciliation work lists: open holds and carrier results awaiting reconciliation

## Authority
- `HANDOFF.md` "Still to plan": "a list of open holds and of results awaiting reconciliation (no list route exists)".
- Standing delegation of 2026-12-12 (plan, implement, commit and push per step; merge stays with the founder), and the founder's request of 2026-12-20 to split the work across agents that cross-review each other. Branch `claude/jolly-bouman-293252`.

## What changed
- **API, two read-only tenant collections** (`apps/api/src/modules/shipping`):
  - `GET /order-holds?state=OPEN|RESOLVED` → `ListOrderHolds`, permission `shipments.reconciliation.read_evidence` (the permission of `GET /orders/:id/hold`).
  - `GET /carrier-results/awaiting-reconciliation?status=&carrierCode=&hasOpenRequest=&awaitingIndependentResolver=` → `ListAwaitingCarrierResults`, permission `shipments.dispatch` (the permission of `GET /carrier-results/:id/resolution-status`).
  - Both: `@TenantCollection` + `@RequirePermission` on the route and the same check in the use case; zod at the boundary (`.strict()`, unknown parameter 400); oldest first; keyset pagination with an opaque cursor (`shared/interface/keyset-cursor.ts`, `shared/application/keyset.ts`, `shared/infrastructure/db/keyset.ts`). The cursor keeps the timestamp as PostgreSQL wrote it, with microseconds, so a page boundary between rows of the same millisecond loses nothing.
  - No new permission (so no ADR), no migration.
  - `awaitingIndependentResolver` in the list uses the same SQL expression as the single-row view: `PgResolutionRepository` now builds that rule from one function (`eligibleResolverExists`) for both; the text of the single-row query is unchanged apart from the parameters being passed into it.
  - The responses carry no customer data, money, waybill, reason of a hold, event detail or evidence. The carrier list carries the open request's reason, as the single-row view does.
- **Web** (`apps/web`): `/app/order-holds` and `/app/carrier-reconciliation` (server components reading through `lib/session.ts` `api()`, the BFF pattern: the token stays in the httpOnly cookie), with filters and "next page" / "first page" links; navigation entries guarded by the same two permissions; links from the order page (W1/W3 hold panel) and the batch page (W4 manual rows) to the lists. `lib/reconciliation-lists.ts` only passes on filters and cursors the API accepts.
- **Contract:** `docs/api/openapi.json` and `apps/web/src/lib/api-types.ts` regenerated.
- **Docs:** `API_SPECIFICATION.md` (the two routes), `TEST_STRATEGY.md` (RQL-01 … RQL-07, RQL-W1..W3, NAV-05).

## Tests
- API: `apps/api/test/reconciliation-lists.test.ts`, 7 tests (RQL-01 … RQL-07): pagination and the microsecond tie, the RESOLVED filter and reopening, tenant isolation both ways, permissions (403 / 401), the four carrier filters and the flag equal to the single-row view, validation 400, no personal data and no write. The generic cross-tenant probe also covers both routes as tenant collections.
- Web: `reconciliation-lists.test.ts` (3) and NAV-05 in `navigation.test.ts`.

## Local results
- `npm run ci` on Windows, 2026-12-20: **exit 1**. Lint, arch (280 modules, no violation), typecheck, `openapi:check` ("up to date"), the db package tests (283 passed) and the web tests (10 files, 34 tests) passed. The API test step stopped in its global setup with `DisposableRefused: MANIFEST_UNREADABLE`: this worktree has no disposable PostgreSQL binaries (they are kept outside git in the main checkout, and the ADR-021 hook refuses that folder; nothing was copied or linked).
- So **the DB-backed API tests, including `reconciliation-lists.test.ts`, run on GitHub CI only** (Linux, Docker provider), as the coordinating session decided. They were not executed locally.

## Reviews
- Separate-context read-only review (Sonnet): no blocking bug. It confirmed that the `eligibleResolverExists` refactor leaves the single-row query's behaviour unchanged, and checked parameter numbering, the keyset comparison, alias scoping, RLS and PII. Fixed: a cursor whose date has the right shape but does not exist (30 February, 25:61) reached PostgreSQL and would have been a 500; it is now 400, and RQL-06 covers it on both lists. Noted, not changed: the millisecond-resolution sort check in RQL-01 (the tie itself is decided in SQL); the per-row eligibility cost (see Limits).
- Cross-review with the sibling session (ONE-06 staging drill kit, PR #115): see the PR body.

## Limits
- No index serves the two orderings (`order_holds (tenant_id, state, opened_at, id)`, `carrier_batch_results (tenant_id, status, created_at, id)`): each page scans the tenant's holds or awaiting rows. Fine at today's volumes; an index would need a migration and a founder decision.
- The carrier list computes `awaitingIndependentResolver` for every awaiting row of the tenant before the page is cut (the filter on it must be in SQL). Same scale caveat.
- The batch page shows the current version only; a row of an older version links to its batch, where it may not be listed.
- No browser end-to-end test (Playwright runs on CI only).
- The list writes no `AWAITING_INDEPENDENT_RESOLVER` log line; the single-row view still does.
