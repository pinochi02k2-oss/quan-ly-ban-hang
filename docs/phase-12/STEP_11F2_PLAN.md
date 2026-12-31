# Phase 12 — 11.F part 2: a second order for goods that come after the sending (step plan)

**Status:** decided. The founder said yes to all three questions of §1 on 2026-12-29; question and answer are in Part 17 of the [appendix of ADR-016](../ARCHITECTURE_DECISION_RECORDS/appendix/ADR-016-history.md). Drafted 2026-12-27 and reviewed by a second agent (§9). **Built on 2026-12-31**; what was built, the tests and the limits are in the [Task Record](../tasks/2026-12-31-phase-12-11f2-later-orders.md). §2 describes the code before this step.

**Governing text:** [ADR-016](../ARCHITECTURE_DECISION_RECORDS/ADR-016-order-confirmation-post-submission-lock.md): T-11 (§2), §3.3 point 7 and "Review item after submission (T-11)", X-2 (the lock order), 11.E-B9 (a change request never adds goods). [PHASE_12_PLAN_PROPOSAL.md](PHASE_12_PLAN_PROPOSAL.md) §1, 11.F part 2.

**In short.** A buyer writes "one more A12", but their order is at the carrier already. Since step E3 nothing can be added to such an order. A person who looks at the comment then puts the goods into a second order of the same buyer in the same livestream. This order goes its own way: its own version, its own approval, its own parcel.

---

## 1. What the founder decided (2026-12-29: yes to all three)

| # | Question | Answer | Why it was proposed |
|---|---|---|---|
| 1 | On 2026-11-29 the founder chose for T-11: "tạo yêu cầu CHANGE làm hồ sơ ngoại lệ" (a `CHANGE` request is the record of the exception). May a **simple record** take its place, which nobody has to approve? | yes | Such a request now takes a second person (step E1). For a second order that person protects nothing: it is not sent before somebody approves a version with it, like every order. In a shop with one person there would be no second order at all, and the request would hold up others about the first order, because only one can be open. The record still says who, when, why, from which comment, and beside which order. *To know:* whoever may edit orders and also approve versions can make the second order and approve it alone. That is so for every order today |
| 2 | Is it also possible when the buyer's order of this livestream was **cancelled**? | yes | Today such a comment can only be dismissed. An order made by hand is no way out: it has no livestream, so it gets into no version, and LSC cannot send it |
| 3 | Is a **screen** for the comments that wait for a person the step after this one? | yes | The web has none (known since part 1). Without it a shop can use neither part of 11.F. The same screen would get the button that makes a new version for a livestream whose version was sent already. Today that goes through the API only |

Points 1 and 2 changed the text of ADR-016 (§4). Point 3 adds a step to Phase 12, after this one.

---

## 2. How it was before this step

| Subject | Fact | Code |
|---|---|---|
| The order for a comment | One for each buyer and livestream, found by its reference `live:<livestream>:<buyer>` | `OrderService.ensureLiveDraft` |
| The order is at a carrier, may be there, is being sent, has an open hold, or its late waybill was kept | The comment goes to a person with `REVIEW_AFTER_SUBMISSION`. The person gets the same answer (409) and can only dismiss it | `CommentProcessor.lineRefusal`, `ResolveReviewItem` |
| A comment that already gave a line is edited ("A12" becomes "A12 x2") | An item of the kind `COMMENT_EDITED`. It can only be dismissed (`REVIEW_NOT_ORDERABLE`). Before the sending staff change the order by hand; afterwards nobody can add the second piece | `CommentProcessor.intake`, `ResolveReviewItem` |
| The order was cancelled | The same with `ORDER_NOT_DRAFT` | same place |
| An order made by hand | Has no livestream. Every version is made from the orders of one livestream, so this order is never in one | `CreateOrder` (`livestreamId: null`), `SnapshotBuilder` |
| A new version after the first one was sent | `MarkStaleVersions` looks only at versions that were not sent. Afterwards somebody makes one: a consolidation (`POST /livestreams/{id}/consolidate`) makes a new batch; `POST /export-batches/{id}/regenerate` makes the next version of the old batch, and then "retry failed" on the version that was sent is refused. The orders that a carrier has are in the new version as `ALREADY_SUBMITTED`, and nobody can approve them | `versions.ts`, `domain/snapshot.ts` |
| Usage of the plan | Every new order is counted as one (`ORDER_CREATED`) | 0036 |
| `orders.source` | `REVIEW` exists and LSC never uses it. `POST /orders` accepts it with any reference | 0014, `orders.controller.ts` |

---

## 3. What people will notice

- **Whoever resolves a comment can say "in a new order"** and why. LSC makes the order at once and takes the goods from the stock.
- **The new order is a draft like any other.** Nothing is approved or sent by itself. It goes to the address that the first order names, as the buyer has it today. It has no shipping fee until staff set one, and none of the money of the first order.
- **A version that was approved but not sent yet is replaced** when a second order comes, and has to be approved again, as after every change of an order.
- **It counts as an order** in the usage of the plan.
- **The orders name each other** on their pages.
- **What the buyer writes later** goes into the second order as long as that is open. After the end of the livestream a person puts it there, because every comment that arrives then waits for a person.
- **Somebody has to make a new version** when the version of the livestream was sent already (question 3).

---

## 4. Text changes of ADR-016

They stand in ADR-016 since 2026-12-29. F-1 and F-2 are the founder's answers. F-3 is a technical choice, which the question to the founder did not name; the ADR says so.

| # | Where | New text, in short | Instead of |
|---|---|---|---|
| F-1 | T-11 in §2; §3.3, "Review item after submission", first point | The exception is a record of its own: who, when, why, the review item, the livestream, the first order with its content version, and the new order. Nobody approves the record. The new order needs the approval of a version like every order | "A `CHANGE` request records the exception (requester, approver, reason, before, after, times, result)" |
| F-2 | same place | The same is possible when the buyer's order of this livestream was cancelled | nothing: only "after submission" is there |
| F-3 | same place, "Work needed in 11.F" | Later comments of the buyer go into their newest order of this livestream that takes them by the rules of point 7 | "a defined target for later comments of that customer" (open) |

---

## 5. What will be built

### 5.1 Migration `0067_later_orders`
The first draft called the table `order_follow_ups`. That word is taken: a follow-up is a person asking about a parcel (`shipment_followups`).

- One row for each later order: `order_id` (the new one), `original_order_id` (always the buyer's **first** order of this livestream, also for a third one), `original_content_version`, `original_was` (`SUBMITTED` or `CANCELLED`), `no` (2 for the second order of the buyer, 3 for the third), `livestream_id`, `review_item_id`, `created_by`, `created_at`.
- One row for each order, for each review item and for each number. Composite foreign keys, RLS, grants for reading and adding only, and the triggers that refuse a change (as for `order_change_request_events`).
- A trigger checks what foreign keys cannot say: both orders and the review item are of one buyer and one livestream, the new order was made for this item and the original for none, the row says of the original what that is at this moment, and its person is the one who acts.
- No text at all. The reason is the `note` of the review item, where the note of a dismissal is today. An erasure of the buyer already empties it there. The audit entry names the review item and never the text, as today for a dismissal.

### 5.2 The API
- `POST /review-queue/{id}/resolve` with `CREATE_ITEM` takes two more fields: `newOrder: true` and `note`, the reason, which is required with it. A phone number or an e-mail in it is refused (as in E1). The permission (`orders.manage`), the `Idempotency-Key` and the rule about allowed variants (part 1) stay.
- **With `newOrder`:**
  - One of the buyer's orders of this livestream takes the goods after all (it is open, or it became free again), or there is no order yet: `409 ORDER_TAKES_GOODS`, and nothing is written. Two parcels where one is enough would be a mistake.
  - The orders were all cancelled: possible (question 2).
  - Not enough stock: `409 INSUFFICIENT_STOCK`. An order that holds nothing but a waiting line helps nobody. The item stays open.
  - An edited comment (`COMMENT_EDITED`): possible too. The quantity is what goes into the new order, so only the pieces on top. The new line names no comment, because the database allows one line for each comment (`order_items_source_comment_uq`); the record names the item. While one of the buyer's orders takes goods, staff change that one by hand, as before.
- **Without `newOrder`** everything stays as it is. `409 REVIEW_AFTER_SUBMISSION` then means: say `newOrder`, or dismiss.
- The answer names the order of the line (`order: {id, isNew}`). It still holds nothing about the buyer (RVW-06).
- `GET /orders/{id}` of a later order says `follows`: the first order, the reason, who and when. That of the first order says `followedBy`: all the later ones.
- `POST /orders` refuses a reference that begins with `live:` or `review:` (`400`). LSC finds its own orders by them.

### 5.3 The order that takes the goods
- **The target** is the newest order of the buyer in this livestream that takes the line. The rules for that stay the same: a draft takes a line from a comment, a confirmed order only from a person, and none when there is or may be a parcel. So the first order gets it when it became free again and the second one was sent. When there is no order yet, the first one is made, as today.
- **When none takes it,** the answer is that of the newest order that is not cancelled, or `ORDER_NOT_DRAFT` when all are cancelled.
- "Newest" goes by the number in the record, which is given under the lock of the livestream.
- So an automatic comment, a person without `newOrder` and an accepted AI proposal can add to an open second order. **Only a person can open one.**
- **The new order:** source `REVIEW`, reference `review:<review item>`, same buyer, same livestream. The address is the one that the first order names, with the text that it has today, if the buyer still uses it; else the default one; else none, and then it cannot be approved until it has one.
- The line, the stock and the event `order.changed` are those of every other line. The event brings the order into the version by itself when that was not sent yet. The audit entry of the new order is `order.opened_later`: which number it has, beside which order, what that one was, from which review item and comment, and the goods. The first line has no `order.item_added` of its own.

### 5.4 Locks
- The review item and its comment, as today. Then the livestream, the payment policies, the buyer, and then **all** orders of the buyer in this livestream by ascending id (X-2). Today a review item locks one order, because there is only one.
- The other orders are only read under their locks, never written.
- **A known deadlock stays** (CONS-1e, ADR-023 §6; LO-3 is not decided): a review item locks its comment before the livestream, comment processing the other way round. When the platform sends an edit of the same comment at the very moment in which somebody resolves it, PostgreSQL ends one of the two after a second. Nothing is written then: the person gets an error and tries again, or the queue does. New is only that it can also happen with an edited comment. Turning the order round for `newOrder` alone would let two people with the same item block each other.

### 5.5 The web
The page of a later order names the first one, with the reason. The page of the first one names all the later ones. The screen for the review queue is the step after this one (question 3).

---

## 6. Tests

| ID | What |
|---|---|
| CHG-13 | In each of the states of §2 a person opens a second order. The original is the same afterwards: content version, frozen item, stock, money. The new one has the links, no approval and no carrier row. Then the whole way: new consolidation, the original is `ALREADY_SUBMITTED`, the new order is approved by itself and gets its own waybill and COD |
| CHG-35 | The target of later comments: into the open second order; to a person when it is confirmed; into the first one when that became free again and the second was sent; `REVIEW_AFTER_SUBMISSION` when both were sent, and then a third order; past a cancelled one |
| CHG-36 | Refusals write nothing: `ORDER_TAKES_GOODS` (also without an order), `INSUFFICIENT_STOCK`, no reason, contact data in the reason, a variant that is not allowed, no permission, another shop. An edited comment |
| CHG-37 | Once only: the same key again; two people with the same item; two items of the same buyer at the same moment (one second order, the other line goes into it or is refused) |
| CHG-38 | Database: the record cannot be changed or removed, names orders of its own shop only, and one for each review item. The reference of `POST /orders` |
| CHG-39 | An erasure is refused while the second order is open. Afterwards the reason is gone from the review item. The export has both orders |
| LCK-20 | The new path in the list of all paths that write an order |
| LCK-21 | Forced pairs: a second order against an edit, a consolidation, a change request and a sending of the original |

The deliberate faults and the review by other agents are as in E1 to E4.

---

## 7. Own choices (technical, not for the founder)

1. **A table of its own instead of a third kind of change request.** A request needs a parcel that is known, and blocks others while it is open. Neither fits: the second order does not touch the parcel.
2. **It works in every state in which the original takes no goods for good reason,** also while nobody knows whether the carrier has it. If it turns out that there is no parcel, both orders are open, and staff can cancel one.
3. **`newOrder` is a word of its own,** not something that LSC does by itself after `REVIEW_AFTER_SUBMISSION`: a second parcel costs a second shipping fee.
4. **No shipping fee, no notes, no discount are copied.** They belong to the first parcel.
5. **For the new version the documents name the consolidation,** not `regenerate`: it leaves the batch that was sent as it is, so "retry failed" still works there. It needs a livestream that has ended, which is so whenever a version was sent.

---

## 8. Not in this step
- The screen for the review queue and the button for a new version (question 3): the next step.
- Moving a deposit from one order to the other.
- Putting two open orders of a buyer together.
- A livestream for an order made by hand.

---

## 9. Review

A second agent read the first draft against the code on 2026-12-27 and found nine points. All were checked in the code and are corrected here: question 1 did not say that it replaces the founder's own words, and said too little about who can approve; `regenerate` was missing; a version that was approved and not sent has to be approved again; second orders count in the usage of the plan; the target could lead to a needless third order; which order the record names; edited comments had no way; the reason could not have been erased; whose address is used.
