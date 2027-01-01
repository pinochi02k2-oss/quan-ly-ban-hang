# Phase 12 — 11.D, step 2: audit entries are written last (LO-1)

**Status:** 2026-12-24, plan for the code. The decision is taken: [ADR-023](../ARCHITECTURE_DECISION_RECORDS/ADR-023-audit-entries-last.md) §2, LO-1, accepted by the founder on 2026-12-24. This plan says how it is built and tested. It asks the founder nothing new.

**Basis:** step 1 of 11.D (policy heads, migration 0062). No migration, no new route, no new answer of a route.

---

## 1. What is built

### 1.1 The entries wait for the end of the transaction
1. **A handle of its own for every transaction.** Today the handle `Tx` is the database connection itself, and the next transaction gets the same object. `Db` will hand out a new object for each transaction. It passes statements on while the transaction is open. After the end it refuses them, because the connection may already serve somebody else.
2. **`AuditLog.record` keeps the entry with that handle.** The text of the entry is made at the call, so a later change of the caller's object changes nothing. `record` on anything else than an open transaction of `Db` is an error (LOR-05).
3. **Just before the commit** `Db` writes all entries of the transaction with one statement, in the order of the calls. The trigger of the table builds the chain row by row, as today. If that fails, the transaction is rolled back. The error keeps its class and its code (the log lines of the worker show only these), and its text names the actions of the entries.
4. **What does not change:** the table, the trigger, the hashes, the check of the chain, the anchoring, the trace id in an entry, and the callers of `record`.

### 1.2 The three gaps (ADR-023 §2, table)
1. **Policy.** Every transaction that can create an order locks the policy heads `payment_rules` and `shipping_fee` (`PolicyReader.lock`, step 1) before it reads a policy or creates an order. If it needs the livestream, it locks that before; this is the order of ADR-016 §3.1 (R-05).
   - There are six such flows: an order made by hand, the import of comments, a comment from the platform, consolidation, resolving a review item into an order line, accepting an AI proposal.
   - The five flows with a livestream get one common first step that locks the livestream and then the heads.
   - The one place that stores a new order refuses to do so without this lock. So a seventh flow that forgets it fails in its first test.
2. **New buyer.** The customer and their platform account are stored with one statement, which stores nothing if somebody else has just stored this account. Then the flow takes the buyer that is there. Creating a customer by hand and linking an account by hand keep their answer (`409 IDENTITY_ALREADY_LINKED`).
3. **Consent.** Recording a consent, and sending a message by hand or automatically, lock the row of the customer with `FOR NO KEY UPDATE` before anything else of this customer. A message sent by hand is read first to know its customer; then the customer is locked, then the message.

### 1.3 What is measured
- **The lock map** of a full test run is recorded again, before and after (ADR-023 §1). The number of pairs that are taken in both orders has to go down.
- **The search for a fourth gap** (ADR-023 §5, risk 1): the list of use cases that read something after their first entry and then change something is made again on this code. Every use case that is new in it is checked by hand.
- **How often the approval of a payment policy gets `409 POLICY_BUSY`:** while comments come in at 50 a second, while a backlog is worked off on one livestream and on four, and while files with 300 comments are imported one after the other.
- **The time an unrelated edit waits** during the import of 300 comments, before and after.

---

## 2. Order of the locks
- **Flows with a comment:** webhook event → livestream → policy heads → comments → customers → orders by id → stock → audit entries. Resolving a review item and accepting an AI proposal lock the comment before the livestream, as today; that is LO-3, which is not decided.
- **An order made by hand:** policy heads → customer → order → stock → audit entries.
- **A message:** customer → message → audit entries.
- The rest of ADR-016 §3.4 stays: batch → version → policy heads → approval request → orders → hold → carrier rows → audit entries.

---

## 3. Tests
| ID | How it is shown |
|---|---|
| LOR-01 | A transaction that has recorded an entry and then waits for a row holds no audit lock; the entry is there after its commit |
| LOR-02 | Transactions at the same moment with several entries each: the entries of each stand together, in the order of the calls, and the check of the chain passes |
| LOR-03 | An entry the database refuses: nothing of the transaction is stored, and the error names the action. After a rollback the next transaction on the same connection has none of the old entries and loses none of its own |
| LOR-04 | A wrong code in a step-up: the failure and its entry are stored, the action is not |
| LOR-05 | `record` after the end of the transaction, and with something that is not a transaction of `Db`, is refused. A statement after the end is refused as well |
| LOR-06 | A withdrawal that is stored first stops the message, automatic and by hand; one that comes second waits until the message is stored as sent. A new order of the customer waits for neither |
| LOR-07, first half | A batch of comments against the approval of a policy, forced both ways round, with an active version and without one: every order has its summary under the new policy. Each of the six flows waits for an approval before it touches a customer, an order or the stock |
| LOR-08 | Two livestreams, the same new buyer at the same moment: both batches succeed, one customer, one entry `customer.created` |
| LOR-10 | An edit of an unrelated order is done while a batch of comments is still running |
| LOR-11 | A batch of comments and a change by staff that take the same product (CONS-1b): both finish |

**Tests that lose part of their meaning** (ADR-023 §5, risk 3) stay, with a note: those that look whether the audit lock is taken early (EXP-15, EXP-17, CON-07, CON-08, the ones of STP-08) and those that force a deadlock which needs the early lock (EXP-18, the first case of CON-09). LOR-01 takes over that proof. The test of DSR-16 that waits for the early lock is changed.

**Deliberate faults,** as in step 1: write at the call; keep the entries with the connection; no check for an ended transaction; leave out each of the three fixes; lock the message before the customer.

---

## 4. Putting it into use, and back
An ordinary deployment, both ways. Both builds write correct chains, also side by side. The fixes of §1.2 only work when both sides of a pair run on the new build. So stop the old build before the new one starts. If both have to run for a moment, nobody should approve a payment policy or withdraw a consent during that time.

---

## 5. Not part of this step
- LO-3 (one order for the locks of comments, orders and stock) and the notes in ADR-016 §6: not decided.
- Entries that SQL functions write themselves (opening a shop, the restore drill), as ADR-023 says.

---

## 6. Results of the measurements
One local machine, disposable PostgreSQL 16.16, five workers as in the worker process. "Before" is the code of step 1.

### 6.1 How long an unrelated edit waits
An edit of an unrelated order, started 0.8 s after the import of a file with 300 comments, three runs each:

| | Before | After |
|---|---|---|
| Wait of the edit | 1.9–2.4 s | 0.010–0.015 s |
| Import of the file | 2.7–3.2 s | 2.5–2.9 s |

### 6.2 How often the approval of a payment policy is answered with `POLICY_BUSY`
The owner approves a new version of `payment_rules` again and again, with a pause of 0.4 s; every comment is an order of a new buyer. "Waited" is the time until the answer.

| What the shop does meanwhile | Calls | `POLICY_BUSY` | Waited: median, longest |
|---|---|---|---|
| Nothing | 10 | 0 | 12 ms, 16 ms |
| 50 comments a second on one livestream | 36 | 0 | 18 ms, 54 ms |
| 50 comments a second, spread over four livestreams | 31 | 0 | 37 ms, 0.5 s |
| Works off a backlog on one livestream (1,000 comments) | 44 | 0 | 17 ms, 28 ms |
| Works off a backlog on two livestreams (3,000 comments, 27 s) | 22 | 1 | 0.3 s, 3 s |
| Works off a backlog on four livestreams (3,000 comments, 13 s) | 5 | 2 | 3 s, 3 s |
| Imports files of 300 comments, one after the other | 6 | 0 | 2.8 s, 2.9 s |

- **Before this step** no call was refused in these runs and none waited longer than 59 ms, because comments read the policy without a lock. That is the gap that §1.2 closes.
- **At the load the system is made for (50 comments a second) it does not happen.** It needs work on several livestreams without a pause, so that one batch always begins before the other one ends. That is a backlog, and it is over after seconds. Shorter backlogs of 1,000 comments: 0 of 6 calls refused on two livestreams, 1 of 3 on four.
- **A long file holds the policy as long as its import takes,** here about 9 ms for each comment. A file of 500 lines, the most in one call, takes longer than 3 s, so an approval that comes early in it is refused once. The next call succeeds when the import is over.
- **Nothing is lost by the refusal:** the policy stays proposed, and the owner presses the button again.
- **Four livestreams are processed faster than before:** a backlog of 1,000 comments went through at 205 a second instead of 114, because the batches no longer wait for each other's audit entries. On one and on two livestreams nothing changed (about 55 and 115 a second): there the livestream itself sets the pace.
