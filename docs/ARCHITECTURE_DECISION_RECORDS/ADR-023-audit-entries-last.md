# ADR-023 — Audit entries are written last, a weaker lock for the step-up, and one order for comments, orders and stock

**Status:** Accepted · 2026-12-24 by the founder ("Đồng ý cả chín", points 2 and 3) for **LO-1 and LO-2** · 2027-01-01 by the founder ("Đồng ý cả ba", question 5 of the [Phase 12 report](../phase-12/PHASE_12_REPORT.md) §8) for **LO-3** · proposed 2026-12-23. Accepted means the design is fixed. What of it is built is said in [PROJECT_STATUS](../../PROJECT_STATUS.md).

- **Source:** [ADR_LOCK_ORDER_PROPOSAL.md](../phase-12/ADR_LOCK_ORDER_PROPOSAL.md) (PR #145), with the lock map, the measurements and three reviews. Where this ADR and the proposal differ, this ADR applies.
- **When it is built:** LO-2 in step 0 and LO-1 in step 2 of [11.D](../phase-12/STEP_11D_PLAN.md). LO-3 is not built; it is a step of its own, and no code is written before the founder has approved its [plan](../phase-13/STEP_LO3_PLAN.md).
- **Effect on accepted ADRs:** LO-2 changes one term of ADR-016 §3.4, *Serialisation per actor*; it is changed there (11.D-A10). The audit chain and its anchoring (ADR-015) are not touched.
- No migration, no deploy. The R-13 switch stays off.

---

## 1. Context
Two transactions that take the same two locks in opposite order wait for each other (a deadlock). After one second PostgreSQL ends one of them with an error: a person gets a 500, or the worker starts again.

Every audit entry holds the hash of the entry before it. So only one transaction of a shop can write entries at a time: the database takes a lock at the first entry and holds it until the transaction ends.
1. Whoever has written an entry and then waits for anything can deadlock with whoever holds that thing and wants to write an entry.
2. From its first entry on, a transaction blocks every other change in the shop that writes an entry, even an unrelated one. While 300 comments from a file are processed in one go (about 3 s), an edit of an unrelated order in the same shop waits until the last comment is done.

A recorder wrote down the locks of a full test run (2026-12-23). 65 pairs of lock kinds were taken in both orders. 19 of them come from an audit entry that is written before the last lock is taken, and 13 from the step-up, which locks the acting person's row more strongly than it needs to. A pair is a possible deadlock, not a proven one, and the map shows only what the tests run.

---

## 2. Decision

### LO-1. A transaction writes its audit entries last
The code calls `AuditLog.record` where it does today. The entry is no longer written at that moment. It is kept with the transaction, and all entries are written together just before the commit, in the order of the calls.

- **All or nothing stays.** The entries are part of the same transaction. If writing them fails, nothing of the transaction is stored; if it is rolled back, its entries are gone too.
- **The chain stays.** The table, the trigger, the hashes, the check of the chain and the anchoring are not touched.
- **An entry must not get lost silently.** `record` refuses to work outside a transaction of `Db`, and the entries belong to the transaction, not to the database connection.
- **An error in an entry** shows up at the end of the transaction, not at the call. It names the action of the entry.
- **What a reader of the log sees.** The time of an entry (`occurred_at`) is the end of its transaction, no longer a moment within it: milliseconds later for most actions, seconds for a long import. Transactions that ran side by side stand in the order in which they ended.

Code that writes entries with its own SQL (opening a shop, the restore drill) is not changed.

**Three gaps are closed in the same step.** Today the early audit lock also keeps some transactions apart, although nobody planned that. Without these fixes LO-1 must not be built:

| At the same moment | Today | LO-1 alone | Fix in the same step |
|---|---|---|---|
| **The payment policy changes** while a batch of comments creates orders | The change waits for the batch. Then every order gets its new summary | An order that the batch has already created keeps its summary under the old policy until it changes | Every transaction that can create an order first locks the policy heads `payment_rules` and `shipping_fee` with `FOR SHARE` (ADR-016 §3.2). The approval of a policy then waits, for at most 3 s (`409 POLICY_BUSY`) |
| **Two livestreams have the same new buyer** in their batches | The second batch waits, then finds the buyer | The second batch is refused as a whole (409) | The second batch takes over the buyer that the first one has created |
| **A customer withdraws consent** while an automatic message is being sent | The withdrawal waits until the message is sent | The withdrawal is stored, and the message still goes out | Recording a consent and sending a message, automatic or by hand, both lock the customer row before anything else of this customer (`FOR NO KEY UPDATE`, so new orders of this customer do not wait) |

The first fix differs from the proposal, which locked the policy rows. The policy heads of 11.D come first (step 1) and take their place. They also exist for a policy that was never approved, a case that the lock on the rows did not cover. **This combination was not tried:** the proof of 11.D did not have it. So the forced runs of the step get a batch of comments against the approval of a policy, both ways round.

### LO-2. The step-up locks the person's row with `FOR NO KEY UPDATE`
ADR-016 §3.4 prescribed `SELECT … FOR UPDATE`. That also stops every transaction that only refers to this person, such as a payment they record. The weaker mode still lets only one step-up of a person run at a time, and a login still waits, because its code changes the row. The renewal of a session and records that only refer to the person no longer wait; nothing depends on that wait.

Steps 1 and 4 of 11.D rely on it; without it they would need another design, which was not tried. With the old lock, one person who does two things at the same moment can cause a deadlock: approving a batch and a step-up, or approving a policy and starting a File B. In the proof, 91 of 287 forced runs of these two pairs ended that way, and none with LO-2.

### LO-3. One order for comments, orders and stock
ADR-016 decided that comment processing and consolidation lock the orders first, by ascending id (X-2, R-05), and PR #142 built it. Two rules are added:
1. **Webhook event, livestream, comments, review items, then orders.** Resolving a review item, applying an AI proposal, an erasure and the retention job follow the order that comment processing uses. Several comments of one livestream are locked in the order in which they are processed. This closes CONS-1e of ADR-016 §6.
2. **Stock after orders, by ascending id.** A transaction that changes the stock of several variants locks them in this order before it changes the first one. A batch of comments does not know beforehand which variants it will need, so it locks all variants of the livestream's lineup. Consolidation locks these and the variants of every line in the livestream's orders, because staff may have added other products.

**The price of rule 2:** every change that touches one of these products (its stock, its price, an order that takes or returns it, a batch of another livestream) waits until the running batch is done, even if nobody has ordered that product. Before an AI provider is connected, its answers must be fetched before the locks are taken; otherwise these changes would wait for the provider.

These are rules. How each flow follows them belongs to the plan of the step, with its own tests.

---

## 3. Evidence
From one local machine, with a prototype that did not contain the three fixes:

| | Code of 2026-12-23 | Prototype of LO-1 and LO-2 |
|---|---|---|
| Full API suite, disposable PostgreSQL 16.16 | 1087 passed, 0 failed | 1087 passed, 0 failed, no test changed |
| Pairs of locks taken in both orders | 65 | 33 |
| Time for an edit of an unrelated order, started 0.8 s after a batch of 300 comments, three runs | 1.9–2.3 s | 0.010–0.022 s |
| A comment of a new buyer, changes of orders by staff and an approval at the same moment, 60 rounds ([proof of 11.D](../phase-12/STEP_11D_PROOF.md), §3) | 29 rounds with a deadlock | 0 rounds (together with the prototype of 11.D) |

How the three gaps were found: the first review found the withdrawn consent by reading, the second one the payment policy; both missed the new buyer. So the search was done by machine as well: the recorder wrote down every statement of the about 9,000 transactions that write an audit entry. Only 12 of their 90 use cases still read something after their first entry and then change something. Each of these reads was checked, and only the three cases matter. A third review then looked for a fourth case and found none.

---

## 4. Alternatives

| Option | Why not |
|---|---|
| Leave it as it is | The deadlock over one product (CONS-1b in ADR-016 §6) and the waiting during a file import stay. Every new flow adds to it; 11.D adds a long one |
| Move the entries to the end by hand, in the 15 of 90 use cases that still change something after their first entry | It would open the same gaps and need the same fixes, and the next new flow can bring the problem back without anybody noticing |
| Write the entries in a transaction of their own after the commit | An action could be stored without its entry |
| Several chains per shop | Changes what the chain proves, and the anchoring with it |
| Try again after a deadlock | The person still waits at least a second and the work is done twice. It can be added later as a safety net |
| A transaction for each comment | A batch would no longer be stored completely or not at all |

---

## 5. Consequences and risks
1. **There may be another gap.** The recording shows only what the tests run. The step repeats it on the code as it is then, and checks every use case that is new in the list.
2. **A message is delivered before its entry is written.** An error in the entry would come too late to stop it. This is harmless only while all channels are simulated.
3. **Some tests lose part of their meaning,** because they would pass even without the fixes they were written for: those that check when the audit lock is taken (STP-08 in three files, EXP-15, EXP-17, CON-07, CON-08) and those that force a deadlock that needs the early lock (EXP-18, the first case of CON-09). LOR-01 takes over that proof. The scripts in `apps/api/test/concurrency` describe the code of their time and stay as they are.
4. **A batch of comments keeps the policy heads until it ends.** During a busy livestream the approval of a payment policy can be answered with `POLICY_BUSY`. Today it waits without a limit. The step measures how often this happens.
5. **Memory.** An import of 10,000 lines keeps its entries until the commit: a few megabytes.
6. **With LO-3, a batch of comments holds the products of its livestream until it ends** (the price in §2). The step measures how long others wait.

---

## 6. What stays open
- **Until LO-3 is built, three cases can still deadlock:** a batch of comments and another change that take two products in opposite order; two batches that share one product and one new buyer; and two actions on the same comment (CONS-1e, or a review item and an AI proposal at the same moment).
- **LO-3 does not close these:** two livestreams at the same moment with the same two new buyers in opposite order; a statement import while one of its payments changes; comments while an account is being linked to a customer; and the 13 pairs of locks of §1 that no decision covers. They were not examined one by one.
- The notes in ADR-016 §6 about which findings are fixed (question 4 of the proposal) are written since 2027-01-01 (question 6 of the Phase 12 report).

---

## 7. Verification
The rows are in [TEST_STRATEGY](../TEST_STRATEGY.md) §2.6. LOR-09 belongs to LO-2, LOR-01 to LOR-08, LOR-10 and LOR-11 to LO-1, LOR-12 to LO-3. The second half of LOR-07 (the approval of a policy against the start of a File B) comes with the policy heads, before LO-1. Which of them are built is said there.
