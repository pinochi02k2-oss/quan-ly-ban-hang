# Task Record: idempotency keys tied to the resource in the path

Date: 2026-12-22. Branch: `fix/idempotency-path-params`, from `phase-12/11g-simulated-import` at `156cf00` (11.G was not in `main` yet). Requested by the coordinating session, which decided it as D-7 (b) of the 11.F part 1 plan: a pull request of its own, before that step. Nothing is deployed, and the R-13 switch stays off.

## The fault
The request hash of an `Idempotency-Key` covered the route pattern (`POST /orders/:id/payments`) and the body, not the id in the path. The same key and body for a second order got the stored answer of the first, with status 201 and `Idempotent-Replayed: true`. **The second payment was never recorded, and the caller saw a success.** Refunds, dispatches and every other idempotent route with an id had the same fault. A client that uses a new key for each action never met it.

## What changed
- `Idempotency.begin` hashes the route pattern, **all path parameters** (sorted by name) and the body. The interceptor passes `req.params`.
- The same key for another resource now gets `409 IDEMPOTENCY_CONFLICT`. The same resource still replays.
- Scope, key format, 24-hour lifetime, table and error codes are unchanged. No migration, no OpenAPI change.
- `vitest.nodb.config.ts` uses the same SWC plugin as the main configuration, because the new test loads controllers.

## The 16 idempotent routes
13 have one path parameter, `:id`. Three have none (`POST /orders`, `/reconciliation/statements`, `/cod-remittances`); for them the rule is as before. **None reads a query parameter,** so the query string is left out of the hash, and test IDEM-10 fails if such a route starts to read it, another header or the raw request. The approval route reads the caller's IP address and `User-Agent` for its audit record only.

## Compatibility
- A key stored before the change and retried after it gets `409 IDEMPOTENCY_CONFLICT` instead of the stored answer, on all 16 routes, for at most 24 hours. Accepted by the coordinating session, because nothing is deployed.
- An id written in another letter case counts as another path. The result is a conflict, never a wrong answer.

## Files changed
- Code: `apps/api/src/shared/application/idempotency.ts`, `apps/api/src/shared/interface/idempotency.interceptor.ts`.
- Tests: `apps/api/test/idempotency-params-unit.test.ts` (new, no database), `payments.test.ts`, `dispatch.test.ts`, `vitest.nodb.config.ts`. IDEM-01 to 07 are unchanged.
- Docs: `API_SPECIFICATION.md` §1, `SYSTEM_ARCHITECTURE.md`, `TEST_STRATEGY.md` (IDEM-08 to 10), `PROJECT_STATUS.md`, this record.

## Tests actually executed (in this worktree, no database)
- **Before the fix:** `idempotency-params-unit.test.ts` failed 4 of 6. The calls for a second resource got 201 or 202 with the first answer.
- **After it:** no-database suite 17 files, 237 tests passed.
- `tsc` (app and tests), `eslint` on the changed files, the architecture check, `openapi:check` (no difference, so `api-types.ts` stays) and the documentation tests: passed.

## Not run yet
The database tests: the three new IDEM-08 tests (two in `payments.test.ts`, one in `dispatch.test.ts`), `idempotency.test.ts` and the full API suite. The coordinating session runs them in the main checkout, the three new ones also against the code before the fix.

## Review
Sonnet, read-only, separate context: "Ready with fixes", nothing HIGH; it confirmed the fix and read the database tests against the code. Fixed: IDEM-10 now inspects every use of the decorator, custom parameter decorators and headers; wording in the docs. These fixes were not reviewed again.

## Follow-up, not changed
- `FileBPanel` (web) can keep a key when the batch gets a new current version. The API now answers with a conflict, and the screen asks for a reload, where it used to show the old version's success. `key={v.id}` on the panel would avoid it.
- As before this change, a replay is not tied to the user who made the first request, only to the shop.
