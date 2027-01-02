# One order for the locks of comments, orders and stock (LO-3): step plan

**Status: APPROVED by the founder on 2027-01-01 ("Đồng ý cả 14 câu"), with yes to P-1.** Written the same day. The two rules were accepted before (founder, 2027-01-01, question 5 of the [report of Phase 12](../phase-12/PHASE_12_REPORT.md) §8). Their text stands in [ADR-023](../ARCHITECTURE_DECISION_RECORDS/ADR-023-audit-entries-last.md) §2, LO-3; what led to them in the [proposal](../phase-12/ADR_LOCK_ORDER_PROPOSAL.md). This plan says how each flow follows them. It put one question to the founder (§3, P-1).

**In short.** When two actions need the same two things and take them in opposite order, each waits for the other. PostgreSQL notices that after a second and ends one of them. The person gets an error and has to press again; nothing wrong is stored. Three such cases are left around comments. With one fixed order for everybody they cannot happen any more.

---

## 1. How it is today

| Flow | What it locks, in this order | Against the rules |
|---|---|---|
| A comment from the platform (`ProcessWebhookEvent`) | webhook event, livestream, payment policies, comments, buyers, their orders, then stock in the order of the comments | **Rule 2:** two comments that name B, then A take the stock of B first |
| Comments typed in (`ImportComments`) | the same without a webhook event, the buyers of the file before the comments | Rule 2, in the same way |
| End of a livestream (`ConsolidateLivestream`) | the same with all orders of the livestream, then the stock that is shared out again | **Rule 2:** the products come in the order of the comments; first all lines that lose goods, then all that get some |
| A person decides about a comment (`ResolveReviewItem`) | **review item, comment, livestream,** orders, stock | **Rule 1,** in the opposite direction (CONS-1e) |
| An accepted proposal of the AI (`ApplyAiReview`) | **comment, livestream,** orders, stock, and the review item at the end | **Rule 1** |
| Erasing a buyer (`lockForErasure`) | the customer, then addresses, orders, change requests, webhook events, comments, review items, messages | Rule 1 on paper only: since PR #148 it waits for nothing after the customer and answers `409 CUSTOMER_BUSY` instead |
| Clean-up by age (`RunRetention`, switched off) | comments with their review items, then webhook events | **Rule 1** |
| An order made by hand (`CreateOrder`) | payment policies, customer, order, then stock in the order of the lines | **Rule 2** |
| Cancelling an order, carrying out a change request | order, then stock by id | None |
| One line added, changed or removed; the stock of one variant | order, then one variant | None |

What can still go wrong between them, each seen or forced before: a batch of comments and another change that take two products in opposite order; two batches that share one product and one new buyer; two actions on the same comment.

---

## 2. What will be built

### 2.1 Rule 1: the livestream first, then the comment, then the review item
1. **`ResolveReviewItem`** reads the item and its comment without a lock, only to learn the livestream. Then it locks the livestream (only when goods go into an order), the comment and the item, and reads both again. Every check of today is made after that: the item is open, the text is the one that the person has read, goods may come from it. The answers stay the same.
2. **`ApplyAiReview`** does the same: it reads the comment, locks the livestream, the comment and its open review items by id, and then looks whether the comment still waits.
3. **`RunRetention`** redacts the webhook events first, then the comments. It locks these in the order in which they are processed (livestream, then `order_key`, then the id of the platform), then their review items.
4. **`lockForErasure`** takes webhook events, comments and review items before the orders. It still waits for nothing. This changes no behaviour; it keeps one order in the code, so that the next reader need not ask why this one differs.
5. **Taking comments in,** from a file or from the platform, begins with one statement that locks all comments that the transaction may change: those that it names and that exist already, and those of the livestream that still wait. Their order is the one of point 3. Only then the first comment is stored or changed. Today a file locks the existing ones one after the other, in the order of its lines.

### 2.2 Rule 2: stock by id, before the first change
1. **`CatalogRepository.lockVariants(tx, ids)`** (new): one statement, `SELECT … FROM product_variants WHERE id = ANY($1) ORDER BY id FOR NO KEY UPDATE`. This mode does not stop a transaction that only refers to the variant, such as a new line of another order that waits for stock.
2. **A batch of comments** reads the lineup, reads all its comments with the parser, and locks the stock once, after the orders and before the first line. Which products: §3, P-1. Then it goes through the comments one by one, as today. The parser is a pure function of the text and the lineup. The texts are locked, and a batch reads the lineup only once already today, so reading all comments first changes no result.
3. **A consolidation** also locks the variants of every line in the orders of the livestream, because staff may have added other products. Since nobody else can take these goods meanwhile, `shortfalls` of a run is always 0 from then on. The field stays.
4. **`CreateOrder`** locks the variants of all its lines before it adds the first one. The lines keep their order, and so does the answer.
5. **A guard in the code.** `takeStock` and `returnStock` remember, for each transaction, which variants it has locked and which it has changed. Changing one with a lower id than one before, without the lock, is an error of the programmer and throws. This is what `lockPaymentPolicies` does for the policies. Without it the next new flow could bring the problem back without anybody noticing.

### 2.3 Not in this step
- **Fetching the answers of an AI before the locks.** ADR-023 asks for it before a real provider is connected. Today only the simulated one exists, and production has none.
- **The 13 pairs of locks without a decision,** among them the statement import while one of its payments changes, and comments while an account is linked to a customer.
- **No migration, no change of the API, no new permission, no screen.**

---

## 3. A question for the founder, and a technical extra

**P-1. Lock only the products that the comments name?** The accepted rule says that a batch "does not know beforehand which variants it will need, so it locks all variants of the livestream's lineup". It can know: the parser runs before the first change (§2.2, point 2).

| | As accepted: the whole lineup | P-1: only what the comments name |
|---|---|---|
| Who waits for a running batch | Every change of any product of the livestream, also of one that nobody has ordered | Changes of the products that somebody in this batch orders. Most of them wait today already, from the moment the batch takes them |
| Deadlocks over stock | Closed | Closed |
| When a comment is not clear and an AI is asked | Nothing special | The whole lineup, because the AI can name any product of it |

**Proposed answer: yes.** It changes one sentence of an accepted rule, so it is the founder's decision. With a no the step is built as accepted; everything else in this plan stays the same. **Answered on 2027-01-01: yes.**

**P-2. New buyers of a batch are created first, sorted by platform and account** (technical, decided by the agent). ADR-023 names one case that LO-3 leaves open: two livestreams that get the same two new buyers in opposite order at the same moment. Once the batch has read its comments before the first change, it knows who will order, and can create these buyers in one fixed order before it locks the orders. Only for comments that lead to a line; nobody becomes a customer because of a "hello". A product that is archived at that very moment can then leave a customer without an order, which is harmless. **Where an AI is asked, this does not help:** nobody knows before its answer whether the comment is an order, so such a buyer is created in the loop, as today. The case is closed completely only when the answers are fetched before the locks (§2.3).

---

## 4. Tests

Tests first, each forced with the tool of the earlier steps (`support/interleave.ts`): one side stands still right after its first lock, the other runs until it waits, then both go on. On the code of today LOR-12 (a) to (e), LOR-13, LOR-15 and LOR-16 must fail with a deadlock; that run is part of the record. LOR-12 (f) should pass already, because an erasure waits for nothing since PR #148. LOR-14, LOR-17 and LOR-18 test what is new.

| ID | Expectation |
|---|---|
| LOR-12 | Both sides finish: (a) a person decides about a comment while the buyer edits it; (b) the same while an accepted proposal of the AI is carried out; (c) two batches with two products in opposite order; (d) a batch and an order made by hand; (e) a consolidation with a product that is not in the lineup; (f) an erasure and a batch with two comments in opposite order: the batch finishes, the erasure finishes or answers `409 CUSTOMER_BUSY` |
| LOR-13 | Two orders made by hand with the same two products in opposite order both finish, and each keeps the order of its lines |
| LOR-14 | P-1: a change of a product that no comment of the batch names does not wait for the batch; one that is named does. With an AI that is asked, every product of the lineup waits. (With a no to P-1: every product of the lineup waits) |
| LOR-15 | P-2: two livestreams with the same two new buyers in opposite order both finish, and there are two customers, not four. A comment that leads to no line creates no customer |
| LOR-16 | The clean-up by age and a webhook event that is being processed both finish. So do the clean-up and a file that names the same old comments in another order |
| LOR-17 | The guard: changing the stock of a lower id after a higher one without the lock throws; with the lock, or in ascending order, it does not. Every flow that changes stock runs under it in the full suite |
| LOR-18 | A review item that was closed, or whose comment was edited, between the first reading and the lock is refused as today (`REVIEW_ALREADY_CLOSED`, `COMMENT_CHANGED`), and nothing is written |

**Also:** the full API suite; `STK` and `CON` rows unchanged, above all the one that shares out the last piece; the chaos test with its counters for stock.

**Measured before and after, in the record:**
- how long a change of an unrelated product, and one of a product in the batch, waits during an import of 300 comments;
- LOAD-01 with a lineup of 200 variants. If the 95th percentile gets worse by more than a tenth, the step stops and comes back with numbers.

---

## 5. Risks

1. **A batch keeps the stock of its products until it ends.** That is the accepted price (ADR-023 §2 and §5 point 6). P-1 makes it smaller. Batches are short: the 300 comments of the measurement in ADR-023 took a few seconds.
2. **Reading without a lock, then again with one** (§2.1) is where a mistake would hide: a check that is made on the first reading only. LOR-18 is there for that, and the review looks at this point first.
3. **The guard could stop a flow that works today.** It throws only when a transaction goes downwards without the lock. The full suite runs every flow under it before the merge. In production it would end that one action with an error and change nothing.
4. **More rows locked at once** in a large lineup, if P-1 is refused: a livestream with 1,000 variants locks 1,000 rows for each comment that arrives alone. LOAD-01 measures it.

---

## 6. Order of work, and what changes in the documents

1. Tests LOR-12 (a), (b), LOR-16 and LOR-18, then rule 1.
2. Tests LOR-12 (c) to (f), LOR-13, LOR-14 and LOR-17, then rule 2 with the guard.
3. LOR-15, then P-2.
4. Measurements, full suite, review by a second agent, one PR.

Size: about ten files of code and two of tests. Documents in the same PR: ADR-023 (with a yes to P-1 its one sentence, and a note that the case of P-2 is closed where no AI is asked), ADR-016 §6 (CONS-1b, CONS-1e), `AUTOMATION_WORKFLOWS.md` §1 and §3, `TEST_STRATEGY.md`, the lock rules in `HANDOFF.md`, a Task Record. Because the PR touches ADR text, the founder approves its merge.

---

## 7. What an approval means

It allows this step on a branch with tests on disposable databases, with the answer to P-1. It does not allow a merge, a change of a real database or a deployment.
