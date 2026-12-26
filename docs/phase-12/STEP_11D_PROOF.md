# Phase 12 — 11.D: proof of the content version and of the confirmation on approval

**Status:** run on 2026-12-23 by the coordinating session (Phase 12 plan, Q5). **No code and no migration.** The prototype existed only in memory and in throwaway databases. §5 changes accepted text of ADR-016. **The founder accepted it on 2026-12-24**, and it is worked into the ADR (§3.10 there, as `11.D-A1` to `11.D-A10`). The code of 11.D follows [STEP_11D_PLAN.md](STEP_11D_PLAN.md).

**Basis:** the code of PR #148 (`1a9b180`, migrations up to 0060). PostgreSQL 16.16, disposable, one Windows machine.

---

## 1. Result

| Question of Q5 | Answer |
|---|---|
| Does the database count every change of an order's content exactly once? | **Yes, with the design of §2.** The counting rule of ADR-016 §3.1 is right, but its mechanism does not work: it deadlocks, it refuses every new order that has lines, and it stops the key rotation |
| Is an older build safe on the new schema? | **For the counting, yes, after one small release before it.** Content cannot change without the counter, whatever the build does. But two statements of today's build are refused: the one that erases an order's address and the one that seals it with a new key. They have to change first (§6, point 2). **The old and the new build must not run side by side:** the old worker would take back what the new build has just approved. Nothing wrong is sent, but somebody has to approve again. So the API and the worker stop for the migration. And after a return to the build before, everything that was approved and not yet sent has to be approved again (§6, point 3) |
| Is the lock order batch → version → policy → orders free of deadlocks? | **Yes, on one condition:** LO-2 of `ADR_LOCK_ORDER_PROPOSAL.md` is built first. It makes the step-up (asking for the 6-digit code again) lock the person's row less strongly. Without it, one person who approves a batch and uses a step-up at the same moment can run into a deadlock. Two rare cases stay; after 11.D they can hit an approval too (§7). The runs also showed two deadlocks of today's code that 11.D does not cause. Until LO-1 is built, one of them can also end an approval with an error, today and after 11.D. LO-1 and LO-3 are about them (§3) |
| What does it cost? | 0.07 ms for a change of an order, 0.3 ms for a change of a line. A decision about 2,250 orders takes 2.4 s instead of 1.0 s. The migration takes 4.0 s for 200,000 orders with 600,000 lines, and nobody can read or change an order meanwhile |

No decision of the founder changes (R-02, R-03, R-05, R-07, R-09, R-10, O-02, O-04, N-1). What changes is the design text below them. This is a proof with a prototype: N-1 and NR-6 are closed only when the tests of 11.D pass with the real code.

**What people will notice once 11.D is built**
- Approving a batch confirms its approved orders. Somebody who had such an order open has to reload it before the next edit (CNF-08).
- A change to an order that is being approved, stored at the same moment, refuses the approval (`STALE_VERSION`). Today the approval goes through and is taken back a moment later.
- An approved order keeps its stock when the livestream is consolidated again. Today an earlier buyer can still take it.
- Nobody can confirm an order by hand until the owner of the shop gives somebody the new role for it (decision X-1). Nobody can give it to themselves, so in a shop with one person this never happens. Approving a batch still confirms orders.
- Approving a policy can answer "busy, try again" (`409 POLICY_BUSY`) when the shop is approving or submitting orders without a pause for 3 s.
- The risk level of a buyer looks at confirmed orders only. More orders will be confirmed than today, so the level HIGH ("ask for a deposit") can appear more often. It stays advice for a person.

**To decide: an order without any product.** Staff can remove every line of an order. The order stays in the batch with 0 đ, and "Approve all" approves it, today as well. It is never sent: the carrier file leaves it out and the submission refuses it. After 11.D it would also be confirmed, although confirming it by hand is refused (`NO_ITEMS`). *Recommended:* such an order can no longer be approved, with one more reason in the fixed list of V-6. A free gift order that has a product stays as it is.

---

## 2. The design that passed

### 2.1 What is wrong with ADR-016 §3.1 as written
| # | Fault | Shown by |
|---|---|---|
| F-1 | **Deadlock.** The line trigger updates the order, then the application updates it again to raise `version`. When a transaction updates a row for the second time, PostgreSQL checks all foreign keys of the row again and takes a share lock on the livestream, the customer and the address. Consolidation and comment processing hold the livestream and wait for the order. So R-02 point 7 ("takes no new lock") is wrong | an existing test, CON-09 (CONS-1d): `40P01` in two runs out of two; and a SQL test that shows the foreign key lock |
| F-2 | **No new order with lines.** Nothing is said about `INSERT`. The lines of a new order count as a change without a higher `version`, and the commit is refused. `CreateOrder` stores an order this way | SQL test |
| F-3 | **No key rotation.** The rotation stores the same address sealed with a newer key (ADR-014). The database sees another address without a higher `version` and refuses it. The table of write paths (R-01) does not list this path | SQL test; and the key rotation of today's build, run on the new schema: refused, the addresses stay readable |
| F-4 | The check at the commit passes if it cannot read the order, for example because the setting of the shop was changed before the commit | SQL test |
| F-5 | **Deadlock with rows that only refer to an order.** D1.5 locks the approved orders with `FOR UPDATE`. That also stops every new row that refers to one of them, such as a carrier result. The import of carrier results writes such rows in the order of the file. So an import for one batch and a decision about the next batch of the same livestream can each hold an order that the other one needs | found by a review of this proof, by reading the code; then a forced run: `40P01` |

### 2.2 How the database counts
**No trigger writes to `orders`.** The full SQL is in the appendix.
1. **Columns.** `orders.content_version` (filled with `version`), `orders.content_tx` (the transaction that counted last) and `order_items.content_tx` (the transaction that last changed the content of this line). The application has no right to change any of them, and a value it supplies is overwritten. `version_tx` is not needed.
2. **A new order** starts with `content_version = version` and counts as changed by the transaction that creates it. An order made from a comment therefore starts with `version` 2 and `content_version` 1: its first line raises `version` once more, in the same transaction.
3. **A line.** Before a line is written, its order is locked with `FOR UPDATE NOWAIT` (O-04, unchanged). A line cannot move to another order. If a content column changes, the line notes the transaction.
4. **An order.** Every update of an order asks two questions. Has a content column changed? Does `version` go up, and was a line of this order changed in this transaction? If one answer is yes, the counter goes up by one, once per transaction. A changed content column without a higher `version` is refused, and so is a `version` that goes down.
5. **The commit.** A deferred check on every changed line: its order must have been counted in the same transaction (O-02). An order that cannot be read is refused too.
6. **The key rotation.** The function `orders_reseal_address(order, text read, new text)` changes the sealed address without a new version. It writes only if the row still holds the text that was read and the new text carries another key number. In the test every address of a shop moved to the new key and no counter changed. This is a rule for the code, not a barrier: code that sets the marker of the function by itself gets past it. A test has to forbid that. `itemHash` would still show another address.

An order that is cancelled counts as changed. So would one that is opened again; no path does that.

**One consequence:** the line has to be written before `version` goes up, as every path does it today. The other way round is refused at the commit.

### 2.3 The decision
`DecideApproval` stays one transaction:
1. Lock the batch and the version, as today. Check the permission.
2. **Lock the policy heads** `approval`, `payment_rules` and `shipping_fee` with `FOR SHARE`, before the first policy is read. A policy head is one lock row per shop and kind of policy (N-1). (D1.5 locks them after the decision is written. That does not protect what was read before.)
3. All checks of today, then lock the approval request, as today.
4. **Lock the orders that are to be approved,** by id, with `FOR NO KEY UPDATE`. That stops every edit, payment, consolidation, erasure and submission of these orders, but not a row that only refers to one of them (F-5). Build each one again and compare `content_version`, `itemHash` and the status. One difference refuses the whole decision with `STALE_VERSION`.
5. Write the decision and its items, close the request.
6. **Confirm** the drafts among them with one statement.
7. Audit entries and events, one `order.confirmed` per order. **The worker does not recheck the batch for these events:** the decision has just compared every order under its lock. Otherwise 2,250 approved orders mean 2,250 rechecks of the whole livestream, one after the other. At 0.11 s each that is about 4 minutes.

### 2.4 Approving a policy
It locks the head row of its key with `FOR NO KEY UPDATE` and reads the proposal after that. The wait has to be bounded (CNF-29).

**`lock_timeout` does not bound it.** PostgreSQL starts that clock again for every single wait, and a share lock passes a waiting stronger one. In the test two readers took turns: with a `lock_timeout` of 3 s the approval was still waiting after 120 s. `statement_timeout` for this one statement ended it after 3.0 s with `409 POLICY_BUSY`. Nothing was changed, and a second try went through.

---

## 3. The lock order

> challenge → `users` → role lock → members → batch → version → **policy heads** → approval request → **orders by id** → hold → carrier rows by id → audit lock

This is the order for every flow. Some flows write an audit entry, and so take the audit lock, before their last row lock. The first row of the table is about them.

A recorder wrote down the locks of every transaction of the full test run, with today's code (14,822 transactions) and with the prototype and LO-2 (14,814). Some pairs of locks are taken in both orders: 84 pairs today, 73 with the prototype and LO-2. 11.D adds the following, and nothing else. The last two rows are there only without LO-2; they come from a run with an earlier version of the prototype.

| New in 11.D | The other way round | Why there is no deadlock |
|---|---|---|
| orders, then the audit lock (decision) | Comment processing, consolidation, resolving a review item, AI review: some of them reach an order after their first audit entry | They lock the orders that exist already before their first audit entry, except in the two rare cases of §7. An order that they create themselves is not known to the decision. (The import of comments does the same, but it is refused once the livestream has ended, and before that there is no batch to decide about) |
| version, then orders (decision) | Submission and late waybill lock an order, then a version | They lock a version that is already decided, never the one that waits for its decision |
| orders, then `users` (decision) | A step-up locks the person, then the order | This happens only when one person does both at the same moment. **Needs LO-2** |
| policy head, then `users` (approving a policy) | Starting a File B locks the person, then the policy | The same. **Needs LO-2** |

**The proof is not this table but the forced runs** (§4, rows 5 to 7). The table says where to look.

**LO-2.** With the step-up of today (`FOR UPDATE` on `users`), 91 of 287 forced runs of the last two rows ended with a deadlock. With `FOR NO KEY UPDATE` none did. If LO-2 is not accepted, the decision has to lock its own person before the batch instead. That was not tried.

**LO-1 is recommended before 11.D as well.** A comment of a new buyer writes its first audit entry (the new customer) before it takes the stock. Staff who cancel an order or change a line take the stock first and write the audit entry after it. If both happen at the same moment, each can hold what the other one needs. This deadlock exists today. With these flows and a decision started together, it came up in 29 of 60 rounds with today's code, in 31 of 60 with the prototype, and in none of 60 with LO-1. PostgreSQL then ends one of the calls with an error, sometimes the decision (4 of the 29). Nothing is half stored.

**One more deadlock of today is left even then.** Somebody resolves a review item while an AI proposal is applied to the same comment: one locks the comment first, the other the livestream. With today's code it came up in 40 of 100 rounds with only these two flows and a decision. A decision is not part of it. The first rule of LO-3 covers it.

---

## 4. What was run

Every run except row 3 used the SQL of the appendix. Rows 2 and 5 to 8 also had an independent check in the database: at each commit it compares a fingerprint of the order's content with the counter, and every approved order with its snapshot. **It found nothing wrong in anything the application did.**

| # | Check | Result |
|---|---|---|
| 1 | 19 SQL tests as `lsc_app`: every content column, several changes in one transaction, two transactions, savepoints, changes that are undone, supplied values, missing rights, lines without a version, a lower version, another shop, a line write while somebody else holds the order, clearing after a restore | 19 passed |
| 2 | Full API suite with the prototype and LO-2 | 1,105 passed, 16 skipped, 0 deadlocks. 3 failed: they compare the functions and triggers of the database with a fixed list, and the new ones are not on it yet |
| 3 | Full API suite with today's code, for comparison | 1,108 passed, 0 failed, 16 skipped |
| 4 | Today's build on the new schema | With the two statements of §6, point 2: the same as in row 2, and the same 3 failed. Without them: every erasure of a customer whose order has an address is refused, and so is the key rotation when it reaches the orders (`23000`). The refused transaction changes nothing |
| 5 | **Forced runs.** One call stops after each of its SQL statements in turn; the other runs until it waits or ends; then the first goes on. Both ways round. 63 flows against the decision and 22 other pairs | 5,321 runs, in 2,873 of them one had to wait. 0 deadlocks. Every run ended exactly like one of the two orders "one after the other" |
| 6 | **Broken runs.** The same, but the first call fails at that statement (64 flows) | 4,071 runs, 0 deadlocks. In all 3,624 runs that can be compared, the end was as if the broken call had never begun. The other 447 were not compared: there the call has several transactions, and the finished ones stay |
| 7 | **Mixed runs.** A decision and four random flows of the same shop at the same moment, 200 rounds each | With LO-2: 8 rounds with a deadlock. With LO-1 and LO-2: 1 round. The decision was in none of these 9 circles; they are the two cases at the end of §3. Nothing else unexpected |
| 8 | Policy heads: the bounded wait, a policy history without an active version, a head row for every shop and key, orders locked by id | 4 passed |
| 9 | Cost: single statements on 20,000 orders, the migration on 201,500 orders, the load test of 10.2 | §1. The figures of the load test stay the same, except for the decision |

**The first round was not good enough.** Two reviews read this document and the code, and one of them found F-5. The forced import had only one line, so the runs could not show it. The decision got its weaker lock, the import flow a second line, and **every run above was made again** with the final design. Then every table that refers to an order was checked: only this import writes rows for several orders without locking them first.

**Which flows:** all use cases that open a transaction (157) were compared with the recorded locks. Every one that locks or refers to an order, a batch, a version, an approval request or a policy head was forced against the decision.

**From the recorded runs:** every use case that writes lines or stock had locked or created the order before (CNF-21); only the price list changes stock without an order. No transaction freezes a snapshot and changes an order (O-03, CV-16).

The rows CV-01 to CV-19 and CNF-01 to CNF-30 stay 📝. They are run with the real code in 11.D. The scripts of this proof are kept with the session notes, not in the repository.

---

## 5. Changes to ADR-016 (accepted 2026-12-24)

| # | Place | New text |
|---|---|---|
| A-1 | §3.1, D1.3 (last sentence); R-02 points 1 to 5 and 7 | §2.2 of this document replaces the mechanism: the insert rule, `order_items.content_tx`, counting when `version` goes up, a `version` that never goes down, no trigger that writes to `orders`. O-04 keeps its rule and its trigger; its sentences about a trigger that updates the order go. The two counters no longer differ only by changes of status: they also differ from the start for an order made from a comment |
| A-2 | §3.1, O-02 | The check sits on the changed lines and compares transaction numbers. `version_tx` is dropped, also from the schema list of §4. The lines of a new order need no higher `version`: the order counts as changed when it is created. An order that cannot be read is refused |
| A-3 | §3.1, table R-01 | New row: key rotation, `ship_address_enc` through `orders_reseal_address`, both counters unchanged. T-6 gets the sentence "the same address under another key is no change of content". The row of comment processing gets the exception of §2.2, point 2: an order that the same transaction creates keeps `content_version` 1. The sentence below the table, that no other `UPDATE orders` exists, is corrected |
| A-4 | §3.1, R-02 point 6 and R-06 (older build) | "Fails closed" is replaced. The older build works as today: it compares `version` with `version`. When the new build reads a snapshot of the older one, it compares that number with `content_version`. For an order made from a comment after the migration the two differ from the start, and the snapshot is refused. For an order from before the migration they can be equal, and the snapshot stays valid. `itemHash` compares the content itself as well, so what is sent is always exactly what was approved. An older build does not run beside the new one: its worker sees the higher `version` of a confirmed order and marks the approved batch as stale |
| A-5 | §3.1, D1.5 and D1.6; R-05; §3.4, "Freshness" | The order of locks and steps of §2.3: policy heads before the first policy is read, orders before the decision is written and with `FOR NO KEY UPDATE`, one statement to confirm, no recheck for the event `order.confirmed` of an approval. The list in R-05 of flows that lock several orders gets the import of carrier results. The global rank in §3.4 gets the version, the approval request and the hold (§3) |
| A-6 | §3.2, R-09 and "Head row (N-1)"; §3.1, R-07 | What is locked is the head row, not the policy versions. The open points are closed: position (after the version, before the approval request and the orders), modes (`FOR SHARE`; `FOR NO KEY UPDATE` for approving a policy), and the bound (3 s for the whole statement, then `409 POLICY_BUSY`) |
| A-7 | §3.2, R-10 | The submission locks the policy heads before the order. The start of a File B locks the heads instead of the policy rows |
| A-8 | §6: O-01, O-03, O-12, T-3, T-5; NR-6 | O-01: the counter needs no `SECURITY DEFINER`; only the trigger that gives a new shop its policy heads does. O-12: comments can be processed beside a decision (one that is edited after the end of the livestream); forced, no deadlock. T-5: the backfill took 3.8 s for 201,500 orders. O-03, T-3 and NR-6: shown with the prototype, NR-6 together with LO-2. The status table keeps "mechanism unproven" until the tests of 11.D pass |
| A-9 | New, in §4 "Operations": restore | After a restore from a dump into **another** server, clear `content_tx` in both tables with the triggers off. Its transaction numbers mean nothing there, and one could come back. Then a change made in exactly that transaction would not be counted. A physical backup is not affected. As today, a restore creates the triggers after the data. (The clearing was tested with SQL. A whole restore was not run.) |
| A-10 | §3.4, "Serialisation per actor" | The step-up locks the row of the person with `FOR NO KEY UPDATE` instead of `FOR UPDATE`. This is LO-2 of the lock proposal. It can be accepted without LO-1 and LO-3 |

The test rows CV-07, CV-09, CV-13, CV-18, CNF-29 and STP-08 get the matching words in the code step.

---

## 6. What the code step has to do
1. **LO-2 first** (or the alternative of §3), best together with LO-1. **And the import of carrier results writes its rows by order id.** Against a consolidation it can deadlock today; with this change none of 62 forced runs did.
2. **One release earlier:** the erasure raises `orders.version` (R-03), and the key rotation writes through `orders_reseal_address`. For this a small migration creates the function of the appendix; without the triggers of 11.D it is an ordinary update. The release just before 11.D then works on the old and on the new schema.
3. **The migration** of the appendix. The API and the worker are stopped before it, and the new build is started after it; a rolling deployment is not possible for this step. After a return to the build before, everything that the new build approved and that has not been sent has to be approved again. When the new build comes back, it rechecks all live versions once. The migration comes with entries in the lists that check functions, triggers, privileges and tenant tables. The right to update can be narrower still: nothing changes the customer, livestream or source of an order, or the variant, name and price of a line. A test should fail when a new column of the two tables is neither counted as content nor listed as "not content".
4. **The code:** the snapshot, the decision, the policy heads, the submission, the start of a File B. Manual confirmation moves to `orders.confirm` (X-1). If LO-1 is accepted as well, its lock on the policy uses the heads. Orders approved before this step stay drafts and can still be submitted. The worker skips its recheck when `order.confirmed` comes from an approval.
5. **A review item of a buyer whose order is approved.** After 11.D that order is CONFIRMED, and `CommentProcessor.orderLine` accepts only drafts. RVW-02 asks for the line, a new snapshot and a new approval. The same holds for accepting an AI proposal. So a person who resolves the item must be able to add the line to a confirmed order that has not been submitted, as staff can by hand. The order stays CONFIRMED (X-5).
6. **Test data** that writes lines with SQL of its own has to raise `version` or use one transaction: `test/support/world.ts`, `export-snapshot.test.ts`, `file-b-start.test.ts`, `statement-import.test.ts`.
7. **The tests** CV-01 to CV-19 and CNF-01 to CNF-30. In addition: a key rotation with orders (no test of today checks that one by itself); an import of two carrier results in the opposite order of the ids beside a decision and beside a consolidation; no code outside `orders_reseal_address` sets its marker.
8. **The restore procedure** (A-9) and the stop before the migration, in `DEPLOYMENT_AND_OPERATIONS.md` and `STAGING_RUNBOOK.md`.

---

## 7. Limits
- **One machine, one PostgreSQL version.** CI runs the suite again when the code is there.
- **The forced runs cover two calls at once,** with at most three orders. More calls are covered only by the mixed runs, by chance.
- **Two rare cases stay.** Normally a flow locks all its orders by id in one statement. Two flows can still lock one order late: a statement import when a payment changes while the import waits for its locks (Task Record of PR #140), and comment processing when an account is linked to a customer at that very moment, or when staff made the order by hand with the reference of a live order (PR #142). Against a consolidation this can end in a deadlock today; after 11.D also against a decision about the same orders. PostgreSQL then ends one of the two with an error, and nothing is half stored. This follows from reading the code; it was not forced.
- **The lock map shows what the tests run.** A path that no test runs is not in it.
- **A large decision holds the shop's audit lock longer.** The 1.4 s that 2,250 orders add go into building every order again and into two statements per order, its audit entry and its event. From the first entry on, other changes of the shop wait, as they do today. Writing the entries together is left to the code step.
- **The carrier is the simulator.** The R-13 switch was on only inside the test databases.
- **The database cannot open the sealed address.** `orders_reseal_address` trusts the application that the new text holds the same address.
- **Not looked at:** the change requests of 11.E, which will write to submitted orders.
- **Seen on the way, not part of 11.D:** a comment that came during the livestream and is edited after its end makes an order line without a person's check, while a late comment goes to review. Whether an edit after the end should go to review too is a product decision.

---

## Appendix: the SQL that was tested

Not a migration. Names and comments can still change in the code step.

```sql
ALTER TABLE orders ADD COLUMN content_version int, ADD COLUMN content_tx xid8;
UPDATE orders SET content_version = version;
ALTER TABLE orders ALTER COLUMN content_version SET NOT NULL, ADD CONSTRAINT orders_content_version_check CHECK (content_version >= 1);
ALTER TABLE order_items ADD COLUMN content_tx xid8;

REVOKE UPDATE ON orders, order_items FROM lsc_app;
GRANT UPDATE (customer_id, livestream_id, source, source_ref, status, ship_address_enc, ship_address_id, ship_province_code, ship_ward_code, ship_phone_hmac,
  shipping_fee, order_discount, notes, exception_codes, cancel_reason, cancelled_at, version, updated_at) ON orders TO lsc_app;
GRANT UPDATE (variant_id, sku, product_name, quantity, unit_price, line_discount, status, updated_at) ON order_items TO lsc_app;

-- R-02. Counts one change of content per order and transaction, and only together with a higher version (O-02).
CREATE FUNCTION orders_content_version() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  tx xid8 := pg_current_xact_id();
  plain boolean;    -- a content column other than the sealed address
  sealed boolean;   -- the sealed address
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.content_version := NEW.version;
    NEW.content_tx := tx;
    RETURN NEW;
  END IF;
  IF NEW.version < OLD.version THEN
    RAISE EXCEPTION 'R-02: the version of an order never goes down' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  NEW.content_version := OLD.content_version;
  NEW.content_tx := OLD.content_tx;
  plain := (NEW.ship_address_id, NEW.ship_province_code, NEW.ship_ward_code, NEW.ship_phone_hmac, NEW.shipping_fee, NEW.order_discount, NEW.notes)
      IS DISTINCT FROM (OLD.ship_address_id, OLD.ship_province_code, OLD.ship_ward_code, OLD.ship_phone_hmac, OLD.shipping_fee, OLD.order_discount, OLD.notes)
    OR (NEW.status = 'CANCELLED') IS DISTINCT FROM (OLD.status = 'CANCELLED');
  sealed := NEW.ship_address_enc IS DISTINCT FROM OLD.ship_address_enc;
  -- The same address under another key is no change of content: only through orders_reseal_address, which names the order for one statement.
  IF sealed AND NOT plain AND NEW.version = OLD.version AND coalesce(current_setting('app.reseal_order', true), '') = OLD.id::text
     AND NEW.ship_address_enc LIKE 'v2.%'
     AND (OLD.ship_address_enc NOT LIKE 'v2.%' OR split_part(NEW.ship_address_enc, '.', 2) <> split_part(OLD.ship_address_enc, '.', 2)) THEN
    RETURN NEW;
  END IF;
  IF (plain OR sealed) AND NEW.version = OLD.version THEN
    RAISE EXCEPTION 'R-02: the content of an order changes only together with its version' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.content_tx IS DISTINCT FROM tx
     AND (plain OR sealed OR (NEW.version > OLD.version
       AND EXISTS (SELECT 1 FROM public.order_items i WHERE i.tenant_id = OLD.tenant_id AND i.order_id = OLD.id AND i.content_tx = tx))) THEN
    NEW.content_version := OLD.content_version + 1;
    NEW.content_tx := tx;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER orders_content_version BEFORE INSERT OR UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION orders_content_version();

-- The only way to change the sealed address without a new version. True when the row still held what was read.
CREATE FUNCTION orders_reseal_address(p_order uuid, p_was text, p_is text) RETURNS boolean LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE done boolean;
BEGIN
  PERFORM set_config('app.reseal_order', p_order::text, true);
  UPDATE public.orders SET ship_address_enc = p_is WHERE id = p_order AND ship_address_enc = p_was;
  done := FOUND;
  PERFORM set_config('app.reseal_order', '', true);
  RETURN done;
END $$;

-- O-04: the order is locked before its line, never waited for. R-02: the line remembers the transaction that changed its content.
CREATE FUNCTION order_items_content() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.tenant_id, NEW.order_id) IS DISTINCT FROM (OLD.tenant_id, OLD.order_id) THEN
    RAISE EXCEPTION 'R-02: a line never moves to another order' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  PERFORM 1 FROM public.orders WHERE tenant_id = NEW.tenant_id AND id = NEW.order_id FOR UPDATE NOWAIT;
  IF TG_OP = 'UPDATE' AND (NEW.variant_id, NEW.sku, NEW.product_name, NEW.quantity, NEW.unit_price, NEW.line_discount, NEW.status)
     IS NOT DISTINCT FROM (OLD.variant_id, OLD.sku, OLD.product_name, OLD.quantity, OLD.unit_price, OLD.line_discount, OLD.status) THEN
    NEW.content_tx := OLD.content_tx;
  ELSE
    NEW.content_tx := pg_current_xact_id();
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER order_items_content BEFORE INSERT OR UPDATE ON order_items FOR EACH ROW EXECUTE FUNCTION order_items_content();

-- O-02 at the commit: a changed line whose order was not counted in the same transaction. An order that cannot be read refuses too.
CREATE FUNCTION order_items_counted() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE counted boolean;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.content_tx IS NOT DISTINCT FROM OLD.content_tx THEN
    RETURN NULL;
  END IF;
  SELECT o.content_tx = NEW.content_tx INTO counted FROM public.orders o WHERE o.tenant_id = NEW.tenant_id AND o.id = NEW.order_id;
  IF counted IS NOT TRUE THEN
    RAISE EXCEPTION 'O-02: the lines of an order changed without its version' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER order_items_counted AFTER INSERT OR UPDATE ON order_items DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION order_items_counted();

REVOKE EXECUTE ON FUNCTION public.orders_reseal_address(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.orders_reseal_address(uuid, text, text) TO lsc_app;
REVOKE EXECUTE ON FUNCTION public.orders_content_version(), public.order_items_content(), public.order_items_counted() FROM PUBLIC;

-- N-1: one head row per shop and policy key, also for a key that was never approved.
CREATE TABLE policy_heads (
  tenant_id  uuid NOT NULL REFERENCES tenants (id),
  key        text NOT NULL CHECK (key IN ('shipping_fee', 'payment_rules', 'reconciliation', 'approval', 'ai', 'messaging', 'risk', 'followup', 'retention')),
  locked_for text,
  PRIMARY KEY (tenant_id, key)
);
ALTER TABLE policy_heads ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON policy_heads TO lsc_app USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());
GRANT SELECT, UPDATE (locked_for) ON policy_heads TO lsc_app; -- FOR SHARE and FOR NO KEY UPDATE need the right to change a column
CREATE FUNCTION policy_heads_for_tenant() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO public.policy_heads (tenant_id, key)
    SELECT NEW.id, k FROM unnest(ARRAY['shipping_fee', 'payment_rules', 'reconciliation', 'approval', 'ai', 'messaging', 'risk', 'followup', 'retention']) k;
  RETURN NULL;
END $$;
REVOKE EXECUTE ON FUNCTION public.policy_heads_for_tenant() FROM PUBLIC;
INSERT INTO policy_heads (tenant_id, key)
  SELECT t.id, k FROM tenants t CROSS JOIN unnest(ARRAY['shipping_fee', 'payment_rules', 'reconciliation', 'approval', 'ai', 'messaging', 'risk', 'followup', 'retention']) k;
CREATE TRIGGER tenants_policy_heads AFTER INSERT ON tenants FOR EACH ROW EXECUTE FUNCTION policy_heads_for_tenant();
```
