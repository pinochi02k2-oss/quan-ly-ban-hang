# Task Record: an erasure and new data of the same customer

Date: 2026-12-23. Branch: `fix/erasure-race-2`, on top of `main` at `902a6a1` (PR #145). Plan: [STEP_ERASURE_RACE_PLAN.md](../phase-12/STEP_ERASURE_RACE_PLAN.md), decided by the coordinating session. Migration `0060_erased_customer_guard.sql`, disposable databases only. No new route. Nothing is deployed or switched on.

## The problem
A shop erases a customer's data when the customer asks for it. That went wrong when something was being stored for the same customer:

| At the same moment, or later | What happened |
|---|---|
| A comment of the customer was becoming an order | The erasure reported success, but the new order kept the name, the phone number and the address |
| Somebody was making an order for the customer | The order got the old address after the erasure had removed it |
| Somebody added an address, an order, a consent or a message to a customer who was already erased | It was stored, and it could never be erased, because a second erasure is refused |
| A key rotation was encrypting the shop's data again | The old phone number or address came back |
| A message had been drafted before the erasure | It could still be sent. The buyer would have got a text that says only "deleted" |

The first one was found while the lock proposal was written, and proven with a forced test. The others were found by reading and in two reviews of the plan. The new tests prove all of them on the old code.

## What changed
- **The erasure locks the customer first.** It waits for everything that is storing something for this customer, and then looks at what that has left. If that is an open order, the erasure is refused with `OPEN_ORDERS`, as for every open order. From then on, whatever wants to store something for this customer waits until the erasure is done.
- **It waits for nothing else.** Every other row it changes has to be free. If somebody is working on one of them, it answers `409 CUSTOMER_BUSY`; nothing is changed or recorded, and the caller asks again. So an erasure and another action no longer wait for each other in a circle.
- **Every flow that stores data of a customer holds the customer first,** and refuses one who is erased (`409 CUSTOMER_ERASED`). A comment gets a new customer, as before.
- **The database refuses it as well** (migration 0060: one function, six triggers). It covers new orders, addresses, platform accounts, messages and consents, and a change of an erased address.
- **The key rotation** writes a value only if it is still the one it has read.
- **A message that has lost its text** is not sent (`409 MESSAGE_REDACTED`). It can be cancelled.

## Different on purpose
1. An erasure can now answer 409. That happens only when somebody works on this customer's data at that very moment.
2. An erased customer gets no new consent either. The record can hold free text, and nobody is reached through this customer any more.
3. Payments, risk events and comments can still refer to an erased customer. A late refund and a return reported by the carrier must be recorded.

## Files changed
- **Migration:** `packages/db/migrations/0060_erased_customer_guard.sql` (new), `packages/db/src/cli/verify-migrations.ts`.
- **Code, under `apps/api/src/modules/`:** `privacy` (use case and repository of the erasure), `customers` (`hold-customer.ts` is new; use cases, port and repository), `live` (`comment-processor.ts`, the comment import), `orders` (`CreateOrder`), `risk`, `messaging`, `keys` (the key rotation). In the controllers only descriptions and listed answers changed.
- **Generated:** `docs/api/openapi.json`, `apps/web/src/lib/api-types.ts`.
- **Tests:** `apps/api/test/erasure-race.test.ts` (new), `test/support/locks.ts`, and the lists of migrations, triggers and functions in five other test files.
- **Docs:** the plan, `SECURITY_AND_PRIVACY.md` §5, `API_SPECIFICATION.md`, `DATABASE_DESIGN.md` (DB-20), `DEPLOYMENT_AND_OPERATIONS.md` (runbook 10), `TEST_STRATEGY.md` (DSR-12 to DSR-18). One repair on the way: since Phase 6.4 the first 50 lines of `DATABASE_DESIGN.md` stood in it twice, in the middle of a table row. The copy is gone.

## Tests actually executed (main checkout, disposable PostgreSQL 16.16)
- **On the old code** all 20 tests that existed then failed, each for the expected reason. The 21st came later. It fails when the comments that are still waiting are processed without holding their buyers.
- **Full API suite:** 1108 passed, 0 failed, 16 skipped (they need Redis; CI runs them). After it one test was made stricter, and its file passed again (21 of 21).
- **Other tests:** database package 286 passed, tests without a database 280, load tests 6 (1 skipped, it needs Docker; CI runs it), documentation 4. Lint, typecheck, architecture check and OpenAPI check passed.
- **Deliberate faults:** in 49 runs one part of the fix was taken out or weakened. 47 made at least one test fail. Two did not, and reading had shown why: when a single comment looks up its buyer, it also locks the customer and skips an erased one. By then the batch has locked the customer, or the comment itself is locked and the erasure answers `CUSTOMER_BUSY`. Both stay as a second safety net, because they need no query of their own.
- **Cost of the triggers:** about 0.02 ms for a new order and 0.01 ms for a new platform account (2,000 rows in one statement, median of five runs).

- **PR #147 was closed** and its branch `fix/erasure-race` left behind: the secret scan in CI stopped at a made-up webhook secret in the new test. The test now makes that value at run time. The branch was rebuilt without that commit, so the scan needed no exception. The code is the same.

## Review
Three independent read-only reviews (Sonnet, separate contexts).
- **Two of the plan.** The first said "Not ready": the first design had two new deadlocks. The second said "Ready with fixes": a running import and a running export version could still slip past the erasure. What they changed is in §7 and §8 of the plan.
- **One of the finished change:** "Ready with fixes", no HIGH finding and no new deadlock. Worked in: a test that could have passed without proving that a comment gets a new customer; a sentence in the privacy document that promised more than the database does; two limits that were described too narrowly (R-1 and R-2 of the plan).

## Limits
- **One rare deadlock is left** (R-2 of the plan): a platform account is linked to the customer while a batch with its comments is running, and the erasure comes in the same seconds. PostgreSQL ends one of the two, and nothing is half done. LO-1 of the lock proposal would close it.
- **An erasure can wait for a while** (R-1). It waits for every import that has a comment of this customer, and PostgreSQL lets another one that starts meanwhile go first.
- **The stored answer of `POST /orders`** is written just after its transaction. If the call repeats a closed order at the very moment of the erasure, the ship-to stays in that answer for up to 24 hours (R-3).
- **Free text** (order and payment notes) can still be typed for a closed order of an erased customer. Open for counsel, together with the notes that an erasure keeps.
- **`orders.version` is still not raised** by an erasure (ADR-016 R-03). That belongs to 11.D and 11.I.
- **No back-fill.** Data that an erased customer got before this change would stay. No deployed database has such rows.

## Follow-ups
1. LO-1 of the lock proposal (the founder decides). It closes the deadlock that is left.
2. Write the stored answer of `POST /orders` in the same transaction as the order. It closes R-3.
3. For counsel, together with 11.I: the free text that stays, and whether the platform's comment id may stay.
