# ADR-016 — Order confirmation on approval, post-submission lock, and SoD on payment rejection

**Status:** Accepted · 2026-12-07 by the founder ("duyệt các phần còn lại", then "Làm 1 và 2") · proposed 2026-11-28 · consolidated 2026-11-29 · **Accepted means the design is fixed; what of it is built and tested stands in §3.12 and, point by point, in §8** · [Phase 11 – Post-E2E Hardening](../phase-11/PHASE_11_PLAN.md).

- **Most of this ADR is built** (phases 11 and 12; state of 2027-01-01). §3.12 says what is built where, what is not built, and where the code differs from the text.
- **"Tested"** means here: on disposable PostgreSQL 16.16 servers and on GitHub CI, with simulated carriers. Nothing has run in a real shop or with a real carrier, and the submission channels of R-13 are switched off.
- **Founder Decision** tables quote the decision text as recorded. A decision partly replaced by a later one keeps its text and carries a *Current effect* note.
- History, superseded text, the original design review and its evidence: [history appendix](appendix/ADR-016-history.md) (not normative).
- An eleventh round on 2026-11-29 decided X-1 … X-9 (§2). It raised Y-1 … Y-4, decided in a twelfth round (§2). Recording them raised Z-1 … Z-6, decided in a thirteenth round (§2). Recording those raised W-1 … W-4, decided in a fourteenth round (§2). They were checked against the earlier Founder Decisions before editing; no contradiction between decisions was found. One open reading remained: V-1.
- A fifteenth round on 2026-11-29 decided V-1, T-1, T-9 and T-11, and confirmed that OPEN-6 stays (C-1). Its open readings U-1 … U-3 were confirmed in a sixteenth round. U-4 was decided the same day: every refund of the order is refused while a cancellation is pending or UNKNOWN. U-5 was decided the same day: a refund recorded before the cancel request cannot be verified while it is pending or UNKNOWN. Design, proof and counsel points remain (§6).
- A later round on 2026-11-29 decided N-1 … N-3 (O-06 and O-07 with conditions, part of the retry design). Recording them raised the readings NR-1 … NR-6.
- A further round on 2026-11-29 decided NR-1 … NR-6 and MT-1 (§2). Parts of them still need design (OD-1 … OD-8, §6).
- OD-7 was decided the same day (option A, §2).
- A further round on 2026-11-29 decided the count of immediate retries and OD-1 … OD-6 and OD-8 (§2). The lock modes of OD-6 stayed open until 2026-12-24 (11.D-A7).
- On 2026-12-24 the founder accepted ten changes for 11.D, after a proof with a prototype, and fifteen for 11.E (§3.10). They stand in the text in place, marked `11.D-A…` and `11.E-B…`. The replaced text is in Part 16 of the appendix.
- On 2026-12-29 the founder decided four more points. Three of them change this ADR. A refund also waits for an open hold and for another parcel that moves (11.E-B16, §3.10). For goods that come after the sending (T-11, §3.3) a simple record takes the place of the `CHANGE` request, and the same is possible after a cancelled order. Question, answer and the replaced text are in Part 17 of the appendix.
- On 2027-01-01 the founder accepted the design of 11.I, [how long buyer data stays and how it goes](../phase-12/STEP_11I_DESIGN.md), and with it four text changes of this ADR (`11.I-C1` … `11.I-C4`). They stand in §3.8 in place, and §3.11 lists them. Question, answer and the replaced text are in Part 18 of the appendix. Nothing of the design is built.
- On 2027-01-01 the founder also agreed to correct this text where it was out of date (question 6 of the [Phase 12 report](../phase-12/PHASE_12_REPORT.md) §8). The corrections say what is built and tested by now, and how something works since then. No decision, no rule and no design changed. §3.12 sums the state up. Question, answer and the replaced words are in Part 19 of the appendix.
- Contents: 1 what the founder was asked before accepting · 2 context and base decisions · 3 design by business area · 4 consequences and alternatives · 5 risks · 6 pending points · 7 conflicts decided and still open · 8 O-point traceability · 9 verification.

## 1. What the founder was asked before accepting
| Item | Where |
|---|---|
| Counsel: O-26 and T-10 | §6 |
| Accept that the open technical points and every mechanism still need design or proof | §6, §9 |

*State on 2027-01-01:* the ADR was accepted on 2026-12-07 with both rows open. Counsel has not answered yet; the questions are in [STEP_11I_DESIGN](../phase-12/STEP_11I_DESIGN.md) §11. For the other row see §3.12, §6 and §8.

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

*Current effect:* Y-2 keeps its text. Where it says the number of attempts, the intervals and the schedule are not decided, that was so then. Since then **N-3** has chosen the lookup schedule and threshold of UNKNOWN and **RT-1** at most three immediate resends, **both provisionally**. The lookup schedule is built and tested since 11.B.8b; the immediate resends of RT-1 are not built (§3.12).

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

*Current effect (Founder Decision of 2026-12-29, Part 17 of the appendix):* for T-11 a simple record takes the place of the `CHANGE` request, and nobody has to approve it. The same is possible when the buyer's order of the livestream was cancelled. The rest of T-11 stays: the new order passes its own approval and dispatch, and nothing is approved or sent automatically (§3.3).

### Decisions on U-1 … U-5 (Founder Decisions, 2026-11-29)
English rendering; the founder's wording is in the appendix.

| ID | Founder Decision |
|---|---|
| U-1 | Cancellation order: (1) the cancel request is approved; (2) staff cancel on the carrier portal under OPEN-6; (3) only with evidence that the carrier confirms success does the shipment become CANCELLED; (4) then the refund is recorded and verified; (5) the order becomes CANCELLED after the refund is complete. While the cancel request is pending or UNKNOWN, LSC refuses to record a refund belonging to the cancellation. LSC cannot prevent a money transfer made outside the system |
| U-2 | The two roles are created in every tenant and assigned to no member automatically. They are granted only when a person eligible to grant does so under the recorded decisions |
| U-3 | If the carrier confirms a cancellation after the goods were picked up, cancellation counts as not possible in Phase 11: the shipment does not become CANCELLED; no refund through this cancellation flow; the order does not become CANCELLED; the result and evidence are recorded; handling returns is outside Phase 11 |
| U-4 | While the cancel request is pending or UNKNOWN, **every** refund of that order is refused, not only a refund marked as part of the cancellation (chosen option: "block every refund") |
| U-5 | A refund already recorded before the cancel request, still unverified, cannot be verified until the request is over (chosen option: "block its verification") |

*Current effect:* U-4 widens the U-1 wording "a refund belonging to the cancellation" to every refund of the order. Since 2026-12-24 (§3.10):
- a `REVERSAL` counts as a refund (11.E-B15);
- T-9 and U-1 … U-3 are completed for cases that they do not name: a request that is withdrawn (11.E-B1), a sending that failed for certain (11.E-B3), a parcel that moves after its recorded cancellation (11.E-B4), an end that the carrier itself reports (11.E-B5, 11.E-B13), a parcel without tracking (11.E-B6), and a shop that keeps the money (11.E-B12).

Since 2026-12-29 the refusal of U-1, U-4 and U-5 also lasts while the order has an open hold or another parcel of it is moving (11.E-B16).

### Decisions on N-1 … N-3 (Founder Decisions, 2026-11-29)
English rendering; the founder's wording is in the appendix. N-1 and N-2 are agreements **with conditions**; N-3 is **partial**.

| ID | Founder Decision |
|---|---|
| N-1 | O-06: a policy head row per (shop, policy key), not an advisory lock. The head row exists even when the key has no approved version. Decision, submission and activation lock the same head row. The `ACTIVE` version is read by a separate statement after the lock. A key that has had an approved version and has no `ACTIVE` one raises an error; the defaults are never used silently. The lock order batch → version → policy → order is **not** decided: one consistent order across all flows must be proven, including audit writes, rollback and competing transactions. A policy activation that waits for a lock without bound is not accepted |
| N-2 | O-07: `carrier_batch_results` determines the live carrier rows, and an exception is attached to the result row without requiring `shipment_id`. The live COD is compared with `cod_sent` and `cod_accepted`. Processing goes through the outbox on payments, policy activation and status changes, with a periodic sweep that makes up for dead events. Duplicates are suppressed only among open exceptions; a resolved one can be opened again when the problem reappears. A move to payment review with an unchanged COD opens no COD exception by itself; the event is recorded and the payment risk assessed separately; an unchanged COD is not evidence that delivery may safely continue |
| N-3 | Retry: the lookup schedule is kept on the result row, run by a periodic job with a lease. Provisional schedule for UNKNOWN: 30 seconds, 2 minutes, 10 minutes, 30 minutes, 1 hour, then hourly; 24 hours moves the row to MANUAL_RECONCILIATION, whatever the number of attempts. The 24 hours count from `uncertain_at`, set by the first uncertain result, never reset by a retry. Nothing is resent automatically from MANUAL_RECONCILIATION. A lookup error is not evidence of ABSENT. UNKNOWN never becomes FAILED_FINAL by itself. A lease expires and can be reclaimed when a worker dies. A dispatch round does not wait for the 24 hours: it ends in a suitable awaiting-reconciliation state and is updated when a result arrives. The three immediate retries (30 seconds, 2 minutes, 10 minutes) are **not** decided: they would apply only to errors the adapter proves eligible, whether three means three retries or three sends must be made clear, and there is no automatic retry when the carrier may have received the request |

*Current effect (the rows above keep their text as decided at the time):*
- N-3 says the three immediate retries are **not** decided. That was so then. **RT-1** has since decided them, provisionally: at most three immediate **resends**, at 30 s, 2 min and 10 min. The lookup schedule and the threshold are built and tested since 11.B.8b (migration 0049); the immediate resends are not built (§3.12).
- N-3 schedule and round: OD-1 and OD-2 complete the lookup schedule; OD-5 says how a round ends.
- N-2: OD-4 says how an exception is closed and reopened, and extends the comparison with the COD declared on the carrier portal.
- N-1 is unchanged. The lock order, the lock modes and the bound of the wait were chosen on 2026-12-24, after a proof with a prototype (§3.2, §3.4; 11.D-A5, 11.D-A6). CNF-26 … CNF-30 passed with the real code on 2026-12-24 and 2026-12-25.

### Decisions on NR-1 … NR-6 and MT-1 (Founder Decisions, 2026-11-29)
English rendering; the founder's wording is in the appendix.

| ID | Founder Decision |
|---|---|
| NR-1 | The lookup schedule counts from `uncertain_at`. If several slots are missed during an interruption, only one catch-up lookup is made, and the next future slot is then scheduled |
| NR-2 | The 24-hour threshold stays counted from the original `uncertain_at`. After a new send there is at least one lookup of that send's result before the 24-hour threshold is applied. No limit of two lookup errors is introduced. Y-2 and Z-1 continue to apply. A number of lookups never replaces the ABSENT evidence of Y-1 |
| NR-3 | The COD that staff declare or observe on the carrier portal is stored as separate data. `cod_sent` and `cod_accepted` are not overwritten. A staff declaration is not the carrier's confirmation of acceptance. The verification needed to close an exception is still to be designed; nothing further is decided |
| NR-4 | No new version status. The state of a round is determined from the result of each dispatch row. UNKNOWN is clearly distinct from not sent. The full mapping of states, especially all rows UNKNOWN and late results, still needs design |
| NR-5 | Starting a File B submission locks the policy head and the orders concerned, then re-checks the validity and freshness of the data. If order data has changed, the start is refused. The locks are held only until the start transaction commits, never during the file download or the work on the carrier portal. The step-up and separation-of-duties requirements already decided stay |
| NR-6 | D1.5 and the lock order under R-10 are technical hypotheses only. They are not marked safe or proven, and are confirmed only after analysis and tests prove them |
| MT-1 | O-40 blocks the File B result import while the shop has any effective `shipments.dispatch` authorization, also when File B was started before the authorization existed. After it expires or is revoked, the import continues only if every other check passes. Blocked `MANUAL_SUBMITTING` rows are not cancelled, failed or resent automatically. An operational warning shows the rows waiting because of O-40 |

*Current effect:* O-40 keeps its text; MT-1 states that it reaches submissions started earlier. V-1 keeps its text; "a result file imported later is still processed" is subject to MT-1 and to the other import checks (see OD-7).

*Current effect of the NR rows (they keep their text):*
- NR-2: OD-1 and OD-2 decide the points it left open.
- NR-3 says the verification to close an exception is still to be designed. **OD-4** has since decided closing, reopening and the use of the portal value. None of the three is built (§3.12).
- NR-4 says the mapping of states still needs design. **OD-5** has since decided it; built in 11.B.8b (migration 0049).
- NR-5: OD-6 decides that a policy-only COD change counts and names the refusal. The mode for the policy heads was chosen on 2026-12-24 (`FOR SHARE`; 11.D-A6, 11.D-A7).
- NR-6 is unchanged. The order of locks in §3.4 passed with a prototype on 2026-12-23, together with LO-2 of [ADR-023](ADR-023-audit-entries-last.md). It passed with the real code too: the step-up on 2026-12-12 (STP-08, with limits), the rest on 2026-12-24 and 2026-12-25 (CNF-10, CNF-14, CNF-17, CNF-26 … CNF-30). Two rare cases stay (§3.1, D1.5).
- Immediate retries are not among the NR points: they are decided provisionally by RT-1.

### Decision on OD-7 (Founder Decision, 2026-11-29)
The founder chose option A as presented ("Chọn A"); the option's text is in the appendix.

| ID | Founder Decision |
|---|---|
| OD-7 | **A.** A separate completion path for an existing `MANUAL_SUBMITTING` row that does not depend on its version still being current. Conditions: (1) it updates only an existing placeholder row of that version and never creates a row; (2) permission, O-36, O-40 with MT-1, channel FILE_B, order reference match and an unused waybill are still required; (3) a line without a placeholder keeps today's checks and is only listed for review; (4) the status of a STALE or SUPERSEDED version is not changed and no approval is restored; (5) the audit records that the result arrived with the approval no longer effective, and the post-submission COD check (O-07) runs |

*Current effect:* MT-1's "every other check" means the checks of this completion path; the current-version, effective-decision and importable-status checks do not apply to it. V-1 and MT-1 keep their text. No step-up is added to the import: O-18 names only the File B start and `ResolveCarrierOutcome`.

On 2026-11-29 the founder approved D1 (two counters) and the per-order unique constraint as architecture, then decided the review options (R-…) and the points O-02 … O-45 in ten rounds.

### Decisions on immediate retry and OD-1 … OD-6, OD-8 (Founder Decisions, 2026-11-29)
English rendering of the founder's choices between options worded by the drafter. Built since: OD-1, OD-2, OD-5 and OD-6; OD-3 changed nothing. Not built: RT-1, OD-4 and OD-8 (§3.12).

| ID | Founder Decision |
|---|---|
| RT-1 | At most three immediate resends, at 30 seconds, 2 minutes and 10 minutes. Provisional. W-1 and the Z-6 retry gate are unchanged |
| OD-1 | When the lookup of a new send fails and 24 hours have already passed, the row stays UNKNOWN for one more scheduled lookup; if still unverified it then moves to MANUAL_RECONCILIATION |
| OD-2 | The first lookup of a new send is made 30 seconds after it; lookups then follow the schedule counted from `uncertain_at`. The 24-hour threshold is not reset |
| OD-3 | Y-1 is kept as it is |
| OD-4 | An exception is closed only by a person with the right to do so, with a reason and stored evidence; the system does not close it by itself. It reappears only when the live COD, `cod_sent` or `cod_accepted` differs from the values at closing; the values considered are stored, and a sweep that finds the same set skips it. A COD declared on the carrier portal that differs from the live COD opens an exception; a matching declaration closes or prevents none |
| OD-5 | A version with any unknown row is never SUBMITTED, and unknown rows are not counted as not sent. When no row has succeeded and a row is unknown, the version is PARTIALLY_SUBMITTED, shown with the unknown count. PARTIALLY_SUBMITTED may become SUBMITTED when every row has SUCCEEDED |
| OD-6 | A COD change caused only by a policy counts as changed data at the File B start; the refusal is `STALE_VERSION`. The lock modes are **not decided** (NR-6) |
| OD-8 | Content: number of waiting rows, versions, oldest File B start, reason, expiry of the blocking authorization and how to lift the block; no customer data. Recipients: `shop_owner` and `shop_manager`, never an operator. Trigger: a refused import under O-40, or a grant while `MANUAL_SUBMITTING` rows exist; one open warning per shop. End: no `MANUAL_SUBMITTING` row left, or no effective authorization (then saying the import is possible) |

*Current effect:* N-3 left the immediate retries open; RT-1 decides their count and intervals. N-2 compares the live COD with `cod_sent` and `cod_accepted`; OD-4 **extends** it with the portal declaration, which still is not carrier acceptance (NR-3). OD-5 needed a migration, because the database allowed no PARTIALLY_SUBMITTED → SUBMITTED step; 0049 allows it. For OD-6 the mode of the policy heads was chosen on 2026-12-24 (`FOR SHARE`; 11.D-A7).

Not decided with these: whether a row stays FAILED_RETRYABLE after the third resend; how the outbox limit `MAX_TRIES` is kept from adding sends; which permission closes a COD exception.

## 3. Design by business area
Most of the design below is built; §3.12 says what is not, and where the code differs. Where a passage says "today" or names a line of a file, it describes the code of the day on which it was written (November and December 2026). D1.x, D2.x and D3.x numbers are used by tests and by the Phase 11 plan.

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
   - Later the two differ by changes of status, and from the start for an order made from a comment: it begins with `version` 2 and `content_version` 1, because its first line raises `version` once more in the transaction that creates it (11.D-A1).
4. **The database bumps `content_version`** (R-02); see below.

#### Confirmation
5. **Confirmation inside `DecideApproval`, atomic** (order of the steps: 11.D-A5).
   1. The batch and the version are locked and the permission is checked, as today.
   2. The policy heads `approval`, `payment_rules` and `shipping_fee` are locked `FOR SHARE`, before the first policy is read (Founder Decision R-09, head row of N-1).
   3. All checks of today run. Then the approval request is locked, as today.
   4. The orders that are to be approved are locked with one statement, by ascending `order_id` (Founder Decision R-05), with `FOR NO KEY UPDATE`. That stops every edit, payment, consolidation, erasure and submission of these orders, but not a new row that only refers to one of them, such as a carrier result. Then each order is checked:
      - `content_version` must equal the frozen `order_version`;
      - the order rebuilt from live data under the lock (`buildOrder`) must have the frozen `itemHash`, so content and money are both unchanged (Founder Decision R-07);
      - the status must be DRAFT or CONFIRMED.
   5. The decision and its `approval_items` are written, and the request is closed.
   6. The drafts among the approved orders are confirmed with one statement: `status = 'CONFIRMED'`, `version + 1`, `content_version` unchanged. If it changes fewer rows than expected, the transaction fails (a detail of STEP_11D_PLAN, step 4).
   7. The audit entries and the events are written.
   - Already-CONFIRMED orders are left as they are. That makes the step idempotent; it is the manual-confirmation case, OPEN-2.
   - Any failed check refuses the whole decision as `STALE_VERSION`; the transaction rolls back, so there is no decision, no item outcome and no confirmation.
   - This is stronger than today: a concurrent edit that commits after V-5 can no longer slip under an approval.
   - An order without any product can no longer be approved (critical exception `NO_ITEMS`; Founder Decision of 2026-12-24, §3.10).
   - The lock order is batch → version → policy heads → approval request → orders (the full order: §3.4, *Freshness*). The submission and the keeping of a late waybill lock an order before a version, but only a version that is already decided, never the one that waits for its decision. It passed with a prototype on 2026-12-23, together with LO-2 of ADR-023, and with the real code on 2026-12-25, without a deadlock (NR-6; CNF-10, CNF-14, CNF-17).
   - **Two rare cases stay** ([proof](../phase-12/STEP_11D_PROOF.md), §7), because a flow can lock one order late: the statement import, when a payment changes while the import waits for its locks; and comment processing, when an account is linked to a customer at that very moment, or when staff made the order by hand with the reference of a live order. After 11.D they can hit an approval too. PostgreSQL then ends one of the two with an error, and nothing is half stored. This was read in the code, not forced. A third one, a comment of a new buyer against a change by staff, ended with LO-1 (11.D, step 2).
6. **Event.** The approval path emits one `order.confirmed` per order that was a draft, with `{ orderId, version, decisionId, source: 'approval' }`. The worker does **not** recheck the batch for these events (11.D-A5): the decision has just compared every order under its lock, and 2,250 approved orders would otherwise mean 2,250 rechecks of the whole livestream. One audit record `order.confirmed` per order carries `decisionId`.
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
Found by reading the code on 2026-11-29. Since 11.D the test CV-07 goes through every path and checks both counters.

| Path | Writes | Order lock first | `version` | `content_version` |
|---|---|---|---|---|
| `UpdateOrder` (`use-cases.ts:143`) | address, fee, discount, `notes` | yes, `lockForChange` | +1 | +1 |
| `EnterOrderAddress` (`enter-address.ts`; added 2026-12-31, the screen to edit an order) | address, as somebody typed it; the same transaction stores it with the buyer | yes, `lockForChange`, after the customer | +1; 0 when the order has exactly this address already | the same |
| `AddOrderItem` (`use-cases.ts:167–168`) | new line, stock | yes | +1 (`bumpVersion`) | +1 |
| `UpdateOrderItem` (`use-cases.ts:196–197`) | quantity, line discount, allocation | yes | +1 | +1 |
| `RemoveOrderItem` (`use-cases.ts:226–227`) | line REMOVED | yes | +1 | +1 |
| `ConfirmOrder` (`use-cases.ts:251`) | status CONFIRMED | yes | +1 | 0 |
| `CancelOrder` (`use-cases.ts:279`) | status CANCELLED, stock released | yes | +1 | +1 |
| `CreateOrder` (`use-cases.ts:88`) | insert | — | starts at 1 | starts at 1 |
| `CommentProcessor.orderLine` (`comment-processor.ts:92–93`) | new line | yes, `ensureLiveDraft`; since 11.F part 2 (2026-12-31) all orders of the buyer in the livestream | +1 | +1; an order that the same transaction creates keeps 1 (11.D-A3) |
| `CommentProcessor.laterOrderLine` (added 2026-12-31, 11.F part 2) | insert with one line, as one more order of the buyer | yes, all orders of the buyer in the livestream; it writes only the new one | 2, after its line | keeps 1, as the same transaction creates it |
| consolidation `reallocate` (`consolidation.ts:100–123`) | allocation | yes, sorted by id | +1 per order | +1 per order |
| confirmation in `DecideApproval` (D1.5; since 11.D) | status CONFIRMED | yes | +1 | 0 |
| applying a change request (D2.6; since 11.E) | locked fields | yes | +1 | +1 |
| DSR erasure (`pg-privacy.repository.ts`) | `ship_address_enc`, `ship_phone_hmac` | yes, `FOR UPDATE NOWAIT`, after the customer (until December 2026: no) | +1 (until 11.D: not bumped) | +1 (§3.8) |
| key rotation (`pg-sealed-columns.repository.ts`; added 2026-12-24, 11.D-A3) | `ship_address_enc`: the same address under another key | no; it writes only if the row still holds the text that was read | 0 | 0, only through `orders_reseal_address` (R-02, point 9) |
| payments, reconciliation, address validation, summaries | other tables only | — | 0 | 0 |

Apart from these paths, the search of the whole repository found no `UPDATE orders`, `UPDATE order_items` or `INSERT INTO order_items` in `apps/` or `packages/`, and migrations 0001–0038 had no trigger on `orders` that changes a row of `orders` (`usage_meter_order`, 0036, only counts the usage), and none on `order_items`. The search of 2026-11-29 had missed the key rotation, because the name of the table is not written in its statement (corrected 2026-12-24, 11.D-A3). Address validation writes only `address_validation_logs`.

#### `content_version` owned by the database (R-02)
*Points 1 to 7 and 9 changed on 2026-12-24 (11.D-A1, 11.D-A3, 11.D-A4). The rule stayed; the first mechanism deadlocked, refused every new order that has lines, and stopped the key rotation. The SQL that was tested is in the appendix of the [proof](../phase-12/STEP_11D_PROOF.md).*

1. **Columns.**
   - `orders.content_version int NOT NULL` (backfilled from `version`).
   - `orders.content_tx xid8`: the transaction that counted last; NULL after the backfill.
   - `order_items.content_tx xid8`: the transaction that last changed the content of this line; NULL after the migration.
2. **The application never writes any of them.**
   - `lsc_app` loses `UPDATE` on all three: the table-wide grants (`0014_orders.sql:101`) become column lists without them.
   - The triggers also overwrite any value a statement supplies. So no build, old or new, can set them.
3. **Trigger on `orders`** (`BEFORE INSERT OR UPDATE`, row level):
   - **A new order** starts with `content_version = version` and counts as changed by the transaction that creates it.
   - **An update** counts when one of the T-6 content columns differs (being cancelled is one; opening a cancelled order again would be one too, but no path does that), or when `version` goes up and a line of this order was changed in this transaction. If `content_tx` is not yet the current transaction: `content_version = OLD + 1` and `content_tx = pg_current_xact_id()`. In every other case both columns keep their old values.
   - It refuses a changed content column unless `NEW.version > OLD.version` (the one exception is the key rotation, point 9), and it refuses a `version` that goes down. Today's `updateOrder` always bumps `version`, so the old build passes this check. The erasure statement must bump `version` (R-03).
   - **Consequence:** a line is written before `version` goes up, as every path does today. The other way round is refused at the commit (O-02).
4. **Trigger on `order_items`** (`BEFORE INSERT OR UPDATE`, row level; `lsc_app` has no `DELETE`, `0014_orders.sql:101`):
   - It locks the order first (O-04, below), and it refuses a change of `order_id`.
   - When a content column changes (`variant_id`, `sku`, `product_name`, `quantity`, `unit_price`, `line_discount`, `status`), the line notes the current transaction in its `content_tx`.
   - **It does not write to `orders`; no trigger does.** When a transaction updates a row for the second time, PostgreSQL checks all foreign keys of that row again and takes a share lock on the livestream, the customer and the address. Consolidation and comment processing hold the livestream and wait for the order: a deadlock.
5. **No double count.**
   - Only the `orders` trigger computes the increment, and `content_tx` limits it to one per order per transaction, whatever mix of order and line changes the transaction makes.
   - `bumpVersion` keeps bumping `version` only; that is the update in which the changed lines are counted.
   - Expected result: `content_version` grows by exactly 1 for every transaction that changed content (CV-11).
6. **Old build after an application rollback.** Its writes go through the same triggers, so content cannot change without `content_version` moving.
   - It compares `version` with `version`, as today.
   - When the new build reads a snapshot of the older one, it compares that number with `content_version`. For an order made from a comment after the migration the two differ from the start, and the snapshot is refused. For an order from before the migration they can be equal, and the snapshot stays valid.
   - `itemHash` compares the content itself as well, so what is sent is always exactly what was approved (R-06; CV-09, CV-12).
7. **Locks and deadlocks.**
   - The `orders` trigger takes no lock. The `order_items` trigger takes the order lock of O-04, which every item writer of today already holds (R-04).
   - The foreign-key `KEY SHARE` taken by an item insert is on an order that the transaction has locked itself.
8. **Why one counter per transaction is enough.**
   - The snapshot compares the counter and `itemHash`. Several changes in one transaction cannot be told apart by a reader anyway, because nobody sees the intermediate state.
   - What must be ruled out is a snapshot frozen inside the same transaction as a later content change (O-03).
9. **Key rotation.** It stores the same address sealed with a newer key (ADR-014). That is no change of content, so neither counter moves.
   - The function `orders_reseal_address(order, text read, new text)` is the only way to change the sealed address without a new version. It writes only if the row still holds the text that was read and the new text carries another key number.
   - This is a rule for the code, not a barrier: code that sets the marker of the function by itself gets past it. A test forbids that, and `itemHash` would still show another address. The database cannot open the sealed text: it trusts the application that the address is the same.

#### Version bump for line changes, enforced at commit (O-02)
- **The check** (changed 2026-12-24, 11.D-A2). A deferred constraint trigger on `order_items` (`AFTER INSERT OR UPDATE … DEFERRABLE INITIALLY DEFERRED`) fires for every line whose content changed. At the commit it compares transaction numbers: the `content_tx` of the order must be the one of the line. An order that cannot be read is refused too, for example because the setting of the shop was changed before the commit.
- **Result:** a transaction that changed a line must also have bumped `version`, or it cannot commit. A changed content column of the order itself is refused at once by the `orders` trigger (R-02, point 3).
- **A new order.** Its lines need no higher `version`: the order counts as changed when it is created.
- **`version_tx` is not needed any more** and is dropped from the design.
- **Why not bump `version` in the `order_items` trigger.** `bumpVersion` updates `… WHERE version = <the version read at lock time>` (`order-service.ts:126–127`, `pg-order.repository.ts` `updateOrder`). If the trigger had already bumped `version`, that update would match no row and every line change would end in a version conflict, for the old build as well. The deferred check accepts today's flow unchanged: the line write, then `bumpVersion`, then commit.
- **Remaining risk.** A session that runs `SET CONSTRAINTS ALL IMMEDIATE` makes the check run early and fail. That fails closed.
- Tests CV-17, CV-18.

#### Lock order order → item (O-04)
- **Mechanism.** A `BEFORE INSERT OR UPDATE` row trigger on `order_items` runs `SELECT 1 FROM orders WHERE tenant_id = NEW.tenant_id AND id = NEW.order_id FOR UPDATE NOWAIT`.
- **Three cases:**
  1. The transaction already holds the order lock (every path of today, R-04). PostgreSQL grants a lock the transaction already holds without waiting, so nothing changes.
  2. Nobody holds it. The writer acquires it, so the order is locked before the item row is written.
  3. Another transaction holds it. `NOWAIT` raises `55P03 lock_not_available` instead of waiting, and the write is refused. It is retryable and fails closed.
- **Why this cannot deadlock.** A deadlock needs a cycle of transactions that each *wait*. With `NOWAIT` the order lock is never waited for from inside an item write. So no such wait can be part of a cycle: an item writer that holds item rows can never block on an order. That is the PostgreSQL rule for `NOWAIT`: "the statement reports an error, rather than waiting, if a selected row cannot be locked immediately".
- **Why not a trigger that waits.** `FOR UPDATE` without `NOWAIT` would wait while holding the item row, which is exactly the inverted order. (Since 11.D-A1 no trigger updates the order, and this lock and the note of R-02 point 4 are one trigger.)
- **Cost.** In case 3 the writer gets an error instead of waiting. A path that forgot `lockForChange` fails visibly under concurrency instead of deadlocking. Every correct path is unaffected.
- **Not covered.** Writers of `product_variants` and `stock_reservations`. The order → variant order stays an application rule, checked by CNF-21.
- **Tested** by CV-19, CNF-21 and CNF-22.

#### Lock order between orders (R-05)
- Rule: a transaction that locks several orders locks them by ascending `order_id`, after the livestream, batch, version, policy head and approval request locks it needs, in that order (11.D-A5).
- Flows that lock several orders:
  - `reallocate` (`consolidation.ts:99–100`, already sorted);
  - the confirmation in `DecideApproval` (D1.5);
  - the statement import (R-08);
  - the import of carrier results, which writes its rows by ascending `order_id` (added 2026-12-24, 11.D-A5; built in PR #150, EXP-19).
- Comment processing (X-2): before it writes any order or stock, it locks the existing orders it is going to write, by ascending `order_id`, still under the livestream lock. Orders it creates in the same transaction are not visible to others and need no ordering. Consolidation processes pending comments and then reallocates across orders, so it locks all existing orders of the livestream at its start. Proof: CNF-24 (O-12).
- Today's lock order is livestream → comments → order → variant → items and reservations; every path that writes lines locks the order first (code inspection, R-04).

#### Migration and compatibility (R-06)
- Order of the steps: add the column, backfill, `SET NOT NULL` and `CHECK (content_version >= 1)`, then create the triggers. Each migration file runs in one transaction and is forward-only.
- **A previous API build on the new schema** works as it does today (CV-09; changed 2026-12-24, 11.D-A4), if two of its statements were changed one release earlier: the erasure raises `version` (R-03), and the key rotation writes through `orders_reseal_address`. Without that the database refuses both.
- **It must not run beside the new build.** Its worker sees the higher `version` of a confirmed order and marks the approved batch as stale. So the API and the worker are stopped for this migration; a rolling deployment is not possible.

#### Recheck under the lock (R-07)
- `DecideApproval` locks the policy heads (R-09) and then the approved orders (R-05), both before the decision is written (D1.5; 11.D-A5, 11.D-A6).
- It then rebuilds each approved order with `SnapshotBuilder.buildOrder`. It requires `itemHash` equal to the frozen one and `content_version` equal to the frozen `order_version`.
- Any difference refuses the whole decision as `STALE_VERSION`; nothing is written. Orders the decision rejects are not locked. A change to them is caught by the existing recheck.

### 3.2 Payments, COD and policies
| ID | Founder Decision |
|---|---|
| R-08 | **I1.** The statement import locks the orders concerned, by ascending `order_id`, before it records or verifies any payment. No statement-import path may skip the order lock |
| R-09 | **PL1.** The policy records are locked during the decision. The orders whose COD a policy change affects are identified and checked. A policy change can never alter the COD of an order already submitted to the carrier without an exception being created |
| R-10 | **S1.** The submission holds the order `FOR SHARE` until the REQUESTING row is written. Every payment write path is verified to take a compatible lock. A payment that arrives after REQUESTING is handled explicitly |

**Founder criteria for O-06 and O-07** (O-06: built in 11.D, migration 0062; O-07: built in part in 11.B.11, migration 0051):
- **O-06.**
  - `PolicyReader` must never fall back to the defaults silently when the active policy cannot be determined because of a concurrent update.
  - The defaults stay allowed only when the key has never had an approved version.
  - A transient "no active row" must end in a retry or an error, never in the defaults.
  - Tests CNF-19 and CNF-23.
  - *Current effect:* N-1 chooses the mechanism. Under the head-row lock a key with an approved history and no `ACTIVE` version is an error.
- **O-07.**
  - `CheckPostSubmissionChange` must consider every live carrier row of the order: REQUESTING, SUCCEEDED, FAILED_RETRYABLE, UNKNOWN_NEEDS_RECONCILIATION, MANUAL_RECONCILIATION and MANUAL_SUBMITTING. It must not depend on a shipment having been created.
  - It compares the live COD with `cod_sent`, and with `cod_accepted` once known.
  - Tests CNF-20 and ONE-25.
  - *Current effect:* N-2 chooses where the check reads and writes, and what triggers it.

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
- `DecideApproval`, the submission transaction and the start of a File B lock the head rows of the policies they read, not the policy versions (11.D-A6, 11.D-A7). Activation then waits for them, and they wait for an activation in progress.
- A lock on `WHERE status = 'ACTIVE'` is not enough (O-06). N-1 chooses a head row.
- The orders a COD-changing activation affects are identified (open orders and carrier-locked orders). For every carrier-locked order whose live COD now differs from the COD sent, an exception is opened. Since 11.B.11 the check covers every live carrier row, with or without a shipment (O-07).

**Head row (N-1; design completed 2026-12-24, 11.D-A6; built in 11.D, migration 0062, table `policy_heads`):**
- One row per (tenant, policy key), present also for a key never approved; existing and new tenants both need it.
- Decision, submission and activation lock it; the readers then read the `ACTIVE` version in a new statement. A statement that locks the head row and reads the version in one go could read from the older snapshot.
- **Which heads.** The decision: `approval`, `payment_rules` and `shipping_fee`. The submission and the start of a File B: `payment_rules` and `shipping_fee`. With LO-1, every transaction that can create an order takes these two first ([ADR-023](ADR-023-audit-entries-last.md) §2).
- **Position:** after the version, before the approval request and the orders (§3.4, *Freshness*).
- **Modes:** `FOR SHARE` for the readers. Approving a policy locks the head of its key with `FOR NO KEY UPDATE` and reads the proposal after that.
- **Bound of the wait of an activation:** 3 s for the whole locking statement (`statement_timeout`), then `409 POLICY_BUSY`. Nothing is changed and the call can be repeated. `lock_timeout` is not enough: PostgreSQL starts that clock again for every single wait, and a share lock passes a waiting stronger one. With readers that took turns, an activation with a `lock_timeout` of 3 s was still waiting after 120 s.
- **NR-6:** this order passed with a prototype on 2026-12-23, together with LO-2 of ADR-023. CNF-19, CNF-23 and CNF-26 … CNF-30 passed with the real code on 2026-12-24 and 2026-12-25.

**Post-submission check (N-2; built in part in 11.B.11, migration 0051):**
- Since 11.B.11 a policy change runs the check for every order with a live carrier row (the handler of `policy.activated`), and the check reads every live row, also one without a shipment. An exception is opened once for the same values, resolved ones included: on a carrier row by the live COD, the COD sent and the COD accepted, on a shipment by the live COD. So a value that comes back opens no new exception until OD-4 is built.
- Exceptions therefore appear after the activation commits, not inside it. N-2 accepts the outbox; R-09 is met only once the event or the sweep has run. The sweep interval is not decided, and no sweep is built.
- NR-3: the portal COD declared or observed by staff is separate data; it never overwrites `cod_sent` or `cod_accepted` and is not carrier acceptance. Closing, reopening and the use of the portal value are decided (OD-4), but not built; the number itself is kept with a change request since 11.E (§3.12).
- Payment review with an unchanged COD: record the event and assess the risk separately. Where it is recorded, who assesses it and whether delivery is held are open.

#### Payment against submission (R-10)
- **Lock order of the submission transaction** (amended 2026-12-11, 11.B.10; the earlier hypothesis put the carrier result row first; the policy heads added 2026-12-24, 11.D-A7):
  1. the policy heads `payment_rules` and `shipping_fee` `FOR SHARE` (built with 11.D);
  2. the order `FOR SHARE` (`SubmissionGate.lockOrderShared`, taken as soon as the approval facts name the order);
  3. the carrier result row (`forExportItem … FOR UPDATE`);
  4. `stillFresh`;
  5. the REQUESTING insert, then commit.
  - **Why the order comes before the carrier row:** it is the rank of Round 27 (orders by id, then carrier rows by id), which the File B start and the resolution already follow. A submission that took the carrier row first and the order second would invert that order against them.
  - **The start of a File B** locks the same two heads instead of the policy rows (11.D-A7).
  - **Implemented in 11.B.10.** Before it, the API submission took no order lock at all: a payment, an edit or an import could change the order between `stillFresh` and the REQUESTING insert.
  - **The statement import (11.B.10):** the auto-verifying path used to lock the payment first and reach the order only at the end (`saveSummary`). A line that may verify its payment now locks the order first, before `setMatch` points the item at the payment (that foreign key takes a share lock on the payment row). The other writers already locked the order first.
  - The import also locks the order before inserting a payment it creates for a line (the insert takes a key share on the order row).
  - **Two statement imports that touch the same orders in a different line order** deadlocked (found by the ONE-18 test, 2026-12-18). Fixed: an import inserts its items in line-key order, then locks every order a line names by its reference, by id, before any payment row. A line matched by amount and time waits on its order before its payment, because the item's foreign key to the order is checked before the one to the payment (0018). Text updated with the founder's permission of 2026-12-18.
  - **Not covered:** an import line that only proposes (it changes no money, and it was not shown whether it waits: `setMatch` and the end-of-import summary refresh still touch the payment and the order); a File B start against an API submission of the same version (unreachable today: the channel is claimed first and File B refuses `VERSION_CHANNEL_API` before it locks the orders).
- **Payment writers:** all of them take `FOR UPDATE` on the order (after R-08). `FOR UPDATE` conflicts with `FOR SHARE`, so they wait until the REQUESTING row is committed. Order edits wait too.
- **A payment after REQUESTING:**
  - The row ends SUCCEEDED: an exception (O-07).
  - The row ends FAILED_RETRYABLE: the retry runs `stillFresh` again (`stillFresh` comes before `restart` in `SubmitApprovedItem.plan`), so it is refused `STALE_ITEM` and never resent. With W-1, a row is FAILED_RETRYABLE only when no earlier send may have been accepted; a refusal here leaves it live and locked, and how it is then closed is O-08 (decided 2026-12-17: amendment C-1 … C-4, the row is closed FAILED_FINAL when the evidence allows).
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
   - *Current effect:* since the amendment of 2026-12-21 (K-2, §3.6), an order with an adoption of a late waybill is carrier-locked too. Since 2026-12-24 an order with an OPEN hold is as well, and no change request of it can be made or approved until the hold is decided (11.E-B2).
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
   - The refusal is `409 ORDER_LOCKED_AFTER_SUBMISSION`. `ResolveReviewItem` answers `409 REVIEW_AFTER_SUBMISSION` instead, as point 7 says (11.E-B14).
   - One exception: `CancelOrder` stays possible once the carrier itself has reported that the parcel came back or was cancelled, under the conditions of 11.E-B5 (no money held, no other parcel of the order moving, neither a hold nor a request open).
   - Per OPEN-4 the locked content is exactly the `content_version` content of D1.1, `notes` included.
5. **Payments are not locked** (one exception while a cancellation is pending, U-1, below). Money may arrive or be refunded after shipping. `CheckPostSubmissionChange` is reused as it is, and is also run after `policy.activated` for carrier-locked orders.

#### Change requests and review items
6. **Change requests.**
   - **Table.** A new tenant table `order_change_requests`:
     - kinds `CHANGE` and `CANCEL_AFTER_SUBMISSION` (OPEN-7);
     - `requested_by`, `reason`;
     - `before`: the locked fields, the frozen export item id, its `item_hash` and the carrier result's `cod_sent` and waybill;
     - `proposed`;
     - name, phone, address line and notes in `before` and `proposed` are sealed like in the order (11.E-B11);
     - `status`: REQUESTED → APPROVED | REJECTED | WITHDRAWN, and APPROVED → APPLIED | FAILED (withdrawing: 11.E-B1);
     - `decided_by`, `decided_at`, `decision_note`, `applied_at`;
     - `carrier_portal_outcome` and `carrier_portal_recorded_by/at` (OPEN-6): the latest outcome. Every recorded outcome is a row of its own in an append-only table (11.E-B10); the values are those of 11.E-B12.
     - It follows every tenant rule: `tenant_id`, `UNIQUE (tenant_id, id)`, composite FKs, RLS, grants, test classification. It has `CHECK (decided_by <> requested_by)` and at most one open request per order.
   - **Who.** Requesting needs `orders.manage`. Deciding needs the new privileged `orders.change_request.approve` (OPEN-5): TOTP is required by the existing privileged-permission rule (`authenticate-request.ts:50`), and requester ≠ approver. Withdrawing a request and recording the outcome on the portal need `orders.manage` (11.E-B1, 11.E-B12).
   - **Applying.**
     - Applying happens in the approver's transaction, through the order service with an explicit, audited lock exemption.
     - It bumps `version` and `content_version`.
     - It never rewrites `order_export_items`, `approval_items`, `carrier_batch_results` or `shipments`, so the comparison with what the carrier holds stays possible. One exception: after a sending that failed for certain, it closes the carrier row (11.E-B3).
     - `CheckPostSubmissionChange` opens `POST_SUBMISSION_FINANCIAL_CHANGE` when the COD moved.
     - The carrier is not called (OPEN-6). Staff update the carrier portal and record the outcome on the request.
     - A cancellation follows its own sequence below (T-9).
   - **Unknown outcome.** A request is refused with `409 CARRIER_OUTCOME_UNKNOWN` while the order's live row is REQUESTING, UNKNOWN_NEEDS_RECONCILIATION, MANUAL_RECONCILIATION or MANUAL_SUBMITTING (the last two: 11.E-B7).
   - **Nothing is sent while a request is open** (`CHANGE_REQUEST_OPEN`), and a refused retry does not close its failed row meanwhile (11.E-B8).
   - **What a change may contain** depends on the parcel. It never adds goods and never removes the last product; a part that the carrier did not carry out can be undone by another request (11.E-B9).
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
| 3a | **Succeeded, before pickup:** only with evidence of the carrier's confirmation does the shipment become CANCELLED; the carrier result row stays SUCCEEDED; the order stays carrier-locked. The carrier's own report `CANCELLED` is such a confirmation and needs no file (11.E-B13) |
| 3b | **Refused, failed or not supported:** the request ends as failed; nothing else changes |
| 3c | **UNKNOWN:** not success; followed up until it becomes 3a, 3b or 3d |
| 3d | **Confirmed only after pickup (U-3):** cancellation counts as not possible; the request ends as failed; result and evidence stored; shipment and order unchanged; no refund through this flow. A parcel that moves after a person recorded its cancellation: 11.E-B4 |
| 4 | After 3a, money held: the refund is recorded and verified |
| 5 | After the refund is complete (or at once when no money is held), the order becomes CANCELLED and reserved stock is released |

- **A sending that failed for certain** leaves nothing to do on the portal: 11.E-B3 replaces steps 2 to 3d.
- **When the shop keeps the money,** the order cannot become CANCELLED. A person then ends the approved request with `MONEY_KEPT` (11.E-B12); the order stays as it is.
- **Refunds while pending or UNKNOWN (U-1):** LSC refuses to record any refund of the order, whatever its reason (U-4; a `REVERSAL` counts as a refund, 11.E-B15), from the moment the cancel request exists until it fails or the shipment is CANCELLED. This is an exception to D2.5 ("payments are not locked"). LSC records money; it cannot stop a transfer made outside it. A refund recorded before the request and not yet verified cannot be verified in the same window (U-5); rejecting it stays possible. The window ends when the shipment is CANCELLED or the request fails, not later: U-1 needs refunds to be verified before the order becomes CANCELLED.
  - *Current effect (2026-12-24):* the shipment here is the parcel that counts (§3.10). The window also ends when the request is rejected or withdrawn (11.E-B1), and when the parcel came back (11.E-B6). After a sending that failed for certain there is no parcel, so it ends with the approval of the request: by 11.E-B3 the order may only be cancelled after the refund. These ends are spelled out in STEP_11E_PLAN §5, E2 point 6. The refusal is `409 REFUND_BLOCKED_BY_CANCELLATION`.
  - *Current effect (2026-12-29):* "not later" speaks of the parcel that counts. While the order has an open hold, or another parcel of it is moving, every refund stays refused, whatever the state of the parcel that counts (11.E-B16).
- Step 5 comes after step 4 because cancellation is refused while an order holds money (FR-ORD-4).
- **Returns** are outside Phase 11. One small exception: for a parcel without tracking, an approved cancel request can also record that the parcel came back (11.E-B6).
- An automated cancel may be added later only for an adapter whose capability has been verified (C-1).
- **Shipment states:** the database allows CANCELLED only from CREATED or PICKUP_PENDING (`0029_shipments.sql`, `shipment_transition_allowed`), which matches U-3. Design point: LSC's tracking can lag the carrier, so the evidence must be checked for a pickup, and a later pickup event on a CANCELLED shipment must raise an exception rather than be dropped. *Current effect:* 11.E-B4 goes further. When a person recorded the cancellation, the parcel also takes the state that the carrier reports.

#### Review item after submission (T-11)
- The exception is a **record of its own**, written once and never changed: who, when, why, the review item, the livestream, the buyer's first order of it with its content version, and the new order. Nobody approves the record (Founder Decision of 2026-12-29). The words of the reason stand in the review item that the record names, so that an erasure of the buyer can empty them. The record does not modify the shipped order.
- The added goods form a new, independent order, linked to the original order, the livestream and the source review item. It needs its own approval and dispatch; nothing is approved or sent automatically.
- The same is possible when the buyer's order of this livestream was **cancelled** (Founder Decision of 2026-12-29).
- **Later comments** of the buyer go into their newest order of this livestream that takes them by point 7. Only a person can open one more order, and only when none of the buyer's orders takes the goods. (A technical choice for 11.F, not part of the Founder Decision: [STEP_11F2_PLAN](../phase-12/STEP_11F2_PLAN.md) §5.3.)
- **Built on 2026-12-31 in part 2 of 11.F** (migration 0067, table `later_orders`; `newOrder` with `CREATE_ITEM` in `ResolveReviewItem`). What it does in detail: [ORDER_APPROVAL_WORKFLOW](../ORDER_APPROVAL_WORKFLOW.md) §8h. Tests: CHG-13, CHG-35 to CHG-39, LCK-20 and LCK-21.

#### UNKNOWN rows (X-6, Y-1, Y-2)
- A row in UNKNOWN_NEEDS_RECONCILIATION only queries the carrier by client code. It is never resent.
- **FOUND:** SUCCEEDED, as today.
- **ABSENT with sufficient evidence:** FAILED_RETRYABLE (Y-1). **ABSENT without it:** MANUAL_RECONCILIATION.
- **Lookup failed or unavailable:** the first failure keeps UNKNOWN and lookups continue on a retry schedule; past the operational threshold, MANUAL_RECONCILIATION (Y-2). Never FAILED_FINAL because attempts ran out.
- **Lookup not supported by the adapter:** MANUAL_RECONCILIATION, as today.
- `ResolveCarrierOutcome` does not act on UNKNOWN.

**Lookup schedule (N-3; provisional; built in 11.B.8b, migration 0049; switched on nowhere).**
- The row holds the schedule; a periodic job claims due rows under a lease that expires and can be reclaimed. The job only looks up.
- 30 s, 2 min, 10 min, 30 min, 1 h, then hourly, counted from `uncertain_at`. After an interruption that missed slots there is one catch-up lookup, then the next future slot (NR-1).
- 24 hours after the immutable `uncertain_at` of the first uncertain result, a row still unverified moves to MANUAL_RECONCILIATION, whatever the count. After a new send the threshold is not applied before at least one lookup of that send; Y-2 and Z-1 apply and there is no two-error limit (NR-2). The first lookup of a new send is made 30 seconds after it (OD-2); if it fails after the threshold, one more scheduled lookup is made first (OD-1). Nothing is resent from there automatically.
- A dispatch round ends without waiting for the schedule. There is no new version status: the state of a round is determined from each dispatch row, with UNKNOWN distinct from not sent (NR-4). A version with an unknown row is never SUBMITTED; with no success it is PARTIALLY_SUBMITTED; it may become SUBMITTED when every row has SUCCEEDED (OD-5, migration 0049).
- Consequence of Y-1: an ABSENT without sufficient evidence moves the row to MANUAL_RECONCILIATION at once, so for a carrier without a verified E-4 the schedule in effect covers lookup errors only (OD-3: Y-1 is kept).
- Chosen with 11.B.8b: a lease of 2 minutes, and a run every 30 seconds where the schedule is switched on. A row whose account or adapter cannot be used is put off by an hour each time (§3.12, difference 1).

**Evidence criteria for ABSENT (Y-1; made binding by Z-1; all must hold):**

| # | Criterion |
|---|---|
| E-1 | The lookup went to the same carrier and the same shipping account as the submission |
| E-2 | It asked for exactly the client order code that was sent |
| E-3 | The answer is an explicit, well-formed "no such order" |
| E-4 | The adapter declares, and it has been verified for that carrier, that this answer proves the request was not accepted, allowing for delayed visibility (O-09) |
| E-5 | The client code belongs to this export item only and cannot have been used for another order |

**Not sufficient, so MANUAL_RECONCILIATION:** a timeout, error, permission failure, empty, partial or malformed answer; an answer from another account; an adapter without the verified declaration of E-4; an answer inside the carrier's visibility delay; any doubt about the code. No real carrier has a verified declaration. The simulator carries one since 11.B.8a: its "no such order" is exact and comes at once, and production refuses the simulator.

**Retry parameters (decided, provisional).** The lookup schedule and threshold of UNKNOWN are chosen provisionally (N-3); they are built and tested (11.B.8b). Immediate retries: at most three resends, at 30 s, 2 min and 10 min (RT-1); not built, because no adapter declares an error after which a row may be sent again at once. A round does not wait for an UNKNOWN row (NR-4), and "retry failed" no longer picks one. An item that ends a try as FAILED_RETRYABLE, REQUESTING or `IN_PROGRESS` is tried again by the outbox with backoff, up to `MAX_TRIES = 5` (`dispatch.ts`). That number is existing code, **not** a founder decision.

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

**Built in 11.B.8a and 11.B.8b** (migrations 0048 and 0049). Until then the code sent again after any ABSENT answer and after a retryable 5xx without a lookup, and it had no threshold. The tests SHP-01 and SHP-02 and `INTEGRATION_SPECIFICATION` changed with it.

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
- **Constraints changed in migration 0046.** `CHECK (source = 'API' OR status = 'SUCCEEDED')` (`0030:12`) became `source = 'API' OR status IN ('SUCCEEDED', 'MANUAL_SUBMITTING', 'FAILED_FINAL')`. The status list (`0027:16`) gained `MANUAL_SUBMITTING`. The waybill CHECK (`0027:38`) is unchanged.
- **Placeholder rows are also live carrier rows** for the lock (D2.1) and for CheckPostSubmissionChange (O-07).
- **Import blocked by O-40 (MT-1):** the rows stay `MANUAL_SUBMITTING`, are not cancelled, failed or resent, and an operational warning shows them. After the authorization ends, the import still has to pass every other check. The warning is described in OD-8 and is not built (ONE-72).
- **Late result (OD-7; built in 11.B.7, migration 0047):** a placeholder row is completed through its own path, whether or not its version is still current, STALE or SUPERSEDED. The path only updates that row, locks it, and moves it out of `MANUAL_SUBMITTING` once; a line without a placeholder goes to review. Version status and approval stay as they are. The item was approved when the placeholder was written (`EXCEL_EXPORT_SPECIFICATION` §7). Two limits: a file already recorded without a match cannot be imported again (`FILE_ALREADY_IMPORTED`), and the web page imports only into the current version of a batch; an older one needs the API.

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
- The migration is one transaction, so the index is built without `CONCURRENTLY` and blocks writes to `carrier_batch_results` while it runs. That is acceptable at the current size. On a copy with made-up data the migration took 214 to 451 ms (ONE-06, 2026-12-18, on a local machine). On staging it ran on an empty database (2027-01-01), so there is no time with data from there.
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
This is the target design (R-13). It is built (11.B.3 … 11.B.9) and switched off. It is switched on only as O-30 allows (§3.7).

| ID | Founder Decision |
|---|---|
| R-13 (File B / API) | **MP1, plus MP2 controls when a user records the start of a manual File B submission.** API and File B can never be mixed in one version. LSC never assumes that File B was uploaded |
| O-18 | A fresh TOTP verification at the moment of each action is required for "start manual File B submission" and for `ResolveCarrierOutcome`. `totp_enabled = true` or enrolment is not enough. It is checked on the server, bound to the user, the tenant and the action. No TOTP code or secret is logged. If step-up authentication does not exist, it is a prerequisite of both actions; a check in the user interface only is not acceptable |
| O-23 | A TOTP time step is used once only, across the whole system, shared by login and step-up. A code used to log in cannot be used for a privileged action in the same time step. Requirements: replay protection on the server; two concurrent requests with the same code handled safely; no TOTP code in logs or audit; the code and the secret are never stored, `users.totp_last_used_step` is what is stored for replay, and the step-up challenges and failed-attempt records are stored as section 3.4 says (O-22 design, round 18); concurrency tests and tests of one code used for two purposes |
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
- **Freshness (NR-5):** the start locks the policy head and the orders concerned, re-checks validity and freshness, and refuses if order data changed. The locks end at the commit of the start; none is held during the download or the portal work. A COD change caused only by a policy counts as changed data, and the refusal is `STALE_VERSION` (OD-6). The start takes the policy heads with `FOR SHARE` (11.D-A7). **The global rank order** for every flow: challenge row, `users` row, tenant role lock shared or exclusive, `tenant_members`, batch row, version, policy heads, approval request, orders by id, hold, carrier rows by id, audit lock last. It was set in `docs/phase-11/O22_STEP_UP_DESIGN.md` Round 27 BP by Claude under the founder's delegation, and completed on 2026-12-24 with the version, the approval request and the hold (11.D-A5). It passed with a prototype, and with the real code (OD-6; NR-6): STP-08 on 2026-12-12, with limits, and CNF-30 on 2026-12-25.
- **Refusals:** `FILE_B_NOT_ELIGIBLE`, `ROLE_CONFLICT`, `STEP_UP_REQUIRED`, `SEPARATION_OF_DUTIES`, `NO_ELIGIBLE_SUBMITTER`; audited as `carrier.file_b_start_refused` in a separate transaction. A rolled-back action does not consume the TOTP step. No channel and no placeholder row is written.
- **Database backstop:** the write that sets `FILE_B` and the placeholder rows is refused for the generator or any decider of the batch.
- **History:** triggers refuse `UPDATE`, `DELETE` and `TRUNCATE` on `approval_decisions`, `approval_items` and `approval_invalidations` (migration 0044; their test, ONE-44, is not written).
- **Staffing:** the starter is never someone who decided on the batch, nor the version's creator when one exists; the later resolver must also differ from the starter (O-13).
- Lock order between these locks is part of the proof (O-28).
- The transition import has no start step, so none of this applies to it.

#### Step-up TOTP (O-18, O-22, O-23)
- **Prerequisite:** server-side step-up authentication (O-22). Both actions may be implemented only after it exists and its tests pass.
- **Mechanism (design decided by the founder: option 1 in the form of D1; `docs/phase-11/O22_STEP_UP_DESIGN.md`, Round 18, 2026-12-06; the open points decided in Round 19 and checked against the code in Rounds 20 and 21; the protected actions, the columns, the check of the code and the window start decided in Rounds 24 to 26; built in 11.B.3, migration 0043).** It replaces the earlier proposal of a single request with no token, which is kept in the git history:
  - **Two requests.** The first request issues a **challenge**: a row in a new persistent table, bound to the actor, the tenant, the permission, the order or shipment and the action; TTL 5 minutes; one use; at most 5 verification attempts per challenge. The table is `step_up_challenges` (migration 0043). The second request carries the TOTP code and the challenge identifier.
  - **One transaction (D1, R4).** In the second request, the check of the code, the consumption of the challenge and the protected database mutation happen **in one transaction**. There is no verified-but-unused proof waiting. For an action with an external side effect, a durable operation or outbox record is written in the same transaction and processed asynchronously.
  - **Limits (D2, D3, D4).** At most 5 failed step-ups per actor per tenant in a rolling 15 minutes, in addition to the 5 attempts per challenge; at most 3 newly issued challenges per `(actor_id, tenant_id, step_up_policy_id)` in a rolling 15 minutes (reusing an unexpired challenge for the same binding does not count). The quota is **per protected action**: each protected action has its own `step_up_policy_id`, so two different actions do not share it, while different protected orders under the same action do (O22_STEP_UP_DESIGN.md, Round 19). A table of failed verifications is the source of truth; the existing rate limiter may be a secondary layer with an independent namespace. **No counter, bucket or lockout state is shared with login MFA.** Exceeding a limit locks only the step-up concerned, never the whole login.
  - **Policy (D8).** The limits and TTL are version-controlled code constants (R5), not a mutable table; a policy version identifier is recorded with each challenge.
  - A wrong code refuses the action with `401 STEP_UP_REQUIRED`. A consumed step refuses a replay. A rolled-back action also rolls back the step consumption and the challenge consumption, so the same code can be retried; **a failed verification is nevertheless recorded and counted although the request is refused (Round 19, decided by the founder):**
  - **Commit path.** The code is checked **before** the protected mutation, in the same transaction. If it is wrong, the record of the failed verification and the `attempt_count` increment are written together with the audit event, the transaction **commits**, and only then is the request refused with `401 STEP_UP_REQUIRED`. The mutation has not run, so nothing is rolled back. The use case therefore **returns** a result (`refused`) from the transaction callback and throws outside it; it must not throw inside it on a wrong code. A second transaction opened after a rollback is rejected, because a process that dies between the two would lose the record. `TransactionRunner` needs no change for this (Round 20).
  - **Serialisation per actor.** The counts and the issuing of challenges are serialised by a `SELECT … FOR NO KEY UPDATE` on the acting user's own `users` row (until 2026-12-24: `FOR UPDATE`; 11.D-A10, LO-2 of [ADR-023](ADR-023-audit-entries-last.md)). One step-up of a person still runs at a time; a row that only refers to this person no longer waits. Issuing a challenge (first request) has no challenge row yet and locks the `users` row only; verification (second request) locks the challenge row first, then the `users` row (D6). Advisory locks for this purpose are rejected, so that no new lock class enters the proof of STP-08.
  - **`step_up_policy_id`** is the identifier of the step-up policy, a constant of the code policy (D8); it is not the tenant automation-policy table (`automation_policy`). The policy version is a separate field on each challenge.
  - **Protected actions (Round 25).** Exactly three, each a code constant (D8): `file_b_start` (start manual File B submission, O-18 and O-37), `carrier_outcome_resolve` (`ResolveCarrierOutcome`, permission `carrier.reconciliation.resolve`, O-18) and, from the amendment of 2026-12-07 (A-6), `shipment_hold_resolve` (the hold resolution, permission `shipments.reconciliation.resolve`). A new protected action needs its own constant and a change of this section.
  - **The check of the code does not use the login counter (Round 24).** The step-up check reuses the verification part of `TotpChecker` (opening the secret, `verifyTotp`, `consumeTotpStep`) **without** the counter `mfa:<userId>` of `TotpChecker.check` (5 wrong codes per 15 minutes, shared by login MFA and enrolment, outside the database and not atomic: peek and hit are two calls, read in Round 23). Failures of step-up are counted only in the table of failed verifications. In the code this is a method of its own, `TotpChecker.verifyAndConsume`.
  - **Window start of the quota refusal audit (Round 26, option B).** The column `quota_refusal_audited_at` on the latest challenge row of the binding `(actor_user_id, tenant_id, step_up_policy_id)` holds the time of the last audited quota refusal. On a quota refusal, under the `users` lock and inside the commit-then-refuse transaction, the use case audits `auth.step_up.quota_exceeded` and sets the column only if it is empty or older than 15 minutes; otherwise it refuses without auditing. `audit_logs` is not read for this and gets no new index.
  - **Enrolment route limit (Round 24; outside step-up; changed 2026-12-07).** `mfa/enroll` and `mfa/activate` are each limited to 30 calls per 60 seconds **per authenticated user**, not per client IP: the web BFF calls the API from one address, so a per-IP limit would be global (founder decision 2026-12-07). The check is in the use cases (`mfa-enrollment.ts`); the per-user TOTP counter stays as it is. Implemented and tested (STP-10).
- **Binding:**
  - User: the code is checked against the authenticated user's own secret.
  - Tenant and action: the challenge is bound to one actor, tenant, permission, target and action, and is used once, so it cannot be used for another action, target or tenant. The challenge is not a token that carries a verification: the code is checked only in the transaction of the action (D1).
  - The audit record of the action carries `stepUp: { method: 'totp', step: <time step number> }`, never the code.
- **Idempotency:** a replay with the same Idempotency-Key returns the first answer and performs nothing again, so it needs no new challenge and no new code (STP-05).
- **Not acceptable:** a check in the web client only. The BFF passes the code through; the API decides.

One use per time step:
- **Unchanged (D5):** the replay rule of `consumeTotpStep`: the replay state is **shared** by login, enrolment and step-up, so a step consumed by one cannot be used by another. Only the counters and the lockout state of step-up are separate from login MFA.
- **Additions (built in 11.B.3):**
  - step-up runs first in the action transaction (O-28); the lock order is the challenge row, then the `users` row (`consumeTotpStep` and the serialisation lock above), then the tenant locks (D6), and **last the per-tenant audit lock** (`pg_advisory_xact_lock('audit:' || tenant_id)`, taken by the audit trigger on every audited write; read in Round 21). This holds only if nothing writes an audit record before the step-up in the same transaction, because login takes the `users` row before the audit lock. STP-08 shows this order, with the limits that its row names; the shared tenant role lock of O-21 comes right after the step-up;
  - the audit of a privileged action records `stepUp: { method: 'totp' }` and the step number;
  - wrong-code responses never reveal whether the code was valid but already used. Both answer `401 STEP_UP_REQUIRED`;
  - audit events (names of Round 19, emitted since 11.B.3; `docs/EVENT_CATALOG.md` section 5.2): `auth.step_up.challenge_issued`, `auth.step_up.verification_failed` and `auth.step_up.quota_exceeded`; for an exceeded quota only the first refusal in each rolling 15-minute window is audited, so that refused requests cannot fill the audit log; the window is tracked by `quota_refusal_audited_at` (above).
- **Never stored:** the code and the secret. **Stored for replay:** `users.totp_last_used_step` (unchanged). **Stored for step-up (D1, D4):** the challenge rows (`step_up_challenges`) and the records of failed verifications (`step_up_failed_verifications`), both built in migration 0043. Columns decided in Rounds 25 and 26: the challenge table has `id`, `tenant_id`, `actor_user_id`, `step_up_policy_id`, `policy_version`, `permission`, `target_type`, `target_id`, `action`, `attempt_count` (default 0), `issued_at`, `expires_at`, `consumed_at`, `correlation_id` and `quota_refusal_audited_at`; the table of failed verifications has `id`, `tenant_id`, `actor_user_id`, `challenge_id`, `step_up_policy_id`, `occurred_at`, `reason_code` and `correlation_id`. The table of failed verifications holds **failures only** (a success is recorded by the consumption time of the challenge and by `audit_logs`), is **append-only** (no update, no delete), and has the **same lifecycle as `audit_logs`**: audit records are never deleted, so no purge job exists for it; its growth is bounded by the limit of 5 failed step-ups per actor per tenant per 15 minutes.

### 3.5 Resolving carrier outcomes
| ID | Founder Decision |
|---|---|
| R-13 (MANUAL_RECONCILIATION) | **MR2.** A dedicated use case with a special permission resolves it, with evidence, the resolver, a reason, the outcome and an audit record. A change request never unlocks an order by itself |
| O-13 | A new permission `carrier.reconciliation.resolve`, privileged (2FA required). The resolver must differ from the user who started the submission and from the user who created the reconciliation request **Amended 2026-12-07 by the founder (option A): see "Amendment of 2026-12-07" in §3.6.** |
| O-17 | Only `shop_owner` and `shop_manager` members are eligible to be assigned `carrier_reconciliation_resolver`. It is never assigned automatically. The O-13 separation of duties stays: the resolver differs from the result's creator, the dispatch requesters, the File B starter and the reconciliation requester. If no eligible person exists, the action is refused; there is no bypass **Amended 2026-12-07 by the founder (option A): see "Amendment of 2026-12-07" in §3.6.** |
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
- **Operator view:** the case is shown as `AWAITING_INDEPENDENT_RESOLVER` and logged as a known operational limit. (Built in 13a: `GET /carrier-results/:id/resolution-status`, read only, `awaitingIndependentResolver`, a warn log when true.)
- **Future work:** the controlled exception process is a separate, future ADR, not part of Phase 11. Neither operator permissions nor any cross-tenant path may be used for it.

### 3.6 Roles and permissions
No migration and no code gives one of the dedicated roles of this section to anybody: a person grants it (O-20). One permission went to ordinary roles, `shipments.reconciliation.report_late_success` to `shop_owner` and `shop_manager` (H-1).

| ID | Founder Decision |
|---|---|
| O-10 | A new permission `batches.submit_file_b`, privileged (2FA required), granted by default only to `shop_owner` and `shop_manager` |
| O-15 | Existing tenants get two new system roles, each with the minimum permission and assigned to no current member: `carrier_file_submitter` (only `batches.submit_file_b`) and `carrier_reconciliation_resolver` (only `carrier.reconciliation.resolve`). A role is given only by a deliberate member assignment, and assigning a new role must never remove the member's current roles. If the current API cannot assign safely, the missing part is recorded and a dedicated mechanism proposed; nothing is built in this step **Amended 2026-12-07 by the founder (option A): see "Amendment of 2026-12-07" in §3.6.** |
| O-19 | No operator gets `batches.submit_file_b` or `carrier.reconciliation.resolve` in this phase. Neither is added to `delegable_scopes`, and no cross-tenant grant exception is made. Delegation to operators later needs its own ADR (tenant, scope, duration, grantor, audit) |
| O-24 | Neither `batches.submit_file_b` nor `carrier.reconciliation.resolve` is added to the `shop_owner` or `shop_manager` templates. The two permissions exist only in `carrier_file_submitter` and `carrier_reconciliation_resolver`. The two roles are assigned automatically to no member, new tenants included. They are assigned only through `GrantMemberRole`/`RevokeMemberRole`, after O-20 is built and tested. `shop_owner` and `shop_manager` are eligibility roles only; they do not hold the two permissions **Amended 2026-12-07 by the founder (option A): see "Amendment of 2026-12-07" in §3.6.** |
| O-27 | Only a `shop_owner` or `shop_manager` who also holds the member-management permission may grant or revoke `carrier_file_submitter`. No operator may assign it across tenants. A grantor cannot grant the role to themselves. Every grant and revocation is audited with grantor, recipient, time and reason. Granting it never grants the resolver role |
| O-29 | In the first stage only `shop_owner` may grant or revoke `carrier_file_submitter`. `shop_manager` does not get `members.manage` for this. Extending the grant right to `shop_manager` later needs a dedicated permission, limited to the role it may grant, and its own ADR |
| O-31 | Only `shop_owner` may grant or revoke `carrier_reconciliation_resolver`. The recipient must meet O-17. The grantor cannot assign the role to themselves. The O-13 separation of duties stays; without an eligible person the action is refused, with no bypass |
| O-32 | Only members who currently hold `order_staff` or `shop_manager` are eligible to receive `carrier_file_submitter`. It is not given automatically to all members of those roles, never to an operator, and never in a way that breaks the separation of duties with the resolver role. Granting still follows O-29, through O-20 once built |
| O-33 | A member may revoke their own `carrier_file_submitter` or `carrier_reconciliation_resolver` role. Self-regrant and self-elevation are not allowed. The revocation is audited; it does not erase assignment or action history; it does not change recorded dispatch requesters; it does not disturb operations in progress; and permissions are re-checked at the next operation. If it leaves the tenant without an eligible resolver, O-25 applies |
| O-34 | One member never holds both `carrier_file_submitter` and `carrier_reconciliation_resolver`. Checked at assignment: holding the File B role refuses the resolver role, and the reverse. Checked in the use case and in the database. Two concurrent grant requests are handled safely. Switching roles means revoking the old one first, then granting the new one. Nothing is converted automatically **Amended 2026-12-07 by the founder (option A): see "Amendment of 2026-12-07" in §3.6.** |
| O-35 | A member may revoke their own dedicated role without step-up TOTP. Conditions: a valid session; only the caller's own role; never another member's role through this function; full audit; operations in progress are not disturbed (the designed locking stays); no self-regrant; assignment history and business history are not erased |
| O-38 | A member may revoke their own dedicated role even without TOTP enrolled, with the restricted token. This exception exists only for the act of reducing rights: a valid authenticated session is required (a restricted one included); only the caller's own dedicated role; no grant, assignment or change of anyone else's roles; the restricted token reaches no other privileged business operation; full audit; the designed lock is not skipped, so the revocation waits for a running operation; no self-regrant |

*Current effect:*
- O-10: the default grant to `shop_owner`/`shop_manager` is **superseded by O-24**. The permission stays privileged.
- O-27: the grantor is **narrowed by O-29** to `shop_owner`. The rest stands: no operator, no self-grant, a reason, full audit, never the resolver role as a side effect.

#### Amendment of 2026-12-07 (Founder Decision, option A of `docs/phase-11/O15_RESOLVER_ROLES_AMENDMENT_PROPOSAL.md`)
The founder chose option A and answered its four open points as recommended. This amends O-13, O-15, O-17, O-24 and O-34 where they conflict with Round 15 (`docs/phase-11/ADR-016_T6_TF1_OPTIONS.md` BJ); where this section and an earlier clause differ, **this section prevails**. It unblocks `carrier_outcome_resolver` (RB-3). Built in 11.B.2 (migration 0042); the hold resolution of A-5 and A-6 followed in step 12d.
- **A-1 (O-15). Three dedicated system roles**, in every tenant, with zero members, never assigned automatically: `carrier_file_submitter` (only `batches.submit_file_b`); `carrier_reconciliation_resolver` (only `shipments.reconciliation.read_evidence` and `shipments.reconciliation.resolve`); `carrier_outcome_resolver` (only `carrier.reconciliation.resolve`). None of them holds `shipments.reconciliation.record_external_cancellation`. The two `resolve` permissions are independent (no alias, no inheritance).
- **A-2 (O-24). Exclusivity of four permissions:** `batches.submit_file_b`, `carrier.reconciliation.resolve`, `shipments.reconciliation.resolve` and `shipments.reconciliation.read_evidence` each exist only in their own dedicated role; none is in the `shop_owner`/`shop_manager` templates; the trigger on `role_permissions` refuses each on any other role.
- **A-3 (O-34). Mutual exclusion over three roles:** all three are in the exclusive group `carrier_duty`; a member holds **at most one** of them, including the two resolver roles together. Checked in the use case and by the unique index.
- **A-4 (O-17). Eligibility:** only `shop_owner` and `shop_manager` members may be given `carrier_reconciliation_resolver` or `carrier_outcome_resolver`; the re-checks at action time (O-21) apply to both.
- **A-5 (O-13). Separation of duties:** `ResolveCarrierOutcome` is performed under `carrier_outcome_resolver` with the O-13 conditions unchanged. The hold resolution (`shipments.reconciliation.resolve`) has **the same conditions**: the resolver differs from the File B starter, the dispatch requesters, the result's creator and the reconciliation requester.
- **A-6 (§3.4). Step-up:** the hold resolution is a third protected action, `shipment_hold_resolve`, with the same step-up rules as the other two.
- **A-7.** Grant, revoke and self-revocation (O-20, O-27, O-29, O-31, O-33, O-35, O-38) apply to all three dedicated roles.

#### Amendment of 2026-12-11: scope of the PC-5 gate (Founder Decision)
The founder reviewed the TRN-06 gate on 2026-12-11 and chose option A ("theo đề xuất của em", then "Duyệt theo đề xuất" to the plan). Where this section and PC-5 (§3.7) differ, **this section prevails**.
- **G-1. The rows of the two X-1 roles leave the PC-5 gate:** ROL-30 … ROL-34 and ROL-37 … ROL-39 (`order_confirmer`, `order_change_approver`; X-1, Y-4, Z-3, Z-4, T-1, U-2).
  - **Why:** these roles decide who confirms an order manually and who approves a change request. They create no submission channel, no carrier call and no waybill.
  - **What stays without them:** while they are not built, confirmation keeps today's `orders.manage`. Switching R-13 on does not depend on them. *Current effect:* both are built since (11.D and 11.E, migrations 0064 and 0065), and confirming by hand needs `orders.confirm`.
  - **ROL-36 (Z-2) stays in the gate.** It is the audit of role changes made by the system (provisioning, seed, migration), and it covers the three carrier roles as well, so it is not an X-1 row. The plan listed nine rows; the review of 2026-12-11 found this one generic, so only **eight** rows leave the gate. This is stricter than the plan, never looser.
- **G-2. What still gates R-13, unchanged:**
  - ONE-01 … ONE-30, including ONE-06;
  - every STP row, including STP-01 with the hold resolution (`shipment_hold_resolve`, A-6). The durable hold (HD-3) is what stops a second waybill after a late success, so it stays a condition;
  - ROL-01 … ROL-29, ROL-35 and ROL-36;
  - O-20 and O-22.
- **G-3. Where the X-1 rows go:** they become the acceptance condition of the X-1 roles themselves, when those are built. Their text and status are unchanged. Nothing enforces this in code: the acceptance of Phase 11 must list these rows when it is written. *Current effect:* the [Phase 11 report](../phase-11/PHASE_11_REPORT.md) §6 names them; all eight passed in Phase 12.

- **G-4. Enforcement:** TRN-06 (`apps/api/test/submission-channel.test.ts`) leaves out exactly these eight rows and fails if the list of left-out rows changes. A further narrowing is a reviewed change with its own decision.
- **Not changed:**
  - `R13_SWITCHED_ON` stays `false`; nothing is switched on by this amendment.
  - PC-1 … PC-4 are unchanged.
  - Option B (moving ONE-06 to the deployment gate) was offered and not chosen.

#### Amendment of 2026-12-12: reporting a late carrier success (Founder Decision, step 12c)
The founder accepted on 2026-12-12 (`docs/phase-11/HOLD_DESIGN_12A.md` §8a, then "Duyệt theo đề xuất" to the 12c plan) that a person reports a late success and that this needs a new permission. Where this section and an earlier clause differ, **this section prevails**.
- **H-1. The permission `shipments.reconciliation.report_late_success`** (privileged). It opens the durable order hold (`order_holds`, migration 0052) through `POST /orders/:id/hold-reports`. It is held by the ordinary roles `shop_owner` and `shop_manager` (templates and the existing tenants, migration 0053). It is **not** a dedicated permission: it is in none of the three dedicated roles, and A-2 (the four dedicated permissions) is unchanged.
- **H-2. No step-up for the report.** Reporting only stops submission; it moves no money and creates no waybill. The hold resolution (`shipment_hold_resolve`, A-6) keeps its step-up.
- **H-3. Separation of duties (adds to A-5).** The person who opened a hold (the actor of an OPENED, REOPENED or EVIDENCE_ADDED event of the case) may not resolve that hold. The resolver conditions of A-5 stay as written. Enforced by the resolution use case (built in 12d, H-6).
- **H-4. What a hold stops.** While a hold is OPEN, `SubmitApprovedItem` refuses `ORDER_HOLD_OPEN`, and the database refuses a new carrier row (API, imported or File B placeholder) and a restart into REQUESTING (HD-3). A File B start or an import that meets a held order is refused as a whole with the same code. Lookups, resolutions and the completion of an existing placeholder are not blocked.
- **H-5. Honest limit.** Until the hold resolution (12d) existed a hold could not be released by the application; the report route was built and tested in 12c but was not for real users. Since 12d (H-6) a hold can be released. The R-13 switch stays off, and giving the two routes to real users waits for the founder's acceptance of Phase 11. *(Current effect: accepted on 2026-12-21. Nothing is deployed, so nobody uses them yet.)*
- **H-6. The hold resolution (12d; founder decision of 2026-12-12, Q1–Q5).** `POST /orders/:id/hold-resolution` (`ResolveHold`): the permission `shipments.reconciliation.resolve` of the dedicated role `carrier_reconciliation_resolver`; the step-up action `shipment_hold_resolve`, whose target type is **`order`** (not `shipment`: the hold belongs to the order, HD-1); the same role rules as the outcome resolution (O-17, O-21, A-3: the role, no other carrier role, `shop_owner` or `shop_manager`, never an operator) and the same lock order (Round 27: step-up, role lock shared, then the order row `FOR UPDATE`, the hold row). The decision is one of `EXTRA_WAYBILL_CANCELLED` (the extra waybill was cancelled at the carrier, with evidence) or `NO_DUPLICATE` (the report was mistaken, with evidence), with a reason and a stored file (PNG, JPEG or PDF, 2 MB). Neither decision creates or changes a carrier row: it is recorded in a RESOLVED event, the hold becomes RESOLVED, and the order can be submitted again. Keeping the late waybill in place of LSC's own needs a carrier row to be created or changed and is a separate package. *(Current effect: replaced by K-1 of the amendment of 2026-12-21. Keeping needs no carrier row.)* Separation of duties (A-5 for the order, H-3 for the case): the resolver may not be the creator of any carrier row of the order (the File B starter included), the requester of a reconciliation request of one of its rows, the requester of a dispatch that sent one, nor anyone with an event on the current case (the reporter first). When nobody else could resolve it either the answer is `409 NO_ELIGIBLE_RESOLVER` and the hold stays (O-25). `GET /orders/:id/hold` (`shipments.reconciliation.read_evidence`) shows the hold and its events (reporter, reason, carrier rows in flight, decision) without any file bytes; reading a stored file is a later package. *(Current effect: built on 2026-12-17, `GET /orders/:id/hold/events/:eventId/evidence`, HOLD-22.)* A hold with no one able to release it stays OPEN: that is the safe side.

#### Amendment of 2026-12-17: O-08, closing a failed row whose item can no longer be sent (Founder Decision)
The founder chose option A of `docs/phase-11/O08_PLAN.md` on 2026-12-17 ("duyệt phương án A") and added `APPROVAL_INVALIDATED` to its triggers the same day (it is the refusal a retry meets after the recheck invalidates the approval, the common case). Where this section and an earlier clause differ, **this section prevails**.
- **C-1. When.** `SubmitApprovedItem` refuses a retry of an item with `STALE_ITEM`, `APPROVAL_INVALIDATED`, `VERSION_NOT_CURRENT` or `VERSION_NOT_SUBMITTABLE`, and the item's carrier row is FAILED_RETRYABLE. Not while the order's hold is OPEN (the hold decides first), and never for any other status.
- **C-2. Evidence.** The row is closed only when nothing can exist at the carrier: it was never marked uncertain (its only failures were errors the adapter declares pre-send, W-1), or its absence was verified under E-1 … E-5 and either no send came after that verification (`last_sent_at` not later than `absence_verified_at`) or the later send failed with a declared pre-send error (`last_error_code` in the adapter's `preSendErrors`). A later send that may have reached the carrier makes the row uncertain again (UNKNOWN, then MANUAL under Q4), so it never reaches this rule. An uncertain row without verified absence keeps the R-12 lookup and, failing it, MANUAL_RECONCILIATION and MR2. A count of attempts is never evidence (Z-1).
- **C-3. Effect.** The row becomes FAILED_FINAL with `STALE_AFTER_FAILURE`, in the transaction that already holds the order share lock and the row lock; `shipping.submission_result` and `shipping.retry_closed_stale` are audited and `carrier.item_failed` is enqueued. The call still answers REFUSED with its reason; nothing is sent. The order is then free for a fresh approval (D2.2 counts only live rows); the order's current version, which listed it as already submitted while the row was live, is rechecked after the commit (a behaviour added 2026-12-18 with the ONE-13 tests, `docs/tasks/2026-12-18-phase-11-one13-remaining-tests.md`; the closing rule itself is unchanged).
- **C-4. Legacy rows.** A FAILED_RETRYABLE row written before migration 0046 carries no uncertain marker and could have had an accepted send. No real database holds one (the project is not deployed); before a database with real data is used, a read-only preflight must find none.
- O-08 is closed by this amendment (§6 and §8).

#### Amendment of 2026-12-21: keeping a late waybill (Founder Decision, option B of `docs/phase-11/LATE_WAYBILL_OPTIONS.md`)
The founder chose option B on 2026-12-21 ("Làm theo đề xuất đi": option B, Q1–Q12 as recommended; `LATE_WAYBILL_OPTIONS.md` §8a). The same day he approved this text ("Duyệt K-1…K-8"), proposed in `docs/phase-11/ADR-016_LATE_WAYBILL_AMENDMENT_PROPOSAL.md`. Where this section and an earlier clause differ, **this section prevails**. It completes the hold resolution of H-6 with a third decision. Building waited for the acceptance of Phase 11 (decision Q12; Q1–Q12 are in §8a of the options document), given on 2026-12-21. *(Current effect: built from 2026-12-21 in migration 0055 and `AdoptLateWaybill`, `POST /orders/:id/hold-resolution/keep-late-waybill`; the K-7 readers (secondary shipments) followed in part (c); the web screen for the decision is a later step with its own plan. The status of each LWK row is in TEST_STRATEGY §2.6; see `docs/tasks/2026-12-21-phase-11-late-waybill-keep.md`.)*

Editorial note (taken from the proposal document, not part of K-1 … K-8):
- K-1 … K-8 are the items of this amendment. They are unrelated to section K of `docs/phase-11/ADR-016_T6_TF1_OPTIONS.md`, the permission to record an external cancellation, cited below as "§K.1 of the options document".
- Names of tables, columns, routes, audit actions, outbox topics and error codes are proposals until the build plan fixes them. *(Current effect: the table, the route and the use case named in K-1 are the ones that were built.)*

- **K-1. The decision `KEEP_LATE_WAYBILL`.**
  - A person keeps the late waybill W1 of an OPEN hold through its own route and use case: proposed `POST /orders/:id/hold-resolution/keep-late-waybill`, `AdoptLateWaybill`. `ResolveHold` and its two decisions are unchanged.
  - It writes, in one transaction:
    - an append-only **adoption record** (`late_waybill_adoptions`), which is the primary-shipment reference of BL.1 in the options document. It holds the source carrier row, the attempt identity (row, attempt count, `last_sent_at`; PR-6), the carrier, the waybill, the `cod_sent` snapshot, the `cod_accepted`, the evidence and its grade, the hold case and the resolver;
    - a **shipment whose origin is that adoption**;
    - the RESOLVED hold event (decision `KEEP_LATE_WAYBILL`) and the hold's move to RESOLVED;
    - the audit records and the outbox events.
  - **No carrier row is created or changed.** The source row stays FAILED_FINAL without a waybill (T-7 and R-12 unchanged). Another SUCCEEDED row stays SUCCEEDED (as T-9 step 3a).
  - This replaces H-6's sentence "Keeping the late waybill in place of LSC's own needs a carrier row to be created or changed and is a separate package".
  - `shipments.result_id` becomes optional. A shipment has exactly one origin: a carrier result, or an adoption. The facts of either kind stay immutable.
- **K-2. "Carrier-locked" (amends §3.3 point 1).**
  - An order is carrier-locked when it has a live carrier row **or** an adoption.
  - The database refuses a new carrier row, and a restart into REQUESTING, when the order's hold is OPEN or the order has an adoption. This is the hold guard of migration 0052, widened.
  - `SubmitApprovedItem`, the File B start, the result import and the export snapshot (`ALREADY_SUBMITTED`) read the same fact. The adoption always counts, whatever version is rebuilt.
  - The hold's move to RESOLVED and the adoption commit together, so the order is never unlocked between them.
  - An adopted waybill can never be used by a carrier row or another shipment.
  - The 0041 index and DB-4/DB-6 are unchanged.
- **K-3. Who and how.**
  - The permission `shipments.reconciliation.resolve` (role `carrier_reconciliation_resolver`) and the protected action `shipment_hold_resolve`, bound to the order, are reused. There are still three protected actions (A-6).
  - The role rules of H-6 apply (O-17, O-21, A-3; never an operator).
  - So does the separation of duties of A-5 and H-3, for every carrier row of the order, with `NO_ELIGIBLE_RESOLVER` when nobody else could act. In that case the hold stays OPEN (O-25).
  - The database checks the separation of duties again on the adoption insert.
  - Lock order of Round 27: step-up, role lock shared, order `FOR UPDATE`, hold, carrier rows by id, audit last. Shipments are read, not locked.
- **K-4. When KEEP is allowed.** All of the following must hold; otherwise KEEP is refused with a code and the hold stays OPEN:
  1. **No other row of the order is unsettled.**
     - No row may be REQUESTING, UNKNOWN_NEEDS_RECONCILIATION, MANUAL_RECONCILIATION or MANUAL_SUBMITTING.
     - A FAILED_RETRYABLE row blocks KEEP unless it is one that the rule of C-2 would close, because nothing can exist at the carrier for it: it was never marked uncertain, or its absence was verified and no possibly accepted send came after.
     - Unsettled rows are settled first by a lookup or by `ResolveCarrierOutcome`, both allowed under a hold (H-4).
  2. **The source row may really have reached the carrier.** Its `uncertain_at` is set (R-12), or a carrier lookup by its client code finds W1. A row whose only failures were validation or adapter-declared pre-send errors is never adopted.
  3. **W1 was reported in the current case.** The report of H-1 gains a structured waybill and carrier field for this.
  4. **Every other waybill of the order is attested cancelled at the carrier, with evidence.**
     - This is a person's attestation, as H-6 already accepts for `EXTRA_WAYBILL_CANCELLED`.
     - It is **not** a carrier-confirmed cancellation: §K.1 of the options document ("no success may be recorded without the carrier's confirmation") and DS-4 are unchanged.
     - No `shipping.external_cancellation_*` event is emitted.
  5. **Both parcels moving:** if the other parcel has been picked up, KEEP is refused and the hold stays OPEN for a person. "Keep both" is not decided.
  6. **W1 is not used anywhere yet:** it is on no carrier row and no shipment (`WAYBILL_IN_USE`).
  7. **One adoption per order** in this version. A later change of the primary waybill (PR-1, "a change of the selection is a new audited decision") is a future package, not a correction of this one.
- **K-5. Evidence.**
  - Before the decision, LSC looks W1 up by the source row's client code when the adapter can. FOUND with the same waybill grades the evidence `CARRIER_LOOKUP`. FOUND with another waybill refuses KEEP.
  - Otherwise the grade is `OPERATOR_STATEMENT`. **By this amendment an `OPERATOR_STATEMENT` may create the adopted shipment**, although RC-5 of the options document counts only the carrier grades as "verified". The grade is stored on the adoption, shown and audited, and the evidence is marked unverified.
  - The evidence file follows H-6: PNG, JPEG or PDF, 2 MB, hashed.
  - **Incident (Q11):** an adoption whose source row had a carrier-verified absence (E-1 … E-5) is recorded as an incident against that adapter's E-4 declaration.
- **K-6. Money.**
  - The adopted shipment's COD is what the carrier accepted. It is entered as a decimal string and never computed:
    - from the lookup;
    - or from the person's evidence, marked unverified;
    - failing both, it is the source row's `cod_sent`, marked unverified.
  - A difference from `cod_sent` gives `CARRIER_COD_MISMATCH`.
  - The source row's `cod_sent`, the frozen snapshot, is recorded on the adoption.
  - If the live COD from `OrderFinancialCalculator` differs from the snapshot, KEEP needs an explicit acknowledgement by the resolver. `POST_SUBMISSION_FINANCIAL_CHANGE` then opens through the N-2 path (outbox and sweep).
  - Under `PAYMENT_REVIEW_REQUIRED`, or when the live COD cannot be computed, KEEP is allowed with the acknowledgement, and the comparison is left to the sweep.
  - The payment ledger and the order's financial state are never written. The rules of `FINANCIAL_AND_COD_RULES` (deposit ⇒ remaining merchandise balance; fully paid ⇒ 0) are unchanged; `both` (BK) stays undefined.
- **K-7. The kept shipment and the other parcels.**
  - The adopted shipment starts at CREATED, and tracking moves it on.
  - Any other shipment of an adopted order is **secondary**:
    - it is still tracked as evidence, and a status move of it opens an exception for a person (the exact trigger is fixed in the build plan);
    - follow-up, the remittance settlement (a secondary waybill is marked for review, not settled), the COD outstanding list, customer risk events, privacy's open-order check, the dashboard's delivered COD and the post-submission COD check ignore it.
  - The list of readers is fixed in the build plan, with one test per reader.
  - An adopted order cannot be sent again through LSC, like an order with a SUCCEEDED row today.
- **K-8. What does not change.**
  - DB-4/DB-6; the 0041 index; T-7 and R-12; MR2 and `ResolveCarrierOutcome`.
  - The two decisions of H-6, and H-1 … H-5.
  - The R-13 switch stays off, and the route is gated like the two hold routes (H-5).
  - Not in this amendment: an insert check for ordinary shipments (today `shipments_guard` runs on UPDATE only, `0029_shipments.sql:80`). It is a separate small change (Q10).
  - The list screen of open holds (D5) needs its own plan.

*Current effect (the earlier clauses keep their text):*
- **H-6:** its sentence that keeping the late waybill needs a carrier row to be created or changed is replaced by K-1. Its two decisions and its rules are unchanged.
- **§3.3 point 1:** "carrier-locked" also covers an order with an adoption (K-2). "Live" still means a carrier row not FAILED_FINAL, and the 0041 index is unchanged.
- **T-7:** unchanged. FAILED_FINAL stays terminal, and no waybill is written on it.
- **BL** of the options document:
  - BL.1's independent reference and "no fake result row" are met by the adoption record;
  - PR-1 is limited to one adoption per order (K-4.7);
  - PR-5 is refined: the snapshot is recorded on the adoption and the shipment carries the COD the carrier accepted (K-6);
  - PR-6 is defined as the source row, its attempt count and `last_sent_at` (K-1). That identifies the latest send known at the decision, not a proven attempt.
- **RC-5** of the options document: an `OPERATOR_STATEMENT` may create the adopted shipment (K-5).
- **N-2:** a COD difference found at the keep goes through its outbox and sweep path (K-6).
- **DB-4/DB-6 and 0041:** unchanged (K-8).

#### Two roles (O-15, O-24)
- **Catalog:** two new system role templates, with exactly the permission named in O-15.
- **Existing tenants:** the migration creates the two roles in every tenant, with **no** `tenant_member_roles` rows. No existing member gains anything (ROL-01).
- **New tenants:** provisioning creates them the same way (`platform_provision_tenant`, `0009_roles_per_directive.sql:63–75`). The `shop_owner`/`shop_manager` templates gain neither permission (O-24).
- **Assignment needs a dedicated mechanism (O-20):** `GrantMemberRole` and `RevokeMemberRole`, built in 11.B.2 (migration 0042).
  - Each adds or removes **one** role and leaves the member's other roles and their `granted_at`/`granted_by` untouched.
  - Both are idempotent and audited, and need `members.manage`.
  - `SetMemberRoles` then refuses to add or remove the two restricted roles, so the only way to give them is the deliberate single-role action.

#### Single-role grant and revoke (O-20): rules
| Role | Granted or revoked by | Recipient | Other rules |
|---|---|---|---|
| `carrier_file_submitter` | `shop_owner` only (O-29) | holds `order_staff` or `shop_manager` (O-32) | no self-grant, no operator, reason and audit (O-27) |
| `carrier_reconciliation_resolver` | `shop_owner` only (O-31) | holds `shop_owner` or `shop_manager` (O-17) | no self-grant |

- `SetMemberRoles` replaces the ordinary roles only. It leaves the dedicated rows untouched and refuses to add or remove them (until 11.B.2 it replaced the whole list).
- Database backstop: a trigger on `tenant_member_roles` checks eligibility, the grantor and `granted_by` ≠ recipient, reading the acting user from `app_current_user()`.
- `order_staff` holds no privileged permission today: receiving `carrier_file_submitter` makes the member privileged, so their next token is restricted until TOTP is enrolled. This must be shown to the owner when granting.

#### Mutual exclusion (O-34)
- **Database (migration 0042).**
  - `tenant_member_roles` gets a column `exclusive_group`, set only by a `BEFORE INSERT OR UPDATE` trigger from the role's code (both dedicated roles → `'carrier_duty'`, every other role → NULL); a supplied value is overwritten.
  - `UNIQUE (tenant_id, membership_id, exclusive_group) WHERE exclusive_group IS NOT NULL`.
  - A unique index, not a "check then insert" trigger: two concurrent inserts cannot both succeed under any isolation level.
- **Use case.** `GrantMemberRole` holds the tenant role lock exclusively, checks the other role first and refuses `ROLE_CONFLICT`; a unique violation from a race maps to the same answer.
- **The two permissions stay in the two roles only (follows from O-24).** A custom role holding either permission would bypass the exclusion, so a trigger on `role_permissions` refuses the two permissions on any other role.
- **`SetMemberRoles` must not delete the dedicated roles.** Until 11.B.2 it deleted every row of the member and wrote the list again. Since then it replaces the ordinary rows only, and the dedicated ones keep their `granted_at` and `granted_by` (ROL-23).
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
- Until migration 0064 five roles could confirm by hand through `orders.manage`. Since then nobody can until the role is given.

#### Every role change (Y-3, X-8)
- A reason is required on every role change: dedicated and ordinary roles, grants, revocations, self-revocations, `SetMemberRoles` included. This changes the `SetMemberRoles` request.
- The audit event records the affected member, the actor, the roles before and after, the action, the reason and the time. The audit chain is append-only and is the history; a role row may be removed.
- `membership.roles_changed` records `before`, `after` and, since 11.B.2, the reason.
- **System changes (Z-2):** provisioning, the seed and migrations write an audit event too, with a fixed reason code (for example `TENANT_PROVISIONED`, `SEED`, `MIGRATION_<name>`) and a distinct system principal. No user id is set or borrowed; the event names the tenant opening, seed run or migration.
- Design note: `audit_logs.actor_user_id` is nullable (`0001_foundation.sql:118`) and a NULL actor is not distinguished today. The principal must be recorded inside the hashed event. Role changes made before this is built are not back-filled. (Built in migration 0054, ROL-36: `system_role_change_audit()` writes `membership.roles_changed` with `principal` `system:provisioning`, `system:seed` or `system:migration`, a fixed `reasonCode` (`TENANT_PROVISIONED`, `PLATFORM_MEMBER_ADDED`, `SEED`, `MIGRATION_<name>`) and a `source`; `platform_provision_tenant` and `addMember` call it; a migration from 0054 on that writes `tenant_member_roles` must call it, checked by `system-role-audit-static.test.ts`. It covers the roles of members, not the permissions of roles.)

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

#### What runs during the transition
- Downloading File B needs `batches.read`. Importing the carrier's result file needs `shipments.dispatch`, a privileged permission held by `shop_owner` and `shop_manager`, and delegable to operators.
- The import accepts `APPROVED`, `PARTIALLY_APPROVED` and `PARTIALLY_SUBMITTED` versions and records a `MANUAL_IMPORT` SUCCEEDED row only for an approved, not yet submitted item.
- The import has a screen since 2026-12-17: the File B part of a batch's page. Since 11.B.5 it refuses an operator, and everybody while the shop has an effective authorization (O-36, O-40).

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

*State on 2027-01-01.* LSC runs on staging only, with made-up data, so no shop is in this transition. TR-1: the step-up is built, but the old import does not ask for it. TR-2: the single-role grant is built; the old import keeps its permission until R-13 is on. TR-3: closed by the operator block (11.B.5, migration 0045). TR-4: the channel is built and switched off (migration 0044). TR-5: closed by the index (11.B.1, migration 0041). TR-6 and TR-7 are as written.

#### Pause conditions
Per import: PC-1, PC-2, PC-3 (X-3). PC-4 applies to testing, PC-5 to switching R-13 on. PC-3 was a procedure until 11.B.5; since then the backend and the database enforce it (migration 0045).

- **PC-1.** Until the per-order unique index (D2.2) is deployed and ONE-02 … ONE-12 pass, File B import and API dispatch must not both be used for orders of the same livestream. LSC cannot enforce this before the index exists, so it is a written procedure stop. The index is the first change of 11.B.
- **PC-2.** For a version where API dispatch has started, a portal upload of its File B is not allowed (procedure). Once the index is live, an import row for an order with a live API row is refused and listed for review (ONE-12). For a version whose File B was uploaded to the portal, API dispatch must not be started (procedure). LSC cannot detect this until R-13.
- **PC-3.** A tenant returned by the query does not import File B results until the operator block is deployed and OPR-04 … OPR-18 and TRN-05 pass. After the block ships, a shop with an effective authorization stays blocked (O-40). The pause was a written procedure until the block was built. It covers every importer of that tenant, shop staff included.
- **PC-4.** Tests use only simulated carriers. A real carrier account is never used in the transition tests (ADR-010; `forbid_simulated_in_production` and the existing simulator guards).
- **PC-5.** R-13 is switched on only after O-20, O-22 and the anti-duplicate tests (ONE-01 … ONE-30, ROL, STP) pass. Existing versions keep a NULL channel and their rows; nothing is converted. *Scope amended 2026-12-11 (§3.6, "Amendment of 2026-12-11: scope of the PC-5 gate"): the X-1 rows ROL-30 … ROL-34 and ROL-37 … ROL-39 are not part of this gate.*

*State on 2027-01-01:* the index of PC-1 and the block of PC-3 are built and tested (ONE-02 … ONE-12; OPR-04, OPR-06 … OPR-18 and TRN-05). The test of the import on its screen, OPR-05, is not written, and neither are four cases of OPR-15. PC-2 stays a procedure until R-13 is on. For PC-5 every row of the gate has passed (TRN-06). The founder wanted R-13 off until the restore rehearsal had run on staging. It ran there on 2027-01-01 (ONE-06), and R-13 stays off until the founder decides.

Read-only query for PC-3, to run before every import until the block ships:
```sql
SELECT t.slug, a.id, a.valid_from, a.valid_until
  FROM service_authorizations a JOIN tenants t ON t.id = a.tenant_id
 WHERE a.status = 'active' AND a.valid_until > now() AND 'shipments.dispatch' = ANY(a.scopes);
```

On 2026-11-29 `lsc_dev` had no service authorization and no result import, and no environment was deployed.

#### Effective authorization and serialisation (O-40, O-42)
- **Definition used.** `EXISTS (service_authorizations: status = 'active' AND valid_until > clock_timestamp() AND 'shipments.dispatch' = ANY(scopes))` for the shop.
  - No operator assignment, operator role or platform membership is looked at.
  - A **future-dated** authorization (`valid_from` later than now) counts, because the decision's definition does not use `valid_from`.
  - An authorization with no operator assigned yet counts.
- **Consequence.** Time alone can only turn "blocked" into "allowed" (expiry). Only a write can introduce a block, and every write is serialised below.
- **Reason codes:** operator actor or a user with an operator assignment → `OPERATOR_NOT_ALLOWED`; any other account while a delegation is effective → `IDENTITY_UNVERIFIED`.
- **Serialisation (built in 11.B.5, migration 0045; OPR-15).**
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
- **Not covered:** an operator with the delegated scope can still start an API dispatch and resolve shipment exceptions and follow-ups. PC-1 and PC-2 apply to operator dispatches too. TR-3 is closed since the block is built.
- There is no renewal operation: a longer access is a new grant. Since 11.B.5 every grant and every revocation has a reason, every write takes the lock, and the database refuses to re-activate a revoked row or to extend one.

#### Residual risk: direct writes to carrier results (accepted by the founder, 2026-11-29)
- **Risk.** The serialisation design above guards `service_authorizations` and `carrier_result_imports`. It does not guard `carrier_batch_results`, where the effect of an import is recorded. A direct SQL write there of a `MANUAL_IMPORT` result, while the shop is blocked, is not refused by this design.
- **Evidence (code read, nothing executed).** `lsc_app` may `SELECT` and `INSERT` on the table, and `UPDATE` some columns (`0027:96–97`). The trigger `carrier_batch_results_guard` (`0027:49–89`) checks approval, version and COD, not authorizations.
- **Likely effect (inference, not verified).** Such a row would count the item as submitted, without the `carrier.item_succeeded` event that creates a shipment and without changing the version status.
- **Choice.** The founder chose to record this as a residual risk (option A1): the design is not changed and OPR-15 gets no case for this table.
- **Not stated by the founder:** whether the O-42 wording "no intermediate state or concurrent operation may bypass the check" covers direct SQL writes.
- **Not part of this choice:** direct writes to `carrier_result_import_rows`. The concurrency of the late completion path (OD-7) with grant and revoke is also outside A1; it was decided separately: OPR-15 covers it with four forced cases (against grant and against revoke, each in both orders). The OD-7 path is built (11.B.7); these four cases are not written.

### 3.8 Personal data (DSR)
| ID | Founder Decision |
|---|---|
| R-03 | **P1.** A change of order content made by an erasure or anonymisation request bumps both `version` and `content_version`. A DSR can never be used to get around the post-submission lock. It needs its own process that checks retention obligations, keeps the mandatory data and is audited |
| O-05 | A DSR is processed partially. Data that is carrier-locked or that must be retained is kept, the requester is told why, and an audit record is written |
| O-16 | A DSR is never refused as a whole because of open orders. Fields that can lawfully be erased or anonymised are; only the minimum data an open order really needs is kept, marked `OPEN_ORDER`. The DSR record and the answer to the requester state: which fields were not erased or anonymised, the reason and purpose, the legal basis, and the condition or date of the next review. `OPEN_ORDER` never keeps the whole customer profile, and never overrides the carrier lock or a legal retention requirement |

*Current effect (Founder Decision of 2027-01-01, §3.11):* when an erasure asks whether an order is carrier-locked (O-05, O-16), what counts is whether something of the order can still be at the carrier, not whether it has a live carrier row (11.I-C2). The lock against changes of an order (§3.3, D2.1) keeps its rule.

*State on 2027-01-01:* R-03 is built: an erasure raises `version` and `content_version` of every order that it changes (11.D). The partial erasure of O-05 and O-16 is not: as long as the buyer has an open order, the request is refused as a whole (`OPEN_ORDERS`). It comes with step I2 of 11.I, with LCK-13 … LCK-19 and the last part of CV-08.

#### Erasure and content versions (R-03)
- The erasure statement on `orders` adds `version = version + 1`. `content_version` then moves through the trigger.
- Erasure does not touch an order that is carrier-locked.
- The anonymisation of carrier-locked and shipped orders belongs to the retention process of 11.I. It is a dedicated use case that checks the retention period and the mandatory fields (order reference, money, waybill, COD), is audited, and bumps both counters.

#### Partial DSR (O-05)
- **What is erased.** The erasure covers what it may: customer profile, addresses, identities, comments and webhook payloads (`pg-privacy.repository.ts:142–184`), and the delivery data of orders that are neither carrier-locked nor under a retention obligation.
- **What is kept, with a reason code per item:**
  - `CARRIER_LOCKED`: something of the order can be at the carrier. This reason ends when nothing of it can be there any more (11.I-C2; the exact rule is in [STEP_11I_DESIGN](../phase-12/STEP_11I_DESIGN.md) §4.1);
  - `RETENTION_REQUIRED`: the data is needed for reconciliation or proof of transaction (orders with payments, shipments or COD remittances), until it ends as §4 of that design says. It is also the reason from the moment at which `CARRIER_LOCKED` ends (11.I-C2).
- **How it is recorded.** The DSR record lists the kept items, the reason codes and the retention basis. The response to the requester states them. The audit record `privacy.erasure_completed` carries the counts per reason.
- **When an order address is erased** (allowed case), the statement bumps `version`, and `content_version` moves through the trigger (R-03).

#### Open orders (O-16)
- **Today:** the whole request is refused (`OPEN_ORDERS`, `privacy.ts:242–243`). That changes to a partial DSR.
- **Erased or anonymised:**
  - customer profile;
  - all addresses, also one that an open order uses: the order has its own copy of it (11.I-C1);
  - identities, comments and webhook payloads, as today (`pg-privacy.repository.ts:142–184`);
  - the delivery data of orders that are neither open, carrier-locked nor under retention.
- **Kept, per order:**
  - `OPEN_ORDER`: the open order's delivery snapshot (recipient, phone, address line, codes), its delivery note (11.I-C3), and the data its money needs.
  - `CARRIER_LOCKED`: the order is not modified at all.
  - `RETENTION_REQUIRED`: what reconciliation and proof of transaction need.
  - `OPEN_ORDER` never keeps the customer profile as a whole.
- **Record and answer:** the DSR record and the response list per kept field the reason, the purpose, the legal basis and the review condition, for example "when the order is delivered or cancelled" or "at the end of the retention period". The audit record carries the counts per reason code.
- **An order with an open change request counts as open** (Founder Decision of 2026-12-24, §3.10). A cancellation stays open until the refund is done.
- **Review:** when an open order closes, a follow-up erasure of its kept fields is due. It needs its own audited step and bumps `version` and `content_version` (R-03).
- **Dependency:** the legal basis and the periods need counsel (T-10, O-26).

- The anonymisation of kept data when retention ends belongs to the 11.I process.

#### D2.8 — Retention policy (OPEN-8)
The retention, anonymisation and erasure policy (OPEN-8) is a design deliverable with counsel input (T-10). The founder accepted the design on 2027-01-01 ([STEP_11I_DESIGN](../phase-12/STEP_11I_DESIGN.md)); it is not built, and its §11 lists what counsel still has to answer. Erasure pseudonymises the profile of the buyer, whose name cannot be empty. In an order the three fields (recipient, phone, address line) are emptied, not replaced by a marker (11.I-C4). Erasure never deletes money, payments or the audit chain.

### 3.9 Simulated flag on imported comments (11.G, post-E2E audit item D)
Founder Decision of 2026-12-22. The founder approved this text as recommended ("Duyệt cả hai", relayed by the coordinating session). It was proposed in `docs/phase-12/ADR-016_11G_SIMULATED_CSV_PROPOSAL.md`, accepted as committed at `e207213`; that document holds today's behaviour, the options, the risks and the test rows SIMC-01 … 08. The three answers:
1. G-1 … G-6 are accepted as this section.
2. Comments imported before the change are left as they are (G-4).
3. Comments typed by hand into a simulated livestream count as simulated (G-1).

- **G-1. Rule.** A comment is simulated when the social account of its livestream is simulated. `ImportComments` stores `account.isSimulated` on every comment it creates, for the CSV form and the JSON form alike.
  - The caller cannot choose the flag: neither form gains a field or a column for it.
  - A comment without a platform id keeps `platform = 'MANUAL'` and still takes the account's flag. A comment typed by hand into a simulated livestream is therefore simulated.
  - An account of platform `MANUAL` is never simulated (`MANUAL_ACCOUNTS_ARE_REAL`), so its comments stay real.
- **G-2. Webhooks** are unchanged. With `NODE_ENV=production` no webhook source is bound (`integrations.module.ts:17–18`). That holds for production. Staging binds the simulated one since 13.I (ADR-010 point 3a), but nobody outside reaches its webhook route.
- **G-3. The account stays the authority.** The export version, the banner and the refusal `SIMULATED_DATA_TO_REAL_CARRIER` keep reading the account. No gate may start relying on the comment's flag, because older rows can be wrong (G-4).
- **G-4. Existing rows are not changed.**
  - A comment imported before this step keeps its stored value. On a simulated account, that value may be `false` although the comment is simulated.
  - Importing the same comment again does not correct it: a known comment id inserts nothing (`ON CONFLICT DO NOTHING`), and an edit changes only the text and the parse state.
- **G-5. Production refusal.**
  - In a database labelled `production`, importing into a simulated account is refused with `409 SIMULATION_NOT_ALLOWED`. The whole import rolls back: no comment, customer, order or audit row remains.
  - The database trigger stays the guard. The repository translates only that trigger's refusal, recognised by its message as well as its code (`0011:17`); any other `42501` (row-level security, a missing grant) stays an internal error, so a permission fault is never reported as a simulator refusal.
- **G-6. No migration, route, permission or web change.** Order, stock and money rules do not depend on the flag.

### 3.10 Changes for 11.D and 11.E (Founder Decision, 2026-12-24)
The founder answered "Đồng ý cả chín" to nine points: the five of [STEP_11D_PLAN.md](../phase-12/STEP_11D_PLAN.md) §1 and the four of [STEP_11E_PLAN.md](../phase-12/STEP_11E_PLAN.md) §1. Question and answer are in Part 16 of the appendix. Where this section and an earlier clause differ, **this section prevails**. All of it is built, in 11.D and 11.E, and its tests passed; what each step brought is said in [PROJECT_STATUS](../../PROJECT_STATUS.md).

**Names.** The two plans number their items A-1 … A-10 and B-1 … B-15. A-1 … A-7 already exist here (amendment of 2026-12-07, §3.6). So this ADR writes `11.D-A1` … `11.D-A10` and `11.E-B1` … `11.E-B15`, with the same numbers. `11.E-B16` was decided on 2026-12-29.

| Point | Decision | Where |
|---|---|---|
| 1 | The ten text changes 11.D-A1 … 11.D-A10 | the table below |
| 2, 3 | LO-2 and LO-1 of the lock proposal | [ADR-023](ADR-023-audit-entries-last.md) |
| 4 | **An order without any product can no longer be approved.** A new critical exception `NO_ITEMS`, in the snapshot and in the fixed list of V-6. Confirming such an order by hand is refused already. A free gift order that has a product stays as it is | D1.5 |
| 5 | The 30 points at which the test CNF-30 breaks a call off | STEP_11D_PLAN §4.2 |
| 6 | The fifteen text changes 11.E-B1 … 11.E-B15 | the table below |
| 7 | A change request cannot add goods. Goods that the buyer wants on top become a new order (T-11). Only a change that the carrier did not carry out can be undone | 11.E-B9 |
| 8 | An order counts as open for an erasure while a request about it is open. A cancellation stays open until the refund is done | §3.8 |
| 9 | An order can still be cancelled directly once the carrier itself has reported that the parcel came back or was cancelled. *Accepted with it:* whoever cancels a parcel on the portal can end the order without a second person, as soon as the carrier has reported it | 11.E-B5 |

#### 11.D: content version and confirmation on approval
A prototype was tried on a disposable PostgreSQL 16.16 on 2026-12-23 ([proof](../phase-12/STEP_11D_PROOF.md)). No Founder Decision above changes (R-02, R-03, R-05, R-07, R-09, R-10, O-02, O-04, N-1); the design below them does. The new text stands in place:

| Item | Where | What changed |
|---|---|---|
| 11.D-A1 | §3.1, D1.3; R-02 points 1 to 5 and 7; O-04 | How the database counts: the rule for a new order, `order_items.content_tx`, counting when `version` goes up, a `version` that never goes down, and no trigger that writes to `orders` |
| 11.D-A2 | §3.1, O-02; §4 | The check at the commit sits on the changed lines and compares transaction numbers. `version_tx` is dropped |
| 11.D-A3 | §3.1, R-01 and R-02 point 9; T-6 | The key rotation is a write path of its own that changes neither counter |
| 11.D-A4 | §3.1, R-02 point 6 and R-06 | What an older build does on the new schema, and that it never runs beside the new one |
| 11.D-A5 | §3.1, D1.5, D1.6 and R-05; §3.4, *Freshness* | The order of steps and locks of the decision, one statement to confirm, no recheck for `order.confirmed` of an approval, and the full lock order |
| 11.D-A6 | §3.2, R-09 and head row; §3.1, R-07 | What is locked is the head row. Its position, the lock modes, and the bound of the wait (3 s, then `409 POLICY_BUSY`) |
| 11.D-A7 | §3.2, R-10; §3.4 | The submission and the start of a File B lock the policy heads |
| 11.D-A8 | §6: T-3, T-5, O-01, O-03, O-12; §7: NR-6 | What the prototype has shown. The tests of 11.D have passed since, and §8 says so |
| 11.D-A9 | §4, Operations | Clearing `content_tx` after a restore into another server |
| 11.D-A10 | §3.4, *Serialisation per actor* | The weaker lock of the step-up (LO-2 of ADR-023) |

#### 11.E: change requests, cancellation and the lock
"The parcel that counts" is the kept late waybill if there is one (K-7), otherwise the only parcel of the order. B1 to B12 and B16 change or add a rule; B13 to B15 say how an existing rule is read.

| Item | Where | Rule | Why |
|---|---|---|---|
| 11.E-B1 | D2.6, status | An undecided request can be **withdrawn** (`WITHDRAWN`) by anybody with `orders.manage`, with a reason, audited. An approved one cannot | Where nobody can decide, the request would stay open for ever, and U-1 would block every refund of the order for ever |
| 11.E-B2 | D2.1 (K-2) | An order with an **open hold** (a waybill that came late) is locked too. Until the hold is decided, no request can be made or approved | A parcel may exist with the content as it was sent. Consequence: in a shop with one person nobody can decide a hold, so such an order stays frozen |
| 11.E-B3 | D2.6; O-08 C-1; CHG-06 | The last sending **failed for certain** (`FAILED_RETRYABLE`), and the evidence rule C-2 of the amendment of 2026-12-17 says that nothing can be at the carrier: there is no step on the portal. An approved **change** closes the carrier row in the same transaction. An approved **cancellation** closes it together with the cancellation of the order, at once or after the refund. If the evidence is not enough, the request is refused | There is no parcel that somebody could change or cancel on the portal, and the cancellation table has no line for this case. The row stays live until the end, so the order stays locked while it waits for a refund |
| 11.E-B4 | Cancellation, 3a and 3d; the states of a parcel | A parcel whose cancellation **a person recorded** can still move. When the carrier reports any state from the pickup on, whatever time the report carries, the parcel takes that state. An exception opens, the COD is compared again, and the request ends as `FAILED`, as in 3d, unless the order is cancelled already. A cancellation that the carrier itself reported or confirmed stays final | With an exception only, the parcel would stay `CANCELLED` in LSC while it is on its way: no COD check, no tracking, and the buyer could be erased. If settling the exception released the refund, one person could go around the second one |
| 11.E-B5 | D2.4 (`CancelOrder`); LCK-05; CHG-06 | The order can be cancelled directly, under the rules of today (no money held), when the carrier itself has reported `RETURNED` or `CANCELLED` for the parcel that counts, no other parcel of the order is moving (K-4.5), and neither a hold nor a request is open. Its content stays locked | Nothing is at the carrier any more, and the proof comes from the carrier, not from the person |
| 11.E-B6 | Cancellation; CHG-06 | A parcel **without tracking** (sent with a File B or by hand on the portal, so without a shipping account): in an approved cancel request a person can also record, with a file, that it **came back**. The parcel then becomes `RETURNED` and the order can end. This is a small exception to "returns are outside Phase 11" | The carrier never reports anything to LSC about such a parcel. Without this line its order could never be ended after a return |
| 11.E-B7 | D2.6, unknown outcome; CHG-04 | `409 CARRIER_OUTCOME_UNKNOWN` also while the row waits for a person (`MANUAL_RECONCILIATION`) or for the result file of the portal (`MANUAL_SUBMITTING`) | Nobody knows yet whether there is a parcel |
| 11.E-B8 | D2.6; O-08 C-1 | While a request is open, nothing of this order is sent (`CHANGE_REQUEST_OPEN`), and a refused retry does not close its failed row. Looking an unknown result up stays allowed | Otherwise "retry failed" sends the old content after somebody has asked for a change, or unlocks the order in the middle of a request |
| 11.E-B9 | D2.6, `CHANGE` | What a change may contain depends on the parcel (next table). It never adds goods and never removes the last product; that is a cancellation. A part of a change that the carrier did not carry out can be **undone** by another request, which puts back what the parcel holds, at the old price and discount | A line cannot be taken out of a parcel that is on its way. Without an undo, a refused change would leave the order different from the parcel for ever |
| 11.E-B10 | D2.6, table | Every recorded outcome is a row of its own in an append-only table, with the parcel it belongs to. For a change it is recorded for each part: address, notes, goods, money. The columns of the request hold the latest one | `UNKNOWN` is followed by another outcome. The first one and its file must stay. The portal can take the new address and refuse the new quantity |
| 11.E-B11 | D2.6, table | Name, phone, address line and notes in a request are sealed like in the order, and are covered by erasure, data export and key rotation | D2.6 asks for `before` and `proposed` and did not say how personal data in them is kept |
| 11.E-B12 | D2.6, outcome | The outcome is recorded with `orders.manage`. Values: `SUCCEEDED`; `FAILED` with one of `REFUSED`, `NOT_SUPPORTED`, `NOT_CARRIED_OUT`, `AFTER_PICKUP`, `MONEY_KEPT`; `UNKNOWN`. `MONEY_KEPT` ends an approved cancellation when the shop keeps the money; the order stays as it is | The earlier text names the outcomes, not who records them nor the values. Without `MONEY_KEPT` such a request would stay open for ever |
| 11.E-B13 | Cancellation, 3a | The carrier's own report `CANCELLED` is a confirmation of the carrier. It needs no file | It is stronger than a picture of a screen |
| 11.E-B14 | D2.4 against D2.7 | Resolving a review item answers `409 REVIEW_AFTER_SUBMISSION`, not `ORDER_LOCKED_AFTER_SUBMISSION` | The two points named different codes. RVW-03 has the first one |
| 11.E-B15 | U-4 | A `REVERSAL` counts as a refund | It lowers the money received in the same way |
| 11.E-B16 | U-1, U-4, U-5 | *Founder Decision of 2026-12-29.* While a cancellation is open, no refund of the order is recorded or verified as long as the order has an open hold, or another parcel of it is moving, that is: picked up (K-4.5) and not returned, so one that reached the buyer counts as well. It does not matter what state the parcel that counts has, nor whether somebody has approved yet | The earlier text looked at one parcel only. The buyer could have the money back while a second parcel brought the goods |

**What a change may contain (11.E-B9).** What "the parcel holds" means part by part is in STEP_11E_PLAN §5, E1 point 3.

| State of the parcel | Address, notes, money (shipping fee, discounts) | Less of a product | Undo a part that was not carried out |
|---|---|---|---|
| the last sending failed for certain (11.E-B3) | yes | yes | not needed |
| not picked up (`CREATED`, `PICKUP_PENDING`, or no shipment yet) | yes | yes | yes |
| on its way, including `DELIVERY_FAILED` | yes | no | yes |
| `DELIVERED` | no | no | yes |
| `RETURNING`, `RETURNED`, `CANCELLED` | no | no | no |

- A part whose last change has no known outcome yet cannot be changed again (`CHANGE_OUTCOME_MISSING`).
- An undo is refused as a whole when the stock is short (`INSUFFICIENT_STOCK`), so no line ends on the waiting list.
- A parcel without tracking always looks "not picked up" to LSC. For less of a product, the person who asks has to state that the portal shows no pickup, and the approver sees that LSC does not track this parcel.

### 3.11 Changes for 11.I (Founder Decision, 2027-01-01)
The founder answered "1, 2, 3, 4 đồng ý" to the questions of the [Phase 12 report](../phase-12/PHASE_12_REPORT.md) §8. Question 4 is the design of 11.I: the ten answers of [STEP_11I_DESIGN](../phase-12/STEP_11I_DESIGN.md) §1 and four text changes of this ADR, all as recommended there. Question and answer are in Part 18 of the appendix. The design names the four changes C-1 … C-4. These names already exist here (§2, and the amendment of 2026-12-17 in §3.6), so this ADR writes `11.I-C1` … `11.I-C4`, with the same numbers.

| Item | Where | Rule | Why |
|---|---|---|---|
| 11.I-C1 | §3.8, O-16 | **All** addresses of the buyer go at once, not only those that no open order uses | The order has its own copy of the address. Since migration 0060 the database refuses any later change of an erased buyer's address, so one that was kept could never be erased |
| 11.I-C2 | §3.8, O-05 | `CARRIER_LOCKED` ends when nothing of the order can be at the carrier any more. From then on the reason is `RETENTION_REQUIRED`, and that ends as the design says | An order is carrier-locked as long as it has a live carrier row, and that row stays for ever, also after the delivery. The end was left to 11.I |
| 11.I-C3 | §3.8, O-16 | The kept copy of an open order includes the delivery note | The carrier prints it on the parcel |
| 11.I-C4 | §3.8, D2.8 | In an order the three fields are emptied, not replaced by a marker | The founder's decision 4 of 2026-12-04. For the profile "pseudonymises" stays right: its name column cannot be empty |

The rows of the Founder Decisions keep their text (OPEN-8, R-03, O-05, O-16). The ten answers stand in the design and not here. They allow no code: each step of 11.I gets its own plan first.

**Not yet in the text of §3.8: the last day** (answer 7; §4.5 of the design). Six months after the last thing that happened to an order, the buyer's data in it goes, even if the order is not settled or LSC never learned the end of its parcel. So two sentences of §3.8, that an erasure does not touch a carrier-locked order and that such an order is not modified at all, hold only until that day. The four text changes do not say this, so the sentences stand as they were. The plan of step I2 proposes the new words.

### 3.12 State on 2027-01-01
This section decides nothing. It says what of the design is built, what is not, and where the code does something else than the text. It was written when the founder agreed to have the text corrected (question 6 of the [Phase 12 report](../phase-12/PHASE_12_REPORT.md) §8). For it the code, the migrations and the test rows were read against this ADR; no test was run. Later changes stand in [PROJECT_STATUS](../../PROJECT_STATUS.md), and the state of each test in [TEST_STRATEGY](../TEST_STRATEGY.md) §2.6.

**Built.** It runs on staging since 2027-01-01, with made-up data, and nowhere else.

| What | Step | Migration |
|---|---|---|
| One live submission for each order, by API or File B (§3.3) | 11.B.1, 11.B.6 | 0041, 0046 |
| Three dedicated carrier roles, grant and revocation of a single role, a reason for every role change (§3.6) | 11.B.2 | 0042 |
| Step-up TOTP (§3.4) | 11.B.3 | 0043 |
| Submission channel with its switch, which is off; protected history of the decisions (§3.4) | 11.B.4 | 0044 |
| The old import refuses operators, and everybody in a shop with an effective authorization (§3.7) | 11.B.5 | 0045 |
| Start of a File B with its placeholder rows, and the import that completes them, also late (§3.3, §3.4) | 11.B.6, 11.B.7 | 0046, 0047 |
| Evidence before a row is final and before it is sent again (§3.3) | 11.B.8a | 0048 |
| Lookup schedule and threshold of UNKNOWN (§3.3) | 11.B.8b | 0049 |
| `ResolveCarrierOutcome` and the requests for it (§3.5) | 11.B.9 | 0050 |
| The submission holds the order (§3.2, R-10) | 11.B.10 | none |
| Check of the COD after the sending, on every live row (§3.2) | 11.B.11 | 0051 |
| Hold after a late success, its report and its decision (§3.6, H-1 … H-6) | 11.B, packages 12b to 12d | 0052, 0053 |
| Role changes by the system are audited (§3.6, Z-2) | ROL-36 | 0054 |
| A failed row whose item can no longer be sent is closed (§3.6, amendment of 2026-12-17) | O-08 | none |
| Keeping a late waybill (§3.6, K-1 … K-8) | late waybill | 0055 |
| Whoever recorded a payment cannot reject it (§3.2, D3) | 11.C | 0056 |
| Simulated flag on imported comments (§3.9) | 11.G | none |
| A review item takes a product that the parser proposed, or else one of the lineup (§3.3, OPEN-10) | 11.F, part 1 | none |
| Locks of the statement import, of comments and of consolidation (R-05, R-08, X-2) | pull requests 140 and 142 | none |
| Policy heads (§3.2, N-1) | 11.D | 0062 |
| `content_version`, counted by the database (§3.1, R-02) | 11.D | 0063 |
| The approval confirms the orders; confirming by hand needs `orders.confirm` (§3.1, D1.5; §3.6) | 11.D | 0064 |
| Lock after the sending, change requests, cancellation (§3.3, D2; §3.10) | 11.E | 0065, 0066 |
| One more order for goods that come after the sending (§3.3, T-11) | 11.F, part 2 | 0067 |

**Not built.**

| What | Decision | Tests, and when |
|---|---|---|
| Erasure for a buyer with an open or sent order: what can go goes, the rest is kept with a reason (§3.8) | O-05, O-16 | LCK-13 … LCK-19, the last part of CV-08; step I2 of 11.I |
| Closing an exception about the COD with a reason and stored evidence, its return when a value changes again, and the regular sweep (§3.2). An exception on a carrier row cannot be closed at all yet | N-2, OD-4 | ONE-60 … ONE-63 |
| The COD that staff declared on the portal of the carrier, as data of its own (§3.2). Since 11.E it is kept with the outcome of a change request, and a number that differs is refused. Missing: writing it down after a payment alone, and the exception when it differs. Whether the COD statement of the carrier is compared with it is not decided | NR-3, OD-4 | ONE-69 |
| The warning about File B rows that wait because the import is blocked (§3.3) | MT-1, OD-8 | ONE-72; before R-13 is switched on |
| Up to three resends within minutes (§3.3) | RT-1 | No adapter declares an error after which a row may be sent again at once, so there is no case for it yet |
| One order for the locks of comments, orders and stock (§6, CONS-1) | LO-3 of [ADR-023](ADR-023-audit-entries-last.md) | LOR-12; a plan of its own first |

**Where the code differs from the text.** Nobody decided these differences. They are on the list for the next phase.
1. **An UNKNOWN row whose account or adapter cannot be used** (§3.3, *Lookup schedule*). Its lookup is put off by an hour each time, also after the 24 hours. So the row never becomes MANUAL_RECONCILIATION, and because `ResolveCarrierOutcome` does not act on UNKNOWN, nobody can end it until the account works again. The order stays locked as long.
2. **No row remembers that a final refusal is pending** (§3.3, *Same rules before FAILED_FINAL*). The code does not need it: a row with an uncertain attempt is sent again only after its absence was verified, and a refusal after that ends it at once.
3. **A late answer of the carrier** is not checked in every case (§6, TF-1, TF-2 and TF-4).

**Tests that are missing, or that cover only a part,** are counted in §9. Besides the rows of the table above, most of them belong to File B, which is switched off:
- not written: ONE-31, ONE-40, ONE-41, ONE-43, ONE-44, ONE-47, ONE-59, ONE-70, ONE-71, TRN-01, TRN-03, TRN-04, OPR-01 … OPR-03, OPR-05, and four cases of OPR-15 (a late completion against a grant or a revocation);
- in part: ONE-33, ONE-35 … ONE-37, ONE-39, ONE-45, ONE-46, ONE-48, ONE-73 and ONE-74.

The others are about unknown results and lookups: ONE-53 and ONE-55 are not written; ONE-51, ONE-52, ONE-54, ONE-57, ONE-67 and ONE-68 cover a part.

**Not compared sentence by sentence:** the rules for giving and taking the dedicated roles (O-27 … O-38), what the database itself refuses for O-13 and O-45, the names of the refusals in the audit log, and R-16. For these §8 relies on their tests.

## 4. Consequences and alternatives
- **Schema (forward-only; built, see §3.12):**
  - `orders.content_version`, `orders.content_tx`, `order_items.content_tx`, the backfill, the triggers and the function `orders_reseal_address` of §3.1 (11.D-A1 … 11.D-A3; `version_tx` is dropped, 11.D-A2);
  - the policy head rows (N-1);
  - `order_export_items UNIQUE (tenant_id, id, order_id)`, the composite FK and the one-live-submission index on `carrier_batch_results`;
  - `order_change_requests`, and an append-only table of its recorded outcomes (11.E-B10);
  - the `payment_transactions_guard` extension;
  - permission rows for `orders.change_request.approve` (privileged) and the manual-confirm permission (T-1), each in a dedicated role with no members; no grant to existing roles (X-1).
- **API:**
  - new 409 answers on order edits, on review resolution and on approving a policy (`POLICY_BUSY`, 11.D-A6);
  - a new 403 on payment and reconciliation rejection;
  - change-request routes;
  - the approval response lists the confirmed orders;
  - the OpenAPI document and the web API types change.
- **Tests that change meaning:** ORD-05 still holds (manual confirm bumps `version`); CON-02 and APR-09 still hold.
- **Operations:**
  - A shipped order is fixed only through change requests, which must ship together with the lock. The one exception is the direct cancellation of 11.E-B5. A MANUAL consolidation after submission no longer re-offers shipped orders.
  - **After a restore from a dump into another server,** `content_tx` is cleared in both tables with the triggers off (11.D-A9). Its transaction numbers mean nothing there, and one could come back; a change made in exactly that transaction would then not be counted. A physical backup is not affected. As today, a restore creates the triggers after the data. (The clearing was tested with SQL. A whole restore was not run.)
- **Specs that changed with the implementation** (the policy of OPEN-8 follows with 11.I): ORDER_APPROVAL_WORKFLOW §3–§7, FINANCIAL_AND_COD_RULES, AUTOMATION_WORKFLOWS, DATABASE_DESIGN, SECURITY_AND_PRIVACY (OPEN-8 policy), TEST_STRATEGY §2.6, PROJECT_STATUS.
- **Added by later rounds:** the `MANUAL_SUBMITTING` status, the version submission channel, `carrier_reconciliation_requests`, `carrier_result_resolutions`, `uncertain_at`/`absence_verified_at`, five system roles and their permissions (O-15 as amended, X-1), single-role grant and revoke, step-up TOTP, a reason on service-authorization grant and revoke, protection of the decision history.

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
| RK-1 | A restricted session needs only the password. Someone with a stolen password can strip a member's dedicated roles: the file submitter or the only resolver. Rights are only reduced, the act is audited, and a `shop_owner` can grant again | Accepted by O-38. The audit record is built (`membership.role_revoked`); a notice to the owner is not |
| RK-2 | One person with two accounts is not detected by any separation of duties (O-13, SoD-2, D3 payment rejection) or by O-34 | Recorded and outside this scope (O-40); a separate decision is needed |
| RK-3 | O-39 stops File B import for whole shops that delegate dispatch | Accepted by O-40 |
| RK-4 | A delegation granted between the check and the commit of an import is not seen. The window is one transaction | Closed by the serialisation of §3.7 (migration 0045; OPR-15) |
| RK-5 | An assignment can be ended, the import done, and the assignment created again. "Effective at import time" allows it; each change is audited | Closed by O-42: assignments no longer matter. Revoking and granting again stays possible and audited |
| RK-6 | Narrowed: only the first part remains (the person who ran consolidation or caused a regeneration may start, by O-43). Someone who decided on an earlier version of the batch is now refused | Narrowed by O-45; accepted by O-43 |
| RK-7 | The rule stops at the batch. A MANUAL consolidation creates a **new batch** (`versions.ts:131–135`) that may hold the same orders; someone who approved or rejected the old batch may start the File B submission of the new one. The per-order index still prevents a second live submission of an order | Not covered by O-45; a change needs a founder decision |
| RK-8 | The pool of eligible starters shrinks as a batch is regenerated and decided by more people; a small shop can reach a batch nobody may submit by File B. API dispatch, which has no such rule, stays possible if no File B channel was set | Accepted by O-45 item 5 |

Transition risks TR-1 … TR-7 are in §3.7.

## 6. Pending points
### Founder choice or confirmation (T-1, T-2, T-9, T-11), counsel (T-10) and technical points
**State after the fifteenth round** (rows below keep their recorded wording): T-1, T-9 and T-11 are decided (§2); T-2 is answered by X-5. T-3 … T-8 need proof or review; T-10 needs counsel.

**State on 2027-01-01.** The rows below keep their wording; this list says what became of them:
- **T-1:** built in 11.D (migration 0064). The permission is `orders.confirm`, it is not privileged, and only the role `order_confirmer` has it. `orders.manage` no longer confirms an order.
- **T-3:** shown with the real code on 2026-12-25 (CNF-10, CNF-14).
- **T-4:** read again. Payments are written in three places (a payment by hand, a refund, the statement import), each with the acting user.
- **T-5:** CV-10 measured 0.3 s for 10,000 orders.
- **T-6:** migration 0063 counts exactly these columns.
- **T-7** stands as written. **T-8** binds the first real adapter.
- **T-9:** built in 11.E (migration 0066). **T-11:** built in part 2 of 11.F (migration 0067).
- **T-10:** the founder accepted the design on 2027-01-01 ([STEP_11I_DESIGN](../phase-12/STEP_11I_DESIGN.md)). Counsel has not answered.

| ID | Point |
|---|---|
| T-1 | The manual-confirm permission: name (e.g. `orders.confirm`), whether it is privileged, and which roles get it. Today manual confirm uses `orders.manage`, held by shop_owner, shop_admin, shop_manager, order_staff and customer_service |
| T-2 | Confirm the reading of OPEN-3: content edits of a CONFIRMED but not yet submitted order stay allowed, with re-snapshot and re-approval; only the status change back needs a change request |
| T-3 | Prove by a concurrency test that the batch → version → orders lock order cannot deadlock with order edits, payments, consolidation and `MarkStaleVersions` (CNF-10, CNF-14). A real risk was found with consolidation (R-05). *Shown with a prototype on 2026-12-23, together with LO-2 (11.D-A8); the tests with the real code are due* |
| T-4 | OPEN-9 "if identifiable": the current code always records the importer as `recorded_by`. Confirm that no other import or system path creates payments without a user |
| T-5 | The `content_version` backfill runs inside the migration on populated databases: measure its duration on the restore-drill dataset (BKP-01 size; CV-10). `lsc_dev` has 4 orders, so it gives no useful figure. *Measured with a prototype on 2026-12-23 (11.D-A8): 3.8 s for 201,500 orders* |
| T-6 | The exact `orders` columns that make up "content". Derived in R-01: `ship_address_id`, `ship_address_enc`, `ship_province_code`, `ship_ward_code`, `ship_phone_hmac`, `shipping_fee`, `order_discount`, `notes`, and `status` when it becomes CANCELLED. Not content: `status` DRAFT → CONFIRMED, `version`, `updated_at`, `exception_codes` (never written by code), `cancel_reason` and `cancelled_at` (they change together with CANCELLED). To be reviewed by the founder. *Added 2026-12-24 (11.D-A3): the same address under another key is no change of content* |
| T-7 | Settled for LSC data: `CHECK ((status = 'SUCCEEDED') = (waybill IS NOT NULL))` (`0027:38`) forbids a waybill on any other status, and FAILED_FINAL is terminal (trigger, `0027:60–62`). Still open at the carrier: R-12 |
| T-8 | The adapter contract for non-retryable `FAILED`: a real adapter (8.7) must map any "may have been created" answer to UNKNOWN, never to a non-retryable FAILED |
| T-9 | `CANCEL_AFTER_SUBMISSION`: when the order becomes CANCELLED (at approval, or when the portal cancellation is recorded), and what happens to the shipment row and the lock |
| T-10 | The retention, anonymisation and erasure policy (OPEN-8): periods and the list of fields kept for reconciliation and proof need counsel (Phase 10 Part B) |
| T-11 | A review item resolved after submission: which change-request content it creates (a new line on a shipped order is a new parcel, not a change). A separate flow may be needed |

### Open O-points (no founder decision, except the conditional N-1 for O-06 and N-2 for O-07; rows keep their original wording)
**State on 2027-01-01.** The rows below keep their wording; this list says what became of them:
- **Shown by tests with the real code:** O-01 (CV-11 … CV-15), O-03 (CV-16), O-06 (migration 0062; CNF-19, CNF-23), O-12 (CNF-24), O-14 (CNF-10; ONE-18, with limits), O-28 (STP-08, with limits).
- **Built and tested:** O-08 (amendment of 2026-12-17), O-20 (11.B.2, migration 0042), O-22 (11.B.3, migration 0043).
- **Built in part:** O-07. CNF-20 passed on 2026-12-25; closing an exception and the sweep are not built (ONE-60 … ONE-63).
- **Open:** O-09, for each carrier when its adapter is written, and O-26, which needs counsel.

| O | Open point (original wording) | Needed |
|---|---|---|
| O-01 | The R-02 triggers are correct: `SECURITY DEFINER` on the `order_items` trigger function, so that `lsc_app` needs no `UPDATE` grant on the two new columns. The function owner bypasses RLS (no `FORCE`), so it must filter by `tenant_id` itself. *Current effect (11.D-A8): the counter needs no `SECURITY DEFINER`; only the trigger that gives a new shop its policy heads does* | CV-11 … CV-15; review of the function |
| O-03 | No transaction freezes a snapshot and then changes content of the same order (the per-transaction counter would hide the second change). Today versions are generated in their own transactions (`CreateBatchForRun`, `MarkStaleVersions`, `RegenerateVersion`). *Shown with a prototype (11.D-A8): no transaction of the recorded test run does it* | Code inspection; CV-16 |
| O-06 | The PL1 lock. `active()` reads `WHERE key = $1 AND status = 'ACTIVE'` (`pg-policy.repository.ts:32`), and activation supersedes the old row and activates the new one (`:60–66`). A `FOR SHARE` on that query that waits for an activation re-checks the old row, finds it SUPERSEDED, and can return nothing. `PolicyReader.get` would then fall back to the defaults (`policies.ts:51`). Options: lock all rows of the key, or a per-key head row. *Design completed 2026-12-24 (§3.2, head row; 11.D-A6)* | CNF-19, CNF-23 |
| O-07 | `CheckPostSubmissionChange` looks only at shipments (`tracking.ts:186`). A SUCCEEDED row whose shipment is not created yet, and REQUESTING, UNKNOWN and FAILED_RETRYABLE rows, get no exception when a policy or a payment changes the COD. It must cover every live carrier row. It must also be decided whether policy-driven exceptions are opened in the activation transaction or through the outbox (at least once). **Implemented in 11.B.11 (founder plan 2026-12-12, Q1–Q4):** the check reads every live carrier row (migration 0051, table `carrier_result_exceptions`, one exception per row and cause; a row that has any shipment stays with the shipment check, so a SUCCEEDED row whose only shipment is CANCELLED or RETURNED is covered by neither: a stated gap, as the carrier no longer collects COD on it), runs from the order and payment events as before and, for a policy activation, from the `policy.activated` consumer (outbox, at least once); the periodic sweep, the check on a status change of a row and the closing route (ONE-60 … ONE-63) are later | Implemented for ONE-25; CNF-20 partly; N-2 rest later |
| O-08 | FAILED_RETRYABLE whose retry is refused `STALE_ITEM` after a payment: the row stays live and the order stays locked. It needs the R-12 lookup, then MR2, as an explicit path | **Decided 2026-12-17** (amendment C-1 … C-4, §3.3): closed FAILED_FINAL when the evidence allows; ONE-13 |
| O-09 | Whether a carrier lookup answer ABSENT proves absence (carrier eventual consistency). This extends T-8 to real adapters | Per carrier, at adapter time (8.7) |
| O-12 | Comment processing locks several orders in comment order. It always runs under the livestream lock, and versions exist only after consolidation has processed every pending comment (`comment-processor.ts:117–120`). Late comments go to review. The proof that it never overlaps `DecideApproval` is still to be written; otherwise it must sort its locks too. *Current effect (11.D-A8): it can overlap. A comment that is edited after the end of the livestream is processed beside a decision; forced with a prototype, no deadlock* | Proof of the X-2 design: CNF-24 |
| O-14 | Lock order with new D2 paths: a change-request or lock check that locks the order and then the carrier result `FOR UPDATE` would invert the R-10 order. Rule: such paths read carrier results without a lock. *Current effect:* since 11.B.10 the R-10 order itself is order, then carrier row (§3.2), so a path that has locked the order may lock its carrier row after it; 11.E-B3 needs that | Review at implementation; CNF-10 |
| O-20 | Prerequisite of O-15: a single-role grant and revoke (`GrantMemberRole` and `RevokeMemberRole`) that keeps every other role and its history, and `SetMemberRoles` refusing the restricted roles. Not built | Design review; ROL-02 … ROL-05 |
| O-22 | Prerequisite of O-18: server-side step-up TOTP in action use cases (the verification part of `TotpChecker` reused, without its login counter; Round 24). Not built | Design review; STP-01 … STP-05 |
| O-26 | O-16 needs, per kept field, the legal basis and the review period. These require counsel (T-10). Until then the DSR record can name only the reason and the review condition, not a legal basis | Counsel (Phase 10 Part B) |
| O-28 | Step-up as the first statement of the action transaction, so the `users` row lock taken by `consumeTotpStep` comes before every tenant lock **and the per-tenant audit lock comes after them** (Round 21). Prove no deadlock with login, refresh and enrolment of the same user | STP-08 |

### Points opened by NR-1 … NR-6 and MT-1 (decided later, §2; the lock modes of OD-6: 11.D-A6 and 11.D-A7)
**State on 2027-01-01:** OD-1, OD-2 and OD-5 are built in 11.B.8b (migration 0049), OD-6 in 11.B.6 and 11.D, OD-7 in 11.B.7 (migration 0047). OD-3 changed nothing. OD-4 and OD-8 are not built (§3.12).

| # | From | Open point |
|---|---|---|
| OD-1 | NR-2, Y-2, Z-1 | **Decided** (§2). Original point: The lookup after a new send fails and 24 hours have passed. Y-2 and Z-1 keep UNKNOWN on a first failed lookup and continue; NR-2 allows the threshold once one lookup of the send was made. The moment of the move is not decided |
| OD-2 | NR-1, NR-2 | **Decided** (§2). Original point: Slots count from `uncertain_at`, so after a late resend they are hourly. When the first lookup of the new send happens is not decided |
| OD-3 | Y-1, N-3 | **Decided** (§2). Original point: An ABSENT without sufficient evidence goes to MANUAL_RECONCILIATION at the first lookup, also inside a carrier's visibility delay. Recorded as a consequence; Y-1 is unchanged |
| OD-4 | NR-3, N-2 | **Decided** (§2). Original point: Verification needed to close an exception; what counts as a problem reappearing; how a persisting difference is kept from reopening at every sweep; whether the portal COD takes part in the comparison (N-2 names `cod_sent` and `cod_accepted`) |
| OD-5 | NR-4 | **Decided** (§2). Original point: Mapping of row results to the round, all rows UNKNOWN, late results. Today the database allows no PARTIALLY_SUBMITTED → SUBMITTED step, and the dispatch completion counts UNKNOWN in `notSubmitted` (code reading) |
| OD-6 | NR-5 | **Decided** (§2; the mode for the policy heads on 2026-12-24, 11.D-A7). Original point: Whether a COD change caused only by a policy counts as changed data; lock modes; refusal code |
| OD-7 | MT-1, V-1 | **Decided** (§2, option A): completion path for placeholder rows. Mechanism unproven; ONE-73, ONE-74 |
| OD-8 | MT-1 | **Decided** (§2). Original point: Content, recipients, trigger and end of the operational warning |

### Open technical findings: leases (2026-11-29, no founder decision)
Found by reading the code of today. **Not reproduced by any test.** No fix is chosen or designed. The only carrier adapter today is the simulator, which production refuses.

**State on 2027-01-01.** The code was read again. The table and the points under it describe the code of 2026-11-29.
- **TF-1 is open in part.** `record()` still updates by `id` alone, so a late answer to the sending of an order is not checked against what happened to the row meanwhile. A late answer to a lookup is no longer written once the row has left its state. A row that waits for a person can be left only through a recorded decision (migration 0050). If the trigger refuses a late success, its waybill is still stored nowhere; a person who sees the parcel at the carrier can report it, and the order is then held (H-1 … H-6, K-1 … K-8).
- **TF-2 is closed for the scheduled lookups:** a run claims each row for itself (migration 0049). A repeated submission event that meets an UNKNOWN row looks it up without asking for that claim.
- **TF-3 is closed** (11.B.8a): a lookup that throws keeps UNKNOWN.
- **TF-4 is unchanged.**

| # | Finding | Where |
|---|---|---|
| TF-1 | A result is written without checking the lease: `record()` updates by `id` alone; there is no owner, token, version or expiry check. A worker whose lease expired can overwrite any row in REQUESTING, UNKNOWN_NEEDS_RECONCILIATION, FAILED_RETRYABLE or MANUAL_RECONCILIATION. The trigger refuses leaving SUCCEEDED or FAILED_FINAL, but not SUCCEEDED → SUCCEEDED with another waybill or accepted COD. A late success refused by the trigger rolls back, so its waybill is recorded nowhere | `pg-carrier-result.repository.ts` (`LEASE`, `record`), `submit-approved-item.ts` (third phase), `0027_carrier_results.sql` (`carrier_batch_results_guard`) |
| TF-2 | The lease does not protect an UNKNOWN row: only REQUESTING with an active lease is refused, so two workers can look the same row up at once | `submit-approved-item.ts` (claim) |
| TF-3 | A lookup that throws is recorded as MANUAL_RECONCILIATION with `LOOKUP_NOT_SUPPORTED`: the `catch` sets the create result, not the lookup result. This differs from Y-2 and Z-1, which keep UNKNOWN on a lookup error | `submit-approved-item.ts` (carrier call and LOOKUP branch) |
| TF-4 | `outbox_complete` and `outbox_fail` check the status only, not who claimed the event. Consequences not analysed | `0006_rename_to_directive_names.sql` |

- **Condition for TF-1:** the first worker is still running after the 2-minute lease (a hanging call, for which the calling code sets no timeout, or a paused process), or a job is delivered twice. How often that happens is not known.
- **Relation to N-3:** it asks for a lease that expires and can be reclaimed. That alone does not stop the old holder from writing.
- **Proposals, not decided:** a fencing counter raised at every claim and checked by `record()` and by the database (needs a migration); a lease check for UNKNOWN rows; timeouts and lease renewal; a failing test first. A late success must be kept as evidence, not discarded; which status the row then takes is a founder decision.
- Fencing protects LSC's record only. It does not stop an old request from reaching the carrier (E-4).

### Technical finding, closed: deadlocks around `MarkStaleVersions` (found 2026-11-29)
**State on 2027-01-01: DL-1 and DL-2 are closed.** The test ONE-18 ran into DL-1 on 2026-12-22. Pull request 141 closed both ([record](../tasks/2026-12-22-version-check-deadlocks.md); EXP-15 … EXP-18). Since 11.D the audit entries are written last (LO-1 of [ADR-023](ADR-023-audit-entries-last.md)), so no transaction waits for an order or a batch while it holds the audit lock. Nothing in the code handles `40P01`: a person gets a 500 and repeats the action, and the worker tries its event again. The rest of this section describes the code of 2026-11-29.

Found by reading the code. **Not reproduced by any test. How often it happens is not known. Not every flow that writes the audit log has been examined. How the API handles `40P01` has not been verified.** No decision exists on changing a lock order or the audit mechanism.

**Locks involved**

| Lock | SQL and location |
|---|---|
| Audit: transaction-level advisory lock per tenant, taken by a trigger at the first audit insert, held to commit | `pg_advisory_xact_lock(hashtextextended('audit:' \|\| NEW.tenant_id::text, 0))` in `audit_events_chain()`, [0006:25](../../packages/db/migrations/0006_rename_to_directive_names.sql) |
| Order | `SELECT … FROM orders … FOR UPDATE`, [`pg-order.repository.ts:112`](../../apps/api/src/modules/orders/infrastructure/pg-order.repository.ts) |
| Foreign key `order_export_items.order_id` | `FOREIGN KEY (tenant_id, order_id) REFERENCES orders`, [0022:108](../../packages/db/migrations/0022_exports.sql); inserted at [`pg-export.repository.ts:153`](../../apps/api/src/modules/exports/infrastructure/pg-export.repository.ts). That the check takes `FOR KEY SHARE` on the order, which conflicts with `FOR UPDATE`, is PostgreSQL behaviour; it was not observed in `pg_locks` |
| Batch and version | `FOR UPDATE`, [`pg-export.repository.ts:97` and `:183`](../../apps/api/src/modules/exports/infrastructure/pg-export.repository.ts) |

#### DL-1 — audit lock against the foreign key on `order_id`
| Transaction | Lock order | Location |
|---|---|---|
| T1 `MarkStaleVersions` | batch → version → **audit** (`approval.invalidated`) → **order** (`FOR KEY SHARE`, inserting the new snapshot items) | [`versions.ts:171–180`](../../apps/api/src/modules/exports/application/versions.ts) and `:79`; [`approval-lifecycle.ts:27`](../../apps/api/src/modules/exports/application/approval-lifecycle.ts) |
| T2 order edit or payment on order O | **order** O (`FOR UPDATE`) → … → **audit** | [`order-service.ts:119`](../../apps/api/src/modules/orders/application/order-service.ts), [`orders/…/use-cases.ts:27`](../../apps/api/src/modules/orders/application/use-cases.ts); [`payments/…/use-cases.ts:69` and `:38`](../../apps/api/src/modules/payments/application/use-cases.ts) |

- **Cycle:** T1 holds the audit lock and waits for O; T2 holds O and waits for the audit lock.
- **Conditions:** the stale version has an approving decision (T1 writes audit before inserting items); O belongs to that livestream; T2 locks O before T1 inserts its items and writes audit after T1 did. One batch is enough.

#### DL-2 — audit lock held while the next batch is awaited
| Transaction | Lock order | Location |
|---|---|---|
| T1 `MarkStaleVersions` | batch B1 → version → **audit** → **batch** B2 | loop at [`versions.ts:170–181`](../../apps/api/src/modules/exports/application/versions.ts); audit at `:177` (through `approval-lifecycle.ts:27`) and `:107`; next batch at `:171` |
| T2 for example `DecideApproval` on B2 | **batch** B2 → version → **audit** | [`approvals.ts:85–86` and `:153`](../../apps/api/src/modules/exports/application/approvals.ts) |

- **Cycle:** T1 holds the audit lock and waits for B2; T2 holds B2 and waits for the audit lock.
- **Conditions:** T1 has at least two candidate batches (for example policy activation, `all: true`) and has written audit for an earlier one. B2 is locked before its hash is compared, so it need not have changed.
- **Other possible T2**, by the same batch → audit order: the start of a dispatch ([`submission-gate.ts:63`](../../apps/api/src/modules/exports/application/submission-gate.ts)), a regeneration, a result import, another `MarkStaleVersions`.

#### Effect of `40P01` (DL-1, DL-2)
- PostgreSQL aborts one of the two transactions; it rolls back as a whole.
- An aborted user action has to be repeated. The API answer is not verified.
- An aborted outbox consumer is retried by the outbox. If the retries run out, the version is not marked STALE, and the `CheckPostSubmissionChange` that follows in the same handler does not run.

#### Research options (not chosen by the founder, not designed, not proven)
| Option | Content | Limit noted |
|---|---|---|
| A | One transaction per batch | Does not remove DL-1 |
| B | Write all audit records at the end of the transaction | Changes the audit mechanism |
| C | Lock the orders concerned (`FOR KEY SHARE`, ascending `order_id`) before the first audit write | Does not remove DL-2 by itself |
| D | Lock orders with `FOR NO KEY UPDATE` | Does not remove DL-2; R-10 and O-04 designs would need review |
| E | Retry on `40P01` | Mitigates only |

- No migration has been identified as necessary for the proposed options at this investigation stage. This has not been proven and must be reassessed during implementation design.
- A proof of any lock order (NR-6, CNF-30) has to include the audit lock and the foreign-key locks. A test that reproduces each cycle comes before any fix.

### Technical finding: CONS-1 and REC-1 (found 2026-11-29; closed except for CONS-1e and a part of CONS-1b)
**State on 2027-01-01.** The rest of this section describes the code of 2026-11-29.

| Finding | State |
|---|---|
| CONS-1a, 1c, 1d | Closed by pull request 142, except for rare cases that its [record](../tasks/2026-12-23-consolidation-order-locks.md) names (CON-06 … CON-09) |
| CONS-1b | Closed for one product by LO-1 of ADR-023 (LOR-11). **Open** when two sides take two products in opposite order |
| CONS-1e | **Open** |
| REC-1 | Closed by pull request 140, except for one rare case that its [record](../tasks/2026-12-22-statement-import-speed.md) names (CNF-17, ONE-18) |

What is open ends with LO-3 of [ADR-023](ADR-023-audit-entries-last.md): one order for the locks of comments, orders and stock. The founder decided it on 2027-01-01. It is not built.

Found by reading the code. These are findings, not Founder Decisions, and no fix is accepted. **Not reproduced by any test. `pg_locks` was not observed. How often the cycles happen is not known.**

Marks: **[Code]** read in the source; **[Inference]** from PostgreSQL's behaviour; **[Unknown]** no evidence or not verified.

**Related decisions.** The rules for locking several orders by ascending `order_id` are **R-05**, **X-2** (comment processing) and **R-08** (statement import). **O-02 is not a lock-order decision**: it makes a change of order lines bump both versions. R-05, X-2 and R-08 are built by now (pull requests 140 and 142, and 11.D for the decision); when this was written they were not. The R-05 paragraph of §3.1 ("every path that writes lines locks the order first") holds line by line, not across one transaction that handles many orders **[Code]**.

The identifiers CONS-1x and REC-1x below are findings; REC-1 is not the test REC-01 of the test strategy.

**Implicit locks used below**
- Audit: transaction-level advisory lock per tenant, held to commit (see DL-1). **[Code]**
- Foreign keys: to the order from `order_items` ([0014:63](../../packages/db/migrations/0014_orders.sql)), `payment_transactions` ([0015:32](../../packages/db/migrations/0015_payments.sql)), `order_payment_summaries` ([0015:122](../../packages/db/migrations/0015_payments.sql)), `reconciliation_items` ([0018:63](../../packages/db/migrations/0018_reconciliation.sql)) and `address_validation_logs` ([0021:65](../../packages/db/migrations/0021_addresses.sql)); to the variant from `order_items` ([0014:64](../../packages/db/migrations/0014_orders.sql)); to the payment from `reconciliation_items` ([0018:64](../../packages/db/migrations/0018_reconciliation.sql)). **[Code]**. That a check takes `FOR KEY SHARE`, which conflicts with `FOR UPDATE`, and that an insert waits on an uncommitted equal unique key, are **[Inference]**.

#### CONS-1 — consolidation and comment processing
Lock order inside one transaction **[Code]**:

| Step | Lock | Location |
|---|---|---|
| 1 | livestream `FOR UPDATE`, then every PENDING comment `FOR UPDATE` | [`processPending`](../../apps/api/src/modules/live/application/comment-processor.ts) `comment-processor.ts:109–110`; [`pendingComments`](../../apps/api/src/modules/live/infrastructure/pg-live.repository.ts) `pg-live.repository.ts:218` |
| 2 (new customer only) | **audit** `customer.created` | `resolveCustomer`, `comment-processor.ts:79` |
| 3 | draft order found or created, `FOR UPDATE` | [`ensureLiveDraft`](../../apps/api/src/modules/orders/application/order-service.ts) `order-service.ts:176`, called at `comment-processor.ts:90` |
| 4 | variant row (stock `UPDATE`) | [`takeStock`](../../apps/api/src/modules/catalog/infrastructure/pg-catalog.repository.ts) `:134`, through `addItem` (`comment-processor.ts:92`) |
| 5 | **audit** `order.item_added` | `orderLine`, `comment-processor.ts:96` |
| next comment | steps 2–5 again, all earlier locks still held | loop at `comment-processor.ts:116` |
| consolidation only | then `reallocate` locks the orders it changes by ascending id and writes audit; then every live order is refreshed and its address validated **without an order lock** | [`execute, reallocate`](../../apps/api/src/modules/live/application/consolidation.ts) `consolidation.ts:59–60`, `:100`, `:125`, `:64–65` |

- Callers: `ConsolidateLivestream`, `ImportComments` ([`use-cases.ts:188, :216`](../../apps/api/src/modules/live/application/use-cases.ts)), `ProcessWebhookEvent` (`:260`, `:277`).
- `processPending` locks orders in comment order. `reallocate` sorts its own set, but by then the transaction may already hold orders locked earlier, so the transaction as a whole is not ascending. **[Code]**

| Finding | T1 (processing) | T2 | Conditions |
|---|---|---|---|
| **CONS-1a** | holds audit → waits for order B (`FOR UPDATE`) | an edit of B: holds B → waits for audit ([`finish`](../../apps/api/src/modules/orders/application/use-cases.ts) `orders/…/use-cases.ts:27`) | T1 has handled an earlier comment or otherwise written audit |
| **CONS-1b** | holds audit → waits for variant V | holds V → waits for audit | T2 edits **any** order using V, or processes comments of another livestream |
| **CONS-1c** | holds variant V → waits for order B | adds or changes a line of B: holds B → waits for V | no audit needed |
| **CONS-1d** | refresh holds the summary row of order X → the address log insert waits for `KEY SHARE` on X (`consolidation.ts:64–65`; [`saveSummary`](../../apps/api/src/modules/orders/infrastructure/pg-order.repository.ts) `pg-order.repository.ts:236`; [`insertLog`](../../apps/api/src/modules/orders/application/address-validation.ts) `address-validation.ts:53`) | holds X `FOR UPDATE` → its refresh waits for the summary row (`orders/…/use-cases.ts:24`) | consolidation; the summary row exists; no audit needed |
| **CONS-1e** | processing: holds the livestream → waits for a comment ([`intake`](../../apps/api/src/modules/live/application/comment-processor.ts) `comment-processor.ts:47`) | `ResolveReviewItem` ([`use-cases.ts:336, :341`](../../apps/api/src/modules/live/application/use-cases.ts)) or `ApplyAiReview` ([`apply-ai-review.ts:43, :45`](../../apps/api/src/modules/live/application/apply-ai-review.ts)): holds the comment → waits for the livestream | the same comment, waiting for review, is imported or delivered again while it is being resolved |

The lock modes of CONS-1b to CONS-1e as conflicting are **[Inference]**; the order of statements is **[Code]**.

#### REC-1 — statement import with automatic verification
One transaction for the whole file ([`ImportBankStatement`](../../apps/api/src/modules/payments/application/reconciliation.ts), `reconciliation.ts:71–90`) **[Code]**:

| Step, per line | Lock | Location |
|---|---|---|
| 1 | statement line inserted (unique `line_key`, [0018:69](../../packages/db/migrations/0018_reconciliation.sql)) | `reconciliation.ts:72` |
| 2 | order read **without a lock**; a payment inserted when needed → `KEY SHARE` on the order | `match`, `:158`, `:160` |
| 3 | `setMatch` writes `order_id` and `transaction_id` → `KEY SHARE` on order and payment | `:78` |
| 4 (automatic match) | payment `FOR UPDATE`, no order lock before it | `applyPolicy`, `:110` |
| 5 (automatic verification) | **audit** `payment.verified` | `:130` |
| next line | repeated, all locks held; summaries refreshed and the run audited at the end | `:88`, `:90` |

The import locks no order itself; implicit locks follow the order of the lines in the file. **[Code]** / **[Inference]**

| Finding | T1 (import) | T2 | Conditions |
|---|---|---|---|
| **REC-1a** | holds audit → waits for `KEY SHARE` on order B | holds B `FOR UPDATE` → waits for audit | automatic match and verification on; an earlier line of the file was verified |
| **REC-1b** | holds `KEY SHARE` on B → waits for `KEY SHARE` on A | holds A → waits for B `FOR UPDATE` (for example `reallocate`) | B comes before A in the file; automatic verification **not** needed |
| **REC-1c** | holds audit → inserting `line_key` Y waits for import 2 | import 2 has inserted Y → waits for audit | two files share lines in a different order |

- Two imports with no common line or order: no cycle was found, only waiting for the audit lock. **[Inference]**
- Two imports choosing the same open payment: **[Unknown]**, not analysed.

#### Relation to DL-1 and DL-2
CONS-1a is the family of DL-2 (audit held in a loop while the next entity is awaited). REC-1a joins the foreign-key lock of DL-1 with the loop of DL-2. CONS-1b to CONS-1e, REC-1b and REC-1c are further cycles.

#### Expected effect, still to verify
- PostgreSQL aborts one transaction with `40P01`, which rolls back as a whole: a consolidation run, a webhook with the comment it received, or a whole statement file. **[Inference]**
- How the API answers, how the worker handles it, and whether and how often it retries: **[Unknown]**.

#### Directions to evaluate (none chosen; letters of this section only, not those of the DL options)
| Option | Direction | Bears on | Relation to decisions and limits |
|---|---|---|---|
| A | Lock orders as R-05, X-2 and R-08 require, before the first audit write | CONS-1a, 1d; REC-1a, 1b | Already decided, not implemented. **Does not address CONS-1b, 1c, 1e or REC-1c** |
| B | Lock variants beforehand in a fixed order | CONS-1c, partly 1b | A new rule; founder decision needed |
| C | Write audit at the end of the transaction | CONS-1a, 1b; REC-1a, partly 1c | Changes the audit mechanism |
| D | One transaction per comment or per line | most loop cycles | Gives up atomicity; R-08 and the consolidation design would need review |
| E | `FOR NO KEY UPDATE` for order locks | CONS-1d, REC-1a, partly 1b | Not where the other side locks the order too; R-10 and O-04 would need review |
| F | Lock the livestream before the comment in review resolution | CONS-1e | No decision found that it touches |
| G | Retry on `40P01` | mitigation only | — |

- **Following the order-lock order of X-2, R-05 and R-08 does not remove all these cycles.** The stock (variant) locks were covered by no decision until 2027-01-01; now LO-3 covers them.
- The mapping of options to findings is an assessment, **not proven**. CNF-24 expects no deadlock for comment processing; its listed concurrent actors may not reach every cycle above **[Unknown]**.
- The investigation has **proposed no migration**. That none is needed is not established, here or for the options of the DL section.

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
A refund recorded before the cancel request is not verified while it is pending or UNKNOWN (§2, §3.3).

### NR-1 … NR-6: decided
The readings raised by N-1 … N-3 are answered by the decisions of §2. OD-1, OD-2 and OD-4 … OD-6 are decided (§2), the mode for the policy heads on 2026-12-24 (11.D-A7). The proof asked by NR-6 was given with a prototype on 2026-12-23, together with LO-2 (11.D-A8), and with the real code on 2026-12-24 and 2026-12-25 (CNF-10, CNF-14, CNF-17, CNF-19, CNF-26 … CNF-30).

### MT-1: decided
The possible conflict between V-1 and O-40 is settled by MT-1. The further possible conflict with V-1, from the other import checks, is settled by OD-7 (option A).

## 8. O-point traceability
Statuses of 2027-01-01. *Decided* means that there is a Founder Decision; a status without this word belongs to a technical point that needed a proof. *Built and tested*: the tests of the last column passed, some with limits that their rows name. *Tested in part*: the tests in brackets are missing, or cover only a part. The full decision text is in the design section named, and every round is in the appendix.

| O | Status | Current decision or question | Source (appendix Part 2) | Design | Tests that name it |
|---|---|---|---|---|---|
| O-01 | Built and tested | R-02 triggers are correct and tenant-safe | 2026-11-29 review decisions | §3.1 | CV-14 |
| O-02 | Decided; built and tested | Line changes must bump `version` and `content_version`, in the database | round 2 | §3.1 | CV-17 … CV-18 |
| O-03 | Built and tested | No snapshot and later content change in one transaction | review decisions | §3.1 | CV-16 |
| O-04 | Decided; built and tested | Order → item lock order protected in the database | round 2 | §3.1 | CV-19, CNF-21 … CNF-22 |
| O-05 | Decided; **not built** (step I2 of 11.I) | Partial DSR; kept data explained and audited | round 2 | §3.8 | LCK-14 … LCK-16 |
| O-06 | Decided with conditions (N-1, 11.D-A6); built and tested | Policy head row; no silent fallback | N-1, round 2 criteria | §3.2 | CNF-19, CNF-23, CNF-26 … CNF-30 |
| O-07 | Decided with conditions (N-2); built in part: closing and the sweep are missing (ONE-60 … ONE-63) | Check on result rows, outbox and sweep | N-2, round 2 criteria | §3.2 | CNF-20, ONE-25, ONE-60 … ONE-63 |
| O-08 | Decided 2026-12-17 (amendment C-1 … C-4, §3.6); built and tested | Path for FAILED_RETRYABLE refused after a payment (Z-6 adds the retry gate) (W-1 narrows FAILED_RETRYABLE) | review decisions | §3.2 | ONE-13 |
| O-09 | **Open**: proof for each carrier | Whether a lookup ABSENT proves absence (Y-1 sets the evidence bar) (Z-1 makes E-1 … E-5 binding) | review decisions | §3.3 | ONE-51 |
| O-10 | Decided; built and tested | Permission `batches.submit_file_b` (default grant superseded by O-24) | round 2 | §3.4, §3.6 | ONE-19 … ONE-20 |
| O-11 | Decided; built and tested | One live submission per order across API and File B (W-2 limits how a File B row ends) (V-1 keeps MANUAL_SUBMITTING) | round 2 | §3.3 | ONE-17, ONE-21 … ONE-22 |
| O-12 | Built and tested (design set by X-2) | Comment processing never overlaps a decision (refined by X-2) | review decisions | §3.1 | CNF-24 |
| O-13 | Decided (amended 2026-12-07); built, tested in part (ONE-31) | `carrier.reconciliation.resolve` with separation of duties (refined by X-6) (W-2 sets the evidence standard) | round 2 | §3.5 | ONE-23 … ONE-24, ONE-31, ONE-49 |
| O-14 | Built and tested | No lock inversion between D2 paths and the submission | review decisions | §3.3 | ONE-18 |
| O-15 | Decided (amended 2026-12-07: three roles); built, tested in part (OPR-03) | Two minimum roles, assigned to nobody (refined by X-1) | round 3 | §3.6 | ONE-19, ROL-01 … ROL-02, ROL-07, OPR-03 |
| O-16 | Decided; **not built** (step I2 of 11.I) | Partial DSR with `OPEN_ORDER` minimum data | round 3 | §3.8 | LCK-13, LCK-16 … LCK-19 |
| O-17 | Decided (amended 2026-12-07); built and tested | Only `shop_owner`/`shop_manager` eligible as resolver; no bypass | round 3 | §3.5 | ONE-23, ONE-26 … ONE-27, ROL-06, ROL-14 |
| O-18 | Decided; built and tested | Fresh server-side TOTP for File B start and resolution | round 3 | §3.4 | STP-01 … STP-05 |
| O-19 | Decided; built, tested in part (OPR-01 … OPR-03) | No operator gets the two permissions | round 3 | §3.6 | ONE-23, ONE-30, OPR-01 … OPR-03 |
| O-20 | Built and tested | Single-role grant and revoke (prerequisite) (Y-3 and Y-4 add rules) | round 3 | §3.6 | ROL-02 … ROL-05, ROL-23, TRN-06 |
| O-21 | Decided; built and tested | Keep the resolver role; re-check at every call | round 4 | §3.5 | ONE-27 … ONE-29, ONE-34, ROL-20 |
| O-22 | Built and tested | Server-side step-up TOTP (prerequisite) | round 3 | §3.4 | TRN-06 |
| O-23 | Decided; built and tested | One TOTP use per time step, login and step-up | round 4 | §3.4 | STP-02, STP-06 … STP-08 |
| O-24 | Decided (amended 2026-12-07: four permissions); built and tested | Permissions only in the two dedicated roles | round 4 | §3.6 | ONE-19, ROL-07, ROL-24 |
| O-25 | Decided; built and tested | No independent resolver: stays MANUAL_RECONCILIATION | round 4 | §3.5 | ONE-26, ONE-30, ROL-20 |
| O-26 | **Open**: counsel | Legal basis and review period per kept field | round 3 | §3.8 | LCK-18 |
| O-27 | Decided; built and tested | Grant rules for `carrier_file_submitter` (grantor narrowed by O-29) | round 4 | §3.6 | ROL-08 … ROL-11 |
| O-28 | Built, tested in part (ONE-48) | Step-up first in the transaction without deadlock | round 4 | §3.4 | ONE-48, STP-08 |
| O-29 | Decided; built and tested | Only `shop_owner` grants or revokes the File B role | round 5 | §3.6 | ROL-08, ROL-12 |
| O-30 | Decided; built and switched off, tested in part (TRN-01, TRN-03, TRN-04) | Transition File B import; O-20 and O-22 before R-13 | round 5 | §3.7 | TRN-01 … TRN-04, TRN-06 |
| O-31 | Decided; built and tested | Only `shop_owner` grants or revokes the resolver role | round 5 | §3.6 | ROL-12 … ROL-14 |
| O-32 | Decided; built and tested | File B recipients hold `order_staff` or `shop_manager` | round 5 | §3.6 | ROL-15 … ROL-16 |
| O-33 | Decided; built and tested | Self-revocation allowed (refined by X-8, X-9) | round 5 | §3.6 | ROL-18 … ROL-20, ROL-28, ROL-32 |
| O-34 | Decided (amended 2026-12-07: three roles); built, tested in part (ONE-31, ONE-37) | The two roles are mutually exclusive | round 6 | §3.6 | ONE-31, ONE-37, ROL-17, ROL-21 … ROL-24 |
| O-35 | Decided; built and tested | Self-revocation without step-up (refined by X-8) | round 6 | §3.6 | ROL-18, ROL-25, ROL-32 |
| O-36 | Decided; built, tested in part (OPR-05) | Old import refuses operators; pause until built (refined by X-3) | round 6 | §3.7 | TRN-05, TRN-07, OPR-04 … OPR-07 |
| O-37 | Decided; built, tested in part (ONE-33) | All eligibility re-checked at the File B start | round 7 | §3.4 | ONE-32 … ONE-34, ONE-42 |
| O-38 | Decided; built and tested | Restricted token may revoke the own dedicated role (Z-4 adds a separate scope for the X-1 roles) | round 7 | §3.6 | ROL-26 … ROL-28, ROL-32 |
| O-39 | Decided; built and tested | Dual operator/member refused; uncertain identity refused | round 7 | §3.7 | OPR-08 … OPR-09, OPR-11 |
| O-40 | Decided; built and tested | Shop with an effective authorization imports nothing; no account linking | round 8 | §3.7 | ONE-42, TRN-05, OPR-07, OPR-09, OPR-12, OPR-18 |
| O-41 | Decided; built, tested in part (ONE-33, ONE-35 … ONE-37, ONE-46) | Starter differs from creator and approver (scope widened by O-44, O-45) | round 8 | §3.4 | ONE-33, ONE-35 … ONE-38, ONE-46 |
| O-42 | Decided; built, tested in part (OPR-15) | Effective = active and unexpired; serialised with grant and revoke (refined by X-4) | round 8 | §3.7 | ONE-42, OPR-07, OPR-10, OPR-12 … OPR-17 |
| O-43 | Decided; built, tested in part (ONE-39) | No creator rule for system-generated versions | round 9 | §3.4 | ONE-39, ONE-42 |
| O-44 | Decided; built, tested in part (ONE-36, ONE-40, ONE-41, ONE-43, ONE-44) | Every decider counts, not only the effective one | round 9 | §3.4 | ONE-36, ONE-40 … ONE-44 |
| O-45 | Decided; built, tested in part (ONE-36, ONE-40, ONE-41, ONE-43, ONE-45 … ONE-48) | Scope: every version of the export batch | round 10 | §3.4 | ONE-36, ONE-40 … ONE-43, ONE-45 … ONE-48 |

## 9. Verification
The tests are specified in [TEST_STRATEGY §2.6](../TEST_STRATEGY.md), which has the state of each one. When the ADR was accepted there were 242, and none was written. On 2027-01-01 there are 311 rows. The state is the one that the row itself names there. *Passed:* ✅ or "executed". A passed row can have limits, which it names; for OPR-15 these are four whole cases (§3.12). *In part:* "partly executed", or a path of the row that is not built. *Not written:* 📝.

| Group | Area | Rows | Passed | In part | Not written |
|---|---|---|---|---|---|
| CV-01 … CV-22 | content version and triggers | 22 | 21 | 1 | 0 |
| CNF-01 … CNF-30 | confirmation, locks, policies | 30 | 30 | 0 | 0 |
| ONE-01 … ONE-74 | one submission per order, File B, resolution, unknown outcomes, post-submission check, lookup schedule | 74 | 41 | 16 | 17 |
| LCK-01 … LCK-21 | carrier lock and DSR | 21 | 14 | 0 | 7 |
| CHG-01 … CHG-40 | change requests, cancellation, later orders | 40 | 40 | 0 | 0 |
| RVW-01 … RVW-14 | review items | 14 | 14 | 0 | 0 |
| SOD-R01 … SOD-R08 | rejection separation of duties | 8 | 8 | 0 | 0 |
| ROL-01 … ROL-39 | roles | 39 | 39 | 0 | 0 |
| STP-01 … STP-10 | step-up TOTP | 10 | 10 | 0 | 0 |
| TRN-01 … TRN-07 | transition | 7 | 4 | 0 | 3 |
| OPR-01 … OPR-18 | operators and authorizations | 18 | 14 | 0 | 4 |
| LWK-01 … LWK-19 | keeping a late waybill | 19 | 19 | 0 | 0 |
| SIMC-01 … SIMC-09 | simulated flag on imported comments | 9 | 9 | 0 | 0 |
| | **Sum** | **311** | **263** | **17** | **31** |

The existing APR-05, PAY-03, PAY-05, PAY-07 and REC-05 stay unchanged. SHP-01 and SHP-02 were changed with 11.B.8a to the rules of Y-1, Y-2, Z-6 and W-1. DSR-02 changes with step I2 of 11.I (X-7).
