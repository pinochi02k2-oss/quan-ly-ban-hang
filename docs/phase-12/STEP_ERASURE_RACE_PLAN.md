# Phase 12 — Fix: an erasure and new data of the same customer (step plan)

**Status: draft of the coordinating session, 2026-12-23.** A repair of the erasure built in 10.5 and `STEP_ERASURE_GAPS_PLAN.md`. It is not step 11.I: no partial erasure (O-05, O-16), no new period, no new route. Nothing is switched on, no deploy.

Code was read at `ffab0bb` (`main` with PRs #142 to #144). Paths are under `apps/api/src/modules/`.

**Done means**
1. An erasure sees everything that another transaction is storing for this customer at that moment, or that transaction sees the erasure. No order in between.
2. An erased customer gets no new personal data. The database refuses it, whatever code asks.
3. Tests force both, in both directions.

---

## 1. Today's behaviour

| # | Fault | Evidence |
|---|---|---|
| ER-1 | **An erasure misses an order that is being created.** An import has turned a comment of the customer into an order and has not committed. The erasure does not see the order, reports `COMPLETED`, and the order is then stored with name, phone number and address. The comment keeps its text | forced test, 2026-12-23 |
| ER-2 | The other way round: the flow has read the default address, the erasure commits, and the flow stores the old address in a new order. The foreign key does not stop it, because an erased customer still exists | `orders/application/order-service.ts:130–160` |
| ER-3 | **An erased customer can get new personal data:** an address, an identity, an order, a message, a consent, a risk note. It can never be erased, because a second erasure is refused (`ALREADY_ERASED`) | `customers/application/use-cases.ts:249, 281, 377`; `orders/application/use-cases.ts:66`; `messaging/application/messaging.ts:121`; `risk/application/risk.ts:106` |
| ER-4 | An erasure and a comment of the same buyer can deadlock: comment processing locks comments, then orders; the erasure changes orders, then comments | `privacy/infrastructure/pg-privacy.repository.ts:181–192`; known since #133 |

---

## 2. What will be built

### 2.1 The erasure locks first, checks second, changes third
`EraseCustomer` starts with one new repository call that only locks, in the order comment processing uses:
1. the customer's webhook events that are not redacted, by id, `FOR UPDATE`;
2. the customer's comments that are not redacted, by livestream, `order_key` and platform comment id, `FOR UPDATE`;
3. the customer row, `FOR UPDATE`.

Step 3 waits for every transaction that has stored a row for this customer, because a foreign key holds the customer `FOR KEY SHARE` until its transaction ends. Everything after it (the check for `ALREADY_ERASED`, the check for open orders, the list of addresses and orders) is read again after the wait, because every statement sees what is committed when it starts (READ COMMITTED).

For ER-1 this means: the erasure waits for the import, then sees the open order and is refused with `OPEN_ORDERS`, as for every open order.

### 2.2 Flows that store personal data hold the customer first
A new method of the customer repository reads `erased_at` with `FOR KEY SHARE`. That lock lets every other flow go on and only waits for an erasure. It comes before the first read of an address or a name.

| Flow | On an erased customer |
|---|---|
| `CreateOrder`, `AddCustomerAddress`, `LinkCustomerIdentity`, `RecordConsent`, `RecordUnreachable`, a message drafted by hand | 409 `CUSTOMER_ERASED`, nothing stored |
| Automatic message | not sent, reason `CUSTOMER_ERASED`; the job ends normally |
| Comment processing, review, AI review (`resolveCustomer`) | the customer counts as not found, so the comment gets a new customer. This is what happens today when a comment arrives after an erasure |

### 2.3 The database refuses it as well
A migration adds one trigger function, `customer_not_erased()`, `BEFORE INSERT` on `orders`, `customer_addresses`, `customer_identities`, `messages` and `consent_records`. It reads `erased_at` with `FOR KEY SHARE` and raises an integrity error for an erased customer.
- **Not on `payment_transactions`:** a late refund must be recorded. **Not on `customer_risk_events`:** a carrier can report a return after the erasure; that row holds the carrier's status, no personal data. **Not on `live_comments`:** a comment gets its customer only after its order is stored.
- No table, column, policy or privilege changes. No back-fill: no deployed database has such rows.
- **Number:** 0060, unless 11.H.3 is merged first.

---

## 3. Decisions

| # | Question | Options | Recommendation |
|---|---|---|---|
| D-1 | Where is the rule kept? | (a) in the use cases only; (b) also in the database | **(b).** The use cases give a clear answer, the database covers flows that are written later |
| D-2 | Order of the erasure's locks | (a) customer first; (b) events, comments, then customer | **(b).** It is the order comment processing uses, so ER-4 closes too. It also fits LO-3 of the lock proposal |
| D-3 | A comment whose customer was erased a moment ago | (a) refuse the batch; (b) a new customer | **(b).** Same result as for a comment that arrives later |
| D-4 | A consent for an erased customer | (a) allow; (b) refuse | **(b).** The record holds free text (`evidence_ref`), and nobody can be reached through this customer any more |
| D-5 | An order that already exists and belongs to an erased customer | (a) also guard updates; (b) leave | **(b).** Its address can only come from an active address of this customer, and there is none any more |

---

## 4. Tests first

| ID | Expectation | How it is forced |
|---|---|---|
| DSR-12 | ER-1: the erasure waits for the import, is then refused with `OPEN_ORDERS`, and nothing is changed | the import holds the customer and waits for a product row held by the test |
| DSR-13 | ER-2: the erasure is ahead. `POST /orders` with the default address waits, then gets 409 `CUSTOMER_ERASED`. The import waits, then its comment gets a new customer; the old name, phone number and address appear nowhere | the erasure waits for a row held by the test, after it has locked the customer |
| DSR-14 | Each flow of 2.2 on an erased customer: the answer of the table, no row stored | plain calls |
| DSR-15 | Each table of 2.3: an insert for an erased customer is refused by the database, one for another customer is not | as superuser |
| DSR-16 | ER-4: an edited comment of the buyer against the erasure, forced: both finish | the batch holds the comment, the erasure waits |

Existing tests that must stay green: `erasure`, `privacy`, `comments`, `customers`, `messaging`, `risk`, the RLS and privilege tests, the migration tests, the full suite. Each part of the fix taken out must make a test fail.

---

## 5. Risks and limits

| # | Risk | Answer |
|---|---|---|
| R-1 | An erasure waits as long as a running import of this customer's comments (seconds) | accepted; an erasure is rare |
| R-2 | A payment or a refund for a closed order, stored at the very moment of the erasure, can still deadlock with it (order, then customer). One side gets an error and nothing is half done | recorded; repeat the action |
| R-3 | Resolving a review item against an erasure can still deadlock (item, then comment) | LO-3 rule 1 of the lock proposal |
| R-4 | The trigger costs one more look-up for each new order, address, identity, message and consent | measured with the load tests |
| R-5 | A partial erasure (11.I) may keep an open order. Its messages would then be refused by the trigger | 11.I decides; noted there |

`orders.version` is still not raised by an erasure (R-03 of ADR-016); that belongs to 11.D and 11.I.

**Rollback:** drop the five triggers and the function, revert the code. No data changes.

**Docs in the same change:** `SECURITY_AND_PRIVACY.md` §5, `TEST_STRATEGY.md` (DSR-12 to DSR-16), `API_SPECIFICATION.md` (409 `CUSTOMER_ERASED`), a Task Record.
