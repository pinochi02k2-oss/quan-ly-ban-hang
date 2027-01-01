# Phase 12 — 11.E: step plan (change requests, then the lock after submission)

**Status:** 2026-12-24, fourth draft, after three reviews by a second agent (§12). E1 is built (2026-12-26, migration 0065, [Task Record](../tasks/2026-12-25-phase-12-11e-e1.md)), and so is E2 (2026-12-26, migration 0066, [Task Record](../tasks/2026-12-26-phase-12-11e-e2.md); what is different from the plan: §5, E2, point 12); both were merged on 2026-12-26. E3 is built as well (2026-12-27, no migration, [Task Record](../tasks/2026-12-26-phase-12-11e-e3.md); §5, E3, point 5), and so is E4, the last step (2026-12-27, no migration, [Task Record](../tasks/2026-12-27-phase-12-11e-e4.md); §5, E4, point 6). **The founder accepted all four points of §1 on 2026-12-24** ("Đồng ý cả chín"). They are in [ADR-016](../ARCHITECTURE_DECISION_RECORDS/ADR-016-order-confirmation-post-submission-lock.md) §3.10, where B-1 to B-15 are called `11.E-B1` to `11.E-B15`.

**Basis:** ADR-016 §3.3 (D2.1 to D2.7, the cancellation table), the late waybill (K-1 to K-8) and the two roles of X-1 (§3.6), the approved plan of Phase 12 (Q6, Q7), and the code of PR #153 (`6efad1d`, migrations up to 0060). 11.H.3 brings 0061 (`0069` since 2026-12-31). The migrations of this plan take the next free numbers when they are merged.

**In short.** Before 11.E staff could still edit an order whose parcel was already at the carrier (tried, §11). LSC and the carrier then held two different orders, and nobody was told unless the COD changed. After 11.E such an order is locked. Whoever wants to change or cancel it makes a request, a second person decides, and staff do the change on the carrier's portal and record what the carrier answered. LSC never calls the carrier for this.

---

## 1. What has to be decided first

| # | For the founder | Recommended | Without it |
|---|---|---|---|
| 1 | The text changes B-1 to B-15 of ADR-016 (§3). The first twelve change or add a rule | yes | Nothing of this plan can start |
| 2 | A change request cannot add goods. Goods that the buyer wants on top become a new order (T-11). Only a change that the carrier did not carry out can be undone | yes | A request would reserve stock for goods that are not in the parcel |
| 3 | An order counts as open for an erasure while a request about it is open. A cancellation stays open until the refund is done | yes | A buyer can be erased in the middle of a cancellation, while the shop still owes them money. Today that is possible as well (tried, §11) |
| 4 | An order can still be cancelled directly, as today, once **the carrier itself** has reported that the parcel came back or was cancelled (B-5) | yes | Returned goods never come back into the stock of LSC. In a shop with one person, an order whose parcel was cancelled can never be ended. *The price of "yes":* whoever cancels a parcel on the portal can end the order without a second person, as soon as the carrier has reported it |

Everything else in this plan is a technical decision of the coordinating session (§10).

---

## 2. What people will notice

- **An order at the carrier cannot be edited, confirmed or cancelled directly.** The answer is `409 ORDER_LOCKED_AFTER_SUBMISSION`. Payments stay possible. The web has no screen for editing or cancelling an order today, so nothing disappears there; the new screens are the first ones for it.
- **Nobody can decide a request at first.** The owner gives the new role to an owner or a manager, never to themselves. The person who asks cannot decide.
- **A shop with one person can make requests, but nobody can decide them** (Z-5, no exception). Such a shop cannot change or cancel a sent order in LSC, except in the case of question 4. It can withdraw a request (B-1).
- **While a cancellation is pending, LSC refuses to record or verify a refund for this order** (U-1, U-5).
- **LSC does not tell the carrier anything.** An approved change is only done when staff have made it on the portal. A list shows what is still to do.
- **A comment or a review item no longer adds goods to a sent order.** The review item stays open until 11.F part 2 brings the new order. Until then staff make an order by hand.
- **After a change of the COD,** the carrier's COD statement still shows a difference, because LSC keeps what the carrier accepted at first. A person closes the exception. The request explains it.

---

## 3. Text changes of ADR-016

B-1 to B-12 change or add a rule. B-13 to B-15 say how an existing rule is read. B-16 came later (Founder Decision of 2026-12-29) and changes a rule.

"The parcel that counts" is the kept late waybill if there is one (K-7), otherwise the only parcel of the order.

| # | Where | New text, in short | Why |
|---|---|---|---|
| B-1 | D2.6, status | An undecided request can be **withdrawn** (`WITHDRAWN`) by anybody with `orders.manage`, with a reason, audited. An approved one cannot | Where nobody can decide, the request would stay open for ever, and U-1 would block every refund of the order for ever |
| B-2 | D2.1 (K-2) | An order with an **open hold** (a waybill that came late) is locked too. Until the hold is decided, no request can be made or approved | A parcel may exist with the content as it was sent. Consequence: in a shop with one person nobody can decide a hold, so such an order stays frozen |
| B-3 | D2.6, O-08 C-1, CHG-06 | The last sending **failed for certain** (`FAILED_RETRYABLE`), and the evidence rule C-2 says that nothing can be at the carrier: there is no step on the portal. An approved **change** closes the carrier row in the same transaction. An approved **cancellation** closes it together with the cancellation of the order, at once or after the refund. If the evidence is not enough, the request is refused | There is no parcel that somebody could change or cancel on the portal, and the cancellation table has no line for this case. The row stays live until the end, so the order stays locked while it waits for a refund |
| B-4 | Cancellation, 3a and 3d; the states of a parcel | A parcel whose cancellation **a person recorded** can still move. When the carrier reports any state from the pickup on, whatever time the report carries, the parcel takes that state. An exception opens, the COD is compared again, and the request ends as `FAILED`, as in 3d, unless the order is cancelled already. A cancellation that the carrier itself reported or confirmed stays final | The ADR asks for an exception only. The parcel would stay `CANCELLED` in LSC while it is on its way: no COD check, no tracking, and the buyer could be erased. If settling the exception released the refund, one person could go around the second one |
| B-5 | D2.4 (`CancelOrder`), LCK-05, CHG-06 | The order can be cancelled directly, under the rules of today (no money held), when the carrier itself has reported `RETURNED` or `CANCELLED` for the parcel that counts, no other parcel of the order is moving (K-4.5), and neither a hold nor a request is open. Its content stays locked | Nothing is at the carrier any more, and the proof comes from the carrier, not from the person. The ADR leaves returns out, and the lock would close the way that works today |
| B-6 | Cancellation, CHG-06 | A parcel **without tracking** (sent with a File B or by hand on the portal, so without a shipping account): in an approved cancel request a person can also record, with a file, that it **came back**. The parcel then becomes `RETURNED` and the order can end. This is a small exception to "returns are outside Phase 11" | The carrier never reports anything to LSC about such a parcel. Without this line its order could never be ended after a return, which works today |
| B-7 | D2.6, "Unknown outcome", CHG-04 | `409 CARRIER_OUTCOME_UNKNOWN` also while the row waits for a person (`MANUAL_RECONCILIATION`) or for the result file of the portal (`MANUAL_SUBMITTING`) | Nobody knows yet whether there is a parcel |
| B-8 | D2.6, new; C-1 | While a request is open, nothing of this order is sent (`CHANGE_REQUEST_OPEN`), and a refused retry does not close its failed row. Looking an unknown result up stays allowed | Otherwise "retry failed" sends the old content after somebody has asked for a change, or unlocks the order in the middle of a request |
| B-9 | D2.6, `CHANGE` | What a change may contain depends on the parcel (table in §5, E1). It never adds goods (question 2) and never removes the last product; that is a cancellation. A part of a change that the carrier did not carry out can be **undone** by another request, which puts back what the parcel holds, at the old price and discount | A line cannot be taken out of a parcel that is on its way. Without an undo, a refused change would leave the order different from the parcel for ever |
| B-10 | D2.6, table | Every recorded outcome is a row of its own in an append-only table, with the parcel it belongs to. For a change it is recorded for each part: address, notes, goods, money. The columns of the request hold the latest one | `UNKNOWN` is followed by another outcome. The first one and its file must stay. The portal can take the new address and refuse the new quantity |
| B-11 | D2.6, table | Name, phone, address line and notes in a request are sealed like in the order, and are covered by erasure, data export and key rotation | The ADR asks for `before` and `proposed` and does not say how personal data in them is kept |
| B-12 | D2.6, outcome | The outcome is recorded with `orders.manage`. Values: `SUCCEEDED`; `FAILED` with one of `REFUSED`, `NOT_SUPPORTED`, `NOT_CARRIED_OUT`, `AFTER_PICKUP`, `MONEY_KEPT`; `UNKNOWN`. `MONEY_KEPT` ends an approved cancellation when the shop keeps the money; the order stays as it is | The ADR names the outcomes, not who records them nor the values. Without `MONEY_KEPT` such a request would stay open for ever |
| B-13 | Cancellation, 3a | The carrier's own report `CANCELLED` is a confirmation of the carrier. It needs no file | It is stronger than a picture of a screen |
| B-14 | D2.4 against D2.7 | Resolving a review item answers `409 REVIEW_AFTER_SUBMISSION`, not `ORDER_LOCKED_AFTER_SUBMISSION` | The two points name different codes. RVW-03 has the first one |
| B-15 | U-4 | A `REVERSAL` counts as a refund | It lowers the money received in the same way |
| B-16 | U-1, U-4, U-5 | While a cancellation is open, refunds also wait for an open hold and for another parcel of the order that is moving (picked up and not returned) | The buyer could have the money back while a second parcel brought the goods |

The words of LCK-05, CHG-04, CHG-06 and CHG-10 in `TEST_STRATEGY.md` follow these changes.

---

## 4. The steps

One pull request each, with a Task Record, a review by a second agent and green CI. Every step can be deployed without the next one.

| Step | Content | Migration | Tests |
|---|---|---|---|
| E1 | The table, the role `order_change_approver`, the request of the kind `CHANGE`: ask, decide, withdraw, record the outcome, lists | yes | CHG-01 to 05, 07, 08; CV-07 (its path); ROL-30 to 34, 37 to 39 |
| E2 | The request of the kind `CANCEL_AFTER_SUBMISSION`: evidence, parcel cancelled, refund rule, end of the order, watching the parcel afterwards | yes, a small one | CHG-06, 07, 09 to 12, 14 |
| E3 | The lock, with everything that writes the content of an order, and the answer for review items | none | LCK-01 to 12, 20 and 21; RVW-03 (the code) |
| E4 | The screens | none | an end-to-end test on CI; web tests |

**Order**
- Requests come before the lock (Phase 12 plan, §2). The other way round there would be a time in which nobody can change a sent order at all.
- E1 and E2 need nothing of 11.D. They share no operation with its steps 0 to 3, only lists, documents and migration numbers. So another session can build them at the same time.
- E3 comes after step 4 of 11.D. Both change `CommentProcessor.orderLine` and the review of comments.
- E4 can be built beside E3, once E2 is merged.
- The migration of the role in E1 and the one in step 5 of 11.D follow the same pattern. The second one copies the first.

**Rows that a step can meet only in part**

| Row | What is missing, and when it comes |
|---|---|
| CHG-01, CV-07 | `content_version` exists after step 3 of 11.D. Its triggers count the change by themselves; the test is extended there or here, whichever comes second |
| CHG-07 | E1 for a change, E2 for a cancellation |
| ROL-30 to 34, 37 to 39 | E1 has the halves about `order_change_approver`. The halves about `order_confirmer` are in step 5 of 11.D |
| LCK-10, 11 | Partly done since 11.B.11. E3 adds the runs with the lock in place |
| RVW-03 | E3 has the refusal. The way through a new order is 11.F part 2, with CHG-13 |
| LCK-13 to 19 | 11.I |

**Before E1:** one error of today's build that was found while preparing this plan is repaired in a pull request of its own (§11, B). B-3 uses the same closing of a failed row.

---

## 5. The content of each step

### E1: table, role, change request
1. **Migration**
   - `order_change_requests` as in D2.6, for both kinds. In clear: ids, codes, amounts, quantities, the version of the order, the frozen export item with its `item_hash`, and what the carrier holds (`cod_sent`, waybill, the carrier row or the kept waybill). Sealed: name, phone, address line, notes (B-11). `CHECK (decided_by <> requested_by)`. A partial unique index: one open request (`REQUESTED`, `APPROVED`) per order.
   - A guard trigger. The facts of a request never change. The states only go `REQUESTED` → `APPROVED`, `REJECTED` or `WITHDRAWN`, and `APPROVED` → `APPLIED` or `FAILED`. The sealed columns change only through an erasure or the key rotation.
   - `order_change_request_events`, append-only: one row per recorded outcome, with the parcel, the part (for a change), the person or the carrier's event, the result, the note, the file and its hash (B-10).
   - The guard that refuses a new carrier row and a restart while a hold is open (0052, 0055) also asks for an open request (B-8), with a message of its own that the code turns into `CHANGE_REQUEST_OPEN`. So a second barrier stands behind the check in the code.
   - The permission `orders.change_request.approve` (privileged) and the role `order_change_approver`, along the lines of `0042`: an exclusive group of its own, given only by the owner, only to a `shop_owner` or `shop_manager`; its row in `dedicated_role_permissions`; the role in every existing shop, without a member. The migration stops if a shop already has a role with this code.
   - Two kinds of notification.
2. **A module `order-changes`.** One use case each for: ask, decide, withdraw, record an outcome, read. The change itself goes through `OrderService`, with an explicit exemption from the lock that carries the id of the request into the audit entry. It never touches `order_export_items`, `approval_items` or `shipments`, and `carrier_batch_results` only as B-3 says.
3. **To ask** (`orders.manage`, also an operator): the order must be locked, otherwise `409 ORDER_NOT_LOCKED` ("change it directly"). Then the checks: open hold (`ORDER_HOLD_OPEN`), unknown result (B-7), another open request (`CHANGE_REQUEST_OPEN`), and what the parcel that counts allows:

   | State of the parcel | Address, notes, money (shipping fee, discounts) | Less of a product | Undo a part that was not carried out |
   |---|---|---|---|
   | the last sending failed for certain (B-3) | yes | yes | not needed |
   | not picked up (`CREATED`, `PICKUP_PENDING`, or no shipment yet) | yes | yes | yes |
   | on its way, including `DELIVERY_FAILED` | yes | no | yes |
   | `DELIVERED` | no | no | yes |
   | `RETURNING`, `RETURNED`, `CANCELLED` | no | no | no |

   **What the parcel holds** is the content of the order when it was sent, with every part that was carried out since. Each request stores it as `before`, part by part (address, notes, goods, money):
   - A part whose last change has no known outcome yet cannot be changed again (`CHANGE_OUTCOME_MISSING`).
   - If the last change of a part was carried out, `before` is the order as it is. If not, it is the `before` of that change.
   - An undo sets a part back to `before`: the address, a quantity, a removed line, its price and its discount. When the stock is short, the request is refused as a whole (`INSUFFICIENT_STOCK`), so no line ends on the waiting list. The ways that exist cannot be used for it: adding a line takes the price of today and puts a short line on the waiting list.

   A parcel without tracking always looks "not picked up" to LSC. For less of a product, the person who asks has to state that the portal shows no pickup, and the approver sees that LSC does not track this parcel.

   The new address is one of the buyer's addresses. It is frozen in the request, so the approver decides about exactly what will be stored. The reason is refused when it contains contact data, as elsewhere.
4. **To decide.** The route asks for `orders.read`; the operation does the rest and writes every refusal as an audit entry in a transaction of its own (W-4). In this order: the shop's role lock (shared), the permission, `shop_owner` or `shop_manager` at this moment, not an operator, not the person who asked (`403 SEPARATION_OF_DUTIES`). Then the order is locked, and the checks of point 3 are made again with the state of now: no hold is open, the result is known, the parcel still allows it, and the order still has the version that the request names. If not, the decision is refused and the request stays open; it can be rejected or withdrawn. An approved change is applied in the same transaction and the request ends as `APPLIED`. The event `order.changed` opens the COD exception through the existing consumer.
5. **After a failed sending (B-3):** the approval of a change closes the row as `FAILED_FINAL` with the code that exists (`STALE_AFTER_FAILURE`). The order is free again. The recheck after `order.changed` puts it into the next version, which needs its own approval.
6. **The outcome on the portal** is still recorded after `APPLIED`. "Goods" and "money" count as carried out only when the new COD is on the portal too. A part that was not carried out stays in the list "to do" until it is undone or changed again, or until the parcel is `CANCELLED` or `RETURNED`.
7. **Nothing is sent while a request is open** (B-8): one check in `SubmitApprovedItem`, beside the one for the hold, only before a new sending and before a failed row is closed, and the same in the start of a File B. With it an order with an open request always stays locked. A test holds this.
8. **Who is told:** a new request goes to the people who can decide it, except the one who asked. If nobody can, the owner is told so. A decision goes to the person who asked.
9. **Lists to extend:** tenant tables, functions and triggers, the cross-tenant test, permissions and dedicated roles (API and web), the columns of the key rotation, the data export and the erasure, the queue routes of 11.H.4, `EVENT_CATALOG`, OpenAPI and the web's types.
10. **Erasure (question 3):** the check for open orders also asks for an open request. A change that is applied but not yet made on the portal needs no rule of its own: its parcel has not ended, so the order counts as open today already. A finished request loses its sealed columns together with the address of its order.

### E2: cancellation
1. **Migration (B-4, B-6):** a mark on the parcel, "a person recorded its end, and the carrier has not confirmed it". Only a parcel with this mark can leave `CANCELLED`, and only for a state from the pickup on. The database guard and the state rules in the code get this one new step, nothing else.
2. **To ask:** the parcel that counts must exist and must not be picked up. If the result is there but the shipment is not yet (some seconds), the answer is `SHIPMENT_NOT_READY`. After a pickup it is `CANCEL_NOT_POSSIBLE_AFTER_PICKUP`. Also possible, with nothing to do on the portal: the parcel has already ended as `CANCELLED` or `RETURNED`, whoever recorded it, or the last sending failed for certain (B-3).
3. **To record the outcome** (only after the approval):

   | Outcome | File | Effect |
   |---|---|---|
   | `SUCCEEDED` | needed, and the person states that the carrier's page shows no pickup | the parcel becomes `CANCELLED`. The carrier row stays `SUCCEEDED`, the order stays locked |
   | `SUCCEEDED`, came back (B-6, only without tracking) | needed | the parcel goes to `RETURNED` along the allowed states |
   | `FAILED`, `AFTER_PICKUP` | needed | the request ends as `FAILED`. Nothing else changes (3d) |
   | `FAILED`, any other reason | possible | the same (3b) |
   | `UNKNOWN` | possible | nothing changes. The request stays in the list until another outcome comes (3c) |

   `SUCCEEDED` is refused when LSC already shows a pickup. If the carrier reports a state from the pickup on for the parcel that counts, after the approval, the request ends as `FAILED`, `AFTER_PICKUP`, without a person. A second parcel that moves opens its exception, as today (K-7), and stops the end of the order (point 7), but does not end the request. The file follows H-6 (PNG, JPEG or PDF, at most 2 MB, content checked, hash stored and compared on every read, every read audited). The code of the hold evidence is shared, not copied.
4. **The parcel.** The end that a person records is stored as an event of the parcel with the source `MANUAL`, and `shipment.status_changed` is sent, so that open follow-ups stop. It must not move `last_event_at`: with it, a pickup reported with an earlier time is only stored and nobody is told (tried, §11, C).

   When the carrier reports `CANCELLED`:
   - before anybody recorded it, the consumer of `shipment.status_changed` records the outcome (B-13);
   - after a person recorded it, taking in the report removes the mark. Today such a report changes nothing and sends no event, so this must happen in `IngestTrackingEvents` itself.

   "Reported by the carrier", here and in B-5, always means an ended parcel **without the mark**. The event alone does not say who recorded the end.
5. **Watching the parcel.** A cancelled parcel is not asked for any more today, so a later pickup would never be seen. A parcel with the mark of point 1 is polled for 14 more days or until the carrier confirms.
6. **Refunds.** `RecordRefund` (`REFUND`, `REVERSAL`) and `VerifyPayment` of such an entry answer `409 REFUND_BLOCKED_BY_CANCELLATION` from the moment the request exists until it fails, is rejected or withdrawn, or the parcel that counts is `CANCELLED` or came back. With B-3 there is no parcel, and the rule ends with the approval. Since 2026-12-29 it also lasts while a hold is open or another parcel is moving (B-16). Rejecting stays possible. Both calls lock the order first, and so does the request, so they cannot pass each other.
7. **The end.** `FinishCancellation` cancels the order, gives the stock back and ends the request as `APPLIED` when four things are true:
   - the request is approved;
   - the parcel that counts is `CANCELLED` or came back, or there is none because the last sending failed for certain (its row is closed now, B-3);
   - no hold is open, and no other parcel of the order is moving (K-4.5);
   - the shop holds no money (the rule of `CancelOrder`).

   It runs in the transaction of the outcome or of the decision, after `payment.verified`, `payment.rejected`, `shipment.status_changed` and a decided hold, and by hand (`POST …/finish`). A second run changes nothing. The request shows what it waits for: decision, portal, carrier, hold or refund.
8. **A late waybill in the middle of a cancellation.** A hold stops the end, but not the recording: an outcome always belongs to the parcel that counts at that moment. If the late waybill is kept, it is the parcel that counts from then on, and the request waits for the outcome of this one.
9. **When the shop keeps the money,** the order cannot be cancelled (FR-ORD-4). A person ends the request with `FAILED`, `MONEY_KEPT`, so that it does not stay open for ever. The order stays as it is. If the money is paid back later, a new request can end the order (point 2).
10. **Erasure:** covered by question 3, because the request stays open until the refund is done. Not covered, as today: a parcel that came back without any request, while the shop holds a deposit. Blocking this case would block the erasure for ever where the shop keeps the deposit. It belongs to 11.I (O-16).
11. **Left by E1 for this step** (2026-12-26):
    - A cancellation has no parts and no `before` or `proposed`; the database refuses them. Opening a request, the data export and `application/content.ts` read only a `CHANGE` today and have to learn this.
    - An outcome that the carrier itself reported names an event of a parcel. The database does not check yet that it is an event of *this* parcel. The guard of `order_change_request_events` gets this rule.
12. **As built (2026-12-26),** where it is different from the points above:
    - Point 3: a parcel that came back goes from `CREATED` to `RETURNED` in one step. The database allows it only together with the mark. The states in between would have been events that nobody saw.
    - Point 3: two routes, because a change and a cancellation say different things about the portal. Each refuses the other kind (`NOT_A_CHANGE`, `NOT_A_CANCELLATION`). The rule of the evidence file is shared as functions (`shared/*/evidence.ts`); storing it and writing the audit entry stay with each flow.
    - Point 5: the poll leaves out parcels without tracking, whether or not they have ended. Before, they failed in every run and took the place of others.
    - Point 7: `shipment.status_changed` carries the id of the order, so that the worker finds its request. An event of an older build without it is still taken.
    - Not planned: no follow-up asks the carrier to deliver a parcel whose order is cancelled, and what becomes of a parcel that moved after its cancellation is not held against the buyer (CHG-33). When such a parcel moves, the COD of its order is compared again.
    - A carrier can report a later state without a pickup before it (`CREATED`, then `DELIVERED`). LSC does not take such a state; it opens an exception, as before (TRK-02). The request then goes on waiting. A success is refused, and a person records `AFTER_PICKUP`.

### E3: the lock
1. **One condition,** as one shared piece of SQL, like the one for secondary parcels: a carrier row that is not `FAILED_FINAL`, or a kept late waybill (K-2), or an open hold (B-2). `ExportRepository.carrierLockedOrders` uses it for the first two parts. The snapshot keeps its meaning, so no version changes.
2. **Where it is asked,** always after the order is locked:

   | Place | On a locked order |
   |---|---|
   | `OrderService.lockForChange` (update, add, change and remove a line, confirm) | `409 ORDER_LOCKED_AFTER_SUBMISSION` |
   | the same for `CancelOrder` | the same code, except in the case of B-5. While a request is open: `CHANGE_REQUEST_OPEN` |
   | `CommentProcessor.orderLine` from a comment or an automatic AI line | no line; the comment goes to review |
   | `ResolveReviewItem` | `409 REVIEW_AFTER_SUBMISSION`; the item stays open |
   | an accepted AI proposal (a worker applies it after the answer) | no line; the comment stays in the review list, where the line above applies |
   | `reallocate` in a consolidation | the order is left out, both as giver and as taker of stock |

   Every new carrier row, every kept waybill and every hold is written under a lock of its order: the submission, the File B start, the hold and the adoption lock it themselves, the import of results through the foreign key. So a check after `FOR UPDATE` on the order sees the row or waits for it (read in the code, §11).
3. **A test keeps the list true.** Step 3 of 11.D builds the table of all write paths as a test. E3 adds to each path whether it asks for the lock, or why not (key rotation, erasure).
4. **No trigger in the database.** The ADR calls it an application lock. A trigger would need a way around it for requests, key rotation and erasure.
5. **As built (2026-12-27),** where it is more exact than the points above, or different from them:
   - The version comes before the lock: whoever sends an old one gets `412 VERSION_CONFLICT` and reads the order again. For a cancellation an open request comes next (`409 CHANGE_REQUEST_OPEN`, with its id), then the lock, then the money.
   - A comment, a review and an accepted AI proposal ask a little more than staff do (`mayHaveParcel`, step 4 of 11.D): an order that is approved in a version which is being sent, and has no row yet, takes no line either. Staff can still edit or cancel it until its row is there; the sending is then refused as `STALE_ITEM`.
   - A cancelled order that gets a comment keeps `ORDER_NOT_DRAFT`. `REVIEW_AFTER_SUBMISSION` always means that there is or may be a parcel.
   - Since step 4 of 11.D a consolidation touches only drafts. What is left for the lock there: a draft with an open hold, and a draft that a carrier has from a build before that step.
   - A hold can be opened for any order, also for one that was never sent. It then locks that one too, until somebody has decided about it. In a shop with one person nobody can (B-2).
   - The lock sees what LSC knows. A File B that was uploaded to the portal by hand is not known before its results are imported, as long as R-13 is off.
   - Point 3: the test looks at the statements of every transaction that has committed, and wants the question before the first write (LCK-20).
   - An edit or a direct cancellation that an older build made after the sending stays as it is. What E1 and E2 do for such orders is still there and still tested.

### E4: the screens
1. **On the order:** whether it is locked and why, its requests, a form for a change (with a small form for a new address of the buyer, because the web has none), a button for a cancellation.
2. **A list** with what is to be decided, to be done on the portal, waiting for the carrier, for a hold or for a refund.
3. **A request:** what the carrier holds beside what is asked for, whether LSC tracks the parcel, the decision, the outcome with a file, the history. For the person at the portal it shows the whole part as the order has it now, beside `before`, and not only the steps of the request: after a part that the carrier refused, `before` still has what was refused, and the steps of the next request do not name it (found by the review of E1).
4. **Members page:** the new role with its explanation.
5. Every button follows the permission. The server decides in any case.
6. **As built (2026-12-27),** where it is more exact than the points above, or different from them:
   - One new route that was not planned, `GET /orders/{id}/change-options`: what staff can do with an order now, and why not. Without it the web would have to repeat the rules of the API to know which button to show. It runs the checks of the operations themselves. A test compares its answer with what the routes then do, in 42 situations (CHG-34).
   - Point 2: three lists, as the API has had them since E2: to decide, to do on the portal, not finished. Each line says what it waits for: the decision, the portal, the carrier, a hold or a refund.
   - A message about a request opens the request. Until now it opened the order. The one that nobody can decide opens the members page as before.
   - E1, point 6, has one more end: a part that was not carried out also leaves the list "to do" when the buyer is erased. The order cannot be changed any more then, and the address that the portal should show is gone. Before, such a request stayed on the list for good.
   - Whoever may see the members of the shop reads the names of the members who asked, decided and recorded. The others read only whether it was themselves or somebody else, and so does everybody about an operator of the Central, who is not a member.
   - There is still no screen for payments. The page of a cancellation says that it waits for the refund, and that is recorded and verified through the API.

---

## 6. Tests

- **First the test, then the code,** for every rule about deciding, refunds and the lock.
- **New rows in `TEST_STRATEGY.md`:**
  - withdrawing (B-1); a hold locks and stops a decision (B-2);
  - a failed sending: a change, a cancellation with and without money, not enough evidence (B-3);
  - a parcel that moves after its recorded cancellation, before and after the end of the order, one test for each state from the pickup on; one that the carrier had confirmed stays final; the earlier time of a pickup; the parcel is still polled, and no longer after the confirmation (B-4);
  - the direct cancellation after a report of the carrier, and its refusal after a record of a person, with a second parcel on its way, with an open hold and with an open request (B-5);
  - a parcel without tracking: came back, and less of a product (B-6);
  - the two manual states (B-7); no sending and no closing while a request is open, for the API, a File B and in the database (B-8);
  - the table of what a parcel allows; an undo gives back the old price, discount and COD after the price of the product has changed; it is refused without stock and for a part that was carried out; a request of which only one part was carried out; a part that fails twice goes back to what the parcel holds; no new change without the outcome of the last one (B-9);
  - sealed fields: nothing readable in the table, the audit, the events, the logs or the stored answer, and erasure, export and key rotation reach them (B-11);
  - the shop keeps the money, pays it back later, and a new request ends the order (B-12); the carrier's own report (B-13); a reversal (B-15);
  - a hold that opens, and a late waybill that is kept, in the middle of a cancellation;
  - an erasure while a request is open.
- **Pairs that are forced against each other,** both ways round. The loser must see the winner's result, and no pair may end in a deadlock:

  | One | The other |
  |---|---|
  | an edit of the order | the start of its submission (API, File B, import of results) |
  | a request | "retry failed" of the same order |
  | a cancel request | recording or verifying a refund |
  | an approval | a second approval, a withdrawal |
  | an approval that lowers a quantity | a consolidation of the same livestream |
  | recording `SUCCEEDED` | a pickup reported by the carrier |
  | the end of the cancellation | the same end, started by another event; the report of a late waybill |

- **No call to the carrier:** the simulator counts its calls. The number must be the same before and after every flow (CHG-07, CHG-12).
- **What CI adds:** the routes of the new events with Redis, and the end-to-end test of E4 (request, approval by a second person, file, refund, order cancelled).

---

## 7. Putting it into use, and back

Nothing is deployed today.

| Step | Into use | Back to the build before |
|---|---|---|
| E1 | migrate, then deploy. The owner gives the role to somebody | The older build ignores the table. Changes that were applied stay |
| E2 | stop, migrate, deploy (`DEPLOYMENT_AND_OPERATIONS.md` §3, point 10) | A refund is possible again at any time. A parcel whose end a person recorded stays `CANCELLED` and is not polled; its order can be cancelled directly, as before E3 |
| E3 | ordinary deployment. **Tell the shops before.** Edits of sent orders are refused from this moment | The older build accepts them again |
| E4 | ordinary deployment of the web | ordinary |

- **Going back runs against the order of the steps:** E4, E3, E2, E1. A build with the lock but without cancellations must not run.
- **Before E2 or E1 goes back, every open request is ended:** withdrawn or rejected; an approved one is finished, or its outcome is recorded as `FAILED`. The older build does not know requests: it closes a failed row on a refused retry, which would unlock an order in the middle of a request, and the database would refuse its retries with an error that it cannot explain. If a request was left open all the same, a person ends it when the new build comes back, in one of these ways or with `POST …/finish`.
- **Orders that were edited after they were sent, before E3,** are not repaired. A difference in the COD already has its exception. A different address or product has none; the comparison with the frozen item would show it. If shops use the system before E3, a list of these orders is made once.
- **Migrations run on disposable databases only** (Phase 12 plan, Q3). `lsc_dev` stays at 0039.
- **R-13 stays off.** The parts about File B are tested with the switch on in the test only, as the existing tests do.

---

## 8. Risks and limits

| # | Risk or limit | What is done |
|---|---|---|
| 1 | A write path without the lock | The table of write paths is a test (E3, point 3) |
| 2 | A shop is surprised that nobody can decide | The owner is told at the first request. The web says who can decide |
| 3 | A parcel without tracking | LSC sees neither its pickup nor its return. A person states what the portal shows, with a file, and a second person has decided (B-6). **A gap of today that goes beyond 11.E:** such a parcel can never be marked as delivered, so the lines of the carrier's COD statement for it stay "not delivered". It needs a step of its own: recording the state of such a parcel by hand or from a file |
| 4 | A shop that keeps the deposit | The order cannot be cancelled while the shop holds money (FR-ORD-4, as today). Its goods stay reserved. This belongs to a design for returns, which does not exist yet |
| 5 | The parcel moves after the order was cancelled and the money paid back | LSC can only warn: the exception opens and the parcel follows the carrier. A file, a second person and the check for a pickup stand before it |
| 6 | The carrier refuses a change after LSC has given goods back to the stock | The change can be undone (B-9). If the goods were sold in between, the undo is refused until somebody has corrected the stock by hand. Both must happen at once, so it is rare |
| 7 | The files can show personal data | The same open question as for the evidence of a hold. It is on the list for 11.I |
| 8 | A second parcel, after a late waybill was kept | A person has already stated, with a file, that it was cancelled (K-4.4). If it moves all the same, its exception opens and the order does not end by itself |
| 9 | Two sessions change the same files | Only the pairs of §4 run side by side. The coordinating session merges the shared lists |

---

## 9. When is 11.E done?
1. All rows of §4 and the new rows of §6 are ✅ on a disposable PostgreSQL and on CI. The parts listed as missing stay open, and `TEST_STRATEGY.md` names them.
2. ADR-016 says what the code does, with the founder's acceptance noted.
3. `ORDER_APPROVAL_WORKFLOW`, `FINANCIAL_AND_COD_RULES`, `AUTOMATION_WORKFLOWS`, `DATABASE_DESIGN`, `SECURITY_AND_PRIVACY`, `API_SPECIFICATION` and `EVENT_CATALOG` match the code.

---

## 10. Decisions of the coordinating session

| # | Decision | Why |
|---|---|---|
| D-1 | Four steps, and E1 and E2 may run beside 11.D | They share no operation with its steps 0 to 3 |
| D-2 | A request may be made although nobody can decide it yet | ROL-37 says that it stays undecided. The owner is told |
| D-3 | No step-up for the decision | The ADR asks for the 2FA of a privileged permission only. The three protected actions stay three |
| D-4 | The decision is refused when the order, the result or the parcel has changed; the request does not end by itself | A person should see why. Rejecting or withdrawing is one click |
| D-5 | One request can hold several changes, and each part has its own outcome | The buyer calls once, and the carrier's page is opened once. The page can still refuse one of them |
| D-6 | The condition of the lock is shared SQL, not a call between modules | `orders` cannot import `shipping` without a circle. The secondary parcels are done the same way |
| D-7 | With a failed sending, the carrier row stays live until a cancellation is finished | The order stays locked by the rule that exists. Closing the row at the approval would need a second kind of lock while the refund is pending |
| D-8 | A movement after a recorded cancellation ends the request; settling the exception releases nothing | The exception can be settled by one person with `shipments.dispatch`, an operator included |
| D-9 | `POST …/finish` exists beside the automatic end | An event can be lost for good after its last try, and after going back and forth between builds the events are gone |
| D-10 | Unknown outcomes stay in the list; there is no reminder | A new schedule needs its own go-ahead (ADR-022). It can come later |
| D-11 | 14 days of watching | A parcel that was handed over by mistake is scanned within days. Polling one parcel more costs little. The number is a constant and can change |
| D-12 | An undo needs a second person too, like any other change | It takes stock and changes the money of the order |

---

## 11. What was tried and what was only read

A test with the real code on a disposable PostgreSQL 16.16 (2026-12-24, run twice, the same result). It is not part of the repository.

| # | Tried | Result |
|---|---|---|
| A | Edit an order whose parcel is at the carrier | accepted (200). A direct cancellation was refused only because money was held |
| B | A sending failed for certain, then the batch was regenerated, then "retry failed" on the old version | refused (`VERSION_NOT_CURRENT`), and the row stays `FAILED_RETRYABLE`. The new version calls the order `ALREADY_SUBMITTED`. **So this order can be neither sent nor closed.** C-1 names this very case, but the refusal comes earlier than the code that closes the row. Repaired on 2026-12-24 (SHP-06) |
| C | A parcel set to `CANCELLED`, then a pickup report | with an unchanged `last_event_at` the exception `INVALID_TRANSITION` opens, but only when the parcel is asked for by hand; the poll leaves it out. With `last_event_at` moved to the cancellation, an earlier pickup is only stored |
| D | A payment after such a cancellation | no false COD exception |
| E | Erase the buyer after such a cancellation, while the shop holds money | accepted (`COMPLETED`) |

**Only read in the code, not tried:** that every new carrier row, kept waybill and hold is written under a lock of its order (E3, point 2); that the statement import never verifies a refund; that nothing else writes the content of an order; that a parcel without a shipping account never leaves `CREATED`. The tests of §6 have to show it.

---

## 12. Review
A second agent read each draft against ADR-016, `TEST_STRATEGY.md` and the code. Nothing was run. Every finding was checked in the code or the ADR and is worked in.

**First draft: "Not ready",** two blockers, five important findings and five minor ones:
- **An order could end while another parcel of it was at the carrier** (a hold, a late waybill): conditions of B-5 and of the end (E2, points 7 and 8).
- **With a failed sending and a deposit, the order was unlocked while its cancellation was still open:** the row now stays live until the end (B-3, D-7), and a refused retry does not close it (B-8).
- **Settling an exception released the refund,** which one person can do: replaced by B-4 and D-8.
- **A lowered quantity could not be put back** after the carrier refused: B-9, risk 6.
- **Parcels without tracking** were missing: B-6, the statement in E1, risk 3.
- **A parcel on its way stayed `CANCELLED` in LSC:** B-4 with the migration of E2.
- **An accepted AI proposal** is applied by a worker and cannot answer 409: table in E3.
- Minor: the money in question 3, the kept deposit (`MONEY_KEPT`), which entries of §3 change a rule, CV-07, and "another open request" at the decision.

**Second draft: "Not ready",** one blocker, five important findings and four minor ones:
- **Only a pickup brought a cancelled parcel back,** although a carrier can report a later state without one: B-4, every state from the pickup on.
- **The carrier's confirmation after a person's record** would have been dropped without a trace: E2, point 4.
- **Raising a quantity up to the frozen item** would have added goods again after a change that the carrier did carry out, and at the price of today: replaced by the undo (B-9).
- **After `MONEY_KEPT` the order had no way to end:** a new request is possible for a parcel that has ended (E2, points 2 and 9).
- **The way back** did not work as written: §7.
- Minor: `MONEY_KEPT` is a rule (B-12), B-6 is an exception to "returns", outcomes while a hold is open, the message of the database guard. The fourth, an erasure before a change is made on the portal, cannot happen, because the parcel has not ended (E1, point 10).

It found no path that unlocks an order while its request is open.

**Third draft: "Ready with fixes",** one important finding and two minor ones:
- **An undo of only the last change** could have left an order wrong for good, when two changes followed each other or the portal took only one part of a change: outcomes and undo per part, and no new change of a part without the outcome of the last one (B-9, B-10, E1 point 3).
- Minor: only the parcel that counts ends a request (E2, point 3); what ends an open request after going back (§7).

The changes after the third round were not reviewed again.
