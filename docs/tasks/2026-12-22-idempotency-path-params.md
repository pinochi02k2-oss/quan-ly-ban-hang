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

## Database tests (main checkout)
Run and reported by the coordinating session on 2026-12-22 at `8ae6628`, on disposable PostgreSQL 16.16:
- **The fault, shown on PostgreSQL:** with the path parameters left out of the hash (a temporary one-line edit of the interceptor, reverted), the three IDEM-08 tests failed. The second payment and the second refund got 201 and the second dispatch 202, all replayed, instead of 409.
- **With the fix:** `payments.test.ts`, `dispatch.test.ts`, `idempotency.test.ts` and `idempotency-params-unit.test.ts`: 4 files, 37/37 passed.
- **Full API suite:** 98 files passed, 1 skipped; 968 tests passed, 6 skipped, 0 failed.

After that run, `origin/main` (`0a17d50`, with 11.G) was merged into this branch. It changed no file here. Only documentation changed after `8ae6628`.

## Review
Sonnet, read-only, separate context: "Ready with fixes", nothing HIGH; it confirmed the fix and read the database tests against the code. Fixed: IDEM-10 now inspects every use of the decorator, custom parameter decorators and headers; wording in the docs. These fixes were not reviewed again.

## Follow-up, not changed
- `FileBPanel` (web) can keep a key when the batch gets a new current version. The API now answers with a conflict, and the screen asks for a reload, where it used to show the old version's success. `key={v.id}` on the panel would avoid it.
- As before this change, a replay is not tied to the user who made the first request, only to the shop.
