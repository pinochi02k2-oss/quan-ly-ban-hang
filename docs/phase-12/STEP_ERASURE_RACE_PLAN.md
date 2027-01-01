# Phase 12 — Fix: an erasure and new data of the same customer (step plan)

**Status: decided by the coordinating session, 2026-12-23,** after two independent reviews (the first said "Not ready", the second "Ready with fixes"; what they changed is in §7 and §8). A repair of the erasure built in 10.5 and `STEP_ERASURE_GAPS_PLAN.md`. It is not step 11.I: no partial erasure (O-05, O-16), no new period, no new route. Nothing is switched on, no deploy.

Code was read at `902a6a1` (`main` with PRs #142 to #145). Paths are under `apps/api/src/modules/`.

**Done means**
1. An erasure sees everything that another transaction is storing for this customer at that moment, or that transaction sees the erasure. There is nothing in between.
2. An erased customer gets no new personal data. The use cases refuse it, and so does the database for the rows and columns named in 2.3. The exceptions are in §5.
3. An erasure never waits in a circle with another action (one known exception in §5).
4. Tests force both directions.

---

## 1. Today's behaviour

| # | Fault | Evidence |
|---|---|---|
| ER-1 | **An erasure misses an order that is being created.** An import has turned a comment of the customer into an order and has not committed. The erasure does not see the order, reports `COMPLETED`, and the order is then stored with name, phone number and address. The comment keeps its text | forced test, 2026-12-23 |
| ER-2 | The other way round: the flow has read the default address, the erasure commits, and the flow stores the old address in a new order. The foreign key does not stop it, because an erased customer still exists | `orders/application/order-service.ts:130–175` |
| ER-3 | **An erased customer can get new personal data:** an address (also by changing the erased one, `PATCH /addresses/:id`), an identity, an order, a message, a consent, a risk note. It can never be erased, because a second erasure is refused (`ALREADY_ERASED`) | `customers/application/use-cases.ts:249, 279, 318, 386`; `orders/application/use-cases.ts:66`; `messaging/application/messaging.ts:121`; `risk/application/risk.ts:108` |
| ER-4 | An erasure and a comment of the same buyer can deadlock: comment processing locks comments, then orders; the erasure changes orders, then comments | `privacy/infrastructure/pg-privacy.repository.ts:181–192`; known since #133 |
| ER-5 | **The re-encryption after a key rotation can bring erased data back.** It reads up to 500 values, seals them again and writes them by id, without checking that the value is still the one it read. An erasure or an edit that commits in between is overwritten with the old phone number or address. (For the phone number of the customer itself, a trigger of 10.5 refuses that. There the whole run fails instead) | `keys/application/reencrypt.ts:42–43`; `keys/infrastructure/pg-sealed-columns.repository.ts:39`; found by reading |
| ER-6 | A message drafted before the erasure can still be sent after it. The buyer then gets the marker text. The same holds for a draft older than the retention period | `messaging/application/messaging.ts:195`; found by the review |

---

## 2. What will be built

### 2.1 The erasure: the customer first, then nothing it has to wait for
1. **Lock the customer row `FOR UPDATE`.** This is the only row it may have to wait for longer, and it holds nothing yet. It waits for every transaction that has stored a row for this customer, because a foreign key holds the customer `FOR KEY SHARE` until its transaction ends. Once the erasure has this lock, nobody can add such a row.
2. **Check:** already erased, open orders. Both are read after the wait, so they include what was just committed (READ COMMITTED). A refusal ends here.
3. **Lock everything it will change, without waiting** (`NOWAIT`): addresses, orders, webhook events, comments, review items, messages. If another transaction holds one of them, the erasure stops with `409 CUSTOMER_BUSY`. Nothing is changed or recorded, and the caller tries again.
   - **Orders `FOR UPDATE`,** all of the customer's. A new export version holds an order only `FOR KEY SHARE` while it copies the ship-to, and no weaker lock would notice it.
   - **The others `FOR NO KEY UPDATE`.** A flow that has already written an audit entry can still refer to an address through a foreign key. With a stronger lock the two could wait for each other.
4. **Change exactly the comments and events it has locked,** and the customer's other rows. A comment that arrives later is a comment after the erasure (DSR-07).
5. **Expired idempotency keys** that somebody else holds are left alone (`SKIP LOCKED`). Two erasures delete the same expired keys, and each has changed its own stored answers by then. (A stored answer can make an erasure wait a moment: for the short transaction that writes it. That one waits for nothing.)

For ER-1 this means: the erasure waits for the import, then sees the open order and is refused with `OPEN_ORDERS`, as for every open order.

### 2.2 Flows that store personal data hold the customer first
A new method of the customer repository reads `erased_at` with `FOR KEY SHARE`. That lock lets every other flow go on and only waits for an erasure. It comes before the first read of an address or a name (a change of an address has to read it first, to know its customer; the check of its version covers that), and **before the first audit entry**: the shop's audit lock is held until the commit, and the erasure needs it at its end.

| Flow | On an erased customer |
|---|---|
| `CreateOrder`, `AddCustomerAddress`, `UpdateCustomerAddress`, `UpdateCustomer`, `LinkCustomerIdentity`, `RecordConsent`, `RecordUnreachable`, a message drafted by hand | 409 `CUSTOMER_ERASED`, nothing stored |
| Automatic message | not sent, `NOT_ALLOWED` with reason `CUSTOMER_ERASED` |
| Comment import | the known buyers of the incoming comments are held in one statement **before the first comment is stored**. An erasure cannot see comments that are not committed yet, so it has to wait for them |
| Webhook, consolidation, comments that were stored earlier | the known buyers of all waiting comments are held in one statement, before any order is written |
| Comment line, review, AI review (`resolveCustomer`) | the customer counts as not found, so the comment gets a new customer. This is what happens today when a comment arrives after an erasure |

### 2.3 The database refuses it as well
A migration adds one trigger function, `customer_not_erased()`. It reads `erased_at` with `FOR KEY SHARE` and raises an integrity error for an erased customer.
- `BEFORE INSERT` on `orders`, `customer_addresses`, `customer_identities`, `messages` and `consent_records`.
- `BEFORE UPDATE OF recipient_name, phone_hmac, province_code, district_code, ward_code, status, is_default` on `customer_addresses`. The erasure's own change passes, because it marks the customer last. The re-encryption passes too: it writes only the two sealed columns.
- So one thing passes: a statement that writes nothing but the two sealed columns of an erased address. No code does that except the re-encryption.
- **Not on `payment_transactions`:** a late refund must be recorded. **Not on `customer_risk_events`:** a carrier can report a return after the erasure; that row holds the carrier's status, no personal data. **Not on `live_comments`:** a comment gets its customer only after its order is stored.
- No table, column, policy or privilege changes. No back-fill: no deployed database has such rows.
- **Number:** 0060. 11.H.3 takes 0061 (`0069` since 2026-12-31).

### 2.4 Two smaller repairs
- **ER-5:** the re-encryption writes a value only if the stored one is still the one it read. Another value is left as it is. If it still has an old key, the next run of the command finds it.
- **ER-6:** a message whose text was erased or expired is not sent: 409 `MESSAGE_REDACTED`.

---

## 3. Decisions

| # | Question | Options | Decision |
|---|---|---|---|
| D-1 | Where is the rule kept? | (a) in the use cases only; (b) also in the database | **(b).** The use cases give a clear answer, the database covers flows that are written later |
| D-2 | How does the erasure lock? | (a) customer first, the rest without waiting; (b) events, comments, orders, then the customer, always waiting | **(a).** With (b) every other flow must keep the same order, and rows that appear during the wait still allow a deadlock. With (a) the erasure waits only while it holds nothing. The price is a 409 when somebody works on this customer's data at that moment |
| D-3 | A comment whose customer was erased a moment ago | (a) refuse the batch; (b) a new customer | **(b).** Same result as for a comment that arrives later |
| D-4 | A consent for an erased customer | (a) allow; (b) refuse | **(b).** The record holds free text (`evidence_ref`), and nobody can be reached through this customer any more |
| D-5 | An order that already exists and belongs to an erased customer | (a) also guard its updates; (b) leave | **(b).** Its address can only come from an active address of this customer. There is none, and 2.3 keeps it so |
| D-6 | `CUSTOMER_BUSY` | (a) the server tries again by itself; (b) the caller does | **(b).** An erasure is a rare, deliberate request. No timer in the code |

These are technical decisions, made by the coordinating session under the founder's delegation. No accepted ADR text changes.

---

## 4. Tests first

| ID | Expectation | How it is forced |
|---|---|---|
| DSR-12 | ER-1, the import is ahead. The erasure waits for it. (a) The import makes an order of this customer: the erasure is refused with `OPEN_ORDERS` and changes nothing; when the order is closed, the next one takes all of it. (b) The import is still storing its comments, or (c) also processes one that was stored earlier: the erasure completes, and that comment is redacted | the import waits for a product row, or for a comment that exists already, held by the test |
| DSR-13 | ER-2, the erasure is ahead. A new order, a new address, a change of the address and a new name wait, then get 409 `CUSTOMER_ERASED`. A second erasure waits, then is refused with `ALREADY_ERASED`. A comment by import or webhook waits, then gets a new customer. The old phone number is nowhere, the new order has no address | the erasure waits for an identity row held by the test, after it has locked everything else |
| DSR-14 | Each flow of 2.2 on an erased customer: the answer of the table, no row stored or changed | plain calls |
| DSR-15 | The database: an insert into each table of 2.3 and a change of each column of 2.3 are refused for an erased customer, not for another one. Sealing an address again is allowed. An insert waits for an erasure that has not committed | plain SQL, as superuser and as `lsc_app` |
| DSR-16 | No circle. (a) A row of each kind is held by somebody, an order also `FOR KEY SHARE`: the erasure answers 409 `CUSTOMER_BUSY` while it is still held, nothing is changed, and the next try completes. (b) An import that has already written an audit entry for another buyer: the erasure waits for it, and both finish. (c) An expired idempotency key held by somebody does not stop an erasure | (a, c) the test holds the row; (b) the import waits for a product row between two buyers |
| DSR-17 | ER-6: a draft whose text was erased or expired is refused with `MESSAGE_REDACTED`. It can still be cancelled | plain calls |
| DSR-18 | ER-5: an erasure, and an edit, that commit during a re-encryption stay as they are, and every other value gets the new key. For the customer's phone number, an address and the ship-to of an order | the re-encryption waits for a row held by the test, after it has read a batch of values |

Existing tests that must stay green: `erasure`, `privacy`, `comments`, `customers`, `messaging`, `risk`, `keys`, the RLS and privilege tests, the migration tests, the full suite. Each part of the fix taken out must make a test fail.

---

## 5. Risks and limits

| # | Risk | Answer |
|---|---|---|
| R-1 | An erasure waits as long as a running import with a comment of this customer (seconds). While it waits, PostgreSQL lets another transaction for the same customer go first, and that lengthens the wait | accepted; an erasure is rare, and nothing is lost by waiting |
| R-2 | A platform account is linked to this customer while a batch with its comments is running, and the erasure comes at the same moment. The batch did not hold the customer from the start, so the two can still deadlock. PostgreSQL ends one of them, and nothing is half done. If the erasure is faster than the batch, there is no deadlock: the comment then counts as one that arrived after the erasure and gets a new customer (DSR-07) | recorded. Writing audit entries last (LO-1 of the lock proposal) would close it |
| R-3 | The stored answer of `POST /orders` is written just after its transaction, also when the call only repeats an order that exists already. An erasure that fits in between leaves the ship-to in that answer for up to 24 hours | recorded; a few milliseconds, and only if that order is closed by then |
| R-4 | The trigger costs one more look-up for each new order, address, identity, message and consent | measured: about 0.02 ms for a new order and 0.01 ms for a new identity (2,000 rows in one statement) |
| R-5 | A partial erasure (11.I) may keep an open order. Its messages would then be refused by the trigger | 11.I decides; noted there |
| R-6 | Free text (order notes, payment notes) can still be typed for an erased customer's closed order | open for counsel together with the notes that an erasure keeps |
| R-7 | A backup that holds an erased customer is loaded with the triggers on | A full restore as in the runbook (`pg_restore` of a `pg_dump -Fc`) creates the triggers after the data. Loading only the data into a finished schema would be refused, as the triggers that exist already do |

`orders.version` is still not raised by an erasure (R-03 of ADR-016); that belongs to 11.D and 11.I.

**Rollback:** drop the six triggers and the function, revert the code. No data changes.

**Docs in the same change:** `SECURITY_AND_PRIVACY.md` §5, `TEST_STRATEGY.md` (DSR-12 to DSR-18), `API_SPECIFICATION.md` (409 `CUSTOMER_ERASED`, `CUSTOMER_BUSY`, `MESSAGE_REDACTED`), `DEPLOYMENT_AND_OPERATIONS.md` runbook 10 (what to do on `CUSTOMER_BUSY`), a Task Record.

---

## 6. Order of work
1. The tests; see them fail on today's code.
2. The migration, then the code.
3. Each part taken out once: a test must fail.
4. Full suite, load tests, lint, types, architecture check, OpenAPI check.
5. Independent review of the diff.

## 7. What the first review changed
- The first draft let the erasure lock events, comments and then the customer, and wait each time. The review showed two new deadlocks (through the audit lock, and between orders and the customer). D-2 was decided anew, and the batch now holds its known buyers before it writes anything.
- `UpdateCustomerAddress` was missing: it could fill an erased address again.
- `SendMessage`, `UpdateCustomer` and the function's `EXECUTE` privilege (revoked from `PUBLIC`, as in other migrations) were added, and the tests DSR-13, 14, 16 and 17 were corrected or added.
- Found while checking its findings: ER-5.

## 8. What the second review changed
- An import held its buyers only after it had stored all comments. An erasure in that time would have reported success, and the comment would have kept its text. The import now holds them first.
- A new export version holds an order `FOR KEY SHARE`, which the planned lock on orders did not notice. The file could have kept the address of a customer who was erased a moment before. Orders are now locked `FOR UPDATE`.
- Two erasures could deadlock on the expired idempotency keys.
- The limits R-3 and R-7, the note at ER-5 and the wording of "Done means" were corrected, and tests were added.
