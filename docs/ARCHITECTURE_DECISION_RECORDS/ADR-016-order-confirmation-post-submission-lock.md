# ADR-016 — Order confirmation on approval, post-submission lock, and SoD on payment rejection

**Status:** Proposed · 2026-11-28 · consolidated 2026-11-29 · [Phase 11 – Post-E2E Hardening](../phase-11/PHASE_11_PLAN.md).

- Nothing in this ADR is implemented. Phase 11 implementation has not started.
- **Nothing here is proven.** Every mechanism is a proposal until its tests pass. No point is marked verified.
- **Founder Decision** tables quote the decision text as recorded. A decision partly replaced by a later one keeps its text and carries a *Current effect* note.
- History, superseded text, the original design review and its evidence: [history appendix](appendix/ADR-016-history.md) (not normative).
- An eleventh round on 2026-11-29 decided X-1 … X-9 (§2). It raised Y-1 … Y-4, decided in a twelfth round (§2). Recording them raised Z-1 … Z-6, decided in a thirteenth round (§2). Recording those raised W-1 … W-4, decided in a fourteenth round (§2). They were checked against the earlier Founder Decisions before editing; no contradiction between decisions was found. One open reading remained: V-1.
- A fifteenth round on 2026-11-29 decided V-1, T-1, T-9 and T-11, and confirmed that OPEN-6 stays (C-1). Its open readings U-1 … U-3 were confirmed in a sixteenth round. U-4 was decided the same day: every refund of the order is refused while a cancellation is pending or UNKNOWN. U-5 was decided the same day: a refund recorded before the cancel request cannot be verified while it is pending or UNKNOWN. No question is waiting for the founder; design, proof and counsel points remain (§6).
- Contents: 1 what you are asked to decide · 2 context and base decisions · 3 design by business area · 4 consequences and alternatives · 5 risks · 6 pending points · 7 conflicts decided and still open · 8 O-point traceability · 9 verification.

## 1. What the founder is asked to do before accepting
| Item | Where |
|---|---|
| Set the retry parameters of Y-2 after a separate design (T-1, T-9, T-11 are decided; T-2 is answered by X-5) | §3.3, §6 |
| Counsel: O-26 and T-10 | §6 |
| Accept that the open technical points and every mechanism still need design or proof | §6, §9 |

## 2. Context and base decisions
The `demo-b` E2E run (simulated carrier, 3 orders submitted) and the audit after it found:
- orders never leave DRAFT;
- one counter, `orders.version`, serves both as HTTP concurrency token and as the snapshot's content version;
- shipped orders can still be edited;
- the same order can get a second waybill through a second batch;
- a policy change can alter a shipped order's COD without an exception;
- the recorder of a payment can reject it.

Code evidence for each is in the appendix (*Context*).

### Base decisions (Founder Decisions, 2026-11-28)
| ID | Decision |
|---|---|
| D1 | An order moves DRAFT → CONFIRMED when it is approved in an export decision; only approved orders; atomic with the decision; correct for partial decisions; never confirmed twice; a defined outcome when the order changed before the decision. No new status unless proven necessary. **CONFIRMED must bump the order's aggregate version**; a snapshot is stale only when exported content changed; concurrency control must not be weakened |
| D2 | After a successful carrier submission, fields that affect shipping or money cannot be edited directly; changes go through an exception process that records requester, approver, reason, before, after, times and result; an unknown carrier outcome is handled; the submitted snapshot stays comparable; never a second waybill |
| D3 | The recorder of a payment cannot reject it; backend check; `SEPARATION_OF_DUTIES`; other payment paths checked; verification unchanged; payment history not modified |
| OPEN-1 | Phase 11 – Post-E2E Hardening |
| OPEN-2 | Manual confirmation is kept, with restricted permission. It never replaces or bypasses export approval: carrier submission still needs an approved item of the current version |
| OPEN-3 | A CONFIRMED order never returns to DRAFT automatically; a status change back goes through the exception process |
| OPEN-4 | Every field that affects the data sent to the carrier is locked, including `notes`. `notes` is exported as File B "Ghi chu" (`0023_export_files.sql:35`, `snapshot-builder.ts:74`) |
| OPEN-5 | A new permission `orders.change_request.approve`; privileged (TOTP 2FA required); the approver must differ from the requester |
| OPEN-6 | For now a change request is recorded and approved in LSC only. Staff update the carrier portal themselves and record the outcome. No carrier API is assumed |
| OPEN-7 | Cancellation after submission is its own request kind, `CANCEL_AFTER_SUBMISSION`, on the same change-request mechanism and audit |
| OPEN-8 | A personal-data retention, anonymisation and erasure policy is designed according to legal obligations. Data needed for reconciliation and proof of transaction is never erased |
| OPEN-9 | The rejection SoD also applies to `RejectReconciliationItem` when the recorder or importer can be identified |
| OPEN-10 | Before carrier submission, resolving a review item must produce a new snapshot and invalidate the previous decision if the content changed. After submission, it goes through the exception process |
| OPEN-11 | A successfully submitted order stays locked. The lock is released only on a certain failure with confirmation that no waybill exists. Re-shipping returned goods needs its own future flow |

*Current effect:* OPEN-3 is read as adjusted by **X-5**: a CONFIRMED order never returns to DRAFT, automatically or by request; Phase 11 has no such process.

### Decisions on the consolidation conflicts (Founder Decisions, 2026-11-29)
English rendering of the founder's answers; the original wording of the added conditions is in the appendix.

| ID | Founder Decision |
|---|---|
| X-1 | **A.** Dedicated roles, as in O-15, for `orders.change_request.approve` and for the manual-confirmation permission, assigned to nobody |
| X-2 | **A.** Comment processing locks orders by ascending `order_id`: the existing orders are locked first, in id order; newly created orders need not be |
| X-3 | **A.** Each File B import is bound by PC-1, PC-2 and PC-3. PC-4 is for testing and PC-5 for switching R-13 on |
| X-4 | **A.** Every authorization still active and not expired blocks the shop, even with no operator assigned or before its start date |
| X-5 | **A.** Phase 11 has no process that turns CONFIRMED back into DRAFT. An order not yet sent to the carrier can only have its content edited through re-approval, or be cancelled. The reading of OPEN-3 is adjusted accordingly; no third request kind is added |
| X-6 | **B.** UNKNOWN may only query the carrier's status and is never resent. If the result cannot be verified, the row must move to MANUAL_RECONCILIATION. `ResolveCarrierOutcome` is used only when the status is MANUAL_RECONCILIATION or MANUAL_SUBMITTING, under the conditions and permissions already decided |
| X-7 | **A.** The test descriptions are corrected now; the test code is changed at implementation |
| X-8 | **A.** The audit chain keeps the history of role assignment and revocation. Each event records the role, the member, the actor, the grant or revoke action, the reason and the time. Audit history is never deleted or lost |
| X-9 | **A.** Self-revocation is the intentional exception to "only `shop_owner` revokes" |

### Decisions on Y-1 … Y-4 (Founder Decisions, 2026-11-29)
English rendering; the founder's wording is in the appendix.

| ID | Founder Decision |
|---|---|
| Y-1 | ABSENT may move a row to FAILED_RETRYABLE only with sufficiently reliable evidence that the carrier has not accepted the request. The right carrier, account and submitted order code must be verified; the result must be clear, unambiguous and without risk of confusing or reusing the code. Otherwise the row moves to MANUAL_RECONCILIATION and is never resent automatically |
| Y-2 | The first failed lookup keeps UNKNOWN and lookups continue on a retry schedule. A row in UNKNOWN is never resent. Past an operational threshold with the result still unverified, it moves to MANUAL_RECONCILIATION. The number of attempts, the intervals and the schedule are not decided: they are proposed and tested separately before implementation. A row never becomes FAILED_FINAL only because attempts ran out |
| Y-3 | A reason is required for every role change, not only for dedicated roles. The audit records the affected member, the actor, the roles before and after, the action, the reason and the time |
| Y-4 | Two dedicated roles, granted automatically to nobody in existing or new tenants. Only `shop_owner` grants them to or revokes them from others; no self-grant. The recipient is a member of the same tenant meeting the business conditions of the permission. A member may revoke their own role with a valid session, audited. Operators neither receive nor use them, and the permissions are not put in `delegable_scopes`. Separation of duties must be defined before the business operation is allowed. This adds to X-1 only: no new rule for other roles, and its self-revocation is an additionally decided scope that does not change O-33/O-35 |

### Decisions on Z-1 … Z-6 (Founder Decisions, 2026-11-29)
English rendering; the founder's wording is in the appendix.

| ID | Founder Decision |
|---|---|
| Z-1 | Y-1 and Y-2 apply equally to the lookups made before FAILED_FINAL under R-12. A lookup error keeps UNKNOWN and lookups continue on the retry schedule. ABSENT is established only when E-1 to E-5 are all met. A result that cannot be verified moves to MANUAL_RECONCILIATION. FAILED_FINAL is never used to get around the anti-duplicate rule, and a number of attempts is never evidence of ABSENT |
| Z-2 | Every role change made by the system has an audit reason as a fixed code and a distinct system principal as actor. No user id is faked and no user who did not act is named. The tenant opening, seed or migration behind it is traceable |
| Z-3 | Manual-confirmation role: the recipient is a same-tenant member holding `orders.manage`; no extra separation of duties between the creator or editor of the order and the manual confirmer. Change-approval role: the approver differs from the requester, and only `shop_owner` or `shop_manager` are eligible to receive it. Neither role is granted automatically to `shop_owner` or `shop_manager`. The absence of extra separation for manual confirmation changes nothing in the separation of duties of export approval or carrier submission |
| Z-4 | A member may revoke the two new roles from themselves even without TOTP, in the scope of O-38: only their own role; no grant, no revocation of others, no other privileged operation; audited; the synchronisation lock is respected |
| Z-5 | Accepted limit: a shop with one person cannot approve its own change request. No exception and no self-grant or self-approval in Phase 11. A special support process needs its own ADR and a new decision |
| Z-6 | A retry of the same shipping request keeps the order code and the request identifier. Code reuse means using a code that belongs to another row or order. Before a retry, every earlier send that the carrier may have accepted has ABSENT evidence meeting E-1 to E-5; if any earlier send is unverified or UNKNOWN, there is no retry |

### Decisions on W-1 … W-4 (Founder Decisions, 2026-11-29)
English rendering; the founder's wording is in the appendix.

| ID | Founder Decision |
|---|---|
| W-1 | **A.** A 5xx moves the row to UNKNOWN and a lookup is made before any retry. An immediate retry is allowed only when the adapter proves the error happened before the request could reach the carrier, or the carrier rejected it explicitly and the meaning of that rejection has been verified. Each adapter declares the errors eligible for immediate retry and has matching tests. SHP-02 describes only the old behaviour and is changed at implementation. Not every retryable error proves the carrier did not accept the order |
| W-2 | **B.** Every determination of ABSENT, by the system or by a person, meets all of E-1 to E-5. TOTP, an independent resolver, a reason and an audit record are additional and replace none of them. There is no lower ABSENT standard for the reconciliation resolver. If portal evidence or a manual confirmation does not meet E-1 to E-5, the case stays MANUAL_RECONCILIATION and no retry is unlocked. The resolver's rights are not widened |
| W-3 | **A.** Accepted: a one-person shop cannot receive the manual-confirmation role when no other person is eligible to grant it. The owner does not grant it to themselves. No exception to OPEN-2 or to earlier separation-of-duties decisions is created. Orders can still be confirmed through the existing export batch approval |
| W-4 | **A.** The base condition and the effective permission are checked at every performance of the operation, not only at grant. Without them the operation is refused and audited. The role is not revoked because the base condition is temporarily lost. When the condition is restored, the operation is allowed on the current check, without a new grant while the role is still in force |

### Decisions on C-1, V-1, T-1, T-9, T-11 (Founder Decisions, 2026-11-29)
English rendering; the founder's wording is in the appendix. For T-9, read the adapter-verification sentence with C-1.

| ID | Founder Decision |
|---|---|
| C-1 | OPEN-6 stays. In Phase 11 a cancellation is done by hand on the carrier portal. "The carrier confirms success" is stored evidence with three outcomes: succeeded, refused or failed, UNKNOWN. The condition to verify an adapter's capability applies only to a future automated cancel |
| V-1 | **A.** A File B row with insufficient evidence stays MANUAL_SUBMITTING. A result file imported later is still processed. A missing result is not ABSENT and unlocks no retry. W-2 and E-1 to E-5 are unchanged. No status changes only because of waiting; any other transition rule is decided separately |
| T-1 | **A.** `orders.confirm` is not privileged and does not by itself require TOTP. `order_confirmer` carries no carrier-dispatch right. `order_change_approver` follows the separation of duties already decided. `orders.change_request.approve` stays privileged under OPEN-5. Neither role is granted automatically to any member or tenant |
| T-9 | **A.** The order becomes CANCELLED only after the cancel request is approved and the carrier confirms success. Succeeded, refused or failed, and UNKNOWN are distinguished; UNKNOWN is not success and is looked up or reconciled. No refund may leave the customer refunded while the carrier is still delivering; the exact order of cancellation and refund is described. If the carrier does not support or refuses cancellation, the request ends as failed and the order is not CANCELLED; returning goods is outside Phase 11. The shipment becomes CANCELLED only after confirmed success; the carrier result row stays SUCCEEDED. No adapter is assumed to support cancellation; each is verified before the operation is allowed |
| T-11 | **A.** A `CHANGE` request records the exception; the shipped order stays as it is and the added goods become a new order, linked for tracing to the original order, the livestream and the source review item. The new order is independent, passes its own approval and dispatch, and is never approved or sent automatically. The shipped order is not edited. The work needed in 11.F is assessed and recorded if the current flow cannot create a new order from a review item |

### Decisions on U-1 … U-5 (Founder Decisions, 2026-11-29)
English rendering; the founder's wording is in the appendix.

| ID | Founder Decision |
|---|---|
| U-1 | Cancellation order: (1) the cancel request is approved; (2) staff cancel on the carrier portal under OPEN-6; (3) only with evidence that the carrier confirms success does the shipment become CANCELLED; (4) then the refund is recorded and verified; (5) the order becomes CANCELLED after the refund is complete. While the cancel request is pending or UNKNOWN, LSC refuses to record a refund belonging to the cancellation. LSC cannot prevent a money transfer made outside the system |
| U-2 | The two roles are created in every tenant and assigned to no member automatically. They are granted only when a person eligible to grant does so under the recorded decisions |
| U-3 | If the carrier confirms a cancellation after the goods were picked up, cancellation counts as not possible in Phase 11: the shipment does not become CANCELLED; no refund through this cancellation flow; the order does not become CANCELLED; the result and evidence are recorded; handling returns is outside Phase 11 |
| U-4 | While the cancel request is pending or UNKNOWN, **every** refund of that order is refused, not only a refund marked as part of the cancellation (chosen option: "block every refund") |
| U-5 | A refund already recorded before the cancel request, still unverified, cannot be verified until the request is over (chosen option: "block its verification") |

*Current effect:* U-4 widens the U-1 wording "a refund belonging to the cancellation" to every refund of the order.

On 2026-11-29 the founder approved D1 (two counters) and the per-order unique constraint as architecture, then decided the review options (R-…) and the points O-02 … O-45 in ten rounds.

## 3. Design by business area
All design text below is a **proposal, unproven**. D1.x, D2.x and D3.x numbers are used by tests and by the Phase 11 plan.

### 3.1 Order versions and confirmation (D1)
| ID | Founder Decision |
|---|---|
| R-02 | The database is the last line of defence for `content_version`, on both `orders` and `order_items`. The trigger/application split is redesigned so that `content_version` never goes up twice for one change. Writes of an older application build after a rollback cannot change content without `content_version` moving. A trigger on `order_items` is analysed for the number of increments per transaction and for deadlocks. Nothing is implemented until correctness is proven |
| R-05 | **L1.** Every flow that locks several orders, approval included, locks them by ascending `order_id`, as consolidation does. Concurrency and deadlock tests are added |
| R-07 | **M1.** After the order locks and before the decision is accepted, each approved order is rebuilt and its `itemHash` compared with the frozen one. If the content or the money changed, the decision is refused with `STALE_VERSION` and the transaction rolls back |
| O-02 | A change of `order_items` must bump both `orders.version` and `content_version`, enforced by the database |
| O-04 | The order → item lock order is protected in the database, not only by tests. If a trigger is not safe, another database mechanism is proposed with its evidence |

#### Two counters
1. **Two counters on `orders`.**
   - `version`: unchanged meaning. It is the aggregate version: the ETag and `If-Match` token, and it is bumped by every change, **status changes included**. Confirmation by approval bumps it.
   - `content_version` (new): bumped only when content the export snapshot freezes changes:
     - ship address snapshot and its codes;
     - shipping fee;
     - order discount;
     - `notes`;
     - any line change (add, remove, quantity, line discount, ACTIVE/WAITLISTED allocation);
     - cancellation.
   - DRAFT → CONFIRMED and payments do not bump `content_version`.
2. **The snapshot freezes `content_version`.**
   - `SnapshotBuilder.buildOrder` sets `FrozenItem.orderVersion` from `content_version`. The JSON key `orderVersion` is kept, so `canonicalJson` and therefore `itemHash` and `content_hash` keep their shape.
   - `order_export_items.order_version` keeps its name; from this change on it is documented as the order's content version.
   - `stillFresh`, V-5 and `MarkStaleVersions` are unchanged in logic and compare content.
   - Detection is not weakened. Every content change still moves the frozen value, and an edit-and-revert (ABA) is still detected because the counter only grows. Money changes are still caught by `itemHash` and `finalCod`.
3. **Backfill for compatibility.**
   - The migration adds `content_version int NOT NULL` and sets it to `version` for every existing row.
   - Every existing frozen item then still matches its order: no live version goes STALE because of the migration.
   - Later bumps diverge only by status changes.
4. **The database bumps `content_version`** (R-02); see below.

#### Confirmation
5. **Confirmation inside `DecideApproval`, atomic.**
   - In the decision transaction, after the batch and version locks and after the decision and `approval_items` are written, the policy versions read by the decision are locked (Founder Decision R-09, mechanism O-06), then each APPROVED order is locked (`SELECT … FOR UPDATE`, by ascending `order_id`, Founder Decision R-05) and checked:
     - `content_version` must equal the frozen `order_version`;
     - the order rebuilt from live data under the lock (`buildOrder`) must have the frozen `itemHash`, so content and money are both unchanged (Founder Decision R-07);
     - the status must be DRAFT or CONFIRMED.
   - The order is then updated through `updateOrder` with its current aggregate `version`: `status = 'CONFIRMED'`, `version + 1`, `content_version` unchanged.
   - Already-CONFIRMED orders are left as they are. That makes the step idempotent; it is the manual-confirmation case, OPEN-2.
   - Any failed check refuses the whole decision as `STALE_VERSION`; the transaction rolls back, so there is no decision, no item outcome and no confirmation.
   - This is stronger than today: a concurrent edit that commits after V-5 can no longer slip under an approval. The conditional update waits on the row lock and then sees the new `content_version`.
   - The lock order is batch → version → orders. No existing path takes an order lock and then a batch or version lock (survey of `MarkStaleVersions`, `ApprovalLifecycle`, `SubmitApprovedItem`, payment and order use cases). Among orders the lock order is ascending `order_id`, as in consolidation (R-05). Concurrency tests must prove the absence of deadlock (CNF-10, CNF-14, CNF-17).
6. **Event.** The approval path emits `order.confirmed` with `{ orderId, version, decisionId, source: 'approval' }`. The recheck it triggers finds `content_hash` unchanged and leaves the version alone (`MarkStaleVersions` is idempotent). One audit record `order.confirmed` per order carries `decisionId`.
7. **Repeated calls.**
   - The same Idempotency-Key replays the first answer (V-9).
   - A new key is refused with `VERSION_NOT_CURRENT`, because the request is DECIDED.
   - No second confirmation happens.
8. **Manual confirmation (OPEN-2).**
   - `ConfirmOrder` stays and bumps only `version`, so it no longer makes a pending version STALE.
   - It moves to `orders.confirm` (not privileged), held only through the role `order_confirmer`, assigned to nobody (X-1, Y-4, T-1).
   - CONFIRMED gives no carrier right. DB-4 and layer 1 still require an APPROVED item of the current version.
9. **No automatic return to DRAFT (OPEN-3).**
   - Invalidation, a later REJECTED outcome or a new version never change a CONFIRMED order's status.
   - Nothing turns it back into DRAFT: there is no process and no request kind for that in Phase 11 (X-5).
   - Before submission it can only be edited, with a new snapshot, invalidation and re-approval (APR-09), or cancelled (X-5).
10. **No new order status.** Shipping states stay in `shipments`; CONFIRMED plus the carrier lock express the rule.

#### Write paths of orders and lines (R-01)
Confirmed by code inspection on 2026-11-29, not by tests. CV-07 keeps this table.

| Path | Writes | Order lock first | `version` today | `content_version` (proposed) |
|---|---|---|---|---|
| `UpdateOrder` (`use-cases.ts:143`) | address, fee, discount, `notes` | yes, `lockForChange` | +1 | +1 |
| `AddOrderItem` (`use-cases.ts:167–168`) | new line, stock | yes | +1 (`bumpVersion`) | +1 |
| `UpdateOrderItem` (`use-cases.ts:196–197`) | quantity, line discount, allocation | yes | +1 | +1 |
| `RemoveOrderItem` (`use-cases.ts:226–227`) | line REMOVED | yes | +1 | +1 |
| `ConfirmOrder` (`use-cases.ts:251`) | status CONFIRMED | yes | +1 | 0 |
| `CancelOrder` (`use-cases.ts:279`) | status CANCELLED, stock released | yes | +1 | +1 |
| `CreateOrder` (`use-cases.ts:88`) | insert | — | starts at 1 | starts at 1 |
| `CommentProcessor.orderLine` (`comment-processor.ts:92–93`) | new line | yes, `ensureLiveDraft` | +1 | +1 |
| consolidation `reallocate` (`consolidation.ts:100–123`) | allocation | yes, sorted by id | +1 per order | +1 per order |
| new: confirmation in `DecideApproval` (D1.5) | status CONFIRMED | yes | +1 | 0 |
| new: applying a change request (D2.6) | locked fields | yes | +1 | +1 |
| **DSR erasure** (`pg-privacy.repository.ts:162`) | `ship_address_enc`, `ship_phone_hmac` | **no** | **not bumped** | see §3.8 |
| payments, reconciliation, address validation, summaries | other tables only | — | 0 | 0 |

No other `UPDATE orders`, `UPDATE order_items` or `INSERT INTO order_items` exists in `apps/` or `packages/` (search of the whole repository), and no trigger on `orders` or `order_items` exists today (migrations 0001–0038). Address validation writes only `address_validation_logs`.

#### `content_version` owned by the database (R-02)
1. **Columns.**
   - `orders.content_version int NOT NULL` (backfilled from `version`).
   - `orders.content_tx xid8`: the transaction that last bumped it; NULL after the backfill.
2. **The application never writes either column.**
   - `lsc_app` loses `UPDATE` on both: the table-wide `GRANT UPDATE ON orders` (`0014_orders.sql:101`) becomes a column list without them.
   - The `orders` trigger also overwrites any value a statement supplies. So no build, old or new, can set them.
3. **Trigger on `orders`** (`BEFORE UPDATE`, row level):
   - `changed` is true when one of the T-6 content columns differs, or when the `order_items` trigger marked this order in this transaction (point 4).
   - If `changed` and `OLD.content_tx` is not the current transaction: `content_version = OLD + 1` and `content_tx = pg_current_xact_id()`.
   - In every other case both columns keep their old values.
   - When a content column of `orders` changes, it also refuses the statement unless `NEW.version > OLD.version`. Today's `updateOrder` always bumps `version`, so the old build passes this check. The erasure statement must bump `version` (R-03).
4. **Trigger on `order_items`** (`AFTER INSERT OR UPDATE`, row level; `lsc_app` has no `DELETE`, `0014_orders.sql:101`):
   - **When it fires:** only when a content column changes: `variant_id`, `sku`, `product_name`, `quantity`, `unit_price`, `line_discount`, `status`. It refuses a change of `order_id`.
   - **What it does:** it marks the order (a transaction-local setting) and runs `UPDATE orders SET updated_at = updated_at WHERE tenant_id = … AND id = … AND content_tx IS DISTINCT FROM pg_current_xact_id()`.
   - **Effect:** the first line change of the transaction bumps the order once; later ones find `content_tx` already current and update nothing.
5. **No double count.**
   - Only the `orders` trigger computes the increment, and `content_tx` limits it to one per order per transaction, whatever mix of order and line changes the transaction makes.
   - `bumpVersion` keeps bumping `version` only.
   - Expected result: `content_version` grows by exactly 1 for every transaction that changed content (CV-11).
6. **Old build after an application rollback.** Its writes go through the same triggers, so content cannot change without `content_version` moving. Its snapshots freeze `version`, which differs from `content_version`, so they fail closed (R-06; CV-12).
7. **Locks and deadlocks.**
   - The `order_items` trigger needs the order row in `FOR NO KEY UPDATE` mode. Every item writer of today already holds `FOR UPDATE` on the order (R-04), so it takes no new lock.
   - The foreign-key `KEY SHARE` taken by an item insert does not conflict with `NO KEY UPDATE`. That is different from the `KEY SHARE` then `FOR UPDATE` pattern that deadlocked in LOAD-01.
   - A writer that did not lock the order first would take the order lock after its item row lock. That is safe for one order, but not across several (O-04).
8. **Why one counter per transaction is enough.**
   - The snapshot compares the counter and `itemHash`. Several changes in one transaction cannot be told apart by a reader anyway, because nobody sees the intermediate state.
   - What must be ruled out is a snapshot frozen inside the same transaction as a later content change (O-03).

#### Version bump for line changes, enforced at commit (O-02)
- **What the `orders` trigger records.** Besides `content_tx` (R-02), the trigger sets `version_tx = pg_current_xact_id()` whenever `NEW.version > OLD.version`. `version_tx` is a new column the application cannot write.
- **The check.** A deferred constraint trigger (`CREATE CONSTRAINT TRIGGER … AFTER UPDATE ON orders DEFERRABLE INITIALLY DEFERRED`) fires for rows whose `content_tx` is the current transaction. At commit it re-reads the row and raises unless `version_tx = content_tx`.
- **Result:** every transaction that changed order content, lines included, must also have bumped `version`, or it cannot commit.
- **Why not bump `version` in the `order_items` trigger.** `bumpVersion` updates `… WHERE version = <the version read at lock time>` (`order-service.ts:126–127`, `pg-order.repository.ts` `updateOrder`). If the trigger had already bumped `version`, that update would match no row and every line change would end in a version conflict, for the old build as well. The deferred check accepts today's flow unchanged: the line write, then `bumpVersion`, then commit.
- **Remaining risk.** A session that runs `SET CONSTRAINTS ALL IMMEDIATE` makes the check run early and fail. That fails closed.
- Tests CV-17, CV-18.

#### Lock order order → item (O-04)
- **Mechanism.** A `BEFORE INSERT OR UPDATE` row trigger on `order_items` runs `SELECT 1 FROM orders WHERE tenant_id = NEW.tenant_id AND id = NEW.order_id FOR UPDATE NOWAIT`.
- **Three cases:**
  1. The transaction already holds the order lock (every path of today, R-04). PostgreSQL grants a lock the transaction already holds without waiting, so nothing changes.
  2. Nobody holds it. The writer acquires it, so the order is locked before the item row is written and before the R-02 trigger updates the order.
  3. Another transaction holds it. `NOWAIT` raises `55P03 lock_not_available` instead of waiting, and the write is refused. It is retryable and fails closed.
- **Why this cannot deadlock.** A deadlock needs a cycle of transactions that each *wait*. With `NOWAIT` the order lock is never waited for from inside an item write. So no such wait can be part of a cycle: an item writer that holds item rows can never block on an order. That is the PostgreSQL rule for `NOWAIT`: "the statement reports an error, rather than waiting, if a selected row cannot be locked immediately".
- **Why not a trigger that waits.** `FOR UPDATE` without `NOWAIT` would wait while holding the item row, which is exactly the inverted order. The R-02 `order_items` trigger alone (`UPDATE orders`) would also wait in case 3. With this trigger placed before it, the R-02 trigger always finds the lock already held.
- **Cost.** In case 3 the writer gets an error instead of waiting. A path that forgot `lockForChange` fails visibly under concurrency instead of deadlocking. Every correct path is unaffected.
- **Not covered.** Writers of `product_variants` and `stock_reservations`. The order → variant order stays an application rule, checked by CNF-21.
- **OPEN until proven** by CV-19, CNF-21 and CNF-22.

#### Lock order between orders (R-05)
- Rule: a transaction that locks several orders locks them by ascending `order_id`, after the livestream, batch and version locks it needs, in that order.
- Flows that lock several orders:
  - `reallocate` (`consolidation.ts:99–100`, already sorted);
  - the confirmation in `DecideApproval` (D1.5);
  - the statement import (R-08).
- Comment processing (X-2): before it writes any order or stock, it locks the existing orders it is going to write, by ascending `order_id`, still under the livestream lock. Orders it creates in the same transaction are not visible to others and need no ordering. Consolidation processes pending comments and then reallocates across orders, so it locks all existing orders of the livestream at its start. Proof: CNF-24 (O-12).
- Today's lock order is livestream → comments → order → variant → items and reservations; every path that writes lines locks the order first (code inspection, R-04).

#### Migration and compatibility (R-06)
- Order of the steps: add the column, backfill, `SET NOT NULL` and `CHECK (content_version >= 1)`, then create the triggers. Each migration file runs in one transaction and is forward-only.
- A previous API build on the new schema keeps working and fails closed (CV-09).

#### Recheck under the lock (R-07)
- `DecideApproval` locks the approved orders (R-05) and the policy rows (R-09).
- It then rebuilds each approved order with `SnapshotBuilder.buildOrder`. It requires `itemHash` equal to the frozen one and `content_version` equal to the frozen `order_version`.
- Any difference refuses the whole decision as `STALE_VERSION`; nothing is written. Orders the decision rejects are not locked. A change to them is caught by the existing recheck.

### 3.2 Payments, COD and policies
| ID | Founder Decision |
|---|---|
| R-08 | **I1.** The statement import locks the orders concerned, by ascending `order_id`, before it records or verifies any payment. No statement-import path may skip the order lock |
| R-09 | **PL1.** The policy records are locked during the decision. The orders whose COD a policy change affects are identified and checked. A policy change can never alter the COD of an order already submitted to the carrier without an exception being created |
| R-10 | **S1.** The submission holds the order `FOR SHARE` until the REQUESTING row is written. Every payment write path is verified to take a compatible lock. A payment that arrives after REQUESTING is handled explicitly |

**Founder criteria for O-06 and O-07 (both still OPEN):**
- **O-06.**
  - `PolicyReader` must never fall back to the defaults silently when the active policy cannot be determined because of a concurrent update.
  - The defaults stay allowed only when the key has never had an approved version.
  - A transient "no active row" must end in a retry or an error, never in the defaults.
  - Design pending; tests CNF-19 and CNF-23.
- **O-07.**
  - `CheckPostSubmissionChange` must consider every live carrier row of the order: REQUESTING, SUCCEEDED, FAILED_RETRYABLE, UNKNOWN_NEEDS_RECONCILIATION, MANUAL_RECONCILIATION and MANUAL_SUBMITTING. It must not depend on a shipment having been created.
  - It compares the live COD with `cod_sent`, and with `cod_accepted` once known.
  - Design pending; tests CNF-20 and ONE-25.

#### Recorder cannot reject (D3)
1. **`RejectPayment`.**
   - It refuses the user who recorded the transaction with `403 SEPARATION_OF_DUTIES`, right after the status check, as `VerifyPayment` does.
   - A user without `payments.verify` still gets `403 FORBIDDEN`.
2. **`RejectReconciliationItem` (OPEN-9).** When the proposal's payment was recorded by the import (`created_transaction`), its `recorded_by` is the importing user (`reconciliation.ts:174`). That user cannot reject it: `403 SEPARATION_OF_DUTIES`. The recorder is always identifiable in the current code, so the rule always applies (T-4).
3. **Refunds and reversals** are their own PENDING transactions with their own recorder. Rejecting or verifying one is covered by the same rules. The auto-verify policy already excludes the recorder (`reconciliation.ts:114`).
4. **Database backstop.** `payment_transactions_guard` refuses a move to `REJECTED` when `app_current_user()` equals `recorded_by`. System actors (no user) are not affected.
5. **Unchanged:** verification is unchanged, payment history is not modified, and the rule applies to new rejections only.

#### Statement import locks orders (R-08)
- The import first reads every line and resolves the referenced orders without writing.
- It then locks all of them by ascending `order_id`, and only then inserts, matches and auto-verifies payments.
- Writes to `payment_transactions` happen only in `RecordPayment`, `VerifyPayment`, `RejectPayment`, `RecordRefund`, `ImportStatement`, `ConfirmReconciliationItem` and `RejectReconciliationItem`. All except `ImportStatement` already lock the order first (R-07). A test enumerates these write paths (CNF-17).

#### Policy lock and affected orders (R-09)
- `DecideApproval` and the submission transaction lock the policy versions they read. Activation then waits for them, and they wait for an activation in progress.
- The mechanism is open (O-06): a lock on `WHERE status = 'ACTIVE'` is not enough.
- The orders a COD-changing activation affects are identified (open orders and carrier-locked orders). For every carrier-locked order whose live COD now differs from the COD sent, an exception is opened. Today's check covers only orders with a shipment (O-07).

#### Payment against submission (R-10)
- **Lock order of the submission transaction:**
  1. the carrier result row (`forExportItem … FOR UPDATE`, `submit-approved-item.ts:60`);
  2. the order `FOR SHARE`;
  3. `stillFresh`;
  4. the REQUESTING insert, then commit.
- **Payment writers:** all of them take `FOR UPDATE` on the order (after R-08). `FOR UPDATE` conflicts with `FOR SHARE`, so they wait until the REQUESTING row is committed. Order edits wait too.
- **A payment after REQUESTING:**
  - The row ends SUCCEEDED: an exception (O-07).
  - The row ends FAILED_RETRYABLE: the retry runs `stillFresh` again (`submit-approved-item.ts:75` comes before `restart` at `:81`), so it is refused `STALE_ITEM` and never resent. With W-1, a row is FAILED_RETRYABLE only when no earlier send may have been accepted; a refusal here leaves it live and locked, and how it is then closed is O-08.
  - The row is UNKNOWN: it is only looked up (SHP-01). A row found with a COD different from the live one gets the exception.

### 3.3 Carrier submission, lock and anti-duplicate (D2)
| ID | Founder Decision |
|---|---|
| R-12 | **F1 with F2.** If any attempt on a row had an uncertain outcome, the carrier is looked up before the row may become FAILED_FINAL. If the absence cannot be verified, the row becomes MANUAL_RECONCILIATION. `attempts = 1` is not proof of a certain failure |
| O-11 | An order can never be in both an API and a FILE_B submission while either is live. This is protected in the database by the same per-order mechanism that prevents a second submission |

#### Live submission, lock and index
1. **Live submission and lock.**
   - A `carrier_batch_results` row is *live* unless its status is `FAILED_FINAL`. That covers REQUESTING, SUCCEEDED, FAILED_RETRYABLE, UNKNOWN_NEEDS_RECONCILIATION and MANUAL_RECONCILIATION, and MANUAL_SUBMITTING (added by the O-11 design), for both `source` values.
   - An order with a live row is *carrier-locked*.
   - Per OPEN-11, only a certain failure with no waybill (`FAILED_FINAL`, `waybill IS NULL`) releases the lock. FAILED_RETRYABLE stays locked: the row is retried on the same client code and may still end in a waybill.
2. **One live submission per order, in the database.**
   - Partial unique index: `UNIQUE (tenant_id, order_id) WHERE status <> 'FAILED_FINAL'` on `carrier_batch_results`.
   - Because `order_id` is stored directly and could disagree with the export item, the migration also adds `UNIQUE (tenant_id, id, order_id)` on `order_export_items` and a composite foreign key `(tenant_id, export_item_id, order_id) → order_export_items (tenant_id, id, order_id)` on `carrier_batch_results`. The index is only as trustworthy as that relation.
   - Effect on UNKNOWN: a second row for the order cannot be inserted while the first is unknown, and the unknown row itself is only ever looked up (SHP-01).
   - History check: the three existing rows satisfy both constraints.
3. **Snapshot.**
   - A carrier-locked order gets a new critical exception `ALREADY_SUBMITTED` (`exports/domain/snapshot.ts`, `CRITICAL_EXCEPTIONS`).
   - Such an order is listed in File A but is not approvable and not in File B.
   - `SubmitApprovedItem` maps a unique-violation on the new index to the refusal `ORDER_ALREADY_SUBMITTED` (no 500, no carrier call).
4. **Application lock.**
   - One domain check, called from:
     - every `OrderService.lockForChange` path: `UpdateOrder`, `AddOrderItem`, `UpdateOrderItem`, `RemoveOrderItem`, `ConfirmOrder`, `CancelOrder`;
     - `CommentProcessor.orderLine`;
     - consolidation `reallocate` (locked orders are skipped);
     - `ResolveReviewItem`.
   - The refusal is `409 ORDER_LOCKED_AFTER_SUBMISSION`.
   - Per OPEN-4 the locked content is exactly the `content_version` content of D1.1, `notes` included.
5. **Payments are not locked** (one exception while a cancellation is pending, U-1, below). Money may arrive or be refunded after shipping. `CheckPostSubmissionChange` is reused as it is, and is also run after `policy.activated` for carrier-locked orders.

#### Change requests and review items
6. **Change requests.**
   - **Table.** A new tenant table `order_change_requests`:
     - kinds `CHANGE` and `CANCEL_AFTER_SUBMISSION` (OPEN-7);
     - `requested_by`, `reason`;
     - `before`: the locked fields, the frozen export item id, its `item_hash` and the carrier result's `cod_sent` and waybill;
     - `proposed`;
     - `status`: REQUESTED → APPROVED | REJECTED → APPLIED | FAILED;
     - `decided_by`, `decided_at`, `decision_note`, `applied_at`;
     - `carrier_portal_outcome` and `carrier_portal_recorded_by/at` (OPEN-6).
     - It follows every tenant rule: `tenant_id`, `UNIQUE (tenant_id, id)`, composite FKs, RLS, grants, test classification. It has `CHECK (decided_by <> requested_by)` and at most one open request per order.
   - **Who.** Requesting needs `orders.manage`. Deciding needs the new privileged `orders.change_request.approve` (OPEN-5): TOTP is required by the existing privileged-permission rule (`authenticate-request.ts:50`), and requester ≠ approver.
   - **Applying.**
     - Applying happens in the approver's transaction, through the order service with an explicit, audited lock exemption.
     - It bumps `version` and `content_version`.
     - It never rewrites `order_export_items`, `approval_items`, `carrier_batch_results` or `shipments`, so the comparison with what the carrier holds stays possible.
     - `CheckPostSubmissionChange` opens `POST_SUBMISSION_FINANCIAL_CHANGE` when the COD moved.
     - The carrier is not called (OPEN-6). Staff update the carrier portal and record the outcome on the request.
     - A cancellation follows its own sequence below (T-9).
   - **Unknown outcome.** A request is refused with `409 CARRIER_OUTCOME_UNKNOWN` while the order's live row is REQUESTING or UNKNOWN_NEEDS_RECONCILIATION.
   - **No second waybill.** Neither a request nor a retry creates a carrier order: the index of D2.2 and the lookup rule of SHP-01 both hold.
7. **Review items (OPEN-10).**
   - **Before submission:** resolving a review item that changes an order bumps `content_version` through `orderLine`. The `order.changed` recheck then produces a new snapshot and invalidates the previous decision (existing APR-09 path).
   - The chosen variant must be one of the parser's `candidateVariantIds` (or, when none, in the livestream lineup).
   - The route gets `@Idempotent()`.
   - **After submission:** adding to the shipped order is refused with `409 REVIEW_AFTER_SUBMISSION`; the item goes through the exception path below (T-11).

#### Cancellation after submission (T-9, C-1)
Staff cancel on the carrier portal (OPEN-6). LSC calls no adapter; `CarrierAdapter` has no cancel method today and the simulator declares `cancel: false`.

| Step | What happens |
|---|---|
| 1 | `CANCEL_AFTER_SUBMISSION` is requested and approved (requester ≠ approver) |
| 2 | Staff cancel on the portal and record the outcome with evidence |
| 3a | **Succeeded, before pickup:** only with evidence of the carrier's confirmation does the shipment become CANCELLED; the carrier result row stays SUCCEEDED; the order stays carrier-locked |
| 3b | **Refused, failed or not supported:** the request ends as failed; nothing else changes |
| 3c | **UNKNOWN:** not success; followed up until it becomes 3a, 3b or 3d |
| 3d | **Confirmed only after pickup (U-3):** cancellation counts as not possible; the request ends as failed; result and evidence stored; shipment and order unchanged; no refund through this flow |
| 4 | After 3a, money held: the refund is recorded and verified |
| 5 | After the refund is complete (or at once when no money is held), the order becomes CANCELLED and reserved stock is released |

- **Refunds while pending or UNKNOWN (U-1):** LSC refuses to record any refund of the order, whatever its reason (U-4), from the moment the cancel request exists until it fails or the shipment is CANCELLED. This is an exception to D2.5 ("payments are not locked"). LSC records money; it cannot stop a transfer made outside it. A refund recorded before the request and not yet verified cannot be verified in the same window (U-5); rejecting it stays possible. The window ends when the shipment is CANCELLED or the request fails, not later: U-1 needs refunds to be verified before the order becomes CANCELLED.
- Step 5 comes after step 4 because cancellation is refused while an order holds money (FR-ORD-4).
- **Returns** are outside Phase 11.
- An automated cancel may be added later only for an adapter whose capability has been verified (C-1).
- **Shipment states:** the database allows CANCELLED only from CREATED or PICKUP_PENDING (`0029_shipments.sql`, `shipment_transition_allowed`), which matches U-3. Design point: LSC's tracking can lag the carrier, so the evidence must be checked for a pickup, and a later pickup event on a CANCELLED shipment must raise an exception rather than be dropped.

#### Review item after submission (T-11)
- A `CHANGE` request records the exception (requester, approver, reason, before, after, times, result). It does not modify the shipped order.
- The added goods form a new, independent order, linked to the original order, the livestream and the source review item. It needs its own approval and dispatch; nothing is approved or sent automatically.
- **Work needed in 11.F (the current flow cannot do this):** `ResolveReviewItem` offers only `CREATE_ITEM` and `DISMISS`; `CREATE_ITEM` goes through `CommentProcessor.orderLine`, which adds to the one order of (customer, livestream), here the shipped one (`live/application/use-cases.ts:323–360`). Needed: creation of a second order for the same customer and livestream with its own source reference; stored links to the original order and the review item; a defined target for later comments of that customer, which today also reach the locked order; stock reservation and idempotency for the new path; the lock order of X-2.

#### UNKNOWN rows (X-6, Y-1, Y-2)
- A row in UNKNOWN_NEEDS_RECONCILIATION only queries the carrier by client code. It is never resent.
- **FOUND:** SUCCEEDED, as today.
- **ABSENT with sufficient evidence:** FAILED_RETRYABLE (Y-1). **ABSENT without it:** MANUAL_RECONCILIATION.
- **Lookup failed or unavailable:** the first failure keeps UNKNOWN and lookups continue on a retry schedule; past the operational threshold, MANUAL_RECONCILIATION (Y-2). Never FAILED_FINAL because attempts ran out.
- **Lookup not supported by the adapter:** MANUAL_RECONCILIATION, as today.
- `ResolveCarrierOutcome` does not act on UNKNOWN.

**Evidence criteria for ABSENT (Y-1; made binding by Z-1; all must hold):**

| # | Criterion |
|---|---|
| E-1 | The lookup went to the same carrier and the same shipping account as the submission |
| E-2 | It asked for exactly the client order code that was sent |
| E-3 | The answer is an explicit, well-formed "no such order" |
| E-4 | The adapter declares, and it has been verified for that carrier, that this answer proves the request was not accepted, allowing for delayed visibility (O-09) |
| E-5 | The client code belongs to this export item only and cannot have been used for another order |

**Not sufficient, so MANUAL_RECONCILIATION:** a timeout, error, permission failure, empty, partial or malformed answer; an answer from another account; an adapter without the verified declaration of E-4; an answer inside the carrier's visibility delay; any doubt about the code. No real carrier has a verified declaration today, and whether the simulator may carry one is part of the design.

**Retry parameters (not decided).** Attempt count, interval, schedule and operational threshold need their own design and tests before implementation. Today a dispatch item is retried by the outbox with backoff up to `MAX_TRIES = 5` (`dispatch.ts:15, 125–126`) and then recorded as not submitted while the row stays UNKNOWN; a later "retry failed" dispatch looks it up again. That number is existing code, **not** a founder decision.

**Same rules before FAILED_FINAL (Z-1).** The R-12 lookup of a row with an uncertain attempt follows them: a lookup error keeps UNKNOWN and retries; an ABSENT meeting E-1 … E-5 gives FAILED_FINAL with `absence_verified_at`; a result that cannot be verified gives MANUAL_RECONCILIATION. The row remembers that a final refusal is pending, so that a later ABSENT ends it instead of sending again (design choice). FAILED_FINAL never frees the order on attempt count, and a count is never evidence of ABSENT.

**Retry gate (Z-6).**
- A retry reuses the same result row, client order code and request identifier. "Reuse" of a code means a code that belongs to another row or order (E-5).
- Before a retry, every earlier send that the carrier may have accepted has ABSENT evidence meeting E-1 … E-5. One unverified or UNKNOWN earlier send blocks the retry.
- A send is "possibly accepted" unless it is shown otherwise. A 5xx is possibly accepted.
- **Consequence:** no real carrier has a verified E-4 declaration, so after a possibly accepted send there is no retry; the row goes to MANUAL_RECONCILIATION.

**Failures and immediate retry (W-1).**
- A 5xx moves the row to UNKNOWN, marks `uncertain_at`, and is looked up before any retry.
- An immediate retry is allowed only for an error that the adapter proves happened before the request could reach the carrier, or an explicit carrier rejection whose meaning has been verified.
- Each adapter declares that list and has a test per entry. A `retryable` flag alone proves nothing.
- An immediate retry still passes the retry gate: no earlier send may be unverified or UNKNOWN.

**ABSENT decided by a person (W-2).** The same E-1 … E-5 apply. TOTP, an independent resolver, a reason and an audit record come on top. Insufficient evidence changes nothing: the case stays in manual reconciliation and no retry is unlocked.

**Consequences of W-2, accepted by the decision:**
- A File B placeholder row has no shipping account (`0030:8`) and no adapter, so E-1 and E-4 cannot be met: it can be completed as SUCCEEDED, but **never** recorded ABSENT. Its order stays locked, also when the file was never uploaded.
- For a carrier without a verified E-4 declaration, a row with an uncertain send ends only if the carrier order is found. This includes every real carrier today.
- The exit that R-13 MR2 gives is, in those cases, only the FOUND outcome.

**Today's behaviour differs.** The code and tests SHP-01 and SHP-02 resend after any ABSENT answer, resend a retryable 5xx without a lookup, and have no threshold. Both describe the old behaviour; neither is evidence that this design exists. SHP-02 is changed when Phase 11 is implemented. `INTEGRATION_SPECIFICATION` is updated in the same change.

#### FAILED_FINAL (R-12)
- **Marker.** A row records `uncertain_at` the first time any attempt has an uncertain outcome: 5xx, timeout, garbled answer, `DUPLICATE_CLIENT_ORDER_CODE`, or a lease that expired while REQUESTING. It is never cleared.
- **Before FAILED_FINAL on a marked row:** a lookup by client code. FOUND → SUCCEEDED. ABSENT meeting E-1 … E-5 → FAILED_FINAL with `absence_verified_at` and the lookup evidence. Lookup error → keep UNKNOWN and retry; beyond the threshold, or lookup not supported, or evidence insufficient → MANUAL_RECONCILIATION (Z-1).
- **Database backstop:** `CHECK (status <> 'FAILED_FINAL' OR uncertain_at IS NULL OR absence_verified_at IS NOT NULL)`.
- The lookup follows the Y-1, Y-2 and Z-1 rules above; "lookup unavailable" does not mean MANUAL_RECONCILIATION at once (Z-1 refines this).
- **What `attempts` means:** it counts attempts and proves nothing. An unmarked row reaches FAILED_FINAL only through the outcomes that are certain by the adapter contract (T-8, O-09).

#### One live submission across API and File B (O-11)
- **The placeholder row.** Starting a manual File B submission writes one `carrier_batch_results` row per approved item of the version, in the same transaction as the channel change:
  - source `MANUAL_IMPORT`;
  - a new status `MANUAL_SUBMITTING`;
  - no waybill;
  - `created_by` set to the user who started it;
  - `uncertain_at` set at creation (R-12): LSC does not know whether the portal received it, so the row can become FAILED_FINAL only with `absence_verified_at`.
  The DB-4/DB-6 trigger checks each insert as it does today (`0027:47–88`).
- **The shared index.** The partial unique index `UNIQUE (tenant_id, order_id) WHERE status <> 'FAILED_FINAL'` (D2.2) counts these rows. So an order with a live File B row cannot get an API row, and the reverse, in any version. One mechanism covers both channels.
- **How the File B row ends.**
  - The result import completes the existing row (→ SUCCEEDED with waybill) instead of inserting a new one.
  - Rows the result file does not contain stay `MANUAL_SUBMITTING` and are resolved through `ResolveCarrierOutcome` (MR2), with evidence, to SUCCEEDED. FAILED_FINAL would need evidence meeting E-1 … E-5, which a File B row cannot meet (W-2). It stays MANUAL_SUBMITTING, is not moved by elapsed time, and a later result file can still complete it (V-1).
  - LSC never assumes that a portal upload did or did not happen.
- **Constraints to change.** `CHECK (source = 'API' OR status = 'SUCCEEDED')` (`0030:12`) becomes `source = 'API' OR status IN ('SUCCEEDED', 'MANUAL_SUBMITTING', 'FAILED_FINAL')`. The status list (`0027:16`) gains `MANUAL_SUBMITTING`. The waybill CHECK (`0027:38`) is unchanged.
- **Placeholder rows are also live carrier rows** for the lock (D2.1) and for CheckPostSubmissionChange (O-07).

#### Migration preflight (R-14)
- The migration starts with a `DO` block that runs the checks below across all tenants. The migration runs as the table owner, and the tables do not use `FORCE ROW LEVEL SECURITY`.
- When a blocking check finds rows, it raises an error naming the check and the count. The whole migration rolls back.
- The same queries ship as a read-only script, to run before deployment and on the restore-drill copy.

| Check | Query (outline) | `lsc_dev` 2026-11-29 |
|---|---|---|
| P1 Two live rows for one order (blocking) | `GROUP BY tenant_id, order_id HAVING count(*) > 1` over `status <> 'FAILED_FINAL'` | 0 |
| P2 `order_id` differs from the export item (blocking) | join `order_export_items` on `(tenant_id, export_item_id)`, `e.order_id <> r.order_id` | 0 |
| P3 FAILED_FINAL with a waybill (blocking) | `status = 'FAILED_FINAL' AND waybill IS NOT NULL`; redundant with the CHECK, kept as a guard | 0 |
| P4 Duplicates for `UNIQUE (tenant_id, id, order_id)` | none possible: `id` is the primary key | — |
| P5 FAILED_FINAL with `attempts > 1` (listed) | for a person to check under R-12 | 0 |
| P6 More than one shipment per order (listed) | `GROUP BY tenant_id, order_id HAVING count(*) > 1` on `shipments` | 0 |

- Order of the steps: preflight, then `UNIQUE (tenant_id, id, order_id)` on `order_export_items`, then the composite FK on `carrier_batch_results`, then the partial unique index.
- The migration is one transaction, so the index is built without `CONCURRENTLY` and blocks writes to `carrier_batch_results` while it runs. That is acceptable at the current size (3 rows). Measure it on the restore-drill copy (ONE-06).
- Test ONE-07.

#### Two workers on one order (R-15)
- **Setup:**
  - one order in two batches, each with a current, approved version (a MANUAL consolidation creates the second batch);
  - two approval items;
  - a simulated carrier that counts `createOrder` calls;
  - two database connections.
- **Run:** each worker runs `SubmitApprovedItem` up to the REQUESTING insert and waits at a barrier; both are released together.
- **Expected:**
  - the second insert waits on the first transaction;
  - when the first commits, the second gets a unique violation and is refused with `ORDER_ALREADY_SUBMITTED`, without a call;
  - there is exactly one row and one `createOrder` call, plus an audit record `shipping.submission_refused`;
  - repeated 50 times (ONE-08).
- **Variants:**
  - the first transaction rolls back: the second proceeds, still with exactly one call (ONE-09);
  - the refusal inside a dispatch does not stop the other items (ONE-10).

**Handling the unique violation (R-16).**
- A unique violation aborts the PostgreSQL transaction.
- The use case must catch it outside the plan transaction (or use a savepoint around the insert) and write the refusal audit in a fresh transaction. Otherwise the refusal is lost with the rollback.

### 3.4 Submission channel and manual File B start
This is the target design (R-13). It is switched on only as O-30 allows (§3.7).

| ID | Founder Decision |
|---|---|
| R-13 (File B / API) | **MP1, plus MP2 controls when a user records the start of a manual File B submission.** API and File B can never be mixed in one version. LSC never assumes that File B was uploaded |
| O-18 | A fresh TOTP verification at the moment of each action is required for "start manual File B submission" and for `ResolveCarrierOutcome`. `totp_enabled = true` or enrolment is not enough. It is checked on the server, bound to the user, the tenant and the action. No TOTP code or secret is logged. If step-up authentication does not exist, it is a prerequisite of both actions; a check in the user interface only is not acceptable |
| O-23 | A TOTP time step is used once only, across the whole system, shared by login and step-up. A code used to log in cannot be used for a privileged action in the same time step. Requirements: replay protection on the server; two concurrent requests with the same code handled safely; no TOTP code in logs or audit; only the minimum needed against replay is stored; concurrency tests and tests of one code used for two purposes |
| O-37 | Eligibility is re-checked at the moment a File B submission starts, not only at assignment. The actor must at the same time: hold `carrier_file_submitter`; still hold `order_staff` or `shop_manager`; have TOTP enrolled and pass the O-22 step-up; not hold `carrier_reconciliation_resolver` (O-34); and meet every separation-of-duties condition of that submission. A lost base role refuses the action and is audited. The dedicated role is not revoked automatically |
| O-41 | The user who starts a File B submission differs from the creator of the export version and from the approver of the batch; meets all of O-37 (dedicated role, base role `order_staff` or `shop_manager`, TOTP and step-up, the other separation-of-duties conditions); does not hold `carrier_reconciliation_resolver` (O-34). The backend checks at the moment of starting. With no eligible independent person, the start is refused; a shop with few staff gets no self-approval or self-submission exception |
| O-43 | For a version with `generated_by IS NULL`, the only separation of duties concerns its deciders: the File B starter need not differ from a creator; they must still differ from everyone who decided on the version (O-44) and meet O-37, O-40, O-41 and O-42. The person who ran consolidation or ended the livestream, and the worker, are not substitute creators. A version need not be regenerated to obtain a creator, and no creator is assigned to a system-generated version |
| O-44 | The File B starter differs from everyone who ever made an approval or rejection decision on that export version: approvers, rejecters, and those whose decision was later superseded, revoked or no longer effective — not only the effective decision. People who only viewed, opened a page or did something that produces no decision are not counted. Decision history is preserved, never deleted or overwritten so that the basis of the check is lost. The backend checks at the File B start |

**Founder Decision O-45.** The File B starter differs from everyone who ever made an approval or rejection decision on **any version of the same export batch** (`export_batch_id`), not only the submitted version:
1. current decisions, decisions on earlier versions, and decisions superseded, revoked or no longer effective all count;
2. people who only viewed, or did something that records no approval or rejection decision, do not count;
3. decision history is preserved, never deleted or overwritten;
4. a version with `generated_by IS NULL` still follows O-43;
5. with no eligible person the start is refused, with no exception for a shop with few staff;
6. the backend checks the whole decision history at the File B start.

*Current effect:* O-41's "approver of the batch" is widened by O-44 and O-45 to everyone who approved or rejected any version of the batch.

#### Channel
- Each export version gets a submission channel: NULL, `API` or `FILE_B`.
- The first API dispatch sets `API`.
- A user action "start manual File B submission" sets `FILE_B`. It is audited, records the user and the time, and needs a permission (O-10).
- **Downloading File B never sets the channel.** LSC does not infer an upload.
- Once set, the channel never changes. API dispatch of a FILE_B version, and a result import into an API version, are refused. A trigger on `carrier_batch_results` checks that `source` matches the version's channel.
- MP1 becomes a written procedure rule.

#### Checks at the start (O-37, O-41, O-43 … O-45)
- Order in the action transaction: step-up first (O-28); the tenant role lock in shared mode (O-21); the batch lock; dedicated role; base role; no resolver role; separation of duties.
- **Creator:** actor `users.id` ≠ the version's `generated_by`. When `generated_by` is NULL the comparison is skipped and nothing is substituted (O-43).
- **Deciders:** no row of `approval_decisions` with this `export_batch_id` has `approved_by` equal to the actor (O-45). `approved_by` holds the decider for approvals and rejections alike. `approval_decisions_guard` refuses a decision whose batch is not its version's batch.
- **Concurrency:** `DecideApproval` locks the batch row before the version; the start takes the same batch lock before reading the history.
- **No waiver** applies, the approval SoD waiver included.
- **Refusals:** `FILE_B_NOT_ELIGIBLE`, `ROLE_CONFLICT`, `STEP_UP_REQUIRED`, `SEPARATION_OF_DUTIES`, `NO_ELIGIBLE_SUBMITTER`; audited as `carrier.file_b_start_refused` in a separate transaction. A rolled-back action does not consume the TOTP step. No channel and no placeholder row is written.
- **Database backstop:** the write that sets `FILE_B` and the placeholder rows is refused for the generator or any decider of the batch.
- **History:** a trigger refusing `UPDATE` and `DELETE` on `approval_decisions`, `approval_items` and `approval_invalidations`; today only grants protect them.
- **Staffing:** the starter is never someone who decided on the batch, nor the version's creator when one exists; the later resolver must also differ from the starter (O-13).
- Lock order between these locks is part of the proof (O-28).
- The transition import has no start step, so none of this applies to it.

#### Step-up TOTP (O-18, O-22, O-23)
- **Prerequisite:** server-side step-up authentication (O-22). Both actions may be implemented only after it exists and its tests pass.
- **Mechanism (proposal):**
  - The action request carries a TOTP code in its body.
  - In the action's own transaction, the use case calls `TotpChecker.check(userId, code)`. That call verifies the code, consumes the time step and applies the rate limit.
  - A wrong code refuses the action with `401 STEP_UP_REQUIRED`. A consumed step refuses a replay.
  - A rolled-back action also rolls back the step consumption, so the same code can be retried.
- **Binding:**
  - User: the code is checked against the authenticated user's own secret.
  - Tenant and action: the check happens inside the tenant transaction of that one request and is never reusable. There is no step-up token, so a verification cannot be carried to another action or tenant.
  - The audit record of the action carries `stepUp: { method: 'totp', step: <time step number> }`, never the code.
- **Idempotency:** a replay with the same Idempotency-Key returns the first answer and performs nothing again, so it needs no new code (STP-05).
- **Not acceptable:** a check in the web client only. The BFF passes the code through; the API decides.

One use per time step:
- **Unchanged:** the replay rule of `consumeTotpStep`. Login, enrolment and step-up all go through `TotpChecker.check`, so a step consumed by one cannot be used by another.
- **Proposed additions:**
  - step-up runs first in the action transaction (O-28);
  - the audit of a privileged action records `stepUp: { method: 'totp' }` and the step number;
  - wrong-code responses never reveal whether the code was valid but already used. Both answer `401 STEP_UP_REQUIRED`.
- **Not stored:** the code, the secret, or any history beyond `totp_last_used_step`.

### 3.5 Resolving carrier outcomes
| ID | Founder Decision |
|---|---|
| R-13 (MANUAL_RECONCILIATION) | **MR2.** A dedicated use case with a special permission resolves it, with evidence, the resolver, a reason, the outcome and an audit record. A change request never unlocks an order by itself |
| O-13 | A new permission `carrier.reconciliation.resolve`, privileged (2FA required). The resolver must differ from the user who started the submission and from the user who created the reconciliation request |
| O-17 | Only `shop_owner` and `shop_manager` members are eligible to be assigned `carrier_reconciliation_resolver`. It is never assigned automatically. The O-13 separation of duties stays: the resolver differs from the result's creator, the dispatch requesters, the File B starter and the reconciliation requester. If no eligible person exists, the action is refused; there is no bypass |
| O-21 | The `carrier_reconciliation_resolver` role is kept when its holder loses `shop_owner`/`shop_manager`, and is never revoked automatically. Every `ResolveCarrierOutcome` call re-checks three things: the member still has the resolver role; the member still has `shop_owner` or `shop_manager`; the member meets every O-13 separation-of-duties condition. If any check fails, the action is refused and audited |
| O-25 | Separation of duties is never bypassed. With no independent eligible person, the row stays `MANUAL_RECONCILIATION`. It is not unlocked or resent automatically, and a submitter never resolves its own submission. This is recorded as a deliberate operational limit. A future ADR will design a controlled exception-support process: independent resolver, evidence, strong authentication, scope of delegation, audit. The current operator permissions are not used for it, and O-19 is not bypassed |

#### The use case (R-13 MR2, X-6)
- **The use case.** A dedicated use case `ResolveCarrierOutcome` with a new privileged permission (TOTP required) records:
  - the resolver;
  - the reason;
  - the evidence, stored as a file;
  - the outcome: FOUND, with waybill and COD accepted → SUCCEEDED and a shipment; or CONFIRMED_ABSENT → FAILED_FINAL with `absence_verified_at`, only with evidence meeting E-1 … E-5 (W-2).
- **Record and audit.** One `carrier_result_resolutions` row, with the full tenant-table rules, plus an audit record and an event.
- **Statuses (X-6).** It acts only on MANUAL_RECONCILIATION and MANUAL_SUBMITTING rows.
- **Database backstop.** A move out of MANUAL_RECONCILIATION is refused unless a resolution row exists for the result; so is a move out of MANUAL_SUBMITTING other than by the result import.
- **Change requests.** A change request never unlocks an order; only this use case or a certain failure does.

#### Separation of duties and requests (O-13)
- Privileged (TOTP).
- **The two-step flow.** A reconciliation request is a row in a new `carrier_reconciliation_requests` table, with `requested_by` and a reason. It is opened:
  - by a user, for any row in MANUAL_RECONCILIATION or MANUAL_SUBMITTING (X-6);
  - or by the system when a row enters MANUAL_RECONCILIATION (`requested_by` NULL).
  `ResolveCarrierOutcome` resolves an open request.
- **Who may resolve.** The resolver must differ from all of these:
  - the result's `created_by`;
  - every `requested_by` of a dispatch that contains the approval item;
  - the user who started the File B submission;
  - the request's `requested_by`.
- **Database backstop.** `CHECK (resolved_by <> requested_by)` on the request row. A trigger on the resolution row checks the submitters through `carrier_dispatch_items` → `carrier_dispatches.requested_by` and `carrier_batch_results.created_by`. It reads `app_current_user()`, as D3.4 does.
- A resolution never unlocks an order because of a change request (R-13). Roles: O-17, O-24, O-31.

#### Eligibility (O-17)
- **Eligibility:** `GrantMemberRole` for `carrier_reconciliation_resolver` refuses members who hold neither `shop_owner` nor `shop_manager`.
- **Database backstop:** a trigger on `tenant_member_roles` refuses the row when the member holds neither role.
- **At action time:** `ResolveCarrierOutcome` checks again that the resolver still holds `shop_owner` or `shop_manager`. A member who lost them keeps the role row but cannot act. The role is not revoked automatically (O-21).
- **Separation of duties:** as decided in O-13 (ONE-24).
- **No eligible resolver:** the action is refused with `NO_ELIGIBLE_RESOLVER`, or with `SEPARATION_OF_DUTIES` for the person trying. The carrier row stays live and the order stays locked; there is no bypass. A one-person shop can therefore never resolve its own case (O-25).

#### Re-checks at action time (O-21)
- **Order of the checks:**
  1. In the same request, before any change, `ResolveCarrierOutcome` checks:
     - the step-up code (O-23);
     - the resolver role;
     - `shop_owner` or `shop_manager`;
     - the O-13 separation of duties.
  2. Each check reads the member's roles in the action transaction, after taking the tenant's role lock in shared mode (`pg_advisory_xact_lock_shared` on the key that role changes lock exclusively, `pg-members.repository.ts:54–56`). So no role change can commit between the check and the action.
- **Refusal audit.** A refusal (`RESOLVER_ROLE_MISSING`, `RESOLVER_NOT_ELIGIBLE`, `SEPARATION_OF_DUTIES`) is audited as `carrier.resolution_refused`. The action transaction rolls back, so this audit is written in a fresh transaction, as R-16 does for submission refusals.
- **No revocation.** Nothing revokes the role. Losing `shop_owner`/`shop_manager` only makes the next call fail.

#### No independent resolver (O-25)
- **Unchanged:** O-17 and ONE-26. The row stays `MANUAL_RECONCILIATION`, the order stays carrier-locked, and nothing is retried, resent or unlocked.
- **Operator view:** the case is shown as `AWAITING_INDEPENDENT_RESOLVER` and logged as a known operational limit.
- **Future work:** the controlled exception process is a separate, future ADR, not part of Phase 11. Neither operator permissions nor any cross-tenant path may be used for it.

### 3.6 Roles and permissions
No permission or role has been granted to anyone.

| ID | Founder Decision |
|---|---|
| O-10 | A new permission `batches.submit_file_b`, privileged (2FA required), granted by default only to `shop_owner` and `shop_manager` |
| O-15 | Existing tenants get two new system roles, each with the minimum permission and assigned to no current member: `carrier_file_submitter` (only `batches.submit_file_b`) and `carrier_reconciliation_resolver` (only `carrier.reconciliation.resolve`). A role is given only by a deliberate member assignment, and assigning a new role must never remove the member's current roles. If the current API cannot assign safely, the missing part is recorded and a dedicated mechanism proposed; nothing is built in this step |
| O-19 | No operator gets `batches.submit_file_b` or `carrier.reconciliation.resolve` in this phase. Neither is added to `delegable_scopes`, and no cross-tenant grant exception is made. Delegation to operators later needs its own ADR (tenant, scope, duration, grantor, audit) |
| O-24 | Neither `batches.submit_file_b` nor `carrier.reconciliation.resolve` is added to the `shop_owner` or `shop_manager` templates. The two permissions exist only in `carrier_file_submitter` and `carrier_reconciliation_resolver`. The two roles are assigned automatically to no member, new tenants included. They are assigned only through `GrantMemberRole`/`RevokeMemberRole`, after O-20 is built and tested. `shop_owner` and `shop_manager` are eligibility roles only; they do not hold the two permissions |
| O-27 | Only a `shop_owner` or `shop_manager` who also holds the member-management permission may grant or revoke `carrier_file_submitter`. No operator may assign it across tenants. A grantor cannot grant the role to themselves. Every grant and revocation is audited with grantor, recipient, time and reason. Granting it never grants the resolver role |
| O-29 | In the first stage only `shop_owner` may grant or revoke `carrier_file_submitter`. `shop_manager` does not get `members.manage` for this. Extending the grant right to `shop_manager` later needs a dedicated permission, limited to the role it may grant, and its own ADR |
| O-31 | Only `shop_owner` may grant or revoke `carrier_reconciliation_resolver`. The recipient must meet O-17. The grantor cannot assign the role to themselves. The O-13 separation of duties stays; without an eligible person the action is refused, with no bypass |
| O-32 | Only members who currently hold `order_staff` or `shop_manager` are eligible to receive `carrier_file_submitter`. It is not given automatically to all members of those roles, never to an operator, and never in a way that breaks the separation of duties with the resolver role. Granting still follows O-29, through O-20 once built |
| O-33 | A member may revoke their own `carrier_file_submitter` or `carrier_reconciliation_resolver` role. Self-regrant and self-elevation are not allowed. The revocation is audited; it does not erase assignment or action history; it does not change recorded dispatch requesters; it does not disturb operations in progress; and permissions are re-checked at the next operation. If it leaves the tenant without an eligible resolver, O-25 applies |
| O-34 | One member never holds both `carrier_file_submitter` and `carrier_reconciliation_resolver`. Checked at assignment: holding the File B role refuses the resolver role, and the reverse. Checked in the use case and in the database. Two concurrent grant requests are handled safely. Switching roles means revoking the old one first, then granting the new one. Nothing is converted automatically |
| O-35 | A member may revoke their own dedicated role without step-up TOTP. Conditions: a valid session; only the caller's own role; never another member's role through this function; full audit; operations in progress are not disturbed (the designed locking stays); no self-regrant; assignment history and business history are not erased |
| O-38 | A member may revoke their own dedicated role even without TOTP enrolled, with the restricted token. This exception exists only for the act of reducing rights: a valid authenticated session is required (a restricted one included); only the caller's own dedicated role; no grant, assignment or change of anyone else's roles; the restricted token reaches no other privileged business operation; full audit; the designed lock is not skipped, so the revocation waits for a running operation; no self-regrant |

*Current effect:*
- O-10: the default grant to `shop_owner`/`shop_manager` is **superseded by O-24**. The permission stays privileged.
- O-27: the grantor is **narrowed by O-29** to `shop_owner`. The rest stands: no operator, no self-grant, a reason, full audit, never the resolver role as a side effect.

#### Two roles (O-15, O-24)
- **Catalog:** two new system role templates, with exactly the permission named in O-15.
- **Existing tenants:** the migration creates the two roles in every tenant, with **no** `tenant_member_roles` rows. No existing member gains anything (ROL-01).
- **New tenants:** provisioning creates them the same way (`platform_provision_tenant`, `0009_roles_per_directive.sql:63–75`). The `shop_owner`/`shop_manager` templates gain neither permission (O-24).
- **Assignment needs a dedicated mechanism (O-20).** Proposal: `GrantMemberRole` and `RevokeMemberRole`.
  - Each adds or removes **one** role and leaves the member's other roles and their `granted_at`/`granted_by` untouched.
  - Both are idempotent and audited, and need `members.manage`.
  - `SetMemberRoles` then refuses to add or remove the two restricted roles, so the only way to give them is the deliberate single-role action.

#### Single-role grant and revoke (O-20): rules
| Role | Granted or revoked by | Recipient | Other rules |
|---|---|---|---|
| `carrier_file_submitter` | `shop_owner` only (O-29) | holds `order_staff` or `shop_manager` (O-32) | no self-grant, no operator, reason and audit (O-27) |
| `carrier_reconciliation_resolver` | `shop_owner` only (O-31) | holds `shop_owner` or `shop_manager` (O-17) | no self-grant |

- `SetMemberRoles` replaces the whole list today. It must leave the dedicated rows untouched and refuse adding or removing them.
- Database backstop: a trigger on `tenant_member_roles` checks eligibility, the grantor and `granted_by` ≠ recipient, reading the acting user from `app_current_user()`.
- `order_staff` holds no privileged permission today: receiving `carrier_file_submitter` makes the member privileged, so their next token is restricted until TOTP is enrolled. This must be shown to the owner when granting.

#### Mutual exclusion (O-34)
- **Database (proposal).**
  - `tenant_member_roles` gets a column `exclusive_group`, set only by a `BEFORE INSERT OR UPDATE` trigger from the role's code (both dedicated roles → `'carrier_duty'`, every other role → NULL); a supplied value is overwritten.
  - `UNIQUE (tenant_id, membership_id, exclusive_group) WHERE exclusive_group IS NOT NULL`.
  - A unique index, not a "check then insert" trigger: two concurrent inserts cannot both succeed under any isolation level.
- **Use case.** `GrantMemberRole` holds the tenant role lock exclusively, checks the other role first and refuses `ROLE_CONFLICT`; a unique violation from a race maps to the same answer.
- **The two permissions stay in the two roles only (follows from O-24).** A custom role holding either permission would bypass the exclusion, so a trigger on `role_permissions` refuses the two permissions on any other role.
- **`SetMemberRoles` must not delete the dedicated roles.** Today it deletes every row of the member and re-inserts the list (`pg-members.repository.ts:77–87`). The O-20 change must leave the two dedicated rows untouched, not only refuse them in the request.
- **Switching** is two audited calls: revoke, then grant. Between them the member holds neither.

#### Self-revocation (O-33, O-35, O-38)
- **Route:** self-scoped; it takes the role code and a reason (X-8), never a member id, so it cannot target anyone else. It accepts only the two dedicated roles. It is the intentional exception to "only `shop_owner` revokes" (X-9).
- **Locking:** it takes the tenant role lock exclusively, so it waits for a running resolution or File B start, which hold it shared (O-21, O-33).
- **History:** the audit record `membership.role_revoked` (actor = member, role, time) and every earlier audit and dispatch record stay.
- **Self-revocation.**
  - `RevokeMemberRole` accepts the caller as the member only for the two dedicated roles. It needs no `members.manage`, because it only removes a right.
  - No step-up is needed (O-35).
  - Mutual exclusion (O-34) cannot be broken by revocation.
- **History.**
  - A revocation deletes the `tenant_member_roles` row, and with it `granted_at`/`granted_by`.
  - The authoritative history is the append-only, hash-chained audit: the `membership.role_granted` and `membership.role_revoked` records with grantor, recipient, role, time and reason.
  - Earlier actions keep their own records: audit records, `carrier_dispatches.requested_by`, `carrier_batch_results.created_by`. `lsc_app` cannot update `requested_by` (column grants, `0028_dispatches.sql:78–80`), so a revocation can never rewrite who started a dispatch.
- **Operations in progress.**
  - `ResolveCarrierOutcome` and the File B start hold the tenant role lock in shared mode during their transaction (O-21). A revocation takes the same lock exclusively, so it waits until the running action commits, and it is never applied in the middle of it.
  - The next call re-checks the roles (O-21).
  - A dispatch already running keeps its requester; new dispatches check the current permissions.
- Only the self-revocation route is added to the `MfaEnrollmentAllowed` set. It takes a dedicated role code and a reason (O-35, X-8), is self-scoped and requires no permission.
- A test enumerates every route marked `MfaEnrollmentAllowed`, so that no business route can be added silently.
- It takes the tenant role lock exclusively and waits for running operations (O-33).

#### Roles for change approval and manual confirmation (X-1, Y-4, T-1)
- Both roles exist in every tenant with no members; they are granted only by a person eligible to grant (U-2).
- `order_confirmer` holds `orders.confirm` (not privileged, no TOTP because of it, no carrier right). `order_change_approver` holds `orders.change_request.approve` (privileged, OPEN-5).
- Two dedicated roles, one for `orders.change_request.approve` (privileged, OPEN-5) and one for the manual-confirmation permission. Existing and new tenants get them with no members; no template or other role gets either permission.
- Only `shop_owner` grants them to or revokes them from another member; nobody grants to themselves, and nothing is granted automatically, `shop_owner` and `shop_manager` included.
- Recipients (Z-3): manual-confirmation role — a same-tenant member holding `orders.manage`; change-approval role — a same-tenant `shop_owner` or `shop_manager`. They are checked again at every operation (W-4): without them the operation is refused and audited; the role is not revoked, and it works again once the condition is back.
- A member may revoke their own such role with a valid session, with a reason (Y-3) and an audit event. This is a scope decided by Y-4 for these two roles; it does not change O-33/O-35. A restricted token without TOTP counts (Z-4), in the same narrow way as O-38 for its roles: only the own role, no grant, no other member's role, no privileged operation; audited; it takes the role lock and waits.
- Operators neither receive nor use them; the permissions are not added to `delegable_scopes`.
- **Separation of duties (Z-3), which meets the Y-4 gate:** manual confirmation — none extra between the creator or editor of the order and the confirmer; change approval — approver ≠ requester (OPEN-5). Export approval and carrier submission keep their own rules unchanged.
- **One-person shop (Z-5):** it cannot approve its own change request. No exception, self-grant or self-approval exists in Phase 11; a support process would need its own ADR and decision. It also covers manual confirmation (W-3): the owner cannot self-grant; orders are still confirmed by export batch approval (D1.5).
- They are given by the single-role grant (O-20); `SetMemberRoles` cannot add or remove them.
- Today five roles can confirm manually through `orders.manage`. After the change nobody can until a role is assigned.

#### Every role change (Y-3, X-8)
- A reason is required on every role change: dedicated and ordinary roles, grants, revocations, self-revocations, `SetMemberRoles` included. This changes the `SetMemberRoles` request.
- The audit event records the affected member, the actor, the roles before and after, the action, the reason and the time. The audit chain is append-only and is the history; a role row may be removed.
- Today `membership.roles_changed` records `before` and `after` but no reason (`members.ts:108–116`).
- **System changes (Z-2):** provisioning, the seed and migrations write an audit event too, with a fixed reason code (for example `TENANT_PROVISIONED`, `SEED`, `MIGRATION_<name>`) and a distinct system principal. No user id is set or borrowed; the event names the tenant opening, seed run or migration.
- Design note: `audit_logs.actor_user_id` is nullable (`0001_foundation.sql:118`) and a NULL actor is not distinguished today. The principal must be recorded inside the hashed event. Role changes made before this is built are not back-filled.

#### Operators (O-19)
- The two permissions are not in `delegable_scopes`, so the database already keeps them out of operator roles and service authorizations (`0010:51, 99–107`).
- The use cases also refuse an operator actor (`auth.actor.kind === 'operator'`) with `403 OPERATOR_NOT_ALLOWED`, as a second layer.
- Delegation later requires a new ADR.

### 3.7 File B transition and the delegation block
| ID | Founder Decision |
|---|---|
| O-30 | O-20 (`GrantMemberRole`/`RevokeMemberRole`) and O-22 (step-up TOTP) are finished before the R-13 mechanism is switched on. Until then the current File B result import stays, as a **transition mechanism, not the target design**. It is not declared to meet the step-up TOTP requirement. The channel of existing export versions is not changed; old data and states are not converted; no user gets new rights. Before R-13 is switched on, O-20, O-22 and the anti-duplicate tests must be complete. No real carrier is called during testing. The residual security risks of the transition are recorded, and operations that cannot continue safely get explicit pause conditions |
| O-36 | The old File B result import refuses operators in code, even with the delegated scope `shipments.dispatch`: checked on the backend (identity and scope), not only hidden or blocked in the interface; a direct API call by an operator is refused; the refusal is audited. A tenant user imports only with a valid permission and when PC-1 … PC-5 are met. Tested through the API and the interface. **Until the backend block is deployed and its tests pass, tenants with an operator authorized for `shipments.dispatch` pause the File B result import.** Tenants without that scope do not need to stop, if the other pause conditions are met |
| O-39 | A person who has both an effective operator delegation of `shipments.dispatch` on a tenant and a direct membership of that tenant does not import File B results. Checked on the backend, not by account type or interface; the person is identified by a stable internal identifier, not by email or login name only; the scope and state of the delegation are checked at import time; adding the person as a shop member does not get around the pause; **if it cannot be determined with certainty whether two identities are the same person, the import is refused and the reason recorded — they are never assumed to be different people** |
| O-40 | Accepted: while a shop has any effective `shipments.dispatch` delegation to operators, nobody imports File B results, shop members using another account included. No account-linking mechanism is built in the current scope; solving it needs its own ADR (linked identity, verification, security, privacy). The block applies to the File B result import only and is not extended to other separation-of-duties checks. Those checks stay based on `users.id`; the risk that one person with several accounts passes some of them is recorded and needs a separate decision |
| O-42 | The check covers every effective `shipments.dispatch` authorization of the shop, whether or not the authorized person is also a member of the platform tenant. An authorization is effective when its status is active and it has not reached its expiry; revoked or expired ones are not. It is checked when the import is processed, and the import is allowed only if none is effective. Grant, revocation, renewal and import are locked or serialised: either the import completes before the change, or the change completes first and the import is refused; never both passing. No waiting period after revocation: once no authorization is effective the shop may import; granting again restores the block. Every grant, revocation and re-grant has a reason, an actor and a full audit record; no intermediate state or concurrent operation may bypass the check |

*Current effect:*
- O-36 and O-39 are completed by O-40 and O-42: the block depends on the shop's authorizations alone.
- O-36 names PC-1 … PC-5; each import is bound by PC-1, PC-2 and PC-3, while PC-4 is for testing and PC-5 for switching R-13 on (X-3).

#### What runs during the transition (unchanged code)
- Downloading File B needs `batches.read`. Importing the carrier's result file needs `shipments.dispatch`, a privileged permission held by `shop_owner` and `shop_manager`, and delegable to operators.
- The import accepts `APPROVED`, `PARTIALLY_APPROVED` and `PARTIALLY_SUBMITTED` versions and records a `MANUAL_IMPORT` SUCCEEDED row only for an approved, not yet submitted item.
- There is no interface for the import: only the API. The import does not check the actor today.

#### Residual risks
| # | Risk during the transition | Why it exists | Mitigation in the transition |
|---|---|---|---|
| TR-1 | The import has no step-up TOTP | O-22 is not built | Stated, not claimed as met (O-30). The importer still needs a privileged permission, so TOTP enrolment is required |
| TR-2 | The import is done by `shipments.dispatch` holders, not by `carrier_file_submitter` | The dedicated role is assigned through O-20, which is not built | Accepted for the transition. No new rights are given |
| TR-3 | An operator authorized with the delegable scope `shipments.dispatch` (`0010_central_operations.sql:28–33`) can import File B results in a shop. O-19 keeps operators out of the new File B role, but not out of the old import | The old import uses an old, delegable permission | Pause condition PC-3 |
| TR-4 | A portal upload and an API dispatch of the same version can be mixed. `PARTIALLY_SUBMITTED` versions accept imports, and no submission channel exists yet | R-13 is not switched on | Procedure rule MP1; PC-1 and PC-2 |
| TR-5 | The same order can reach the carrier twice through two versions (API in one, portal in another) | Prevented only once the per-order unique index (D2.2) is deployed; it does not depend on R-13 | PC-1: the index (11.B, ONE-02 … ONE-12) ships before the transition is relied on |
| TR-6 | LSC cannot see a portal upload until its result is imported | By nature of the manual channel | The ALREADY_SUBMITTED exclusion works only after import. PC-2 |
| TR-7 | A `MANUAL_IMPORT` row created in the transition has no File B starter and no `uncertain_at` | Those columns come with R-12 and R-13 | Old rows are not converted (O-30). Imported rows are SUCCEEDED with a waybill, so no uncertain row is created |

#### Pause conditions
Per import: PC-1, PC-2, PC-3 (X-3). PC-4 applies to testing, PC-5 to switching R-13 on. PC-3 applies **now** and is a procedure: nothing in the system enforces it.

- **PC-1.** Until the per-order unique index (D2.2) is deployed and ONE-02 … ONE-12 pass, File B import and API dispatch must not both be used for orders of the same livestream. LSC cannot enforce this before the index exists, so it is a written procedure stop. The index is the first change of 11.B.
- **PC-2.** For a version where API dispatch has started, a portal upload of its File B is not allowed (procedure). Once the index is live, an import row for an order with a live API row is refused and listed for review (ONE-12). For a version whose File B was uploaded to the portal, API dispatch must not be started (procedure). LSC cannot detect this until R-13.
- **PC-3.** A tenant returned by the query does not import File B results until the operator block is deployed and OPR-04 … OPR-18 and TRN-05 pass. After the block ships, a shop with an effective authorization stays blocked (O-40). The pause is a written procedure: no code or database rule stops anyone today. It covers every importer of that tenant, shop staff included.
- **PC-4.** Tests use only simulated carriers. A real carrier account is never used in the transition tests (ADR-010; `forbid_simulated_in_production` and the existing simulator guards).
- **PC-5.** R-13 is switched on only after O-20, O-22 and the anti-duplicate tests (ONE-01 … ONE-30, ROL, STP) pass. Existing versions keep a NULL channel and their rows; nothing is converted.

Read-only query for PC-3, to run before every import until the block ships:
```sql
SELECT t.slug, a.id, a.valid_from, a.valid_until
  FROM service_authorizations a JOIN tenants t ON t.id = a.tenant_id
 WHERE a.status = 'active' AND a.valid_until > now() AND 'shipments.dispatch' = ANY(a.scopes);
```

On 2026-11-29 `lsc_dev` had no service authorization and no result import. No environment is deployed.

#### Effective authorization and serialisation (O-40, O-42)
- **Definition used.** `EXISTS (service_authorizations: status = 'active' AND valid_until > clock_timestamp() AND 'shipments.dispatch' = ANY(scopes))` for the shop.
  - No operator assignment, operator role or platform membership is looked at.
  - A **future-dated** authorization (`valid_from` later than now) counts, because the decision's definition does not use `valid_from`.
  - An authorization with no operator assigned yet counts.
- **Consequence.** Time alone can only turn "blocked" into "allowed" (expiry). Only a write can introduce a block, and every write is serialised below.
- **Reason codes:** operator actor or a user with an operator assignment → `OPERATOR_NOT_ALLOWED`; any other account while a delegation is effective → `IDENTITY_UNVERIFIED`.
- **Serialisation (proposal, not proven).**
  - A transaction-level advisory lock keyed by the shop.
  - A trigger on every insert, update and delete of `service_authorizations` takes it **exclusively**, so any writer is covered, not only the two use cases.
  - The import takes it **shared** as its first statement, then reads the authorizations. Under `READ COMMITTED` that read happens after the lock and sees every committed change.
  - A trigger on `carrier_result_imports` takes the same lock shared and re-checks, as the database backstop.
  - The operator block of O-36 stays.
- **Order of outcomes.** Import first: the grant waits for the import to commit. Grant first: the import waits, then sees it and is refused. Never both.
- **No cooling-off.** After the last authorization is revoked or expires, the next import is allowed. A new grant blocks again.
- **Reason, actor and audit.**
  - Grant and revoke require a reason; this changes both routes.
  - A grant after a revocation is audited as a re-grant, naming the earlier authorization.
  - A trigger refuses re-activating a revoked row and extending `valid_until` outside a new grant.
  - Existing rows get no invented reason.
- **Refusals** are audited as `carrier.import_refused` with the reason, in their own transaction.
- X-4 confirms this definition: no assigned operator is needed, and a future-dated authorization counts.
- The operator refusal is `403 OPERATOR_NOT_ALLOWED`, checked on the backend before anything is read or written (O-36). A direct API call is refused too.
- The person is identified by `users.id`; email or login name is never used to decide that two accounts differ (O-39).
- **Not covered:** an operator with the delegated scope can still start an API dispatch and resolve shipment exceptions and follow-ups. PC-1 and PC-2 apply to operator dispatches too. TR-3 stays open until the block ships.
- Today there is no renewal operation, no reason on grant or revoke, no lock, and a revoked row can be re-activated at database level.

### 3.8 Personal data (DSR)
| ID | Founder Decision |
|---|---|
| R-03 | **P1.** A change of order content made by an erasure or anonymisation request bumps both `version` and `content_version`. A DSR can never be used to get around the post-submission lock. It needs its own process that checks retention obligations, keeps the mandatory data and is audited |
| O-05 | A DSR is processed partially. Data that is carrier-locked or that must be retained is kept, the requester is told why, and an audit record is written |
| O-16 | A DSR is never refused as a whole because of open orders. Fields that can lawfully be erased or anonymised are; only the minimum data an open order really needs is kept, marked `OPEN_ORDER`. The DSR record and the answer to the requester state: which fields were not erased or anonymised, the reason and purpose, the legal basis, and the condition or date of the next review. `OPEN_ORDER` never keeps the whole customer profile, and never overrides the carrier lock or a legal retention requirement |

#### Erasure and content versions (R-03)
- The erasure statement on `orders` adds `version = version + 1`. `content_version` then moves through the trigger.
- Erasure does not touch an order that is carrier-locked.
- The anonymisation of carrier-locked and shipped orders belongs to the retention process of 11.I. It is a dedicated use case that checks the retention period and the mandatory fields (order reference, money, waybill, COD), is audited, and bumps both counters.

#### Partial DSR (O-05)
- **What is erased.** The erasure covers what it may: customer profile, addresses, identities, comments and webhook payloads (`pg-privacy.repository.ts:142–184`), and the delivery data of orders that are neither carrier-locked nor under a retention obligation.
- **What is kept, with a reason code per item:**
  - `CARRIER_LOCKED`: the order has a live carrier row;
  - `RETENTION_REQUIRED`: the data is needed for reconciliation or proof of transaction (orders with payments, shipments or COD remittances), until the retention period of 11.I ends.
- **How it is recorded.** The DSR record lists the kept items, the reason codes and the retention basis. The response to the requester states them. The audit record `privacy.erasure_completed` carries the counts per reason.
- **When an order address is erased** (allowed case), the statement bumps `version`, and `content_version` moves through the trigger (R-03).

#### Open orders (O-16)
- **Today:** the whole request is refused (`OPEN_ORDERS`, `privacy.ts:242–243`). That changes to a partial DSR.
- **Erased or anonymised:**
  - customer profile;
  - addresses not used by an open order;
  - identities, comments and webhook payloads, as today (`pg-privacy.repository.ts:142–184`);
  - the delivery data of orders that are neither open, carrier-locked nor under retention.
- **Kept, per order:**
  - `OPEN_ORDER`: the open order's delivery snapshot (recipient, phone, address line, codes) and the data its money needs.
  - `CARRIER_LOCKED`: the order is not modified at all.
  - `RETENTION_REQUIRED`: what reconciliation and proof of transaction need.
  - `OPEN_ORDER` never keeps the customer profile as a whole.
- **Record and answer:** the DSR record and the response list per kept field the reason, the purpose, the legal basis and the review condition, for example "when the order is delivered or cancelled" or "at the end of the retention period". The audit record carries the counts per reason code.
- **Review:** when an open order closes, a follow-up erasure of its kept fields is due. It needs its own audited step and bumps `version` and `content_version` (R-03).
- **Dependency:** the legal basis and the periods need counsel (T-10, O-26).

- The anonymisation of kept data when retention ends belongs to the 11.I process.

#### D2.8 — Retention policy (OPEN-8)
The retention, anonymisation and erasure policy (OPEN-8) is a design deliverable with counsel input (T-10). Erasure pseudonymises; it never deletes money, payments or the audit chain.

## 4. Consequences and alternatives
- **Schema (planned, forward-only):**
  - `orders.content_version`, `content_tx`, `version_tx`, the backfill and the triggers of §3.1;
  - `order_export_items UNIQUE (tenant_id, id, order_id)`, the composite FK and the one-live-submission index on `carrier_batch_results`;
  - `order_change_requests`;
  - the `payment_transactions_guard` extension;
  - permission rows for `orders.change_request.approve` (privileged) and the manual-confirm permission (T-1), each in a dedicated role with no members; no grant to existing roles (X-1).
- **API:**
  - new 409 answers on order edits and on review resolution;
  - a new 403 on payment and reconciliation rejection;
  - change-request routes;
  - the approval response lists the confirmed orders;
  - the OpenAPI document and the web API types change.
- **Tests that change meaning:** ORD-05 still holds (manual confirm bumps `version`); CON-02 and APR-09 still hold.
- **Operations:** a shipped order is fixed only through change requests, which must ship together with the lock. A MANUAL consolidation after submission no longer re-offers shipped orders.
- **Specs to update with the implementation:** ORDER_APPROVAL_WORKFLOW §3–§7, FINANCIAL_AND_COD_RULES, AUTOMATION_WORKFLOWS, DATABASE_DESIGN, SECURITY_AND_PRIVACY (OPEN-8 policy), TEST_STRATEGY §2.6, PROJECT_STATUS.
- **Added by later rounds:** the `MANUAL_SUBMITTING` status, the version submission channel, `carrier_reconciliation_requests`, `carrier_result_resolutions`, `uncertain_at`/`absence_verified_at`, four system roles and their permissions (O-15, X-1), single-role grant and revoke, step-up TOTP, a reason on service-authorization grant and revoke, protection of the decision history.

**Alternatives rejected:**
- Confirm without bumping `version`: rejected by the founder.
- Confirm through `ConfirmOrder` unchanged: every approved item would fail `stillFresh`.
- Drop `orderVersion` and rely on `itemHash`: misses an edit-and-revert and changes the hash shape.
- Re-freeze `version` after confirmation: snapshots are immutable.
- An `order_items` trigger that itself increments the counter: counts per row (the current design only signals; the `orders` trigger increments once).
- Uniqueness on `shipments` only: too late for UNKNOWN and REQUESTING.
- Detect-only post-submission changes: rejected by D2.
- A new order status: not needed.

## 5. Risks
| # | Risk | Current state |
|---|---|---|
| RK-1 | A restricted session needs only the password. Someone with a stolen password can strip a member's dedicated roles: the file submitter or the only resolver. Rights are only reduced, the act is audited, and a `shop_owner` can grant again | Accepted by O-38; the audit record and a notice to the owner are proposed |
| RK-2 | One person with two accounts is not detected by any separation of duties (O-13, SoD-2, D3 payment rejection) or by O-34 | Recorded and outside this scope (O-40); a separate decision is needed |
| RK-3 | O-39 stops File B import for whole shops that delegate dispatch | Accepted by O-40 |
| RK-4 | A delegation granted between the check and the commit of an import is not seen. The window is one transaction | Addressed by the serialisation design of §3.7; unproven until OPR-15 passes |
| RK-5 | An assignment can be ended, the import done, and the assignment created again. "Effective at import time" allows it; each change is audited | Closed by O-42: assignments no longer matter. Revoking and granting again stays possible and audited |
| RK-6 | Narrowed: only the first part remains (the person who ran consolidation or caused a regeneration may start, by O-43). Someone who decided on an earlier version of the batch is now refused | Narrowed by O-45; accepted by O-43 |
| RK-7 | The rule stops at the batch. A MANUAL consolidation creates a **new batch** (`versions.ts:131–135`) that may hold the same orders; someone who approved or rejected the old batch may start the File B submission of the new one. The per-order index still prevents a second live submission of an order | Not covered by O-45; a change needs a founder decision |
| RK-8 | The pool of eligible starters shrinks as a batch is regenerated and decided by more people; a small shop can reach a batch nobody may submit by File B. API dispatch, which has no such rule, stays possible if no File B channel was set | Accepted by O-45 item 5 |

Transition risks TR-1 … TR-7 are in §3.7.

## 6. Pending points
### Founder choice or confirmation (T-1, T-2, T-9, T-11), counsel (T-10) and technical points
**State after the fifteenth round** (rows below keep their recorded wording): T-1, T-9 and T-11 are decided (§2); T-2 is answered by X-5. T-3 … T-8 need proof or review; T-10 needs counsel.

| ID | Point |
|---|---|
| T-1 | The manual-confirm permission: name (e.g. `orders.confirm`), whether it is privileged, and which roles get it. Today manual confirm uses `orders.manage`, held by shop_owner, shop_admin, shop_manager, order_staff and customer_service |
| T-2 | Confirm the reading of OPEN-3: content edits of a CONFIRMED but not yet submitted order stay allowed, with re-snapshot and re-approval; only the status change back needs a change request |
| T-3 | Prove by a concurrency test that the batch → version → orders lock order cannot deadlock with order edits, payments, consolidation and `MarkStaleVersions` (CNF-10, CNF-14). A real risk was found with consolidation (R-05) |
| T-4 | OPEN-9 "if identifiable": the current code always records the importer as `recorded_by`. Confirm that no other import or system path creates payments without a user |
| T-5 | The `content_version` backfill runs inside the migration on populated databases: measure its duration on the restore-drill dataset (BKP-01 size; CV-10). `lsc_dev` has 4 orders, so it gives no useful figure |
| T-6 | The exact `orders` columns that make up "content". Derived in R-01: `ship_address_id`, `ship_address_enc`, `ship_province_code`, `ship_ward_code`, `ship_phone_hmac`, `shipping_fee`, `order_discount`, `notes`, and `status` when it becomes CANCELLED. Not content: `status` DRAFT → CONFIRMED, `version`, `updated_at`, `exception_codes` (never written by code), `cancel_reason` and `cancelled_at` (they change together with CANCELLED). To be reviewed by the founder |
| T-7 | Settled for LSC data: `CHECK ((status = 'SUCCEEDED') = (waybill IS NOT NULL))` (`0027:38`) forbids a waybill on any other status, and FAILED_FINAL is terminal (trigger, `0027:60–62`). Still open at the carrier: R-12 |
| T-8 | The adapter contract for non-retryable `FAILED`: a real adapter (8.7) must map any "may have been created" answer to UNKNOWN, never to a non-retryable FAILED |
| T-9 | `CANCEL_AFTER_SUBMISSION`: when the order becomes CANCELLED (at approval, or when the portal cancellation is recorded), and what happens to the shipment row and the lock |
| T-10 | The retention, anonymisation and erasure policy (OPEN-8): periods and the list of fields kept for reconciliation and proof need counsel (Phase 10 Part B) |
| T-11 | A review item resolved after submission: which change-request content it creates (a new line on a shipped order is a new parcel, not a change). A separate flow may be needed |

### Open O-points (no founder decision; O-06 and O-07 have founder criteria in §3.2)
| O | Open point (original wording) | Needed |
|---|---|---|
| O-01 | The R-02 triggers are correct: `SECURITY DEFINER` on the `order_items` trigger function, so that `lsc_app` needs no `UPDATE` grant on the two new columns. The function owner bypasses RLS (no `FORCE`), so it must filter by `tenant_id` itself | CV-11 … CV-15; review of the function |
| O-03 | No transaction freezes a snapshot and then changes content of the same order (the per-transaction counter would hide the second change). Today versions are generated in their own transactions (`CreateBatchForRun`, `MarkStaleVersions`, `RegenerateVersion`) | Code inspection; CV-16 |
| O-06 | The PL1 lock. `active()` reads `WHERE key = $1 AND status = 'ACTIVE'` (`pg-policy.repository.ts:32`), and activation supersedes the old row and activates the new one (`:60–66`). A `FOR SHARE` on that query that waits for an activation re-checks the old row, finds it SUPERSEDED, and can return nothing. `PolicyReader.get` would then fall back to the defaults (`policies.ts:51`). Options: lock all rows of the key, or a per-key head row | Design; CNF-19, CNF-23 |
| O-07 | `CheckPostSubmissionChange` looks only at shipments (`tracking.ts:186`). A SUCCEEDED row whose shipment is not created yet, and REQUESTING, UNKNOWN and FAILED_RETRYABLE rows, get no exception when a policy or a payment changes the COD. It must cover every live carrier row. It must also be decided whether policy-driven exceptions are opened in the activation transaction or through the outbox (at least once) | Design; CNF-20, ONE-25 |
| O-08 | FAILED_RETRYABLE whose retry is refused `STALE_ITEM` after a payment: the row stays live and the order stays locked. It needs the R-12 lookup, then MR2, as an explicit path | Design; ONE-13 |
| O-09 | Whether a carrier lookup answer ABSENT proves absence (carrier eventual consistency). This extends T-8 to real adapters | Per carrier, at adapter time (8.7) |
| O-12 | Comment processing locks several orders in comment order. It always runs under the livestream lock, and versions exist only after consolidation has processed every pending comment (`comment-processor.ts:117–120`). Late comments go to review. The proof that it never overlaps `DecideApproval` is still to be written; otherwise it must sort its locks too | Proof of the X-2 design: CNF-24 |
| O-14 | Lock order with new D2 paths: a change-request or lock check that locks the order and then the carrier result `FOR UPDATE` would invert the R-10 order. Rule: such paths read carrier results without a lock | Review at implementation; CNF-10 |
| O-20 | Prerequisite of O-15: a single-role grant and revoke (`GrantMemberRole` and `RevokeMemberRole`) that keeps every other role and its history, and `SetMemberRoles` refusing the restricted roles. Not built | Design review; ROL-02 … ROL-05 |
| O-22 | Prerequisite of O-18: server-side step-up TOTP in action use cases (`TotpChecker` reused). Not built | Design review; STP-01 … STP-05 |
| O-26 | O-16 needs, per kept field, the legal basis and the review period. These require counsel (T-10). Until then the DSR record can name only the reason and the review condition, not a legal basis | Counsel (Phase 10 Part B) |
| O-28 | Step-up as the first statement of the action transaction, so the `users` row lock taken by `consumeTotpStep` comes before every tenant lock. Prove no deadlock with login, refresh and enrolment of the same user | STP-08 |

## 7. Conflicts and readings
### X-1 … X-9: decided
Found while consolidating, decided on 2026-11-29 (§2). Their original wording is in the appendix.

| # | Subject | Applied in |
|---|---|---|
| X-1 | Obtaining two permissions without granting current users | §3.1, §3.6, §4 |
| X-2 | Lock order of comment processing | §3.1 |
| X-3 | PC conditions per import | §3.7 |
| X-4 | Which authorizations block | §3.7 |
| X-5 | No way back to DRAFT | §2 (OPEN-3), §3.1 |
| X-6 | UNKNOWN and `ResolveCarrierOutcome` | §3.3, §3.5 |
| X-7 | LCK-13 and DSR-02 | TEST_STRATEGY |
| X-8 | Assignment history in the audit chain | §3.6 |
| X-9 | Self-revocation exception | §3.6 |

### Y-1 … Y-4: decided
Decided on 2026-11-29 (§2). Their original wording as conflicts is in the appendix.

| # | Subject | Applied in |
|---|---|---|
| Y-1 | When ABSENT allows a retry | §3.3 |
| Y-2 | Lookup failures and the threshold | §3.3 |
| Y-3 | Reason and audit on every role change | §3.6 |
| Y-4 | Rules of the two X-1 roles | §3.6 |

### Z-1 … Z-6: decided
Decided on 2026-11-29 (§2). Their original wording as conflicts is in the appendix.

| # | Subject | Applied in |
|---|---|---|
| Z-1 | One lookup rule, before FAILED_FINAL too | §3.3 |
| Z-2 | Audit of system role changes | §3.6 |
| Z-3 | Recipients and separation of duties of the X-1 roles | §3.6 |
| Z-4 | Self-revocation without TOTP | §3.6 |
| Z-5 | One-person shop | §3.6 |
| Z-6 | Code reuse and the retry gate | §3.3 |

### W-1 … W-4: decided
Decided on 2026-11-29 (§2). Their original wording as conflicts is in the appendix.

| # | Subject | Applied in |
|---|---|---|
| W-1 | 5xx and immediate retry | §3.3 |
| W-2 | One ABSENT standard | §3.3, §3.5 |
| W-3 | One-person shop and manual confirmation | §3.6 |
| W-4 | Re-check at every operation | §3.6 |

### C-1 and V-1: decided
C-1 (T-9 conditions read against OPEN-6) and V-1 were decided on 2026-11-29 (§2).

### U-1 … U-3: decided
Decided on 2026-11-29 (§2). Their original wording is in the appendix.

| # | Subject | Applied in |
|---|---|---|
| U-1 | Order of cancellation and refund | §3.3 |
| U-2 | Empty roles in every tenant | §3.6 |
| U-3 | Cancellation confirmed after pickup | §3.3 |

### U-4: decided
Every refund of the order is blocked while the cancellation is pending or UNKNOWN (§2, §3.3).

### U-5: decided
A refund recorded before the cancel request is not verified while it is pending or UNKNOWN (§2, §3.3). No reading is waiting for the founder.

## 8. O-point traceability
Statuses: *Decided; mechanism unproven* has a Founder Decision; *Open* has none. No status means tested. The full decision text is in the design section named, and every round is in the appendix.

| O | Status | Current decision or question | Source (appendix Part 2) | Design | Tests that name it |
|---|---|---|---|---|---|
| O-01 | Open: proof | R-02 triggers are correct and tenant-safe | 2026-11-29 review decisions | §3.1 | CV-14 |
| O-02 | Decided; mechanism unproven | Line changes must bump `version` and `content_version`, in the database | round 2 | §3.1 | CV-17 … CV-18 |
| O-03 | Open: proof | No snapshot and later content change in one transaction | review decisions | §3.1 | CV-16 |
| O-04 | Decided; mechanism unproven | Order → item lock order protected in the database | round 2 | §3.1 | CV-19, CNF-21 … CNF-22 |
| O-05 | Decided; mechanism unproven | Partial DSR; kept data explained and audited | round 2 | §3.8 | LCK-14 … LCK-16 |
| O-06 | Open: design and proof | No silent policy fallback (founder criteria) | round 2 criteria | §3.2 | CNF-19, CNF-23 |
| O-07 | Open: design and proof | Post-submission check covers every live carrier row (founder criteria) | round 2 criteria | §3.2 | CNF-20, ONE-25 |
| O-08 | Open: design | Path for FAILED_RETRYABLE refused after a payment (Z-6 adds the retry gate) (W-1 narrows FAILED_RETRYABLE) | review decisions | §3.2 | ONE-13 |
| O-09 | Open: proof per carrier | Whether a lookup ABSENT proves absence (Y-1 sets the evidence bar) (Z-1 makes E-1 … E-5 binding) | review decisions | §3.3 | ONE-51 |
| O-10 | Decided; mechanism unproven | Permission `batches.submit_file_b` (default grant superseded by O-24) | round 2 | §3.4, §3.6 | ONE-19 … ONE-20 |
| O-11 | Decided; mechanism unproven | One live submission per order across API and File B (W-2 limits how a File B row ends) (V-1 keeps MANUAL_SUBMITTING) | round 2 | §3.3 | ONE-17, ONE-21 … ONE-22 |
| O-12 | Open: proof (design set by X-2) | Comment processing never overlaps a decision (refined by X-2) | review decisions | §3.1 | CNF-24 |
| O-13 | Decided; mechanism unproven | `carrier.reconciliation.resolve` with separation of duties (refined by X-6) (W-2 sets the evidence standard) | round 2 | §3.5 | ONE-23 … ONE-24, ONE-31, ONE-49 |
| O-14 | Open: proof | No lock inversion between D2 paths and the submission | review decisions | §3.3 | ONE-18 |
| O-15 | Decided; mechanism unproven | Two minimum roles, assigned to nobody (refined by X-1) | round 3 | §3.6 | ONE-19, ROL-01 … ROL-02, ROL-07, OPR-03 |
| O-16 | Decided; mechanism unproven | Partial DSR with `OPEN_ORDER` minimum data | round 3 | §3.8 | LCK-13, LCK-16 … LCK-19 |
| O-17 | Decided; mechanism unproven | Only `shop_owner`/`shop_manager` eligible as resolver; no bypass | round 3 | §3.5 | ONE-23, ONE-26 … ONE-27, ROL-06, ROL-14 |
| O-18 | Decided; mechanism unproven | Fresh server-side TOTP for File B start and resolution | round 3 | §3.4 | STP-01 … STP-05 |
| O-19 | Decided; mechanism unproven | No operator gets the two permissions | round 3 | §3.6 | ONE-23, ONE-30, OPR-01 … OPR-03 |
| O-20 | Open: design and build | Single-role grant and revoke (prerequisite) (Y-3 and Y-4 add rules) | round 3 | §3.6 | ROL-02 … ROL-05, ROL-23, TRN-06 |
| O-21 | Decided; mechanism unproven | Keep the resolver role; re-check at every call | round 4 | §3.5 | ONE-27 … ONE-29, ONE-34, ROL-20 |
| O-22 | Open: design and build | Server-side step-up TOTP (prerequisite) | round 3 | §3.4 | TRN-06 |
| O-23 | Decided; mechanism unproven | One TOTP use per time step, login and step-up | round 4 | §3.4 | STP-02, STP-06 … STP-08 |
| O-24 | Decided; mechanism unproven | Permissions only in the two dedicated roles | round 4 | §3.6 | ONE-19, ROL-07, ROL-24 |
| O-25 | Decided; mechanism unproven | No independent resolver: stays MANUAL_RECONCILIATION | round 4 | §3.5 | ONE-26, ONE-30, ROL-20 |
| O-26 | Open: counsel | Legal basis and review period per kept field | round 3 | §3.8 | LCK-18 |
| O-27 | Decided; mechanism unproven | Grant rules for `carrier_file_submitter` (grantor narrowed by O-29) | round 4 | §3.6 | ROL-08 … ROL-11 |
| O-28 | Open: proof | Step-up first in the transaction without deadlock | round 4 | §3.4 | ONE-48, STP-08 |
| O-29 | Decided; mechanism unproven | Only `shop_owner` grants or revokes the File B role | round 5 | §3.6 | ROL-08, ROL-12 |
| O-30 | Decided; mechanism unproven | Transition File B import; O-20 and O-22 before R-13 | round 5 | §3.7 | TRN-01 … TRN-04, TRN-06 |
| O-31 | Decided; mechanism unproven | Only `shop_owner` grants or revokes the resolver role | round 5 | §3.6 | ROL-12 … ROL-14 |
| O-32 | Decided; mechanism unproven | File B recipients hold `order_staff` or `shop_manager` | round 5 | §3.6 | ROL-15 … ROL-16 |
| O-33 | Decided; mechanism unproven | Self-revocation allowed (refined by X-8, X-9) | round 5 | §3.6 | ROL-18 … ROL-20, ROL-28, ROL-32 |
| O-34 | Decided; mechanism unproven | The two roles are mutually exclusive | round 6 | §3.6 | ONE-31, ONE-37, ROL-17, ROL-21 … ROL-24 |
| O-35 | Decided; mechanism unproven | Self-revocation without step-up (refined by X-8) | round 6 | §3.6 | ROL-18, ROL-25, ROL-32 |
| O-36 | Decided; mechanism unproven | Old import refuses operators; pause until built (refined by X-3) | round 6 | §3.7 | TRN-05, TRN-07, OPR-04 … OPR-07 |
| O-37 | Decided; mechanism unproven | All eligibility re-checked at the File B start | round 7 | §3.4 | ONE-32 … ONE-34, ONE-42 |
| O-38 | Decided; mechanism unproven | Restricted token may revoke the own dedicated role (Z-4 adds a separate scope for the X-1 roles) | round 7 | §3.6 | ROL-26 … ROL-28, ROL-32 |
| O-39 | Decided; mechanism unproven | Dual operator/member refused; uncertain identity refused | round 7 | §3.7 | OPR-08 … OPR-09, OPR-11 |
| O-40 | Decided; mechanism unproven | Shop with an effective authorization imports nothing; no account linking | round 8 | §3.7 | ONE-42, TRN-05, OPR-07, OPR-09, OPR-12, OPR-18 |
| O-41 | Decided; mechanism unproven | Starter differs from creator and approver (scope widened by O-44, O-45) | round 8 | §3.4 | ONE-33, ONE-35 … ONE-38, ONE-46 |
| O-42 | Decided; mechanism unproven | Effective = active and unexpired; serialised with grant and revoke (refined by X-4) | round 8 | §3.7 | ONE-42, OPR-07, OPR-10, OPR-12 … OPR-17 |
| O-43 | Decided; mechanism unproven | No creator rule for system-generated versions | round 9 | §3.4 | ONE-39, ONE-42 |
| O-44 | Decided; mechanism unproven | Every decider counts, not only the effective one | round 9 | §3.4 | ONE-36, ONE-40 … ONE-44 |
| O-45 | Decided; mechanism unproven | Scope: every version of the export batch | round 10 | §3.4 | ONE-36, ONE-40 … ONE-43, ONE-45 … ONE-48 |

## 9. Verification
The 220 tests are specified in [TEST_STRATEGY §2.6](../TEST_STRATEGY.md). All are 📝 (specified, not written, not run). They must pass in CI before this ADR is accepted.

| Group | Area | Tests |
|---|---|---|
| CV-01 … CV-19 | content version and triggers | 19 |
| CNF-01 … CNF-25 | confirmation, locks, policies | 25 |
| ONE-01 … ONE-59 | one submission per order, File B, resolution, unknown outcomes | 59 |
| LCK-01 … LCK-19 | carrier lock and DSR | 19 |
| CHG-01 … CHG-14 | change requests | 14 |
| RVW-01 … RVW-04 | review items | 4 |
| SOD-R01 … SOD-R08 | rejection separation of duties | 8 |
| ROL-01 … ROL-39 | roles | 39 |
| STP-01 … STP-08 | step-up TOTP | 8 |
| TRN-01 … TRN-07 | transition | 7 |
| OPR-01 … OPR-18 | operators and authorizations | 18 |

The existing APR-05, PAY-03, PAY-05, PAY-07 and REC-05 stay unchanged. SHP-01 and SHP-02 test the old behaviour, which Y-1, Y-2, Z-6 and W-1 change; their code is not changed now, they are changed at implementation, and they are not evidence of the new design. DSR-02 changes at implementation (X-7).
