# Order Approval Workflow

> **Authoritative document** for the mandatory human approval gate before carrier submission (Directive §10, §11). Money values come from FINANCIAL_AND_COD_RULES.md. File content comes from EXCEL_EXPORT_SPECIFICATION.md.

## 1. The non-negotiable rule
**No carrier order is created unless an authorized manager has approved that specific order, inside a specific, current, unchanged version of an export batch.**
- No automation policy, AI action, operator role or API parameter can bypass this. The rule is hard-coded.
- The UI is a convenience only; enforcement lives in the backend and the database.

## 2. Actors and permissions
| Actor | Permission | Notes |
|---|---|---|
| Shop Manager / Owner | `batches.approve` | The usual approver |
| Operator (Central Ops) | assignment with scope `batches.approve` | Only for shops that granted that scope (ADR-005) |
| Order Processing Staff | `batches.generate`, `orders.manage` | Can prepare and edit, cannot approve |
| System (`system:workflow`) | — | Generates batches and versions; can never approve |

**Separation of duties (SoD-2):** the approver must not be the user who generated the version (default on). A shop owner can waive this for single-person shops. The waiver is audited and shown on every approval made under it.

## 3. Lifecycle

### 3.1 Export batch version states
`GENERATED` → `PENDING_APPROVAL` → (`APPROVED` | `PARTIALLY_APPROVED` | `REJECTED`) → `SUBMITTING` → (`SUBMITTED` | `PARTIALLY_SUBMITTED`); since 11.B.8b (ADR-016 OD-5, migration 0049) `PARTIALLY_SUBMITTED` → `SUBMITTED` when a scheduled lookup finds the last unknown item, and a version with an unknown item is never `SUBMITTED`. The same change happens when the last waybill comes after its round has ended (SHP-05)
Side states: `STALE` (data changed) · `SUPERSEDED` (a newer version exists).

### 3.2 Steps
| Step | Who | What happens | Guard |
|---|---|---|---|
| 1 | system | `livestream.ended` → consolidation → financial summaries → address validation | idempotent per livestream run |
| 2 | system | Snapshot v1 + File A + File B generated, checksums stored | files exist before step 4 is possible |
| 3 | system | `order_approval_requests` row created; manager notified (in-app + configured channels) | — |
| 4 | manager | Opens the batch: per order sees recipient, phone, address + validation, items, quantities, payment status, merchandise total, verified paid, COD, warnings | read-only snapshot view |
| 5 | manager | **Edit** (address, recipient, notes) or **flag** an order | an edit changes the **order**, never the snapshot; the version becomes STALE; the system regenerates v2 automatically |
| 6 | manager | Decision on the current version: approve all eligible · approve selected · reject selected (with reason) · reject the version | §4 checks |
| 7 | backend | Validates the decision, writes `approval_decisions` + `approval_items`, confirms the approved orders (§8c), audit + outbox `approval.granted` | §4 |
| 8 | system | Carrier submission queued for **approved items only** | SHIPPING per INTEGRATION_SPECIFICATION §3 |

## 4. Backend validation of a decision (all must pass, in one DB transaction)
| ID | Check | Failure code |
|---|---|---|
| V-1 | Request tenant = batch tenant (RLS + explicit check) | `NOT_FOUND` (no existence leak) |
| V-2 | Actor has `batches.approve` (or an operator assignment with that scope, active) | `FORBIDDEN` |
| V-3 | SoD-2 satisfied or waived | `SOD_VIOLATION` |
| V-4 | Version is the batch's current version and its state is PENDING_APPROVAL | `VERSION_NOT_CURRENT` |
| V-5 | `content_hash_seen` (sent by the client) equals the version's stored hash, **and** a fresh recomputation from live data still equals it (nothing changed underneath). When every other check has passed, the approved orders are locked and each is compared once more (§8c) | `STALE_VERSION` |
| V-6 | Every approved item: no critical error (`ALREADY_SUBMITTED` (11.B.1: the order has a live carrier submission elsewhere), `ADDRESS_INVALID`, `PAYMENT_REVIEW_REQUIRED`, `REFUND_PENDING`, `DEPOSIT_REQUIRED_MISSING` when blocking, `STOCK_CONFLICT`, `NO_ITEMS` (no line, or every line waits for stock), `DUPLICATE_ORDER_SUSPECTED`) | `ITEM_NOT_ELIGIBLE` (lists the items) |
| V-7 | Approved item IDs ⊆ version items | `UNKNOWN_ITEM` |
| V-8 | File A and File B exist with checksums for this version | `FILES_MISSING` |
| V-9 | Request idempotency key not already used with different content | `IDEMPOTENCY_CONFLICT` |

## 5. Approval record (directive §10 "every approval must record")
`approval_decisions` (append-only):
- `id`, `tenant_id`, `export_batch_id`, `export_version_id`, `version_no`
- `decision` (APPROVE_ALL / APPROVE_SELECTED / REJECT_VERSION)
- `approved_by`, `actor_kind` (shop_user | operator), `sod_waived`, `approved_at`
- `content_hash_seen`, `financial_snapshot jsonb` (per approved item: order ID, final COD, net verified paid, payment status, calc version; plus totals)
- `ip`, `user_agent`, `session_id`, `idempotency_key`

`approval_items`: `(decision_id, export_item_id, order_id, outcome APPROVED|REJECTED, reason)`.
Each decision also writes the audit log events `approval.decided` and `approval.item_rejected` (one per rejected item).

## 6. Invalidation (directive §10 last paragraph, COD-12)
These events mark the affected version **STALE**. If it was approved, they also add an `approval_invalidations` row and set the decision's effective state to INVALIDATED:
- an order, item, recipient or address change;
- a ledger change that alters the financial summary (including verification of a pending payment, a refund or a reversal);
- a policy change that alters `final_cod`;
- order cancellation.

What does not: confirming an order (since `0063`), a payment that leaves the summary as it is, a key rotation. The database itself counts the changes of an order that matter here (`content_version`, DB-21), so a change that is undone again still counts.

Detection works three ways:
1. domain events → an invalidation handler;
2. defence in depth: re-hash at approval time (V-5) and again before each carrier call (§7);
3. on demand: `npm run exports:recheck` compares every version that is not sent yet, for the case that a new build compares versions in another way and no event comes (Phase 12, step 0 of 11.D; EXP-20). Nobody is the creator of the new version, so SoD-2 excludes nobody.

Already-succeeded carrier results stay valid. Only items not yet submitted are affected. Items already shipped that later have a financial change raise a `POST_SUBMISSION_FINANCIAL_CHANGE` exception for staff (e.g. update the COD with the carrier, or refund).

## 7. Enforcement at carrier submission (four layers)
1. **Job service:** loads the item, its decision and the version. It requires decision APPROVE*, the item APPROVED, the decision not invalidated, and the version not STALE.
2. **Per-item recheck:** it recomputes the financial summary from live data. If the result ≠ the frozen `final_cod`, or the order's content version ≠ the frozen one, it aborts, marks the version STALE, and makes zero carrier calls.
3. **Database:** inserting `carrier_batch_results` requires a valid `approval_item_id`. A trigger verifies APPROVED, not invalidated, version current, and `cod_sent = order_export_items.final_cod` (DB-4, DB-6).
4. **Architecture test:** the carrier adapters' `createOrder` is importable only from `shipping/application/submit-approved-item.ts`.

### Built in 8.2
- **Layer 1:** `SubmissionGate.load` (exports module) refuses an item that is not APPROVED, a non-approving or invalidated decision, a version that is not current, or a version that is not in APPROVED / PARTIALLY_APPROVED / SUBMITTING / PARTIALLY_SUBMITTED.
- **Layer 2:** `SubmissionGate.stillFresh` rebuilds the order from live data and compares the order's content version (0063), the final COD and the item hash with the frozen item. On a mismatch: zero calls, refusal `STALE_ITEM`, then `MarkStaleVersions` (the decision is invalidated). The policies `payment_rules` and `shipping_fee` (0062) and the order (11.B.10) are locked before that, until the submission is recorded, so neither the approval of a policy nor an edit of the order can change the COD in between.
- **Layer 3:** a trigger on `carrier_batch_results` (insert, and every restart to REQUESTING) enforces DB-4 and DB-6. DB-5 is a partial unique index. The submission facts are immutable, and SUCCEEDED and FAILED_FINAL are final.
- **Layer 4:** ESLint forbids calling `createOrder` anywhere except `shipping/application/submit-approved-item.ts`.
- **Exception:** a lost answer (UNKNOWN, or REQUESTING after its lease) is looked up even if the approval was invalidated since, because the order may already exist at the carrier. Nothing new is ever created without layers 1–3.

### Built in Phase 11 step 11.B.1 (ADR-016 D2.2–D2.3, R-15, R-16; migration 0041)
- **One live submission per order.** A `carrier_batch_results` row is live unless it is FAILED_FINAL (both sources). An order with a live row is *carrier-locked*. The database allows at most one live row per order (DB-11), so the same order cannot be sent twice through two export items (two batches after a MANUAL consolidation, two versions, or the API and a portal import).
- **Snapshot.** A carrier-locked order gets the critical exception `ALREADY_SUBMITTED` in a new version: listed in File A, never approvable (V-6), never in File B. A version's own submissions are not counted when it is re-checked (V-5, layer 2, staleness), so a version never looks changed because it was submitted.
- **Before the call.** After layer 1, `SubmitApprovedItem` refuses an item whose order has a live row of another export item: refusal `ORDER_ALREADY_SUBMITTED`, zero calls, audit `shipping.submission_refused` (`detectedBy: PRECHECK`). The live row keeps its own path (an UNKNOWN one is only looked up).
- **Race (R-15, R-16).** Two workers that both pass that check meet the unique index: the second insert waits for the first transaction, then fails. That aborts its transaction, so the use case catches the violation outside it and writes the refusal (`ORDER_ALREADY_SUBMITTED`, `detectedBy: UNIQUE_INDEX`) in a fresh transaction. No carrier call; a dispatch records the item as `REFUSED:ORDER_ALREADY_SUBMITTED` and continues with the other items.
- **Not built here:** the application lock on order changes (D2.1 item 4; built in step E3 of 11.E, §8f), MANUAL_SUBMITTING (R-13), the R-12 lookup before FAILED_FINAL.
- **Submission channel (11.B.4, migration 0044; R-13 still off):** each version has a channel, NULL, `API` or `FILE_B`, set once and never changed. While the R-13 switch is off (a code constant, `exports/application/r13-switch.ts`; TRN-06 pins it until every gate test of ADR-016 PC-5 is ✅) nothing sets a channel and the transition behaviour is unchanged. Once on: the first API dispatch sets `API`; an API dispatch of a FILE_B version, or of a version that already holds portal-imported rows, is refused `VERSION_CHANNEL_FILE_B`; a portal result import into an API version is refused `VERSION_CHANNEL_API`. The database refuses a channel change and rows of the other source. The decision history (`approval_decisions`, `approval_items`, `approval_invalidations`) is immutable by trigger (O-44, O-45).
- **A live row of a version that was replaced (ADR-016 O-08; ONE-13, SHP-06):** it keeps the order carrier-locked, so the order's item in a newer version carries `ALREADY_SUBMITTED` until that row is settled.
  - An UNKNOWN or REQUESTING row is still looked up through its own approval item (§7 exception).
  - A FAILED_RETRYABLE row cannot be sent again (layer 1). "Retry failed" on the old version (`POST /export-versions/:id/dispatch/retry-failed`) is refused with `409 VERSION_NOT_CURRENT` and sends nothing. Since 2026-12-24 it also closes the row (`FAILED_FINAL`, `STALE_AFTER_FAILURE`) when nothing can be at the carrier (C-2), and the current version is checked again. If that version has not been sent yet, the check makes a new one in which the order can be approved. If it has been sent already, nothing is made by itself: staff regenerate the batch. An open hold comes first: the row of that order stays as it is.

## 8. UI requirements
- Batch list with status chips: awaiting approval, stale, approved, partially submitted.
- Version diff (vN vs vN-1) on regeneration.
- Filters: has warnings, payment review, address issues, COD = 0, deposit.
- Totals bar: order count, Σ merchandise, Σ verified paid, Σ COD. These are read from the snapshot, not calculated in the browser.
- File A / File B downloads with their checksums shown.
- Approval history timeline: decisions, invalidations, regenerations.
- Approve buttons disabled when V-checks would fail, as a convenience only.

## 8a. Built in 7.6
- **Request:** `export.files_generated` → `OpenApprovalRequest` (current version only, once): GENERATED → PENDING_APPROVAL, audit `approval.requested`, outbox `approval.requested` (notifications in 7.8).
- **Decision:** `POST /export-versions/{id}/approval-decisions` (Idempotency-Key, `batches.approve`), body `{decision, contentHashSeen, approveItemIds?, rejectItems?, reason?}`.
  - The checks run in one transaction with the batch and the version locked in the same order as invalidation, in this order: V-1, V-2, V-3, V-4, V-5 (seen hash, then live re-hash), V-7/V-6, V-8, then V-5 again for each approved order under its lock (§8c). V-9 is the idempotency interceptor. Since 0062 the policies that a decision reads (`approval`, `payment_rules`, `shipping_fee`) are locked between V-2 and V-3, so none of them changes before the decision is stored (R-09).
  - APPROVE_ALL approves the eligible items and rejects the rest as `NOT_ELIGIBLE: …`. With APPROVE_SELECTED, unlisted items are REJECTED as `NOT_SELECTED`. Every item gets an outcome, and a decision with nothing approved is refused (`NOTHING_TO_APPROVE`).
  - Eligibility (V-6) is hard-coded in `exports/domain/approval.ts`: the critical exceptions of §4 or a calculator block. File B uses the same rule, so the approvable set and File B agree. ADDRESS_NEEDS_REVIEW is approvable (the manager has reviewed it).
  - Outcomes: APPROVED / PARTIALLY_APPROVED / REJECTED; the request becomes DECIDED; audit `approval.decided` + `approval.item_rejected` per rejected item; outbox `approval.granted` (approved items) or `approval.rejected`.
- **SoD-2:** the generator of a version (`generated_by`; system-generated versions have none) cannot approve it unless the owner-approved policy `approval.sodWaiver` is active; `sod_waived` is recorded.
- **Invalidation:** when a version becomes STALE or SUPERSEDED, `ApprovalLifecycle` closes its open request and, for an approved decision, adds an `approval_invalidations` row (audit `approval.invalidated`), in the same transaction.
- **Database:** one decision per version; an insert trigger requires the batch's current version in PENDING_APPROVAL with the same hash; composite FKs keep items inside the version; decisions, items and invalidations are append-only.
- **Not yet:** `session_id` is stored empty (the access token carries no session id yet). Carrier submission and the four enforcement layers of §7 are Phase 8. The UI of §8 is 7.7.

## 8b. Built in 7.7 (web)
- **Inbox** `/app/batches` (permission `batches.read`; API `GET /export-batches?status=…`): one row per batch with the current version's status chip; filters for awaiting approval, approved and rejected.
- **Review** `/app/batches/{id}`:
  - shows the current version's frozen snapshot read-only: recipient, phone, address with its validation status, items, payment status, merchandise, verified paid, COD, warnings;
  - shows the totals bar and per-item eligibility, both computed by the API (`totals`, `ineligibleReasons`), never in the browser; money is shown as text from the decimal string;
  - lists File A/B with their SHA-256; downloads pass through the BFF, and the API audits them;
  - shows the decision with its invalidation, and the version history.
- **Decision controls** (only with `batches.approve` while the request is OPEN): approve all eligible, approve selected (ineligible orders cannot be ticked), reject the version with a reason. The browser sends an Idempotency-Key per click through `/bff/approvals`; the API re-checks everything, and its refusal codes are shown in Vietnamese.
- **Not yet:** version diff (vN vs vN-1) and the warning filters inside a batch. Notifications were added in 7.8 (AUTOMATION_WORKFLOWS §8).

## 8c. Built in Phase 12, step 4 of 11.D: an approval confirms its orders (ADR-016 §3.1)
- **What it does:** the approved orders that are drafts become CONFIRMED in the transaction of the decision. Rejected and unselected orders stay as they are. An order that somebody has confirmed by hand before is approved like the others, and nothing more is written about it.
- **Compared under a lock:** when the checks of §4 have passed, the approved orders are locked by ascending id and computed again from live data. If one differs from what the version froze (content, COD, exceptions), the whole decision is refused: `409 STALE_VERSION`, `meta.reason` `ORDER_CHANGED`, `meta.orderId`. Nothing is stored and no order is confirmed. A change that comes after the lock waits until the decision is stored, and then ends the approval like any later change (§6). One thing does not wait: a file of carrier results for an earlier version that holds the same order. If it is stored while the decision ends, the decision stands, and the submission refuses the order (`ORDER_ALREADY_SUBMITTED`).
- **Records:** one audit entry and one event `order.confirmed` for each order that was a draft, with `decisionId` and `source: "approval"`. The worker starts no check of the versions for these events, because the decision has just compared the orders.
- **CONFIRMED is no right to send.** §7 still asks for an approved item of the current version.
- **By hand** only a member with the dedicated role `order_confirmer` confirms an order, and only while that member can change orders (step 5 of 11.D, migration 0064; [SECURITY_AND_PRIVACY](SECURITY_AND_PRIVACY.md)). Nobody has the role until the shop owner gives it to somebody; the owner cannot take it themselves, and an operator never gets it. So a shop with one person confirms its orders only by approving a version. A confirmation by hand leaves the waiting version as it is.
- **Never back to a draft:** not when the approval ends, not after a later rejection, not in a new version. Until the order is sent it can still be changed (new version, new approval) or cancelled. After that: §8d to §8f.
- **The `version` of a confirmed order goes up.** Whoever had the order open before the approval gets `412 VERSION_CONFLICT` and has to load it again.
- **An order without a product** cannot be approved (`NO_ITEMS`). Without this rule it would be confirmed and never sent.
- **A review item whose buyer has a confirmed order:** AUTOMATION_WORKFLOWS §1.

## 8d. Built in Phase 12, step E1 of 11.E: changing an order that a carrier has (ADR-016 §3.3 point 6, §3.10)
**In short.** A carrier has the parcel, and the buyer wants something else. Somebody asks for the change, a second person decides, somebody changes the parcel on the portal of the carrier and writes down what came of it. LSC never calls the carrier for this. The routes are in API_SPECIFICATION, the screens in §8g.

- **Which orders:** those that are *carrier-locked* (§7), also with a late waybill that was kept. An order that no carrier has, and that has no open hold, is changed directly (`ORDER_NOT_LOCKED`). While an open hold or an unknown result stands in the way, nothing can be asked for.
- **Asking** (`orders.manage`, an operator too): it names the version of the order that the person saw, a reason, and the parts. One request of an order can be open at a time. Until the decision, whoever may change orders can take it back.
- **Four parts,** because a carrier can take over one and refuse another: the address, the notes, the goods (quantities, lines that go out) and the money (shipping fee and discounts). What each may be depends on the parcel:

  | State of the parcel | Address, notes, money | Less of a product | Undo a part that the carrier did not carry out |
  |---|---|---|---|
  | the last sending failed for certain | yes | yes | not needed |
  | not picked up: `CREATED`, `PICKUP_PENDING`, or no shipment yet | yes | yes | yes |
  | on its way, `DELIVERY_FAILED` too | yes | no | yes |
  | `DELIVERED` | no | no | yes |
  | `RETURNING`, `RETURNED`, `CANCELLED` | no | no | no |

- **Never more goods:** they become a new order. The last product of an order cannot be taken out either; that is a cancellation (§8e).
- **A parcel that LSC does not track** (from a File B) always looks as if it was not picked up. For less of a product the person states that the portal shows no pickup, and the approver sees it.
- **Deciding** needs the dedicated role `order_change_approver`, held by an owner or a manager, and another person than the one who asked. Nobody has the role until the shop owner gives it to somebody. So a shop with one person can ask and take back, but never decides.
- **An approval changes the order at once,** in the same transaction, to exactly the values that were asked for. It looks at everything again as it is now: hold, result, state and identity of the parcel, version of the order, stock for an undo. If something no longer fits, the decision is refused and the request stays open. `version` and `content_version` go up by one, goods that go out return to the stock, and the COD is calculated anew. The frozen item, its approval, the carrier row and the shipment stay as they were (one exception: the next point). If a carrier has a parcel and the COD moved, `POST_SUBMISSION_FINANCIAL_CHANGE` opens.
- **After a sending that failed for certain** the approval also ends the failed row (`FAILED_FINAL`, `STALE_AFTER_FAILURE`), so the order is free. The change gets into a version, and to the carrier, only with an approval of its own. If the version of now was sent already, no new one is made by itself: staff make one (§7).
- **What came of it** is recorded for each part that was changed: carried out, not carried out (with one of four reasons) or not known yet. Goods and money count as carried out only with the COD that the portal shows (FINANCIAL_AND_COD_RULES §5). A later outcome corrects an earlier one. Before the outcome of a part is known, nobody can change this part again.
- **What has to be on the portal is the whole part as the order has it now,** not only the steps of the last request. If the carrier refused one change of the goods and a second one was approved, the parcel still holds everything that the first one took out. The request shows it: `before` is what the parcel holds.
- **A part that was not carried out** stays on the list of what is to be done until it is changed again or undone, or until the parcel came back or was cancelled. It also leaves the list when the buyer is erased (since step E4): the order cannot be changed any more then, and nobody can read what the portal should say. An undo is asked for and approved like a change. It takes the part back to what the parcel holds, at the price and the discounts of then, so it leaves nothing to do on the portal and takes no outcome. It is refused as a whole when the stock is short.
- **Nothing is sent while a request is open** (`CHANGE_REQUEST_OPEN`), of whichever kind: not by the API, not with a File B, not by an import of results. The database refuses such a carrier row as well.
- **Who hears about it:** AUTOMATION_WORKFLOWS §8.

**Not built yet, and limits**
- **An order that was edited after it was sent, by a build before step E3** (§8f): `before` can differ from the parcel, and the request says so (`exact: false`).
- **After a late waybill was kept,** the order can hold something else than that parcel. LSC compares only the COD then (ADR-016 K-6), and a request starts from the order as it is. If changes were applied since the content of that parcel, nobody knows yet whether it has them: their outcome on this parcel has to be recorded first (`CHANGE_OUTCOME_MISSING`).
- **A line that waits for stock** in an order that was sent cannot be changed by a request.

## 8e. Built in Phase 12, step E2 of 11.E: cancelling an order that a carrier has (ADR-016 §3.3, §3.10)
**In short.** The buyer does not want the goods any more, but the carrier has the order. Somebody asks, a second person approves, somebody cancels the parcel on the portal of the carrier and writes down what came of it, with a file. Then the money goes back. Only then the order is cancelled and its goods return to the stock. LSC never calls the carrier for this. The screens: §8g.

It is a request as in §8d: the same roles, one open request for each order, the same taking back, and nothing is sent meanwhile. What is different:

- **When it can be asked for and approved:** before the pickup (`CREATED`, `PICKUP_PENDING`); after a sending that failed for certain; and when the parcel is `CANCELLED` or `RETURNED` already, whoever recorded that. From the pickup on it is `CANCEL_NOT_POSSIBLE_AFTER_PICKUP`. In the seconds between the answer of the carrier and the parcel in LSC it is `SHIPMENT_NOT_READY`.
- **No refund from the moment somebody asks,** until the parcel that counts is out of the way, no hold is open and no other parcel of the order is moving (FINANCIAL_AND_COD_RULES §3, L-8). This is the point of the whole flow: the buyer must not have the money and get the goods as well.
- **What came of it** is recorded after the approval:

  | Outcome | File | What happens |
  |---|---|---|
  | `SUCCEEDED`, `parcelEnd: CANCELLED`, and the person states that the portal shows no pickup | needed | the parcel becomes `CANCELLED` |
  | `SUCCEEDED`, `parcelEnd: RETURNED`, only for a parcel that LSC does not track | needed | the parcel becomes `RETURNED` |
  | `FAILED` with `AFTER_PICKUP` | needed | the request ends as `FAILED`; order, parcel and carrier row stay |
  | `FAILED` with `REFUSED`, `NOT_SUPPORTED` or `NOT_CARRIED_OUT` | possible | the same |
  | `FAILED` with `MONEY_KEPT`, once the parcel has ended | possible | the same: the shop keeps the money, so the order cannot be cancelled |
  | `UNKNOWN` | possible | nothing; the request stays on the list until another outcome comes |

- **What the carrier itself reports goes first,** once the request is approved. If it reports the cancellation (`CANCELLED`), LSC records the outcome by itself, without a file. If it reports a state from the pickup on, the request ends by itself as `FAILED`, `AFTER_PICKUP`. In both cases the outcome names the report. Once the carrier has ever reported a pickup, nobody can record a success any more.
  - Before the decision a report changes nothing at the request. After a pickup it can no longer be approved: somebody turns it down or takes it back. Until then no refund is possible, unless the parcel has come back, no hold is open and no other parcel is moving.
- **The carrier row stays `SUCCEEDED`,** the frozen item and its approval stay too, and the order stays carrier-locked. After a failed sending the row becomes `FAILED_FINAL` together with the cancellation of the order, not before.
- **The end.** The order is cancelled when the request is approved, nothing of the order is at the carrier, no hold is open, no other parcel of the order is moving, and the shop holds no money of it. LSC looks at this after every step that can matter: the decision, an outcome, a verified or rejected payment, a move of a parcel, a decided hold. Somebody can also start it by hand (`/finish`). `waitsFor` says what is still missing. An unpaid order whose sending had failed is cancelled with the approval.
- **The parcel after a cancellation that a person recorded.** The carrier has not said it yet. The parcel gets a mark, and LSC goes on asking about it for 14 days, or until the carrier confirms.
  - If the carrier reports a state from the pickup on, whatever time the report carries, the parcel takes that state, and the exception `MOVED_AFTER_CANCELLATION` opens. An approved request that is still open ends as `FAILED`. An order that is cancelled already stays cancelled: people have to get the parcel back. LSC does not ask the carrier to deliver such a parcel, and what becomes of it is not held against the buyer (AUTOMATION_WORKFLOWS §5 and §6).
  - Once the carrier has confirmed, the cancellation is final.
- **A late waybill in the middle of it.** An open hold stops the refund and the end, not the recording. If the late waybill is kept, that parcel counts from then on, and the request waits for its outcome.
- **When the shop pays the kept money back later,** a new request ends the order. Nothing has to happen at the carrier then.
- **An erased buyer** is no reason to refuse a cancellation: it holds no personal data.

**Limits**
- **A report that skips the pickup.** If the carrier reports `DELIVERED` for a parcel that LSC knows as `CREATED`, the parcel does not move and the exception `INVALID_TRANSITION` opens, as always. The request does not end by itself then. Nobody can record a success any more, so a person records `AFTER_PICKUP`.
- **A second parcel that reached the buyer** (only after a late waybill) counts as one that is moving. Then neither the refund nor the end of the order can follow. Somebody ends the request (`FAILED` with `NOT_CARRIED_OUT`), and from then on refunds follow the usual rules.
- **A parcel without tracking** (from a File B): LSC never sees its pickup or its end. Everything rests on what people record, with the file. Nobody watches such a parcel after its cancellation.
- **After the 14 days** LSC does not ask any more. Somebody can still refresh the parcel by hand (`POST /shipments/:id/refresh`), and a report that comes in is taken in then too.

## 8f. Built in Phase 12, step E3 of 11.E: the lock on orders that a carrier has (ADR-016 §3.3 point 4)
**In short.** From the moment LSC knows that a carrier has an order, or may have it, nobody changes or cancels it directly any more. Both are requests that a second person decides about (§8d, §8e).

- **An order is locked while one of these is true:**

  | What there is | Why |
  |---|---|
  | a carrier row that is not `FAILED_FINAL` | the carrier has the order, or nobody knows, or the same sending can be repeated (`FAILED_RETRYABLE`) |
  | a late waybill that was kept | that parcel counts from then on |
  | an open hold, also when the order was never sent | somebody has reported a second waybill |

  It is free again when the carrier has refused the order for good, when "Retry failed" or a decision about an unknown result has closed the row, when the approval of a change has ended a failed sending (§8d), or when the hold is decided and nothing else is there. An order whose parcel was delivered stays locked.
- **A File B that somebody has uploaded to the portal of a carrier by hand is not seen.** LSC learns of it only when the results of the portal are imported, as long as the start of a File B is not recorded (R-13). Until then these orders are not locked. So import the results right after the upload, before anybody edits or cancels one of them.
- **What is refused:** another address, other notes, another shipping fee or discount, a line more or less, another quantity, the confirmation by hand, and the cancellation. The answer is `409 ORDER_LOCKED_AFTER_SUBMISSION`, and nothing is written.
- **The direct cancellation stays possible once the carrier itself has reported that the parcel was cancelled or came back,** as long as the shop holds no money of the order, no other parcel of it is moving, and no hold is open.
  - What a person has recorded is not enough. Then it takes a request, or a report of the carrier that confirms it.
  - A parcel that LSC does not track (from a File B) never gets there: its cancellation is always a request.
  - While a request about the order is open the answer is `409 CHANGE_REQUEST_OPEN`, with the id of the request.
- **What LSC does by itself leaves a locked order alone.** A consolidation takes no stock from it and gives it none. A comment of its buyer adds nothing and goes to review, with the reason `REVIEW_AFTER_SUBMISSION`. Nobody can put its goods into the order from there either (`409 REVIEW_AFTER_SUBMISSION`): they need one more order (§8h).
- **Not locked:** payments and refunds (one exception: §8e, no refund during a cancellation), a check of the address, and what follows from a new policy. If the COD moves, `POST_SUBMISSION_FINANCIAL_CHANGE` opens.
- **What still writes a locked order:** the approval of a request, the end of an approved cancellation, the approval of a version (it confirms a draft), an erasure of the buyer and a key rotation. `order-write-paths.test.ts` holds the list of all places that write an order, and for each one whether it asks for the lock or why not. A new place without an entry fails the test.
- **At the same moment:** whoever writes a carrier row, keeps a late waybill or opens a hold holds a lock on the order. So one of the two waits, and an edit that comes second is refused.
- **It is a rule of the application,** as the ADR says, not one of the database. Only the application writes orders (`lsc_app`); a person with access to the database is not stopped by it.

**What it means for a shop with one person.** Requests need two people, and so does the decision about a hold. Such a shop can correct an order until it is sent, unless a hold is open. After that it can only cancel it, and only once the carrier has reported the end of the parcel; for a parcel without tracking that never happens. For everything else somebody has to join the shop.

## 8g. Built in Phase 12, step E4 of 11.E: the screens for changing and cancelling a sent order (web)
**In short.** Whoever opens an order sees whether it is locked and why, and what can be done about it. Every request has a page of its own: there a second person decides, and there staff write down what came of it on the portal of the carrier. The screens only show the rules of §8d to §8f. The API decides each time.

- **The order,** `/app/orders/{id}` (`orders.read`), says whether it is locked, which parcel counts (carrier, waybill, state, the COD that was sent), and whether LSC hears about this parcel. Below stand the requests of the order. What is not possible now says why, with a link to the request that stands in the way. With `orders.manage` there is more:
  - **Asking for a change,** `/app/orders/{id}/change`. The form opens with what the order says, and only what differs is asked for. A part that cannot be changed now says why. Where the carrier did not carry out the last change of a part, the form offers to take this part back to what the parcel holds, as long as the two differ and it is possible. The old money may need the old goods beside it. Another address of the buyer, or a new one, needs `customers.manage`. A new one is typed into a small form of its own above, which stores it with the buyer at once. As long as it is typed and not stored, the change cannot be sent.
  - **Cancelling,** with a reason. It makes a request, or cancels the order at once where that is possible (§8f).
- **The list,** `/app/change-requests` (`orders.read`, in the menu): what waits for a decision, what is to be done on the portal, and which approved cancellations are not finished. The oldest come first. It says nothing about the buyers.
- **A request,** `/app/change-requests/{id}` (`orders.read`):
  - what the carrier holds beside what is asked for, the COD before and after, and the parcel as it was then and as it is now;
  - the decision, for whoever has the role and did not ask themselves;
  - what is to be done on the portal: for each part all of what the parcel has, beside all of what the order says now, and the COD that the portal has to show in the end;
  - what came of it, for a cancellation with the file, and what the request waits for now;
  - the history. Whoever may see the members of the shop reads the names of members there. The others read only whether it was themselves or somebody else. An operator of the Central is not a member, so there everybody reads "somebody else".
- **A message about a request opens this page.** The one to the owners, that nobody can decide, opens the members page as before.
- **What is possible now** comes from the API (`GET /orders/{id}/change-options`). It runs the checks of the operations themselves, without a lock, and gives the refusal as its answer. The moment can pass: a button that was there can still be refused, and then the screen says why.

**Not there**
- **Refunds have no screen.** The page of a cancellation says that it waits for the refund. Recording and verifying one goes through the API.
- **An order that no carrier has** can be cancelled on its page. It is edited on a page of its own (§8j).
- **That the buyer was erased** is not said before. The request is refused then (`CUSTOMER_ERASED`).

## 8h. Built in Phase 12, part 2 of 11.F: one more order for goods that come after the sending
**In short.** A buyer writes "one more A12" when their order is at the carrier already, or was cancelled. That order takes nothing any more. A person who looks at the comment puts the goods into a second order of the same buyer in the same livestream, and says why. This order goes its own way: its own version, its own approval, its own parcel, its own COD.

- **Who and how.** Whoever may change orders (`orders.manage`), an operator too, with `newOrder` and a reason when they resolve the review item (`POST /review-queue/{id}/resolve`). Nobody has to approve this step. LSC never does it by itself.
- **Only when no order of the buyer takes the goods.** A draft takes them, and so does a confirmed order. They do not when there is or may be a parcel, when a hold is open, or when a late waybill was kept. While one of the orders takes the goods, the answer is `409 ORDER_TAKES_GOODS`: two parcels where one is enough would cost a second shipping fee. A new order is possible while nobody knows whether the carrier has the first one. If it turns out that there is no parcel, both orders are open, and staff can cancel one.
- **A comment that was edited** ("A12" became "A12 x3") has its line already. The pieces on top get into a new order in the same way. While one of the buyer's orders takes goods, staff change that order by hand, as before, and dismiss the item.
- **What the new order is.** A draft like any other: nothing is approved or sent. It goes to the address that the first order names, as the buyer has it today; if the buyer does not use that any more, to their default one; else it has none, and cannot be approved until it gets one. No fee, no discount, no notes and no money come from the first order. A deposit that was paid for the first one stays there.
- **The goods come from the stock at once.** When there is not enough, no order is made (`409 INSUFFICIENT_STOCK`), and the item stays open.
- **The first order stays as it is:** its lines, its frozen version, its parcel and its money.
- **The record** (table `later_orders`) is written once: which order, beside which one, what that one was at the time and with which content, from which review item, by whom and when. The words of the reason stay in the review item, where an erasure of the buyer, or the end of the retention period of the comment, replaces them by `[đã xoá]`. The pages of both orders name each other (API: `follows`, `followedBy`).
- **A third one** works the same way. All later orders are beside the first one of the buyer, with the numbers 2, 3 and so on.
- **What the buyer writes next** goes into the newest order that takes it (AUTOMATION_WORKFLOWS §1): during the livestream by itself, after its end when a person resolves the comment, without `newOrder`.
- **How it gets into a version.** When the version of the livestream was approved but not sent yet, it is replaced, and the next one needs a new approval, as after every change of an order. When it was sent already, somebody has to make the next version: the web has a button for it (§8i). In the new version the first order is `ALREADY_SUBMITTED`, so nobody can approve it again; the second one is approved by itself. Do not make the next version of the old batch for this (`regenerate`): "retry failed" would be refused for the version that was sent.
- **The consolidation shares the stock again,** the older comment first, as for every draft. When somebody who wrote earlier still waits for the same goods, the new order can lose them and wait instead. So look at the new order afterwards.
- **It counts as an order** in the usage of the plan.

**What it means for a shop with one person.** It works for them: nobody else is needed. The approval of the version is still a step of its own, as for every order.

**Not there**
- Moving a deposit from one order to the other, and putting two open orders of a buyer together.
- **An order made by hand** still has no livestream, so it gets into no version, and LSC cannot send it.

## 8i. Built in Phase 12, after 11.F: the screen for the comments that wait, and the button for the next version (web)
**In short.** LSC sends a comment to a person when it cannot turn it into an order line by itself, when the buyer's order takes nothing any more, and always after the end of the livestream. Until now all of this went through the API. Now there is a list, a page for each comment, and a button for the next version of a livestream that has none open any more.

- **The list,** `/app/review-queue` (`orders.manage`, in the menu): who wrote what, when and in which livestream, and why it waits. Three tabs: waiting (the oldest first), goods in an order, closed. A comment can be closed right there, after one question. For one that the buyer changed after it had become an order line, and one that sounds as if they want fewer goods, others or none, the list leads to the page instead: closing it would leave the order as it is.
- **The page of a comment** (`orders.manage`):
  - the text, also what it said before, and a warning when it sounds like a cancellation or a question, names several goods, or was changed;
  - **the orders of the buyer** in this livestream. One that no carrier has can be changed right there: another quantity, a line less, a line more. For a sent one there is the link to its page (§8g). An order that was confirmed stays so, and its version needs a new approval; the page says it;
  - **the goods,** and a button that says what will happen: into this order, as the first order of the buyer, or as one more order with a reason (§8h);
  - closing without goods, with a note if one likes;
  - afterwards: the order that got the goods, what it still lacks, and the next comment that waits.
- **What the form fills in is only what LSC has understood word for word,** or a guess of the AI that does not contradict the text, marked as one. Whatever is doubtful stays empty, so that a person reads the comment. The person decides either way.
- **When the buyer changes the text** while somebody looks at it, the decision is refused, and the page asks to load it again. A comment that has a line goes on waiting with its new text (`COMMENT_CHANGED`). One without a line is read again from the start: its old item is closed (`REVIEW_ALREADY_CLOSED`), and the new text becomes an order line or a new item.
- **A comment that was changed after it had become an order line** changes no order by itself. The page names the order that has the line. As long as that one can be changed, the person changes its lines and then closes the comment. When a carrier has it, only goods on top can be entered here: by hand into the order of the buyer that takes goods, or, when there is none, into one more order. Fewer or other goods are asked for on the page of the order that was sent (§8g).
- **The other goods of a comment.** One comment gives one line. After the first one the page offers to add the others by hand, as long as the order takes goods. In a draft such a line waits when the stock is short, and the order with it. To a confirmed order the page adds only what the stock covers.
- **Orders that wait for a version** stand above the list of comments and above the list of versions (`orders.read`): those of livestreams that have ended, have had a version, and have none now that is open (waiting for approval, approved, rejected or being sent). LSC names the orders that could be sent, and the new ones that could not, with what they lack: the address, goods, stock, or a look at the payment. An order that was left out of an earlier version, also because the approver took it out, counts as soon as it lacks nothing, until somebody sends or cancels it. Only orders of the last 60 days.
- **The button for the next version** (`batches.generate`: owner, administrator, shop manager, order staff, and the operators with these tasks). It consolidates the livestream, as its end did: comments that LSC has not processed yet are processed, those that wait for a person go on waiting, and the stock is shared again among all its drafts, the older comment first, so a draft can lose goods that it holds. The page says so before. Then the version is made and waits for its approval. It has no creator, so SoD-2 does not stop whoever pressed. They still need the right to approve, which order staff do not have. Two who press at the same moment make one version.

**What it means for a shop with one person.** An owner can do all of this alone.

**Not there**
- **Editing an order apart from its goods** (address, notes, fee, discount): there is a page for it (§8j), and this one leads to it.
- **Comments by hand after the end of a livestream** (`409 LIVESTREAM_ENDED`). After the end a comment can only come from the platform.
- **Better reading during a livestream.** What LSC orders by itself follows the parser, which did not change. Its known mistakes are in [STEP_REVIEW_SCREEN_PLAN](phase-12/STEP_REVIEW_SCREEN_PLAN.md) §6.
- **An open proposal of the AI** stays in its own list when a person decides about its comment here.

## 8j. Built in Phase 12, after §8i: the screen to edit an order that no carrier has (web)
**In short.** An order from a livestream begins without an address, and an order without one cannot be sent (`ADDRESS_INVALID`). Until now an address, a note, the shipping fee and a discount of such an order went through the API only. Now there is a list of the orders without an address, a search by buyer, and a page to edit an order.

- **The list,** `/app/orders` (`orders.read`), says what each order still lacks. Whoever may see buyers (`customers.manage`) finds more there:
  - who bought what, and in which livestream. A phone number or an address is not in it;
  - a tab with the orders without an address: those of a livestream, not cancelled, with at least one line that was not removed; the newest first;
  - a search by phone number, in any spelling, or by name, with or without accents. A "chị" or "anh" in front of the name does not count. It also finds the orders of a buyer whose parcels go to somebody else, by the number or the name of that person.
- **Editing,** `/app/order-edit?id=…` (`orders.manage`), for an order that no carrier has. A locked or cancelled one leads to its own page (§8f, §8g).
  - **The address** (needs `customers.manage` as well). For an order that has none, one that the buyer has already takes one press. Another one is typed, with province and ward chosen from the list, and is stored with the buyer and in the order in one step (`EnterOrderAddress`). One that is wrong can be corrected: with the buyer and in this order. Other orders keep what they have, and the page says so.
  - **The goods:** another quantity, a discount of a line, a line less, a line more, from the livestream or from the whole shop. A line that waits can try the stock again. In a draft a new line waits when the stock is short; a confirmed order does not take it (`409 INSUFFICIENT_STOCK`), because nothing would ever give it its goods. The form offers the first 50 goods of the livestream and says when there are more; its search finds all.
  - **The shipping fee, the discount of the order and the note for the carrier.** The page says that the fee goes into the COD only if the policy of the shop says so. Which policy the shop has does not stand there; the COD on the page follows it.
  - **After an address** the page leads to the next order without one.
- **A change can undo an approval.** When orders of the livestream are approved and not on their way to the carrier, the page says how many, and what a change does: the version is replaced, and all of them have to be approved again (APR-09). The boxes are there only after a press on "Vẫn sửa". While a sending runs, an order whose turn has not come can still be changed; it then drops out of this sending and needs a next version. The page says that, too.
- **How the change gets into a version** stands on the page in one sentence, once the order lacks nothing: with the first version at the end of the livestream; by itself, because LSC makes the next one at once; or on request, because the last one was sent already (the button of §8i). An order without a livestream gets into none.
- **The page sends only what differs,** and an address that the order has already leaves it as it is. A higher version of an order alone would end approvals for nothing. The other routes of the API raise it in any case.
- **When somebody else changes the order meanwhile,** the change is refused (`412`), and the page shows the new state. What was typed stays, but not where the order says something else by now, and not in a correction of an address that somebody else has corrected. So a second press undoes nothing that a colleague did, unless its button says so: when the order has got an address meanwhile, the one that somebody is typing says that it replaces it. And the form that adds goods forgets the choice after a refusal that can mean that they are in the order already.
- **The table of a version** says in words why an order cannot be approved, leads from an order to its page, and says how many orders have no usable address and who can enter one. Whoever decides about a version that was replaced meanwhile is refused; the page loads the new one and says why. When that one is still being made, they load the page again a little later. Orders that they had left out stay left out.
- **One message for each batch.** Every saved change makes a new version and asks for its approval. As long as an approver has an unread message about the batch, they get no second one (AUTOMATION_WORKFLOWS §8).

**Who can do what.** Owner, administrator, order staff, customer service and operators with both permissions do all of it. The shop manager may edit orders but not see buyers, so they change everything but the address. That was decided with the roles, and this step does not touch it.

**What it means for a shop with one person.** An owner can do all of this alone.

**Not there**
- **An order made by hand** still has no livestream, so it gets into no version, and LSC cannot send it. It can be edited here.
- **One address for all open orders of a buyer.** The page names the other orders, and each one takes the address with one press.
- **Waiting before the next version is made.** A hundred addresses after the end of a livestream make up to a hundred versions. Only the last one is there to approve. The numbers are in [STEP_ORDER_EDIT_PLAN](phase-12/STEP_ORDER_EDIT_PLAN.md) §1.

## 9. Tests
APR-01 no approval → 0 carrier calls · APR-02 invalid approval (wrong permission, SoD, ineligible item) → 0 calls · APR-03 stale approval → 0 calls · APR-04 tenant A cannot approve tenant B's batch (404) · APR-05 retrying a successful submission → no new waybill · APR-06 partial failure → only failed items retried · APR-07 every decision and invalidation is in the audit log, and the chain verifies · APR-08 an operator without `batches.approve` scope is refused · APR-09 an edit during review → STALE → v2 generated · APR-10 concurrent approve + payment verify → exactly one of {approval rejected as stale, approval invalidated}; never approved with a stale COD · CNF-01 … CNF-30 ([TEST_STRATEGY](TEST_STRATEGY.md) §2.6): the confirmation by an approval, also at the same moment as changes, payments, imports and submissions · CHG-01 to 39, CHG-W1 to W18 and E2E-07 (same place): changing or cancelling an order that a carrier has · RVW-01 to 14, RVW-W1 to W5, EXP-23, EXP-24 and E2E-08 (same place): the comments that wait for a person, and the next version after the sending · ORD-08 to 13, ORD-W1 to W8, CHG-40, NTF-03 and E2E-09 (same place): finding and editing an order that no carrier has.
