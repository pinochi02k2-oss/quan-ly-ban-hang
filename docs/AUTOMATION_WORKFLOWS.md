# Automation Workflows

Version 1.0 · 2026-11-27 · Directive §6, §9–§13 · Every workflow is deterministic and auditable. Configurable thresholds live in `automation_policies` (versioned). **Hard rules (marked 🔒) are not configurable.**

## 1. Comment → order
```
comment.received
 └─ dedupe on (platform, platform_comment_id) ─ duplicate? → mark DUPLICATE, stop
 └─ edited? → record edit; if already linked to an order item → re-parse → change? → flag the order for review (never auto-modify a confirmed order)
 └─ order key = platform_created_at (fallback: received_at, flagged ARRIVAL)
 └─ RuleParser (codes, variants, qty, phone) ─ confident? ──yes──► create/extend draft order (idempotent on comment id)
                                              └─no──► AI extraction (if enabled)
                                                        ├─ confidence ≥ t_high → draft order (marked ai_assisted)
                                                        ├─ t_low ≤ c < t_high → review queue
                                                        └─ < t_low / schema invalid → review queue (or IGNORED if no purchase intent)
 └─ stock reservation in comment order; overflow → waitlist
```
- **🔒 One comment never creates more than one order item.** Enforced by a unique key on `order_items.source_comment_id`.
- **Implemented (6.4, RULES-1):**
  - **Parser:** `modules/live/domain/comment-parser.ts`, pure and deterministic. A comment naming several codes, a cancel word, an unknown code next to a purchase word, a quantity above 10, or an ambiguous variant goes to review. It never guesses.
  - **Resolving a review item (Phase 12, 11.F part 1; ADR-016 §3.3 point 7):** a person may choose only one of the parser's candidate variants, or, when it gave none, a variant from the livestream's lineup, also after the livestream has ended. Known limit (founder, 2026-12-22): accepting an AI proposal does not check the candidates; its variant always comes from the lineup. The page of the comment (ORDER_APPROVAL_WORKFLOW §8i) can fill in the form, but by rules of its own, stricter than those of the parser (`careful-reading.ts`): a person decides there, so whatever is doubtful stays empty.
  - **A buyer whose order is confirmed (step 4 of 11.D):** approving a version confirms its orders, so a comment can meet a confirmed order. A line that nobody has looked at (from the rules, or from an AI that is sure) never goes into it: the comment goes to review. A person can put the line in, by resolving the item or accepting the proposal.
    - The order stays confirmed. Its version is replaced, and the next one needs a new approval.
    - Refused with `REVIEW_AFTER_SUBMISSION` when there is or may be a parcel: the order is at the carrier or may be there, it is being sent, it has an open hold, or its late waybill was kept (until step E3 of 11.E the code was `ORDER_NOT_DRAFT`). `ORDER_NOT_DRAFT` now means that every order of the buyer in this livestream was cancelled, or, as the reason of a review item, that the order is confirmed and nobody has looked at the line yet. Refused with `INSUFFICIENT_STOCK` when the stock is short. The item stays open.
    - The same holds for a draft with an open hold: no comment adds a line to it, whoever has looked at it (ORDER_APPROVAL_WORKFLOW §8f).
    - **LSC does not know that somebody has uploaded File B to the portal of a carrier by hand** until the results of the portal are imported (as long as the start of a File B is not recorded, R-13). Until then a line can still be put into such an order, as staff can change it. So import the results before working on the review items of these buyers.
    - The worker carries out an accepted proposal of the AI a moment later. If the line is refused then, the acceptance stays recorded and nobody gets a message: the review item is still open, and a person goes on from there.
    - Goods for a buyer whose order has been sent need one more order, which a person opens from the review item (see "The orders of a buyer in a livestream" below). (Until step 4 a sent order was still a draft, so it took the line although its parcel had gone.)
    - When the carrier has refused the order for good, or its version was sent without it, no new version comes by itself; the next consolidation takes the order. Somebody has to start it. While no version of the livestream is open, the web names such orders of the last 60 days, above the list of comments and above the list of versions, with a button for whoever may make versions (`POST /livestreams/:id/next-version`; ORDER_APPROVAL_WORKFLOW §8i).
  - **New buyers:** a buyer without a customer record gets one, together with their platform account, in one step. If the same buyer turns up in two livestreams at the same moment, the second flow waits for the first and takes the customer that is there (LOR-08). Known limit: two livestreams that share two or more new buyers, in the opposite order and at the same moment, can still block each other. Then PostgreSQL ends one of the two and nothing of it is stored: a comment from the platform is repeated by the worker, an import of a file has to be sent again.
  - **The orders of a buyer in a livestream.** LSC makes the first one by itself, keyed `live:<livestream>:<customer>`. Only a person can open another one, and only when none of those that are there takes the goods (Phase 12, 11.F part 2; ADR-016 T-11; ORDER_APPROVAL_WORKFLOW §8h).
    - **A line goes into the newest order that takes it,** by the rules above, which are asked for each order: from the rules, from the AI and from a person. So the next comments go into the second order as long as that is open, and into the first one when only that is free again.
    - **When none takes it,** the comment goes to review, and the reason is that of the newest order that is not cancelled.
    - **A comment that arrives after the end of the livestream** always goes to a person (`LIVESTREAM_NOT_LIVE`), also when an order of the buyer is open. It can only come from the platform then: an import by hand is refused (`409 LIVESTREAM_ENDED`), so a shop that types its comments in has to do that before the end.
  - **Processing order:** PENDING comments are processed under a livestream row lock, in `order_key` order (platform time, or arrival time flagged ARRIVAL). Since 2026-12-23 the orders that their buyers already have in this livestream are locked first, by ascending id, before any order or stock is written (X-2, ADR-016 §3.1; CON-08).
  - **Late arrivals:** a comment that *arrives* after later-timestamped comments were processed is waitlisted at first. Consolidation (7.1) then reallocates stock among DRAFT orders strictly by platform time, so it gets its unit back. CONFIRMED orders keep what they hold, and so does a draft that a carrier has or that has an open hold: it gives no stock and gets none (LCK-07). They get no stock back by themselves either: when staff add a line by hand and the stock is short, the line waits, and the order cannot be approved until the line is changed or removed.
  - **AI extraction:** not built (Phase 9). Uncertain comments go to the review queue.
- Defaults: `t_high = 0.90`, `t_low = 0.60` (per tenant).

## 2. Payment verification
```
record (staff / statement import / provider) ─► PENDING
   ├─ finance reviewer verifies (SoD) with evidence ─► VERIFIED + reconciliation (MATCHED via statement | MANUALLY_CONFIRMED)
   ├─ reject ─► REJECTED      ├─ dispute ─► DISPUTED
financial summary recomputed on every ledger event ─► payment status (FINANCIAL §4) ─► stale-check on export versions
```
**🔒 AI, chat messages and screenshots cannot move a transaction to VERIFIED or MATCHED.**

## 3. Livestream end → consolidation → export → approval
1. The trigger is `livestream.ended`: either platform end, or staff pressing "End".
2. The consolidation job runs (idempotent per livestream + run). It:
   - waits for in-flight comment processing to drain, with a configurable grace period (default 2 min);
   - locks every order of the livestream before it reads one (since 2026-12-23; X-2, ADR-016 §3.1). A change by staff is either finished before that, and counts, or it waits until the run is stored (CON-06, CON-07);
   - collects orders, recomputes financial summaries and validates addresses;
   - creates merge proposals (if the policy allows).
3. It generates version v1, File A and File B (EXCEL spec), then notifies the approver(s).
4. Approval follows ORDER_APPROVAL_WORKFLOW.md. **🔒 Approval is always human.**
5. `approval.decided` → carrier submission queue for approved items.

## 4. Carrier submission and tracking
- Submission per item follows INTEGRATION_SPECIFICATION §3. Concurrency is limited per carrier account (default 3).
- Tracking takes webhooks or polls (default every 30 min for active shipments). Raw statuses are mapped to normalized ones, and the state machine validates the transition:

| From | Allowed to |
|---|---|
| CREATED | PICKUP_PENDING, PICKED_UP, CANCELLED |
| PICKUP_PENDING | PICKED_UP, CANCELLED |
| PICKED_UP | IN_TRANSIT, AT_DELIVERY_HUB, RETURNING |
| IN_TRANSIT | AT_DELIVERY_HUB, OUT_FOR_DELIVERY, RETURNING |
| AT_DELIVERY_HUB | OUT_FOR_DELIVERY, IN_TRANSIT, RETURNING |
| OUT_FOR_DELIVERY | DELIVERED, DELIVERY_FAILED |
| DELIVERY_FAILED | OUT_FOR_DELIVERY, AT_DELIVERY_HUB, RETURNING |
| RETURNING | RETURNED |
| DELIVERED, RETURNED, CANCELLED | (terminal) |

Out-of-order events (by carrier `occurred_at`) are stored, but they move the status only forward in this graph. Invalid transitions go to review, and the shipment is not corrupted.

**Built in 8.4:**
- **Shipments:** `carrier.item_succeeded` → `CreateShipment` (one shipment per successful submission, CREATED, COD as accepted). A COD mismatch opens `CARRIER_COD_MISMATCH` on the shipment.
- **Tracking:** `IngestTrackingEvents`. Each carrier event is stored once (dedupe by carrier event id) and the events are applied in time order. Every event's outcome is recorded:
  - APPLIED, NO_CHANGE;
  - OUT_OF_ORDER: older than the last applied event, kept as history, never moves the status back, even on an allowed edge;
  - INVALID_TRANSITION, UNKNOWN_STATUS: open an exception for a person.
  The database enforces the same edges (`shipment_transition_allowed`).
- **Sources:**
  - polling: `POST /shipments/{id}/refresh`, and the `tracking.poll` job per shop (`PollActiveShipments`); the 30-minute schedule is built (`job-schedules`, 11.H.3) and switched off. The job asks about every parcel with tracking that has not ended, and since step E2 of 11.E also about one whose cancellation only a person recorded, for 14 days or until the carrier confirms it. One run takes at most 200 parcels of a shop, those first whose last news is the oldest;
  - the simulator's feed: `POST /shipping-accounts/{id}/simulator/tracking`;
  - **webhooks are not built**: no carrier webhook format is claimed before 8.7.
- **Status mappings:** `carrier_status_mappings` holds only the simulator's `SIM` profile.
- **An end that a person recorded (step E2 of 11.E, ADR-016 11.E-B4 and B6, migration 0066):** the outcome of a cancellation on the portal ends the parcel as `CANCELLED`, or as `RETURNED` for one that LSC does not track. It is an event of the parcel with the source `MANUAL`, and follow-ups stop. The parcel keeps a mark (`end_unconfirmed_since`) until the carrier says something:
  - it reports the same end: the mark goes, and the end is final (audit `shipment.end_confirmed`);
  - it reports a state from the pickup on: a `CANCELLED` parcel takes that state, whatever time the report carries, and `MOVED_AFTER_CANCELLATION` opens. This is the only way out of `CANCELLED`;
  - anything else changes nothing, as for every parcel that has ended.
- **ORDER_APPROVAL §6:** after an order or ledger event, `CheckPostSubmissionChange` compares the live final COD with each non-cancelled, non-returned shipment's COD. A difference opens `POST_SUBMISSION_FINANCIAL_CHANGE` (once per new value). The order is not re-approved; staff fix it with the carrier. Since step E2 of 11.E the same comparison runs when a parcel leaves `CANCELLED` again.
- **Exceptions:** `GET /shipment-exceptions`, `POST /shipment-exceptions/{id}/resolve` (`shipments.dispatch`, with a resolution note). The web page `/app/shipments` lists shipments and open exceptions.

## 5. Shipper follow-up (directive §12)
```
trigger: shipment enters AT_DELIVERY_HUB (or configured status) and no progress for policy.idle_hours (default 12h)
 level 1: send authorized message via carrier-supported channel / legitimately provided contact  → wait policy.wait1 (default 4h)
 level 2: second message (different template)                                                     → wait policy.wait2 (default 6h)
 level 3: third message (if configured)                                                           → wait policy.wait3
 unresolved: notify shop manager / operations team (followup.escalation_required) → HANDED_TO_STAFF
stop immediately (and cancel all pending timers) when: DELIVERED | CANCELLED | RETURNED | resolved by staff | authorization or consent withdrawn
```
- **🔒 Never impersonate carrier personnel.** Messages identify the shop or operations center.
- **🔒 No contact after a stop condition.** Every send re-checks the shipment status and the stop flags inside the same transaction that records the attempt (FUP tests).
- If no authorized channel exists for a carrier, level 1 is a staff task (manual call), not an automated message.

**Built in 9.5:**
- **Scheduling:** the tick (`followup.tick`, every 15 minutes per shop, inserted by `job-schedules` like `tracking.poll`; built and switched off) does two things:
  - it starts follow-ups for shipments at a trigger status that have been idle for `idleHours`;
  - it runs each due follow-up in its own transaction.
- **Policy** (`followup`, owner-approved). Defaults:
  - trigger statuses AT_DELIVERY_HUB and OUT_FOR_DELIVERY;
  - 12 h idle;
  - levels `[4, 6]` (the wait in hours after each level; 1–3 levels).
- **Channel:**
  - the channel is the carrier's own (`CarrierAdapter.requestFollowUp`, capability `followUp`). Only the simulator has it today; no real carrier channel is claimed;
  - a shipment without a channel (for example one recorded from a carrier portal) becomes a STAFF_TASK and is HANDED_TO_STAFF at once;
  - after the last level the follow-up is HANDED_TO_STAFF;
  - both hand-offs notify the members holding `shipments.dispatch` in-app (`FOLLOWUP_HANDED_TO_STAFF`).
- **Message text:** it names the shop and the waybill and says it is not from carrier staff. It holds no buyer data.
- **Stop conditions:**
  - the `shipment.status_changed` consumer stops open follow-ups on DELIVERED, CANCELLED or RETURNED;
  - staff can resolve one (`POST /shipment-followups/:id/resolve`, `shipments.dispatch`);
  - a disabled shipping account stops it (AUTHORIZATION_WITHDRAWN).
- **Restarts:** a closed follow-up is not restarted unless the carrier reports new activity.
- **Cancelled orders (since step E2 of 11.E):** a follow-up asks the carrier to deliver, so none begins for a parcel whose order is cancelled, and one that has begun rests: it stays `ACTIVE` without a further message, because there is no stop reason for this yet. This matters for a parcel that moves after its cancellation (11.E-B4).
- **🔒 FUP-03, three layers:**
  - each run locks the follow-up and then the shipment, and checks every stop condition first;
  - the attempt is recorded before the request is made, in the same locked transaction (a deliberate exception to "carrier calls outside transactions": the lock is the guarantee);
  - a database trigger refuses any attempt once the follow-up is no longer ACTIVE or the shipment is final.

## 6. Customer risk (directive §7)
- Indicators are explainable events, e.g. `DELIVERY_FAILED` (with the reason), `RETURNED`, `UNREACHABLE_CONFIRMATION` and `PAID_ON_TIME` (positive), each weighted per policy.
- The score is the sum of weighted events in a window. The output shows every contributing event.
- **🔒 A single failed delivery never yields "high risk".** Defaults: minimum 3 orders observed, and high risk requires ≥ 2 negative events.
- **🔒 No automatic "fraud" label.** High risk can only *suggest* actions (require a deposit, call before shipping), and a human decides.

**Built in 9.4:**
- **Events** (`customer_risk_events`, append-only):
  - the `shipment.status_changed` consumer records one event per shipment and kind: DELIVERY_FAILED (reason = the carrier's status), RETURNED, or DELIVERED → PAID_ON_TIME (COD paid on delivery). A return that a person recorded for a parcel without tracking (step E2 of 11.E) counts like one of the carrier, with the reason `MANUAL_RETURNED`;
  - staff record UNREACHABLE_CONFIRMATION by hand (`customers.manage`, a reason without personal data). It is the only kind a person can enter;
  - a parcel that moved although its cancellation was recorded (`MOVED_AFTER_CANCELLATION`, step E2 of 11.E) counts neither for nor against the buyer, like a secondary parcel (ADR-016 K-7): they had cancelled in time.
- **Weights at read time:** the weights come from the owner-approved `risk` policy when the risk is read, so a policy change re-weighs history. Defaults:
  - window 180 days, minimum 3 confirmed orders (the approval of a version confirms its orders since step 4 of 11.D, so buyers reach this number sooner), minimum 2 negative events;
  - thresholds MEDIUM ≥ 3, HIGH ≥ 6;
  - weights: DELIVERY_FAILED 3, RETURNED 4, UNREACHABLE 2, PAID_ON_TIME −1.
- **Floor on negative events:** the policy schema refuses minNegativeEvents below 2, and the scorer applies the floor again.
- **Capping:** a HIGH score without enough history or negatives is shown as MEDIUM, with `caps` saying why.
- **`GET /customers/:id/risk`** (`orders.read`) returns:
  - level and score;
  - every contributing event with its weight and reason;
  - orders observed and negative events;
  - caps;
  - suggestions: MEDIUM → call before shipping; HIGH → also require a deposit;
  - the policy version;
  - `decidedBy: HUMAN`.
- **Nothing is applied:** reading the risk changes no customer, order or payment, and the output carries no label. In 9.6 the shop dashboard shows a risk watch list (customers with at least two negative events, scored by these rules). A per-order risk badge on the order and approval screens is not built yet.

## 7. Customer messaging
Templates are per tenant and per locale. AI may draft. Sending requires a human, unless the tenant enables auto-send for a specific low-risk template (order confirmation, payment instructions). Consent and platform policy are checked on every send.

**Built in 9.3:**
- **Templates:**
  - versioned per key: a new version archives the old one and a version is never changed (DB trigger);
  - locale `vi`;
  - purpose ORDER_UPDATES or MARKETING; risk LOW or NORMAL. Marketing is never LOW (CHECK);
  - variables: `{{ten_khach}}`, `{{ma_don}}`, `{{tien_cod}}` and `{{ten_shop}}`. Any other variable is refused (`UNKNOWN_VARIABLE`);
  - only `tenant.settings_manage` creates templates.
- **Draft** (`messaging.send`):
  - rendered from the customer and the order. `tien_cod` is the calculator's `finalCod`, never recomputed;
  - a missing value is refused (`MISSING_VALUE`), and so is an order of another customer;
  - the text is personal data: sealed as PII field `message.body`.
- **AI rewording** (optional, `reword: true`):
  - the AI receives the template text with its `{{variables}}`, never customer data;
  - a draft that adds or drops a variable, or no usable answer, falls back to the template as written (`aiFallback`);
  - an AI draft is only ever sent by a person.
- **Send:**
  - consent is checked at the moment of sending: the latest record for (purpose, contact channel) must be GRANTED. Sending and recording a consent run one after the other for a customer: a withdrawal that is stored first stops the message, and one that comes second is stored after it (LOR-06);
  - otherwise the message is REFUSED with `NO_CONSENT` or `CONSENT_WITHDRAWN`. The refusal is recorded and audited, not thrown away;
  - delivery CLIPBOARD returns the text for the person to paste into their own app. SIMULATED delivers to the simulator (`isSimulated`, refused in production);
  - no real channel is connected;
  - `message.sent` goes to the outbox.
- **Automatic send** (`AutoSendMessage`, system actor `system:messaging`) only when all hold:
  - the owner listed the template in the approved `messaging` policy (`autoSendTemplates`, empty by default);
  - the template is LOW-risk ORDER_UPDATES;
  - the text is the template as written. AI-drafted is impossible: DB CHECK;
  - an automatic channel is bound (only the simulator today);
  - consent stands at that moment.

  Nothing triggers it yet: the shipper follow-up (9.5) is its first caller.

## 8. Notifications (directive §16)
| Event | Default recipients |
|---|---|
| livestream ended | Shop Manager, Order staff |
| export complete / approval required | Approvers |
| address verification needed | CS agents |
| payment discrepancy | Finance reviewers |
| carrier submission complete / failed | Approver, Order staff |
| follow-up intervention | Shop Manager / operator |

Channels: in-app + email (MVP); others via adapters later.

**Built in 7.8 (in-app only):**
- **Module:** `notifications` with table `notifications` (one row per recipient and source outbox event, so a redelivered event notifies once; only `read_at` can change, once).
- **Events and recipients:** `approval.requested` → members with `batches.approve` ("Có lô đơn cần duyệt"); `approval.granted` / `approval.rejected` → members with `batches.generate`, except the decider; `approval.invalidated` → members with `batches.approve`.
- **Content:** texts carry the livestream title, and the version and counts where they matter, never buyer data, and link to `/app/batches/{id}`.
- **One message for each batch (since the screen to edit an order, ORDER_APPROVAL_WORKFLOW §8j).** Every saved change of an order makes a new version and a new `approval.requested`. An approver who has an unread message about the batch gets no second one, as long as nobody has decided since. So this message names the livestream, but no version and no number of orders. None is sent about a version that was decided or replaced before the event is handled. The message that an approval was undone no longer names the cause: that is an English note for the audit log.
- **API and web:** `GET /notifications` (own, with `unreadCount`), `POST /notifications/{id}/read` (404 for another user's), `POST /notifications/read-all`. The web shows an unread badge in the navigation and a list at `/app/notifications`.
- **Changes of sent orders (step E1 of 11.E):** `order.change_requested` → every member who can decide about the request at that moment (the role `order_change_approver`, owner or manager, second factor switched on), except the person who asked. If that is nobody, the shop owners are told that somebody needs the role, with a link to the members page. `order.change_decided` → the person who asked, as long as they are a member; the text says whether the parcel still has to be changed on the portal of the carrier. The other messages open the request (before step E4 its order); none holds buyer data. If a request was decided or withdrawn before `order.change_requested` is handled, nobody is asked to decide about it any more; the person who asked still hears of the decision.
- **Cancellations of sent orders (step E2 of 11.E):** the same two messages, with words of their own. The one about the decision says what is next: cancel the parcel on the portal and write down the result with a file, or nothing at the carrier, or that the order is cancelled already. New is `order.change_ended` → the person who asked, when somebody else or the carrier has brought an approved cancellation to its end: the order is cancelled, or it could not be. Whoever ends it themselves gets no message.
- **Not yet:** email needs a verified sender (INTEGRATION_SPECIFICATION §7). Operators are not notified in the shop's inbox. Livestream-ended, address and payment notifications arrive with their workflows.

**What the worker does for a cancellation (step E2 of 11.E, ORDER_APPROVAL_WORKFLOW §8e):** after `payment.verified`, `payment.rejected`, `shipment.status_changed` and `order.hold_resolved` (also when a late waybill is kept) it looks whether the order has an approved cancellation that waited for this, and takes it as far as it goes (`FinishCancellation`). A second delivery of the event changes nothing.

## 9. Policy catalog (excerpt)
**Built in 6.9:**
- **Keys:**
  - `shipping_fee` {collectFromRecipient, appliesTo};
  - `payment_rules` {depositRequired, blockWithoutRequiredDeposit, blockOnPaymentFailed};
  - `reconciliation` {autoMatchExactReference, autoVerifyExactMatch};
  - `ai` {thresholds.extractOrderIntent: {autoAccept, review}} (9.1): AI confidence thresholds, default 0.9 / 0.6;
  - `approval` {sodWaiver} (7.6): SoD-2 waiver for single-person shops. Every approval made under it records `sod_waived`. It can never skip the approval itself.
- **Lifecycle:** each change is a new version, PROPOSED by `tenant.settings_manage`, and ACTIVE only after the **shop owner** approves it (an operator never can). Values are immutable and history is kept.
- **A policy in use does not change (step 1 of 11.D, migration 0062):** a decision on a version, a submission and the start of a File B lock the policies they compute with before they read them, and keep them until they are stored. The approval of a policy waits for them, at most 3 s (then `409 POLICY_BUSY`, nothing changed), and they wait for an approval that is running.
- **The same for new orders (step 2 of 11.D):** every flow that can create an order locks `payment_rules` and `shipping_fee` before it touches a customer, an order or the stock: an order made by hand, an import of comments, a comment from the platform, consolidation, resolving a review item into an order line, and accepting an AI proposal. A batch keeps them until it ends. So the refresh that follows an approval finds every order that was computed with the old rules. A new order without this lock is an error (LOR-07).
- **The default** counts only for a policy that was never approved. An approved history without an active version is an error, and nothing is computed with it.
- **Hard rules:** schemas are strict, so no key can override a 🔒 rule. Fully paid ⇒ COD 0 holds whatever `shipping_fee` says (COD-13).
- **Effect:** `OrderService` reads the active policy for every calculation. The stored payment summaries of open orders are recomputed by the `policy.activated` consumer, 500 orders at a time, each part with its orders locked (POL-08, POL-09).
- **Auto-verify** is attributed to the approving owner. It never applies when that owner recorded the payment (SoD), and never to amount/time guesses.
- Other keys (`consolidation.*`, `ai.*`, `messaging.*`, `followup.*`, `risk.*`) arrive with their phases.

`deposit_required`, `block_without_required_deposit`, `block_on_payment_failed`, `shipping_fee.*`, `consolidation.merge_same_customer`, `ai.thresholds.*`, `ai.enabled`, `messaging.auto_send.*`, `followup.*`, `risk.*`, `auto_verify_exact_bank_match` (owner-approved), `sod2_waiver` (owner-only).
