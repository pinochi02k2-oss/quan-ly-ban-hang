# Task Record: an Idempotency-Key is free again only when the operation was not carried out

Date: 2026-12-24. Branch: `fix/idempotency-key-release`, on top of PR #152. No migration, no route change, no OpenAPI difference. Nothing is deployed, and the R-13 switch stays off.

## The problem
A request with an Idempotency-Key runs in three steps: take the key, do the operation, keep the answer under the key. If a step failed, the key was freed, so that the client could try again. That is wrong in two cases, both caused by a database connection that is lost at that moment:

1. **The answer cannot be kept.** The operation was stored, but the caller got an error 500 and the key was freed.
2. **The reply to the COMMIT is lost.** The server may have stored the operation. The API only sees an error, and freed the key.

In both cases a repeat with the same key ran the operation a second time. The tests show it for a payment: two payment records for one. The first case was found while the erasure work was reviewed; the second came up while this fix was written.

A third, smaller one: if the key could not be freed after a refused request, the caller got an error about the key instead of the reason of the refusal.

## What changed
- `shared/interface/idempotency.interceptor.ts`
  - The key is freed only when the operation failed and its outcome is known.
  - If the answer cannot be kept, the caller still gets it (the operation is stored), and the key stays taken.
  - A failure to change the key is logged (`Idempotency`, with the request id) and never replaces the outcome of the operation.
- `shared/infrastructure/db/db.ts`: if the connection dies during COMMIT, the error is marked as "outcome unknown". A COMMIT that the server refuses is not marked, because the server has then rolled back.
- `shared/application/transaction.ts`: the mark itself (`markOutcomeUnknown`, `isOutcomeUnknown`). The error object stays as it is, so logs and error handling elsewhere do not change.

**What a client sees:** a repeat gets 409 `IDEMPOTENCY_IN_PROGRESS` until the key expires (24 hours). It should read the resource first, and send the request again with a new key only if nothing is there. `API_SPECIFICATION.md` §1 says so. The web already answers this code with "wait a few seconds, then reload the page" on two screens; the others show their general error.

All 17 idempotent routes were checked for this: each does its work in one transaction, so there is no route on which a first part could be stored and the rest fail. What some refused requests store besides (a wrong step-up code, the audit entry of a refusal) is not the work itself, and a repeat stores it again, as before.

## Files changed
- Code: the three files above.
- Tests: `apps/api/test/idempotency-params-unit.test.ts` (IDEM-12, 6 tests without a database), `apps/api/test/payments.test.ts` (IDEM-12, 2 tests).
- Docs: `API_SPECIFICATION.md`, `DEPLOYMENT_AND_OPERATIONS.md` §7, `TEST_STRATEGY.md`, `PROJECT_STATUS.md`, `HANDOFF.md`, this record.

## Tests actually executed (main checkout, disposable PostgreSQL 16.16)
- **Against the old code:** both payment tests failed, each with two payment records instead of one.
- **With the fix:** `idempotency-params-unit.test.ts` 12 of 12, `payments.test.ts` and `idempotency.test.ts` 29 of 29.
- **Deliberate faults:** seven, one at a time, each found by the test that is meant to find it: the key is always freed; it is freed when the answer is lost; a lost answer is reported as an error; an error about the key replaces the refusal; every failed COMMIT counts as unknown; every lost connection counts as unknown; nothing is ever marked. Two of them were also run against PostgreSQL. The code was restored and compared byte for byte.
- **Full API suite:** 580 + 547 = 1,127 passed, 16 skipped (they need Redis), 0 failed.
- `npm run lint`, `typecheck`, `arch`, `openapi:check` and the documentation tests: passed.

## Review
One review by a second agent (Sonnet, read-only): "Ready", no path left on which a stored operation runs twice. It read node-postgres for the three ways in which a COMMIT can fail and agreed with the rule. Its two low findings were about wording and are worked in: the key also stays taken when the database cannot be reached to free it, and "not carried out" is more exact than "nothing was stored".

## Limits
- If the connection dies during COMMIT and the server had stored nothing, the key is taken as well. The client then needs a new key. That is on purpose: nobody can tell the two cases apart.
- The same if the database cannot be reached to free the key after a failed request, or if taking the key loses its reply.
- The rule relies on the connection being gone when a COMMIT gets no reply. A `query_timeout` in the connection string would break that: a COMMIT could then fail on the client's side only. None is set in the code.
- The stored answer still goes into its own transaction after the operation. Writing it in the operation's transaction would close the gap completely (R-3 of the erasure plan, low priority).

## Follow-up
- PostgreSQL answers the COMMIT of a transaction in which a statement failed with a quiet ROLLBACK. If code ever caught such an error inside a transaction and went on, the API would report success although nothing was stored. No such place was found by reading. `Db` could refuse it in one line.
