# Proposal for ADR-023: audit entries are written last, and more rules for locks

**Status:** Proposed 2026-12-23 by the coordinating session. **LO-1 and LO-2 were accepted by the founder on 2026-12-24 and are now [ADR-023](../ARCHITECTURE_DECISION_RECORDS/ADR-023-audit-entries-last.md);** where the two texts differ, the ADR applies. **LO-3 and point 4 of §7 were accepted on 2027-01-01** ("Đồng ý cả ba", questions 5 and 6 of the [Phase 12 report](PHASE_12_REPORT.md) §8); LO-3 is in the ADR as well. What of it is built is said in [PROJECT_STATUS](../../PROJECT_STATUS.md). It changes how audit entries are written, one lock of ADR-016 §3.4, and the lock order around comments and stock. No migration, no deploy, and the R-13 switch stays off.

**Basis:** the code with PRs #142 to #144 (`ffab0bb`), merged on 2026-12-23 (`acc8c60`). A prototype of LO-1 and LO-2 was only used for the measurements below; it is in no commit. Three independent reviews read the proposal and the code. Their findings are worked in.

---

## 1. The problem

Two transactions that take the same two locks in opposite order wait for each other (a deadlock). After one second PostgreSQL ends one of them with an error: a person gets a 500, or the worker starts again.

ADR-016 §6 lists such findings:

| Finding | Flow | State |
|---|---|---|
| DL-1, DL-2 | Check of export versions | Fixed by PR #141 |
| REC-1 | Bank statement import | Closed by PR #140, except for one rare case that its Task Record names |
| CONS-1a, 1c, 1d | Comments and consolidation | Fixed by PR #142, except for rare cases that its Task Record names |
| CONS-1b | Comments against any other change that takes the same product | **Open** |
| CONS-1e | A comment that arrives again while its review is being resolved | **Open** |

### What the lock map shows
A temporary recorder wrote down the SQL of a full test run. A script then worked out which locks each transaction takes, and in which order. 65 pairs of lock kinds were taken in both orders:

| Cause | Pairs | Decision below |
|---|---|---|
| An audit entry is written before the last lock is taken | 19 | LO-1 |
| The step-up locks the acting person's row more strongly than it needs to | 13 | LO-2 |
| Comment processing, reviews and erasures take comments, orders, stock and review items in different orders | 20 | LO-3, at most these |
| Carrier rows, export versions and orders | 9 | none |
| Four single cases (statement import and confirming a line by hand, stock reservations, two step-ups of one person) | 4 | none |

A pair is a possible deadlock, not a proven one, and the map shows only what the tests run. It cannot show the effect of PR #142 either: the recorder does not see that rows locked together by one statement are the rows that are locked again later. That fix is proven by tests that force the flows against each other (CON-07 to CON-09).

### Why the audit lock matters most
Every audit entry holds the hash of the entry before it. So only one transaction of a shop can write entries at a time: the database takes a lock at the first entry and holds it until the transaction ends. This has two effects.
1. Whoever has written an entry and then waits for anything can deadlock with whoever holds that thing and wants to write an entry.
2. From its first entry on, a transaction blocks every other change in the shop that writes an entry, even an unrelated one.

**The second effect can be felt today.** While 300 comments from a file are processed in one go (about 3 s), an edit of an unrelated order in the same shop waits until the last comment is done. Comments that arrive one by one hold the lock for a few milliseconds each, so nobody notices them.

---

## 2. Proposed decisions

### LO-1. A transaction writes its audit entries last
The code calls `AuditLog.record` where it does today. The entry is no longer written at that moment. It is kept with the transaction, and all entries are written together just before the commit, in the order of the calls.

- **All or nothing stays.** The entries are part of the same transaction. If writing them fails, nothing of the transaction is stored; if it is rolled back, its entries are gone too.
- **The chain stays.** The table, the trigger, the hashes, the check of the chain and the anchoring are not touched.
- **An entry must not get lost silently.** `record` refuses to work outside a transaction of `Db`, and the entries belong to the transaction, not to the database connection.
- **What a reader of the log sees.** The time of an entry (`occurred_at`) is the end of its transaction, no longer a moment within it: milliseconds later for most actions, seconds for a long import. And transactions that ran side by side stand in the order in which they ended.

Code that writes entries with its own SQL (opening a shop, the restore drill) is not changed.

**LO-1 alone would open three gaps. They are closed in the same step.** Today the early audit lock also keeps some transactions apart, although nobody planned that. Each case below was forced, once on today's code and once on the prototype:

| At the same moment | Today | LO-1 alone | Fix in the same step |
|---|---|---|---|
| **The payment policy changes** while a batch of comments creates orders | The change waits for the batch. Then every order gets its new summary | An order that the batch has already created keeps its summary under the old policy until it changes. The dashboard and the customer data export show it; order pages and export files calculate anew | A flow that creates orders locks the policy rows first (`FOR SHARE`, as the start of a File B does), and approving a policy locks its rows in the same order, by id. The change then waits, as today. Not covered: the very first version of a policy, if it is proposed and approved while the batch is already running |
| **Two livestreams have the same new buyer** in their batches | The second batch waits, then finds the buyer | The second batch is refused as a whole (409) | The second batch takes over the buyer that the first one has created |
| **A customer withdraws consent** while an automatic message is being sent | The withdrawal waits until the message is sent | The withdrawal is stored, and the message still goes out | Recording a consent and sending a message both lock the customer row before anything else of this customer (`FOR NO KEY UPDATE`, so new orders of this customer do not wait) |

The fixes also close two faults of today's code, both found by reading. Messages sent by hand have the third gap already. And the start of a File B can deadlock with the approval of a policy, because the two lock the same rows in different order.

### LO-2. The step-up locks the person's row with `FOR NO KEY UPDATE`
ADR-016 §3.4 ("Serialisation per actor") prescribes `SELECT … FOR UPDATE`. That also stops every transaction that only refers to this person, such as a payment they record. The weaker mode still lets only one step-up of a person run at a time, and a login still waits, because its code changes the row. The renewal of a session and records that only refer to the person no longer wait; nothing depends on that wait. One term changes in ADR-016 §3.4.

### LO-3. One order for comments, orders and stock
ADR-016 already decides that comment processing and consolidation lock the orders first, by ascending id (X-2, R-05). PR #142 builds that. Two rules are missing:
1. **Webhook event, livestream, comments, review items, then orders.** Resolving a review item, applying an AI proposal, an erasure and the retention job follow the order that comment processing uses. Several comments of one livestream are locked in the order in which they are processed. This closes CONS-1e.
2. **Stock after orders, by ascending id.** A transaction that changes the stock of several variants locks them in this order before it changes the first one. A batch of comments does not know beforehand which variants it will need, so it locks all variants of the livestream's lineup. Consolidation locks these and the variants of every line in the livestream's orders, because staff may have added other products.

**The price of rule 2:** every change that touches one of these products (its stock, its price, an order that takes or returns it, a batch of another livestream) waits until the running batch is done, even if nobody has ordered that product. Today every change in the shop waits for the batch, so this is still better than now. Before an AI provider is connected, its answers must be fetched before the locks are taken; otherwise these changes would wait for the provider.

These are rules. How each flow follows them belongs to a step plan with its own tests.

### What stays open
- **After LO-1 and LO-2 only:** three cases can still deadlock: a batch of comments and another change that take two products in opposite order; two batches that share one product and one new buyer; and two actions on the same comment (CONS-1e, or a review item and an AI proposal at the same moment, seen on 2026-12-23). LO-3 closes all three.
- **After all three:** the 13 pairs without a decision in the table above. They were not examined one by one.
- **After all three:** two livestreams processed at the same moment, with the same two new buyers in opposite order. Both want to create these buyers, so a deadlock is still possible. **Comment processing is therefore not free of deadlocks, only much less exposed.**
- **A fault of today's code that no decision here touches:** an erasure misses an order or a comment of the same customer that is being created at that very moment. It reports success, and the name, the phone number and the address stay in the new order. Proven with a forced test on 2026-12-23. It gets a fix of its own.

---

## 3. Evidence

| | Today's code | Prototype of LO-1 and LO-2 |
|---|---|---|
| Full API suite, disposable PostgreSQL 16.16 | 1087 passed, 0 failed | 1087 passed, 0 failed, no test changed |
| Pairs of locks taken in both orders | 65 | 33 |
| Time for an edit of an unrelated order, started 0.8 s after a batch of 300 comments, three runs | 1.9–2.3 s | 0.010–0.022 s |
| The three cases of LO-1, forced | right | wrong, as described there |
| Added on 2026-12-23 by the [proof for 11.D](STEP_11D_PROOF.md), §3: a comment of a new buyer, changes of orders by staff and an approval at the same moment, 60 rounds | 29 rounds with a deadlock | 0 rounds (together with the prototype of 11.D) |

The figures come from one local machine. The prototype did not contain the three fixes.

**How the three cases were found.** The full suite passes with the prototype, because no test forces them. The first review found the consent case by reading, the second one the policy case; both missed the new buyer. So the search was done by machine as well: the recorder wrote down every statement of the about 9,000 transactions that write an audit entry. Only 12 of their 90 use cases still read something after their first entry and then change something. Each of these reads was checked, and only the three cases matter. The other reads are of rows that the transaction has locked itself, or of something (a price, an address, the policy for an order that exists already) where the result is the same as if the other change had come a moment earlier or later. After that, a third review looked for a fourth case and found none.

---

## 4. Not chosen

| Option | Why not |
|---|---|
| Leave it as it is | CONS-1b stays, and with it the waiting during a file import. Every new flow adds to it; 11.D adds a long one |
| Move the entries to the end by hand, in the 15 of 90 use cases that still change something after their first entry | It would open the same gaps and need the same fixes. And the next new flow can bring the problem back without anybody noticing. PR #141 did this for one flow, because that one failed in the tests |
| Write the entries in a transaction of their own after the commit | An action could be stored without its entry |
| Several chains per shop | Changes what the chain proves, and the anchoring with it |
| Try again after a deadlock | The person still waits at least a second and the work is done twice. It can be added later as a safety net |
| A transaction for each comment | A batch would no longer be stored completely or not at all |

---

## 5. Risks

1. **There may be another gap.** The recording shows only what the tests run. The step repeats it on the code as it is then, and checks every use case that is new in the list. Until PR #142, consolidation relied on the audit lock as well: with LO-1 it would have overruled changes by staff more often. That is why PR #142 had to come first.
2. **An error in an entry shows up at the end** of the transaction, not at the call. The error has to name the action of the entry; this is still to be built. A message is delivered before that point. This is harmless only while all channels are simulated.
3. **Some tests lose part of their meaning,** because they would pass even without the fixes they were written for. Seven check when the audit lock is taken (STP-08 in three files, EXP-15, EXP-17, CON-07, CON-08). Four force a deadlock that needs the early lock (the three cases of EXP-18, the first case of CON-09). LOR-01 below takes over that proof. The scripts in `apps/api/test/concurrency` describe the code of their time and stay as they are.
4. **Memory.** An import of 10,000 lines keeps its entries until the commit: a few megabytes.

---

## 6. Steps and tests

0. **PR #142:** merged on 2026-12-23.
1. **LO-1 with its three fixes, and LO-2,** in one PR. The prototype of LO-1 and LO-2 had about 40 lines of code; the fixes come on top. It is best done before 11.D: the proof that 11.D needs first (Phase 12 plan, Q5) then has one lock less to follow.
2. **LO-3,** with a step plan of its own. 11.D does not depend on it.

| ID | Step | Expectation |
|---|---|---|
| LOR-01 | 1 | A transaction that has recorded an entry and then waits for a row holds no audit lock |
| LOR-02 | 1 | Entries are in the chain in the order of the calls, also with two transactions at once and several entries in each; the check of the chain passes |
| LOR-03 | 1 | An entry that cannot be written leaves nothing of the transaction, and the error names its action. After a rollback, the next transaction on the same connection loses no entry and gets none of the old ones |
| LOR-04 | 1 | A refused step-up still stores its failure together with its entry |
| LOR-05 | 1 | `record` outside a transaction of `Db` is refused, also after the transaction has ended |
| LOR-06 | 1 | Consent: no message is marked as sent after a withdrawal has been stored. Automatic and by hand |
| LOR-07 | 1 | Policy: after a change of an existing policy during a batch, every order has its summary under the new version, also the orders that the batch had already created. An approval and the start of a File B, forced against each other, both finish |
| LOR-08 | 1 | New buyer: two batches with the same new buyer both succeed, and there is one customer |
| LOR-09 | 1 | Two step-ups of one person run one after the other; a payment by the same person does not wait for a step-up |
| LOR-10 | 1 | An unrelated edit does not wait for a running batch of comments |
| LOR-11 | 1 | CONS-1b over one product, forced: both sides finish |
| LOR-12 | 2 | CONS-1e, forced: both sides finish. The same for two products in opposite order: two batches, a batch and an order made by hand, and a consolidation with a product that is not in the lineup. The same for two comments in opposite order: an erasure and a batch |

---

## 7. Decisions for the founder

1. **LO-1,** audit entries written last, with its three fixes? Recommended: **yes**. *Accepted 2026-12-24.*
2. **LO-2,** the weaker lock in the step-up, with the one term in ADR-016 §3.4? Recommended: **yes**. *Accepted 2026-12-24.*
3. **LO-3,** the two rules for comments, orders and stock, with their price? Recommended: **yes**. *Accepted 2027-01-01.*
4. **Notes in ADR-016 §6** that DL-1, DL-2, REC-1, CONS-1a, 1c and 1d are fixed, with the rare cases that are left? Recommended: **yes**. *Accepted 2027-01-01, as part of question 6 of the Phase 12 report.*
